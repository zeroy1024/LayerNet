//! Coalesce committed revision notifications with periodic heartbeats.
use super::{Desired, Service};
use std::sync::Arc;
use tokio::sync::broadcast;
impl Service {
    // Heartbeats and post-commit notifications race. Never put an older
    // snapshot back on the queue or lose a heartbeat's read-only resample.
    pub(super) fn enqueue(&self, next: Desired, heartbeat: bool) {
        self.updates.send_if_modified(|current| {
            if current.as_ref().is_some_and(|prev| {
                prev.revision > next.revision || (!heartbeat && prev.revision == next.revision)
            }) {
                return false;
            }
            *current = Some(next);
            true
        });
    }

    pub(super) async fn push_changes(&self, mut rx: broadcast::Receiver<Arc<[String]>>) {
        loop {
            let ids = match rx.recv().await {
                Ok(ids) => Some(ids),
                Err(broadcast::error::RecvError::Lagged(_)) => None,
                Err(broadcast::error::RecvError::Closed) => break,
            };
            let Some(identity) = self.identity.get() else {
                continue;
            };
            let Some(id) = self.updates.borrow().as_ref().map(|d| d.node_id) else {
                continue;
            };
            if ids.is_some_and(|ids| !ids.contains(&id.to_string())) {
                continue;
            }
            if let Some(next) = self
                .handler
                .desired(
                    &identity.token,
                    identity.machine,
                    self.session,
                    &identity.version,
                    self.socket.as_ref(),
                )
                .await
                && next.node_id == id
            {
                self.enqueue(next, false);
            }
        }
    }
}
