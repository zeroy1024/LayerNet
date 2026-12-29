use crate::{
    auth,
    control::{Control, Network, Node, random_key, token_hash},
    derp_map,
    domain::{self, Blueprint, Member, Preview},
    error::{ApiError, ApiResult},
    gateway::GatewaySettings,
    operations,
    plan::{self, STALE},
};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, Request, State, rejection::JsonRejection},
    http::{StatusCode, header, uri::Authority},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, patch, post},
};
use layernet_core::policy::{Policy, Settings};
use layernet_easytier::policy::check_from;
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

pub type Body<T> = Result<Json<T>, JsonRejection>;
pub fn router(c: Control, loopback_only: bool) -> Router {
    // Reserve room for revision, editor fields and up to 512 reset UUIDs.
    let edit_limit = domain::MAX_POLICY_BYTES + 24 * 1024;
    Router::new()
        .route(
            "/api/v1/networks/{net}",
            patch(update_network).delete(delete_network),
        )
        .route(
            "/api/v1/networks/{net}/nodes/{id}",
            patch(update_node).delete(remove),
        )
        .route("/api/v1/networks/{net}/policy", get(policy).put(save))
        .route("/api/v1/networks/{net}/preview", post(preview))
        .layer(DefaultBodyLimit::max(edit_limit))
        .route("/api/v1/gateway", get(read_gateway).put(update_gateway))
        .route("/api/v1/networks", get(list).post(create_network))
        .route("/api/v1/networks/{net}/nodes", post(create_node))
        .route("/api/v1/networks/{net}/nodes/{id}/rotate", post(rotate))
        .route("/api/v1/networks/{net}/nodes/{id}/revoke", post(revoke))
        .route("/api/v1/networks/{net}/nodes/{id}/activate", post(activate))
        .route("/api/v1/networks/{net}/nodes/{id}/retry", post(retry))
        .route("/api/v1/networks/{net}/check", post(test_flow))
        .merge(operations::router())
        .merge(crate::maintenance::router())
        .merge(
            Router::new()
                .route("/api/v1/networks/{net}/derp-map", post(import_derp_map))
                .layer(DefaultBodyLimit::max(derp_map::REQUEST_LIMIT)),
        )
        .route_layer(middleware::from_fn_with_state(c.clone(), auth::guard))
        .route("/api/v1/login", post(auth::login))
        .route("/api/v1/logout", post(auth::logout))
        .route("/api/v1/session", get(auth::session))
        .merge(crate::observability::probes())
        .layer(DefaultBodyLimit::max(domain::MAX_POLICY_BYTES))
        .layer(middleware::from_fn_with_state(
            (c.clone(), loopback_only),
            api_guard,
        ))
        .with_state(c)
}

fn is_read_only_post(path: &str) -> bool {
    path == "/api/v1/login"
        || path == "/api/v1/import/preview"
        || path.ends_with("/preview")
        || path.ends_with("/check")
        || path.ends_with("/derp-map")
        || path.ends_with("/profile")
}

async fn api_guard(
    State((c, loopback_only)): State<(Control, bool)>,
    req: Request,
    next: Next,
) -> Response {
    let authority = req
        .headers()
        .get(header::HOST)
        .and_then(|h| h.to_str().ok())
        .and_then(|h| h.parse::<Authority>().ok());
    let host_ok = if loopback_only {
        authority.is_some_and(|a| matches!(a.host(), "127.0.0.1" | "localhost"))
    } else {
        authority.is_some()
    };
    if !host_ok || req.headers().get("x-layernet").is_none_or(|v| v != "1") {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error": if loopback_only { "仅允许本地控制台访问" } else { "请求缺少控制台标识" }})),
        )
            .into_response();
    }
    let timer = req
        .uri()
        .path()
        .starts_with("/api/v1/")
        .then(|| c.monitor.request());
    let notify = req.method() != axum::http::Method::GET && !is_read_only_post(req.uri().path());
    let scope = req
        .uri()
        .path()
        .strip_prefix("/api/v1/networks/")
        .and_then(|rest| rest.split('/').next())
        .and_then(|net| Uuid::parse_str(net).ok());
    let mut res = next.run(req).await;
    if timer.is_some() && res.status().is_server_error() {
        c.monitor.count("http_errors");
    }
    if notify && res.status().is_success() {
        let _ = c
            .updates
            .send(scope.map_or_else(|| "refresh".into(), |net| format!("config:{net}")));
    }
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .to_string();
    if let Ok(value) = now_ms.parse() {
        res.headers_mut().insert("x-layernet-time", value);
    }
    res.headers_mut()
        .insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    res
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DerpMapRequest {
    source: String,
}

async fn import_derp_map(
    State(c): State<Control>,
    Path(net): Path<String>,
    b: Body<DerpMapRequest>,
) -> ApiResult<Json<derp_map::DerpMapResult>> {
    let Json(d) = b?;
    operations::ensure_network(&c, &net).await?;
    Ok(Json(derp_map::import(&d.source).await?))
}

async fn read_gateway(State(c): State<Control>) -> Json<Value> {
    Json(c.entry.borrow().status(c.management_listen))
}
async fn update_gateway(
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

async fn list(State(c): State<Control>) -> ApiResult<Json<Value>> {
    let mut inventory = json!({"networks":c.overview().await?,"management_addr":c.entry.borrow().address(c.management_listen)});
    if let Some(service) = c.gateway_service() {
        inventory["gateway"] =
            json!({"address":service.address(),"relay_data":service.relay_data()});
    }
    Ok(Json(inventory))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NewNetwork {
    name: String,
    cidr: String,
    mtu: Option<u32>,
}

async fn create_network(
    State(c): State<Control>,
    b: Body<NewNetwork>,
) -> ApiResult<(StatusCode, Json<Network>)> {
    let Json(d) = b?;
    let draft = Blueprint {
        name: d.name,
        cidr: d.cidr,
        mtu: d.mtu.unwrap_or(layernet_core::DEFAULT_MTU).into(),
        // Only new networks opt in. Imported and persisted policies keep their own flags.
        policy: Policy {
            defaults: Settings {
                udp_punch: true,
                tcp_punch: true,
                ..Settings::default()
            },
            ..Policy::default()
        },
        nodes: vec![],
    };
    let (net, _) = c.import(draft, "创建网络").await?;
    Ok((StatusCode::CREATED, Json(c.network(&net).await?)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NetworkPatch {
    name: Option<String>,
    cidr: Option<String>,
    revision: i64,
    mtu: u32,
    policy: Option<Policy>,
}

async fn edit_network(c: &Control, net: &str, d: NetworkPatch, save: bool) -> ApiResult<Preview> {
    let (rev, mut draft) = c.blueprint(net).await?;
    if rev != d.revision {
        return Err(STALE);
    }
    draft.mtu = d.mtu.into();
    if let Some(n) = d.name {
        draft.name = n;
    }
    if let Some(cidr) = d.cidr {
        draft.cidr = cidr;
    }
    if let Some(policy) = d.policy {
        let current = &draft.policy;
        if current.overrides != policy.overrides
            || current.routes != policy.routes
            || current.services != policy.services
            || current.firewall != policy.firewall
            || current.vpn != policy.vpn
            || current.vpn_networks != policy.vpn_networks
        {
            return Err("请通过节点配置或对应的资源页面修改关联配置".into());
        }
        draft.policy = policy;
    }
    c.apply(net, rev, &draft, "更新网络设置", save).await
}

async fn update_network(
    State(c): State<Control>,
    Path(net): Path<String>,
    b: Body<NetworkPatch>,
) -> ApiResult<Json<Network>> {
    edit_network(&c, &net, b?.0, true).await?;
    Ok(Json(c.network(&net).await?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Revision {
    pub revision: i64,
}

async fn retry(
    State(c): State<Control>,
    Path((net, id)): Path<(String, String)>,
    b: Body<Revision>,
) -> ApiResult<StatusCode> {
    let Json(request) = b?;
    c.retry_node(&net, &id, request.revision).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn delete_network(
    State(c): State<Control>,
    Path(net): Path<String>,
    b: Body<Revision>,
) -> ApiResult<StatusCode> {
    let Json(d) = b?;
    let mut tx = c.db.begin().await?;
    let (rev, draft) = tx.blueprint(&net).await?;
    if d.revision != rev {
        return Err(STALE);
    }
    if !draft.nodes.is_empty() {
        return Err(ApiError::Conflict("请先移除网络内节点"));
    }
    tx.event(&net, None, "audit", "删除空网络").await?;
    tx.delete_network(&net).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateNode {
    name: String,
    ip: Option<String>,
    mtu_override: Option<i64>,
    revision: Option<i64>,
}

async fn create_node(
    State(c): State<Control>,
    Path(net): Path<String>,
    b: Body<CreateNode>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let Json(d) = b?;
    let address = c.enrollment_address()?;
    let mut tx = c.db.begin().await?;
    let (rev, mut draft) = tx.blueprint(&net).await?;
    if d.revision.is_some_and(|expected| expected != rev) {
        return Err(STALE);
    }
    let member = Member {
        id: Uuid::new_v4().to_string(),
        name: d.name,
        ip: draft.allocate(d.ip.as_deref())?,
        mtu_override: d.mtu_override,
    };
    draft.nodes.push(member.clone());
    draft.validate()?;
    let token = plan::insert_node(&mut tx, &net, &member).await?;
    tx.bump_network(&net).await?;
    tx.record(&net, &format!("添加节点 {}", member.name))
        .await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(c.enroll(&net, &member.id, token, &address).await?),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NodePatch {
    name: Option<String>,
    ip: Option<String>,
    mtu_override: Value,
    revision: i64,
    network_revision: i64,
    policy: Option<Policy>,
}

async fn edit_node(
    c: &Control,
    net: &str,
    id: &str,
    d: NodePatch,
    save: bool,
) -> ApiResult<Preview> {
    let (rev, mut draft) = c.blueprint(net).await?;
    if rev != d.network_revision || c.node(net, id).await?.revision != d.revision {
        return Err(STALE);
    }
    if let Some(mut policy) = d.policy {
        let overrides = policy.overrides.remove(id);
        draft.policy.overrides.remove(id);
        if policy != draft.policy {
            return Err("仅可修改当前节点的独立配置".into());
        }
        if let Some(values) = overrides {
            draft.policy.overrides.insert(id.to_owned(), values);
        }
    }
    let n = draft
        .nodes
        .iter_mut()
        .find(|n| n.id == id)
        .ok_or(ApiError::NotFound)?;
    n.mtu_override = serde_json::from_value::<Option<i64>>(d.mtu_override)
        .map_err(|_| "MTU 必须是整数或 null")?;
    if let Some(name) = d.name {
        n.name = name;
    }
    if let Some(ip) = d.ip {
        n.ip = ip;
    }
    let message = format!("更新节点 {}", n.name);
    c.apply(net, rev, &draft, &message, save).await
}

async fn update_node(
    State(c): State<Control>,
    Path((net, id)): Path<(String, String)>,
    b: Body<NodePatch>,
) -> ApiResult<Json<Node>> {
    edit_node(&c, &net, &id, b?.0, true).await?;
    Ok(Json(c.node(&net, &id).await?))
}

async fn rotate(
    State(c): State<Control>,
    Path((net, id)): Path<(String, String)>,
    b: Body<Revision>,
) -> ApiResult<Json<Value>> {
    let Json(d) = b?;
    let address = c.enrollment_address()?;
    let token = random_key();
    lifecycle(&c, &net, &id, d.revision, Lifecycle::Rotate(&token)).await?;
    Ok(Json(c.enroll(&net, &id, token, &address).await?))
}
async fn remove(
    State(c): State<Control>,
    Path((net, id)): Path<(String, String)>,
    b: Body<Revision>,
) -> ApiResult<StatusCode> {
    lifecycle(&c, &net, &id, b?.revision, Lifecycle::Remove).await?;
    Ok(StatusCode::NO_CONTENT)
}
async fn revoke(
    State(c): State<Control>,
    Path((net, id)): Path<(String, String)>,
    b: Body<Revision>,
) -> ApiResult<StatusCode> {
    lifecycle(&c, &net, &id, b?.revision, Lifecycle::Revoke).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Clone, Copy)]
enum Lifecycle<'a> {
    Rotate(&'a str),
    Revoke,
    Remove,
}

async fn lifecycle(
    c: &Control,
    net: &str,
    id: &str,
    revision: i64,
    action: Lifecycle<'_>,
) -> ApiResult<()> {
    // Serialize with authentication so an online session cannot slip past deletion.
    let _change = c.lifecycle.write().await;
    let mut live = c.sessions.lock().await;
    if !matches!(action, Lifecycle::Revoke) && live.values().any(|s| s.node == id) {
        return Err(ApiError::Conflict("请先停止该节点的管理连接"));
    }
    let mut tx = c.db.begin().await?;
    let (rev, mut bp) = tx.blueprint(net).await?;
    if rev != revision {
        return Err(STALE);
    }
    let n = bp
        .nodes
        .iter()
        .find(|n| n.id == id)
        .ok_or(ApiError::NotFound)?;
    let grant = bp.policy.network_options.credentials.contains_key(id);
    let summary = match action {
        Lifecycle::Revoke => {
            if !tx.revoke_node(net, id, &token_hash(&random_key())).await? {
                return Err(ApiError::Conflict("节点授权已撤销"));
            }
            format!("撤销节点 {} 的管理和 Gateway 授权", n.name)
        }
        Lifecycle::Rotate(token) => {
            tx.rotate_node(net, id, &token_hash(token)).await?;
            format!("轮换节点 {} 的接入凭据和节点身份", n.name)
        }
        Lifecycle::Remove => {
            let msg = format!("移除节点 {}", n.name);
            bp.nodes.retain(|n| n.id != id);
            bp.policy.overrides.remove(id);
            bp.validate().map_err(|_| {
                ApiError::Conflict(
                    "节点仍有关联资源，请先解除凭证、手动对端、路由、服务和 VPN 引用",
                )
            })?;
            tx.delete_node(net, id).await?;
            msg
        }
    };
    tx.forget_node_keys(net, id).await?;
    // A temporary grant is distributed to the full members. Reconcile its
    // withdrawal/reissue without changing the node's role to full membership.
    let mut refresh = Vec::new();
    if grant {
        refresh = tx.other_active_nodes(net, id).await?;
        refresh.retain(|other| !bp.policy.network_options.credentials.contains_key(other));
        tx.bump_nodes(net, &refresh).await?;
    }
    tx.save_policy(net, &bp.policy).await?;
    tx.record(net, &summary).await?;
    let retire = c.gateway_service().is_some() && !tx.has_managed_nodes(net).await?;
    // Hold the same lock as authenticate() across invalidation and commit.
    // A failed/cancelled transaction may disconnect a peer, but a committed
    // revocation can never leave an old handle admitted.
    if let Some(sid) = live.iter().find(|(_, s)| s.node == id).map(|(sid, _)| *sid)
        && let Some(active) = live.remove(&sid)
        && let Some(socket) = active.socket
    {
        socket.close();
    }
    if let Some(gateway) = c.gateway_service() {
        gateway.revoke(net, id).await;
        if retire {
            gateway.remove(net).await;
        }
    }
    tx.commit().await?;
    drop(live);
    if !refresh.is_empty() {
        let _ = c.deployments.send(refresh.into());
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    revision: i64,
    policy: Policy,
    #[serde(default)]
    reset_mtu: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PreviewChange {
    revision: i64,
    policy: Policy,
    #[serde(default)]
    reset_mtu: Vec<String>,
    network: Option<PreviewNetwork>,
    node: Option<PreviewNode>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PreviewNetwork {
    name: String,
    cidr: String,
    mtu: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PreviewNode {
    id: String,
    name: String,
    ip: String,
    mtu_override: Value,
    revision: i64,
}

async fn policy(State(c): State<Control>, Path(net): Path<String>) -> ApiResult<Json<Policy>> {
    Ok(Json(c.blueprint(&net).await?.1.policy))
}
async fn preview(
    State(c): State<Control>,
    Path(net): Path<String>,
    b: Body<PreviewChange>,
) -> ApiResult<Json<Preview>> {
    let Json(d) = b?;
    if !d.reset_mtu.is_empty() && (d.network.is_some() || d.node.is_some()) {
        return Err("批量恢复 MTU 不能与网络或单节点编辑同时提交".into());
    }
    let result = match (d.network, d.node) {
        (Some(_), Some(_)) => return Err("一次只能预览一个网络或一个节点的配置".into()),
        (Some(network), None) => {
            edit_network(
                &c,
                &net,
                NetworkPatch {
                    name: Some(network.name),
                    cidr: Some(network.cidr),
                    mtu: network.mtu,
                    revision: d.revision,
                    policy: Some(d.policy),
                },
                false,
            )
            .await?
        }
        (None, Some(node)) => {
            edit_node(
                &c,
                &net,
                &node.id,
                NodePatch {
                    name: Some(node.name),
                    ip: Some(node.ip),
                    mtu_override: node.mtu_override,
                    network_revision: d.revision,
                    revision: node.revision,
                    policy: Some(d.policy),
                },
                false,
            )
            .await?
        }
        (None, None) => {
            let (rev, mut draft) = c.blueprint(&net).await?;
            if rev != d.revision {
                return Err(STALE);
            }
            draft.reset_mtu(&d.reset_mtu)?;
            draft.policy = d.policy;
            c.apply(&net, d.revision, &draft, "", false).await?
        }
    };
    Ok(Json(result))
}
async fn save(
    State(c): State<Control>,
    Path(net): Path<String>,
    b: Body<Change>,
) -> ApiResult<Json<Policy>> {
    let Json(d) = b?;
    let (rev, mut draft) = c.blueprint(&net).await?;
    if rev != d.revision {
        return Err(STALE);
    }
    let mut parts = vec![];
    if draft.reset_mtu(&d.reset_mtu)? {
        parts.push("恢复节点 MTU 继承")
    }
    let old = &draft.policy;
    if old.ipv4_pool != d.policy.ipv4_pool {
        parts.push("地址分配")
    }
    let mut options = old.network_options.clone();
    if options.derp != d.policy.network_options.derp {
        parts.push("DERP 中继");
        options.derp.clone_from(&d.policy.network_options.derp);
    }
    if old.defaults != d.policy.defaults
        || old.peers != d.policy.peers
        || old.peer_owners != d.policy.peer_owners
        || old.listen_port != d.policy.listen_port
        || options != d.policy.network_options
    {
        parts.push("网络默认值")
    }
    if old.overrides != d.policy.overrides {
        parts.push("节点覆盖")
    }
    if old.routes != d.policy.routes {
        parts.push("路由")
    }
    if old.services != d.policy.services {
        parts.push("服务")
    }
    if old.firewall != d.policy.firewall {
        if old.firewall.objects != d.policy.firewall.objects
            && old.firewall.rules == d.policy.firewall.rules
            && old.firewall.default_action == d.policy.firewall.default_action
        {
            parts.push("地址对象")
        } else {
            parts.push("防火墙")
        }
    }
    if old.vpn != d.policy.vpn || old.vpn_networks != d.policy.vpn_networks {
        parts.push("VPN")
    }
    draft.policy = d.policy;
    c.apply(
        &net,
        d.revision,
        &draft,
        &format!("发布{}", parts.join("、")),
        true,
    )
    .await?;
    Ok(Json(draft.policy))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Flow {
    source: String,
    destination: String,
    protocol: String,
    #[serde(default)]
    source_port: u16,
    #[serde(default)]
    port: u16,
}
async fn test_flow(
    State(c): State<Control>,
    Path(net): Path<String>,
    b: Body<Flow>,
) -> ApiResult<Json<Value>> {
    let Json(flow) = b?;
    let (revision, draft) = c.blueprint(&net).await?;
    let mut decision = flow_decision(&draft, &flow)?;
    decision["revision"] = json!(revision);
    Ok(Json(decision))
}

fn flow_decision(draft: &Blueprint, flow: &Flow) -> ApiResult<Value> {
    let check = check_from(
        &draft.policy,
        &flow.source,
        &flow.protocol,
        flow.source_port,
    )?;
    let (action, id) = check(&flow.destination, flow.port)?;
    let reason = draft
        .policy
        .firewall
        .rules
        .iter()
        .find(|r| Some(&r.id) == id.as_ref())
        .map(|r| format!("首条匹配规则「{}」", r.name))
        .unwrap_or_else(|| "没有命中规则，使用默认策略".into());
    let mut result = json!({"action":action,"rule_id":id,"reason":reason});
    let mut forwarding = Vec::new();
    for service in draft
        .policy
        .services
        .iter()
        .filter(|s| s.enabled && s.protocol == flow.protocol)
    {
        let node = draft
            .nodes
            .iter()
            .find(|n| n.id == service.node_id)
            .ok_or(ApiError::Database)?;
        let wildcard = service.bind_ip == "0.0.0.0";
        // Host sockets outside ET have no overlay inbound decision.
        let overlay = (wildcard || service.bind_ip == node.ip)
            && draft
                .policy
                .overrides
                .get(&node.id)
                .and_then(|o| o.advanced.no_tun)
                .or(draft.policy.defaults.advanced.no_tun)
                != Some(true);
        let target = service.target_ip == flow.destination && service.target_port == flow.port;
        let listener = service.bind_port == flow.port
            && (service.bind_ip == flow.destination || (overlay && node.ip == flow.destination));
        if !target && !listener {
            continue;
        }
        let entry = if overlay {
            let (action, rule_id) = check(&node.ip, service.bind_port)?;
            Some(json!({"ip":node.ip,"action":action,"rule_id":rule_id}))
        } else {
            None
        };
        forwarding.push(json!({
            "service_id":service.id, "matched":if target {"target"} else {"listener"}, "entry":entry
        }));
    }
    if !forwarding.is_empty() {
        result["forwarding"] = Value::Array(forwarding);
    }
    Ok(result)
}

#[test]
fn security_forwarding_decisions_distinguish_target_listener_and_host() {
    use layernet_core::policy::{Rule, Service};
    let mut draft = Blueprint {
        name: "test".into(),
        cidr: "10.1.0.0/24".into(),
        mtu: 1380,
        nodes: vec![Member {
            name: "edge".into(),
            id: "n".into(),
            ip: "10.1.0.2".into(),
            mtu_override: None,
        }],
        policy: Policy::default(),
    };
    let service = Service {
        id: "s".into(),
        name: "web".into(),
        node_id: "n".into(),
        enabled: true,
        protocol: "tcp".into(),
        bind_ip: "10.1.0.2".into(),
        bind_port: 8080,
        target_ip: "192.168.1.9".into(),
        target_port: 80,
    };
    draft.policy.services.push(service.clone());
    let mut flow = Flow {
        source: "10.1.0.3".into(),
        source_port: 40000,
        protocol: "tcp".into(),
        destination: service.target_ip.clone(),
        port: 80,
    };
    let rule = Rule {
        id: "backend".into(),
        enabled: true,
        action: "deny".into(),
        protocols: vec!["tcp".into()],
        sources: vec!["10.1.0.0/24".into()],
        destinations: vec![service.target_ip.clone()],
        ports: "80".into(),
        ..Default::default()
    };
    draft.policy.firewall.rules.push(rule.clone());
    let direct = flow_decision(&draft, &flow).unwrap();
    assert_eq!(direct["action"], "deny");
    assert_eq!(direct["forwarding"][0]["entry"]["action"], "allow");
    draft.policy.services[0].bind_ip = "0.0.0.0".into();
    draft.policy.firewall.rules.insert(
        0,
        Rule {
            id: "entrance".into(),
            destinations: vec![service.bind_ip.clone()],
            ports: "8080".into(),
            ..rule
        },
    );
    flow.destination = service.bind_ip;
    flow.port = 8080;
    let inbound = flow_decision(&draft, &flow).unwrap();
    assert_eq!(inbound["forwarding"][0]["matched"], "listener");
    assert_eq!(inbound["forwarding"][0]["entry"]["rule_id"], "entrance");
    flow.destination = service.target_ip;
    flow.port = 80;
    draft.policy.services[0].bind_ip = "127.0.0.1".into();
    assert_eq!(
        flow_decision(&draft, &flow).unwrap()["forwarding"][0]["entry"],
        Value::Null
    );
    flow.protocol = "udp".into();
    assert!(
        flow_decision(&draft, &flow)
            .unwrap()
            .get("forwarding")
            .is_none()
    );
    draft.policy.services[0].protocol = "udp".into();
    assert_eq!(
        flow_decision(&draft, &flow).unwrap()["forwarding"][0]["matched"],
        "target"
    );
    draft.policy.services[0].enabled = false;
    assert!(
        flow_decision(&draft, &flow)
            .unwrap()
            .get("forwarding")
            .is_none()
    );
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Activation {
    revision: i64,
    instance_id: String,
    confirm_name: String,
}

async fn activate(
    State(c): State<Control>,
    Path((net, id)): Path<(String, String)>,
    b: Body<Activation>,
) -> ApiResult<StatusCode> {
    let Json(approval) = b?;
    let _change = c.lifecycle.write().await;
    let sessions = c.sessions.lock().await;
    let mut tx = c.db.begin().await?;
    let target = tx.node_status(&net, &id).await?;
    let Some(instance) = target.et_instance.filter(|_| target.observing) else {
        return Err(ApiError::NotFound);
    };
    let version = target.node_revision;
    let name = target.name;
    if approval.revision != target.network_revision {
        return Err(STALE);
    }
    if instance != approval.instance_id || name != approval.confirm_name {
        return Err("请核对原 ET 实例 ID 和节点名称".into());
    }
    let active = sessions
        .values()
        .find(|s| s.net == net && s.node == id)
        .ok_or(ApiError::Conflict("必须先以仅观察模式接入客户端"))?;
    let state_ok = match &active.error {
        Some((v, msg)) => *v == version && layernet_easytier::migration_reviewed(msg),
        None => active.verified == Some(version),
    };
    if !state_ok {
        return Err(ApiError::Conflict("尚未完成实例归属检查，不能开启同步"));
    }
    tx.activate(&net, &id).await?;
    tx.record(&net, &format!("确认接管节点 {name}")).await?;
    tx.commit().await?;
    drop(sessions);
    let _ = c.deployments.send(vec![id].into());
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
#[tokio::test]
async fn revoke_serializes_with_first_login_and_rejects_late_heartbeats() {
    use layernet_easytier::Handler;
    let (c, token, id) = crate::control::tests::fixture().await;
    let (rev, _) = c.blueprint("a").await.unwrap();
    let (machine, sid) = (Uuid::new_v4(), Uuid::new_v4());
    let (_, revoked) = tokio::join!(
        c.desired(&token, machine, sid, "2.7.2", None),
        lifecycle(&c, "a", &id, rev, Lifecycle::Revoke)
    );
    revoked.unwrap();
    assert!(
        c.desired(&token, machine, sid, "2.7.2", None)
            .await
            .is_none()
    );
    let node = c.node("a", &id).await.unwrap();
    assert!(node.revoked && !node.online);
    assert_eq!(c.blueprint("a").await.unwrap().0, rev + 1);
}
