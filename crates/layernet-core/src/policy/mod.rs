//! Stored policy, inheritance and resource ownership, independent of ET's RPC types.
mod advanced;
mod dependencies;
mod network;
mod resources;

pub use advanced::Advanced;
pub use dependencies::affected;
pub use network::*;
pub use resources::*;

use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    net::Ipv4Addr,
};

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Policy {
    pub defaults: Settings,
    #[serde(default, skip_serializing_if = "NetworkOptions::is_empty")]
    pub network_options: NetworkOptions,
    pub overrides: BTreeMap<String, Overrides>,
    pub peers: Vec<String>,
    /// Bootstrap URL -> member ID. Unbound URLs are external seeds.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub peer_owners: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub listen_port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ipv4_pool: Option<AddressPool>,
    pub routes: Vec<Route>,
    pub services: Vec<Service>,
    pub firewall: Firewall,
    pub vpn: Vec<Portal>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub vpn_networks: Vec<VpnNetwork>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Settings {
    pub latency_first: bool,
    pub magic_dns: bool,
    pub relay: bool,
    pub udp_punch: bool,
    pub tcp_punch: bool,
    #[serde(default, skip_serializing_if = "Advanced::is_empty")]
    pub advanced: Advanced,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Overrides {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latency_first: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub magic_dns: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relay: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub udp_punch: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tcp_punch: Option<bool>,
    #[serde(default, skip_serializing_if = "Advanced::is_empty")]
    pub advanced: Advanced,
}

impl Settings {
    pub fn effective(&self, overrides: Option<&Overrides>) -> Settings {
        let Some(o) = overrides else {
            return self.clone();
        };
        Settings {
            latency_first: o.latency_first.unwrap_or(self.latency_first),
            magic_dns: o.magic_dns.unwrap_or(self.magic_dns),
            relay: o.relay.unwrap_or(self.relay),
            udp_punch: o.udp_punch.unwrap_or(self.udp_punch),
            tcp_punch: o.tcp_punch.unwrap_or(self.tcp_punch),
            advanced: self.advanced.effective(&o.advanced),
        }
    }
}

impl Policy {
    /// Resolve LayerNet route references on a copy. Never write
    /// generated CIDRs back into the policy or its historical snapshots.
    pub fn resolved_settings(&self, node: Option<&str>) -> Result<Settings, &'static str> {
        let own = node.and_then(|id| self.overrides.get(id));
        let mut settings = self.defaults.effective(own);
        let advanced = &mut settings.advanced;
        if let Some(ids) = advanced
            .excluded_route_ids
            .as_ref()
            .filter(|v| !v.is_empty())
        {
            let mut pending: HashSet<_> = ids.iter().collect();
            if ids.len() > 128 || pending.len() != ids.len() {
                return Err("排除的子网路由最多 128 项且不能重复");
            }
            for route in &self.routes {
                if pending.remove(&route.id)
                    && node == Some(&route.node_id)
                    && own.is_some_and(|o| o.advanced.excluded_route_ids.is_some())
                {
                    return Err("不能显式排除本节点发布的子网路由");
                }
            }
            if !pending.is_empty() {
                return Err("接收策略排除了本网络中不存在的子网路由");
            }
        }
        let Some(ids) = advanced.route_ids.take().filter(|ids| !ids.is_empty()) else {
            return Ok(settings);
        };
        let extras = advanced.routes.get_or_insert_default();
        if ids.len() + extras.len() > 128 {
            return Err("指定接收的子网路由和额外网段合计最多 128 项");
        }
        let mut pending: HashSet<_> = ids.iter().collect();
        if pending.len() != ids.len() {
            return Err("指定接收的子网路由不能重复");
        }
        let first = extras.len();
        for route in &self.routes {
            if !pending.remove(&route.id) {
                continue;
            }
            if node == Some(&route.node_id) {
                if own.is_some_and(|o| o.advanced.route_ids.is_some()) {
                    return Err("不能指定接收本节点发布的子网路由");
                }
                continue;
            }
            if route.enabled {
                extras.push(route.advertised().to_owned());
            }
        }
        if !pending.is_empty() {
            return Err("接收策略引用了本网络中不存在的子网路由");
        }
        // Selection order has no routing semantics. Preserve the original
        // order of raw CIDRs, but avoid a patch when the ID order changes.
        extras[first..].sort_unstable();
        Ok(settings)
    }

    /// Keep preview, import and ET configuration generation on the same rules.
    /// The overlay subnet is reserved even when TUN is off.
    pub fn service_addresses(
        &self,
        s: &Service,
        node_ip: Ipv4Addr,
        prefix: u8,
    ) -> Result<(Ipv4Addr, Ipv4Addr), &'static str> {
        if s.bind_port == 0 || s.target_port == 0 || !matches!(s.protocol.as_str(), "tcp" | "udp") {
            return Err("服务只支持 TCP / UDP 和 1–65535 端口");
        }
        let bind = s
            .bind_ip
            .parse::<Ipv4Addr>()
            .map_err(|_| "监听地址必须是 IPv4 地址")?;
        if !bind.is_unspecified() && !(1..=223).contains(&bind.octets()[0]) {
            return Err("服务监听地址必须是 0.0.0.0 或有效的单播 IPv4 地址");
        }
        let (first, last) = crate::ipv4_bounds(node_ip, prefix)?;
        let network = first..=last;
        if network.contains(&bind) && bind != node_ip {
            return Err("虚拟网段内只能监听本节点的虚拟 IP");
        }
        let dst = s
            .target_ip
            .parse::<Ipv4Addr>()
            .map_err(|_| "目标必须是 IPv4 地址")?;
        if !crate::is_private_or_shared(dst) {
            return Err("服务目标须为私有 IPv4 地址或 100.64.0.0/10 内的地址");
        }
        if s.enabled {
            if bind == node_ip
                && self
                    .defaults
                    .effective(self.overrides.get(&s.node_id))
                    .advanced
                    .no_tun
                    == Some(true)
            {
                return Err("请先停用绑定本节点虚拟 IP 的服务，再关闭 TUN");
            }
            if s.bind_port == s.target_port
                && (bind == dst || (bind.is_unspecified() && dst == node_ip))
            {
                return Err("服务不能指向自身监听地址");
            }
        }
        Ok((bind, dst))
    }

    /// A gateway shares its ET listener across all associated VPN networks.
    pub fn portal_clients<'a>(
        &'a self,
        portal: &'a Portal,
    ) -> impl Iterator<Item = (&'a VpnClient, &'a VpnNetwork)> {
        self.vpn_networks
            .iter()
            .filter(move |n| portal.enabled && n.enabled && n.portal_ids.contains(&portal.id))
            .flat_map(move |n| {
                n.clients
                    .iter()
                    .filter(move |c| c.enabled && c.portal_id == portal.id)
                    .map(move |c| (c, n))
            })
    }

    pub fn vpn_clients(&self) -> impl Iterator<Item = &VpnClient> {
        self.vpn_networks.iter().flat_map(|n| &n.clients)
    }

    pub(super) fn vpn_assignments<'a>(
        &'a self,
        node_id: &'a str,
    ) -> impl Iterator<Item = (&'a str, &'a str, &'a str)> {
        self.vpn
            .iter()
            .filter(move |p| p.node_id == node_id)
            .flat_map(|p| self.portal_clients(p))
            .map(|(c, n)| (c.id.as_str(), c.ip.as_str(), n.cidr.as_str()))
    }

    pub fn vpn_routes(&self) -> impl Iterator<Item = &str> {
        self.vpn_networks
            .iter()
            .filter(|n| n.enabled)
            .map(|n| n.cidr.as_str())
    }

    pub fn peers_for<'a>(&'a self, id: &'a str) -> impl Iterator<Item = &'a String> {
        self.peers
            .iter()
            .filter(move |url| self.peer_owners.get(*url).is_none_or(|owner| owner != id))
    }
}
