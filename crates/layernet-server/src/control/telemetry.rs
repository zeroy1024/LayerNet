use super::{Control, now, session::Worker};
use crate::{
    database::{DbResult, StoredSample},
    runtime::quality::{Identity, Update, history::PathKey},
};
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
            active.quality = Default::default();
            active.stats = None;
            active.stats_revision = None;
            active.updated_at = 0;
            active.profiles.clear();
            let (net, node) = (active.net.clone(), active.node.clone());
            drop(sessions);
            let update = worker.links.reset(now(), "遥测中断");
            self.record_links(&net, &node, revision, update, &mut worker)
                .await;
        }
    }

    pub(super) async fn record_telemetry(
        &self,
        session: Uuid,
        revision: i64,
        mut stats: Value,
        profiles: HashMap<String, String>,
        stamp: i64,
    ) {
        let _stable = self.sessions.stable().await;
        let Some(mut worker) = self.sessions.worker(session).await else {
            return;
        };
        let (node, net, previous, peers) = {
            let sessions = self.sessions.lock().await;
            let active = &sessions[&session];
            let continuous = active.stats_revision == Some(revision)
                && stats["counter_epoch"].is_string()
                && active
                    .stats
                    .as_ref()
                    .is_some_and(|s| s["counter_epoch"] == stats["counter_epoch"]);
            let previous = if continuous { active.updated_at } else { 0 };
            let peers = sessions
                .iter()
                .filter(|(key, other)| **key != session && other.net == active.net)
                .filter_map(|(_, other)| {
                    let version = other.stats_revision?;
                    let identity = Identity::read(other.fresh_stats(version, stamp)?, version)?;
                    Some((identity.peer, (other.node.clone(), identity)))
                })
                .collect();
            (active.node.clone(), active.net.clone(), previous, peers)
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
        let mut update = worker.links.observe(revision, &peers, &mut stats, stamp);
        let reports = Arc::new(std::mem::take(&mut update.reports));
        self.record_links(&net, &node, revision, update, &mut worker)
            .await;
        let mut sessions = self.sessions.lock().await;
        let active = sessions
            .get_mut(&session)
            .expect("session pinned by lifecycle");
        active.quality = reports;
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
    pub(super) async fn record_links(
        &self,
        net: &str,
        source: &str,
        revision: i64,
        update: Update,
        worker: &mut Worker,
    ) {
        let mut changed = false;
        for event in update.events {
            match self.db.save_link_event(source, revision, &event).await {
                Ok(true) => changed = true,
                Ok(false) => {}
                Err(_) => {
                    worker.links.write_failed(&event);
                    self.monitor.count("storage_failures");
                    tracing::warn!("链路事件未写入");
                }
            }
        }
        if changed {
            let _ = self.notifications.updates.send(format!("events:{net}"));
        }
        if !update.points.is_empty() {
            let mut links = self.links.lock().await;
            for (target, point) in update.points {
                if !links.record(
                    PathKey {
                        network: net.to_owned(),
                        source: source.to_owned(),
                        target,
                    },
                    point,
                ) {
                    self.monitor.count("sample_failures");
                }
            }
        }
    }
    pub(crate) async fn finish_stale_links(&self, at: i64) -> DbResult<()> {
        let rows = self.db.open_link_events(at - 30).await?;
        if rows.is_empty() {
            return Ok(());
        }
        let stale = {
            let sessions = self.sessions.lock().await;
            let index: HashMap<_, _> = sessions.values().map(|s| (&s.node, s)).collect();
            rows.into_iter()
                .filter_map(|(net, source, target, key)| {
                    let reason = match (index.get(&source), index.get(&target)) {
                        (Some(s), Some(t)) if s.net == net && t.net == net => {
                            let current = s
                                .quality
                                .get(&target)
                                .filter(|r| {
                                    t.fresh_stats(r.identity.revision, at)
                                        .and_then(|stats| {
                                            Identity::read(stats, r.identity.revision)
                                        })
                                        .as_ref()
                                        == Some(&r.identity)
                                })
                                .and_then(|r| r.episode);
                            if (0..30).contains(&(at - s.updated_at))
                                && current.is_some_and(|id| id.to_string() == key)
                            {
                                return None;
                            }
                            "遥测中断或实例变化"
                        }
                        _ => "节点离线或会话结束",
                    };
                    Some((net, key, reason))
                })
                .collect::<Vec<_>>()
        };
        for (net, key, reason) in stale {
            if self.db.interrupt_link(&key, at, reason).await? {
                let _ = self.notifications.updates.send(format!("events:{net}"));
            }
        }
        Ok(())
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
