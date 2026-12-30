use super::{Body, Revision};
use crate::{application::history, control::Control, domain::Preview, error::ApiResult};
use axum::{
    Json,
    extract::{Path, State},
};
use serde_json::Value;

pub(super) async fn history(
    State(c): State<Control>,
    Path(net): Path<String>,
) -> ApiResult<Json<Value>> {
    history::versions(&c, &net).await.map(Json)
}

pub(super) async fn snapshot(
    State(c): State<Control>,
    Path((net, rev)): Path<(String, i64)>,
) -> ApiResult<Json<Value>> {
    history::snapshot(&c, &net, rev).await.map(Json)
}

pub(super) async fn restore(
    State(c): State<Control>,
    Path((net, rev)): Path<(String, i64)>,
    b: Body<Revision>,
) -> ApiResult<Json<Preview>> {
    history::restore(&c, &net, rev, b?.revision).await.map(Json)
}

pub(super) async fn events(
    State(c): State<Control>,
    Path(net): Path<String>,
) -> ApiResult<Json<Value>> {
    history::events(&c, &net).await.map(Json)
}
