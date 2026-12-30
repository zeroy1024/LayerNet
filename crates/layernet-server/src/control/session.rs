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
    pub(crate) async fn change(&self) -> SessionChange<'_> {
        SessionChange {
            registry: self,
            _lifecycle: self.lifecycle.write().await,
        }
    }
    pub(super) async fn lock(&self) -> MutexGuard<'_, HashMap<Uuid, Session>> {
        self.table.lock().await
    }

    #[cfg(test)]
    pub(crate) async fn lock_wait(&self) -> std::time::Duration {
        let start = std::time::Instant::now();
        let _guard = self.lock().await;
        start.elapsed()
    }

    pub(crate) async fn online_count(&self) -> usize {
        self.lock().await.len()
    }

    pub(crate) async fn profiles(&self) -> Profiles<'_> {
        Profiles(self.lock().await)
    }

    // Observers need no access to profiles, authentication or live workers.
    // Stats are immutable after receipt. Share them without deep-copying JSON.
    pub(crate) async fn observations(&self) -> HashMap<String, Observation> {
        self.lock()
            .await
            .values()
            .map(|s| {
                (
                    s.node.clone(),
                    Observation {
                        updated_at: s.updated_at,
                        verified: s.verified,
                        error_revision: s.error.as_ref().map(|(revision, _)| *revision),
                        stats_revision: s.stats_revision,
                        stats: s.stats.clone(),
                    },
                )
            })
            .collect()
    }

    pub(super) async fn worker(
        &self,
        session: Uuid,
    ) -> Option<tokio::sync::OwnedMutexGuard<Worker>> {
        let worker = self.table.lock().await.get(&session)?.worker.clone();
        Some(worker.lock_owned().await)
    }
}

// Commands that mutate membership must take the lifecycle writer first.
// Borrow it for the lifetime of the table access, never the other way round.
pub(crate) struct SessionChange<'a> {
    registry: &'a SessionRegistry,
    _lifecycle: RwLockWriteGuard<'a, ()>,
}

impl SessionChange<'_> {
    pub(crate) async fn members(&mut self) -> Members<'_> {
        Members(self.registry.lock().await)
    }

    pub(crate) async fn invalidate_all(&mut self) {
        for session in self.registry.lock().await.values_mut() {
            session.invalidate();
        }
    }
}

pub(crate) struct Members<'a>(MutexGuard<'a, HashMap<Uuid, Session>>);

impl Members<'_> {
    pub(crate) fn online(&self, node: &str) -> bool {
        self.0.values().any(|s| s.node == node)
    }

    pub(crate) fn member(&mut self, net: &str, node: &str) -> Option<&mut Session> {
        self.0.values_mut().find(|s| s.net == net && s.node == node)
    }

    pub(crate) fn disconnect(&mut self, node: &str) {
        if let Some(sid) = self
            .0
            .iter()
            .find(|(_, s)| s.node == node)
            .map(|(sid, _)| *sid)
            && let Some(active) = self.0.remove(&sid)
        {
            active.close();
        }
    }
}

/// The caller retains this guard across policy lookup and the export audit.
pub(crate) struct Profiles<'a>(MutexGuard<'a, HashMap<Uuid, Session>>);

impl Profiles<'_> {
    pub(crate) fn verified(
        &self,
        net: &str,
        node: &str,
        revision: i64,
        client: &str,
    ) -> Option<&str> {
        self.0
            .values()
            .find(|s| {
                s.net == net
                    && s.node == node
                    && s.verified == Some(revision)
                    && s.error.is_none()
                    && s.fresh_stats(revision, crate::now()).is_some()
            })
            .and_then(|s| s.profiles.get(client))
            .filter(|text| !text.is_empty())
            .map(String::as_str)
    }
}

pub(crate) struct Observation {
    pub updated_at: i64,
    pub verified: Option<i64>,
    pub error_revision: Option<i64>,
    stats_revision: Option<i64>,
    stats: Option<Arc<Value>>,
}

impl Observation {
    pub(crate) fn fresh_stats(&self, revision: i64, at: i64) -> Option<&Value> {
        self.stats
            .as_deref()
            .filter(|_| fresh(self.stats_revision, self.updated_at, revision, at))
    }
}

fn fresh(stats_revision: Option<i64>, updated_at: i64, revision: i64, at: i64) -> bool {
    stats_revision == Some(revision) && (0..30).contains(&(at - updated_at))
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
    pub(super) links: runtime::quality::Monitor,
    pub(super) sample: Option<StoredSample>,
    pub(super) observed: Option<(i64, Observed)>,
}

pub(crate) struct Session {
    // Serialize callbacks for one session only. Its write acknowledgments
    // disappear with the connection, including after a failed reconnect.
    pub(super) worker: Arc<Mutex<Worker>>,
    pub(super) disconnect: Option<Disconnect>,
    pub(super) node: String,
    pub(super) net: String,
    pub(super) verified: Option<i64>,
    pub(super) error: Option<(i64, String)>,
    pub(super) stats: Option<Arc<Value>>,
    pub(super) quality: Arc<runtime::quality::Reports>,
    pub(super) stats_revision: Option<i64>,
    pub(super) retry_revision: Option<i64>,
    pub(super) updated_at: i64,
    pub(super) profiles: HashMap<String, String>,
    pub(super) cached: Option<CachedDesired>,
}

impl Session {
    pub(crate) fn reviewed(&self, revision: i64) -> bool {
        match &self.error {
            Some((v, msg)) => *v == revision && layernet_easytier::migration_reviewed(msg),
            None => self.verified == Some(revision),
        }
    }

    pub(crate) fn failed(&self, revision: i64) -> bool {
        self.error.as_ref().is_some_and(|(v, _)| *v == revision)
    }

    pub(super) fn close(self) {
        if let Some(disconnect) = self.disconnect {
            disconnect();
        }
    }
    pub(crate) fn retry(&mut self, revision: i64) {
        self.retry_revision = Some(revision);
        self.invalidate();
    }

    pub(super) fn fresh_stats(&self, revision: i64, at: i64) -> Option<&Value> {
        if fresh(self.stats_revision, self.updated_at, revision, at) {
            self.stats.as_deref()
        } else {
            None
        }
    }

    pub(crate) fn invalidate(&mut self) {
        self.cached = None;
    }
}
