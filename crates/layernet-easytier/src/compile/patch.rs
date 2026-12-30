//! Interpret sparse ET readbacks and decide whether the running instance can be patched.
use super::{NetworkConfig, Outcome, advanced, routing::read_proxy};
use easytier_proto::{
    api::{
        config::{
            AclPatch, ConfigPatchAction, InstanceConfigPatch, PortForwardPatch, ProxyNetworkPatch,
            VpnPortalClientPatch,
        },
        manage::VpnPortalClientConfig,
    },
    common::{Flags, Ipv4Inet, PortForwardConfigPb, SocketType},
};
use std::{
    collections::HashSet,
    net::{Ipv4Addr, SocketAddr},
};

pub(super) const ADD: i32 = ConfigPatchAction::Add as i32;
pub(super) const CLEAR: i32 = ConfigPatchAction::Clear as i32;
pub(super) const REMOVE: i32 = ConfigPatchAction::Remove as i32;

pub(crate) fn mtu(config: &NetworkConfig) -> Option<u32> {
    match config.mtu {
        Some(v) => u32::try_from(v).ok(),
        None => Some(Flags::defaults().mtu),
    }
}

// Reject a running ET configuration that can select its own IPv4 address.
pub(crate) fn dynamic_ipv4(c: &NetworkConfig) -> bool {
    c.dhcp.unwrap_or(c.dhcp_ipv4_cidr.is_some())
}

pub(crate) fn isolated(config: &NetworkConfig) -> bool {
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
                    .is_ok_and(|ip| layernet_core::is_private_or_shared(ip) || ip.is_loopback())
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
        || mtu(c) != mtu(t)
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

pub(crate) fn policy_matches(c: &NetworkConfig, t: &NetworkConfig) -> bool {
    // Preview, deployment and readback must agree about absent ET defaults.
    matches!(patch(c, t), Ok(Some(delta)) if delta == InstanceConfigPatch::default())
}

pub(crate) fn patch(c: &NetworkConfig, t: &NetworkConfig) -> Outcome<Option<InstanceConfigPatch>> {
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
