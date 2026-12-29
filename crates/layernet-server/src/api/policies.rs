use super::Body;
use crate::{
    application::{
        configuration::{self, Change, PreviewChange},
        firewall::{self, Flow},
        networks::ensure_network,
        vpn,
    },
    control::Control,
    derp_map,
    domain::Preview,
    error::ApiResult,
};
use axum::{
    Json,
    extract::{Path, State},
};
use layernet_core::policy::Policy;
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct DerpMapRequest {
    source: String,
}

pub(super) async fn import_derp_map(
    State(c): State<Control>,
    Path(net): Path<String>,
    b: Body<DerpMapRequest>,
) -> ApiResult<Json<derp_map::DerpMapResult>> {
    let Json(d) = b?;
    ensure_network(&c, &net).await?;
    Ok(Json(derp_map::import(&d.source).await?))
}

pub(super) async fn policy(
    State(c): State<Control>,
    Path(net): Path<String>,
) -> ApiResult<Json<Policy>> {
    Ok(Json(c.blueprint(&net).await?.1.policy))
}
pub(super) async fn preview(
    State(c): State<Control>,
    Path(net): Path<String>,
    b: Body<PreviewChange>,
) -> ApiResult<Json<Preview>> {
    configuration::preview(&c, &net, b?.0).await.map(Json)
}
pub(super) async fn save(
    State(c): State<Control>,
    Path(net): Path<String>,
    b: Body<Change>,
) -> ApiResult<Json<Policy>> {
    configuration::publish(&c, &net, b?.0).await.map(Json)
}
pub(super) async fn test_flow(
    State(c): State<Control>,
    Path(net): Path<String>,
    b: Body<Flow>,
) -> ApiResult<Json<Value>> {
    firewall::check(&c, &net, b?.0).await.map(Json)
}
pub(super) async fn profile(
    State(c): State<Control>,
    Path((net, id)): Path<(String, String)>,
) -> ApiResult<Json<Value>> {
    let rendered = vpn::profile(&c, &net, &id).await?;
    Ok(Json(json!({"config":rendered})))
}
