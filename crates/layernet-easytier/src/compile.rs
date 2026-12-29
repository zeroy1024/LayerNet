//! Translate one network's policy into the subset owned by one ET instance.
use std::{
    collections::HashSet,
    net::{Ipv4Addr, SocketAddr},
};

use easytier_proto::{
    api::{
        config::{
            AclPatch, ConfigPatchAction, InstanceConfigPatch, PortForwardPatch, ProxyNetworkPatch,
            VpnPortalClientPatch,
        },
        manage::{
            NetworkConfig, NetworkingMethod, PortForwardConfig, VpnPortalClientConfig,
            VpnPortalConfig,
        },
    },
    common::{Ipv4Inet, PortForwardConfigPb, SocketType, Url},
};

use crate::{
    Desired, advanced, firewall,
    policy::{MAX_VPN_PORTAL_CLIENTS, Policy},
};

type Outcome<T> = Result<T, &'static str>;

const ADD: i32 = ConfigPatchAction::Add as i32;
const CLEAR: i32 = ConfigPatchAction::Clear as i32;
const REMOVE: i32 = ConfigPatchAction::Remove as i32;

pub(super) fn generate(d: &Desired) -> Outcome<NetworkConfig> {
    let mut config = compile_instance(&InstancePlan {
        policy: &d.policy,
        node_id: &d.node_id.to_string(),
        hostname: &d.hostname,
        ip: d.ip,
        prefix: d.prefix,
        mtu: d.mtu,
    })?;
    config.instance_id = Some(d.instance_id.to_string());
    config.network_name = Some(d.network_name.clone());
    config.network_secret = Some(d.network_secret.clone());
    crate::managed::attach_identity(d, &mut config)?;
    if let Some(portal) = &mut config.vpn_portal_config {
        portal.wireguard_private_key = Some(d.vpn_key.clone().ok_or("缺少 VPN 入口独立密钥")?);
    }
    Ok(config)
}

/// Only the variable, non-secret fields of a node's target configuration.
pub struct InstancePlan<'a> {
    pub policy: &'a Policy,
    pub node_id: &'a str,
    pub hostname: &'a str,
    pub ip: Ipv4Addr,
    pub prefix: u8,
    pub mtu: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Impact {
    Unchanged,
    Patch,
    Rebuild,
}

impl InstancePlan<'_> {
    // Each portal id owns an independent private key. Compare key identity
    // without creating, decrypting, or exposing any key during a preview.
    fn portal_id(&self) -> Option<&str> {
        self.policy
            .vpn
            .iter()
            .find(|v| v.enabled && v.node_id == self.node_id)
            .map(|v| v.id.as_str())
    }

    fn uses_credential(&self) -> bool {
        self.policy
            .network_options
            .credentials
            .contains_key(self.node_id)
    }

    pub fn impact_from(&self, old: &Self) -> Outcome<Impact> {
        let current = compile_instance(old)?;
        let target = compile_instance(self)?;
        // The secret-free preview omits both the network identity and node
        // key. Switching between a full member and a grant replaces both.
        if old.portal_id() != self.portal_id() || old.uses_credential() != self.uses_credential() {
            return Ok(Impact::Rebuild);
        }
        Ok(match patch(&current, &target)? {
            None => Impact::Rebuild,
            Some(delta) if delta == InstanceConfigPatch::default() => Impact::Unchanged,
            Some(_) => Impact::Patch,
        })
    }
}

pub(super) fn ipv4_bounds(ip: Ipv4Addr, prefix: u8) -> Outcome<(Ipv4Addr, Ipv4Addr)> {
    if prefix > 30 {
        return Err("IPv4 网段必须包含可用主机地址");
    }
    let host_mask = u32::MAX >> prefix;
    let first = u32::from(ip) & !host_mask;
    Ok((first.into(), (first | host_mask).into()))
}

// Reject a running ET configuration that can select its own IPv4 address.
pub(super) fn dynamic_ipv4(c: &NetworkConfig) -> bool {
    c.dhcp.unwrap_or(c.dhcp_ipv4_cidr.is_some())
}

fn vpn_subnet(cidr: &str) -> Outcome<(Ipv4Addr, u8)> {
    let network = advanced::ipv4_network(cidr)?;
    let ip = Ipv4Addr::from(network.address.ok_or("缺少 VPN 网络地址")?);
    if !ip.is_private() || !(16..=30).contains(&network.network_length) {
        return Err("VPN 网络需要 /16 至 /30 的私有 IPv4 网段");
    }
    Ok((ip, network.network_length as u8))
}

// ET manual routes replace automatic proxy routes. Only synthesize a list
// while VPN return routes or active exclusions require it. Keep that derived
// list out of the saved policy so future announcements can still be added.
fn apply_managed_routes(
    d: &InstancePlan<'_>,
    config: &mut NetworkConfig,
    excluded: &[String],
) -> Outcome<()> {
    let p = d.policy;
    let mut routes = p.vpn_routes().peekable();
    let automatic = config.enable_manual_routes != Some(true);
    let remote = || {
        p.routes
            .iter()
            .filter(|r| r.enabled && r.node_id != d.node_id)
    };
    let excluded: HashSet<_> = excluded.iter().collect();
    if routes.peek().is_none() && !(automatic && remote().any(|r| excluded.contains(&r.id))) {
        return Ok(());
    }
    if automatic {
        for route in remote().filter(|r| !excluded.contains(&r.id)) {
            config
                .routes
                .push(advanced::ipv4_network(route.advertised())?.to_string());
        }
    }
    for cidr in routes {
        let (base, prefix) = vpn_subnet(cidr)?;
        config.routes.push(format!("{base}/{prefix}"));
    }
    let mut seen = HashSet::new();
    config.routes.retain(|cidr| seen.insert(cidr.clone()));
    config.enable_manual_routes = Some(true);
    Ok(())
}

fn compile_instance(d: &InstancePlan<'_>) -> Outcome<NetworkConfig> {
    let p = d.policy;
    let id = d.node_id;
    let settings = p.resolved_settings(Some(id))?;
    let mut config = NetworkConfig {
        hostname: Some(d.hostname.to_owned()),
        virtual_ipv4: Some(d.ip.to_string()),
        network_length: Some(i32::from(d.prefix)),
        mtu: Some(d.mtu as i32),
        networking_method: Some(NetworkingMethod::Manual as i32),
        enable_private_mode: Some(true),
        advanced_settings: Some(true),
        dhcp: Some(false),
        disable_encryption: Some(false),
        dhcpv6: Some(false),
        no_tun: Some(false),
        bind_device: Some(false),
        disable_ipv6: Some(true),
        disable_upnp: Some(true),
        // Explicitly opt out on ET 2.7.2. Sparse ET readback still means false.
        disable_kcp_input: Some(true),
        disable_quic_input: Some(true),
        disable_udp_hole_punching: Some(!settings.udp_punch),
        disable_sym_hole_punching: Some(!settings.udp_punch),
        disable_tcp_hole_punching: Some(!settings.tcp_punch),
        disable_p2p: Some(false),
        disable_relay_data: Some(!settings.relay),
        enable_magic_dns: Some(settings.magic_dns),
        latency_first: Some(settings.latency_first),
        ..Default::default()
    };
    // ET serializes peers through url::Url on readback. Use its own
    // parser so default WebSocket ports and paths compare identically.
    config.peer_urls = p
        .peers_for(id)
        .map(|peer| {
            peer.trim()
                .parse::<Url>()
                .map(|parsed| parsed.url)
                .map_err(|_| "无效的对端地址")
        })
        .collect::<Outcome<_>>()?;
    let port = p.listen_port.unwrap_or(11010);
    config.listener_urls = vec![
        format!("tcp://0.0.0.0:{port}"),
        format!("udp://0.0.0.0:{port}"),
    ];
    settings.advanced.apply(&mut config, Some(d.ip))?;
    apply_managed_routes(
        d,
        &mut config,
        settings
            .advanced
            .excluded_route_ids
            .as_deref()
            .unwrap_or_default(),
    )?;
    crate::managed::apply(d, &mut config)?;
    let mut forward_routes = Vec::new();
    // Exit traffic can target any IPv4 address. Keep all matching ACL rules
    // on this node without advertising a default route to other members.
    if config.enable_exit_node == Some(true) {
        forward_routes.push(firewall::ForwardRoute {
            real: "0.0.0.0/0".into(),
            mapped: None,
        });
    }
    for route in p.routes.iter().filter(|r| r.enabled && r.node_id == id) {
        let (cidr, mapped) = proxy(&route.cidr, route.mapped_cidr.as_deref())?;
        forward_routes.push(firewall::ForwardRoute {
            real: cidr.to_string(),
            mapped: mapped.map(|m| m.to_string()),
        });
        config.proxy_cidrs.push(match mapped {
            Some(mapped) => format!("{cidr}->{mapped}"),
            None => cidr.to_string(),
        });
    }
    for s in p.services.iter().filter(|s| s.enabled && s.node_id == id) {
        let (bind, dst) = p.service_addresses(s, d.ip, d.prefix)?;
        config.port_forwards.push(PortForwardConfig {
            bind_ip: bind.to_string(),
            bind_port: u32::from(s.bind_port),
            dst_ip: dst.to_string(),
            dst_port: u32::from(s.target_port),
            proto: s.protocol.clone(),
            comment: Some(s.name.clone()),
        });
    }
    config.acl = firewall::compile(p, id, d.ip, &forward_routes)?;
    for v in p.vpn.iter().filter(|v| v.enabled && v.node_id == id) {
        if config.vpn_portal_config.is_some() || v.listen_port == 0 {
            return Err("只允许一个 VPN 入口，且端口不能为零");
        }
        if p.network_options.credentials.contains_key(id) {
            return Err("使用节点凭证的节点不能启用 WireGuard VPN 入口，请改用正式节点");
        }
        if d.prefix > 30 {
            return Err("网络前缀长度无效");
        }
        let bind = Ipv4Addr::UNSPECIFIED;
        let mut clients = Vec::new();
        let mut seen_ids = HashSet::new();
        let mut seen_ips = HashSet::new();
        for (c, network) in p.portal_clients(v) {
            let (base, prefix) = vpn_subnet(&network.cidr)?;
            let (first, last) = ipv4_bounds(base, prefix)?;
            let ip = c.ip.parse::<Ipv4Addr>().map_err(|_| "VPN 客户端地址无效")?;
            if c.id.parse::<uuid::Uuid>().is_err()
                || clients.len() >= MAX_VPN_PORTAL_CLIENTS
                || ip <= first
                || ip >= last
                || ip == d.ip
                || !seen_ids.insert(c.id.as_str())
                || !seen_ips.insert(ip)
            {
                return Err("VPN 接入设备数量、标识或地址无效");
            }
            clients.push(VpnPortalClientConfig {
                name: c.id.clone(),
                virtual_ip: format!("{ip}/{prefix}"),
                groups: vec![],
            });
        }
        config.vpn_portal_config = Some(VpnPortalConfig {
            enabled: Some(true),
            wireguard_listen: format!("{bind}:{}", v.listen_port),
            wireguard_private_key: None,
            clients,
        });
    }
    Ok(config)
}

fn proxy(real: &str, mapped: Option<&str>) -> Outcome<(Ipv4Inet, Option<Ipv4Inet>)> {
    let cidr = advanced::ipv4_network(real)?;
    let mapped = mapped.map(advanced::ipv4_network).transpose()?;
    if mapped.is_some_and(|other| other.network_length != cidr.network_length) {
        return Err("代理网段与映射网段的前缀长度必须相同");
    }
    Ok((cidr, mapped))
}

fn read_proxy(value: &str) -> Outcome<(Ipv4Inet, Option<Ipv4Inet>)> {
    match value.split_once("->") {
        Some((real, mapped)) => proxy(real, Some(mapped)),
        None => proxy(value, None),
    }
}

pub(super) fn isolated(config: &NetworkConfig) -> bool {
    advanced::isolated(config)
        && config.secure_mode.is_none()
        && config.managed_credentials.is_empty()
        && config.credential_file.is_none()
        && config.dns.is_none()
        && config.no_tun == Some(true)
        && config.disable_p2p == Some(true)
        && config.disable_upnp == Some(true)
        && config.disable_tcp_hole_punching == Some(true)
        && config.disable_udp_hole_punching == Some(true)
        && config.disable_sym_hole_punching == Some(true)
        && config.disable_ipv6 == Some(true)
        && config.disable_relay_data == Some(true)
        && config.bind_device == Some(false)
        && !dynamic_ipv4(config)
        && config.peers.is_empty()
        && config.peer_urls.is_empty()
        && config.proxy_cidrs.iter().all(|s| read_proxy(s).is_ok())
        && config.port_forwards.iter().all(|s| {
            s.bind_ip == "127.0.0.1"
                && s.dst_ip
                    .parse::<Ipv4Addr>()
                    .is_ok_and(|ip| ip.is_private() || ip.is_loopback())
        })
        && config.vpn_portal_config.as_ref().is_none_or(|v| {
            v.wireguard_listen
                .parse::<SocketAddr>()
                .is_ok_and(|addr| addr.ip() == Ipv4Addr::LOCALHOST)
        })
}

fn portal_changed(c: &NetworkConfig, t: &NetworkConfig) -> bool {
    match (&c.vpn_portal_config, &t.vpn_portal_config) {
        (None, None) => false,
        (Some(a), Some(b)) => {
            a.enabled.unwrap_or(true) != b.enabled.unwrap_or(true)
                || a.wireguard_listen != b.wireguard_listen
                || a.wireguard_private_key != b.wireguard_private_key
        }
        _ => true,
    }
}

fn static_address_changed(c: &NetworkConfig, t: &NetworkConfig) -> bool {
    c.virtual_ipv4 != t.virtual_ipv4 || c.network_length != t.network_length
}

// ET 2.7.2 binds new forwards before releasing removed sockets. At the same
// protocol and port a wildcard and a specific address cannot coexist, even
// briefly. Report the restart in the preview instead of failing a hot update.
fn wildcard_rebind(c: &NetworkConfig, t: &NetworkConfig) -> bool {
    if c.port_forwards == t.port_forwards {
        return false;
    }
    let current: HashSet<_> = c
        .port_forwards
        .iter()
        .map(|s| (&s.proto, s.bind_port, s.bind_ip == "0.0.0.0"))
        .collect();
    t.port_forwards
        .iter()
        .any(|s| current.contains(&(&s.proto, s.bind_port, s.bind_ip != "0.0.0.0")))
}

/// Changes outside the ET 2.7.2 patch protocol need an instance restart.
/// A first subnet proxy also starts previously absent runtime components.
fn needs_rebuild(c: &NetworkConfig, t: &NetworkConfig) -> bool {
    // ET 2.7.2's IPv4 patch changes its internal address and advertisements
    // but does not reconfigure an existing Linux TUN. A no-TUN client can apply the address in place.
    (t.no_tun != Some(true) && static_address_changed(c, t))
        || super::reconcile::mtu(c) != super::reconcile::mtu(t)
        || c.latency_first.unwrap_or(false) != t.latency_first.unwrap_or(false)
        || c.enable_magic_dns.unwrap_or(false) != t.enable_magic_dns.unwrap_or(false)
        || c.disable_tcp_hole_punching.unwrap_or(false)
            != t.disable_tcp_hole_punching.unwrap_or(false)
        || c.disable_udp_hole_punching.unwrap_or(false)
            != t.disable_udp_hole_punching.unwrap_or(false)
        || dynamic_ipv4(c) != dynamic_ipv4(t)
        || advanced::needs_rebuild(c, t)
        || crate::managed::changed(c, t)
        || !crate::derp::same_peers(c, t)
        || (c.proxy_cidrs.is_empty() && !t.proxy_cidrs.is_empty())
        || wildcard_rebind(c, t)
        || portal_changed(c, t)
}

fn acl(config: &NetworkConfig) -> Option<&easytier_proto::acl::Acl> {
    config.acl.as_ref().filter(|a| a.acl_v1.is_some())
}

pub(super) fn policy_matches(c: &NetworkConfig, t: &NetworkConfig) -> bool {
    // Preview, deployment and readback must agree about absent ET defaults.
    matches!(patch(c, t), Ok(Some(delta)) if delta == InstanceConfigPatch::default())
}

pub(super) fn patch(c: &NetworkConfig, t: &NetworkConfig) -> Outcome<Option<InstanceConfigPatch>> {
    if needs_rebuild(c, t) {
        return Ok(None);
    }
    let mut delta = InstanceConfigPatch::default();
    advanced::patch(c, t, &mut delta)?;
    if c.hostname != t.hostname {
        delta.hostname = t.hostname.clone();
    }
    if static_address_changed(c, t) {
        delta.ipv4 = Some(Ipv4Inet {
            address: Some(
                t.virtual_ipv4
                    .as_deref()
                    .and_then(|ip| ip.parse::<Ipv4Addr>().ok())
                    .ok_or("无效的节点地址")?
                    .into(),
            ),
            network_length: t.network_length.ok_or("缺少节点前缀")? as u32,
        });
    }
    if c.disable_relay_data.unwrap_or(false) != t.disable_relay_data.unwrap_or(false) {
        delta.disable_relay_data = Some(t.disable_relay_data.unwrap_or(false));
    }
    if acl(c) != acl(t) {
        delta.acl = Some(AclPatch {
            acl: Some(t.acl.clone().unwrap_or_default()),
            ..Default::default()
        });
    }
    if c.proxy_cidrs != t.proxy_cidrs {
        delta.proxy_networks.push(ProxyNetworkPatch {
            action: CLEAR,
            ..Default::default()
        });
        for cidr in &t.proxy_cidrs {
            let (real, mapped_cidr) = read_proxy(cidr)?;
            delta.proxy_networks.push(ProxyNetworkPatch {
                action: ADD,
                cidr: Some(real),
                mapped_cidr,
            });
        }
    }
    if c.port_forwards != t.port_forwards {
        delta.port_forwards.push(PortForwardPatch {
            action: CLEAR,
            cfg: None,
        });
        for s in &t.port_forwards {
            let (bind, dst) = s.socket_addrs().ok_or("服务目标或监听地址无效")?;
            let kind = if s.proto == "tcp" {
                SocketType::Tcp
            } else {
                SocketType::Udp
            };
            delta.port_forwards.push(PortForwardPatch {
                action: ADD,
                cfg: Some(PortForwardConfigPb::new(
                    kind,
                    bind,
                    Some(dst),
                    s.comment.clone(),
                )),
            });
        }
    }
    if let (Some(before), Some(after)) = (&c.vpn_portal_config, &t.vpn_portal_config)
        && before.clients != after.clients
    {
        // Remove before adding, so reassigned addresses are never duplicated.
        for client in &before.clients {
            if !after.clients.contains(client) {
                delta.vpn_portal_clients.push(VpnPortalClientPatch {
                    action: REMOVE,
                    client: Some(VpnPortalClientConfig {
                        name: client.name.clone(),
                        ..Default::default()
                    }),
                });
            }
        }
        for client in &after.clients {
            if !before.clients.contains(client) {
                delta.vpn_portal_clients.push(VpnPortalClientPatch {
                    action: ADD,
                    client: Some(client.clone()),
                });
            }
        }
    }
    Ok(Some(delta))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::policy::{Advanced, Portal, Route, Rule, VpnClient, VpnNetwork, affected};
    use easytier_core::config::{
        api_input::NetworkConfigExt,
        toml::{ConfigLoader, TomlConfig},
    };
    use serde_json::json;

    fn plan(p: &Policy) -> InstancePlan<'_> {
        InstancePlan {
            policy: p,
            node_id: "local",
            hostname: "et-node",
            ip: Ipv4Addr::new(10, 42, 0, 2),
            prefix: 24,
            mtu: 1380,
        }
    }

    // Exercise the actual ET 2.7.2 conversion both immediately and after the
    // configuration has been persisted and read back by a restarted client.
    fn round_trip(c: &NetworkConfig) {
        let cfg = c.gen_config().unwrap();
        let restored = TomlConfig::new_from_str(&cfg.dump()).unwrap();
        for instance in [cfg, restored] {
            let readback = NetworkConfig::new_from_config(instance).unwrap();
            assert!(
                policy_matches(&readback, c),
                "readback differs from the target"
            );
        }
    }

    #[test]
    fn derp_affects_full_members_only_and_preview_uses_normalized_endpoint_sets() {
        let mut plain = Policy::default();
        plain.peers.push("tcp://peer.test:11010".into());
        let mut active = plain.clone();
        active.network_options.derp = Some(
            serde_json::from_value(json!({
                "enabled":true, "endpoints":[
                    {"url":"derp://edge.test","region":"重庆","enabled":true},
                    {"url":"derp://other.test","enabled":false},
                    {"url":"derp://[2001:db8::1]:8443","enabled":true}
                ]
            }))
            .unwrap(),
        );
        let original = plan(&plain);
        let next = plan(&active);
        assert_eq!(next.impact_from(&original).unwrap(), Impact::Rebuild);
        assert_eq!(original.impact_from(&next).unwrap(), Impact::Rebuild);
        let config = compile_instance(&next).unwrap();
        assert_eq!(config.peer_urls.len(), 3);
        assert_eq!(config.peer_urls[0], plain.peers[0]);
        assert!(config.peers.is_empty());
        let mut edits = active.clone();
        let endpoints = &mut edits.network_options.derp.as_mut().unwrap().endpoints;
        endpoints[0].region = Some("华西".into());
        endpoints[0].url = "derp://EDGE.test:443/".into();
        endpoints[1].url = "derp://inactive.test".into();
        endpoints.reverse();
        assert_eq!(plan(&edits).impact_from(&next).unwrap(), Impact::Unchanged);
        edits.network_options.derp.as_mut().unwrap().enabled = false;
        assert_eq!(
            plan(&edits).impact_from(&original).unwrap(),
            Impact::Unchanged
        );
        let grant = crate::managed::Grant {
            expiry_unix: 2_000_000_000,
            allow_relay: false,
            reusable: false,
        };
        edits
            .network_options
            .credentials
            .insert("local".into(), grant.clone());
        active
            .network_options
            .credentials
            .insert("local".into(), grant);
        let credential = plan(&active);
        assert_eq!(
            credential.impact_from(&plan(&edits)).unwrap(),
            Impact::Unchanged
        );
        assert_eq!(
            compile_instance(&credential).unwrap().peer_urls,
            plain.peers
        );
    }

    #[test]
    fn official_et_combined_patch_and_rebuild_boundaries() {
        let mut old = Policy::default();
        old.routes.push(Route {
            node_id: "local".into(),
            cidr: "192.168.10.0/24".into(),
            enabled: true,
            ..Default::default()
        });
        let mut next = old.clone();
        next.routes[0].mapped_cidr = Some("10.50.0.0/24".into());
        next.services.push(crate::policy::Service {
            node_id: "local".into(),
            name: "web".into(),
            protocol: "tcp".into(),
            bind_ip: "127.0.0.1".into(),
            bind_port: 8080,
            target_ip: "10.42.0.3".into(),
            target_port: 80,
            enabled: true,
            ..Default::default()
        });
        let before = compile_instance(&plan(&old)).unwrap();
        let after = compile_instance(&plan(&next)).unwrap();
        assert_eq!(plan(&next).impact_from(&plan(&old)), Ok(Impact::Patch));
        assert_eq!(after.proxy_cidrs, ["192.168.10.0/24->10.50.0.0/24"]);
        assert_eq!(after.network_secret, None);
        assert_eq!(after.disable_encryption, Some(false));
        let delta = patch(&before, &after).unwrap().unwrap();
        assert_eq!(delta.proxy_networks.len(), 2);
        assert_eq!(delta.proxy_networks[0].action, CLEAR);
        assert_eq!(delta.proxy_networks[1].action, ADD);
        assert!(delta.proxy_networks[1].mapped_cidr.is_some());
        assert_eq!(delta.port_forwards.len(), 2);
        assert_eq!(delta.port_forwards[0].action, CLEAR);
        assert_eq!(delta.port_forwards[1].action, ADD);
        round_trip(&after);

        let mut wildcard = next.clone();
        wildcard.services[0].bind_ip = "0.0.0.0".into();
        assert_eq!(
            plan(&wildcard).impact_from(&plan(&next)),
            Ok(Impact::Rebuild)
        );
        assert_eq!(
            plan(&next).impact_from(&plan(&wildcard)),
            Ok(Impact::Rebuild)
        );
    }

    #[test]
    fn service_bindings_round_trip_in_et() {
        let mut p = Policy::default();
        p.services.push(crate::policy::Service {
            name: "dns".into(),
            node_id: "local".into(),
            bind_port: 1053,
            target_ip: "10.42.0.3".into(),
            target_port: 53,
            enabled: true,
            ..Default::default()
        });
        for protocol in ["tcp", "udp"] {
            p.services[0].protocol = protocol.into();
            for bind in ["127.0.0.1", "10.42.0.2", "0.0.0.0", "192.168.1.8"] {
                p.services[0].bind_ip = bind.into();
                let instance = plan(&p);
                let target = compile_instance(&instance).unwrap();
                let forward = &target.port_forwards[0];
                assert_eq!(forward.bind_ip, bind);
                assert_eq!(forward.proto, protocol);
                round_trip(&target);
            }
        }
    }

    #[test]
    fn controller_ipv4_is_always_explicit_even_without_tun() {
        for no_tun in [false, true] {
            let mut policy = Policy::default();
            policy.defaults.advanced.no_tun = Some(no_tun);
            let mut instance = plan(&policy);
            instance.ip = Ipv4Addr::new(10, 42, 23, 18);
            instance.prefix = 21;
            let target = compile_instance(&instance).unwrap();
            assert_eq!(target.dhcp, Some(false));
            assert_eq!(target.dhcp_ipv4_cidr, None);
            assert_eq!(target.virtual_ipv4.as_deref(), Some("10.42.23.18"));
            assert_eq!(target.network_length, Some(21));
            round_trip(&target);
            let mut current = target.clone();
            current.dhcp = None;
            current.dhcp_ipv4_cidr = Some("10.42.16.0/21".into());
            assert_eq!(patch(&current, &target).unwrap(), None);
        }
    }

    #[test]
    fn switching_the_first_credential_changes_identity_in_both_directions() {
        let original = Policy::default();
        let mut delegated = original.clone();
        delegated.network_options.credentials.insert(
            "local".into(),
            crate::managed::Grant {
                expiry_unix: 2_000_000_000,
                allow_relay: false,
                reusable: false,
            },
        );
        let member = plan(&original);
        let guest = plan(&delegated);
        assert_eq!(guest.impact_from(&member).unwrap(), Impact::Rebuild);
        assert_eq!(member.impact_from(&guest).unwrap(), Impact::Rebuild);
        assert_eq!(guest.impact_from(&guest).unwrap(), Impact::Unchanged);
    }

    #[test]
    fn sparse_defaults_inherit_by_field_and_allow_explicit_off() {
        let old = serde_json::to_value(Policy::default()).unwrap();
        assert!(old["defaults"].get("advanced").is_none());
        assert!(old.get("network_options").is_none());
        let mut p: Policy = serde_json::from_value(old).unwrap();
        p.defaults.advanced = serde_json::from_value(json!({
            "socks5_port": 1080, "dev_name":"et0", "multi_thread":true,
            "instance_recv_bps_limit":"128", "relay_network_whitelist":["team-*"],
            "disable_sym_hole_punching":false, "mapped_listeners":["tcp://host.test:8888"]
        }))
        .unwrap();
        let node = json!({"advanced":{
            "socks5_port":0, "multi_thread":false, "instance_recv_bps_limit":"",
            "relay_network_whitelist":[], "listener_urls":[]
        }});
        p.overrides.insert(
            "local".into(),
            serde_json::from_value(node.clone()).unwrap(),
        );
        assert_eq!(serde_json::to_value(&p.overrides["local"]).unwrap(), node);
        let config = compile_instance(&plan(&p)).unwrap();
        assert_eq!(config.dev_name.as_deref(), Some("et0"));
        assert_eq!(config.disable_sym_hole_punching, Some(false));
        assert_eq!(config.multi_thread, Some(false));
        assert_eq!(config.socks5_port, None);
        assert_eq!(config.instance_recv_bps_limit, None);
        assert!(config.relay_network_whitelist.is_empty());
        assert!(config.listener_urls.is_empty());
        assert_eq!(config.mapped_listeners.len(), 1);
        round_trip(&config);
        let mut changed = p.clone();
        changed.listen_port = Some(12121);
        changed.defaults.advanced.socks5_port = Some(2020);
        assert!(!affected(&p, &changed, "local"));
        assert!(affected(&p, &changed, "other"));
        changed.overrides.clear();
        assert!(affected(&p, &changed, "local"));
    }

    #[test]
    fn security_proxy_input_defaults_and_overrides() {
        let mut policy = Policy::default();
        let closed = compile_instance(&plan(&policy)).unwrap();
        assert_eq!(closed.disable_kcp_input, Some(true));
        assert_eq!(closed.disable_quic_input, Some(true));
        let mut legacy = closed.clone();
        legacy.disable_kcp_input = None;
        legacy.disable_quic_input = None;
        assert!(patch(&legacy, &closed).unwrap().is_none());
        policy.defaults.advanced.disable_kcp_input = Some(false);
        assert_eq!(
            compile_instance(&plan(&policy)).unwrap().disable_kcp_input,
            Some(false)
        );
        let node = &mut policy.overrides.entry("local".into()).or_default().advanced;
        node.disable_kcp_input = Some(true);
        node.disable_quic_input = Some(false);
        let target = compile_instance(&plan(&policy)).unwrap();
        assert_eq!(target.disable_kcp_input, Some(true));
        assert_eq!(target.disable_quic_input, Some(false));
        round_trip(&target);
    }

    #[test]
    fn advanced_rebuild_fields_round_trip_without_default_drift() {
        let plain = Policy::default();
        let baseline = plan(&plain);
        let fixed = compile_instance(&baseline).unwrap();
        let mut dynamic = fixed.clone();
        dynamic.dhcp = Some(true);
        assert!(patch(&dynamic, &fixed).unwrap().is_none());
        let mut p = plain.clone();
        p.defaults.advanced = serde_json::from_value(json!({
            "multi_thread":true, "encryption_algorithm":"aes-gcm", "dev_name":"",
            "data_compress_algo":"none","instance_recv_bps_limit":"18446744073709551615",
            "ipv6_public_addr_provider":false,"ipv6_public_addr_auto":false,
            "prefer_peer_relay":false, "enable_manual_routes":false,
            "routes":["10.2.0.0/16"],"dhcp_ipv6_cidr":"fd00::/64"
        }))
        .unwrap();
        assert_eq!(plan(&p).impact_from(&baseline).unwrap(), Impact::Unchanged);
        round_trip(&compile_instance(&plan(&p)).unwrap());
        p.defaults.advanced.socket_mark = Some(0);
        assert_eq!(plan(&p).impact_from(&baseline).unwrap(), Impact::Rebuild);
        for (key, value) in json!({
            "disable_ipv6":false, "enable_exit_node":true,
            "no_tun":true, "use_smoltcp":true, "disable_p2p":true, "relay_all_peer_rpc":true,
            "multi_thread":false, "bind_device":true, "enable_kcp_proxy":true,
            "disable_kcp_input":false, "proxy_forward_by_system":true, "enable_private_mode":false,
            "enable_quic_proxy":true, "disable_quic_input":false, "disable_sym_hole_punching":false,
            "p2p_only":true, "lazy_p2p":true, "need_p2p":true, "disable_upnp":false,
            "enable_udp_broadcast_relay":true, "enable_udp_fec":true, "enable_udp_fec_kcp":true,
            "enable_udp_fec_quic":true, "dhcpv6":true, "dev_name":"et-test",
            "socket_mark":4294967295u32, "listener_urls":["ws://TEST.invalid:80"],
            "data_compress_algo":"lzo", "encryption_algorithm":"chacha20",
            "instance_recv_bps_limit":"18446744073709551614", "socks5_port":1080,
            "relay_network_whitelist":["office-*","branch"]
        })
        .as_object()
        .unwrap()
        {
            p.defaults.advanced = serde_json::from_value(json!({(key):value})).unwrap();
            let next = plan(&p);
            assert_eq!(
                next.impact_from(&baseline).unwrap(),
                Impact::Rebuild,
                "{key}"
            );
            round_trip(&compile_instance(&next).unwrap());
        }
        p.defaults.advanced = serde_json::from_value(json!({
            "dhcpv6":true, "dhcp_ipv6_cidr":"fd00:0001::/64", "data_compress_algo":"zstd"
        }))
        .unwrap();
        let next = compile_instance(&plan(&p)).unwrap();
        assert_eq!(next.dhcp_ipv6_cidr.as_deref(), Some("fd00:1::/64"));
        round_trip(&next);
    }

    #[test]
    fn hot_patch_adds_and_clears_including_empty_manual_routes() {
        let mut p = Policy::default();
        let base = compile_instance(&plan(&p)).unwrap();
        p.defaults.advanced = serde_json::from_value(json!({
            "ipv6_public_addr_auto":true, "ipv6_public_addr_provider":true,
            "ipv6_public_addr_prefix":"2001:db8:6::/64", "prefer_peer_relay":true,
            "mapped_listeners":["wss://EDGE.test:443"], "enable_manual_routes":true,
            "routes":["0.0.0.0/0","10.5.0.0/16"], "exit_nodes":["10.42.0.2","10.42.0.3"]
        }))
        .unwrap();
        let target = compile_instance(&plan(&p)).unwrap();
        round_trip(&target);
        assert_eq!(target.exit_nodes, ["10.42.0.3"]);
        assert_eq!(target.mapped_listeners, ["wss://edge.test/"]);
        let add = patch(&base, &target).unwrap().unwrap();
        assert_eq!(add.enable_manual_routes, Some(true));
        assert_eq!(add.routes.len(), 3);
        assert_eq!(add.exit_nodes.len(), 2);
        assert_eq!(add.mapped_listeners.len(), 2);
        let clear = patch(&target, &base).unwrap().unwrap();
        assert_eq!(clear.prefer_peer_relay, Some(false));
        assert_eq!(clear.ipv6_public_addr_auto, Some(false));
        assert_eq!(clear.ipv6_public_addr_provider, Some(false));
        assert_eq!(clear.ipv6_public_addr_prefix.as_deref(), Some(""));
        assert_eq!(clear.enable_manual_routes, Some(false));
        assert_eq!(clear.routes[0].action, CLEAR);
        assert_eq!(clear.mapped_listeners[0].action, CLEAR);
        assert_eq!(clear.exit_nodes[0].action, CLEAR);
        p.defaults.advanced.routes = Some(vec![]);
        let empty = compile_instance(&plan(&p)).unwrap();
        round_trip(&empty);
        let delta = patch(&target, &empty).unwrap().unwrap();
        assert_eq!(delta.enable_manual_routes, Some(true));
        assert_eq!(delta.routes.len(), 1);
    }

    #[test]
    fn mapped_subnet_uses_advertised_address_in_forward_acl_and_patch() {
        let mut p = Policy::default();
        let empty = compile_instance(&plan(&p)).unwrap();
        p.routes.push(Route {
            node_id: "local".into(),
            cidr: "192.168.1.0/24".into(),
            enabled: true,
            ..Default::default()
        });
        let first = compile_instance(&plan(&p)).unwrap();
        assert!(patch(&empty, &first).unwrap().is_none());
        p.routes[0].mapped_cidr = Some("10.88.1.0/24".into());
        p.firewall.rules.push(Rule {
            id: "block".into(),
            enabled: true,
            sources: vec!["*".into()],
            destinations: vec!["10.88.1.5".into()],
            protocols: vec!["any".into()],
            action: "deny".into(),
            ..Default::default()
        });
        let mapped = compile_instance(&plan(&p)).unwrap();
        assert_eq!(mapped.proxy_cidrs, ["192.168.1.0/24->10.88.1.0/24"]);
        round_trip(&mapped);
        let patch = patch(&first, &mapped).unwrap().unwrap();
        assert_eq!(
            patch.proxy_networks[1].cidr.unwrap().to_string(),
            "192.168.1.0/24"
        );
        assert_eq!(
            patch.proxy_networks[1].mapped_cidr.unwrap().to_string(),
            "10.88.1.0/24"
        );
        let acl = patch.acl.unwrap().acl.unwrap().acl_v1.unwrap();
        let forward = acl.chains.iter().find(|c| c.name == "forward").unwrap();
        assert_eq!(forward.rules.len(), 1);
        // Forward ACL must mirror mapped destinations into real subnet IPs for KCP/QUIC proxy traffic.
        assert_eq!(
            forward.rules[0].destination_ips,
            ["10.88.1.5/32", "192.168.1.5/32"]
        );
        // Supernet rule covering the mapped CIDR mirrors the full real subnet.
        p.firewall.rules.push(Rule {
            id: "supernet".into(),
            enabled: true,
            sources: vec!["*".into()],
            destinations: vec!["10.88.0.0/16".into()],
            protocols: vec!["tcp".into()],
            source_ports: "40000-45000, 65535".into(),
            ports: "443".into(),
            action: "allow".into(),
            ..Default::default()
        });
        let with_super = compile_instance(&plan(&p)).unwrap();
        round_trip(&with_super);
        let super_forward = with_super
            .acl
            .unwrap()
            .acl_v1
            .unwrap()
            .chains
            .into_iter()
            .find(|c| c.name == "forward")
            .unwrap();
        assert_eq!(
            super_forward.rules[1].destination_ips,
            ["10.88.0.0/16", "192.168.1.0/24"]
        );
        assert_eq!(
            super_forward.rules[1].source_ports,
            ["40000-45000", "65535"]
        );
        assert_eq!(super_forward.rules[1].ports, ["443"]);
        p.routes[0].mapped_cidr = Some("10.88.0.0/16".into());
        assert!(compile_instance(&plan(&p)).is_err());
        assert!(read_proxy("10.0.1.0/24->203.0.113.0/24").is_ok());
    }

    fn vpn_policy() -> Policy {
        let mut policy = Policy::default();
        for id in ["local", "other"] {
            policy.vpn.push(Portal {
                id: format!("portal-{id}"),
                node_id: id.into(),
                enabled: true,
                listen_port: 51820,
                ..Default::default()
            });
        }
        policy.vpn_networks.push(VpnNetwork {
            id: "vpn".into(),
            cidr: "10.80.0.0/16".into(),
            enabled: true,
            portal_ids: policy.vpn.iter().map(|v| v.id.clone()).collect(),
            clients: vec![VpnClient {
                id: uuid::Uuid::new_v4().to_string(),
                ip: "10.80.3.255".into(),
                enabled: true,
                portal_id: policy.vpn[0].id.clone(),
                ..Default::default()
            }],
            ..Default::default()
        });
        policy
    }

    #[test]
    fn vpn_devices_switch_gateways_with_patches_to_the_old_and_new_listener() {
        let mut p = vpn_policy();
        let mut invalid = serde_json::to_value(&p).unwrap();
        invalid["vpn"][0]["clients"] = json!([]);
        assert!(serde_json::from_value::<Policy>(invalid).is_err());
        let mut missing = serde_json::to_value(&p).unwrap();
        missing["vpn_networks"][0]["clients"][0]
            .as_object_mut()
            .unwrap()
            .remove("portal_id");
        assert!(serde_json::from_value::<Policy>(missing).is_err());
        let config = compile_instance(&plan(&p)).unwrap();
        let portal = config.vpn_portal_config.as_ref().unwrap();
        assert_eq!(portal.wireguard_listen, "0.0.0.0:51820");
        assert_eq!(portal.clients.len(), 1);
        assert_eq!(portal.clients[0].virtual_ip, "10.80.3.255/16");
        round_trip(&config);
        let mut moved = p.clone();
        moved.vpn_networks[0].clients[0].portal_id = moved.vpn[1].id.clone();
        assert!(affected(&p, &moved, "local"));
        assert!(affected(&p, &moved, "other"));
        assert!(!affected(&p, &moved, "unrelated"));
        let before = plan(&p);
        let after = plan(&moved);
        assert_eq!(after.impact_from(&before).unwrap(), Impact::Patch);
        let change = |a: &InstancePlan<'_>, b: &InstancePlan<'_>| {
            patch(&compile_instance(a).unwrap(), &compile_instance(b).unwrap())
                .unwrap()
                .unwrap()
                .vpn_portal_clients
        };
        let remove = change(&before, &after);
        assert_eq!(remove.len(), 1);
        assert_eq!(remove[0].action, REMOVE);
        let other_before = InstancePlan {
            node_id: "other",
            ..before
        };
        let other_after = InstancePlan {
            node_id: "other",
            ..after
        };
        let add = change(&other_before, &other_after);
        assert_eq!(add.len(), 1);
        assert_eq!(add[0].action, ADD);
        assert_eq!(add[0].client.as_ref().unwrap().virtual_ip, "10.80.3.255/16");
        p.vpn_networks[0].clients[0].enabled = false;
        assert_eq!(p.portal_clients(&p.vpn[0]).count(), 0);
        assert_eq!(p.vpn_clients().count(), 1);
        p.vpn_networks[0].clients[0].enabled = true;
        p.vpn_networks[0].portal_ids.clear();
        assert_eq!(p.portal_clients(&p.vpn[0]).count(), 0);
        p.vpn[0].enabled = false;
        assert_eq!(p.portal_clients(&p.vpn[0]).count(), 0);
    }

    #[test]
    fn independent_vpn_networks_share_one_portal_and_keep_their_own_prefixes() {
        let mut p = vpn_policy();
        let original = compile_instance(&plan(&p)).unwrap();
        let mut second = p.vpn_networks[0].clone();
        second.id = "second".into();
        second.cidr = "10.81.0.4/30".into();
        second.clients[0].id = uuid::Uuid::new_v4().to_string();
        second.clients[0].ip = "10.81.0.6".into();
        p.vpn_networks.push(second);
        let both = compile_instance(&plan(&p)).unwrap();
        round_trip(&both);
        assert_eq!(both.routes, ["10.80.0.0/16", "10.81.0.4/30"]);
        let delta = patch(&original, &both).unwrap().unwrap();
        assert_eq!(delta.vpn_portal_clients.len(), 1);
        assert_eq!(delta.vpn_portal_clients[0].action, ADD);
        let client = delta.vpn_portal_clients[0].client.as_ref().unwrap();
        assert_eq!(client.virtual_ip, "10.81.0.6/30");
        p.vpn_networks[1].enabled = false;
        assert_eq!(compile_instance(&plan(&p)).unwrap(), original);
    }

    #[test]
    fn vpn_capacity_matches_easytier_runtime_validation() {
        use easytier_core::{
            config::{peers::PeerRuntimeSnapshot, runtime::CoreInstanceRuntimeConfig},
            gateway::vpn_portal::{PortalClientConfig, PortalRuntimeConfig, validate_clients},
        };

        // Call the validator used by ET at startup and on live client updates.
        // A /16 keeps the address pool from limiting the 256-device case.
        let mut peer = PeerRuntimeSnapshot::default();
        peer.runtime.network_identity.network_secret = Some(uuid::Uuid::new_v4().to_string());
        let runtime = CoreInstanceRuntimeConfig {
            services: Default::default(),
            peer: peer.into(),
        };
        assert_eq!(MAX_VPN_PORTAL_CLIENTS, 64);
        let mut portal = PortalRuntimeConfig::default();
        for count in [64, 65, 256] {
            for i in portal.clients.len()..count {
                portal.clients.push(PortalClientConfig {
                    name: format!("client-{i}"),
                    virtual_ip: format!("10.80.{}.{}/16", i / 250, i % 250 + 1)
                        .parse()
                        .unwrap(),
                    groups: vec![],
                });
            }
            let result = validate_clients(&portal, &runtime);
            if count == 64 {
                result.unwrap();
            } else {
                assert_eq!(
                    result.unwrap_err().to_string(),
                    "VPN portal supports at most 64 clients"
                );
            }
        }
    }

    #[test]
    fn vpn_pool_prefix_and_portal_capacity_apply_to_the_combined_client_set() {
        let mut p = vpn_policy();
        p.vpn_networks[0].cidr = "10.80.3.4/30".into();
        for invalid in ["10.80.3.3", "10.80.3.4", "10.80.3.7", "10.80.3.8"] {
            p.vpn_networks[0].clients[0].ip = invalid.into();
            assert!(compile_instance(&plan(&p)).is_err());
        }
        p.vpn_networks[0].clients[0].ip = "10.80.3.6".into();
        let config = compile_instance(&plan(&p)).unwrap();
        assert_eq!(
            config.vpn_portal_config.unwrap().clients[0].virtual_ip,
            "10.80.3.6/30"
        );
        let mut p = vpn_policy();
        for last in 1..=63 {
            p.vpn_networks[0].clients.push(VpnClient {
                id: uuid::Uuid::new_v4().to_string(),
                ip: format!("10.80.1.{last}"),
                portal_id: p.vpn[0].id.clone(),
                enabled: true,
                ..Default::default()
            });
        }
        let config = compile_instance(&plan(&p)).unwrap();
        assert_eq!(config.vpn_portal_config.unwrap().clients.len(), 64);
        p.vpn_networks[0].clients.push(VpnClient {
            id: uuid::Uuid::new_v4().to_string(),
            portal_id: p.vpn[0].id.clone(),
            ip: "10.80.1.64".into(),
            enabled: true,
            ..Default::default()
        });
        assert!(compile_instance(&plan(&p)).is_err());
    }

    #[test]
    fn route_ids_and_literal_cidrs_override_as_one_list_without_overriding_the_mode() {
        let mut p = Policy::default();
        p.routes.push(Route {
            id: "remote".into(),
            enabled: true,
            node_id: "other".into(),
            cidr: "10.81.0.0/16".into(),
            mapped_cidr: Some("10.82.0.0/16".into()),
            ..Default::default()
        });
        p.defaults.advanced = serde_json::from_value(json!({
            "enable_manual_routes":true, "routes":["10.90.0.0/16"], "route_ids":["remote"]
        }))
        .unwrap();
        let compile = |p: &Policy| compile_instance(&plan(p)).unwrap();
        let base = compile(&p);
        assert_eq!(base.routes, ["10.90.0.0/16", "10.82.0.0/16"]);
        round_trip(&base);
        for (source, expected) in [
            (json!({"routes":[]}), vec![]),
            (json!({"route_ids":[]}), vec![]),
            (json!({"route_ids":["remote"]}), vec!["10.82.0.0/16"]),
            (json!({"routes":["10.100.0.0/16"]}), vec!["10.100.0.0/16"]),
            (
                json!({"enable_manual_routes":true}),
                vec!["10.90.0.0/16", "10.82.0.0/16"],
            ),
        ] {
            p.overrides.entry("local".into()).or_default().advanced =
                serde_json::from_value(source).unwrap();
            let current = compile(&p);
            assert_eq!(current.enable_manual_routes, Some(true));
            assert_eq!(current.routes, expected);
            round_trip(&current);
        }
        p.overrides
            .get_mut("local")
            .unwrap()
            .advanced
            .enable_manual_routes = Some(false);
        let auto = compile(&p);
        assert_ne!(auto.enable_manual_routes, Some(true));
        assert!(auto.routes.is_empty());
        round_trip(&auto);
        p.overrides.clear();
        p.routes[0].node_id = "local".into();
        assert_eq!(compile(&p).routes, ["10.90.0.0/16"]);
        assert_eq!(p.defaults.advanced.route_ids.unwrap(), ["remote"]);
    }

    #[test]
    fn subnet_exclusions_follow_new_announcements_and_preserve_vpn_routes() {
        let mut p = vpn_policy();
        p.vpn_networks[0].enabled = false;
        p.routes.push(Route {
            id: "skip".into(),
            enabled: true,
            node_id: "remote".into(),
            cidr: "10.81.0.0/16".into(),
            ..Default::default()
        });
        p.defaults.advanced.excluded_route_ids = Some(vec!["skip".into()]);
        let before = compile_instance(&plan(&p)).unwrap();
        assert_eq!(before.enable_manual_routes, Some(true));
        assert!(before.routes.is_empty());
        let baseline = p.clone();
        p.routes.push(Route {
            id: "new".into(),
            enabled: true,
            node_id: "remote".into(),
            cidr: "10.82.0.0/16".into(),
            mapped_cidr: Some("10.83.0.0/16".into()),
            ..Default::default()
        });
        assert!(affected(&baseline, &p, "local"));
        let current = compile_instance(&plan(&p)).unwrap();
        assert_eq!(current.routes, ["10.83.0.0/16"]);
        round_trip(&current);
        p.routes[0].enabled = false;
        assert_ne!(
            compile_instance(&plan(&p)).unwrap().enable_manual_routes,
            Some(true)
        );
        p.routes[0].enabled = true;
        p.vpn_networks[0].enabled = true;
        let with_vpn = compile_instance(&plan(&p)).unwrap();
        assert_eq!(with_vpn.routes, ["10.83.0.0/16", "10.80.0.0/16"]);
        p.defaults.advanced.enable_manual_routes = Some(true);
        p.defaults.advanced.route_ids = Some(vec!["skip".into()]);
        assert_eq!(
            compile_instance(&plan(&p)).unwrap().routes,
            ["10.81.0.0/16", "10.80.0.0/16"]
        );
        for ids in [vec!["missing".into()], vec!["skip".into(), "skip".into()]] {
            p.defaults.advanced.excluded_route_ids = Some(ids);
            assert!(p.resolved_settings(None).is_err());
        }
    }

    #[test]
    fn selected_subnets_follow_mapping_and_pause_with_publication_even_with_vpn() {
        let mut p = vpn_policy();
        p.routes.push(Route {
            id: "selected".into(),
            enabled: true,
            node_id: "other".into(),
            cidr: "10.81.0.0/16".into(),
            ..Default::default()
        });
        let own = &mut p.overrides.entry("local".into()).or_default().advanced;
        own.enable_manual_routes = Some(true);
        own.route_ids = Some(vec!["selected".into()]);
        let baseline = p.clone();
        let before = compile_instance(&plan(&baseline)).unwrap();
        assert_eq!(before.routes, ["10.81.0.0/16", "10.80.0.0/16"]);
        p.routes[0].mapped_cidr = Some("10.82.0.0/16".into());
        assert!(affected(&baseline, &p, "local"));
        let mapped = compile_instance(&plan(&p)).unwrap();
        assert_eq!(mapped.routes, ["10.82.0.0/16", "10.80.0.0/16"]);
        let delta = patch(&before, &mapped).unwrap().unwrap();
        assert_eq!(delta.routes[0].action, CLEAR);
        assert_eq!(delta.routes[1].cidr.unwrap().to_string(), "10.82.0.0/16");
        round_trip(&mapped);
        p.routes[0].enabled = false;
        let paused = compile_instance(&plan(&p)).unwrap();
        assert_eq!(paused.routes, ["10.80.0.0/16"]);
        assert_eq!(paused.enable_manual_routes, Some(true));
        round_trip(&paused);
        p.routes[0].enabled = true;
        assert_eq!(compile_instance(&plan(&p)).unwrap(), mapped);
    }

    #[test]
    fn vpn_return_routes_preserve_manual_selection_or_follow_remote_advertisements() {
        let mut p = vpn_policy();
        p.routes = vec![
            Route {
                enabled: true,
                node_id: "local".into(),
                cidr: "10.81.0.0/16".into(),
                ..Default::default()
            },
            Route {
                enabled: true,
                node_id: "other".into(),
                cidr: "10.82.0.0/16".into(),
                mapped_cidr: Some("10.83.0.0/16".into()),
                ..Default::default()
            },
            Route {
                enabled: false,
                node_id: "other".into(),
                cidr: "10.84.0.0/16".into(),
                ..Default::default()
            },
        ];
        let mut disabled = p.clone();
        disabled.vpn_networks[0].enabled = false;
        let base = compile_instance(&plan(&disabled)).unwrap();
        assert_ne!(base.enable_manual_routes, Some(true));
        assert!(base.routes.is_empty());
        assert_eq!(base.vpn_portal_config.as_ref().unwrap().clients.len(), 0);
        assert!(affected(&disabled, &p, "unrelated"));
        let config = compile_instance(&plan(&p)).unwrap();
        assert_eq!(config.enable_manual_routes, Some(true));
        assert_eq!(config.routes, ["10.83.0.0/16", "10.80.0.0/16"]);
        round_trip(&config);
        let clear = patch(&config, &base).unwrap().unwrap();
        assert_eq!(clear.enable_manual_routes, Some(false));
        assert_eq!(clear.routes[0].action, CLEAR);
        assert_eq!(clear.vpn_portal_clients[0].action, REMOVE);
        let original = p.clone();
        p.routes[1].mapped_cidr = Some("10.85.0.0/16".into());
        assert!(affected(&original, &p, "local"));
        let changed = compile_instance(&plan(&p)).unwrap();
        assert_eq!(changed.routes, ["10.85.0.0/16", "10.80.0.0/16"]);
        p.defaults.advanced.enable_manual_routes = Some(true);
        p.defaults.advanced.routes = Some(vec!["10.86.0.0/16".into(), "10.80.0.0/16".into()]);
        let explicit = compile_instance(&plan(&p)).unwrap();
        assert_eq!(explicit.routes, ["10.86.0.0/16", "10.80.0.0/16"]);
        p.defaults.advanced.routes = Some(vec![]);
        let manual = compile_instance(&plan(&p)).unwrap();
        assert_eq!(manual.routes, ["10.80.0.0/16"]);
        assert_eq!(p.defaults.advanced.routes, Some(vec![]));
        p.vpn_networks[0].enabled = false;
        let restored = compile_instance(&plan(&p)).unwrap();
        assert_eq!(restored.enable_manual_routes, Some(true));
        assert!(restored.routes.is_empty());
    }

    #[test]
    fn generated_return_routes_can_exceed_the_user_supplied_list_limit() {
        let mut p = vpn_policy();
        p.routes = (1..=128)
            .map(|i| Route {
                cidr: format!("10.81.0.{i}/32"),
                node_id: "other".into(),
                enabled: true,
                ..Default::default()
            })
            .collect();
        let config = compile_instance(&plan(&p)).unwrap();
        assert_eq!(config.routes.len(), 129);
        round_trip(&config);
        p.vpn_networks[0].enabled = false;
        let before = compile_instance(&plan(&p)).unwrap();
        let delta = patch(&before, &config).unwrap().unwrap();
        assert_eq!(delta.routes.len(), 130); // CLEAR and 129 ADD actions.
        assert_eq!(delta.routes[1].cidr.unwrap().network_length, 32);
    }

    #[test]
    fn vpn_inbound_uses_literal_addresses_and_moves_with_the_assigned_device() {
        let mut p = vpn_policy();
        p.firewall.rules.push(Rule {
            id: "deny-vpn".into(),
            enabled: true,
            sources: vec!["10.42.0.201".into()],
            destinations: vec!["10.80.0.0/16".into()],
            protocols: vec!["tcp".into()],
            source_ports: "40000-50000".into(),
            ports: "443".into(),
            action: "deny".into(),
            ..Default::default()
        });
        let inbound = |p: &Policy, node_id: &str| {
            compile_instance(&InstancePlan { node_id, ..plan(p) })
                .unwrap()
                .acl
                .unwrap()
                .acl_v1
                .unwrap()
                .chains
                .into_iter()
                .find(|c| c.name == "inbound")
                .unwrap()
                .rules
        };
        let rule = &inbound(&p, "local")[0];
        assert_eq!(rule.destination_ips, ["10.80.0.0/16"]);
        assert_eq!(rule.source_ips, ["10.42.0.201/32"]);
        assert_eq!(rule.source_ports, ["40000-50000"]);
        assert_eq!(rule.ports, ["443"]);
        let decision = |src| {
            firewall::check(&p, "10.42.0.201", "10.80.3.255", "tcp", src, 443)
                .unwrap()
                .0
        };
        assert_eq!(decision(40000), "deny");
        assert_eq!(decision(39999), "allow");

        p.firewall.rules[0].destinations = vec!["10.80.3.255".into()];
        let before = inbound(&p, "local");
        assert_eq!(before[0].destination_ips, ["10.80.3.255/32"]);
        assert!(inbound(&p, "other").is_empty());
        let mut moved = p.clone();
        moved.vpn_networks[0].clients[0].portal_id = moved.vpn[1].id.clone();
        assert!(affected(&p, &moved, "local"));
        assert!(affected(&p, &moved, "other"));
        assert!(!affected(&p, &moved, "unrelated"));
        assert!(inbound(&moved, "local").is_empty());
        assert_eq!(inbound(&moved, "other"), before);
        moved.vpn_networks[0].clients[0].ip = "10.80.3.254".into();
        assert!(inbound(&moved, "other").is_empty());
        assert_eq!(moved.firewall, p.firewall);
    }

    #[test]
    fn firewall_rejects_known_vpn_network_and_device_ids() {
        let mut p = vpn_policy();
        for id in [
            p.vpn_networks[0].id.clone(),
            p.vpn_networks[0].clients[0].id.clone(),
            p.vpn[0].id.clone(),
        ] {
            p.firewall.rules = vec![Rule {
                enabled: true,
                sources: vec!["*".into()],
                destinations: vec![id.clone()],
                protocols: vec!["any".into()],
                action: "deny".into(),
                ..Default::default()
            }];
            assert!(firewall::validate_firewall(&p).is_err());
            assert!(compile_instance(&plan(&p)).is_err());
            p.firewall.rules.clear();
            assert!(firewall::check(&p, "10.42.0.2", &id, "tcp", 40000, 443).is_err());
        }
    }

    #[test]
    fn credential_node_cannot_enable_vpn_portal_and_portal_enabled_none_matches_true() {
        let mut p = Policy::default();
        p.network_options.credentials.insert(
            "local".into(),
            crate::managed::Grant {
                expiry_unix: 2_000_000_000,
                allow_relay: false,
                reusable: false,
            },
        );
        p.vpn.push(crate::policy::Portal {
            id: uuid::Uuid::new_v4().to_string(),
            name: "wg".into(),
            node_id: "local".into(),
            listen_port: 51820,
            enabled: true,
            ..Default::default()
        });
        assert!(compile_instance(&plan(&p)).is_err());
        // Disabling the portal or promoting the node back to full member succeeds.
        p.vpn[0].enabled = false;
        assert!(compile_instance(&plan(&p)).is_ok());
        p.vpn[0].enabled = true;
        p.network_options.credentials.clear();
        let compiled = compile_instance(&plan(&p)).unwrap();
        let mut legacy = compiled.clone();
        legacy.vpn_portal_config.as_mut().unwrap().enabled = None;
        assert!(policy_matches(&legacy, &compiled));
    }

    #[test]
    fn inbound_rules_target_only_the_matching_address_and_keep_both_ports() {
        let mut p = Policy::default();
        p.firewall.rules.push(Rule {
            id: "dns".into(),
            enabled: true,
            sources: vec!["10.42.0.0/24".into()],
            destinations: vec!["10.42.0.10".into()],
            protocols: vec!["udp".into()],
            source_ports: "4096-49151".into(),
            ports: "53, 5050-5055".into(),
            action: "deny".into(),
            ..Default::default()
        });
        let fixed = compile_instance(&plan(&p)).unwrap();
        assert!(
            fixed.acl.unwrap().acl_v1.unwrap().chains[0]
                .rules
                .is_empty()
        );
        let mut instance = plan(&p);
        instance.ip = Ipv4Addr::new(10, 42, 0, 10);
        let matching = compile_instance(&instance).unwrap();
        round_trip(&matching);
        let acl = matching.acl.as_ref().unwrap().acl_v1.as_ref().unwrap();
        let inbound = acl.chains.iter().find(|c| c.name == "inbound").unwrap();
        let rule = &inbound.rules[0];
        assert_eq!(rule.source_ips, ["10.42.0.0/24"]);
        assert_eq!(rule.destination_ips, ["10.42.0.10/32"]);
        assert_eq!(rule.source_ports, ["4096-49151"]);
        assert_eq!(rule.ports, ["53", "5050-5055"]);
        p.firewall.rules[0].source_ports.clear();
        let mut next = plan(&p);
        next.ip = Ipv4Addr::new(10, 42, 0, 10);
        let target = compile_instance(&next).unwrap();
        let delta = patch(&matching, &target).unwrap().unwrap();
        assert_eq!(delta.acl.unwrap().acl, target.acl);
    }

    #[test]
    fn firewall_objects_ranges_and_multi_protocol_round_trip_in_et() {
        let mut p = Policy::default();
        p.firewall.default_action = "deny".into();
        p.firewall.objects = vec![
            crate::policy::AddressObject {
                id: "obj-lan".into(),
                name: "LAN".into(),
                entries: vec!["192.168.2.10-192.168.2.20".into()],
                children: vec![],
            },
            crate::policy::AddressObject {
                id: "obj-group".into(),
                name: "Devices".into(),
                entries: vec!["10.42.0.10".into()],
                children: vec!["obj-lan".into()],
            },
        ];
        p.firewall.rules.push(Rule {
            id: "dns".into(),
            name: "DNS".into(),
            enabled: true,
            sources: vec!["object:obj-group".into()],
            destinations: vec!["10.42.0.2".into()],
            protocols: vec!["udp".into(), "tcp".into()],
            ports: "53".into(),
            action: "allow".into(),
            ..Default::default()
        });
        let compiled = compile_instance(&plan(&p)).unwrap();
        round_trip(&compiled);
        let inbound = &compiled
            .acl
            .as_ref()
            .unwrap()
            .acl_v1
            .as_ref()
            .unwrap()
            .chains[0];
        assert_eq!(inbound.rules.len(), 2);
        assert_eq!(inbound.rules[0].name, "dns:tcp");
        assert_eq!(inbound.rules[1].name, "dns:udp");
        // Reordering protocols produces zero wire diff.
        let mut reordered = p.clone();
        reordered.firewall.rules[0].protocols = vec!["tcp".into(), "udp".into()];
        assert_eq!(
            plan(&reordered).impact_from(&plan(&p)).unwrap(),
            Impact::Unchanged
        );
        // Editing the referenced object patches the affected node's ACL.
        let mut expanded = p.clone();
        expanded.firewall.objects[0]
            .entries
            .push("192.168.2.21".into());
        assert_eq!(
            plan(&expanded).impact_from(&plan(&p)).unwrap(),
            Impact::Patch
        );
    }

    #[test]
    fn exit_gateway_enforces_external_destinations_without_announcing_a_default_route() {
        let mut p = Policy::default();
        p.firewall.rules.push(Rule {
            id: "external".into(),
            enabled: true,
            sources: vec!["*".into()],
            destinations: vec!["203.0.113.0/24".into()],
            protocols: vec!["any".into()],
            action: "deny".into(),
            ..Default::default()
        });
        for enabled in [true, false] {
            p.defaults.advanced.enable_exit_node = Some(enabled);
            let config = compile_instance(&plan(&p)).unwrap();
            assert!(config.proxy_cidrs.is_empty());
            assert!(config.routes.is_empty());
            let chains = config.acl.unwrap().acl_v1.unwrap().chains;
            let forward = chains.iter().find(|c| c.name == "forward").unwrap();
            assert_eq!(forward.rules.len(), usize::from(enabled));
            if enabled {
                assert_eq!(forward.rules[0].destination_ips, ["203.0.113.0/24"]);
            }
            assert!(
                chains
                    .iter()
                    .find(|c| c.name == "inbound")
                    .unwrap()
                    .rules
                    .is_empty()
            );
        }
    }

    #[test]
    fn mapped_listeners_use_official_url_conversion_and_patch_semantics() {
        use easytier_proto::api::config::patch_vec;
        let mut p = Policy::default();
        let base = compile_instance(&plan(&p)).unwrap();
        p.defaults.advanced.mapped_listeners = Some(
            [
                "tcp://edge.test:11010",
                "udp://[2001:db8::1]:11010",
                "ws://EDGE.test:80",
                "wss://EDGE.test:443",
                "wg://edge.test",
                "quic://edge.test:12002",
                "faketcp://edge.test:11013",
            ]
            .into_iter()
            .map(String::from)
            .collect(),
        );
        let target = compile_instance(&plan(&p)).unwrap();
        round_trip(&target);
        let host = base.gen_config().unwrap();
        for (before, after) in [(&base, &target), (&target, &base)] {
            let delta = patch(before, after).unwrap().unwrap();
            let mut listeners = host.get_mapped_listeners();
            patch_vec(
                &mut listeners,
                delta.mapped_listeners.into_iter().map(Into::into).collect(),
            );
            host.set_mapped_listeners((!listeners.is_empty()).then_some(listeners));
            let stored = NetworkConfig::new_from_config(&host).unwrap();
            assert!(policy_matches(&stored, after));
            assert_eq!(stored.listener_urls, base.listener_urls);
        }
    }

    #[test]
    fn advanced_field_limits_and_algorithm_names_are_strict() {
        let names = (0..128).map(|i| format!("site-{i}")).collect::<Vec<_>>();
        let url = format!("tcp://{}:80", "a".repeat(251));
        assert_eq!(url.len(), 260);
        let mut fields = Advanced {
            listener_urls: Some(vec![url]),
            relay_network_whitelist: Some(names),
            dev_name: Some("a".repeat(64)),
            ..Default::default()
        };
        assert!(fields.validate().is_ok());
        fields
            .relay_network_whitelist
            .as_mut()
            .unwrap()
            .push("last".into());
        assert!(fields.validate().is_err());
        for algorithm in ["aes-gcm", "aes-256-gcm", "chacha20"] {
            let value = json!({"encryption_algorithm":algorithm});
            assert!(
                serde_json::from_value::<Advanced>(value)
                    .unwrap()
                    .validate()
                    .is_ok()
            );
        }
        for bad in [
            json!({"encryption_algorithm":"xor"}),
            json!({"dev_name":"a".repeat(65)}),
            json!({"relay_network_whitelist":["a".repeat(129)]}),
            json!({"mapped_listeners":[format!("tcp://{}:80","a".repeat(252))]}),
            json!({"encryption_algorithm":"AES-GCM"}),
            json!({"encryption_algorithm":"openssl-aes-gcm"}),
            json!({"data_compress_algo":"Zstd"}),
        ] {
            assert!(
                serde_json::from_value::<Advanced>(bad)
                    .unwrap()
                    .validate()
                    .is_err()
            );
        }
    }

    #[test]
    fn validation_rejects_invalid_values_and_preserves_isolation() {
        for bad in [
            json!({"listener_urls":["tcp://user@host:1234"]}),
            json!({"mapped_listeners":["file:///etc/hosts"]}),
            json!({"routes":["10.42.0.5/24"]}),
            json!({"exit_nodes":["127.0.0.1"]}),
            json!({"relay_network_whitelist":["site a"]}),
            json!({"relay_network_whitelist":["*","office-*"]}),
            json!({"dev_name":"../test"}),
            json!({"instance_recv_bps_limit":"18446744073709551616"}),
            json!({"encryption_algorithm":"unsupported"}),
            json!({"data_compress_algo":"gzip"}),
            json!({"ipv6_public_addr_prefix":"fe80::/64"}),
            json!({"dhcp_ipv6_cidr":"fd00::/127"}),
        ] {
            assert!(
                serde_json::from_value::<Advanced>(bad)
                    .unwrap()
                    .validate()
                    .is_err()
            );
        }
        assert!(serde_json::from_value::<Advanced>(json!({"unknown":true})).is_err());
        for external in [
            json!({"no_tun":false}),
            json!({"disable_upnp":false}),
            json!({"disable_p2p":false}),
            json!({"listener_urls":["tcp://0.0.0.0:2000"]}),
            json!({"socks5_port":1080}),
            json!({"ipv6_public_addr_provider":true}),
            json!({"ipv6_public_addr_prefix":"2001:db8:42::/64"}),
            json!({"enable_exit_node":true}),
            json!({"enable_manual_routes":true}),
            json!({"disable_sym_hole_punching":false}),
        ] {
            let options = serde_json::from_value::<Advanced>(external).unwrap();
            assert!(options.validate().is_ok());
        }
    }
}
