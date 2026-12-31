use super::Control;
use layernet_core::engine::Observed;
use uuid::Uuid;
impl Control {
    pub(super) async fn record_report(
        &self,
        session: Uuid,
        revision: i64,
        result: Result<Observed, String>,
    ) {
        let _stable = self.sessions.stable().await;
        let Some(mut worker) = self.sessions.worker(session).await else {
            return;
        };
        let (net, node) = {
            let sessions = self.sessions.lock().await;
            let active = &sessions[&session];
            if active.verified.is_some_and(|rev| rev > revision) {
                return;
            }
            if let Ok(value) = &result
                && worker
                    .observed
                    .as_ref()
                    .is_some_and(|(rev, last)| *rev == revision && last == value)
                && active.verified == Some(revision)
                && active.error.is_none()
            {
                return;
            }
            (active.net.clone(), active.node.clone())
        };
        // Forget the last acknowledgement before writing. Cancellation or a
        // failed commit must never suppress the next observation.
        worker.observed = None;
        let failure = match result {
            Ok(value) => {
                let ip = value.ip.to_string();
                match self
                    .db
                    .save_observation(&node, revision, ip, value.mtu, &value.hostname)
                    .await
                {
                    Ok(true) => {
                        let changed = {
                            let mut sessions = self.sessions.lock().await;
                            let active = sessions
                                .get_mut(&session)
                                .expect("session pinned by lifecycle");
                            let changed =
                                active.verified != Some(revision) || active.error.is_some();
                            active.verified = Some(revision);
                            active.error = None;
                            if let Some(cached) = &mut active.cached {
                                cached.desired.retired_grant_public = None;
                            }
                            changed
                        };
                        if changed {
                            self.note(
                                &net,
                                &node,
                                "applied",
                                &format!("{} 已回读节点配置 v{revision}", value.hostname),
                            )
                            .await;
                        }
                        self.monitor.verified(&net, &node, revision);
                        worker.observed = Some((revision, value));
                        return;
                    }
                    Ok(_) => "配置已更新或回读不一致，等待同步".to_owned(),
                    Err(_) => {
                        self.monitor.count("storage_failures");
                        "无法保存回读结果".to_owned()
                    }
                }
            }
            Err(message) => message,
        };
        // Ignore superseded reports rather than recording spurious failures.
        if !self.current(&node, revision).await {
            return;
        }
        let mut sessions = self.sessions.lock().await;
        let active = sessions
            .get_mut(&session)
            .expect("session pinned by lifecycle");
        let changed = !active
            .error
            .as_ref()
            .is_some_and(|(v, m)| *v == revision && *m == failure);
        active.error = Some((revision, failure.clone()));
        drop(sessions);
        if changed {
            self.monitor.count("readback_failures");
            self.note(&net, &node, "error", &format!("v{revision} · {failure}"))
                .await;
        }
    }
}
