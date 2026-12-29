use crate::{
    application::networks::ensure_network,
    control::{Control, now},
    database::Sample,
    error::ApiResult,
    history::overview,
};
use axum::{
    Json,
    extract::{Path, Query, State, rejection::QueryRejection},
    response::{IntoResponse, Response},
};
use serde_json::Value;

pub(crate) async fn telemetry(
    State(c): State<Control>,
    Path(net): Path<String>,
) -> ApiResult<Json<Value>> {
    Ok(Json(c.runtime_snapshot(&net).await?))
}

#[derive(serde::Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(super) struct SampleFilter {
    node_id: Option<String>,
    #[serde(default)]
    overview: bool,
}

#[derive(serde::Serialize)]
struct Samples {
    samples: Vec<Sample>,
}

pub(super) async fn samples(
    State(c): State<Control>,
    Path(net): Path<String>,
    query: Result<Query<SampleFilter>, QueryRejection>,
) -> ApiResult<Response> {
    let Query(filter) = query.map_err(|_| "采样查询条件无效")?;
    let end = now() / 60;
    if filter.overview {
        if filter.node_id.is_some() {
            return Err("总览与单节点采样不能同时请求".into());
        }
        return Ok(Json(overview(&c, &net, end).await?).into_response());
    }
    ensure_network(&c, &net).await?;
    if let Some(id) = &filter.node_id {
        crate::domain::validation::uuid(id)?;
    }
    let samples = c.db.samples(&net, filter.node_id.as_deref(), end).await?;
    Ok(Json(Samples { samples }).into_response())
}
