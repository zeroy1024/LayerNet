//! The only conversion between ET management callbacks and controller operations.
use super::{Control, session::Disconnect};
use async_trait::async_trait;
use layernet_core::engine::{Desired, Observed};
use layernet_easytier::{Handler, gateway::Gateway};
use serde_json::Value;
use std::{collections::HashMap, sync::Arc};
use uuid::Uuid;
#[async_trait]
impl Handler for Control {
    fn remote_management(&self) -> bool {
        !self.gateway.listen().ip().is_loopback()
    }
    fn heartbeat_seen(&self) {
        self.monitor.heartbeat();
    }
    fn reconcile_observed(&self, elapsed: std::time::Duration, rebuild: bool, failed: bool) {
        self.monitor.reconcile(elapsed, rebuild, failed);
    }

    fn gateway(&self) -> Option<Arc<Gateway>> {
        self.gateway.service()
    }

    fn changes(&self) -> tokio::sync::broadcast::Receiver<Arc<[String]>> {
        self.notifications.deployments.subscribe()
    }

    async fn desired(
        &self,
        token: &str,
        machine: Uuid,
        session: Uuid,
        version: &str,
        socket: Option<&layernet_easytier::Link>,
    ) -> Option<Desired> {
        match self
            .authenticate(token, machine, session, version, || {
                socket
                    .cloned()
                    .map(|link| Box::new(move || link.close()) as Disconnect)
            })
            .await
        {
            Ok(next) => {
                if next.is_none() {
                    self.monitor.count("et_denied");
                }
                next
            }
            Err(_) => {
                tracing::error!("无法读取节点目标配置，暂停同步");
                None
            }
        }
    }

    async fn report(&self, session: Uuid, revision: i64, result: Result<Observed, String>) {
        self.record_report(session, revision, result).await;
    }
    async fn clear_telemetry(&self, session: Uuid, revision: i64) {
        self.expire_telemetry(session, revision).await;
    }
    async fn telemetry(
        &self,
        session: Uuid,
        revision: i64,
        stats: Value,
        profiles: HashMap<String, String>,
    ) {
        self.record_telemetry(session, revision, stats, profiles, crate::now())
            .await;
    }
    async fn can_patch_connectors(&self, session: Uuid, revision: i64) -> bool {
        let _stable = self.sessions.stable().await;
        let node = self
            .sessions
            .lock()
            .await
            .get(&session)
            .filter(|s| {
                s.cached.as_ref().is_some_and(|cached| {
                    !cached.desired.observing && cached.desired.revision == revision
                })
            })
            .map(|s| s.node.clone());
        let Some(id) = node else { return false };
        match self.db.heartbeat(&id).await {
            Ok(Some(row)) => !row.observing && row.node_revision == revision,
            Ok(None) => false,
            Err(_) => {
                tracing::warn!("无法核对 Gateway 连接器的节点状态");
                false
            }
        }
    }
    async fn disconnected(&self, session: Uuid) {
        self.disconnect(session).await;
    }
}
