//! Read only whitelisted fields. Upstream management responses also contain
//! full configs, credentials and per-client VPN profiles.
use easytier_core::rpc::bidirect::BidirectRpcManager;
use easytier_proto::{
    api::{
        instance::{
            AclManageRpcClientFactory, GetAclStatsRequest, GetVpnPortalInfoRequest,
            InstanceIdentifier, PeerConnInfo, PeerInfo, VpnPortalClientState, VpnPortalInfo,
            VpnPortalRpcClientFactory, instance_identifier::Selector,
        },
        manage::{MyNodeInfo, NetworkInstanceRunningInfo},
    },
    common::NatType,
    rpc_types::controller::BaseController,
};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    net::Ipv4Addr,
    time::Duration,
};
use tokio::time::Instant;
use uuid::Uuid;

use crate::{
    Desired,
    policy::{Policy, Portal},
};

pub(super) struct Snapshot {
    pub stats: Value,
    pub profiles: HashMap<String, String>,
}

// A management worker owns just its last sample. ET may reorder channels
// between polls, or replace one while keeping the same peer and protocol.
#[derive(Default)]
pub(super) struct ChannelSamples {
    previous: Option<(Uuid, Option<u32>, Instant)>,
    counters: HashMap<(u32, u32, Uuid), (u64, u64)>,
    epoch: Uuid,
    rx: u64,
    tx: u64,
}

fn nat_name(value: i32) -> Option<&'static str> {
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
    if node.version.split('-').next() != Some("2.7.2") {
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
pub(super) struct CoordinatorTelemetry {
    pub connected: bool,
    pub relay_peer: Option<u32>,
}

// In RPC-only mode ET still distributes routes through the signaling peer.
// They cannot carry user traffic and must not be shown as working relays.
// When relay_data is enabled, retain relayed byte totals while keeping the
// business peer channel list scoped to member nodes.
pub(super) fn exclude_coordinator(
    info: &mut NetworkInstanceRunningInfo,
    endpoint: &crate::coordinator::Endpoint<'_>,
    latency_first: bool,
) -> CoordinatorTelemetry {
    let Some(id) = endpoint.peer_id else {
        return CoordinatorTelemetry::default();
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
    CoordinatorTelemetry {
        connected,
        relay_peer: endpoint.relay_data.then_some(id),
    }
}

fn topology(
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
        snapshot["coord_tx_bytes_per_sec"] = Value::from(speed);
    }
    if !derp_rings.is_empty() {
        snapshot["derp_overlay"] = Value::Bool(true);
    }
    snapshot
}

fn vpn_snapshot(
    policy: &Policy,
    portal: &Portal,
    vpn: VpnPortalInfo,
    profiles: &mut HashMap<String, String>,
) -> Value {
    // A gateway can still report a device moved to another portal until it
    // receives the removal. Match both the assignment and its current IP.
    let assigned: HashMap<_, _> = policy
        .portal_clients(portal)
        .map(|(c, _)| (c.id.as_str(), c.ip.as_str()))
        .collect();
    let mut statuses = serde_json::Map::new();
    for client in vpn.clients {
        if assigned.get(client.name.as_str()).copied() != Some(client.virtual_ip.as_str()) {
            continue;
        }
        let state = match client.state() {
            VpnPortalClientState::Offline => "offline",
            VpnPortalClientState::Online => "online",
            VpnPortalClientState::Connecting => "connecting",
            VpnPortalClientState::Error => "error",
            _ => "unknown",
        };
        statuses.insert(
            client.name.clone(),
            json!({"state":state,"ip":client.virtual_ip}),
        );
        if !client.client_config.is_empty() {
            profiles.insert(client.name, client.client_config);
        }
    }
    Value::Object(statuses)
}

pub(super) async fn collect(
    rpc: &BidirectRpcManager,
    info: &NetworkInstanceRunningInfo,
    d: &Desired,
    sampled_at: Instant,
    channels: &mut ChannelSamples,
    (latency_first, relay_peer): (bool, Option<u32>),
    verified: bool,
) -> Snapshot {
    let id = d.node_id.to_string();
    let mut stats = topology(
        info,
        latency_first,
        d.instance_id,
        sampled_at,
        channels,
        relay_peer,
        verified,
    );
    let mut profiles = HashMap::new();
    let instance = Some(InstanceIdentifier {
        selector: Some(Selector::Id(d.instance_id.into())),
    });
    let timeout = || BaseController {
        timeout_ms: 1500,
        ..Default::default()
    };
    let acl = rpc
        .rpc_client()
        .scoped_client::<AclManageRpcClientFactory<BaseController>>(1, 1, String::new());
    if let Ok(reply) = acl
        .get_acl_stats(
            timeout(),
            GetAclStatsRequest {
                instance: instance.clone(),
            },
        )
        .await
        && let Some(acl) = reply.acl_stats
    {
        // A single user rule can compile into Inbound, Forward, and multiple protocol rules.
        let mut totals = HashMap::<String, (u64, u64)>::new();
        for entry in acl.rules {
            if let (Some(rule), Some(counter)) = (entry.rule, entry.stat) {
                let rule_id = rule.name.split(':').next().unwrap_or(&rule.name);
                if d.policy
                    .firewall
                    .rules
                    .iter()
                    .any(|r| r.id == rule_id && r.enabled)
                {
                    let values = totals.entry(rule_id.to_owned()).or_default();
                    values.0 = values.0.saturating_add(counter.packet_count);
                    values.1 = values.1.saturating_add(counter.byte_count);
                }
            }
        }
        stats["firewall"] = Value::Object(
            totals
                .into_iter()
                .map(|(id, (packets, bytes))| (id, json!({"packets":packets,"bytes":bytes})))
                .collect(),
        );
    }
    if let Some(portal) = d.policy.vpn.iter().find(|v| v.node_id == id && v.enabled) {
        let vpn = rpc
            .rpc_client()
            .scoped_client::<VpnPortalRpcClientFactory<BaseController>>(1, 1, String::new());
        if let Ok(reply) = vpn
            .get_vpn_portal_info(timeout(), GetVpnPortalInfoRequest { instance })
            .await
            && let Some(vpn) = reply.vpn_portal_info
        {
            stats["vpn"] = vpn_snapshot(&d.policy, portal, vpn, &mut profiles);
        }
    }
    Snapshot { stats, profiles }
}

#[cfg(test)]
mod tests {
    use super::*;
    use easytier_proto::{
        api::instance::{PeerConnStats, Route},
        common::{PeerFeatureFlag, StunInfo, TunnelInfo},
    };

    #[test]
    fn vpn_reports_only_include_current_portal_clients_and_addresses() {
        use crate::policy::{VpnClient, VpnNetwork};
        use easytier_proto::api::instance::VpnPortalClientInfo;
        let device = |id: &str, ip: &str, portal_id: Option<&str>| VpnClient {
            id: id.into(),
            ip: ip.into(),
            portal_id: portal_id.map(str::to_owned),
            enabled: true,
            ..Default::default()
        };
        let mut p = Policy::default();
        p.vpn.push(Portal {
            id: "a".into(),
            enabled: true,
            clients: vec![device("direct", "10.42.0.10", None)],
            ..Default::default()
        });
        p.vpn_networks.push(VpnNetwork {
            enabled: true,
            portal_ids: vec!["a".into(), "b".into()],
            clients: vec![
                device("active", "10.80.0.1", Some("a")),
                device("moved", "10.80.0.2", Some("b")),
                device("renumbered", "10.80.0.3", Some("a")),
            ],
            ..Default::default()
        });
        let report = VpnPortalInfo {
            clients: [
                ("direct", "10.42.0.10"),
                ("active", "10.80.0.1"),
                ("moved", "10.80.0.2"),
                ("renumbered", "10.80.0.4"),
            ]
            .into_iter()
            .map(|(name, ip)| VpnPortalClientInfo {
                name: name.into(),
                virtual_ip: ip.into(),
                state: VpnPortalClientState::Online as i32,
                client_config: "sample-profile".into(),
                ..Default::default()
            })
            .collect(),
            ..Default::default()
        };
        let mut profiles = HashMap::new();
        let statuses = vpn_snapshot(&p, &p.vpn[0], report, &mut profiles);
        assert_eq!(
            statuses,
            json!({
                "direct": {"state":"online","ip":"10.42.0.10"},
                "active": {"state":"online","ip":"10.80.0.1"},
            })
        );
        assert_eq!(profiles.len(), 2);
        assert!(profiles.contains_key("direct") && profiles.contains_key("active"));
    }

    fn snapshot(info: &NetworkInstanceRunningInfo, latency_first: bool) -> Value {
        topology(
            info,
            latency_first,
            Uuid::new_v4(),
            Instant::now(),
            &mut ChannelSamples::default(),
            None,
            true,
        )
    }

    fn channel(id: Uuid, rx_bytes: u64, tx_bytes: u64) -> PeerConnInfo {
        PeerConnInfo {
            conn_id: id.to_string(),
            my_peer_id: 1,
            peer_id: 2,
            stats: Some(PeerConnStats {
                rx_bytes,
                tx_bytes,
                ..Default::default()
            }),
            ..Default::default()
        }
    }

    fn network(conns: Vec<PeerConnInfo>) -> NetworkInstanceRunningInfo {
        NetworkInstanceRunningInfo {
            my_node_info: Some(MyNodeInfo {
                peer_id: 1,
                ..Default::default()
            }),
            peers: vec![PeerInfo {
                peer_id: 2,
                conns,
                ..Default::default()
            }],
            ..Default::default()
        }
    }

    fn assert_unmeasured(peer: &Value) {
        assert_eq!(peer.get("rx_bytes_per_sec"), Some(&Value::Null));
        assert_eq!(peer.get("tx_bytes_per_sec"), Some(&Value::Null));
    }

    #[test]
    fn measures_each_channel_by_identity_and_elapsed_time_before_rounding() {
        let instance = Uuid::new_v4();
        let a = Uuid::new_v4();
        let b = Uuid::new_v4();
        let mut samples = ChannelSamples::default();
        let start = Instant::now();
        let info = network(vec![channel(a, u64::MAX - 11, 10), channel(b, 0, 6)]);
        let first = topology(&info, false, instance, start, &mut samples, None, true);
        assert_unmeasured(&first);
        assert_unmeasured(&first["peers"][0]);
        let info = network(vec![channel(b, 0, 61), channel(a, u64::MAX, 32)]);
        let next = topology(
            &info,
            false,
            instance,
            start + Duration::from_millis(5500),
            &mut samples,
            None,
            true,
        );
        assert_eq!(next["rx_bytes_per_sec"], 2.0);
        assert_eq!(next["tx_bytes_per_sec"], 14.0);
        assert_eq!(next["peers"][0]["rx_bytes_per_sec"], 0.0);
        assert_eq!(next["peers"][0]["tx_bytes_per_sec"], 10.0);
        assert_eq!(next["peers"][1]["rx_bytes_per_sec"], 2.0);
        assert_eq!(next["peers"][1]["tx_bytes_per_sec"], 4.0);
        assert!(!next.to_string().contains(&a.to_string()));
    }

    #[test]
    fn invalid_intervals_resets_and_reconnects_do_not_create_traffic() {
        let instance = Uuid::new_v4();
        let id = Uuid::new_v4();
        let mut samples = ChannelSamples::default();
        let mut at = Instant::now();
        let mut sample = |ms, instance, conn| {
            at += Duration::from_millis(ms);
            topology(
                &network(vec![conn]),
                false,
                instance,
                at,
                &mut samples,
                None,
                true,
            )["peers"][0]
                .clone()
        };
        assert_unmeasured(&sample(0, instance, channel(id, 1, 1)));
        assert_unmeasured(&sample(999, instance, channel(id, 2, 2)));
        assert_unmeasured(&sample(15001, instance, channel(id, 3, 3)));
        assert_unmeasured(&sample(5000, instance, channel(id, 0, 4)));
        assert_unmeasured(&sample(5000, instance, channel(id, 1, 0)));
        assert_eq!(
            sample(15000, instance, channel(id, 16, 0))["rx_bytes_per_sec"],
            1.0
        );
        let mut missing = channel(id, 0, 0);
        missing.stats = None;
        assert_unmeasured(&sample(5000, instance, missing));
        assert_unmeasured(&sample(5000, instance, channel(id, 30, 30)));
        let mut closed = channel(id, 30, 30);
        closed.is_closed = true;
        assert!(sample(5000, instance, closed).is_null());
        assert_unmeasured(&sample(5000, instance, channel(id, 40, 40)));
        assert_unmeasured(&sample(5000, Uuid::new_v4(), channel(id, 50, 50)));
        assert_unmeasured(&sample(5000, instance, channel(id, 60, 60)));
        assert_unmeasured(&sample(5000, instance, channel(Uuid::new_v4(), 70, 70)));
        assert_unmeasured(&sample(5000, instance, channel(Uuid::nil(), 80, 80)));
        assert_unmeasured(&sample(5000, instance, channel(Uuid::nil(), 90, 90)));
    }

    #[test]
    fn totals_accumulate_surviving_channels_without_replaying_new_or_reset_counters() {
        let instance = Uuid::new_v4();
        let a = Uuid::new_v4();
        let b = Uuid::new_v4();
        let c = Uuid::new_v4();
        let mut samples = ChannelSamples::default();
        let mut at = Instant::now();
        let mut sample = |info, seconds| {
            at += Duration::from_secs(seconds);
            topology(&info, false, instance, at, &mut samples, None, true)
        };
        let first = sample(network(vec![channel(a, 100, 100), channel(b, 100, 100)]), 0);
        assert_eq!(first["rx_bytes"], 200);
        let next = sample(network(vec![channel(b, 250, 150)]), 5);
        assert_eq!(next["rx_bytes"], 350);
        assert_eq!(next["tx_bytes"], 250);
        let replaced = sample(network(vec![channel(b, 0, 160), channel(c, 500, 800)]), 5);
        assert_eq!(replaced["rx_bytes"], 350);
        assert_eq!(replaced["tx_bytes"], 260);
        let mut missing = channel(c, 0, 0);
        missing.stats = None;
        let gap = sample(network(vec![missing]), 5);
        let resumed = sample(network(vec![channel(c, 550, 840)]), 5);
        assert_eq!(gap["rx_bytes"], resumed["rx_bytes"]);
        assert_eq!(resumed["counter_epoch"], first["counter_epoch"]);
        let restarted = sample(network(vec![channel(c, 560, 850)]), 16);
        assert_ne!(restarted["counter_epoch"], first["counter_epoch"]);
        assert_eq!(restarted["rx_bytes"], 560);
        let mut other = network(vec![]);
        other.my_node_info.as_mut().unwrap().peer_id = 9;
        assert_ne!(
            sample(other, 5)["counter_epoch"],
            restarted["counter_epoch"]
        );
    }

    #[test]
    fn empty_et_latency_window_is_unmeasured() {
        let mut info = network(vec![channel(Uuid::new_v4(), 1, 2)]);
        info.my_node_info.as_mut().unwrap().version = "2.7.2-2d5d1c9e".into();
        assert!(snapshot(&info, false)["peers"][0]["latency_ms"].is_null());
        info.peers[0].conns[0].stats.as_mut().unwrap().latency_us = 5;
        assert_eq!(snapshot(&info, false)["peers"][0]["latency_ms"], 0.005);
    }

    #[test]
    fn reports_cli_nat_names_without_exposing_stun_addresses() {
        let mut info = NetworkInstanceRunningInfo::default();
        let empty = snapshot(&info, false);
        assert_eq!(empty.get("udp_nat_type"), Some(&Value::Null));
        assert_eq!(empty.get("tcp_nat_type"), Some(&Value::Null));
        info.my_node_info = Some(MyNodeInfo {
            stun_info: Some(StunInfo {
                udp_nat_type: NatType::PortRestricted as i32,
                tcp_nat_type: NatType::NoPat as i32,
                public_ip: vec!["192.0.2.10".into()],
                ..Default::default()
            }),
            ..Default::default()
        });
        let stats = snapshot(&info, false);
        assert_eq!(stats["udp_nat_type"], "PortRestricted");
        assert_eq!(stats["tcp_nat_type"], "NoPAT");
        assert!(!stats.to_string().contains("192.0.2.10"));
        assert_eq!(nat_name(NatType::Unknown as i32), None);
        assert_eq!(nat_name(i32::MAX), None);
    }

    #[test]
    fn distinguishes_punched_channels_from_ordinary_and_incomplete_snapshots() {
        let direct = Uuid::new_v4();
        let punched = Uuid::new_v4();
        let conn = |id: Uuid, protocol: &str| PeerConnInfo {
            conn_id: id.to_string(),
            my_peer_id: 1,
            peer_id: 2,
            tunnel: Some(TunnelInfo {
                tunnel_type: protocol.into(),
                ..Default::default()
            }),
            ..Default::default()
        };
        let mut info = NetworkInstanceRunningInfo {
            my_node_info: Some(MyNodeInfo {
                version: "2.7.2-test".into(),
                peer_id: 1,
                ..Default::default()
            }),
            peers: vec![PeerInfo {
                peer_id: 2,
                conns: vec![conn(direct, "tcp"), conn(punched, "udp")],
                directly_connected_conns: vec![direct.into()],
                default_conn_id: Some(direct.into()),
            }],
            ..Default::default()
        };
        let stats = snapshot(&info, false);
        assert_eq!(stats["peers"][0]["hole_punched"], false);
        assert_eq!(stats["peers"][1]["hole_punched"], true);
        assert!(!stats.to_string().contains(&direct.to_string()));
        info.peers[0].directly_connected_conns.clear();
        info.peers[0].conns = vec![conn(punched, "tcp")];
        info.peers[0].default_conn_id = Some(punched.into());
        let status = |info: &NetworkInstanceRunningInfo| {
            snapshot(info, false)["peers"][0]["hole_punched"].clone()
        };
        assert_eq!(status(&info), true);
        info.peers[0].default_conn_id = None;
        assert!(status(&info).is_null());
        info.peers[0].default_conn_id = Some(punched.into());
        info.peers[0].conns[0].conn_id.clear();
        assert!(status(&info).is_null());
        info.peers[0].conns[0] = conn(punched, "quic");
        assert!(status(&info).is_null());
        info.peers[0].conns[0] = conn(punched, "udp");
        info.my_node_info.as_mut().unwrap().version = "2.7.20".into();
        assert!(status(&info).is_null());
    }

    #[test]
    fn derp_ring_is_not_a_direct_channel_and_only_marks_selected_next_hops() {
        let mut conn = channel(Uuid::new_v4(), 12, 23);
        // Exercise the same ring constructor ET uses for an owner and its
        // OverlayPeer, not a ring listener (which does supply TunnelInfo).
        let (local, _remote) = easytier_core::tunnel::ring::create_ring_tunnel_pair();
        conn.tunnel = local.info();
        assert!(conn.tunnel.is_none());
        let mut info = network(vec![conn]);
        info.my_node_info.as_mut().unwrap().version = "2.7.2-2d5d1c9e".into();
        let overlay = |peer_id, owner| Route {
            peer_id,
            next_hop_peer_id: 2,
            cost: if peer_id == 2 { 1 } else { 2 },
            feature_flag: Some(PeerFeatureFlag {
                overlay_owner_peer_id: Some(owner),
                ..Default::default()
            }),
            ..Default::default()
        };
        info.routes = vec![overlay(2, 1), overlay(3, 4)];
        let local = snapshot(&info, false);
        assert_eq!(local["derp_overlay"], true);
        assert_eq!(local["peers"], json!([]));
        assert_eq!(local["routes"], json!([]));
        assert_eq!(local["rx_bytes"], 12);
        assert_eq!(local["tx_bytes"], 23);
        info.routes.push(Route {
            peer_id: 4,
            next_hop_peer_id: 2,
            next_hop_peer_id_latency_first: Some(5),
            path_latency: 42,
            ..Default::default()
        });
        let regular = snapshot(&info, false);
        assert_eq!(regular["routes"][0]["via_derp"], true);
        assert_eq!(regular["routes"][0]["peer_id"], 4);
        assert_eq!(regular["routes"][0]["latency_ms"], 42);
        let stale = topology(
            &info,
            false,
            Uuid::new_v4(),
            Instant::now(),
            &mut ChannelSamples::default(),
            None,
            false,
        );
        assert_eq!(stale["derp_overlay"], true);
        assert!(stale["routes"][0].get("via_derp").is_none());
        let low_latency = snapshot(&info, true);
        assert_eq!(low_latency["routes"][0]["next_hop"], 5);
        assert!(low_latency["routes"][0].get("via_derp").is_none());

        let no_evidence = |info: &NetworkInstanceRunningInfo| {
            let stats = snapshot(info, false);
            assert!(stats.get("derp_overlay").is_none());
            assert_eq!(stats["peers"], json!([]));
            assert_eq!(stats["routes"].as_array().unwrap().len(), 1);
            assert!(stats["routes"][0].get("via_derp").is_none());
        };
        info.peers[0].conns[0].is_closed = true;
        no_evidence(&info);
        info.peers[0].conns[0].is_closed = false;
        info.routes[0] = overlay(2, 9);
        no_evidence(&info);
        info.routes[0] = overlay(2, 1);
        info.routes[0].cost = 2;
        no_evidence(&info);
        info.routes[0].cost = 1;
        info.my_node_info.as_mut().unwrap().version = "2.7.20".into();
        no_evidence(&info);
        info.my_node_info.as_mut().unwrap().version = "2.7.2".into();
        info.routes[0].feature_flag = None;
        assert!(snapshot(&info, false).get("derp_overlay").is_none());
        info.peers[0].conns[0].tunnel = Some(TunnelInfo {
            tunnel_type: "ring".into(),
            ..Default::default()
        });
        no_evidence(&info);
    }

    #[test]
    fn stats_filter_closed_connections_and_use_the_selected_route() {
        let conn = PeerConnInfo {
            stats: Some(PeerConnStats {
                rx_bytes: 2,
                tx_bytes: 3,
                latency_us: 3910,
                ..Default::default()
            }),
            ..Default::default()
        };
        let info = NetworkInstanceRunningInfo {
            peers: vec![PeerInfo {
                peer_id: 1234,
                conns: vec![
                    conn.clone(),
                    PeerConnInfo {
                        is_closed: true,
                        ..conn
                    },
                ],
                ..Default::default()
            }],
            routes: vec![Route {
                next_hop_peer_id: 1,
                next_hop_peer_id_latency_first: Some(2),
                ..Default::default()
            }],
            ..Default::default()
        };
        let summary = snapshot(&info, true);
        assert_eq!(summary["rx_bytes"], 2);
        assert_eq!(summary["tx_bytes"], 3);
        assert_eq!(summary["peers"][0]["latency_ms"], 3.91);
        assert_eq!(summary["routes"][0]["next_hop"], 2);
        assert_eq!(snapshot(&info, false)["routes"][0]["next_hop"], 1);
    }

    #[test]
    fn coordinator_relay_bytes_are_retained_only_when_relay_data_is_enabled() {
        let make = || NetworkInstanceRunningInfo {
            peers: vec![PeerInfo {
                peer_id: 99,
                conns: vec![PeerConnInfo {
                    stats: Some(PeerConnStats {
                        rx_bytes: 1200,
                        tx_bytes: 3400,
                        ..Default::default()
                    }),
                    ..Default::default()
                }],
                ..Default::default()
            }],
            routes: vec![Route {
                peer_id: 2,
                next_hop_peer_id: 99,
                ..Default::default()
            }],
            ..Default::default()
        };
        let mut signaling = make();
        let sig_ep = crate::coordinator::Endpoint {
            address: "tcp://coord:22020",
            peer_id: Some(99),
            relay_data: false,
        };
        let sig = exclude_coordinator(&mut signaling, &sig_ep, false);
        assert!(sig.connected && sig.relay_peer.is_none());
        assert!(signaling.peers.is_empty() && signaling.routes.is_empty());
        let mut drifted = make();
        drifted.routes[0].next_hop_peer_id = 2;
        drifted.routes[0].next_hop_peer_id_latency_first = Some(99);
        exclude_coordinator(&mut drifted, &sig_ep, true);
        assert!(drifted.peers.is_empty() && drifted.routes.is_empty());

        let mut relayed = make();
        let rel_ep = crate::coordinator::Endpoint {
            address: "tcp://coord:22020",
            peer_id: Some(99),
            relay_data: true,
        };
        let rel = exclude_coordinator(&mut relayed, &rel_ep, false);
        assert!(rel.connected && rel.relay_peer == Some(99));
        assert_eq!(relayed.routes.len(), 1);
        let summary = topology(
            &relayed,
            false,
            Uuid::new_v4(),
            Instant::now(),
            &mut ChannelSamples::default(),
            rel.relay_peer,
            true,
        );
        assert_eq!(summary["rx_bytes"], 1200);
        assert_eq!(summary["tx_bytes"], 3400);
    }
}
