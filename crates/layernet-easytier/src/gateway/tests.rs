use super::*;
use crate::transport;
use tokio::net::{TcpListener, TcpStream};

impl Gateway {
    async fn accept_test(&self, stream: TcpStream) -> Result<()> {
        match transport::accept(stream, false).await? {
            transport::Incoming::Peer(tunnel, link) => self.admit(tunnel, link).await,
            _ => anyhow::bail!("错误分流到管理协议"),
        }
    }
}
use easytier_core::config::normalize_secure_mode_config;
use easytier_proto::{common::SecureModeConfig, peer_rpc::HandshakeRequest};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use uuid::Uuid;

#[test]
fn advertised_endpoints_are_addresses_without_url_options_or_credentials() {
    for good in [
        "10.0.0.1:22020",
        "controller:443",
        "gateway.example.net:1234",
    ] {
        assert!(valid_authority(good), "{good}");
    }
    for bad in [
        "",
        "localhost:80",
        "127.0.0.1:1234",
        "127.1:80",
        "0.0.0.0:443",
        "[::]:22020",
        "10.0.0.1:0",
        "10.0.0.1:65536",
        "224.0.0.1:443",
        "user@host:80",
        "tcp://host:443",
        "host:1234/abc",
        "host:80#id",
        "bad..host:80",
    ] {
        assert!(!valid_authority(bad), "{bad}");
    }
}

#[test]
fn require_a_network_and_a_static_key_in_the_noise_hello() {
    let packet = |kind, data: &[u8]| {
        let mut packet = ZCPacket::new_with_payload(data);
        packet.fill_peer_manager_hdr(0, 0, kind as u8);
        packet
    };
    let hello = HandshakeRequest {
        network_name: "mesh".into(),
        ..Default::default()
    }
    .encode_to_vec();
    assert!(mesh(&packet(PacketType::HandShake, &hello)).is_none());
    assert!(mesh(&packet(PacketType::Data, &hello)).is_none());
    assert!(mesh(&packet(PacketType::NoiseHandshakeMsg1, &[0; 31])).is_none());
    let first = |name: &str, len: usize| {
        let mut data = vec![0; 32];
        PeerConnNoiseMsg1Pb {
            a_network_name: name.into(),
            client_static_pubkey: (len != 0).then(|| vec![1; len]),
            ..Default::default()
        }
        .encode(&mut data)
        .unwrap();
        mesh(&packet(PacketType::NoiseHandshakeMsg1, &data))
    };
    assert!(first("mesh", 0).is_none());
    assert!(first("mesh", 31).is_none());
    assert!(first("", 32).is_none());
    assert_eq!(first("mesh", 32), Some(("mesh".into(), [1; 32])));
}

fn member(owner: &str, name: &str) -> Desired {
    let id = Uuid::new_v4();
    let mode = normalize_secure_mode_config(SecureModeConfig {
        enabled: true,
        ..Default::default()
    })
    .unwrap();
    Desired {
        network_id: owner.into(),
        node_id: id,
        instance_id: Uuid::new_v4(),
        observing: false,
        network_name: name.into(),
        network_secret: "test-only".into(),
        hostname: "node".into(),
        ip: [10, 42, 0, 2].into(),
        prefix: 24,
        mtu: 1380,
        revision: 1,
        retry: false,
        policy: Default::default(),
        addresses: Default::default(),
        vpn_key: None,
        retired_grant_public: None,
        identity_keys: [(format!("node/{id}"), mode.local_private_key.unwrap())].into(),
    }
}

#[tokio::test]
async fn only_verified_owners_allocate_and_retire_independent_graphs() {
    let service = Gateway::new("lab.test:22020", false).unwrap();
    let mut a = member("a", "network-a");
    assert!(service.existing_endpoint(&a).await.is_none());
    assert!(service.start_graph(&a).await.is_err());
    service.authorize(&a).await.unwrap();
    assert!(service.existing_endpoint(&a).await.is_none());
    let first = service.start_graph(&a).await.unwrap();
    assert_eq!(
        service.existing_endpoint(&a).await.unwrap().peer_id,
        Some(first)
    );
    assert_eq!(service.start_graph(&a).await.unwrap(), first);
    let mut b = member("b", "network-a");
    assert!(service.existing_endpoint(&b).await.is_none());
    service.authorize(&b).await.unwrap();
    assert!(service.start_graph(&b).await.is_err());
    b.network_name = "network-b".into();
    service.authorize(&b).await.unwrap();
    let second = service.start_graph(&b).await.unwrap();
    // Rotating secret must rebuild the graph (fresh peer_id).
    let stale = a.clone();
    a.network_secret = "test-only-rotated".into();
    a.revision += 1;
    service.authorize(&a).await.unwrap();
    assert!(service.start_graph(&stale).await.is_err());
    let rotated = service.start_graph(&a).await.unwrap();
    assert_ne!(rotated, first);
    a.network_name = "network-a-v2".into();
    service.authorize(&a).await.unwrap();
    assert_ne!(service.start_graph(&a).await.unwrap(), rotated);
    {
        let state = service.state.read().await;
        assert!(!state.networks.contains_key("network-a"));
        assert!(state.networks.contains_key("network-a-v2"));
    }
    service.remove("a").await;
    assert!(
        !service
            .state
            .read()
            .await
            .networks
            .contains_key("network-a-v2")
    );
    assert!(service.start_graph(&a).await.is_err());
    assert_eq!(service.start_graph(&b).await.unwrap(), second);
    service.shutdown().await;
    assert!(service.state.read().await.networks.is_empty());
    assert!(service.start_graph(&b).await.is_err());
}

#[tokio::test]
async fn fail_closed_on_invalid_or_ineligible_identity() {
    let service = Gateway::new("lab.test:22020", false).unwrap();
    let d = member("a", "mesh");
    for case in 0..4 {
        let mut invalid = d.clone();
        service.authorize(&d).await.unwrap();
        let policy = Arc::make_mut(&mut invalid.policy);
        match case {
            0 => invalid.identity_keys.clear(),
            1 => invalid
                .identity_keys
                .values_mut()
                .for_each(|key| key.clear()),
            2 => invalid.observing = true,
            _ => {
                policy.network_options.credentials.insert(
                    d.node_id.to_string(),
                    crate::policy::Grant {
                        expiry_unix: 4102444800,
                        allow_relay: false,
                        reusable: false,
                    },
                );
            }
        }
        assert_eq!(service.authorize(&invalid).await.is_err(), case < 2);
        assert!(service.start_graph(&d).await.is_err());
    }
}

async fn sockets() -> (TcpStream, TcpStream) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (tx, rx) = tokio::join!(
        TcpStream::connect(listener.local_addr().unwrap()),
        listener.accept()
    );
    (tx.unwrap(), rx.unwrap().0)
}

#[tokio::test]
async fn revocation_disposes_both_halves_even_while_waiting_on_io() {
    let (mut client, server) = sockets().await;
    let (socket, link) = link::tracked(server).unwrap();
    let (mut reader, mut writer) = tokio::io::split(socket);
    let blocked = tokio::spawn(async move { reader.read_u8().await });
    tokio::task::yield_now().await;
    link.close();
    assert!(!link.open());
    assert!(writer.write_u8(1).await.is_err());
    assert!(
        timeout(Duration::from_secs(1), blocked)
            .await
            .unwrap()
            .unwrap()
            .is_err()
    );
    assert!(
        timeout(Duration::from_secs(1), client.read_u8())
            .await
            .unwrap()
            .is_err()
    );
}

async fn client(d: &Desired) -> Runtime {
    Runtime::start(
        &d.network_name,
        false,
        &MeshSettings {
            secret: d.network_secret.clone(),
            algorithm: d
                .policy
                .defaults
                .advanced
                .encryption_algorithm
                .clone()
                .unwrap_or_else(|| "aes-gcm".into()),
        },
        Some(d.identity_keys[&format!("node/{}", d.node_id)].clone()),
    )
    .await
    .unwrap()
}

async fn dial(service: &Gateway, peer: &Runtime) -> bool {
    let (client, server) = sockets().await;
    let tunnel = transport::peer_tunnel(client).unwrap();
    let (accepted, connected) = timeout(Duration::from_secs(5), async {
        tokio::join!(
            service.accept_test(server),
            peer.manager().add_client_tunnel(tunnel)
        )
    })
    .await
    .unwrap();
    assert_eq!(accepted.is_ok(), connected.is_ok());
    accepted.is_ok()
}

#[tokio::test]
async fn gateway_connects_with_chacha20_and_both_aes_defaults() {
    let service = Gateway::new("lab.test:22020", true).unwrap();
    let mut d = member("scope", "mesh");
    for algorithm in ["aes-gcm", "chacha20", "aes-256-gcm"] {
        d.revision += 1;
        let defaults = &mut Arc::make_mut(&mut d.policy).defaults.advanced;
        defaults.encryption_algorithm = Some(algorithm.into());
        crate::policy::validate_advanced(defaults).unwrap();
        service.authorize(&d).await.unwrap();
        let hub = service.start_graph(&d).await.unwrap();
        let peer = client(&d).await;
        assert!(dial(&service, &peer).await, "{algorithm}");
        assert!(peer.manager().has_directly_connected_conn(hub));
        peer.stop().await;
    }
    service.shutdown().await;
}

// Let the actual ET client send its first Noise message, but withhold the
// reply. This keeps the server inside the handshake, before ET's peer map.
async fn revoke_during_handshake(service: &Gateway, peer: &Runtime, d: &Desired) {
    let (client_end, mut upstream) = sockets().await;
    let (downstream, server_end) = sockets().await;
    let (mut response, mut request) = downstream.into_split();
    let forward = tokio::spawn(async move { tokio::io::copy(&mut upstream, &mut request).await });
    let manager = peer.manager().clone();
    let client = tokio::spawn(async move {
        manager
            .add_client_tunnel(transport::peer_tunnel(client_end).unwrap())
            .await
    });
    let (accepted, ()) = timeout(Duration::from_secs(2), async {
        tokio::join!(service.accept_test(server_end), async {
            response.read_u8().await.unwrap();
            service.revoke(&d.network_id, &d.node_id.to_string()).await;
            // Consume the remainder of the handshake reply up to socket EOF.
            response.read_to_end(&mut Vec::new()).await.unwrap();
        })
    })
    .await
    .unwrap();
    assert!(accepted.is_err());
    forward.abort();
    let _ = forward.await;
    assert!(client.await.unwrap().is_err());
}

#[tokio::test]
async fn revocation_interrupts_an_unfinished_noise_handshake() {
    let service = Gateway::new("lab.test:22020", false).unwrap();
    let d = member("scope", "mesh");
    service.authorize(&d).await.unwrap();
    let hub = service.start_graph(&d).await.unwrap();
    let peer = client(&d).await;
    revoke_during_handshake(&service, &peer, &d).await;
    assert!(!peer.manager().has_directly_connected_conn(hub));
    assert!(!dial(&service, &peer).await);
    peer.stop().await;
    service.shutdown().await;
}

#[tokio::test]
async fn real_noise_admission_revocation_and_reconnection_are_scoped_to_member() {
    let service = Gateway::new("lab.test:22020", false).unwrap();
    let mut a = member("a", "mesh");
    let b = member("a", "mesh");
    service.authorize(&a).await.unwrap();
    let hub = service.start_graph(&a).await.unwrap();
    let first = client(&a).await;
    let second = client(&b).await;
    assert!(!dial(&service, &second).await);
    // Authorizing a key in an unrelated LayerNet network grants nothing here.
    let mut other = b.clone();
    other.network_id = "other".into();
    other.network_name = "other".into();
    service.authorize(&other).await.unwrap();
    assert!(!dial(&service, &second).await);
    service.authorize(&b).await.unwrap();
    assert!(dial(&service, &first).await);
    assert!(dial(&service, &second).await);
    a.revision += 1;
    service.authorize(&a).await.unwrap();
    assert!(first.manager().has_directly_connected_conn(hub));
    service.revoke("a", &a.node_id.to_string()).await;
    assert!(service.start_graph(&a).await.is_err());
    assert!(!dial(&service, &first).await);
    timeout(Duration::from_secs(2), async {
        while first.manager().has_directly_connected_conn(hub) {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert!(second.manager().has_directly_connected_conn(hub));
    // Re-enrollment issues a new key; the previous device stays blocked.
    a.revision += 1;
    let fresh = member("a", "mesh");
    a.identity_keys.insert(
        format!("node/{}", a.node_id),
        fresh.identity_keys[&format!("node/{}", fresh.node_id)].clone(),
    );
    service.authorize(&a).await.unwrap();
    let replacement = client(&a).await;
    assert!(!dial(&service, &first).await);
    assert!(dial(&service, &replacement).await);
    replacement.stop().await;
    first.stop().await;
    second.stop().await;
    service.shutdown().await;
}
