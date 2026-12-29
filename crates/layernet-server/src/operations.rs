use crate::database::{ImportConflict, Sample};
use crate::history::overview;
use crate::{
    api::{Body, Revision},
    auth,
    control::{Control, now},
    error::{ApiError, ApiResult},
    plan::{Blueprint, Preview, STALE},
};
use axum::{
    Json, Router,
    extract::{Path, Query, State, rejection::QueryRejection},
    http::{HeaderMap, StatusCode},
    response::{
        IntoResponse, Response,
        sse::{Event, KeepAlive, Sse},
    },
    routing::{get, post},
};
use layernet_easytier::policy::{VpnClient, VpnNetwork};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::convert::Infallible;
use tokio_stream::wrappers::ReceiverStream;

mod wireguard;

pub fn router() -> Router<Control> {
    Router::new()
        .route("/api/v1/import/preview", post(import_preview))
        .route("/api/v1/import", post(import))
        .route("/api/v1/stream", get(stream))
        .route("/api/v1/status", get(status))
        .route("/api/v1/status/history", get(control_history))
        .route("/api/v1/status/events", get(control_events))
        .route("/api/v1/openapi.json", get(openapi))
        .route("/api/v1/metrics", get(metrics))
        .route("/api/v1/networks/{net}/history", get(history))
        .route("/api/v1/networks/{net}/history/{rev}", get(snapshot))
        .route(
            "/api/v1/networks/{net}/history/{rev}/restore",
            post(restore),
        )
        .route("/api/v1/networks/{net}/events", get(events))
        .route("/api/v1/networks/{net}/samples", get(samples))
        .route("/api/v1/networks/{net}/telemetry", get(telemetry))
        .route("/api/v1/networks/{net}/vpn/{id}/profile", post(profile))
}

async fn import_preview(State(c): State<Control>, b: Body<Blueprint>) -> ApiResult<Json<Preview>> {
    let Json(mut plan) = b?;
    crate::plan::secure_defaults(&mut plan.policy);
    let mut warnings = plan.validate_change()?;
    if !plan.nodes.is_empty() {
        c.enrollment_address()?;
    }
    duplicate_check(&c, &plan).await?;
    warnings.push("仅创建独立网络与新凭据，不会连接或接管旧节点。".into());
    Ok(Json(Preview {
        affected: plan.nodes.iter().map(|n| n.id.clone()).collect(),
        impacts: Default::default(),
        warnings,
    }))
}
async fn duplicate_check(c: &Control, plan: &Blueprint) -> ApiResult<()> {
    match c.db.import_conflicts(plan).await? {
        Some(ImportConflict::Name) => Err(ApiError::Conflict("该网络名已存在")),
        Some(ImportConflict::Node) => Err(ApiError::Conflict("该节点 ID 已导入，请勿重复导入")),
        None => Ok(()),
    }
}
async fn import(State(c): State<Control>, b: Body<Blueprint>) -> ApiResult<Json<Value>> {
    let Json(plan) = b?;
    let address = if plan.nodes.is_empty() {
        String::new()
    } else {
        c.enrollment_address()?
    };
    let (id, tokens) = c.import(plan, "从离线草稿创建独立网络").await?;
    let net = c.network(&id).await?;
    let members: HashMap<_, _> = net.nodes.iter().map(|n| (n.id.as_str(), n)).collect();
    let mut entries = vec![];
    for (id, token) in tokens {
        let node = members.get(id.as_str()).ok_or(ApiError::NotFound)?;
        entries.push(
            json!({"node":node,"management_url":format!("tcp://{address}/{token}"),"token":token}),
        );
    }
    Ok(Json(json!({"network":net,"enrollments":entries})))
}

pub(crate) async fn ensure_network(c: &Control, net: &str) -> ApiResult<()> {
    if !c.db.network_exists(net).await? {
        return Err(ApiError::NotFound);
    }
    Ok(())
}

async fn history(State(c): State<Control>, Path(net): Path<String>) -> ApiResult<Json<Value>> {
    ensure_network(&c, &net).await?;
    Ok(Json(json!({"versions":c.db.versions(&net).await?})))
}
async fn saved(c: &Control, net: &str, rev: i64) -> ApiResult<Blueprint> {
    let mut draft = c.db.saved_version(net, rev).await?;
    crate::plan::upgrade_managed(&mut draft.policy);
    draft.upgrade_firewall()?;
    Ok(draft)
}
async fn snapshot(
    State(c): State<Control>,
    Path((net, rev)): Path<(String, i64)>,
) -> ApiResult<Json<Value>> {
    let desired = saved(&c, &net, rev).await?;
    let (current, before) = c.blueprint(&net).await?;
    let name_conflict =
        desired.name != before.name && c.db.name_conflict(&net, &desired.name).await?;
    let (preview, blocked) = if name_conflict {
        (None, Some("该网络名已存在"))
    } else {
        match desired.preview(&before) {
            Ok(preview) => (Some(preview), None),
            Err(ApiError::Conflict(s) | ApiError::Invalid(s)) => (None, Some(s)),
            Err(err) => return Err(err),
        }
    };
    Ok(Json(
        json!({"revision":current,"snapshot":desired,"current":before,"preview":preview,"blocked":blocked}),
    ))
}
async fn restore(
    State(c): State<Control>,
    Path((net, rev)): Path<(String, i64)>,
    b: Body<Revision>,
) -> ApiResult<Json<Preview>> {
    let data = b?.0;
    if data.revision <= rev {
        return Err(STALE);
    }
    let target = saved(&c, &net, rev).await?;
    Ok(Json(
        c.apply(
            &net,
            data.revision,
            &target,
            &format!("恢复配置 v{rev}"),
            true,
        )
        .await?,
    ))
}

async fn events(State(c): State<Control>, Path(net): Path<String>) -> ApiResult<Json<Value>> {
    ensure_network(&c, &net).await?;
    let events = c.db.events(&net).await?;
    Ok(Json(json!({"events":events})))
}

pub(crate) async fn telemetry(
    State(c): State<Control>,
    Path(net): Path<String>,
) -> ApiResult<Json<Value>> {
    Ok(Json(c.runtime_snapshot(&net).await?))
}

#[derive(serde::Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct SampleFilter {
    node_id: Option<String>,
    #[serde(default)]
    overview: bool,
}

#[derive(serde::Serialize)]
struct Samples {
    samples: Vec<Sample>,
}

async fn samples(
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
        crate::validation::uuid(id)?;
    }
    let samples = c.db.samples(&net, filter.node_id.as_deref(), end).await?;
    Ok(Json(Samples { samples }).into_response())
}

// ET generates AllowedIPs from the attached peer's subnet and the routes
// currently known to the gateway. A separate pool needs the mesh as well.
// Resolve from the saved policy so an offline proxy cannot change a download.
fn profile_routes(
    draft: &Blueprint,
    network: Option<&VpnNetwork>,
    client: &VpnClient,
) -> Option<String> {
    if !client.allowed_ips.is_empty() {
        return Some(client.allowed_ips.join(", "));
    }
    let network = network?;
    if !network.allowed_ips.is_empty() {
        return Some(network.allowed_ips.join(", "));
    }
    let mut routes = vec![draft.cidr.as_str(), network.cidr.as_str()];
    routes.extend(
        draft
            .policy
            .routes
            .iter()
            .filter(|r| r.enabled)
            .map(|r| r.advertised()),
    );
    Some(routes.join(", "))
}

async fn profile(
    State(c): State<Control>,
    Path((net, id)): Path<(String, String)>,
) -> ApiResult<Json<Value>> {
    let live = c.sessions.lock().await;
    let mut tx = c.db.begin().await?;
    let (_, draft) = tx.blueprint(&net).await?;
    let (portal, client, network) = draft
        .policy
        .vpn
        .iter()
        .find_map(|p| {
            draft
                .policy
                .portal_clients(p)
                .find(|(client, _)| client.id == id)
                .map(|(client, network)| (p, client, network))
        })
        .ok_or(ApiError::NotFound)?;
    let revision = tx.node_revision(&net, &portal.node_id).await?;
    let config = live
        .values()
        .find(|s| {
            s.node == portal.node_id
                && s.verified == Some(revision)
                && s.error.is_none()
                && s.fresh_stats(revision, now()).is_some()
        })
        .and_then(|s| s.profiles.get(&id))
        .filter(|text| !text.is_empty())
        .ok_or(ApiError::Conflict(
            "请等待入口在线并完成当前版本的回读，再获取客户端配置",
        ))?;
    let rendered = wireguard::render(config, &draft, portal, network, client)?;
    tx.event(
        &net,
        Some(&portal.node_id),
        "audit",
        "导出 WireGuard 客户端配置",
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"config":rendered})))
}

async fn control_history(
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
async fn control_events(State(c): State<Control>) -> ApiResult<Json<Value>> {
    crate::observability::events(&c).await.map(Json)
}
async fn status(State(c): State<Control>) -> ApiResult<Json<Value>> {
    let count = c.db.revision_count().await?;
    Ok(Json(
        json!({"version":env!("CARGO_PKG_VERSION"),"mode":"managed","management_addr":c.entry.borrow().address(c.management_listen),"management_listen":c.management_listen.to_string(),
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

// Events are invalidations only. Each refetch is authenticated independently.
async fn stream(State(c): State<Control>, headers: HeaderMap) -> Response {
    let Ok(permit) = c.streams.clone().try_acquire_owned() else {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({"error":"实时连接数已达上限，请关闭多余页面后重试"})),
        )
            .into_response();
    };
    let keys = auth::cookies(&headers);
    let mut src = c.updates.subscribe();
    let mut revoked = c.auth.revocations();
    let (tx, rx) = tokio::sync::mpsc::channel::<Result<Event, Infallible>>(32);
    tokio::spawn(async move {
        let _permit = permit;
        let mut check_expiry = tokio::time::interval(std::time::Duration::from_secs(60));
        check_expiry.tick().await;
        loop {
            tokio::select! {
                _ = tx.closed() => break,
                _ = revoked.recv() => {
                    if !c.auth.session_active(&keys).await {
                        break;
                    }
                }
                _ = check_expiry.tick() => {
                    if !c.auth.session_active(&keys).await {
                        break;
                    }
                }
                event = src.recv() => {
                    if matches!(event, Err(tokio::sync::broadcast::error::RecvError::Closed)) {
                        break;
                    }
                    if !c.auth.session_active(&keys).await {
                        break;
                    }
                    if event.is_err() {
                        c.monitor.count("stream_drops");
                    }
                    let data = event.unwrap_or_else(|_| "refresh".into());
                    // Close a stalled stream rather than blocking revocation
                    // checks or silently dropping a scoped invalidation.
                    if tx.try_send(Ok(Event::default().data(data))).is_err() {
                        c.monitor.count("stream_drops");
                        break;
                    }
                }
            }
        }
    });
    Sse::new(ReceiverStream::new(rx))
        .keep_alive(KeepAlive::default())
        .into_response()
}

async fn openapi() -> impl axum::response::IntoResponse {
    (
        [(axum::http::header::CONTENT_TYPE, "application/json")],
        include_str!("../../../docs/openapi.json"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{control::tests::fixture, plan::encode};
    use layernet_easytier::policy::{Portal, Rule};
    use uuid::Uuid;

    #[tokio::test]
    async fn firewall_upgrade_and_restore_resolve_ids_within_each_snapshot() {
        let (c, _, id) = fixture().await;
        let (_, mut old) = c.blueprint("a").await.unwrap();
        let client = Uuid::new_v4().to_string();
        let portal = Uuid::new_v4().to_string();
        old.policy.vpn.push(Portal {
            id: portal.clone(),
            name: "Portal".into(),
            node_id: id.clone(),
            listen_port: 51820,
            enabled: true,
            clients: vec![VpnClient {
                id: client.clone(),
                name: "Phone".into(),
                ip: "10.42.0.2".into(),
                enabled: true,
                ..Default::default()
            }],
            ..Default::default()
        });
        let pool = Uuid::new_v4().to_string();
        let device = Uuid::new_v4().to_string();
        old.policy.vpn_networks.push(VpnNetwork {
            id: pool.clone(),
            name: "Remote".into(),
            cidr: "10.80.0.0/24".into(),
            enabled: true,
            portal_ids: vec![portal.clone()],
            clients: vec![VpnClient {
                id: device.clone(),
                name: "Tablet".into(),
                ip: "10.80.0.20".into(),
                portal_id: Some(portal),
                enabled: false,
                ..Default::default()
            }],
            ..Default::default()
        });
        old.policy.firewall.rules.push(Rule {
            id: Uuid::new_v4().to_string(),
            name: "Web".into(),
            enabled: true,
            sources: vec![
                client,
                "10.42.0.2".into(),
                "192.168.0.0/024".into(),
                "192.168.1.0/+24".into(),
                pool.clone(),
            ],
            destinations: vec![id.clone(), device.clone()],
            protocols: vec!["tcp".into()],
            ports: "+22, +80 - +88 ,443".into(),
            action: "allow".into(),
            ..Default::default()
        });
        assert!(old.validate_change().is_err());
        sqlx::query("UPDATE networks SET policy=$1")
            .bind(encode(&old.policy).unwrap())
            .execute(c.db.test_pool())
            .await
            .unwrap();
        c.prepare().await.unwrap();
        c.prepare().await.unwrap();
        let (rev, upgraded) = c.blueprint("a").await.unwrap();
        assert_eq!(rev, 2);
        assert_eq!(c.node("a", &id).await.unwrap().revision, 1);
        let rule = &upgraded.policy.firewall.rules[0];
        assert_eq!(
            rule.sources,
            [
                "10.42.0.2",
                "10.42.0.2",
                "192.168.0.0/24",
                "192.168.1.0/24",
                "10.80.0.0/24"
            ]
        );
        assert_eq!(rule.destinations, ["10.42.0.1", "10.80.0.20"]);
        assert!(rule.source_ports.is_empty());
        assert_eq!(rule.ports, "22, 80 - 88 ,443");
        for endpoint in [pool, device] {
            let mut request = upgraded.clone();
            request.policy.firewall.rules[0].destinations = vec![endpoint];
            assert!(request.validate_change().is_err());
        }

        let mut edited = upgraded.clone();
        edited.nodes[0].ip = "10.42.0.3".into();
        edited.policy.vpn[0].clients[0].ip = "10.42.0.4".into();
        edited.policy.vpn_networks[0].cidr = "10.81.0.0/24".into();
        edited.policy.vpn_networks[0].clients[0].ip = "10.81.0.20".into();
        c.apply("a", rev, &edited, "换地址", true).await.unwrap();
        assert_eq!(c.blueprint("a").await.unwrap().1, edited);
        assert_eq!(saved(&c, "a", 1).await.unwrap(), upgraded);
        let _ = restore(
            State(c.clone()),
            Path(("a".into(), 1)),
            Ok(Json(Revision { revision: rev + 1 })),
        )
        .await
        .unwrap();
        assert_eq!(c.blueprint("a").await.unwrap(), (rev + 2, upgraded));
        let text: String = sqlx::query_scalar("SELECT snapshot FROM revisions WHERE revision=1")
            .fetch_one(c.db.test_pool())
            .await
            .unwrap();
        assert_eq!(text, encode(&old).unwrap());
    }
}

#[cfg(test)]
#[path = "storage_bench.rs"]
mod storage_bench;
