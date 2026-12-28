//! One serialized publisher per authenticated ET management connection.
//! Keep upstream error bodies (which may contain TOML) out of the web API.
use std::{net::Ipv4Addr, time::Duration};

use easytier_core::{
    config::toml::{ConfigLoader, TomlConfig},
    rpc::bidirect::BidirectRpcManager,
};
use easytier_proto::{
    api::{
        config::{ConfigRpcClientFactory, PatchConfigRequest},
        instance::{InstanceIdentifier, instance_identifier::Selector},
        manage::{
            CollectNetworkInfoRequest, ConfigSource, GetNetworkInstanceConfigRequest,
            ListNetworkInstanceRequest, NetworkConfig, NetworkInstanceRunningInfo,
            RunNetworkInstanceRequest, ValidateConfigRequest, WebClientService,
            WebClientServiceClientFactory,
        },
    },
    common::{Flags, Ipv4Inet},
    rpc_types::controller::BaseController,
};
use tokio::{sync::watch, time::Instant};
use uuid::Uuid;

use super::{Desired, Handler, Observed, compile, telemetry};

use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
static CALLS: AtomicU64 = AtomicU64::new(0);
static MICROS: AtomicU64 = AtomicU64::new(0);
static TIMEOUTS: AtomicU64 = AtomicU64::new(0);

/// Process totals for the six management RPCs used during reconciliation.
pub fn rpc_totals() -> (u64, u64, u64) {
    (
        CALLS.load(Relaxed),
        MICROS.load(Relaxed),
        TIMEOUTS.load(Relaxed),
    )
}
async fn measured<T>(
    call: impl Future<Output = easytier_proto::rpc_types::error::Result<T>>,
) -> easytier_proto::rpc_types::error::Result<T> {
    let start = Instant::now();
    let reply = call.await;
    CALLS.fetch_add(1, Relaxed);
    MICROS.fetch_add(start.elapsed().as_micros() as u64, Relaxed);
    if matches!(
        reply,
        Err(easytier_proto::rpc_types::error::Error::Timeout(_))
    ) {
        TIMEOUTS.fetch_add(1, Relaxed);
    }
    reply
}
type Remote = dyn WebClientService<Controller = BaseController> + Send + Sync;
type Outcome<T> = Result<T, &'static str>;

// Scoped to one authenticated connection. A failed launch or patch may already
// have taken effect on ET, even if no response reached this worker.
#[derive(Default)]
struct Publication {
    rebuilt: bool,
    revision: Option<i64>,
    failure: Option<&'static str>,
}

struct Sample {
    verification: Outcome<Observed>,
    info: NetworkInstanceRunningInfo,
    latency_first: bool,
}

pub(super) async fn worker(
    rpc: &BidirectRpcManager,
    session: Uuid,
    handler: &dyn Handler,
    mut updates: watch::Receiver<Option<Desired>>,
) {
    let client = rpc
        .rpc_client()
        .scoped_client::<WebClientServiceClientFactory<BaseController>>(1, 1, String::new());
    let mut previous = None;
    let mut publication = Publication::default();
    let mut channels = telemetry::ChannelSamples::default();
    // Clean old managed connectors once per session, then skip RPCs for manual-only clients.
    let mut cleanup_pending = true;
    while updates.changed().await.is_ok() {
        let Some(desired) = updates.borrow_and_update().clone() else {
            break;
        };
        let revision = desired.revision;
        if previous.is_some_and(|(last, next)| last == revision && Instant::now() < next) {
            continue;
        }
        let started = Instant::now();
        publication.rebuilt = false;
        let attempted = publication.revision != Some(revision);
        let result = reconcile(rpc, client.as_ref(), &desired, &updates, &mut publication).await;
        handler.reconcile_observed(
            started.elapsed(),
            publication.rebuilt,
            publication.failure.is_some() && publication.revision == Some(revision) && attempted,
        );
        if superseded(&updates, revision) {
            continue;
        }
        let result = match result {
            Ok(Sample {
                verification,
                mut info,
                latency_first,
            }) => {
                let sampled_at = Instant::now();
                // ET waits for existing peers before choosing a DHCP address.
                // A verified configuration may bootstrap even without a lease.
                let can_sync =
                    verification.is_ok() || matches!(verification, Err(crate::DHCP_PENDING));
                let gateway = handler.gateway();
                let endpoint = match &gateway {
                    Some(service)
                        if !desired.observing
                            && can_sync
                            && desired.policy.network_options.secure()
                            && !desired
                                .policy
                                .network_options
                                .credentials
                                .contains_key(&desired.node_id.to_string()) =>
                    {
                        Some(service.endpoint(&desired).await)
                    }
                    _ => None,
                };
                // Even when publication or verification failed, an existing
                // coordinator may still be present in the running snapshot.
                let existing = match &gateway {
                    Some(service) if endpoint.as_ref().is_none_or(|e| e.peer_id.is_none()) => {
                        service.existing_endpoint(&desired).await
                    }
                    _ => None,
                };
                let coord = existing
                    .as_ref()
                    .or(endpoint.as_ref())
                    .map(|e| telemetry::exclude_coordinator(&mut info, e, latency_first))
                    .unwrap_or_default();
                let mut snap = telemetry::collect(
                    rpc,
                    &info,
                    &desired,
                    sampled_at,
                    &mut channels,
                    (latency_first, coord.relay_peer),
                    can_sync,
                )
                .await;
                if superseded(&updates, revision) {
                    continue;
                }
                if verification.is_err() {
                    snap.profiles.clear();
                }
                if can_sync
                    && !desired.observing
                    && info.my_node_info.is_some()
                    && (endpoint.is_some() || cleanup_pending)
                {
                    let synced = crate::gateway_connector::sync(
                        rpc,
                        handler,
                        session,
                        &desired,
                        &updates,
                        endpoint.as_ref(),
                    )
                    .await;
                    cleanup_pending = endpoint.is_some() || !synced;
                    if let Some(e) = &endpoint {
                        snap.stats["gateway"] =
                            serde_json::Value::from(if e.peer_id.is_none() || !synced {
                                "error"
                            } else if coord.connected {
                                "connected"
                            } else {
                                "connecting"
                            });
                    }
                }
                if superseded(&updates, revision) {
                    continue;
                }
                handler
                    .telemetry(session, revision, snap.stats, snap.profiles)
                    .await;
                verification
            }
            Err(err) => {
                channels = telemetry::ChannelSamples::default();
                handler.clear_telemetry(session, revision).await;
                Err(err)
            }
        };
        previous = Some((revision, Instant::now() + Duration::from_secs(5)));
        handler
            .report(session, revision, result.map_err(str::to_owned))
            .await;
    }
}

pub(super) fn superseded(updates: &watch::Receiver<Option<Desired>>, revision: i64) -> bool {
    updates
        .borrow()
        .as_ref()
        .is_none_or(|d| d.revision != revision)
}

/// Refuse to adopt arbitrary locally managed or network-connected instances.
/// ET reads Standalone back as Manual with no peers, so check the actual list.
fn check_ownership(d: &Desired, source: i32, current: &NetworkConfig) -> Outcome<()> {
    // An existing grant may be promoted back to a full member. Only accept
    // the exact per-member key previously issued by this controller.
    let issued = current.network_secret.is_none()
        && current.secure_mode.as_ref().is_some_and(|mode| {
            mode.enabled
                && mode.local_private_key.as_ref().is_some_and(|key| {
                    Some(key) == d.identity_keys.get(&format!("grant/{}", d.node_id))
                })
        });
    if source != ConfigSource::Web as i32
        || current
            .instance_id
            .as_deref()
            .and_then(|s| s.parse::<Uuid>().ok())
            != Some(d.instance_id)
        || current.network_name.as_ref() != Some(&d.network_name)
        || (!issued && current.network_secret.as_ref() != Some(&d.network_secret))
    {
        return Err("实例标识、配置来源或网络身份不符，已停止下发");
    }
    if compile::isolated(current) {
        return Err("不能自动将隔离实例切换为托管网络");
    }
    Ok(())
}

async fn read(client: &Remote, d: &Desired) -> Outcome<NetworkConfig> {
    let reply = measured(client.get_network_instance_config(
        BaseController::default(),
        GetNetworkInstanceConfigRequest {
            inst_id: Some(d.instance_id.into()),
        },
    ))
    .await
    .map_err(|_| "无法读取客户端上的实例配置")?;
    let current = reply.config.ok_or("客户端未返回实例配置")?;
    check_ownership(d, reply.source, &current)?;
    Ok(current)
}

pub(super) fn mtu(config: &NetworkConfig) -> Option<u32> {
    match config.mtu {
        Some(v) => u32::try_from(v).ok(),
        None => Some(Flags::defaults().mtu),
    }
}

fn address(config: &NetworkConfig) -> Option<Ipv4Addr> {
    config.virtual_ipv4.as_deref()?.parse().ok()
}

fn compatible(d: &Desired, config: &NetworkConfig) -> bool {
    let dhcp = d.policy.network_options.client_dhcp;
    compile::client_dhcp(config) == dhcp
        && (dhcp
            || (address(config) == Some(d.ip)
                && config.network_length == Some(i32::from(d.prefix))))
        && config.hostname.as_ref() == Some(&d.hostname)
        && mtu(config) == Some(d.mtu)
}

async fn reconcile(
    rpc: &BidirectRpcManager,
    client: &Remote,
    d: &Desired,
    updates: &watch::Receiver<Option<Desired>>,
    publication: &mut Publication,
) -> Outcome<Sample> {
    let target = compile::generate(d)?;
    let instances = measured(
        client.list_network_instance(BaseController::default(), ListNetworkInstanceRequest {}),
    )
    .await
    .map_err(|_| "无法读取客户端实例列表")?
    .inst_ids;
    if instances.iter().any(|id| Uuid::from(*id) != d.instance_id) {
        return Err("客户端存在其他未纳管实例，请使用独立的客户端进程");
    }
    let mut current = if instances.is_empty() {
        None
    } else {
        Some(read(client, d).await?)
    };
    let mut verification = verify(d, current.as_ref(), &target);
    // Once a revision is already present or attempted, drift is reported
    // read-only. Only a new revision or a new session can start another write.
    if !d.observing && publication.revision.is_none_or(|last| d.revision > last) {
        publication.revision = Some(d.revision);
        publication.failure = None;
        // A saved configuration can survive a failed launch. Only an explicit
        // retry with a positive stopped report may overwrite a matching config.
        // Missing snapshots, failed RPCs and an instance still starting do not
        // establish that it is stopped.
        let restart = d.retry
            && current.is_some()
            && runtime_snapshot(client, d)
                .await?
                .is_some_and(|info| !info.running);
        if verification.is_err() || restart {
            match publish(rpc, client, d, updates, current.as_ref(), &target, restart).await {
                Ok(rebuilt) => publication.rebuilt = rebuilt,
                Err(error) => {
                    publication.failure = Some(error);
                    return Err(error);
                }
            }
            current = Some(read(client, d).await?);
            verification = verify(d, current.as_ref(), &target);
        }
    }
    if let Err(error) = verification {
        let error = if !d.observing && publication.revision == Some(d.revision) {
            publication.failure.unwrap_or(error)
        } else {
            error
        };
        // Only sample a running instance after a fresh ownership check.
        // A telemetry failure must not mask the original publication error.
        if let Some(config) = current
            && let Ok(Some(info)) = running(client, d).await
        {
            return Ok(Sample {
                verification: Err(error),
                info,
                latency_first: config.latency_first.unwrap_or(false),
            });
        }
        return Err(error);
    }
    publication.failure = None;
    wait_running(client, d, target.latency_first.unwrap_or(false)).await
}

// Only persisted settings participate in publication. DHCP addresses are
// runtime state, so absence, renewal or conflict cannot trigger a rewrite.
fn verify(d: &Desired, current: Option<&NetworkConfig>, target: &NetworkConfig) -> Outcome<()> {
    let actual = current.ok_or(if d.observing {
        crate::NO_INSTANCE
    } else {
        "客户端未发现目标实例，请发布新版本或重新连接"
    })?;
    let mismatch = if compile::client_dhcp(target) && actual.dhcp_ipv4_cidr != target.dhcp_ipv4_cidr
    {
        Some("客户端回读的 DHCP 启动网段与网络不一致")
    } else if !compatible(d, actual) {
        Some("客户端回读的 IP、前缀、主机名或 MTU 与目标配置不一致")
    } else if !compile::policy_matches(actual, target) {
        Some("客户端回读的路由、服务、防火墙、VPN 或高级设置与目标配置不一致")
    } else {
        None
    };
    if let Some(error) = mismatch {
        return Err(if d.observing {
            crate::DIFFERENT_CONFIG
        } else {
            error
        });
    }
    Ok(())
}

async fn publish(
    rpc: &BidirectRpcManager,
    client: &Remote,
    d: &Desired,
    updates: &watch::Receiver<Option<Desired>>,
    current: Option<&NetworkConfig>,
    target: &NetworkConfig,
    restart: bool,
) -> Outcome<bool> {
    let validated = measured(client.validate_config(
        BaseController::default(),
        ValidateConfigRequest {
            config: Some(target.clone()),
        },
    ))
    .await
    .map_err(|_| "客户端配置校验失败")?;
    // Check the client's own generated TOML before replacing a working
    // instance. Older clients may silently drop fields they don't support.
    let derp = crate::derp::has_derp(target);
    if target.dhcp_ipv4_cidr.is_some() || derp {
        let cfg = TomlConfig::new_from_str(&validated.toml_config)
            .map_err(|_| "客户端返回的预检配置无效，已停止下发")?;
        if let Some(expected) = &target.dhcp_ipv4_cidr
            && cfg
                .get_dhcp_config()
                .cidr()
                .is_none_or(|cidr| cidr.to_string() != *expected)
        {
            return Err("客户端未确认指定的 DHCP 启动网段，已停止下发，请核对客户端版本");
        }
        if derp {
            let projected = easytier_core::config::api::network_config_from_toml(&cfg);
            if projected.secure_mode != target.secure_mode
                || !crate::derp::same_peers(&projected, target)
            {
                return Err("客户端未确认安全模式或完整 DERP 地址，已停止下发，请核对客户端版本");
            }
        }
    }
    if superseded(updates, d.revision) {
        return Err("该配置已由新版本替代");
    }
    let delta = match current {
        Some(c) if !restart => compile::patch(c, target)?,
        _ => None,
    };
    if let Some(patch) = delta {
        let config_rpc = rpc
            .rpc_client()
            .scoped_client::<ConfigRpcClientFactory<BaseController>>(1, 1, String::new());
        if measured(config_rpc.patch_config(
            BaseController::default(),
            PatchConfigRequest {
                instance: Some(InstanceIdentifier {
                    selector: Some(Selector::Id(d.instance_id.into())),
                }),
                patch: Some(patch),
            },
        ))
        .await
        .is_ok()
        {
            return Ok(false);
        }
        if superseded(updates, d.revision) {
            return Err("该配置已由新版本替代");
        }
        // ET applies compound patches step by step without rollback. Fall back
        // to overwriting with the already-validated target config so the node
        // does not remain stranded in a partially-updated state.
        tracing::warn!("增量配置未能全部应用，回退至完整重建以恢复一致配置");
    }
    // MTU and failed partial patches require a full overwrite of the instance
    // whose ownership we verified above.
    let result = measured(client.run_network_instance(
        BaseController::default(),
        RunNetworkInstanceRequest {
            inst_id: Some(d.instance_id.into()),
            config: Some(target.clone()),
            overwrite: current.is_some(),
            source: ConfigSource::Web as i32,
        },
    ))
    .await
    .map_err(|_| "客户端未能启动或重建网络实例")?;
    if result.inst_id.map(Uuid::from) != Some(d.instance_id) {
        return Err("客户端返回了不同的实例 ID");
    }
    Ok(current.is_some())
}

async fn runtime_snapshot(
    client: &Remote,
    d: &Desired,
) -> Outcome<Option<NetworkInstanceRunningInfo>> {
    let reply = measured(client.collect_network_info(
        BaseController::default(),
        CollectNetworkInfoRequest {
            inst_ids: vec![d.instance_id.into()],
        },
    ))
    .await
    .map_err(|_| "无法读取客户端运行状态")?;
    Ok(reply
        .info
        .and_then(|mut info| info.map.remove(&d.instance_id.to_string())))
}

async fn running(client: &Remote, d: &Desired) -> Outcome<Option<NetworkInstanceRunningInfo>> {
    let info = runtime_snapshot(client, d).await?;
    if info
        .as_ref()
        .and_then(|i| i.error_msg.as_deref())
        .is_some_and(|s| !s.is_empty())
    {
        return Err("客户端报告实例运行错误");
    }
    Ok(info.filter(|info| info.running))
}

fn lease(d: &Desired, value: Option<Ipv4Inet>) -> Outcome<Ipv4Addr> {
    let value = value.ok_or(crate::DHCP_PENDING)?;
    let ip = value
        .address
        .map(Ipv4Addr::from)
        .ok_or("客户端 DHCP 地址格式不完整")?;
    let (network, broadcast) = compile::dhcp_bounds(d.ip, d.prefix)?;
    // DHCP prefers an advertised peer subnet to the bootstrap hint. A
    // different subnet or prefix is a real mismatch, even with valid TOML.
    if ip <= network || ip >= broadcast || value.network_length != u32::from(d.prefix) {
        return Err("客户端 DHCP 地址或前缀不属于当前网络，请检查对端通告的网段");
    }
    Ok(ip)
}

// RunNetworkInstance only acknowledges launch. Wait for the client's own
// running snapshot before reporting success, without resending the mutation.
async fn wait_running(client: &Remote, d: &Desired, latency_first: bool) -> Outcome<Sample> {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if let Some(info) = running(client, d).await?
            && let Some(node) = info.my_node_info.as_ref()
            && node.hostname == d.hostname
            && (d.policy.network_options.client_dhcp
                || node.virtual_ipv4.is_some_and(|ip| {
                    ip.address.map(Ipv4Addr::from) == Some(d.ip)
                        && ip.network_length == u32::from(d.prefix)
                }))
        {
            let address = if d.policy.network_options.client_dhcp {
                lease(d, node.virtual_ipv4)
            } else {
                Ok(d.ip)
            };
            let verification = address.map(|ip| Observed {
                hostname: node.hostname.clone(),
                ip,
                mtu: d.mtu,
            });
            return Ok(Sample {
                verification,
                info,
                latency_first,
            });
        }
        if Instant::now() >= deadline {
            return Err("配置已回读，实例尚未以指定地址就绪");
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use easytier_proto::{
        api::manage::{self, NetworkingMethod},
        rpc_types::error::Result as RpcResult,
    };
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn fixture() -> Desired {
        Desired {
            network_id: "test".into(),
            instance_id: Uuid::new_v4(),
            node_id: Uuid::new_v4(),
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
            identity_keys: Default::default(),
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
        d.node_id = Uuid::new_v4();
        assert_eq!(compile::generate(&d).unwrap().peer_urls, before.peers);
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
        lease: Option<Ipv4Inet>,
        ignore_dhcp_cidr: bool,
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
            if self.ignore_dhcp_cidr {
                config.dhcp_ipv4_cidr = None;
            }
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
            let stopped =
                self.stopped && (self.reject || self.launches.load(Ordering::Relaxed) == 0);
            let info = NetworkInstanceRunningInfo {
                running: !stopped,
                error_msg: stopped.then(|| "launch failed".to_string()),
                my_node_info: Some(manage::MyNodeInfo {
                    hostname: c.hostname.clone().unwrap(),
                    virtual_ipv4: if compile::client_dhcp(c) {
                        self.lease
                    } else {
                        Some(
                            format!(
                                "{}/{}",
                                c.virtual_ipv4.as_ref().unwrap(),
                                c.network_length.unwrap()
                            )
                            .parse()
                            .unwrap(),
                        )
                    },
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

    async fn poll(
        client: &Client,
        desired: &Desired,
        session: &mut Publication,
    ) -> Outcome<Observed> {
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
        policy.network_options.secure_mode = Some(true);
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
    async fn client_dhcp_uses_runtime_lease_and_never_republishes_on_renewal_or_conflict() {
        let mut d = fixture();
        std::sync::Arc::make_mut(&mut d.policy)
            .network_options
            .client_dhcp = true;
        let mut session = Publication::default();
        let mut client = Client {
            config: Some(compile::generate(&d).unwrap()),
            ..Default::default()
        };
        assert_eq!(
            poll(&client, &d, &mut session).await,
            Err(crate::DHCP_PENDING)
        );
        for address in ["10.18.20.9", "10.18.20.128"] {
            client.lease = Some(format!("{address}/24").parse().unwrap());
            let actual = poll(&client, &d, &mut session).await.unwrap();
            assert_eq!(actual.ip.to_string(), address);
            assert_ne!(actual.ip, d.ip);
        }
        for address in [
            "10.18.20.0/24",
            "10.18.20.255/24",
            "10.18.20.9/25",
            "10.18.21.9/24",
        ] {
            client.lease = Some(address.parse().unwrap());
            let err = poll(&client, &d, &mut session).await.unwrap_err();
            assert!(err.contains("不属于当前网络"));
        }
        client.lease = None;
        assert_eq!(
            poll(&client, &d, &mut session).await,
            Err(crate::DHCP_PENDING)
        );
        client.lease = Some("10.18.20.54/24".parse().unwrap());
        // An implementation projecting the current lease into the configuration
        // must not turn it into a persistent address or trigger a static patch.
        let current = client.config.as_mut().unwrap();
        current.virtual_ipv4 = Some("10.18.20.9".to_owned());
        current.network_length = Some(24);
        current.dhcp = None;
        let actual = poll(&client, &d, &mut Publication::default())
            .await
            .unwrap();
        assert_eq!(actual.ip, Ipv4Addr::new(10, 18, 20, 54));
        assert_eq!(client.validations.load(Ordering::Relaxed), 0);
        assert_eq!(client.launches.load(Ordering::Relaxed), 0);
        client.config.as_mut().unwrap().dhcp_ipv4_cidr = Some("10.18.21.0/24".into());
        let drift = poll(&client, &d, &mut session).await.unwrap_err();
        assert!(drift.contains("启动网段"));
        assert_eq!(client.launches.load(Ordering::Relaxed), 0);
        d.revision += 1;
        assert!(poll(&client, &d, &mut session).await.is_err());
        assert_eq!(client.launches.load(Ordering::Relaxed), 1);
        client.config = Some(compile::generate(&d).unwrap());
        assert!(poll(&client, &d, &mut session).await.is_ok());
        d.revision += 1;
        std::sync::Arc::make_mut(&mut d.policy)
            .network_options
            .client_dhcp = false;
        assert!(poll(&client, &d, &mut session).await.is_err());
        assert_eq!(client.launches.load(Ordering::Relaxed), 2);
        client.config = Some(compile::generate(&d).unwrap());
        assert_eq!(poll(&client, &d, &mut session).await.unwrap().ip, d.ip);
        assert_eq!(client.launches.load(Ordering::Relaxed), 2);
    }

    #[tokio::test]
    async fn legacy_client_must_confirm_the_bootstrap_cidr_before_any_write() {
        let mut d = fixture();
        let mut session = Publication::default();
        let client = Client {
            config: Some(compile::generate(&d).unwrap()),
            ignore_dhcp_cidr: true,
            ..Default::default()
        };
        std::sync::Arc::make_mut(&mut d.policy)
            .network_options
            .client_dhcp = true;
        for _ in 0..2 {
            let error = poll(&client, &d, &mut session).await.unwrap_err();
            assert!(error.contains("未确认指定的 DHCP 启动网段"));
        }
        assert_eq!(client.validations.load(Ordering::Relaxed), 1);
        assert_eq!(client.launches.load(Ordering::Relaxed), 0);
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
        for (snapshot_error, omit_first_snapshot) in [(false, false), (false, true), (true, false)]
        {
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
}
