use crate::{auth::Auth, plan, runtime};
use async_trait::async_trait;

use serde_json::Value;
pub fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

use crate::database::{Database, NetworkRow, NodeRow, StoredSample};
use layernet_core::Subnet;
use layernet_easytier::{Desired, Handler, Observed, coordinator::Gateway};
use serde::Serialize;
use sha2::{Digest, Sha256};

use std::{
    collections::HashMap,
    net::{Ipv4Addr, SocketAddr},
    sync::Arc,
};
use tokio::sync::{Mutex, RwLock};
use uuid::Uuid;

use crate::error::{ApiError, ApiResult};

pub fn token_hash(token: &str) -> Vec<u8> {
    Sha256::digest(token.as_bytes()).to_vec()
}

pub fn random_key() -> String {
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

#[derive(Clone)]
pub struct Control {
    pub(crate) backups: Arc<crate::maintenance::Backups>,
    pub(crate) monitor: crate::observability::Monitor,
    pub entry: tokio::sync::watch::Sender<crate::gateway::Entry>,
    pub(crate) db: Database,
    pub(crate) history: crate::history::Cache,

    pub management_listen: SocketAddr,
    // Only live connections may attest a persisted revision after restart.
    // Acquire lifecycle before the session table. Regular node work shares a
    // read guard; revocation, disconnect and revision changes drain it first.
    pub(crate) lifecycle: Arc<RwLock<()>>,
    pub(crate) sessions: Arc<Mutex<HashMap<Uuid, Session>>>,
    pub auth: Auth,
    pub updates: tokio::sync::broadcast::Sender<String>,
    windows: Arc<Mutex<runtime::Windows>>,
    pub(crate) deployments: tokio::sync::broadcast::Sender<Arc<[String]>>,
    pub(crate) streams: Arc<tokio::sync::Semaphore>,
}

struct CachedDesired {
    token_digest: Vec<u8>,
    machine_id: Uuid,
    version: String,
    net_revision: i64,
    node_revision: i64,
    observing: bool,
    desired: Desired,
}

#[derive(Default)]
struct Worker {
    sample: Option<StoredSample>,
    observed: Option<(i64, Observed)>,
}

pub(crate) struct Session {
    // Serialize callbacks for one session only. Its write acknowledgments
    // disappear with the connection, including after a failed reconnect.
    worker: Arc<Mutex<Worker>>,
    pub(crate) socket: Option<layernet_easytier::Link>,
    lease: Option<(i64, Subnet)>,
    pub node: String,
    pub net: String,
    pub verified: Option<i64>,
    pub error: Option<(i64, String)>,
    pub stats: Option<Arc<Value>>,
    incidents: runtime::Incidents,
    stats_revision: Option<i64>,
    retry_revision: Option<i64>,
    pub updated_at: i64,
    pub profiles: HashMap<String, String>,
    cached: Option<CachedDesired>,
}

impl Session {
    pub fn fresh_stats(&self, revision: i64, at: i64) -> Option<&Value> {
        if self.stats_revision == Some(revision) && (0..30).contains(&(at - self.updated_at)) {
            self.stats.as_deref()
        } else {
            None
        }
    }

    pub(crate) fn invalidate(&mut self) {
        self.cached = None;
    }
}

#[derive(Serialize)]
pub struct Network {
    pub client_dhcp: bool,
    pub id: String,
    pub name: String,
    pub cidr: String,
    pub mtu: i64,
    pub revision: i64,
    pub nodes: Vec<Node>,
    #[serde(skip)]
    policy: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resources: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub degraded: Option<usize>,
}
impl From<NetworkRow> for Network {
    fn from(row: NetworkRow) -> Self {
        Self {
            client_dhcp: row.client_dhcp,
            id: row.id,
            name: row.name,
            cidr: row.cidr,
            mtu: row.mtu,
            revision: row.revision,
            nodes: Default::default(),
            policy: row.policy,
            resources: Default::default(),
            degraded: Default::default(),
        }
    }
}
#[derive(Serialize)]
pub struct Node {
    pub revoked: bool,
    pub observing: bool,
    pub instance_id: String,
    pub id: String,
    #[serde(skip)]
    network_id: String,
    pub name: String,
    pub ip: String,
    pub mtu_override: Option<i64>,
    effective_mtu: i64,
    pub revision: i64,
    applied_revision: Option<i64>,
    observed_mtu: Option<i64>,
    observed_name: Option<String>,
    pub observed_ip: Option<String>,
    version: Option<String>,
    pub online: bool,
    pub state: String,
    error: Option<String>,
}
impl From<NodeRow> for Node {
    fn from(row: NodeRow) -> Self {
        Self {
            revoked: row.revoked,
            observing: row.observing,
            instance_id: row.instance_id,
            id: row.id,
            network_id: row.network_id,
            name: row.name,
            ip: row.ip,
            mtu_override: row.mtu_override,
            effective_mtu: row.effective_mtu,
            revision: row.revision,
            applied_revision: row.applied_revision,
            observed_mtu: row.observed_mtu,
            observed_name: row.observed_name,
            observed_ip: row.observed_ip,
            version: row.version,
            online: Default::default(),
            state: Default::default(),
            error: Default::default(),
        }
    }
}

impl Control {
    pub fn new(storage: Database, management_addr: SocketAddr, auth: Auth) -> Self {
        Self {
            backups: Default::default(),
            monitor: Default::default(),

            history: Default::default(),
            entry: tokio::sync::watch::Sender::new(Default::default()),
            db: storage,
            management_listen: management_addr,
            lifecycle: Default::default(),
            sessions: Default::default(),
            auth,
            updates: tokio::sync::broadcast::channel(256).0,
            windows: Default::default(),
            deployments: tokio::sync::broadcast::channel(32).0,
            streams: Arc::new(tokio::sync::Semaphore::new(64)),
        }
    }

    pub async fn networks(&self) -> ApiResult<Vec<Network>> {
        self.inventory(None, None).await
    }

    pub async fn overview(&self) -> ApiResult<Vec<Network>> {
        let mut networks = self.networks().await?;
        for network in &mut networks {
            network.resources = Some(runtime::resources(
                &plan::parse_policy(&network.policy).map_err(|_| ApiError::Database)?,
            ));
            network.policy.clear();
        }
        Ok(networks)
    }

    async fn inventory(
        &self,
        network: Option<&str>,
        member: Option<&str>,
    ) -> ApiResult<Vec<Network>> {
        // Keep the observed lease and the session attesting it in one snapshot.
        let sessions = self.sessions.lock().await;
        self.inventory_locked(network, member, &sessions).await
    }

    pub async fn runtime_snapshot(&self, id: &str) -> ApiResult<Value> {
        let sessions = self.sessions.lock().await;
        let network = self
            .inventory_locked(Some(id), None, &sessions)
            .await?
            .into_iter()
            .next()
            .ok_or(ApiError::NotFound)?;
        let at = now();
        let rows = {
            let windows = self.windows.lock().await;
            let index: HashMap<_, _> = sessions
                .values()
                .filter(|s| s.net == id)
                .map(|s| (s.node.as_str(), s))
                .collect();
            network
                .nodes
                .iter()
                .map(|n| {
                    let session = index.get(n.id.as_str()).copied().filter(|_| n.online);
                    runtime::Reading::capture(id, session, n, &windows, at)
                })
                .collect()
        };
        drop(sessions);
        Ok(runtime::snapshot(network, rows, at))
    }

    async fn inventory_locked(
        &self,
        network: Option<&str>,
        member: Option<&str>,
        sessions: &HashMap<Uuid, Session>,
    ) -> ApiResult<Vec<Network>> {
        let (nets, nodes) = self.db.inventory(network, member).await?;
        let mut nets: Vec<_> = nets.into_iter().map(Network::from).collect();
        let nodes = nodes.into_iter().map(Node::from);
        let by_id: HashMap<_, _> = nets
            .iter()
            .enumerate()
            .map(|(i, n)| (n.id.clone(), i))
            .collect();
        let live: HashMap<_, _> = sessions.values().map(|s| (s.node.as_str(), s)).collect();
        for mut node in nodes {
            let active = live
                .get(node.id.as_str())
                .filter(|s| s.net == node.network_id && !node.revoked);
            node.online = active.is_some();
            node.state = match active {
                None if node.revoked => "offline",
                None if node.version.is_none() => "waiting",
                None => "offline",
                Some(s) => {
                    node.error = s
                        .error
                        .as_ref()
                        .filter(|(rev, _)| *rev == node.revision)
                        .map(|(_, message)| message.clone());
                    if node.error.is_some() {
                        "error"
                    } else if s.verified == Some(node.revision)
                        && node.applied_revision == Some(node.revision)
                    {
                        "applied"
                    } else {
                        "pending"
                    }
                }
            }
            .into();
            nets[by_id[&node.network_id]].nodes.push(node);
        }
        if network.is_none() {
            let at = now();
            for net in &mut nets {
                let fresh: HashMap<_, _> = net
                    .nodes
                    .iter()
                    .filter(|n| n.online)
                    .filter_map(|node| {
                        let session = live.get(node.id.as_str())?;
                        session.fresh_stats(node.revision, at)?;
                        Some((node.id.as_str(), session))
                    })
                    .collect();
                let mut pairs = std::collections::HashSet::new();
                for (&source, s) in &fresh {
                    for target in s.incidents.active(at).filter(|id| fresh.contains_key(id)) {
                        pairs.insert((source.min(target), source.max(target)));
                    }
                }
                net.degraded = Some(pairs.len());
            }
        }
        // ET can renegotiate its lease after joining the mesh. Compare only
        // currently verified peers. Never reserve an offline client's old lease.
        for net in nets.iter_mut().filter(|net| net.client_dhcp) {
            let mut leases = HashMap::new();
            for n in net.nodes.iter().filter(|n| n.state == "applied") {
                if let Some(ip) = &n.observed_ip {
                    *leases.entry(ip.clone()).or_insert(0) += 1;
                }
            }
            for n in &mut net.nodes {
                if n.state == "applied" && n.observed_ip.as_ref().is_some_and(|ip| leases[ip] > 1) {
                    n.state = "pending".to_owned();
                    n.applied_revision = None;
                    n.error = Some("DHCP 地址冲突，等待客户端重新协商".to_owned());
                }
            }
        }
        Ok(nets)
    }

    pub async fn network(&self, id: &str) -> ApiResult<Network> {
        self.inventory(Some(id), None)
            .await?
            .into_iter()
            .next()
            .ok_or(ApiError::NotFound)
    }

    pub async fn node(&self, network: &str, id: &str) -> ApiResult<Node> {
        self.inventory(Some(network), Some(id))
            .await?
            .into_iter()
            .flat_map(|n| n.nodes)
            .find(|n| n.id == id)
            .ok_or(ApiError::NotFound)
    }

    async fn authenticate(
        &self,
        token: &str,
        machine: Uuid,
        session: Uuid,
        version: &str,
        socket: Option<&layernet_easytier::Link>,
    ) -> anyhow::Result<Option<Desired>> {
        if token.len() != 64
            || machine.is_nil()
            || version.len() > 96
            || version.chars().any(char::is_control)
        {
            return Ok(None);
        }
        let digest = token_hash(token);
        let _stable = self.lifecycle.read().await;
        // Read the revision without pinning the session table during database I/O.
        let node = self
            .sessions
            .lock()
            .await
            .get(&session)
            .filter(|live| live.cached.is_some())
            .map(|live| live.node.clone());
        if let Some(node) = node
            && let Some(row) = self.db.heartbeat(&node).await?
            && row.token_digest == digest
            && let Some(live) = self.sessions.lock().await.get(&session)
            && live.node == node
            && let Some(cached) = &live.cached
            && cached.token_digest == digest
            && cached.machine_id == machine
            && cached.version == version
            && row.node_revision == cached.node_revision
            && row.network_revision == cached.net_revision
            && row.observing == cached.observing
        {
            return Ok(Some(cached.desired.clone()));
        }
        let mut sessions = self.sessions.lock().await;
        let mut tx = self.db.begin().await?;
        let target = tx.target(&digest).await?;
        let Some(t) = target else { return Ok(None) };
        let machine_id = machine.to_string();
        if t.machine_id
            .as_ref()
            .is_some_and(|bound| bound != &machine_id)
            || sessions
                .iter()
                .any(|(sid, s)| (*sid == session) != (s.node == t.id))
        {
            return Ok(None);
        }
        let mut policy =
            plan::parse_policy(&t.policy).map_err(|_| anyhow::anyhow!("无效网络策略"))?;
        if !policy.network_options.credentials.is_empty() {
            let revoked = tx.revoked_nodes(&t.network_id).await?;
            for id in revoked {
                policy.network_options.credentials.remove(&id);
            }
        }
        let addresses = tx.addresses(&t.network_id).await?;
        crate::auth::check_plaintext_secret(&t.network_secret, "网络密钥")?;
        let network_secret = t.network_secret;
        let vpn_key =
            if let Some(portal) = policy.vpn.iter().find(|v| v.node_id == t.id && v.enabled) {
                let stored = tx.portal_key(&t.network_id, &portal.id).await?;
                Some(if let Some(value) = stored {
                    crate::auth::check_key_32(&value, "VPN 入口密钥")?;
                    value
                } else {
                    use base64::{Engine, engine::general_purpose::STANDARD};
                    let key = STANDARD.encode(crate::auth::random_bytes::<32>()?);
                    tx.add_portal_key(&t.network_id, &portal.id, &key).await?;
                    key
                })
            } else {
                None
            };
        // Private keys are never part of a public blueprint. A member can
        // change roles, so also retain its old grant for ownership checks.
        let own_grant = format!("grant/{}", t.id);
        let opts = &policy.network_options;
        let mut required = std::collections::BTreeSet::new();
        anyhow::ensure!(opts.secure(), "托管网络未启用安全模式");
        if !opts.credentials.contains_key(&t.id) {
            required.insert(format!("node/{}", t.id));
        }
        required.extend(opts.credentials.keys().map(|id| format!("grant/{id}")));
        let mut identity_keys = std::collections::BTreeMap::new();
        let mut subjects = required.iter().collect::<Vec<_>>();
        subjects.push(&own_grant);
        let stored = tx.subject_keys(&t.network_id, &subjects).await?;
        for (subject, key) in stored {
            crate::auth::check_key_32(&key, "ET 节点身份密钥")?;
            required.remove(&subject);
            identity_keys.insert(subject, key);
        }
        for subject in required {
            use base64::{Engine, engine::general_purpose::STANDARD};
            let key = STANDARD.encode(crate::auth::random_bytes::<32>()?);
            tx.add_identity_key(&t.network_id, &subject, &key).await?;
            identity_keys.insert(subject, key);
        }
        let desired = Desired {
            retry: sessions
                .get(&session)
                .is_some_and(|s| s.retry_revision == Some(t.revision)),
            identity_keys,
            network_id: t.network_id.clone(),
            policy: Arc::new(policy),
            addresses: Arc::new(addresses),
            vpn_key,
            instance_id: t.instance_id.parse()?,
            node_id: t.id.parse()?,
            observing: t.observing,
            network_name: match t.et_name {
                Some(name) => {
                    crate::auth::check_plaintext_secret(&name, "ET 网络名")?;
                    name
                }
                None => format!("ln-{}", t.network_id),
            },
            network_secret,
            hostname: t.name,
            ip: t.ip.parse::<Ipv4Addr>()?,
            prefix: Subnet::parse(&t.cidr).map_err(anyhow::Error::msg)?.prefix,
            mtu: t.effective_mtu.try_into()?,
            revision: t.revision,
        };
        if t.machine_id.is_none() || t.version.as_deref() != Some(version) {
            tx.bind_machine(&t.id, &machine_id, version).await?;
        }
        let first = !sessions.contains_key(&session);
        if first {
            tx.event(
                &t.network_id,
                Some(&t.id),
                "online",
                &format!("{} 已连接", desired.hostname),
            )
            .await?;
        }
        tx.commit().await?;
        if let Some(service) = self.gateway_service() {
            service.authorize(&desired).await?;
        }
        if first {
            let _ = self.updates.send(format!("node:{}", t.network_id));
        }
        let lease = desired.policy.network_options.client_dhcp.then_some((
            desired.revision,
            Subnet::parse(&t.cidr).map_err(anyhow::Error::msg)?,
        ));
        let cached = CachedDesired {
            token_digest: digest,
            machine_id: machine,
            version: version.to_owned(),
            net_revision: t.network_revision,
            node_revision: t.revision,
            observing: t.observing,
            desired: desired.clone(),
        };
        if let Some(live) = sessions.get_mut(&session) {
            live.lease = lease;
            live.cached = Some(cached);
        } else {
            self.monitor.join(&t.id);
            sessions.insert(
                session,
                Session {
                    worker: Default::default(),
                    socket: socket.cloned(),
                    lease,
                    net: t.network_id,
                    stats: None,
                    incidents: Default::default(),
                    stats_revision: None,
                    retry_revision: None,
                    updated_at: 0,
                    profiles: HashMap::new(),
                    node: t.id,
                    verified: None,
                    error: None,
                    cached: Some(cached),
                },
            );
        }
        Ok(Some(desired))
    }
}

#[async_trait]
impl Handler for Control {
    fn remote_management(&self) -> bool {
        !self.management_listen.ip().is_loopback()
    }
    fn heartbeat_seen(&self) {
        self.monitor.heartbeat();
    }
    fn reconcile_observed(&self, elapsed: std::time::Duration, rebuild: bool, failed: bool) {
        self.monitor.reconcile(elapsed, rebuild, failed);
    }

    fn gateway(&self) -> Option<Arc<Gateway>> {
        self.gateway_service()
    }

    fn changes(&self) -> tokio::sync::broadcast::Receiver<Arc<[String]>> {
        self.deployments.subscribe()
    }

    async fn desired(
        &self,
        token: &str,
        machine: Uuid,
        session: Uuid,
        version: &str,
        socket: Option<&layernet_easytier::Link>,
    ) -> Option<Desired> {
        match self
            .authenticate(token, machine, session, version, socket)
            .await
        {
            Ok(next) => {
                if next.is_none() {
                    self.monitor.count("et_denied");
                }
                next
            }
            Err(_) => {
                tracing::error!("无法读取节点目标配置，暂停同步");
                None
            }
        }
    }

    async fn report(&self, session: Uuid, revision: i64, result: Result<Observed, String>) {
        let _stable = self.lifecycle.read().await;
        let Some(mut worker) = self.worker(session).await else {
            return;
        };
        let (net, node, lease) = {
            let sessions = self.sessions.lock().await;
            let active = &sessions[&session];
            if active.verified.is_some_and(|rev| rev > revision) {
                return;
            }
            if let Ok(value) = &result
                && worker
                    .observed
                    .as_ref()
                    .is_some_and(|(rev, last)| *rev == revision && last == value)
                && active.verified == Some(revision)
                && active.error.is_none()
            {
                return;
            }
            (active.net.clone(), active.node.clone(), active.lease)
        };
        // Forget the last acknowledgement before writing. Cancellation or a
        // failed commit must never suppress the next observation.
        worker.observed = None;
        let failure = match result {
            Ok(value) => {
                let ip = value.ip.to_string();
                let dynamic = lease.is_some_and(|(rev, subnet)| {
                    rev == revision && subnet.allocate(Some(&ip), &Default::default()).is_ok()
                });
                match self
                    .db
                    .save_observation(&node, revision, ip, value.mtu, &value.hostname, dynamic)
                    .await
                {
                    Ok(true) => {
                        let changed = {
                            let mut sessions = self.sessions.lock().await;
                            let active = sessions
                                .get_mut(&session)
                                .expect("session pinned by lifecycle");
                            let changed =
                                active.verified != Some(revision) || active.error.is_some();
                            active.verified = Some(revision);
                            active.error = None;
                            changed
                        };
                        if changed {
                            self.note(
                                &net,
                                &node,
                                "applied",
                                &format!("{} 已回读节点配置 v{revision}", value.hostname),
                            )
                            .await;
                        }
                        self.monitor.verified(&net, &node, revision);
                        worker.observed = Some((revision, value));
                        return;
                    }
                    Ok(_) => "配置已更新或回读不一致，等待同步".to_owned(),
                    Err(_) => {
                        self.monitor.count("storage_failures");
                        "无法保存回读结果".to_owned()
                    }
                }
            }
            Err(message) => message,
        };
        // Ignore superseded reports rather than recording spurious failures.
        if !self.current(&node, revision).await {
            return;
        }
        let mut sessions = self.sessions.lock().await;
        let active = sessions
            .get_mut(&session)
            .expect("session pinned by lifecycle");
        if failure == layernet_easytier::DHCP_PENDING
            && lease.is_some_and(|(rev, _)| rev == revision)
        {
            active.verified = None;
            active.error = None;
            return;
        }
        let changed = !active
            .error
            .as_ref()
            .is_some_and(|(v, m)| *v == revision && *m == failure);
        active.error = Some((revision, failure.clone()));
        drop(sessions);
        if changed {
            self.monitor.count("readback_failures");
            self.note(&net, &node, "error", &format!("v{revision} · {failure}"))
                .await;
        }
    }

    async fn clear_telemetry(&self, session: Uuid, revision: i64) {
        let _stable = self.lifecycle.read().await;
        let Some(mut worker) = self.worker(session).await else {
            return;
        };
        let mut sessions = self.sessions.lock().await;
        if let Some(active) = sessions.get_mut(&session)
            && active.stats_revision.is_some_and(|v| v <= revision)
        {
            worker.sample = None;
            let _ = self.updates.send(format!("stats:{}", active.net));
            active.incidents = Default::default();
            active.stats = None;
            active.stats_revision = None;
            active.updated_at = 0;
            active.profiles.clear();
        }
    }

    async fn telemetry(
        &self,
        session: Uuid,
        revision: i64,
        stats: Value,
        profiles: HashMap<String, String>,
    ) {
        let _stable = self.lifecycle.read().await;
        let Some(mut worker) = self.worker(session).await else {
            return;
        };
        let stamp = now();
        let (node, net, previous, mut incidents, peers) = {
            let sessions = self.sessions.lock().await;
            let active = &sessions[&session];
            let continuous = active.stats_revision == Some(revision)
                && active
                    .stats
                    .as_ref()
                    .is_some_and(|s| s["counter_epoch"] == stats["counter_epoch"]);
            let previous = if continuous { active.updated_at } else { 0 };
            let incidents = if continuous {
                active.incidents.clone()
            } else {
                Default::default()
            };
            let peers = if stats["peers"]
                .as_array()
                .is_some_and(|rows| !rows.is_empty())
            {
                sessions
                    .iter()
                    .filter(|(key, other)| **key != session && other.net == active.net)
                    .filter_map(|(_, other)| {
                        let version = other.stats_revision?;
                        let peer = other.fresh_stats(version, stamp)?["peer_id"].as_u64()?;
                        Some((peer, (other.node.clone(), version)))
                    })
                    .collect()
            } else {
                HashMap::new()
            };
            (
                active.node.clone(),
                active.net.clone(),
                previous,
                incidents,
                peers,
            )
        };
        if let (Some(rx), Some(tx)) = (stats["rx_bytes"].as_i64(), stats["tx_bytes"].as_i64()) {
            let sample = StoredSample {
                revision,
                minute: stamp / 60,
                rx,
                tx,
                epoch: stats["counter_epoch"].as_str().map(str::to_owned),
            };
            if !self.persist_sample(&mut worker, &net, &node, sample).await {
                return;
            }
        } else {
            self.monitor.count("sample_failures");
            tracing::warn!("累计计数缺失或超出整数范围，未记录分钟采样");
            if !self.current(&node, revision).await {
                return;
            }
        }
        self.monitor.sample();
        if incidents
            .observe(&self.db, (&node, revision), &peers, &stats, stamp)
            .await
        {
            let _ = self.updates.send(format!("events:{net}"));
        }
        let mut sessions = self.sessions.lock().await;
        let active = sessions
            .get_mut(&session)
            .expect("session pinned by lifecycle");
        active.incidents = incidents;
        let mut windows = self.windows.lock().await;
        windows.record(&net, &active.node, stamp, previous, &stats);
        // One invalidation per active network per burst. A dense mesh must not
        // turn one collection cycle into hundreds of full snapshot requests.
        if self.updates.receiver_count() > 0 && windows.pending.insert(net.clone()) {
            let updates = self.updates.clone();
            let state = self.windows.clone();
            tokio::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                state.lock().await.pending.remove(&net);
                let _ = updates.send(format!("stats:{net}"));
            });
        }
        drop(windows);
        active.updated_at = stamp;
        active.stats_revision = Some(revision);
        active.stats = Some(Arc::new(stats));
        active.profiles = profiles;
    }
    async fn can_patch_connectors(&self, session: Uuid, revision: i64) -> bool {
        let _stable = self.lifecycle.read().await;
        let node = self
            .sessions
            .lock()
            .await
            .get(&session)
            .filter(|s| {
                s.cached
                    .as_ref()
                    .is_some_and(|cached| !cached.observing && cached.node_revision == revision)
            })
            .map(|s| s.node.clone());
        let Some(id) = node else { return false };
        match self.db.heartbeat(&id).await {
            Ok(Some(row)) => !row.observing && row.node_revision == revision,
            Ok(None) => false,
            Err(_) => {
                tracing::warn!("无法核对 Gateway 连接器的节点状态");
                false
            }
        }
    }
    async fn disconnected(&self, session: Uuid) {
        let _change = self.lifecycle.write().await;
        let active = self.sessions.lock().await.remove(&session);
        if let Some(active) = active {
            self.monitor.leave(&active.node);
            self.note(&active.net, &active.node, "offline", "管理连接断开")
                .await;
        }
    }
}

impl Control {
    // A duplicate still updates live rates and incidents, but only for the
    // current authorized revision. Never memoize a failed or cancelled write.
    async fn persist_sample(
        &self,
        worker: &mut Worker,
        net: &str,
        node: &str,
        sample: StoredSample,
    ) -> bool {
        if worker.sample.as_ref() == Some(&sample) {
            return self.current(node, sample.revision).await;
        }
        worker.sample = None;
        let _pending = self.history.writing(net, sample.minute);
        match self.db.store_sample(node, &sample).await {
            Ok(false) => false,
            Ok(_) => {
                worker.sample = Some(sample);
                true
            }
            Err(_) => {
                self.monitor.count("sample_failures");
                tracing::warn!("采样未写入数据库");
                self.current(node, sample.revision).await
            }
        }
    }

    async fn current(&self, node: &str, revision: i64) -> bool {
        match self.db.current_revision(node).await {
            Ok(current) => current == Some(revision),
            Err(_) => {
                tracing::warn!("无法核对回报版本");
                false
            }
        }
    }
    async fn worker(&self, session: Uuid) -> Option<tokio::sync::OwnedMutexGuard<Worker>> {
        let worker = self.sessions.lock().await.get(&session)?.worker.clone();
        Some(worker.lock_owned().await)
    }

    async fn note(&self, net: &str, node: &str, kind: &str, message: &str) {
        if self.db.node_event(net, node, kind, message).await.is_err() {
            tracing::warn!("事件未写入")
        }
        let _ = self.updates.send(format!("node:{net}"));
    }
    pub async fn retry_node(&self, net: &str, id: &str, revision: i64) -> ApiResult<()> {
        let _change = self.lifecycle.write().await;
        let mut sessions = self.sessions.lock().await;
        let mut tx = self.db.begin().await?;
        let target = tx.node_status(net, id).await?;
        let version = target.node_revision;
        if target.network_revision != revision {
            return Err(plan::STALE);
        }
        let failed = sessions.values_mut().find(|s| {
            s.node == id && s.net == net && s.error.as_ref().is_some_and(|(v, _)| *v == version)
        });
        let Some(active) = failed.filter(|_| !target.observing) else {
            return Err(ApiError::Conflict(
                "仅可重试已开启同步且当前版本下发失败的在线节点",
            ));
        };
        // A deliberate retry gets its own version. An old report cannot confirm it.
        tx.retry_node(net, id).await?;
        tx.record(net, &format!("手动重新下发节点 {}", target.name))
            .await?;
        tx.commit().await?;
        active.retry_revision = Some(version + 1);
        active.invalidate();
        drop(sessions);
        let _ = self.deployments.send(vec![id.to_owned()].into());
        Ok(())
    }

    pub async fn housekeeping(&self) {
        let mut timer = tokio::time::interval(std::time::Duration::from_secs(3600));
        loop {
            timer.tick().await;
            let mut clean = true;
            let at = now();
            if self
                .db
                .prune_monitor(at - 7 * 86400, at - 90 * 86400)
                .await
                .is_err()
            {
                clean = false;
                tracing::warn!("无法清理控制面历史");
            }
            if self.db.prune_samples(at / 60 - 7 * 1440).await.is_err() {
                clean = false;
                tracing::warn!("无法轮换采样历史");
            }
            if self.db.prune_activity(at - 30 * 86400).await.is_err() {
                clean = false;
                tracing::warn!("无法轮换事件历史");
            }
            if self.db.prune_audit(at - 180 * 86400).await.is_err() {
                clean = false;
                tracing::warn!("无法轮换过期操作记录");
            }
            if self.db.prune_revisions().await.is_err() {
                clean = false;
                tracing::warn!("无法轮换配置版本历史");
            }
            self.monitor.cleaned(clean);
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub(crate) async fn fixture() -> (Control, String, String) {
        let storage = Database::memory().await;
        let db = storage.test_pool();
        let auth = Auth::test();
        let mut policy = layernet_easytier::policy::Policy::default();
        plan::secure_defaults(&mut policy);
        sqlx::query("INSERT INTO networks(id,name,cidr,mtu,network_secret) VALUES('a','Lab','10.42.0.0/24',1380,$1)")
            .bind(random_key()).execute(db).await.unwrap();
        sqlx::query("UPDATE networks SET policy=$1")
            .bind(plan::encode(&policy).unwrap())
            .execute(db)
            .await
            .unwrap();
        let token = random_key();
        let id = Uuid::new_v4().to_string();
        sqlx::query("INSERT INTO nodes(id,network_id,name,ip,token_digest) VALUES($1,'a','Node','10.42.0.1',$2)")
            .bind(&id).bind(token_hash(&token)).execute(db).await.unwrap();
        (
            Control::new(storage, "127.0.0.1:0".parse().unwrap(), auth),
            token,
            id,
        )
    }

    #[tokio::test]
    async fn managed_upgrade_is_atomic_idempotent_and_keeps_history_and_observation() {
        let (c, token, id) = fixture().await;
        let (_, mut old) = c.blueprint("a").await.unwrap();
        old.policy.network_options.secure_mode = None;
        old.policy.defaults.advanced.disable_encryption = Some(true);
        old.policy.network_options.client_dhcp = true;
        old.policy
            .firewall
            .rules
            .push(layernet_easytier::policy::Rule {
                id: Uuid::new_v4().to_string(),
                name: "Disabled".into(),
                enabled: false,
                sources: vec!["*".into()],
                destinations: vec![id.clone()],
                protocols: vec!["any".into()],
                ports: " \t".into(),
                action: "deny".into(),
                ..Default::default()
            });
        old.policy
            .overrides
            .entry(id.clone())
            .or_default()
            .advanced
            .encryption_algorithm = Some("xor".into());
        sqlx::query("UPDATE networks SET policy=$1")
            .bind(plan::encode(&old.policy).unwrap())
            .execute(c.db.test_pool())
            .await
            .unwrap();
        sqlx::query("UPDATE nodes SET observing=1,applied_revision=1")
            .execute(c.db.test_pool())
            .await
            .unwrap();
        c.prepare().await.unwrap();
        c.prepare().await.unwrap();
        let (rev, current) = c.blueprint("a").await.unwrap();
        assert_eq!(rev, 2);
        assert!(current.policy.network_options.secure());
        assert_eq!(current.policy.firewall.rules[0].destinations, ["10.42.0.1"]);
        assert!(current.policy.firewall.rules[0].ports.is_empty());
        assert!(
            current
                .policy
                .defaults
                .advanced
                .disable_encryption
                .is_none()
        );
        assert!(
            current.policy.overrides[&id]
                .advanced
                .encryption_algorithm
                .is_none()
        );
        let row = c.node("a", &id).await.unwrap();
        assert!(row.observing && row.applied_revision.is_none());
        assert_eq!(row.revision, 2);
        let text: String = sqlx::query_scalar("SELECT snapshot FROM revisions WHERE revision=1")
            .fetch_one(c.db.test_pool())
            .await
            .unwrap();
        let mut baseline: plan::Blueprint = serde_json::from_str(&text).unwrap();
        assert_eq!(baseline, old);
        assert!(plan::upgrade_managed(&mut baseline.policy));
        assert!(baseline.upgrade_firewall().unwrap());
        assert_eq!(baseline, current);
        let d = c
            .desired(&token, Uuid::new_v4(), Uuid::new_v4(), "2.7.2", None)
            .await
            .unwrap();
        assert!(d.observing && d.policy.network_options.secure());
    }

    #[tokio::test]
    async fn invalid_legacy_selectors_abort_startup_upgrade() {
        let (c, _, id) = fixture().await;
        let (_, mut old) = c.blueprint("a").await.unwrap();
        old.policy
            .firewall
            .rules
            .push(layernet_easytier::policy::Rule {
                id: Uuid::new_v4().to_string(),
                name: "Unknown".into(),
                enabled: true,
                sources: vec![id],
                protocols: vec!["tcp".into()],
                action: "allow".into(),
                ..Default::default()
            });
        let unknown = Uuid::new_v4().to_string();
        for (destination, ports) in [
            (unknown.as_str(), "+22"),
            ("10.42.0.1/024", "+22"),
            ("*", "+"),
            ("*", "1+2"),
            ("*", "+ 22"),
            ("*", "+33-+22"),
        ] {
            let rule = &mut old.policy.firewall.rules[0];
            rule.destinations = vec![destination.into()];
            rule.ports = ports.into();
            sqlx::query("UPDATE networks SET policy=$1")
                .bind(plan::encode(&old.policy).unwrap())
                .execute(c.db.test_pool())
                .await
                .unwrap();
            assert!(c.prepare().await.is_err(), "{destination} {ports}");
            let (revision, stored) = c.blueprint("a").await.unwrap();
            assert_eq!(revision, 1);
            assert_eq!(stored, old);
        }
    }

    #[tokio::test]
    async fn failed_role_change_resamples_the_authorized_identity_after_rollback() {
        let (c, token, id) = fixture().await;
        c.entry.send_modify(|entry| {
            entry.gateway = Some(Arc::new(Gateway::new("lab.test:22020", false).unwrap()))
        });
        sqlx::query("INSERT INTO nodes(id,network_id,name,ip,token_digest) VALUES($1,'a','Other','10.42.0.2',$2)")
            .bind(Uuid::new_v4().to_string()).bind(token_hash(&random_key())).execute(c.db.test_pool()).await.unwrap();
        c.prepare().await.unwrap();
        let (machine, session) = (Uuid::new_v4(), Uuid::new_v4());
        let first = c
            .desired(&token, machine, session, "2.7.2", None)
            .await
            .unwrap();
        let (revision, mut next) = c.blueprint("a").await.unwrap();
        next.policy.network_options.credentials.insert(
            id.clone(),
            serde_json::from_value(serde_json::json!({
                "expiry_unix":now()+3600,"allow_relay":false,"reusable":false
            }))
            .unwrap(),
        );
        sqlx::query("CREATE TRIGGER fail_history BEFORE INSERT ON revisions BEGIN SELECT RAISE(ABORT,'rollback'); END;")
            .execute(c.db.test_pool()).await.unwrap();
        assert!(matches!(
            c.apply("a", revision, &next, "role", true).await,
            Err(ApiError::Database)
        ));
        assert!(c.sessions.lock().await[&session].cached.is_none());
        let restored = c
            .desired(&token, machine, session, "2.7.2", None)
            .await
            .unwrap();
        assert!(restored.identity_keys == first.identity_keys);
        sqlx::query("DROP TRIGGER fail_history")
            .execute(c.db.test_pool())
            .await
            .unwrap();
        c.apply("a", revision, &next, "role", true).await.unwrap();
        let limited = c
            .desired(&token, machine, session, "2.7.2", None)
            .await
            .unwrap();
        assert!(!limited.identity_keys.contains_key(&format!("node/{id}")));
        next.policy.network_options.credentials.clear();
        c.apply("a", revision + 1, &next, "promote", true)
            .await
            .unwrap();
        let promoted = c
            .desired(&token, machine, session, "2.7.2", None)
            .await
            .unwrap();
        let key = format!("node/{id}");
        assert!(promoted.identity_keys[&key] != first.identity_keys[&key]);
    }

    #[tokio::test]
    async fn derp_checks_the_staged_identity_before_preview_or_commit() {
        let (c, _, _) = fixture().await;
        let (rev, mut next) = c.blueprint("a").await.unwrap();
        next.policy.network_options.secure_mode = Some(true);
        next.policy.network_options.derp = Some(
            serde_json::from_value(serde_json::json!({
                "enabled":true, "endpoints":[{"url":"derp://relay.example","enabled":true}]
            }))
            .unwrap(),
        );
        // The display name is independent of a migrated ET network name.
        assert!(c.apply("a", rev, &next, "", false).await.is_ok());
        sqlx::query("UPDATE networks SET et_name=$1 WHERE id='a'")
            .bind("default")
            .execute(c.db.test_pool())
            .await
            .unwrap();
        for save in [false, true] {
            assert!(matches!(c.apply("a",rev,&next,"DERP",save).await,
                Err(ApiError::Invalid(reason)) if reason.contains("DERP")));
        }
        let (current, stored) = c.blueprint("a").await.unwrap();
        assert_eq!(current, rev);
        assert!(stored.policy.network_options.derp.is_none());
    }

    #[tokio::test]
    async fn gateway_changes_require_a_live_current_session() {
        let (c, token, _) = fixture().await;
        let session = Uuid::new_v4();
        let d = c
            .desired(&token, Uuid::new_v4(), session, "2.7.2", None)
            .await
            .unwrap();
        assert!(c.can_patch_connectors(session, d.revision).await);
        assert!(!c.can_patch_connectors(session, d.revision + 1).await);
        for flag in [1_i64, 0] {
            sqlx::query("UPDATE nodes SET observing=$1 WHERE id=$2")
                .bind(flag)
                .bind(d.node_id.to_string())
                .execute(c.db.test_pool())
                .await
                .unwrap();
            assert_eq!(c.can_patch_connectors(session, d.revision).await, flag == 0);
        }
        c.disconnected(session).await;
        assert!(!c.can_patch_connectors(session, d.revision).await);
    }

    #[tokio::test]
    async fn only_committed_effective_changes_wake_members() {
        let (c, _, id) = fixture().await;
        c.prepare().await.unwrap();
        let mut changes = c.changes();
        let (rev, mut draft) = c.blueprint("a").await.unwrap();
        let seed = "tcp://seed.invalid:11010".to_string();
        draft.policy.peer_owners.insert(seed.clone(), id.clone());
        assert!(c.apply("a", rev, &draft, "orphan", true).await.is_err());
        draft.policy.peers.push(seed.clone());
        draft
            .policy
            .peer_owners
            .insert(seed.clone(), Uuid::new_v4().to_string());
        assert!(c.apply("a", rev, &draft, "foreign", true).await.is_err());
        draft.policy.peer_owners.insert(seed, id.clone());
        let preview = c.apply("a", rev, &draft, "self", true).await.unwrap();
        assert!(preview.affected.is_empty());
        draft.policy.peer_owners.clear();
        let preview = c
            .apply("a", rev + 1, &draft, "external", false)
            .await
            .unwrap();
        assert_eq!(preview.affected, std::slice::from_ref(&id));
        assert!(c.apply("a", rev, &draft, "stale", true).await.is_err());
        assert!(changes.try_recv().is_err());
        c.apply("a", rev + 1, &draft, "external", true)
            .await
            .unwrap();
        assert_eq!(changes.try_recv().unwrap().as_ref(), &[id]);
        assert_eq!(c.blueprint("a").await.unwrap().0, rev + 2);
        assert!(changes.try_recv().is_err());
    }

    #[tokio::test]
    async fn node_binds_once_and_only_the_current_session_can_report() {
        let (c, token, id) = fixture().await;
        let machine = Uuid::new_v4();
        let old = Uuid::new_v4();
        let new = Uuid::new_v4();
        let d = c
            .desired(&token, machine, old, "2.7.2", None)
            .await
            .unwrap();
        assert_eq!(d.instance_id.to_string(), id);
        assert!(
            c.desired(&token, machine, new, "2.7.2", None)
                .await
                .is_none()
        );
        c.disconnected(old).await;
        assert!(
            c.desired(&token, Uuid::new_v4(), new, "2.7.2", None)
                .await
                .is_none()
        );
        assert!(
            c.desired(&token, machine, new, "2.7.2", None)
                .await
                .is_some()
        );
        let observed = Observed {
            hostname: d.hostname,
            ip: d.ip,
            mtu: d.mtu,
        };
        c.report(old, 1, Ok(observed.clone())).await;
        assert_eq!(c.node("a", &id).await.unwrap().state, "pending");
        c.report(new, 1, Ok(observed)).await;
        assert_eq!(c.node("a", &id).await.unwrap().state, "applied");
        c.disconnected(new).await;
        assert_eq!(c.node("a", &id).await.unwrap().state, "offline");
        c.desired(&token, machine, Uuid::new_v4(), "2.7.2", None)
            .await
            .unwrap();
        assert_eq!(c.node("a", &id).await.unwrap().state, "pending");
    }

    #[tokio::test]
    async fn retry_requires_a_current_failure_and_never_unlocks_observation() {
        let (c, token, id) = fixture().await;
        let session = Uuid::new_v4();
        c.desired(&token, Uuid::new_v4(), session, "2.7.2", None)
            .await
            .unwrap();
        assert!(c.retry_node("a", &id, 1).await.is_err());
        c.report(session, 1, Err("同步失败".into())).await;
        sqlx::query("UPDATE nodes SET observing=1")
            .execute(c.db.test_pool())
            .await
            .unwrap();
        assert!(c.retry_node("a", &id, 1).await.is_err());
        sqlx::query("UPDATE nodes SET observing=0")
            .execute(c.db.test_pool())
            .await
            .unwrap();
        c.retry_node("a", &id, 1).await.unwrap();
        assert_eq!(c.node("a", &id).await.unwrap().revision, 2);
        assert_eq!(c.network("a").await.unwrap().revision, 2);
        assert!(c.retry_node("a", &id, 1).await.is_err());
        assert!(c.retry_node("a", &id, 2).await.is_err());
    }

    #[tokio::test]
    async fn heartbeat_cache_invalidates_on_revision_and_retry_wakes_node() {
        let (c, token, id) = fixture().await;
        let machine = Uuid::new_v4();
        let session = Uuid::new_v4();
        let mut deployments = c.changes();
        let first = c
            .desired(&token, machine, session, "2.7.2", None)
            .await
            .unwrap();
        // Repeated steady heartbeat reuses cached Desired without losing fields.
        let cached = c
            .desired(&token, machine, session, "2.7.2", None)
            .await
            .unwrap();
        assert_eq!(cached.revision, first.revision);
        assert!(!cached.retry);
        assert_eq!(cached.hostname, first.hostname);
        c.report(session, 1, Err("下发失败".into())).await;
        c.retry_node("a", &id, 1).await.unwrap();
        assert_eq!(
            deployments.try_recv().unwrap().as_ref(),
            std::slice::from_ref(&id)
        );
        let refreshed = c
            .desired(&token, machine, session, "2.7.2", None)
            .await
            .unwrap();
        assert_eq!(refreshed.revision, 2);
        assert!(refreshed.retry);
        c.disconnected(session).await;
        let reconnected = c
            .desired(&token, machine, Uuid::new_v4(), "2.7.2", None)
            .await
            .unwrap();
        assert!(!reconnected.retry);
    }

    #[tokio::test]
    async fn dhcp_conflicts_are_symmetric_and_resolve_without_republishing() {
        let (c, key, id) = fixture().await;
        let other = Uuid::new_v4().to_string();
        let key2 = random_key();
        sqlx::query("INSERT INTO nodes(id,network_id,name,ip,token_digest) VALUES($1,'a','Peer','10.42.0.2',$2)")
            .bind(&other).bind(token_hash(&key2)).execute(c.db.test_pool()).await.unwrap();
        let mut policy = layernet_easytier::policy::Policy::default();
        policy.network_options.client_dhcp = true;
        plan::secure_defaults(&mut policy);
        sqlx::query("UPDATE networks SET policy=$1")
            .bind(plan::encode(&policy).unwrap())
            .execute(c.db.test_pool())
            .await
            .unwrap();
        let (one, two) = (Uuid::new_v4(), Uuid::new_v4());
        let report = |sid, name: &str, ip: &str| {
            c.report(
                sid,
                1,
                Ok(Observed {
                    hostname: name.to_owned(),
                    ip: ip.parse().unwrap(),
                    mtu: 1380,
                }),
            )
        };
        for (session, token, name) in [(one, key, "Node"), (two, key2, "Peer")] {
            c.desired(&token, Uuid::new_v4(), session, "2.7.2", None)
                .await
                .unwrap();
            report(session, name, "10.42.0.10").await;
        }
        let state = c.network("a").await.unwrap();
        assert_eq!(state.nodes.len(), 2);
        for node in &state.nodes {
            assert_eq!(node.state, "pending");
            assert!(node.error.as_ref().unwrap().contains("地址冲突"));
            assert_eq!(node.applied_revision, None);
            assert_eq!(c.node("a", &node.id).await.unwrap().state, "pending");
            assert!(c.retry_node("a", &node.id, 1).await.is_err());
        }
        let metrics = crate::operations::metrics(axum::extract::State(c.clone()))
            .await
            .unwrap();
        assert_eq!(
            metrics
                .lines()
                .filter(|l| l.starts_with("layernet_synced{") && l.ends_with(" 0"))
                .count(),
            2
        );
        report(two, "Peer", "10.42.0.11").await;
        assert!(
            c.networks().await.unwrap()[0]
                .nodes
                .iter()
                .all(|n| n.state == "applied" && n.error.is_none())
        );
        report(two, "Peer", "10.42.0.10").await;
        assert_eq!(c.node("a", &id).await.unwrap().state, "pending");
        c.disconnected(two).await;
        assert_eq!(c.node("a", &id).await.unwrap().state, "applied");
        assert_eq!(c.node("a", &other).await.unwrap().state, "offline");
    }

    #[tokio::test]
    async fn telemetry_is_current_only_until_failure_expiry_or_revision_change() {
        use axum::extract::{Path, State};
        let (c, token, _) = fixture().await;
        let sid = Uuid::new_v4();
        c.desired(&token, Uuid::new_v4(), sid, "2.7.2", None)
            .await
            .unwrap();
        let send = |rev, rx| {
            c.telemetry(
                sid,
                rev,
                serde_json::json!({"rx_bytes":rx,"tx_bytes":20,"counter_epoch":"one"}),
                HashMap::from([("client".into(), "profile".into())]),
            )
        };
        let read = || crate::operations::telemetry(State(c.clone()), Path("a".into()));
        let metrics = || crate::operations::metrics(State(c.clone()));
        send(1, 10).await;
        assert_eq!(read().await.unwrap().0["nodes"][0]["stats"]["rx_bytes"], 10);
        assert!(
            metrics()
                .await
                .unwrap()
                .contains("layernet_rx_bytes_total{")
        );
        c.sessions.lock().await.get_mut(&sid).unwrap().updated_at -= 30;
        let stale = read().await.unwrap();
        assert!(stale.0["nodes"][0]["stats"].is_null());
        assert_eq!(stale.0["nodes"][0]["updated_at"], 0);
        assert!(
            !metrics()
                .await
                .unwrap()
                .contains("layernet_rx_bytes_total{")
        );
        send(1, 15).await;
        sqlx::query("UPDATE nodes SET revision=2")
            .execute(c.db.test_pool())
            .await
            .unwrap();
        assert!(read().await.unwrap().0["nodes"][0]["stats"].is_null());
        send(2, 30).await;
        send(1, 99).await;
        c.clear_telemetry(sid, 1).await;
        assert_eq!(read().await.unwrap().0["nodes"][0]["stats"]["rx_bytes"], 30);
        let latest: (i64, String) =
            sqlx::query_as("SELECT rx,counter_epoch FROM samples ORDER BY minute DESC LIMIT 1")
                .fetch_one(c.db.test_pool())
                .await
                .unwrap();
        assert_eq!(latest, (30, "one".into()));
        c.clear_telemetry(sid, 2).await;
        assert!(read().await.unwrap().0["nodes"][0]["stats"].is_null());
        assert!(c.sessions.lock().await[&sid].profiles.is_empty());
    }

    #[tokio::test]
    async fn sampling_waits_outside_the_session_table_and_pins_its_owner() {
        let (c, token, _) = fixture().await;
        let sid = Uuid::new_v4();
        c.desired(&token, Uuid::new_v4(), sid, "2.7.2", None)
            .await
            .unwrap();
        let db = c.db.test_pool().acquire().await.unwrap();
        let send = || {
            c.telemetry(
                sid,
                1,
                serde_json::json!({"rx_bytes":1,"tx_bytes":2}),
                HashMap::new(),
            )
        };
        let pending = send();
        tokio::pin!(pending);
        tokio::select! {
            biased;
            _=&mut pending=>panic!("unexpected progress with writer reserved"),
            _=std::future::ready(())=>{}
        }
        assert!(c.sessions.try_lock().is_ok());
        assert!(c.lifecycle.try_write().is_err());
        drop(db);
        pending.await;
        c.disconnected(sid).await;
        sqlx::query("DELETE FROM samples")
            .execute(c.db.test_pool())
            .await
            .unwrap();
        send().await;
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM samples")
                .fetch_one(c.db.test_pool())
                .await
                .unwrap(),
            0
        );
    }

    #[tokio::test]
    async fn dedup_preserves_live_stats_epoch_changes_and_retries_failed_storage() {
        let (c, token, _) = fixture().await;
        let sid = Uuid::new_v4();
        c.desired(&token, Uuid::new_v4(), sid, "2.7.2", None)
            .await
            .unwrap();
        let send = |epoch: &str, seq| {
            c.telemetry(sid,1,serde_json::json!({"rx_bytes":10,"tx_bytes":20,"counter_epoch":epoch,"sequence":seq}),HashMap::new())
        };
        send("one", 1).await;
        send("one", 2).await;
        assert_eq!(
            c.sessions.lock().await[&sid].stats.as_ref().unwrap()["sequence"],
            2
        );
        sqlx::query("CREATE TRIGGER fail_sample BEFORE INSERT ON samples BEGIN SELECT RAISE(ABORT,'failed'); END")
            .execute(c.db.test_pool()).await.unwrap();
        send("two", 3).await;
        assert!(c.worker(sid).await.unwrap().sample.is_none());
        sqlx::query("DROP TRIGGER fail_sample")
            .execute(c.db.test_pool())
            .await
            .unwrap();
        send("two", 4).await;
        let epoch: String =
            sqlx::query_scalar("SELECT counter_epoch FROM samples ORDER BY minute DESC LIMIT 1")
                .fetch_one(c.db.test_pool())
                .await
                .unwrap();
        assert_eq!(epoch, "two");
        sqlx::query("UPDATE nodes SET revision=2")
            .execute(c.db.test_pool())
            .await
            .unwrap();
        send("two", 5).await;
        assert_eq!(
            c.sessions.lock().await[&sid].stats.as_ref().unwrap()["sequence"],
            4
        );
    }

    #[tokio::test]
    async fn concurrent_saves_from_same_revision_commit_exactly_once() {
        let (c, _, _) = fixture().await;
        let (rev, mut first) = c.blueprint("a").await.unwrap();
        let mut second = first.clone();
        first.mtu = 1300;
        second.mtu = 1320;
        let (a, b) = tokio::join!(
            c.apply("a", rev, &first, "first", true),
            c.apply("a", rev, &second, "second", true)
        );
        let (current, stored) = c.blueprint("a").await.unwrap();
        assert_eq!(current, rev + 1);
        assert!(matches!(
            (&a, &b),
            (Ok(_), Err(ApiError::Conflict(_))) | (Err(ApiError::Conflict(_)), Ok(_))
        ));
        assert_eq!(stored, if a.is_ok() { first } else { second });
    }

    #[tokio::test]
    async fn superseded_report_does_not_record_false_activity_error() {
        let (c, token, id) = fixture().await;
        let session = Uuid::new_v4();
        let d = c
            .desired(&token, Uuid::new_v4(), session, "2.7.2", None)
            .await
            .unwrap();
        // Simulate a concurrent publish moving nodes.revision ahead before the old report lands.
        sqlx::query("UPDATE nodes SET revision=2 WHERE id=$1")
            .bind(&id)
            .execute(c.db.test_pool())
            .await
            .unwrap();
        c.report(
            session,
            1,
            Ok(Observed {
                hostname: d.hostname,
                ip: d.ip,
                mtu: d.mtu,
            }),
        )
        .await;
        c.report(session, 1, Err("旧版本下发失败".into())).await;
        assert!(c.sessions.lock().await[&session].error.is_none());
        let errors: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM activity WHERE kind='error'")
            .fetch_one(c.db.test_pool())
            .await
            .unwrap();
        assert_eq!(errors, 0);
        assert_eq!(c.node("a", &id).await.unwrap().state, "pending");
    }

    #[test]
    fn peer_validation_and_credential_vpn_exclusion_and_dhcp_allocation() {
        let a = Uuid::new_v4().to_string();
        let b = Uuid::new_v4().to_string();
        let addresses = std::collections::BTreeMap::from([
            (a.clone(), "10.42.0.1".into()),
            (b.clone(), "10.42.0.2".into()),
        ]);
        let mut policy = layernet_easytier::policy::Policy {
            // Internal whitespace/control chars rejected.
            peers: vec!["tcp://10.0.0.1:11\n010".into()],
            ..Default::default()
        };
        policy.network_options.secure_mode = Some(true);
        assert!(crate::validation::validate(&policy, "10.42.0.0/24", &addresses).is_err());
        // Normalized duplicate URLs rejected.
        policy.peers = vec!["wss://HOST.test:443".into(), "wss://host.test/".into()];
        assert!(crate::validation::validate(&policy, "10.42.0.0/24", &addresses).is_err());
        policy.peers.clear();
        // Secure-mode credential node cannot host an enabled VPN portal.
        policy.network_options.credentials.insert(
            a.clone(),
            layernet_easytier::policy::NetworkOptions::default()
                .credentials
                .into_values()
                .next()
                .unwrap_or(
                    serde_json::from_str(
                        r#"{"expiry_unix":2000000000,"allow_relay":false,"reusable":false}"#,
                    )
                    .unwrap(),
                ),
        );
        policy.vpn.push(layernet_easytier::policy::Portal {
            id: Uuid::new_v4().to_string(),
            name: "WG".into(),
            node_id: a.clone(),
            listen_port: 51820,
            enabled: true,
            ..Default::default()
        });
        assert!(crate::validation::validate(&policy, "10.42.0.0/24", &addresses).is_err());
        // Under client_dhcp, omitting IP still reserves from subnet even if ipv4_pool.automatic=false.
        let mut bp = plan::Blueprint {
            name: "DHCP".into(),
            cidr: "10.42.0.0/24".into(),
            mtu: 1380,
            nodes: vec![],
            policy: layernet_easytier::policy::Policy::default(),
        };
        bp.policy.network_options.client_dhcp = true;
        bp.policy.ipv4_pool = Some(layernet_easytier::policy::AddressPool {
            automatic: false,
            start: "10.42.0.10".into(),
            end: "10.42.0.20".into(),
        });
        assert_eq!(bp.allocate(None).unwrap(), "10.42.0.1");
    }

    #[tokio::test]
    async fn stale_or_mismatching_reports_cannot_mark_a_new_revision_applied() {
        let (c, token, id) = fixture().await;
        let session = Uuid::new_v4();
        let d = c
            .desired(&token, Uuid::new_v4(), session, "2.7.2", None)
            .await
            .unwrap();
        sqlx::query("UPDATE nodes SET mtu_override=1320,revision=2")
            .execute(c.db.test_pool())
            .await
            .unwrap();
        let mut observed = Observed {
            hostname: d.hostname,
            ip: d.ip,
            mtu: 1380,
        };
        c.report(session, 1, Ok(observed.clone())).await;
        assert_eq!(c.node("a", &id).await.unwrap().state, "pending");
        c.report(session, 2, Ok(observed.clone())).await;
        let wrong = c.node("a", &id).await.unwrap();
        assert_eq!(wrong.state, "error");
        assert_eq!(wrong.applied_revision, None);
        observed.mtu = 1320;
        c.report(session, 2, Ok(observed)).await;
        c.report(session, 1, Err("old error".into())).await;
        let verified = c.node("a", &id).await.unwrap();
        assert_eq!(verified.state, "applied");
        assert_eq!(verified.applied_revision, Some(2));
        assert!(verified.error.is_none());
    }
}
