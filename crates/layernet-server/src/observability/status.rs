//! Render management statistics from detached observations. A slow scrape
//! must not keep a session worker or the session table pinned.
use crate::{control::Control, error::ApiResult, now};
use serde_json::{Value, json};

pub(crate) async fn status(c: &Control) -> ApiResult<Value> {
    let count = c.db.revision_count().await?;
    Ok(json!({
        "version": env!("CARGO_PKG_VERSION"),
        "management_addr": c.gateway.address(),
        "management_listen": c.gateway.listen().to_string(),
        "online": c.sessions.online_count().await,
        "revisions": count,
        "et": layernet_easytier::ET_VERSION,
        "sqlite": c.db.is_sqlite(),
        "runtime": c.monitor.snapshot()
    }))
}

pub(crate) async fn metrics(c: &Control) -> ApiResult<String> {
    use std::fmt::Write;
    let nets = c.networks().await?;
    let index = c.sessions.observations().await;
    let at = now();
    let mut out = String::from(
        "# TYPE layernet_online gauge\n# TYPE layernet_synced gauge\n# TYPE layernet_rx_bytes_total counter\n# TYPE layernet_tx_bytes_total counter\n",
    );
    for nw in nets {
        for n in nw.nodes {
            // Only server-validated UUIDs are emitted in labels.
            let key = format!("network=\"{}\",node=\"{}\"", nw.id, n.id);
            let state = index.get(n.id.as_str());
            if let Some(s) = state
                && s.updated_at > 0
            {
                let _ = writeln!(
                    out,
                    "layernet_last_report_timestamp_seconds{{{key}}} {}",
                    s.updated_at
                );
            }
            let _ = writeln!(
                out,
                "layernet_online{{{key}}} {}",
                u8::from(state.is_some())
            );
            let _ = writeln!(
                out,
                "layernet_synced{{{key}}} {}",
                u8::from(
                    n.state == "applied"
                        && state.is_some_and(
                            |s| s.verified == Some(n.revision) && s.error_revision.is_none()
                        )
                )
            );
            if let Some(stats) = state.and_then(|s| s.fresh_stats(n.revision, at)) {
                for field in ["rx_bytes", "tx_bytes"] {
                    if let Some(bytes) = stats[field].as_u64() {
                        let _ = writeln!(out, "layernet_{field}_total{{{key}}} {bytes}");
                    }
                }
            }
        }
    }
    c.monitor.metrics(&mut out);
    Ok(out)
}
