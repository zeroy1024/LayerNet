use super::networks::ensure_network;
use crate::{control::Control, database::Sample, error::ApiResult, now};
use serde_json::Value;

#[derive(serde::Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(crate) struct SampleFilter {
    node_id: Option<String>,
    #[serde(default)]
    overview: bool,
}

#[derive(serde::Serialize)]
#[serde(untagged)]
pub(crate) enum Samples {
    Overview(Value),
    Rows { samples: Vec<Sample> },
}

pub(crate) async fn samples(c: &Control, net: &str, filter: SampleFilter) -> ApiResult<Samples> {
    let end = now() / 60;
    if filter.overview {
        if filter.node_id.is_some() {
            return Err("总览与单节点采样不能同时请求".into());
        }
        return Ok(Samples::Overview(
            c.traffic_history.overview(&c.db, net, end).await?,
        ));
    }
    ensure_network(c, net).await?;
    if let Some(id) = &filter.node_id {
        crate::domain::validation::uuid(id)?;
    }
    let samples = c.db.samples(net, filter.node_id.as_deref(), end).await?;
    Ok(Samples::Rows { samples })
}
