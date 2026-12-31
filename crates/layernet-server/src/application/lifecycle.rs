use super::{STALE, networks::insert_node};
use crate::{
    auth::{random_key, token_hash},
    control::Control,
    domain::Member,
    error::{ApiError, ApiResult},
};
use serde::Deserialize;
use serde_json::Value;
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct CreateNode {
    name: String,
    ip: Option<String>,
    mtu_override: Option<i64>,
    revision: Option<i64>,
}

pub(crate) async fn create(c: &Control, net: &str, d: CreateNode) -> ApiResult<Value> {
    let address = c.gateway.enrollment_address()?;
    let mut tx = c.db.begin().await?;
    let (rev, mut draft) = tx.blueprint(net).await?;
    if d.revision.is_some_and(|expected| expected != rev) {
        return Err(STALE);
    }
    let member = Member {
        id: Uuid::new_v4().to_string(),
        name: d.name,
        ip: draft.allocate(d.ip.as_deref())?,
        mtu_override: d.mtu_override,
    };
    draft.nodes.push(member.clone());
    draft.validate()?;
    let token = insert_node(&mut tx, net, &member).await?;
    tx.bump_network(net).await?;
    tx.record(net, &format!("添加节点 {}", member.name)).await?;
    tx.commit().await?;

    c.enroll(net, &member.id, token, &address).await
}

pub(crate) async fn rotate(c: &Control, net: &str, id: &str, revision: i64) -> ApiResult<Value> {
    let address = c.gateway.enrollment_address()?;
    let token = random_key();
    lifecycle(c, net, id, revision, Lifecycle::Rotate(&token)).await?;
    c.enroll(net, id, token, &address).await
}
pub(crate) async fn remove(c: &Control, net: &str, id: &str, revision: i64) -> ApiResult<()> {
    lifecycle(c, net, id, revision, Lifecycle::Remove).await
}
pub(crate) async fn revoke(c: &Control, net: &str, id: &str, revision: i64) -> ApiResult<()> {
    lifecycle(c, net, id, revision, Lifecycle::Revoke).await
}
#[derive(Clone, Copy)]
enum Lifecycle<'a> {
    Rotate(&'a str),
    Revoke,
    Remove,
}

async fn lifecycle(
    c: &Control,
    net: &str,
    id: &str,
    revision: i64,
    action: Lifecycle<'_>,
) -> ApiResult<()> {
    // Serialize with authentication so an online session cannot slip past deletion.
    let mut change = c.sessions.change().await;
    let mut live = change.members().await;
    if !matches!(action, Lifecycle::Revoke) && live.online(id) {
        return Err(ApiError::Conflict("请先停止该节点的管理连接"));
    }
    let mut tx = c.db.begin().await?;
    let (rev, mut bp) = tx.blueprint(net).await?;
    if rev != revision {
        return Err(STALE);
    }
    let n = bp
        .nodes
        .iter()
        .find(|n| n.id == id)
        .ok_or(ApiError::NotFound)?;
    let grant = bp.policy.network_options.credentials.contains_key(id);
    let summary = match action {
        Lifecycle::Revoke => {
            if !tx.revoke_node(net, id, &token_hash(&random_key())).await? {
                return Err(ApiError::Conflict("节点授权已撤销"));
            }
            format!("撤销节点 {} 的管理和 Gateway 授权", n.name)
        }
        Lifecycle::Rotate(token) => {
            tx.rotate_node(net, id, &token_hash(token)).await?;
            format!("轮换节点 {} 的接入凭据和节点身份", n.name)
        }
        Lifecycle::Remove => {
            let msg = format!("移除节点 {}", n.name);
            bp.nodes.retain(|n| n.id != id);
            bp.policy.overrides.remove(id);
            bp.validate().map_err(|_| {
                ApiError::Conflict(
                    "节点仍有关联资源，请先解除凭证、手动对端、路由、服务和 VPN 引用",
                )
            })?;
            tx.delete_node(net, id).await?;
            msg
        }
    };
    // Only the public identity survives rotation or revocation. A newly
    // authenticated session can use it to identify a saved ET instance.
    if grant
        && !matches!(action, Lifecycle::Remove)
        && let Some((_, key)) = tx.subject_keys(net, &[&format!("grant/{id}")]).await?.pop()
    {
        let public = layernet_easytier::grant_public_key(&key).ok_or(ApiError::Database)?;
        tx.remember_grant_owner(net, id, &public).await?;
    }
    tx.forget_node_keys(net, id).await?;
    // A temporary grant is distributed to the full members. Reconcile its
    // withdrawal/reissue without changing the node's role to full membership.
    let mut refresh = Vec::new();
    if grant {
        refresh = tx.other_active_nodes(net, id).await?;
        refresh.retain(|other| !bp.policy.network_options.credentials.contains_key(other));
        tx.bump_nodes(net, &refresh).await?;
    }
    tx.save_policy(net, &bp.policy).await?;
    tx.record(net, &summary).await?;
    let retire = c.gateway.service().is_some() && !tx.has_managed_nodes(net).await?;
    // Hold the same lock as authenticate() across invalidation and commit.
    // A failed/cancelled transaction may disconnect a peer, but a committed
    // revocation can never leave an old handle admitted.
    live.disconnect(id);
    if let Some(gateway) = c.gateway.service() {
        gateway.revoke(net, id).await;
        if retire {
            gateway.remove(net).await;
        }
    }
    tx.commit().await?;
    c.monitor.supersede(net, id, &refresh);
    drop(live);
    c.notifications.deploy(refresh);
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Activation {
    revision: i64,
    instance_id: String,
    confirm_name: String,
}

pub(crate) async fn activate(
    c: &Control,
    net: &str,
    id: String,
    approval: Activation,
) -> ApiResult<()> {
    let mut change = c.sessions.change().await;
    let mut sessions = change.members().await;
    let mut tx = c.db.begin().await?;
    let target = tx.node_status(net, &id).await?;
    let Some(instance) = target.et_instance.filter(|_| target.observing) else {
        return Err(ApiError::NotFound);
    };
    let version = target.node_revision;
    let name = target.name;
    if approval.revision != target.network_revision {
        return Err(STALE);
    }
    if instance != approval.instance_id || name != approval.confirm_name {
        return Err("请核对原 ET 实例 ID 和节点名称".into());
    }
    let active = sessions
        .member(net, &id)
        .ok_or(ApiError::Conflict("必须先以仅观察模式接入客户端"))?;
    if !active.reviewed(version) {
        return Err(ApiError::Conflict("尚未完成实例归属检查，不能开启同步"));
    }
    tx.activate(net, &id).await?;
    tx.record(net, &format!("确认接管节点 {name}")).await?;
    tx.commit().await?;
    c.monitor.advance_target(net, &id, version);
    drop(sessions);
    c.notifications.deploy(vec![id]);

    Ok(())
}

impl Control {
    pub async fn retry_node(&self, net: &str, id: &str, revision: i64) -> ApiResult<()> {
        let mut change = self.sessions.change().await;
        let mut sessions = change.members().await;
        let mut tx = self.db.begin().await?;
        let target = tx.node_status(net, id).await?;
        let version = target.node_revision;
        if target.network_revision != revision {
            return Err(STALE);
        }
        let failed = sessions.member(net, id).filter(|s| s.failed(version));
        let Some(active) = failed.filter(|_| !target.observing) else {
            return Err(ApiError::Conflict(
                "仅可重试已开启同步且当前版本下发失败的在线节点",
            ));
        };
        // A deliberate retry gets its own version. An old report cannot confirm it.
        tx.retry_node(net, id).await?;
        tx.record(net, &format!("手动重新下发节点 {}", target.name))
            .await?;
        tx.commit().await?;
        self.monitor.advance_target(net, id, version);
        active.retry(version + 1);
        drop(sessions);
        self.notifications.deploy(vec![id.to_owned()]);
        Ok(())
    }
}
#[cfg(test)]
#[tokio::test]
async fn revoke_serializes_with_first_login_and_rejects_late_heartbeats() {
    use layernet_easytier::Handler;
    let (c, token, id) = crate::control::tests::fixture().await;
    let (rev, _) = c.blueprint("a").await.unwrap();
    let (machine, sid) = (Uuid::new_v4(), Uuid::new_v4());
    let (_, revoked) = tokio::join!(
        c.desired(&token, machine, sid, "2.7.2", None),
        lifecycle(&c, "a", &id, rev, Lifecycle::Revoke)
    );
    revoked.unwrap();
    assert!(
        c.desired(&token, machine, sid, "2.7.2", None)
            .await
            .is_none()
    );
    let node = c.node("a", &id).await.unwrap();
    assert!(node.revoked && !node.online);
    assert_eq!(c.blueprint("a").await.unwrap().0, rev + 1);
}
