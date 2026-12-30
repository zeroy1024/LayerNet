use super::Body;
use crate::{
    control::Control,
    error::{ApiError, ApiResult},
    gateway::GatewaySettings,
    observability,
};
use axum::{
    Json,
    extract::{Query, State},
};
use serde_json::Value;
use std::collections::HashMap;

pub(super) async fn read_gateway(State(c): State<Control>) -> Json<Value> {
    Json(c.gateway.status())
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
    observability::history(&c, day).await.map(Json)
}
pub(super) async fn control_events(State(c): State<Control>) -> ApiResult<Json<Value>> {
    observability::events(&c).await.map(Json)
}
pub(super) async fn status(State(c): State<Control>) -> ApiResult<Json<Value>> {
    observability::status(&c).await.map(Json)
}
pub(crate) async fn metrics(State(c): State<Control>) -> ApiResult<String> {
    observability::metrics(&c).await
}
