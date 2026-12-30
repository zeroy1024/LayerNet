//! Disappearing measurements never mean recovery. End orphaned episodes even
//! if the reporting client has gone away and will never send another sample.
use crate::{control::Control, now};
use std::time::Duration;

impl Control {
    pub(crate) async fn resume_links(&self) -> crate::database::DbResult<()> {
        let rows = self.db.resume_link_buckets(now()).await?;
        self.links.lock().await.resume(rows);
        Ok(())
    }

    pub(crate) async fn shutdown_links(&self) {
        // With the periodic writer stopped, drain completed rows first to
        // make room for the last partial minute and five-minute intervals.
        let _idle = self.sessions.change().await;
        self.flush_links().await;
        self.links.lock().await.sweep(i64::MAX);
        self.flush_links().await;
    }
    pub(crate) async fn maintain_links(&self) {
        let mut timer = tokio::time::interval(Duration::from_secs(15));
        timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            timer.tick().await;
            let at = now();
            if self.finish_stale_links(at).await.is_err() {
                tracing::warn!("无法结束中断的链路事件");
                self.monitor.count("storage_failures");
            }
            self.links.lock().await.sweep(at);
            self.flush_links().await;
        }
    }
    pub(crate) async fn flush_links(&self) {
        loop {
            let rows = self.links.lock().await.pending();
            if rows.is_empty() {
                break;
            }
            if self.db.save_link_buckets(&rows).await.is_err() {
                self.monitor.count("sample_failures");
                tracing::warn!("链路历史写入失败，保留待写批次");
                break;
            }
            self.links.lock().await.written(&rows);
            tokio::task::yield_now().await;
        }
    }
}
