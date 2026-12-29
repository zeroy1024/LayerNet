//! EasyTier 2.7.2 reverse management RPC, encrypted management sessions with opt-in remote TCP.
mod advanced;
mod compile;
mod derp;
mod firewall;
pub mod gateway;
mod gateway_connector;
mod managed;
mod management;
pub use management::run;

/// Official management protocol and client used by this adapter.
pub const ET_VERSION: &str = "2.7.2";
pub mod policy;
mod reconcile;
pub use reconcile::rpc_totals;

const NO_INSTANCE: &str = "仅观察 · 未发现原实例，确认后将按暂存配置创建";
const DIFFERENT_CONFIG: &str = "仅观察 · 原实例与目标配置有差异，尚未写入";
/// Only a completed read-only comparison or an explicitly empty instance
/// list permits the administrator to confirm an adoption. Other errors block it.
pub fn migration_reviewed(message: &str) -> bool {
    matches!(message, NO_INSTANCE | DIFFERENT_CONFIG)
}
mod link;
mod telemetry;
mod transport;
pub use link::Link;

use async_trait::async_trait;
pub use layernet_core::engine::{Desired, Observed};
use std::{sync::Arc, time::Duration};
use tokio::sync::broadcast;
use uuid::Uuid;

#[async_trait]
pub trait Handler: Send + Sync {
    fn remote_management(&self) -> bool {
        false
    }
    fn heartbeat_seen(&self) {}
    fn reconcile_observed(&self, _elapsed: Duration, _rebuild: bool, _failed: bool) {}
    fn gateway(&self) -> Option<Arc<gateway::Gateway>> {
        None
    }

    /// Notifications carry only affected member IDs. Credentials and the
    /// current revision must be checked again before each publication.
    fn changes(&self) -> broadcast::Receiver<Arc<[String]>>;
    async fn desired(
        &self,
        token: &str,
        machine_id: Uuid,
        session: Uuid,
        version: &str,
        socket: Option<&Link>,
    ) -> Option<Desired>;
    async fn report(&self, session: Uuid, revision: i64, result: Result<Observed, String>);
    async fn telemetry(
        &self,
        _session: Uuid,
        _revision: i64,
        _stats: serde_json::Value,
        _profiles: std::collections::HashMap<String, String>,
    ) {
    }
    async fn clear_telemetry(&self, _session: Uuid, _revision: i64) {}
    async fn can_patch_connectors(&self, _session: Uuid, _revision: i64) -> bool {
        false
    }
    async fn disconnected(&self, session: Uuid);
}
