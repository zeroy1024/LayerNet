//! ET projection is shared by previews and authenticated publication.
//! Never attach runtime identities while comparing public plans.
mod patch;
mod routing;
#[cfg(test)]
mod tests;
mod vpn;

use crate::{Desired, advanced, firewall};
use easytier_proto::{
    api::{
        config::InstanceConfigPatch,
        manage::{NetworkConfig, NetworkingMethod, PortForwardConfig},
    },
    common::Url,
};
use layernet_core::engine::{Impact, InstancePlan};
pub(crate) use patch::{dynamic_ipv4, isolated, mtu, patch, policy_matches};
type Outcome<T> = Result<T, &'static str>;

pub fn impact(next: &InstancePlan<'_>, old: &InstancePlan<'_>) -> Outcome<Impact> {
    let current = compile_instance(old)?;
    let target = compile_instance(next)?;
    // The secret-free preview omits both the network identity and node
    // key. Switching between a full member and a grant replaces both.
    if next.changes_identity(old) {
        return Ok(Impact::Rebuild);
    }
    Ok(match patch(&current, &target)? {
        None => Impact::Rebuild,
        Some(delta) if delta == InstanceConfigPatch::default() => Impact::Unchanged,
        Some(_) => Impact::Patch,
    })
}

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
    advanced::apply(&settings.advanced, &mut config, Some(d.ip))?;
    routing::apply_managed_routes(
        d,
        &mut config,
        settings
            .advanced
            .excluded_route_ids
            .as_deref()
            .unwrap_or_default(),
    )?;
    crate::managed::apply(d, &mut config)?;
    let forward_routes = routing::proxies(d, &mut config)?;
    for s in p.services_on(id) {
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
    vpn::apply(d, &mut config)?;
    Ok(config)
}
