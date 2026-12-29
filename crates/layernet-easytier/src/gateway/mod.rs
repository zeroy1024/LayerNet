//! Gateway for private, IP-less per-network instances.
//! Only authenticated management sessions may cause an instance to be created.
mod access;
use crate::link;
mod runtime;

use std::{collections::HashMap, net::SocketAddrV4, sync::Arc, time::Duration};

use anyhow::{Context, Result, ensure};
use easytier_core::{
    packet::{PacketType, ZCPacket},
    tunnel::{Tunnel, wrapper::TunnelWrapper},
};
use easytier_proto::peer_rpc::PeerConnNoiseMsg1Pb;
use prost::Message;
use tokio::{sync::RwLock, time::timeout};
use tokio_stream::StreamExt;

use crate::Desired;
use runtime::Runtime;

pub struct Gateway {
    address: String,
    relay_data: bool,
    state: RwLock<State>,
    pub start_errors: std::sync::atomic::AtomicU64,
    pub admission_errors: std::sync::atomic::AtomicU64,
}

#[derive(Default)]
struct State {
    networks: HashMap<String, Arc<Network>>,
    access: access::Access,
}

#[derive(Clone, Default, PartialEq, Eq)]
struct MeshSettings {
    secret: String,
    algorithm: String,
}

struct Network {
    settings: MeshSettings,
    owner: String,
    peer_id: u32,
    // Handshakes clone the Arc and drop the lock before awaiting admission,
    // so slow/malicious peers never starve stop() or other meshes.
    runtime: RwLock<Option<Arc<Runtime>>>,
}

impl Network {
    async fn stop(&self) {
        if let Some(runtime) = self.runtime.write().await.take() {
            runtime.stop().await;
        }
    }
}

pub(super) struct Endpoint<'a> {
    pub address: &'a str,
    pub peer_id: Option<u32>,
    pub relay_data: bool,
}

impl Gateway {
    pub fn new(advertise: &str, relay_data: bool) -> Result<Self> {
        ensure!(
            valid_authority(advertise),
            "Gateway 地址应为可达的 IPv4 或域名加端口"
        );
        Ok(Self {
            address: format!("tcp://{advertise}"),
            relay_data,
            state: Default::default(),
            start_errors: Default::default(),
            admission_errors: Default::default(),
        })
    }

    pub async fn instance_count(&self) -> usize {
        self.state.read().await.networks.len()
    }
    pub fn address(&self) -> &str {
        &self.address
    }

    pub fn relay_data(&self) -> bool {
        self.relay_data
    }

    /// Call only while serializing management authorization with revocation.
    pub async fn authorize(&self, d: &Desired) -> Result<()> {
        self.state.write().await.access.authorize(d)
    }

    /// The same lock protects registration, so every concurrent connection
    /// either gets closed here or finds that the permission no longer exists.
    pub async fn revoke(&self, network_id: &str, node_id: &str) {
        self.state.write().await.access.revoke(network_id, node_id);
    }

    async fn start_graph(&self, d: &Desired) -> Result<u32> {
        let id = &d.network_id;
        let name = &d.network_name;
        let settings = MeshSettings {
            secret: d.network_secret.clone(),
            algorithm: d
                .policy
                .defaults
                .advanced
                .encryption_algorithm
                .clone()
                .unwrap_or_else(|| "aes-gcm".into()),
        };
        {
            let state = self.state.read().await;
            ensure!(state.access.current(d), "Gateway 身份未获授权");
            let networks = &state.networks;
            if let Some(entry) = networks.get(name) {
                ensure!(&entry.owner == id, "多个网络共用了 ET 身份");
                if entry.settings == settings
                    && !networks
                        .iter()
                        .any(|(other_name, other)| &other.owner == id && other_name != name)
                {
                    return Ok(entry.peer_id);
                }
            }
        }
        // Start the new graph outside the global map lock so other networks
        // continue admitting peers without stalls.
        let runtime = Arc::new(Runtime::start(name, self.relay_data, &settings, None).await?);
        let peer_id = runtime.manager().my_peer_id();
        let retired = {
            let mut state = self.state.write().await;
            // Actor may have been revoked while the graph was starting.
            if !state.access.current(d) {
                drop(state);
                runtime.stop().await;
                anyhow::bail!("Gateway 身份未获授权");
            }
            let networks = &mut state.networks;
            if let Some(entry) = networks.get(name) {
                if &entry.owner != id {
                    drop(state);
                    runtime.stop().await;
                    anyhow::bail!("多个网络共用了 ET 身份");
                }
                if entry.settings == settings
                    && !networks
                        .iter()
                        .any(|(other_name, other)| &other.owner == id && other_name != name)
                {
                    let existing = entry.peer_id;
                    drop(state);
                    runtime.stop().await;
                    return Ok(existing);
                }
            }
            let stale_keys: Vec<String> = networks
                .iter()
                .filter(|(_, n)| &n.owner == id)
                .map(|(k, _)| k.clone())
                .collect();
            let mut retired = Vec::with_capacity(stale_keys.len());
            for key in stale_keys {
                if let Some(old) = networks.remove(&key) {
                    retired.push(old);
                }
            }
            networks.insert(
                name.clone(),
                Arc::new(Network {
                    settings,
                    owner: id.clone(),
                    peer_id,
                    runtime: RwLock::new(Some(runtime)),
                }),
            );
            retired
        };
        for old in retired {
            old.stop().await;
        }
        Ok(peer_id)
    }

    /// A drifted node may still have a signaling channel. Filtering its
    /// telemetry must never start, replace or grant access to a graph.
    pub(super) async fn existing_endpoint(&self, d: &Desired) -> Option<Endpoint<'_>> {
        let state = self.state.read().await;
        let graph = state.networks.get(&d.network_name)?;
        (graph.owner == d.network_id).then_some(Endpoint {
            address: &self.address,
            peer_id: Some(graph.peer_id),
            relay_data: self.relay_data,
        })
    }

    pub(super) async fn endpoint(&self, d: &Desired) -> Endpoint<'_> {
        let peer_id = self
            .start_graph(d)
            .await
            .map_err(|_| {
                self.start_errors
                    .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                tracing::warn!("未能启动该网络的Gateway 实例");
            })
            .ok();
        Endpoint {
            address: &self.address,
            peer_id,
            relay_data: self.relay_data,
        }
    }

    pub async fn remove(&self, id: &str) {
        let retired = {
            let mut state = self.state.write().await;
            state.access.remove(id);
            let networks = &mut state.networks;
            let names: Vec<String> = networks
                .iter()
                .filter(|(_, n)| n.owner == id)
                .map(|(name, _)| name.clone())
                .collect();
            names
                .into_iter()
                .filter_map(|name| networks.remove(&name))
                .collect::<Vec<_>>()
        };
        for network in retired {
            network.stop().await;
        }
    }

    pub async fn shutdown(&self) {
        // Clear permits too: a graph starting concurrently must not survive shutdown.
        let retired = std::mem::take(&mut *self.state.write().await).networks;
        for network in retired.into_values() {
            network.stop().await;
        }
    }

    async fn admit(&self, tunnel: Box<dyn Tunnel>, link: link::Link) -> Result<()> {
        let info = tunnel.info();
        let (mut reader, writer) = tunnel.split();
        let first = timeout(Duration::from_secs(3), reader.next())
            .await?
            .context("缺少 ET 握手")??;
        let (name, key) = mesh(&first).context("无效的安全握手")?;
        let network = {
            let mut state = self.state.write().await;
            let network = state.networks.get(&name).cloned().context("未知网络")?;
            state
                .access
                .register(&network.owner, &name, &key, link.clone())?;
            network
        };
        let runtime = {
            let entry = network.runtime.read().await;
            entry.as_ref().cloned().context("网络已关闭")?
        };
        // The declaration alone is never proof. ET 2.7.2 checks the exact
        // first frame against the authenticated Noise key before admitting a
        // peer. Drop even frames buffered by the codec after revocation.
        let reader = tokio_stream::once(Ok(first))
            .chain(reader)
            .take_while(move |_| link.open());
        let tunnel = TunnelWrapper::new(reader, writer, info);
        runtime
            .manager()
            .add_tunnel_as_server(Box::new(tunnel))
            .await?;
        Ok(())
    }

    pub(super) async fn accept_peer(&self, tunnel: Box<dyn Tunnel>, link: link::Link) {
        if !matches!(
            timeout(Duration::from_secs(20), self.admit(tunnel, link)).await,
            Ok(Ok(()))
        ) {
            self.admission_errors
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            tracing::debug!("拒绝 Gateway 连接");
        }
    }
}

fn mesh(packet: &ZCPacket) -> Option<(String, access::Key)> {
    if packet.peer_manager_header()?.packet_type != PacketType::NoiseHandshakeMsg1 as u8 {
        return None;
    }
    // ET 2.7.2 places this message after the 32-byte ephemeral key.
    let hello = PeerConnNoiseMsg1Pb::decode(packet.payload().get(32..)?).ok()?;
    let name = hello.a_network_name;
    let key = hello.client_static_pubkey?.try_into().ok()?;
    (!name.is_empty() && name.len() <= 255).then_some((name, key))
}

/// Canonical host:port for advertised ET TCP endpoints (no credentials or path).
pub fn valid_authority(address: &str) -> bool {
    if let Ok(addr) = address.parse::<SocketAddrV4>() {
        let ip = addr.ip();
        return addr.port() != 0
            && addr.to_string() == address
            && ip.octets()[0] != 0
            && ip.octets()[0] < 224
            && !ip.is_loopback()
            && !ip.is_link_local();
    }
    let Some((host, port)) = address.rsplit_once(':') else {
        return false;
    };
    port.parse::<u16>()
        .is_ok_and(|p| p != 0 && p.to_string() == port)
        && host.len() <= 253
        && !host.eq_ignore_ascii_case("localhost")
        && host.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'-')
        })
        && matches!(url::Host::parse(host), Ok(url::Host::Domain(_)))
}

#[cfg(test)]
mod tests;
