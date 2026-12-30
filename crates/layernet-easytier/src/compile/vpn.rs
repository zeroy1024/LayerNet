use super::{InstancePlan, NetworkConfig, Outcome, advanced};
use crate::policy::MAX_VPN_PORTAL_CLIENTS;
use easytier_proto::api::manage::{VpnPortalClientConfig, VpnPortalConfig};
use layernet_core::{ipv4_bounds, is_private_or_shared};
use std::{collections::HashSet, net::Ipv4Addr};

pub(super) fn vpn_subnet(cidr: &str) -> Outcome<(Ipv4Addr, u8)> {
    let network = advanced::ipv4_network(cidr)?;
    let ip = Ipv4Addr::from(network.address.ok_or("缺少 VPN 网络地址")?);
    if !is_private_or_shared(ip) || !(16..=30).contains(&network.network_length) {
        return Err("VPN 网络须使用私有 IPv4 地址段或 100.64.0.0/10 内的 /16 至 /30 子网");
    }
    Ok((ip, network.network_length as u8))
}

pub(super) fn apply(d: &InstancePlan<'_>, config: &mut NetworkConfig) -> Outcome<()> {
    let p = d.policy;
    let id = d.node_id;
    for v in p.portals_on(id) {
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
    Ok(())
}
