//! Acquire the lifecycle guard before the table whenever both are needed.
//! Reads pin a session while workers do I/O without holding the whole table.
//! Revocation, disconnect and version changes drain these readers first.
use crate::{database::StoredSample, runtime};
use layernet_core::engine::{Desired, Observed};
use serde_json::Value;
use std::{collections::HashMap, sync::Arc};
use tokio::sync::{Mutex, MutexGuard, RwLock, RwLockReadGuard, RwLockWriteGuard};
use uuid::Uuid;

pub(super) type Disconnect = Box<dyn FnOnce() + Send + Sync>;

#[derive(Default)]
pub(crate) struct SessionRegistry {
    pub(super) lifecycle: RwLock<()>,
    pub(super) table: Mutex<HashMap<Uuid, Session>>,
}

impl SessionRegistry {
    pub(super) async fn stable(&self) -> RwLockReadGuard<'_, ()> {
        self.lifecycle.read().await
    }
    pub(crate) async fn change(&self) -> RwLockWriteGuard<'_, ()> {
        self.lifecycle.write().await
    }
    pub(crate) async fn lock(&self) -> MutexGuard<'_, HashMap<Uuid, Session>> {
        self.table.lock().await
    }

    pub(super) async fn worker(
        &self,
        session: Uuid,
    ) -> Option<tokio::sync::OwnedMutexGuard<Worker>> {
        let worker = self.table.lock().await.get(&session)?.worker.clone();
        Some(worker.lock_owned().await)
    }
}

pub(super) struct CachedDesired {
    pub(super) token_digest: Vec<u8>,
    pub(super) machine_id: Uuid,
    pub(super) version: String,
    pub(super) net_revision: i64,
    pub(super) desired: Desired,
}

#[derive(Default)]
pub(super) struct Worker {
    pub(super) sample: Option<StoredSample>,
    pub(super) observed: Option<(i64, Observed)>,
}

pub(crate) struct Session {
    // Serialize callbacks for one session only. Its write acknowledgments
    // disappear with the connection, including after a failed reconnect.
    pub(super) worker: Arc<Mutex<Worker>>,
    pub(super) disconnect: Option<Disconnect>,
    pub node: String,
    pub net: String,
    pub verified: Option<i64>,
    pub error: Option<(i64, String)>,
    pub stats: Option<Arc<Value>>,
    pub(super) incidents: runtime::Incidents,
    pub(super) stats_revision: Option<i64>,
    pub(super) retry_revision: Option<i64>,
    pub updated_at: i64,
    pub profiles: HashMap<String, String>,
    pub(super) cached: Option<CachedDesired>,
}

impl Session {
    pub(crate) fn close(self) {
        if let Some(disconnect) = self.disconnect {
            disconnect();
        }
    }
    pub(crate) fn retry(&mut self, revision: i64) {
        self.retry_revision = Some(revision);
        self.invalidate();
    }

    pub fn fresh_stats(&self, revision: i64, at: i64) -> Option<&Value> {
        if self.stats_revision == Some(revision) && (0..30).contains(&(at - self.updated_at)) {
            self.stats.as_deref()
        } else {
            None
        }
    }

    pub(crate) fn invalidate(&mut self) {
        self.cached = None;
    }
}
