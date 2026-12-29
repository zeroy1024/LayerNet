//! An authenticated heartbeat may reuse a target only while both revisions,
//! machine, credentials, client version and observation mode still match.
use super::{
    Control, Session, desired,
    session::{CachedDesired, Disconnect},
};
use crate::auth::token_hash;
use layernet_core::engine::Desired;
use std::collections::HashMap;
use uuid::Uuid;

impl Control {
    async fn cached_desired(
        &self,
        digest: &[u8],
        machine: Uuid,
        session: Uuid,
        version: &str,
    ) -> anyhow::Result<Option<Desired>> {
        // Read the revision without pinning the session table during database I/O.
        let node = self
            .sessions
            .lock()
            .await
            .get(&session)
            .filter(|live| live.cached.is_some())
            .map(|live| live.node.clone());
        if let Some(node) = node
            && let Some(row) = self.db.heartbeat(&node).await?
            && row.token_digest == digest
            && let Some(live) = self.sessions.lock().await.get(&session)
            && live.node == node
            && let Some(cached) = &live.cached
            && cached.token_digest == digest
            && cached.machine_id == machine
            && cached.version == version
            && row.node_revision == cached.desired.revision
            && row.network_revision == cached.net_revision
            && row.observing == cached.desired.observing
        {
            return Ok(Some(cached.desired.clone()));
        }

        Ok(None)
    }
    pub(super) async fn authenticate(
        &self,
        token: &str,
        machine: Uuid,
        session: Uuid,
        version: &str,
        disconnect: impl FnOnce() -> Option<Disconnect>,
    ) -> anyhow::Result<Option<Desired>> {
        if token.len() != 64
            || machine.is_nil()
            || version.len() > 96
            || version.chars().any(char::is_control)
        {
            return Ok(None);
        }
        let digest = token_hash(token);
        let _stable = self.sessions.stable().await;
        if let Some(next) = self
            .cached_desired(&digest, machine, session, version)
            .await?
        {
            return Ok(Some(next));
        }
        let mut sessions = self.sessions.lock().await;
        let mut tx = self.db.begin().await?;
        let target = tx.target(&digest).await?;
        let Some(t) = target else { return Ok(None) };
        let machine_id = machine.to_string();
        if t.machine_id
            .as_ref()
            .is_some_and(|bound| bound != &machine_id)
            || sessions
                .iter()
                .any(|(sid, s)| (*sid == session) != (s.node == t.id))
        {
            return Ok(None);
        }
        let retry = sessions
            .get(&session)
            .is_some_and(|s| s.retry_revision == Some(t.revision));
        let bind = t.machine_id.is_none() || t.version.as_deref() != Some(version);
        let net_revision = t.network_revision;
        let node = t.id.clone();
        let desired = desired::build(&mut tx, t, retry).await?;
        if bind {
            tx.bind_machine(&node, &machine_id, version).await?;
        }
        let first = !sessions.contains_key(&session);
        if first {
            tx.event(
                &desired.network_id,
                Some(&node),
                "online",
                &format!("{} 已连接", desired.hostname),
            )
            .await?;
        }
        tx.commit().await?;
        if let Some(service) = self.gateway.service() {
            service.authorize(&desired).await?;
        }
        if first {
            let _ = self
                .notifications
                .updates
                .send(format!("node:{}", desired.network_id));
        }
        let cached = CachedDesired {
            token_digest: digest,
            machine_id: machine,
            version: version.to_owned(),
            net_revision,
            desired: desired.clone(),
        };
        if let Some(live) = sessions.get_mut(&session) {
            live.cached = Some(cached);
        } else {
            self.monitor.join(&node);
            sessions.insert(
                session,
                Session {
                    worker: Default::default(),
                    disconnect: disconnect(),
                    net: desired.network_id.clone(),
                    stats: None,
                    incidents: Default::default(),
                    stats_revision: None,
                    retry_revision: None,
                    updated_at: 0,
                    profiles: HashMap::new(),
                    node,
                    verified: None,
                    error: None,
                    cached: Some(cached),
                },
            );
        }
        Ok(Some(desired))
    }
}
