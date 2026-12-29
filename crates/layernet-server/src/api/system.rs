use super::Body;
use crate::{
    control::{Control, now},
    error::{ApiError, ApiResult},
    gateway::GatewaySettings,
};
use axum::{
    Json,
    extract::{Query, State},
};
use serde_json::{Value, json};
use std::collections::HashMap;

pub(super) async fn read_gateway(State(c): State<Control>) -> Json<Value> {
    Json(c.entry.borrow().status(c.management_listen))
}
pub(super) async fn update_gateway(
    State(c): State<Control>,
    b: Body<GatewaySettings>,
) -> ApiResult<Json<Value>> {
    let Json(settings) = b?;
    // Complete runtime replacement even if the HTTP client disconnects.
    let status = tokio::spawn(async move { c.save_entry(settings).await })
        .await
        .map_err(|_| ApiError::Database)??;
    Ok(Json(status))
}

pub(super) async fn control_history(
    State(c): State<Control>,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<Value>> {
    let day = match q.get("range").map(String::as_str) {
        Some("24h") => true,
        None | Some("1h") => false,
        _ => return Err(ApiError::Invalid("无效的时间范围")),
    };
    crate::observability::history(&c, day).await.map(Json)
}
pub(super) async fn control_events(State(c): State<Control>) -> ApiResult<Json<Value>> {
    crate::observability::events(&c).await.map(Json)
}
pub(super) async fn status(State(c): State<Control>) -> ApiResult<Json<Value>> {
    let count = c.db.revision_count().await?;
    Ok(Json(
        json!({"version":env!("CARGO_PKG_VERSION"),"management_addr":c.entry.borrow().address(c.management_listen),"management_listen":c.management_listen.to_string(),
        "online":c.sessions.lock().await.len(),"revisions":count,"et":"2.7.2","sqlite":c.db.is_sqlite(),"runtime":c.monitor.snapshot()}),
    ))
}
pub(crate) async fn metrics(State(c): State<Control>) -> ApiResult<String> {
    use std::fmt::Write;
    let nets = c.networks().await?;
    let live = c.sessions.lock().await;
    let index: HashMap<_, _> = live.values().map(|s| (s.node.as_str(), s)).collect();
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
                        && state
                            .is_some_and(|s| s.verified == Some(n.revision) && s.error.is_none())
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
    drop(live);
    c.monitor.metrics(&mut out);
    Ok(out)
}
