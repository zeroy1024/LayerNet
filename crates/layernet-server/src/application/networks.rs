use super::STALE;
use crate::{
    auth::{random_key, token_hash},
    control::{Control, Network},
    database::{ImportConflict, Transaction},
    domain::{Blueprint, Member, Preview},
    error::{ApiError, ApiResult},
};
use layernet_core::policy::{Policy, Settings};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use uuid::Uuid;

pub(crate) async fn list(c: &Control) -> ApiResult<Value> {
    let mut inventory =
        json!({"networks":c.overview().await?,"management_addr":c.gateway.address()});
    if let Some(service) = c.gateway.service() {
        inventory["gateway"] =
            json!({"address":service.address(),"relay_data":service.relay_data()});
    }
    Ok(inventory)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct NewNetwork {
    name: String,
    cidr: String,
    mtu: Option<u32>,
}

pub(crate) async fn create(c: &Control, d: NewNetwork) -> ApiResult<Network> {
    let draft = Blueprint {
        name: d.name,
        cidr: d.cidr,
        mtu: d.mtu.unwrap_or(layernet_core::DEFAULT_MTU).into(),
        // Only new networks opt in. Imported and persisted policies keep their own flags.
        policy: Policy {
            defaults: Settings {
                udp_punch: true,
                tcp_punch: true,
                ..Settings::default()
            },
            ..Policy::default()
        },
        nodes: vec![],
    };
    let (net, _) = c.import(draft, "创建网络").await?;
    c.network(&net).await
}

pub(crate) async fn delete(c: &Control, net: &str, revision: i64) -> ApiResult<()> {
    let mut tx = c.db.begin().await?;
    let (rev, draft) = tx.blueprint(net).await?;
    if revision != rev {
        return Err(STALE);
    }
    if !draft.nodes.is_empty() {
        return Err(ApiError::Conflict("请先移除网络内节点"));
    }
    tx.event(net, None, "audit", "删除空网络").await?;
    tx.delete_network(net).await?;
    tx.commit().await?;
    Ok(())
}

pub(crate) async fn preview_import(c: &Control, plan: Blueprint) -> ApiResult<Preview> {
    let mut warnings = plan.validate()?;
    if !plan.nodes.is_empty() {
        c.gateway.enrollment_address()?;
    }
    duplicate_check(c, &plan).await?;
    warnings.push("仅创建独立网络与新凭据，不会连接或接管旧节点。".into());
    Ok(Preview {
        affected: plan.nodes.iter().map(|n| n.id.clone()).collect(),
        impacts: Default::default(),
        warnings,
    })
}

async fn duplicate_check(c: &Control, plan: &Blueprint) -> ApiResult<()> {
    match c.db.import_conflicts(plan).await? {
        Some(ImportConflict::Name) => Err(ApiError::Conflict("该网络名已存在")),
        Some(ImportConflict::Node) => Err(ApiError::Conflict("该节点 ID 已导入，请勿重复导入")),
        None => Ok(()),
    }
}

pub(crate) async fn import_network(c: &Control, plan: Blueprint) -> ApiResult<Value> {
    let address = if plan.nodes.is_empty() {
        String::new()
    } else {
        c.gateway.enrollment_address()?
    };
    let (id, tokens) = c.import(plan, "从离线草稿创建独立网络").await?;
    let net = c.network(&id).await?;
    let members: HashMap<_, _> = net.nodes.iter().map(|n| (n.id.as_str(), n)).collect();
    let mut entries = vec![];
    for (id, token) in tokens {
        let node = members.get(id.as_str()).ok_or(ApiError::NotFound)?;
        entries.push(
            json!({"node":node,"management_url":format!("tcp://{address}/{token}"),"token":token}),
        );
    }
    Ok(json!({"network":net,"enrollments":entries}))
}

pub(crate) async fn ensure_network(c: &Control, net: &str) -> ApiResult<()> {
    if !c.db.network_exists(net).await? {
        return Err(ApiError::NotFound);
    }
    Ok(())
}

pub(super) async fn insert_node(tx: &mut Transaction, net: &str, n: &Member) -> ApiResult<String> {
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
}
