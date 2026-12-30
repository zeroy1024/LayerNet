use super::networks::ensure_network;
use crate::{control::Control, database::Sample, error::ApiResult, now};
use serde_json::Value;

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct LinkFilter {
    source: String,
    target: String,
    range: String,
}

pub(crate) async fn link_history(c: &Control, net: &str, filter: LinkFilter) -> ApiResult<Value> {
    use crate::runtime::quality::history::PathKey;
    let LinkFilter {
        source,
        target,
        range,
    } = filter;
    let (seconds, span) = match range.as_str() {
        "15m" => (900, 5),
        "1h" => (3600, 60),
        "24h" => (86400, 60),
        "7d" => (604800, 300),
        _ => return Err("链路时段无效".into()),
    };
    if source == target {
        return Err("请选择不同的来源和目标".into());
    }
    for id in [&source, &target] {
        crate::domain::validation::uuid(id)?;
    }
    let at = now();
    let start = at - seconds + 1;
    let key = PathKey {
        network: net.to_owned(),
        source,
        target,
    };
    if !c.db.has_link_members(&key).await? {
        return Err(crate::error::ApiError::NotFound);
    }
    // Capture unflushed buckets first, so a concurrent flush cannot leave
    // a hole between storage and memory. Overlapping buckets are idempotent.
    let live = c.links.lock().await.data(&key, span, start, at);
    let mut points = std::collections::BTreeMap::new();
    if span != 5 {
        for p in c.db.link_history(&key, span, start, at).await? {
            points.insert(p.at, p);
        }
    }
    for p in live {
        points.insert(p.at, p);
    }
    Ok(serde_json::json!({"at":at,"span":span,"points":points.into_values().collect::<Vec<_>>()}))
}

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
