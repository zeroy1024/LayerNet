use super::{Control, Session, now};
use crate::{
    database::{NetworkRow, NodeRow},
    error::{ApiError, ApiResult},
    runtime,
};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use uuid::Uuid;

#[derive(Serialize)]
pub struct Network {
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
    pub(super) applied_revision: Option<i64>,
    pub(super) observed_mtu: Option<i64>,
    pub(super) observed_name: Option<String>,
    pub observed_ip: Option<String>,
    pub(super) version: Option<String>,
    pub online: bool,
    pub state: String,
    pub(super) error: Option<String>,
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
    pub async fn networks(&self) -> ApiResult<Vec<Network>> {
        self.inventory(None, None).await
    }

    pub async fn overview(&self) -> ApiResult<Vec<Network>> {
        let mut networks = self.networks().await?;
        for network in &mut networks {
            network.resources = Some(runtime::resources(
                &serde_json::from_str(&network.policy).map_err(|_| ApiError::Database)?,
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
                    let sample = session.and_then(|s| {
                        s.fresh_stats(n.revision, at)?;
                        Some((s.updated_at, s.stats.clone()?))
                    });
                    runtime::Reading::capture(
                        id,
                        sample,
                        session.map(|s| s.quality.clone()).unwrap_or_default(),
                        n,
                        &windows,
                        at,
                    )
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
                    for (target, report) in s.quality.iter() {
                        if report.state.alert()
                            && let Some(t) = fresh.get(target.as_str())
                            && t.fresh_stats(report.identity.revision, at)
                                .and_then(|stats| {
                                    runtime::quality::Identity::read(
                                        stats,
                                        report.identity.revision,
                                    )
                                })
                                .as_ref()
                                == Some(&report.identity)
                        {
                            pairs
                                .insert((source.min(target.as_str()), source.max(target.as_str())));
                        }
                    }
                }
                net.degraded = Some(pairs.len());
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
}
