use super::topology::nat_name;
use super::*;
use easytier_proto::{
    api::instance::{PeerConnStats, Route},
    common::{PeerFeatureFlag, StunInfo, TunnelInfo},
};
use easytier_proto::{
    api::{
        instance::{PeerConnInfo, PeerInfo},
        manage::MyNodeInfo,
    },
    common::NatType,
};
use std::time::Duration;
use uuid::Uuid;

#[test]
fn vpn_reports_only_include_current_portal_clients_and_addresses() {
    use crate::policy::{VpnClient, VpnNetwork};
    use easytier_proto::api::instance::VpnPortalClientInfo;
    let device = |id: &str, ip: &str, portal_id: &str| VpnClient {
        id: id.into(),
        ip: ip.into(),
        portal_id: portal_id.into(),
        enabled: true,
        ..Default::default()
    };
    let mut p = Policy::default();
    p.vpn.push(Portal {
        id: "a".into(),
        enabled: true,
        ..Default::default()
    });
    p.vpn_networks.push(VpnNetwork {
        enabled: true,
        portal_ids: vec!["a".into(), "b".into()],
        clients: vec![
            device("active", "10.80.0.1", "a"),
            device("moved", "10.80.0.2", "b"),
            device("renumbered", "10.80.0.3", "a"),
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
            "active": {"state":"online","ip":"10.80.0.1"},
        })
    );
    assert_eq!(profiles.len(), 1);
    assert!(profiles.contains_key("active"));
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
fn quality_roles_and_fec_are_scoped_to_live_connections() {
    use easytier_proto::api::instance::PeerConnFecStats;
    let (a, b) = (Uuid::new_v4(), Uuid::new_v4());
    let mut udp = channel(a, 0, 0);
    udp.tunnel = Some(TunnelInfo {
        tunnel_type: "udp".into(),
        ..Default::default()
    });
    udp.fec = Some(PeerConnFecStats {
        active: true,
        tx_sources: 8,
        recovered: 2,
        ..Default::default()
    });
    udp.network_name = "not-for-api".into();
    udp.features = vec!["udp-fec-v1".into(), "private-feature".into()];
    let mut info = network(vec![udp, channel(b, 0, 0)]);
    info.my_node_info.as_mut().unwrap().version = "2.7.2".into();
    info.peers[0].default_conn_id = Some(a.into());
    let mut history = ChannelSamples::default();
    let start = Instant::now();
    let mut sample = |info: &NetworkInstanceRunningInfo, seconds| {
        topology(
            info,
            false,
            a,
            start + Duration::from_secs(seconds),
            &mut history,
            None,
            true,
        )["peers"]
            .clone()
    };
    let first = sample(&info, 0);
    assert_eq!(first[0]["is_default"], true);
    assert_eq!(first[1]["is_default"], false);
    assert!(first[0]["loss_rate"].is_null());
    assert!(first[0]["fec"]["delta"].is_null());
    assert!(first[1]["fec"].is_null());
    for needle in [&a.to_string(), "not-for-api", "private-feature"] {
        assert!(!first.to_string().contains(needle));
    }
    info.peers[0].conns.reverse();
    info.peers[0].default_conn_id = Some(Uuid::nil().into());
    info.peers[0].conns[1].fec.as_mut().unwrap().recovered += 3;
    let second = sample(&info, 5);
    assert_eq!(first[0]["channel"], second[1]["channel"]);
    assert!(second[1]["is_default"].is_null());
    assert_eq!(second[1]["observed_seconds"], 5);
    assert_eq!(second[1]["fec"]["delta"]["recovered"], 3);
    info.peers[0].conns[1].fec.as_mut().unwrap().tx_sources = 0;
    assert!(sample(&info, 10)[1]["fec"]["delta"].is_null());
    let reset = sample(&info, 30);
    assert!(reset[1]["fec"]["delta"].is_null());
    assert_eq!(reset[1]["observed_seconds"], 0);
    info.my_node_info.as_mut().unwrap().version = "unknown".into();
    assert!(sample(&info, 35)[1]["fec"].is_null());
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
    for version in ["", "custom-build", "2.7.20", "2.7.2+other"] {
        info.my_node_info.as_mut().unwrap().version = version.into();
        assert_eq!(snapshot(&info, false)["peers"][0]["latency_ms"], 0.0);
    }
    for version in ["2.7.2", "2.7.2-2d5d1c9e", "2.7.2-local"] {
        info.my_node_info.as_mut().unwrap().version = version.into();
        assert!(snapshot(&info, false)["peers"][0]["latency_ms"].is_null());
    }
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
    for version in ["", "custom-build", "2.7.20", "2.7.2+other"] {
        info.my_node_info.as_mut().unwrap().version = version.into();
        assert!(status(&info).is_null());
    }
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
    for version in ["", "custom-build", "2.7.20", "2.7.2+other"] {
        info.my_node_info.as_mut().unwrap().version = version.into();
        no_evidence(&info);
    }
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
fn gateway_relay_bytes_are_retained_only_when_relay_data_is_enabled() {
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
    let sig_ep = crate::gateway::Endpoint {
        address: "tcp://gateway:22020",
        peer_id: Some(99),
        relay_data: false,
    };
    let sig = exclude_gateway(&mut signaling, &sig_ep, false);
    assert!(sig.connected && sig.relay_peer.is_none());
    assert!(signaling.peers.is_empty() && signaling.routes.is_empty());
    let mut drifted = make();
    drifted.routes[0].next_hop_peer_id = 2;
    drifted.routes[0].next_hop_peer_id_latency_first = Some(99);
    exclude_gateway(&mut drifted, &sig_ep, true);
    assert!(drifted.peers.is_empty() && drifted.routes.is_empty());

    let mut relayed = make();
    let rel_ep = crate::gateway::Endpoint {
        address: "tcp://gateway:22020",
        peer_id: Some(99),
        relay_data: true,
    };
    let rel = exclude_gateway(&mut relayed, &rel_ep, false);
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
