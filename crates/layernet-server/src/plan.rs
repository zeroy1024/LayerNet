//! Each edit is one transaction over a complete, secret-free network snapshot.
//! History never contains join URLs, network identities or WireGuard key material.
use crate::database::Transaction;
use crate::{
    control::{Control, random_key, token_hash},
    domain::{Blueprint, ChangePlan, Member, Preview},
    error::{ApiError, ApiResult},
};
use layernet_core::engine::Impact;
use serde_json::{Value, json};
use uuid::Uuid;

pub const STALE: ApiError = ApiError::Conflict("配置已有更新，请刷新后重新预览");
pub async fn insert_node(tx: &mut Transaction, net: &str, n: &Member) -> ApiResult<String> {
    let token = random_key();
    tx.insert_member(net, n, &token_hash(&token), None).await?;
    Ok(token)
}
impl Control {
    pub async fn prepare(&self) -> anyhow::Result<()> {
        let mut tx = self.db.begin().await?;
        let mode = tx.initialize_mode().await?;
        anyhow::ensure!(
            mode == "managed",
            "拒绝加载旧 lab 或未知模式数据库，请使用独立的托管库"
        );
        let rows = tx.network_secrets().await?;
        for (net, secret, et_name) in rows {
            crate::auth::check_plaintext_secret(&secret, "网络密钥")?;
            let name = match et_name {
                Some(name) => {
                    crate::auth::check_plaintext_secret(&name, "ET 网络名")?;
                    name
                }
                None => format!("ln-{net}"),
            };
            let keys = tx.portal_keys(&net).await?;
            for (_, key) in keys {
                crate::auth::check_key_32(&key, "VPN 入口密钥")?;
            }
            let identities = tx.identity_keys(&net).await?;
            for (_, key) in identities {
                crate::auth::check_key_32(&key, "ET 节点身份密钥")?;
            }
            let (_, snap) = tx.blueprint(&net).await.map_err(|err| match err {
                crate::database::DbError::InvalidData => {
                    anyhow::anyhow!("网络 {net} 的配置格式不受支持")
                }
                _ => anyhow::Error::from(err),
            })?;
            snap.validate()
                .map_err(|e| anyhow::anyhow!("存量网络校验失败 {e:?}"))?;
            snap.check_derp_identity(&name, &secret)
                .map_err(|e| anyhow::anyhow!("存量 DERP 网络身份校验失败 {e:?}"))?;
        }
        tx.commit().await?;
        Ok(())
    }
    pub async fn enroll(
        &self,
        net: &str,
        id: &str,
        token: String,
        address: &str,
    ) -> ApiResult<Value> {
        Ok(
            json!({"node":self.node(net,id).await?,"management_url":format!("tcp://{address}/{token}"),"token":token}),
        )
    }
    pub async fn import(
        &self,
        draft: Blueprint,
        summary: &str,
    ) -> ApiResult<(String, Vec<(String, String)>)> {
        draft.validate()?;
        let net = Uuid::new_v4().to_string();
        let secret = random_key();
        draft.check_derp_identity(&format!("ln-{net}"), &secret)?;
        let mut tx = self.db.begin().await?;
        tx.insert_network(&net, &draft, &secret, None).await?;
        let mut tokens = vec![];
        for node in &draft.nodes {
            let token = insert_node(&mut tx, &net, node).await?;
            tokens.push((node.id.clone(), token));
        }
        tx.record(&net, summary).await?;
        tx.commit().await?;
        Ok((net, tokens))
    }
    pub async fn blueprint(&self, net: &str) -> ApiResult<(i64, Blueprint)> {
        let mut tx = self.db.begin().await?;
        let data = tx.blueprint(net).await?;
        tx.commit().await?;
        Ok(data)
    }
    pub async fn apply(
        &self,
        net: &str,
        revision: i64,
        next: &Blueprint,
        summary: &str,
        save: bool,
    ) -> ApiResult<Preview> {
        // Compilation can be expensive. Work against a snapshot without holding
        // the single SQLite writer or preventing other networks' heartbeats.
        let (base, old) = self.blueprint(net).await?;
        if base != revision {
            return Err(STALE);
        }
        let proposed = next.clone();
        let plan = tokio::task::spawn_blocking(move || ChangePlan::compute(base, old, proposed))
            .await
            .map_err(|_| ApiError::Database)??;
        let (old, next, preview) = (&plan.before, &plan.target, &plan.preview);
        // Keep the lock order identical to authentication. An old in-flight
        // login cannot authorize a full member after its role changes.
        let _change = if save {
            Some(self.lifecycle.write().await)
        } else {
            None
        };
        let mut sessions = if save {
            Some(self.sessions.lock().await)
        } else {
            None
        };
        let mut tx = self.db.begin().await?;
        let rev = tx.revision(net).await?;
        if rev != plan.base_revision {
            return Err(STALE);
        }
        if next.name != old.name && tx.name_conflict(net, &next.name).await? {
            return Err(ApiError::Conflict("该网络名已存在"));
        }
        if next
            .policy
            .network_options
            .derp
            .as_ref()
            .is_some_and(|d| d.enabled)
        {
            let (name, secret) = tx.network_secret(net).await?;
            let name = match name {
                Some(name) => {
                    crate::auth::check_plaintext_secret(&name, "ET 网络名")
                        .map_err(|_| ApiError::Database)?;
                    name
                }
                None => format!("ln-{net}"),
            };
            crate::auth::check_plaintext_secret(&secret, "网络密钥")
                .map_err(|_| ApiError::Database)?;
            next.check_derp_identity(&name, &secret)?;
        }
        let mut targets = std::collections::HashMap::new();
        if save && next != old {
            tx.update_network(net, next).await?;
            // Vacate unique names and addresses before restoring a snapshot that swapped them.
            for (n, _) in next
                .nodes
                .iter()
                .zip(&old.nodes)
                .filter(|(n, p)| n.name != p.name || n.ip != p.ip)
            {
                tx.vacate_member(net, &n.id).await?;
            }
            for (n, previous) in next.nodes.iter().zip(&old.nodes) {
                if preview.impacts[&n.id] == Impact::Unchanged {
                    // Persist explicit inheritance choices even when they match
                    // today's defaults. No new runtime revision is necessary.
                    if n.mtu_override != previous.mtu_override
                        || n.ip != previous.ip
                        || n.name != previous.name
                    {
                        tx.save_inheritance(net, n).await?;
                    }
                    continue;
                }
                let version = tx.publish_member(net, n).await?;
                if sessions
                    .as_ref()
                    .is_some_and(|s| s.values().any(|live| live.node == n.id))
                {
                    targets.insert(n.id.clone(), version);
                }
            }
            for id in next
                .policy
                .network_options
                .credentials
                .keys()
                .filter(|id| !old.policy.network_options.credentials.contains_key(*id))
            {
                // Never revive an old full-member key on a later promotion.
                tx.forget_member_key(net, id).await?;
                if let Some(service) = self.gateway_service() {
                    // Reauthenticate on the next heartbeat even on rollback.
                    // The revocation can outlive a cancelled SQL transaction.
                    if let Some(active) = sessions
                        .as_mut()
                        .and_then(|map| map.values_mut().find(|s| s.net == net && &s.node == id))
                    {
                        active.invalidate();
                    }
                    service.revoke(net, id).await;
                }
            }
            tx.record(net, summary).await?;
        }
        tx.commit().await?;
        // Wake affected connections together, rather than starting one
        // restart per independently phased 1.5s heartbeat. Offline clients
        // still obtain the latest committed snapshot on their next login.
        if save && !preview.affected.is_empty() {
            self.monitor.publish(net, targets);
            let _ = self.deployments.send(preview.affected.clone().into());
        }
        Ok(plan.preview)
    }
}
