use super::verification::{check_ownership, compatible};
use super::*;
use easytier_core::config::toml::ConfigLoader;
use easytier_core::config::toml::TomlConfig;
use easytier_proto::api::manage::{
    CollectNetworkInfoRequest, ConfigSource, GetNetworkInstanceConfigRequest, NetworkConfig,
    NetworkInstanceRunningInfo, RunNetworkInstanceRequest, ValidateConfigRequest,
};
use easytier_proto::{
    api::manage::{self, NetworkingMethod},
    rpc_types::error::Result as RpcResult,
};
use std::net::Ipv4Addr;
use std::sync::atomic::{AtomicUsize, Ordering};

fn fixture() -> Desired {
    let node_id = Uuid::new_v4();
    let mode = easytier_core::config::normalize_secure_mode_config(
        easytier_proto::common::SecureModeConfig {
            enabled: true,
            ..Default::default()
        },
    )
    .unwrap();
    Desired {
        network_id: "test".into(),
        instance_id: Uuid::new_v4(),
        node_id,
        observing: false,
        network_name: "test-only".into(),
        network_secret: Uuid::new_v4().to_string(),
        hostname: "lab-node".into(),
        ip: Ipv4Addr::new(10, 18, 20, 7),
        prefix: 24,
        mtu: 1300,
        revision: 1,
        retry: false,
        policy: Default::default(),
        addresses: Default::default(),
        vpn_key: None,
        retired_grant_public: None,
        identity_keys: [(format!("node/{node_id}"), mode.local_private_key.unwrap())].into(),
    }
}

#[test]
fn ip_change_rebuilds_only_with_a_real_tun() {
    let d = fixture();
    for tun in [false, true] {
        let mut current = compile::generate(&d).unwrap();
        current.no_tun = Some(!tun);
        {
            let mut other = d.clone();
            other.ip = Ipv4Addr::new(10, 18, 20, 8);
            let mut target = compile::generate(&other).unwrap();
            target.no_tun = Some(!tun);
            let patch = compile::patch(&current, &target).unwrap();
            assert_eq!(patch.is_none(), tun);
            if let Some(delta) = patch {
                assert!(delta.ipv4.is_some());
            }
        }
        let mut prefix = current.clone();
        prefix.network_length = Some(25);
        assert_eq!(compile::patch(&current, &prefix).unwrap().is_none(), tun);
    }
}

#[test]
fn only_omit_owned_peers_and_avoid_spurious_restarts() {
    let mut d = fixture();
    let id = d.node_id.to_string();
    let policy = std::sync::Arc::make_mut(&mut d.policy);
    policy.defaults.tcp_punch = true;
    policy.defaults.udp_punch = true;
    policy.peers = vec![
        "tcp://seed.invalid:11010".into(),
        "tcp://other.invalid:11010".into(),
    ];
    let before = policy.clone();
    policy
        .peer_owners
        .insert(policy.peers[0].clone(), id.clone());
    assert!(crate::policy::affected(&before, policy, &id));
    assert!(!crate::policy::affected(&before, policy, "external"));
    let target = compile::generate(&d).unwrap();
    assert_eq!(target.peer_urls, &before.peers[1..]);
    let mut stored = target.clone();
    stored.disable_tcp_hole_punching = None;
    stored.disable_udp_hole_punching = None;
    stored.disable_sym_hole_punching = None;
    assert!(compile::policy_matches(&stored, &target));
    stored.disable_tcp_hole_punching = Some(true);
    assert!(compile::patch(&stored, &target).unwrap().is_none());
    let other = Desired {
        policy: d.policy,
        ..fixture()
    };
    assert_eq!(compile::generate(&other).unwrap().peer_urls, before.peers);
}

#[test]
fn managed_settings_round_trip_through_official_toml_without_starting_et() {
    use easytier_core::config::api_input::NetworkConfigExt;
    let mut d = fixture();
    let policy = std::sync::Arc::make_mut(&mut d.policy);
    policy.defaults.relay = true;
    policy.defaults.udp_punch = true;
    policy.defaults.tcp_punch = true;
    policy.peers = vec![
        "tcp://test.invalid:12000".into(),
        "udp://10.247.0.2:11010".into(),
        "wss://TEST.invalid:443".into(),
        "ws://test.invalid:8080".into(),
    ];
    let config = compile::generate(&d).unwrap();
    assert_eq!(config.peer_urls[2], "wss://test.invalid/");
    assert_eq!(config.peer_urls[3], "ws://test.invalid:8080/");
    assert_eq!(config.no_tun, Some(false));
    assert_eq!(config.enable_private_mode, Some(true));
    let saved = NetworkConfig::new_from_config(config.gen_config().unwrap()).unwrap();
    assert!(check_ownership(&d, ConfigSource::Web as i32, &saved).is_ok());
    assert_eq!(saved.listener_urls, config.listener_urls);
    assert_eq!(saved.peer_urls, config.peer_urls);
    assert!(compatible(&d, &saved));
    assert!(
        compile::policy_matches(&saved, &config),
        "ET normalized a setting; continuous restarts would result"
    );
    let mut changed = saved;
    changed.peer_urls[3] = "ws://test.invalid:8081/".into();
    assert!(!compile::policy_matches(&changed, &config));
    assert!(compile::patch(&changed, &config).unwrap().is_none());
}

// Memory-only ET endpoint. A successful launch deliberately leaves the
// readback unchanged until the test simulates a delayed client update.
#[derive(Default)]
struct Client {
    config: Option<NetworkConfig>,
    drop_derp: bool,
    reject: bool,
    stopped: bool,
    snapshot_error: bool,
    omit_first_snapshot: bool,
    validations: AtomicUsize,
    launches: AtomicUsize,
    snapshots: AtomicUsize,
}

#[async_trait::async_trait]
impl WebClientService for Client {
    type Controller = BaseController;

    async fn list_network_instance(
        &self,
        _: BaseController,
        _: ListNetworkInstanceRequest,
    ) -> RpcResult<manage::ListNetworkInstanceResponse> {
        Ok(manage::ListNetworkInstanceResponse {
            inst_ids: self
                .config
                .iter()
                .map(|c| {
                    c.instance_id
                        .as_ref()
                        .unwrap()
                        .parse::<Uuid>()
                        .unwrap()
                        .into()
                })
                .collect(),
        })
    }

    async fn get_network_instance_config(
        &self,
        _: BaseController,
        _: GetNetworkInstanceConfigRequest,
    ) -> RpcResult<manage::GetNetworkInstanceConfigResponse> {
        Ok(manage::GetNetworkInstanceConfigResponse {
            config: self.config.clone(),
            source: ConfigSource::Web as i32,
        })
    }

    async fn validate_config(
        &self,
        _: BaseController,
        req: ValidateConfigRequest,
    ) -> RpcResult<manage::ValidateConfigResponse> {
        use easytier_core::config::api_input::NetworkConfigExt;
        self.validations.fetch_add(1, Ordering::Relaxed);
        let mut config = req.config.unwrap();
        if self.drop_derp {
            config.peers.retain(|peer| !peer.uri.starts_with("derp://"));
            config.peer_urls.retain(|url| !url.starts_with("derp://"));
        }
        Ok(manage::ValidateConfigResponse {
            toml_config: config.gen_config()?.dump(),
        })
    }

    async fn run_network_instance(
        &self,
        _: BaseController,
        request: RunNetworkInstanceRequest,
    ) -> RpcResult<manage::RunNetworkInstanceResponse> {
        self.launches.fetch_add(1, Ordering::Relaxed);
        assert_eq!(request.overwrite, self.config.is_some());
        if self.reject {
            return Err(anyhow::anyhow!("simulated launch failure").into());
        }
        Ok(manage::RunNetworkInstanceResponse {
            inst_id: request.inst_id,
        })
    }

    async fn collect_network_info(
        &self,
        _: BaseController,
        _: CollectNetworkInfoRequest,
    ) -> RpcResult<manage::CollectNetworkInfoResponse> {
        let index = self.snapshots.fetch_add(1, Ordering::Relaxed);
        if self.snapshot_error {
            return Err(anyhow::anyhow!("simulated read error").into());
        }
        if self.omit_first_snapshot && index == 0 {
            return Ok(Default::default());
        }
        let c = self.config.as_ref().unwrap();
        let stopped = self.stopped && (self.reject || self.launches.load(Ordering::Relaxed) == 0);
        let info = NetworkInstanceRunningInfo {
            running: !stopped,
            error_msg: stopped.then(|| "launch failed".to_string()),
            my_node_info: Some(manage::MyNodeInfo {
                hostname: c.hostname.clone().unwrap(),
                virtual_ipv4: Some(
                    format!(
                        "{}/{}",
                        c.virtual_ipv4.as_ref().unwrap(),
                        c.network_length.unwrap()
                    )
                    .parse()
                    .unwrap(),
                ),
                ..Default::default()
            }),
            ..Default::default()
        };
        Ok(manage::CollectNetworkInfoResponse {
            info: Some(manage::NetworkInstanceRunningInfoMap {
                map: [(c.instance_id.clone().unwrap(), info)].into(),
            }),
        })
    }

    async fn retain_network_instance(
        &self,
        _: BaseController,
        _: manage::RetainNetworkInstanceRequest,
    ) -> RpcResult<manage::RetainNetworkInstanceResponse> {
        unreachable!()
    }

    async fn delete_network_instance(
        &self,
        _: BaseController,
        _: manage::DeleteNetworkInstanceRequest,
    ) -> RpcResult<manage::DeleteNetworkInstanceResponse> {
        unreachable!()
    }

    async fn list_network_instance_meta(
        &self,
        _: BaseController,
        _: manage::ListNetworkInstanceMetaRequest,
    ) -> RpcResult<manage::ListNetworkInstanceMetaResponse> {
        unreachable!()
    }
}

async fn poll(client: &Client, desired: &Desired, session: &mut Publication) -> Outcome<Observed> {
    let (_, updates) = watch::channel(Some(desired.clone()));
    reconcile(
        &BidirectRpcManager::new(),
        client,
        desired,
        &updates,
        session,
    )
    .await?
    .verification
}

#[tokio::test]
async fn rotated_grant_only_recognizes_the_same_saved_instance() {
    let mut d = fixture();
    let id = d.node_id.to_string();
    std::sync::Arc::make_mut(&mut d.policy)
        .network_options
        .credentials
        .insert(
            id.clone(),
            crate::policy::Grant {
                expiry_unix: 253402300799,
                allow_relay: false,
                reusable: true,
            },
        );
    let label = format!("grant/{id}");
    let old = d.identity_keys.remove(&format!("node/{id}")).unwrap();
    d.identity_keys.insert(label.clone(), old.clone());
    let stored = compile::generate(&d).unwrap();
    let next = fixture().identity_keys.into_values().next().unwrap();
    d.identity_keys.insert(label, next);
    d.revision += 1;
    let web = ConfigSource::Web as i32;
    assert!(check_ownership(&d, web, &stored).is_err());
    d.retired_grant_public = crate::grant_public_key(&old);
    assert!(check_ownership(&d, web, &stored).is_ok());
    assert!(check_ownership(&d, ConfigSource::User as i32, &stored).is_err());
    let mut unrelated = stored.clone();
    unrelated.secure_mode.as_mut().unwrap().local_private_key =
        fixture().identity_keys.into_values().next();
    assert!(check_ownership(&d, web, &unrelated).is_err());
    let mut client = Client {
        config: Some(stored),
        ..Default::default()
    };
    let mut publication = Publication::default();
    assert!(poll(&client, &d, &mut publication).await.is_err());
    assert_eq!(client.launches.load(Ordering::Relaxed), 1);
    client.config = Some(compile::generate(&d).unwrap());
    assert!(poll(&client, &d, &mut publication).await.is_ok());
    assert_eq!(client.launches.load(Ordering::Relaxed), 1);
}

#[tokio::test]
async fn derp_preserves_pinned_peers_and_rejects_silent_drops_before_overwrite() {
    use easytier_core::config::{api_input::NetworkConfigExt, normalize_secure_mode_config};
    use easytier_proto::common::SecureModeConfig;
    let mut d = fixture();
    let node = d.node_id.to_string();
    let mode = normalize_secure_mode_config(SecureModeConfig {
        enabled: true,
        ..Default::default()
    })
    .unwrap();
    d.identity_keys
        .insert(format!("node/{node}"), mode.local_private_key.unwrap());
    let policy = std::sync::Arc::make_mut(&mut d.policy);
    policy.peers = vec![
        "tcp://self.test:11010".into(),
        "udp://seed.test:11010".into(),
    ];
    policy.peer_owners.insert(policy.peers[0].clone(), node);
    let pinned = mode.local_public_key.unwrap();
    policy
        .network_options
        .peer_keys
        .insert(policy.peers[1].clone(), pinned.clone());
    let mut client = Client {
        config: Some(compile::generate(&d).unwrap()),
        drop_derp: true,
        ..Default::default()
    };
    std::sync::Arc::make_mut(&mut d.policy).network_options.derp = Some(crate::policy::Derp {
        enabled: true,
        endpoints: vec![crate::policy::DerpEndpoint {
            enabled: true,
            url: "derp://Relay.test".into(),
            region: Some("东区".into()),
        }],
    });
    let target = compile::generate(&d).unwrap();
    assert_eq!(
        target.peer_urls,
        ["udp://seed.test:11010", "derp://relay.test:443"]
    );
    assert_eq!(target.peers.len(), 2);
    assert_eq!(target.peers[0].peer_public_key.as_ref(), Some(&pinned));
    assert!(target.peers[1].peer_public_key.is_none());
    let cfg = TomlConfig::new_from_str(&target.gen_config().unwrap().dump()).unwrap();
    let mut saved = NetworkConfig::new_from_config(cfg).unwrap();
    assert!(compile::policy_matches(&saved, &target));
    saved.peer_urls[1] = "derp://RELAY.test/".into();
    saved.peers[1].uri = saved.peer_urls[1].clone();
    assert!(compile::policy_matches(&saved, &target));
    saved.peers.pop();
    assert!(!compile::policy_matches(&saved, &target));
    let result = poll(&client, &d, &mut Publication::default()).await;
    assert!(result.unwrap_err().contains("DERP"));
    assert_eq!(client.launches.load(Ordering::Relaxed), 0);
    client.drop_derp = false;
    let mut session = Publication::default();
    assert!(poll(&client, &d, &mut session).await.is_err());
    assert_eq!(client.launches.load(Ordering::Relaxed), 1);
    client.config = Some(target);
    assert!(poll(&client, &d, &mut session).await.is_ok());
    assert_eq!(client.launches.load(Ordering::Relaxed), 1);
}

#[tokio::test]
async fn explicit_retry_restarts_a_stopped_matching_instance_once() {
    let mut desired = fixture();
    let mut publication = Publication::default();
    let mut client = Client {
        config: Some(compile::generate(&desired).unwrap()),
        stopped: true,
        reject: true,
        ..Default::default()
    };
    assert!(poll(&client, &desired, &mut publication).await.is_err());
    assert_eq!(client.launches.load(Ordering::Relaxed), 0);
    desired.revision += 1;
    desired.retry = true;
    for _ in 0..2 {
        assert!(poll(&client, &desired, &mut publication).await.is_err());
    }
    assert_eq!(client.validations.load(Ordering::Relaxed), 1);
    assert_eq!(client.launches.load(Ordering::Relaxed), 1);
    client.reject = false;
    client.launches.store(0, Ordering::Relaxed);
    desired.revision += 1;
    assert!(poll(&client, &desired, &mut publication).await.is_ok());
    assert_eq!(client.launches.load(Ordering::Relaxed), 1);
}

#[tokio::test]
async fn retry_never_restarts_an_unconfirmed_or_running_instance() {
    let mut desired = fixture();
    desired.retry = true;
    for (snapshot_error, omit_first_snapshot) in [(false, false), (false, true), (true, false)] {
        let client = Client {
            config: Some(compile::generate(&desired).unwrap()),
            snapshot_error,
            omit_first_snapshot,
            ..Default::default()
        };
        let result = poll(&client, &desired, &mut Publication::default()).await;
        assert_eq!(result.is_err(), snapshot_error);
        assert_eq!(client.launches.load(Ordering::Relaxed), 0);
        assert_eq!(client.validations.load(Ordering::Relaxed), 0);
    }
}

#[tokio::test]
async fn failed_start_only_retries_after_revision_change_or_reconnect() {
    let mut d = fixture();
    let mut session = Publication::default();
    let client = Client {
        reject: true,
        ..Default::default()
    };
    for _ in 0..3 {
        assert_eq!(
            poll(&client, &d, &mut session).await,
            Err("客户端未能启动或重建网络实例")
        );
    }
    assert_eq!(client.launches.load(Ordering::Relaxed), 1);
    assert_eq!(client.validations.load(Ordering::Relaxed), 1);
    d.revision += 1;
    assert!(poll(&client, &d, &mut session).await.is_err());
    assert_eq!(client.launches.load(Ordering::Relaxed), 2);
    assert!(
        poll(&client, &d, &mut Publication::default())
            .await
            .is_err()
    );
    assert_eq!(client.launches.load(Ordering::Relaxed), 3);
    assert_eq!(client.snapshots.load(Ordering::Relaxed), 0);
}

#[tokio::test]
async fn mismatched_readback_still_samples_and_recovers_without_a_second_rebuild() {
    let mut d = fixture();
    let mut session = Publication::default();
    let mut client = Client {
        config: Some(compile::generate(&d).unwrap()),
        ..Default::default()
    };
    d.mtu += 20;
    for _ in 0..3 {
        assert!(poll(&client, &d, &mut session).await.is_err());
    }
    assert_eq!(client.snapshots.load(Ordering::Relaxed), 3);
    assert_eq!(client.launches.load(Ordering::Relaxed), 1);
    client.config = Some(compile::generate(&d).unwrap());
    assert_eq!(poll(&client, &d, &mut session).await.unwrap().mtu, d.mtu);
    client.config.as_mut().unwrap().latency_first = Some(true);
    assert!(poll(&client, &d, &mut session).await.is_err());
    assert_eq!(client.snapshots.load(Ordering::Relaxed), 5);
    assert_eq!(client.validations.load(Ordering::Relaxed), 1);
    assert_eq!(client.launches.load(Ordering::Relaxed), 1);
}

#[tokio::test]
async fn matching_first_read_never_autocorrects_subsequent_drift() {
    let mut d = fixture();
    let mut session = Publication::default();
    let mut client = Client {
        config: Some(compile::generate(&d).unwrap()),
        reject: true,
        ..Default::default()
    };
    assert!(poll(&client, &d, &mut session).await.is_ok());
    client.config.as_mut().unwrap().mtu = Some(1280);
    assert!(poll(&client, &d, &mut session).await.is_err());
    assert_eq!(client.validations.load(Ordering::Relaxed), 0);
    d.revision += 1;
    for _ in 0..3 {
        assert_eq!(
            poll(&client, &d, &mut session).await,
            Err("客户端未能启动或重建网络实例")
        );
    }
    assert_eq!(client.launches.load(Ordering::Relaxed), 1);
    assert_eq!(client.snapshots.load(Ordering::Relaxed), 4);
}

#[tokio::test]
async fn staged_or_foreign_instances_never_consume_a_publication_attempt() {
    let mut d = fixture();
    let mut client = Client::default();
    let mut session = Publication::default();
    d.observing = true;
    assert_eq!(
        poll(&client, &d, &mut session).await,
        Err(crate::NO_INSTANCE)
    );
    client.config = Some(compile::generate(&d).unwrap());
    d.mtu += 20;
    assert_eq!(
        poll(&client, &d, &mut session).await,
        Err(crate::DIFFERENT_CONFIG)
    );
    d.observing = false;
    client.config.as_mut().unwrap().network_secret = None;
    assert!(poll(&client, &d, &mut session).await.is_err());
    assert_eq!(client.validations.load(Ordering::Relaxed), 0);
    assert_eq!(client.launches.load(Ordering::Relaxed), 0);
    assert!(session.revision.is_none());
}

#[test]
fn publication_refuses_legacy_isolated_and_foreign_instances() {
    let d = fixture();
    let web = ConfigSource::Web as i32;
    let mut config = compile::generate(&d).unwrap();
    assert_eq!(
        config.networking_method,
        Some(NetworkingMethod::Manual as i32)
    );
    assert!(check_ownership(&d, web, &config).is_ok());
    assert!(check_ownership(&d, ConfigSource::User as i32, &config).is_err());
    let mut other = d.clone();
    other.instance_id = Uuid::new_v4();
    assert!(check_ownership(&other, web, &config).is_err());
    config.network_secret = None;
    assert!(check_ownership(&d, web, &config).is_err());
    config.network_secret = Some(d.network_secret.clone());
    config.secure_mode = None;
    config.listener_urls.clear();
    config.no_tun = Some(true);
    config.disable_p2p = Some(true);
    config.enable_private_mode = None;
    config.networking_method = Some(NetworkingMethod::Standalone as i32);
    assert!(compile::isolated(&config));
    assert!(check_ownership(&d, web, &config).is_err());
}

#[test]
fn readback_must_match_desired_address_prefix_hostname_and_mtu() {
    let d = fixture();
    let config = compile::generate(&d).unwrap();
    assert!(compatible(&d, &config));
    assert!(!compatible(
        &Desired {
            prefix: 25,
            ..d.clone()
        },
        &config
    ));
    assert!(!compatible(
        &Desired {
            hostname: "lab2".into(),
            ..d.clone()
        },
        &config
    ));
    assert!(!compatible(
        &Desired {
            ip: Ipv4Addr::LOCALHOST,
            ..d.clone()
        },
        &config
    ));
    assert!(!compatible(&Desired { mtu: 1400, ..d }, &config));
}

#[test]
fn skip_a_revision_replaced_while_waiting_for_validation() {
    let mut d = fixture();
    let (tx, rx) = watch::channel(Some(d.clone()));
    assert!(!superseded(&rx, 1));
    d.revision += 1;
    tx.send_replace(Some(d));
    assert!(superseded(&rx, 1));
    tx.send_replace(None);
    assert!(superseded(&rx, 2));
}
