use crate::{
    application::telemetry::{self, SampleFilter, Samples},
    control::Control,
    error::ApiResult,
};
use axum::{
    Json,
    extract::{Path, Query, State, rejection::QueryRejection},
};
use serde_json::Value;

pub(crate) async fn telemetry(
    State(c): State<Control>,
    Path(net): Path<String>,
) -> ApiResult<Json<Value>> {
    Ok(Json(c.runtime_snapshot(&net).await?))
}

pub(super) async fn link_history(
    State(c): State<Control>,
    Path(net): Path<String>,
    query: Result<Query<telemetry::LinkFilter>, QueryRejection>,
) -> ApiResult<Json<Value>> {
    let Query(filter) = query.map_err(|_| "链路查询条件无效")?;
    telemetry::link_history(&c, &net, filter).await.map(Json)
}

pub(super) async fn samples(
    State(c): State<Control>,
    Path(net): Path<String>,
    query: Result<Query<SampleFilter>, QueryRejection>,
) -> ApiResult<Json<Samples>> {
    let Query(filter) = query.map_err(|_| "采样查询条件无效")?;
    telemetry::samples(&c, &net, filter).await.map(Json)
}
