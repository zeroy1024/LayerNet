use super::{Body, Revision};
use crate::{
    application::{
        configuration::{NodePatch, edit_node},
        lifecycle::{self, Activation, CreateNode},
    },
    control::{Control, Node},
    error::ApiResult,
};
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use serde_json::Value;

pub(super) async fn create_node(
    State(c): State<Control>,
    Path(net): Path<String>,
    b: Body<CreateNode>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    Ok((
        StatusCode::CREATED,
        Json(lifecycle::create(&c, &net, b?.0).await?),
    ))
}
pub(super) async fn retry(
    State(c): State<Control>,
    Path((net, id)): Path<(String, String)>,
    b: Body<Revision>,
) -> ApiResult<StatusCode> {
    let Json(request) = b?;
    c.retry_node(&net, &id, request.revision).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn update_node(
    State(c): State<Control>,
    Path((net, id)): Path<(String, String)>,
    b: Body<NodePatch>,
) -> ApiResult<Json<Node>> {
    edit_node(&c, &net, &id, b?.0, true).await?;
    Ok(Json(c.node(&net, &id).await?))
}

pub(super) async fn rotate(
    State(c): State<Control>,
    Path((net, id)): Path<(String, String)>,
    b: Body<Revision>,
) -> ApiResult<Json<Value>> {
    Ok(Json(lifecycle::rotate(&c, &net, &id, b?.revision).await?))
}
pub(super) async fn remove(
    State(c): State<Control>,
    Path((net, id)): Path<(String, String)>,
    b: Body<Revision>,
) -> ApiResult<StatusCode> {
    lifecycle::remove(&c, &net, &id, b?.revision).await?;
    Ok(StatusCode::NO_CONTENT)
}
pub(super) async fn revoke(
    State(c): State<Control>,
    Path((net, id)): Path<(String, String)>,
    b: Body<Revision>,
) -> ApiResult<StatusCode> {
    lifecycle::revoke(&c, &net, &id, b?.revision).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn activate(
    State(c): State<Control>,
    Path((net, id)): Path<(String, String)>,
    b: Body<Activation>,
) -> ApiResult<StatusCode> {
    lifecycle::activate(&c, &net, id, b?.0).await?;
    Ok(StatusCode::NO_CONTENT)
}
