//! Shared control plane state. Callbacks and transport concerns live in handler.
mod admission;
mod desired;
mod handler;
mod inventory;
mod notification;
#[cfg(test)]
mod publication_tests;
mod report;
mod session;
mod telemetry;
#[cfg(test)]
pub(crate) mod tests;

use crate::{
    auth::Auth,
    database::Database,
    error::{ApiError, ApiResult},
    plan, runtime,
};
pub use inventory::{Network, Node};
use notification::Notifications;
pub(crate) use session::Session;
use session::SessionRegistry;
use sha2::{Digest, Sha256};
use std::{net::SocketAddr, sync::Arc};
use tokio::sync::Mutex;
use uuid::Uuid;

pub fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

pub fn token_hash(token: &str) -> Vec<u8> {
    Sha256::digest(token.as_bytes()).to_vec()
}

pub fn random_key() -> String {
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

#[derive(Clone)]
pub struct Control {
    pub(crate) backups: Arc<crate::maintenance::Backups>,
    pub(crate) monitor: crate::observability::Monitor,
    pub entry: tokio::sync::watch::Sender<crate::gateway::Entry>,
    pub(crate) db: Database,
    pub(crate) history: crate::history::Cache,

    pub management_listen: SocketAddr,
    // Only live connections may attest a persisted revision after restart.
    pub(crate) sessions: Arc<SessionRegistry>,
    pub auth: Auth,
    pub(crate) notifications: Arc<Notifications>,
    windows: Arc<Mutex<runtime::Windows>>,
}
impl Control {
    pub fn new(storage: Database, management_addr: SocketAddr, auth: Auth) -> Self {
        Self {
            backups: Default::default(),
            monitor: Default::default(),
            history: Default::default(),
            entry: tokio::sync::watch::Sender::new(Default::default()),
            db: storage,
            management_listen: management_addr,

            sessions: Default::default(),
            auth,
            notifications: Default::default(),
            windows: Default::default(),
        }
    }

    async fn disconnect(&self, session: Uuid) {
        let _change = self.sessions.change().await;
        let active = self.sessions.lock().await.remove(&session);
        if let Some(active) = active {
            self.monitor.leave(&active.node);
            self.note(&active.net, &active.node, "offline", "管理连接断开")
                .await;
        }
    }
    async fn current(&self, node: &str, revision: i64) -> bool {
        match self.db.current_revision(node).await {
            Ok(current) => current == Some(revision),
            Err(_) => {
                tracing::warn!("无法核对回报版本");
                false
            }
        }
    }
    async fn note(&self, net: &str, node: &str, kind: &str, message: &str) {
        if self.db.node_event(net, node, kind, message).await.is_err() {
            tracing::warn!("事件未写入")
        }
        let _ = self.notifications.updates.send(format!("node:{net}"));
    }
    pub async fn retry_node(&self, net: &str, id: &str, revision: i64) -> ApiResult<()> {
        let _change = self.sessions.change().await;
        let mut sessions = self.sessions.lock().await;
        let mut tx = self.db.begin().await?;
        let target = tx.node_status(net, id).await?;
        let version = target.node_revision;
        if target.network_revision != revision {
            return Err(plan::STALE);
        }
        let failed = sessions.values_mut().find(|s| {
            s.node == id && s.net == net && s.error.as_ref().is_some_and(|(v, _)| *v == version)
        });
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
        active.retry(version + 1);
        drop(sessions);
        self.notifications.deploy(vec![id.to_owned()]);
        Ok(())
    }

    pub async fn housekeeping(&self) {
        let mut timer = tokio::time::interval(std::time::Duration::from_secs(3600));
        loop {
            timer.tick().await;
            let mut clean = true;
            let at = now();
            if self
                .db
                .prune_monitor(at - 7 * 86400, at - 90 * 86400)
                .await
                .is_err()
            {
                clean = false;
                tracing::warn!("无法清理控制面历史");
            }
            if self.db.prune_samples(at / 60 - 7 * 1440).await.is_err() {
                clean = false;
                tracing::warn!("无法轮换采样历史");
            }
            if self.db.prune_activity(at - 30 * 86400).await.is_err() {
                clean = false;
                tracing::warn!("无法轮换事件历史");
            }
            if self.db.prune_audit(at - 180 * 86400).await.is_err() {
                clean = false;
                tracing::warn!("无法轮换过期操作记录");
            }
            if self.db.prune_revisions().await.is_err() {
                clean = false;
                tracing::warn!("无法轮换配置版本历史");
            }
            self.monitor.cleaned(clean);
        }
    }
}
