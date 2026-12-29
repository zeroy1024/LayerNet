use super::{Control, now, session::Worker};
use crate::database::StoredSample;
use serde_json::Value;
use std::{collections::HashMap, sync::Arc};
use uuid::Uuid;
impl Control {
    pub(super) async fn expire_telemetry(&self, session: Uuid, revision: i64) {
        let _stable = self.sessions.stable().await;
        let Some(mut worker) = self.sessions.worker(session).await else {
            return;
        };
        let mut sessions = self.sessions.lock().await;
        if let Some(active) = sessions.get_mut(&session)
            && active.stats_revision.is_some_and(|v| v <= revision)
        {
            worker.sample = None;
            let _ = self
                .notifications
                .updates
                .send(format!("stats:{}", active.net));
            active.incidents = Default::default();
            active.stats = None;
            active.stats_revision = None;
            active.updated_at = 0;
            active.profiles.clear();
        }
    }

    pub(super) async fn record_telemetry(
        &self,
        session: Uuid,
        revision: i64,
        stats: Value,
        profiles: HashMap<String, String>,
    ) {
        let _stable = self.sessions.stable().await;
        let Some(mut worker) = self.sessions.worker(session).await else {
            return;
        };
        let stamp = now();
        let (node, net, previous, mut incidents, peers) = {
            let sessions = self.sessions.lock().await;
            let active = &sessions[&session];
            let continuous = active.stats_revision == Some(revision)
                && stats["counter_epoch"].is_string()
                && active
                    .stats
                    .as_ref()
                    .is_some_and(|s| s["counter_epoch"] == stats["counter_epoch"]);
            let previous = if continuous { active.updated_at } else { 0 };
            let incidents = if continuous {
                active.incidents.clone()
            } else {
                Default::default()
            };
            let peers = if stats["peers"]
                .as_array()
                .is_some_and(|rows| !rows.is_empty())
            {
                sessions
                    .iter()
                    .filter(|(key, other)| **key != session && other.net == active.net)
                    .filter_map(|(_, other)| {
                        let version = other.stats_revision?;
                        let peer = other.fresh_stats(version, stamp)?["peer_id"].as_u64()?;
                        Some((peer, (other.node.clone(), version)))
                    })
                    .collect()
            } else {
                HashMap::new()
            };
            (
                active.node.clone(),
                active.net.clone(),
                previous,
                incidents,
                peers,
            )
        };
        if let (Some(rx), Some(tx), Some(epoch)) = (
            stats["rx_bytes"].as_i64(),
            stats["tx_bytes"].as_i64(),
            stats["counter_epoch"].as_str(),
        ) {
            let sample = StoredSample {
                revision,
                minute: stamp / 60,
                rx,
                tx,
                epoch: epoch.to_owned(),
            };
            if !self.persist_sample(&mut worker, &net, &node, sample).await {
                return;
            }
        } else {
            self.monitor.count("sample_failures");
            tracing::warn!("计数周期或累计读数无效，未记录分钟采样");
            if !self.current(&node, revision).await {
                return;
            }
        }
        self.monitor.sample();
        if incidents
            .observe(&self.db, (&node, revision), &peers, &stats, stamp)
            .await
        {
            let _ = self.notifications.updates.send(format!("events:{net}"));
        }
        let mut sessions = self.sessions.lock().await;
        let active = sessions
            .get_mut(&session)
            .expect("session pinned by lifecycle");
        active.incidents = incidents;
        let mut windows = self.windows.lock().await;
        windows.record(&net, &active.node, stamp, previous, &stats);
        // One invalidation per active network per burst. A dense mesh must not
        // turn one collection cycle into hundreds of full snapshot requests.
        if self.notifications.updates.receiver_count() > 0 && windows.pending.insert(net.clone()) {
            let updates = self.notifications.updates.clone();
            let state = self.windows.clone();
            tokio::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                state.lock().await.pending.remove(&net);
                let _ = updates.send(format!("stats:{net}"));
            });
        }
        drop(windows);
        active.updated_at = stamp;
        active.stats_revision = Some(revision);
        active.stats = Some(Arc::new(stats));
        active.profiles = profiles;
    }
    // A duplicate still updates live rates and incidents, but only for the
    // current authorized revision. Never memoize a failed or cancelled write.
    async fn persist_sample(
        &self,
        worker: &mut Worker,
        net: &str,
        node: &str,
        sample: StoredSample,
    ) -> bool {
        if worker.sample.as_ref() == Some(&sample) {
            return self.current(node, sample.revision).await;
        }
        worker.sample = None;
        let _pending = self.traffic_history.writing(net, sample.minute);
        match self.db.store_sample(node, &sample).await {
            Ok(false) => false,
            Ok(_) => {
                worker.sample = Some(sample);
                true
            }
            Err(_) => {
                self.monitor.count("sample_failures");
                tracing::warn!("采样未写入数据库");
                self.current(node, sample.revision).await
            }
        }
    }
}
