//! One in-process ET peer graph per network. Only tunnels already accepted by
//! the coordinator enter this graph. It has no virtual address or OS devices.
use std::{
    io,
    net::{IpAddr, Ipv6Addr, SocketAddr},
    sync::Arc,
};

use anyhow::{Result, bail, ensure};
use async_trait::async_trait;
use easytier_core::{
    config::toml::{ConfigLoader, NetworkIdentity, TomlConfig},
    connectivity::{
        direct::DirectConnectorHost,
        manual::{ManualConnectorHost, ManualInterfaceAddrs},
    },
    host::{
        dns::{DnsQuery, DnsRecordResolver, DnsResolver, DnsSrvRecord},
        packet::{HostPacket, PacketSink},
        socket::{HostTcpStream, udp::HostUdpSocket},
    },
    instance::{CoreConnectivityMode, CoreHostAdapters, CoreInstance, CoreInstanceConfig},
    peers::peer_manager::PeerManagerCore,
    process_runtime::CoreProcessRuntime,
    socket::{
        SocketContext,
        tcp::{
            TcpConnectOptions, TcpListenOptions, VirtualTcpListener, VirtualTcpListenerFactory,
            VirtualTcpSocketFactory,
        },
        udp::{PreferredIpv6Source, UdpBindOptions, VirtualUdpSocketFactory},
    },
};
use easytier_proto::peer_rpc::GetIpListResponse;
use url::Url;

pub(super) struct Runtime(Arc<CoreInstance<InboundHost>>);

impl Runtime {
    pub(super) async fn start(
        network_name: &str,
        relay_data: bool,
        settings: &super::MeshSettings,
        local_private_key: Option<String>,
    ) -> Result<Self> {
        ensure!(
            !network_name.is_empty() && !settings.secret.is_empty(),
            "Gateway 缺少网络身份"
        );
        let host = Arc::new(InboundHost);
        let mut adapters =
            CoreHostAdapters::new(host.clone(), host.clone(), host, CoreProcessRuntime::new());
        adapters.config.connectivity = CoreConnectivityMode::InboundOnly;
        adapters.config.gateway_enabled = false;
        adapters.config.proxy_enabled = false;

        // Match compile::generate. The secure config-server connection has
        // its own handshake, independent of the ET network's shared secret.
        let cfg = TomlConfig::default();
        cfg.set_hostname(Some("LayerNet".into()));
        cfg.set_network_identity(NetworkIdentity::new(
            network_name.into(),
            settings.secret.clone(),
        ));
        cfg.set_dhcp(false);
        cfg.set_dhcpv6(false);
        cfg.set_listeners(Vec::new());
        cfg.set_stun_servers(Some(Vec::new()));
        let mut flags = cfg.get_flags();
        flags.private_mode = true;
        cfg.set_secure_mode(Some(easytier_core::config::normalize_secure_mode_config(
            easytier_proto::common::SecureModeConfig {
                enabled: true,
                local_private_key,
                ..Default::default()
            },
        )?));
        flags.enable_encryption = true;
        if !settings.algorithm.is_empty() {
            flags.encryption_algorithm = settings.algorithm.clone();
        }
        flags.disable_relay_data = !relay_data;
        flags.relay_network_whitelist.clear();
        flags.relay_all_peer_rpc = false;
        flags.disable_p2p = true;
        flags.enable_ipv6 = false;
        flags.no_tun = true;
        flags.bind_device = false;
        flags.disable_upnp = true;
        flags.disable_kcp_input = true;
        flags.disable_quic_input = true;
        cfg.set_flags(flags);

        let mut config = CoreInstanceConfig::from_toml_with_host(&cfg, &adapters.config)?;
        config.connectivity.listeners = None;
        // In 2.7.2 the native no_tun proxy option requests a user-space IP
        // stack. This host has neither a TUN adapter nor a packet proxy.
        config.connectivity.runtime.proxy.no_tun = false;
        // The empty foreign relay whitelist also affects ET's local routing
        // preference. Keep that preference aligned with our explicit policy.
        config.peer.snapshot.avoid_relay_data_preference = !relay_data;
        let instance = CoreInstance::new(config, adapters)?;
        instance.start().await?;
        Ok(Self(instance))
    }

    pub(super) fn manager(&self) -> &Arc<PeerManagerCore> {
        self.0.peer_manager()
    }

    pub(super) async fn stop(&self) {
        self.0.stop().await;
    }
}

// InboundOnly omits the connector, STUN and hole-punch tasks. ET's portable
// host contract still requires socket and DNS factories. Fail closed even if
// a future runtime starts requesting one of these operations.
struct InboundHost;

#[async_trait]
impl VirtualTcpSocketFactory for InboundHost {
    type Socket = HostTcpStream;

    async fn connect_tcp(&self, _: TcpConnectOptions) -> Result<Self::Socket> {
        bail!("Gateway 禁止主动连接")
    }
}

#[async_trait]
impl VirtualTcpListenerFactory for InboundHost {
    type Listener = Self;

    async fn bind_tcp(&self, _: TcpListenOptions) -> Result<Arc<Self>> {
        bail!("Gateway 禁止附加监听")
    }
}

#[async_trait]
impl VirtualTcpListener for InboundHost {
    type Socket = HostTcpStream;

    fn local_addr(&self) -> io::Result<SocketAddr> {
        Err(io::ErrorKind::Unsupported.into())
    }

    async fn accept(&self) -> io::Result<(Self::Socket, SocketAddr)> {
        Err(io::ErrorKind::Unsupported.into())
    }
}

#[async_trait]
impl VirtualUdpSocketFactory for InboundHost {
    type Socket = HostUdpSocket;

    async fn bind_udp(&self, _: UdpBindOptions) -> Result<Arc<Self::Socket>> {
        bail!("Gateway 禁止 UDP 监听")
    }
}

#[async_trait]
impl ManualConnectorHost for InboundHost {
    async fn local_addr_for_remote(&self, _: SocketAddr, _: SocketContext) -> Result<SocketAddr> {
        bail!("Gateway 禁止探测出口地址")
    }

    async fn interface_addrs(&self) -> Result<ManualInterfaceAddrs> {
        Ok(ManualInterfaceAddrs {
            interface_ipv4s: Vec::new(),
            interface_ipv6s: Vec::new(),
            public_ipv6: None,
        })
    }
}

#[async_trait]
impl DirectConnectorHost for InboundHost {
    async fn collect_ip_addrs(&self, _: &SocketContext) -> GetIpListResponse {
        GetIpListResponse::default()
    }

    fn mapped_listeners(&self) -> Vec<Url> {
        Vec::new()
    }

    fn is_local_ip(&self, _: &IpAddr) -> bool {
        false
    }

    async fn preferred_ipv6_source(
        &self,
        _: Ipv6Addr,
        _: SocketContext,
    ) -> Option<PreferredIpv6Source> {
        None
    }
}

#[async_trait]
impl DnsResolver for InboundHost {
    async fn resolve(&self, _: DnsQuery) -> Result<Vec<IpAddr>> {
        bail!("Gateway 禁止 DNS 查询")
    }
}

#[async_trait]
impl DnsRecordResolver for InboundHost {
    async fn resolve_txt(&self, _: DnsQuery) -> Result<String> {
        bail!("Gateway 禁止 DNS 查询")
    }

    async fn resolve_srv(&self, _: DnsQuery) -> Result<Vec<DnsSrvRecord>> {
        bail!("Gateway 禁止 DNS 查询")
    }
}

#[async_trait]
impl PacketSink for InboundHost {
    async fn write_packet(&self, _: HostPacket) -> Result<()> {
        // Only local delivery leaves the graph. Never inject it into the host.
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use easytier_core::instance::CoreInstanceState;

    #[tokio::test]
    async fn isolated_graph_only_advertises_relay_when_requested() {
        for relay in [false, true] {
            let runtime = Runtime::start(
                "private-lab",
                relay,
                &super::super::MeshSettings {
                    secret: "test-only".into(),
                    ..Default::default()
                },
                None,
            )
            .await
            .unwrap();
            let node = runtime.0.node_snapshot().await;
            assert_eq!(runtime.manager().network_name(), "private-lab");
            assert_eq!(node.feature_flags.disable_relay_data, !relay);
            assert_eq!(node.feature_flags.avoid_relay_data, !relay);
            assert!(node.ipv4_addr.is_none() && node.ipv6_addr.is_none());
            assert!(node.proxy_networks.is_empty() && node.listeners.is_empty());
            assert!(node.stun_info.public_ip.is_empty());
            assert!(runtime.0.list_connectors().is_empty());
            runtime.stop().await;
            assert_eq!(runtime.0.state(), CoreInstanceState::Stopped);
        }
    }
}
