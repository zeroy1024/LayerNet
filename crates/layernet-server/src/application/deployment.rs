//! Each edit is one transaction over a complete, secret-free network snapshot.
//! History never contains join URLs, network identities or WireGuard key material.
use crate::{
    control::Control,
    database::Transaction,
    domain::{Blueprint, ChangePlan, Preview},
    error::{ApiError, ApiResult},
};
use layernet_core::engine::Impact;
use std::collections::HashMap;

pub const STALE: ApiError = ApiError::Conflict("配置已有更新，请刷新后重新预览");
impl Control {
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
            Some(self.sessions.change().await)
        } else {
            None
        };
        let mut sessions = if save {
            Some(self.sessions.lock().await)
        } else {
            None
        };
        let mut tx = self.db.begin().await?;
        check_current(&mut tx, net, &plan).await?;
        let mut targets = HashMap::new();
        if save && next != old {
            targets = persist_members(&mut tx, net, &plan, |node| {
                sessions
                    .as_ref()
                    .is_some_and(|s| s.values().any(|live| live.node == node))
            })
            .await?;
            for id in next
                .policy
                .network_options
                .credentials
                .keys()
                .filter(|id| !old.policy.network_options.credentials.contains_key(*id))
            {
                // Never revive an old full-member key on a later promotion.
                tx.forget_member_key(net, id).await?;
                if let Some(service) = self.gateway.service() {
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
            self.notifications.deploy(preview.affected.clone());
        }
        Ok(plan.preview)
    }
}

// Preview and commit both check persisted constraints. The intervening
// compilation ran without a database transaction or a lifecycle lock.
async fn check_current(tx: &mut Transaction, net: &str, plan: &ChangePlan) -> ApiResult<()> {
    let (old, next) = (&plan.before, &plan.target);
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
        crate::auth::check_plaintext_secret(&secret, "网络密钥").map_err(|_| ApiError::Database)?;
        next.check_derp_identity(&name, &secret)?;
    }

    Ok(())
}

async fn persist_members(
    tx: &mut Transaction,
    net: &str,
    plan: &ChangePlan,
    online: impl Fn(&str) -> bool,
) -> ApiResult<HashMap<String, i64>> {
    let (old, next, preview) = (&plan.before, &plan.target, &plan.preview);
    let mut targets = HashMap::new();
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
        if online(&n.id) {
            targets.insert(n.id.clone(), version);
        }
    }

    Ok(targets)
}
