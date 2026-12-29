//! Dashboard invalidations and node wake-ups have different consumers.
//! Neither channel carries credentials or durable desired state.
use std::sync::Arc;
use tokio::sync::{Semaphore, broadcast};

const MAX_STREAMS: usize = 64;
pub(crate) struct Notifications {
    pub updates: broadcast::Sender<String>,
    pub deployments: broadcast::Sender<Arc<[String]>>,
    pub streams: Arc<Semaphore>,
}
impl Default for Notifications {
    fn default() -> Self {
        Self {
            updates: broadcast::channel(256).0,
            deployments: broadcast::channel(32).0,
            streams: Arc::new(Semaphore::new(MAX_STREAMS)),
        }
    }
}
impl Notifications {
    pub fn active_streams(&self) -> usize {
        MAX_STREAMS - self.streams.available_permits()
    }
    pub fn deploy(&self, nodes: Vec<String>) {
        if !nodes.is_empty() {
            let _ = self.deployments.send(nodes.into());
        }
    }
}
