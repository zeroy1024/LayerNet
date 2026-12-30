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

use crate::now;
use crate::{auth::Auth, database::Database, runtime};
pub use inventory::{Network, Node};
use notification::Notifications;
use session::Session;
use session::SessionRegistry;
use std::{net::SocketAddr, sync::Arc};
use tokio::sync::Mutex;
use uuid::Uuid;

#[derive(Clone)]
pub struct Control {
    pub(crate) backups: Arc<crate::maintenance::Backups>,
    pub(crate) monitor: crate::observability::Monitor,
    pub(crate) gateway: crate::gateway::GatewayManager,
    pub(crate) db: Database,
    pub(crate) traffic_history: runtime::traffic_history::Cache,

    // Only live connections may attest a persisted revision after restart.
    pub(crate) sessions: Arc<SessionRegistry>,
    pub auth: Auth,
    pub(crate) notifications: Arc<Notifications>,
    windows: Arc<Mutex<runtime::Windows>>,
    pub(crate) links: Arc<Mutex<runtime::quality::history::History>>,
}
impl Control {
    pub fn new(storage: Database, management_addr: SocketAddr, auth: Auth) -> Self {
        Self {
            backups: Default::default(),
            monitor: Default::default(),
            traffic_history: Default::default(),
            gateway: crate::gateway::GatewayManager::new(management_addr),
            db: storage,
            sessions: Default::default(),
            auth,
            notifications: Default::default(),
            windows: Default::default(),
            links: Default::default(),
        }
    }

    async fn disconnect(&self, session: Uuid) {
        let _change = self.sessions.change().await;
        let active = self.sessions.lock().await.remove(&session);
        if let Some(active) = active {
            self.monitor.leave(&active.node);
            if let Some(revision) = active.stats_revision {
                let mut worker = active.worker.lock().await;
                let update = worker.links.reset(now(), "来源节点离线");
                self.record_links(&active.net, &active.node, revision, update, &mut worker)
                    .await;
            }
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
    pub async fn housekeeping(&self) {
        tokio::join!(self.retention(), self.maintain_links());
    }
    async fn retention(&self) {
        let mut timer = tokio::time::interval(std::time::Duration::from_secs(3600));
        loop {
            timer.tick().await;
            let mut clean = true;
            let at = now();
            if self.db.prune_link_history(at).await.is_err() {
                clean = false;
                tracing::warn!("无法轮换链路质量历史");
            }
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
