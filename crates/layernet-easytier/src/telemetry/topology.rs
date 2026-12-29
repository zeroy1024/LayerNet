//! Normalize upstream channels and count deltas before excluding relay peers.
use easytier_proto::{
    api::{
        instance::{PeerConnInfo, PeerInfo},
        manage::{MyNodeInfo, NetworkInstanceRunningInfo},
    },
    common::NatType,
};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    net::Ipv4Addr,
    time::Duration,
};
use tokio::time::Instant;
use uuid::Uuid;

// A management worker owns just its last sample. ET may reorder channels
// between polls, or replace one while keeping the same peer and protocol.
#[derive(Default)]
pub(crate) struct ChannelSamples {
    previous: Option<(Uuid, Option<u32>, Instant)>,
    counters: HashMap<(u32, u32, Uuid), (u64, u64)>,
    epoch: Uuid,
    rx: u64,
    tx: u64,
}

pub(super) fn nat_name(value: i32) -> Option<&'static str> {
    NatType::try_from(value)
        .ok()
        .filter(|kind| *kind != NatType::Unknown)
        .map(|kind| kind.as_str_name())
}

fn channel_id(node: &MyNodeInfo, peer: &PeerInfo, conn: &PeerConnInfo) -> Option<Uuid> {
    if conn.my_peer_id != node.peer_id || conn.peer_id != peer.peer_id {
        return None;
    }
    Uuid::parse_str(&conn.conn_id)
        .ok()
        .filter(|id| !id.is_nil())
}

// ET 2.7.2 Peer::get_directly_connections explicitly excludes TcpHolePunch
// and UdpHolePunch. Foreign peers can also have an empty list because their
// default and direct IDs are looked up in the local peer map only.
fn hole_punched(node: &MyNodeInfo, peer: &PeerInfo, conn: &PeerConnInfo, id: Uuid) -> Option<bool> {
    if !crate::compatibility::reports_direct_connections(&node.version) {
        return None;
    }
    if peer.directly_connected_conns.contains(&id.into()) {
        return Some(false);
    }
    peer.default_conn_id?;
    match conn.tunnel.as_ref()?.tunnel_type.as_str() {
        "tcp" | "udp" => Some(true),
        _ => None,
    }
}

#[derive(Default)]
pub(crate) struct GatewayTelemetry {
    pub connected: bool,
    pub relay_peer: Option<u32>,
}

// In RPC-only mode ET still distributes routes through the signaling peer.
// They cannot carry user traffic and must not be shown as working relays.
// When relay_data is enabled, retain relayed byte totals while keeping the
// business peer channel list scoped to member nodes.
pub(crate) fn exclude_gateway(
    info: &mut NetworkInstanceRunningInfo,
    endpoint: &crate::gateway::Endpoint<'_>,
    latency_first: bool,
) -> GatewayTelemetry {
    let Some(id) = endpoint.peer_id else {
        return GatewayTelemetry::default();
    };
    let connected = info
        .peers
        .iter()
        .any(|p| p.peer_id == id && p.conns.iter().any(|conn| !conn.is_closed));
    // Keep data-carrying channels until their individual deltas are counted.
    if !endpoint.relay_data {
        info.peers.retain(|p| p.peer_id != id);
    }
    info.routes.retain(|route| {
        let via = if latency_first {
            route
                .next_hop_peer_id_latency_first
                .unwrap_or(route.next_hop_peer_id)
        } else {
            route.next_hop_peer_id
        };
        route.peer_id != id && (endpoint.relay_data || via != id)
    });
    GatewayTelemetry {
        connected,
        relay_peer: endpoint.relay_data.then_some(id),
    }
}

pub(super) fn topology(
    info: &NetworkInstanceRunningInfo,
    latency_first: bool,
    instance: Uuid,
    sampled_at: Instant,
    channels: &mut ChannelSamples,
    relay_peer: Option<u32>,
    verified: bool,
) -> Value {
    let node = info.my_node_info.as_ref();
    let peer_id = node.map(|n| n.peer_id);
    let interval = channels
        .previous
        .replace((instance, peer_id, sampled_at))
        .filter(|(id, peer, _)| *id == instance && *peer == peer_id)
        .and_then(|(_, _, last)| sampled_at.checked_duration_since(last))
        .filter(|dt| *dt <= Duration::from_secs(15));
    if interval.is_none() {
        channels.epoch = Uuid::new_v4();
        channels.rx = 0;
        channels.tx = 0;
        channels.counters.clear();
    }
    let elapsed = interval
        .filter(|dt| *dt >= Duration::from_secs(1))
        .map(|dt| dt.as_secs_f64());
    let previous = std::mem::take(&mut channels.counters);
    let stun = node.and_then(|n| n.stun_info.as_ref());
    // ET 2.7.2 OverlayPeer::connect_ring uses create_ring_tunnel_pair(),
    // whose two ends carry no TunnelInfo. Like easytier-cli::peer_cost, use
    // a one-hop route owned by this node to identify its local ring. DERP
    // is the only overlay adapter in this pinned release.
    let mut overlays: HashMap<_, _> = info
        .routes
        .iter()
        .filter_map(|r| {
            let owner = r.feature_flag.as_ref()?.overlay_owner_peer_id?;
            let local_ring = r.cost == 1 && node.is_some_and(|n| owner == n.peer_id);
            Some((r.peer_id, local_ring))
        })
        .collect();
    // Derive node and channel speeds from the same monotonic interval. Include
    // data relayed over an internal transport, even if it is not a graph edge.
    let mut relay_tx = None;
    let mut rx_delta = None;
    let mut tx_delta = None;
    let mut derp_rings = HashSet::new();
    let mut peers = vec![];
    for peer in &info.peers {
        for conn in peer.conns.iter().filter(|c| !c.is_closed) {
            let metrics = conn.stats.as_ref();
            let recv = metrics.map_or(0, |m| m.rx_bytes);
            let sent = metrics.map_or(0, |m| m.tx_bytes);
            let id = node.and_then(|n| channel_id(n, peer, conn));
            // Seed the first snapshot with ET's totals. Subsequently only
            // count observed growth on the same channel. Closing one link
            // must not erase traffic already observed on any other link.
            let delta = id.zip(metrics).and_then(|(id, m)| {
                let key = (conn.my_peer_id, conn.peer_id, id);
                if channels
                    .counters
                    .insert(key, (m.rx_bytes, m.tx_bytes))
                    .is_some()
                {
                    return None;
                }
                let &(rx, tx) = previous.get(&key)?;
                Some((m.rx_bytes.checked_sub(rx), m.tx_bytes.checked_sub(tx)))
            });
            if interval.is_none() {
                channels.rx = channels.rx.saturating_add(recv);
                channels.tx = channels.tx.saturating_add(sent);
            } else if let Some((rx, tx)) = delta {
                if let Some(bytes) = rx {
                    let sum = rx_delta.get_or_insert(0_u64);
                    *sum = sum.saturating_add(bytes);
                }
                if let Some(bytes) = tx {
                    let sum = tx_delta.get_or_insert(0_u64);
                    *sum = sum.saturating_add(bytes);
                }
                channels.rx = channels.rx.saturating_add(rx.unwrap_or_default());
                channels.tx = channels.tx.saturating_add(tx.unwrap_or_default());
            }
            if relay_peer == Some(peer.peer_id) {
                if let Some((_, Some(bytes))) = delta {
                    let sum = relay_tx.get_or_insert(0_u64);
                    *sum = sum.saturating_add(bytes);
                }
                continue;
            }
            let protocol = conn.tunnel.as_ref().map_or("", |t| t.tunnel_type.as_str());
            if (conn.tunnel.is_none() || protocol == "ring")
                && let Some(n) = node
                && n.version.split('-').next() == Some("2.7.2")
                && conn.my_peer_id == n.peer_id
                && conn.peer_id == peer.peer_id
                && overlays.get(&peer.peer_id) == Some(&true)
            {
                derp_rings.insert(peer.peer_id);
            }
            if matches!(protocol, "ring" | "derp") {
                // The peer and route snapshots can briefly be out of step.
                overlays.entry(peer.peer_id).or_insert(false);
            }
            if overlays.contains_key(&peer.peer_id) {
                continue;
            }
            let punched = node
                .zip(id)
                .and_then(|(n, id)| hole_punched(n, peer, conn, id));
            let (rx_rate, tx_rate) = delta
                .zip(elapsed)
                .and_then(|((rx, tx), seconds)| Some((rx? as f64 / seconds, tx? as f64 / seconds)))
                .unzip();
            // ET 2.7.2 reports 0 while the RTT window is still empty.
            let latency = metrics
                .filter(|m| {
                    m.latency_us != 0
                        || node.is_none_or(|n| n.version.split('-').next() != Some("2.7.2"))
                })
                .map(|m| m.latency_us as f64 / 1000.0);
            peers.push(json!({
                "peer_id":peer.peer_id,
                "protocol":protocol,
                "hole_punched":punched,
                "latency_ms":latency,
                "loss_rate":metrics.map(|_|conn.loss_rate),
                "rx_bytes":recv,"tx_bytes":sent,
                "rx_bytes_per_sec":rx_rate,"tx_bytes_per_sec":tx_rate
            }));
        }
    }
    let mut routes = Vec::new();
    for route in &info.routes {
        if overlays.contains_key(&route.peer_id) {
            continue;
        }
        let mut next = route.next_hop_peer_id;
        let mut latency = route.path_latency;
        let mut cost = route.cost;
        if latency_first {
            next = route.next_hop_peer_id_latency_first.unwrap_or(next);
            latency = route.path_latency_latency_first.unwrap_or(latency);
            cost = route.cost_latency_first.unwrap_or(cost);
        }
        let mut value = json!({
            "peer_id":route.peer_id,
            "ip":route.ipv4_addr.and_then(|a|a.address).map(Ipv4Addr::from).map(|ip|ip.to_string()).unwrap_or_default(),
            "hostname":route.hostname,"next_hop":next,"cost":cost,"latency_ms":latency,"cidrs":route.proxy_cidrs
        });
        // A failed readback leaves the actual latency-first preference unknown.
        if verified && derp_rings.contains(&next) {
            value["via_derp"] = Value::Bool(true);
        }
        routes.push(value);
    }
    let speed = |bytes: Option<u64>| {
        bytes
            .zip(elapsed)
            .map(|(bytes, seconds)| bytes as f64 / seconds)
    };
    let mut snapshot = json!({
        "rx_bytes_per_sec":speed(rx_delta),"tx_bytes_per_sec":speed(tx_delta),
        "peer_id":node.map(|n|n.peer_id),
        "udp_nat_type":stun.and_then(|s| nat_name(s.udp_nat_type)),
        "tcp_nat_type":stun.and_then(|s| nat_name(s.tcp_nat_type)),
        "counter_epoch":channels.epoch.to_string(),
        "rx_bytes":channels.rx,"tx_bytes":channels.tx,"peers":peers,"routes":routes,
        "firewall":null,"vpn":null
    });
    if let Some(speed) = speed(relay_tx) {
        snapshot["gateway_tx_bytes_per_sec"] = Value::from(speed);
    }
    if !derp_rings.is_empty() {
        snapshot["derp_overlay"] = Value::Bool(true);
    }
    snapshot
}
