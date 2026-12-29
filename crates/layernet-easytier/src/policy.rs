//! Public policy DTOs, kept independent from the upstream Protobuf types.
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    net::Ipv4Addr,
};

pub use crate::{
    advanced::Advanced,
    derp::{Derp, DerpEndpoint, normalize_derp_url, validate_derp_identity},
    managed::NetworkOptions,
};
pub use easytier_core::connectivity::protocol::protocol_default_port;
pub use easytier_core::gateway::vpn_portal::MAX_VPN_PORTAL_CLIENTS;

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

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Route {
    pub id: String,
    pub name: String,
    pub node_id: String,
    pub cidr: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mapped_cidr: Option<String>,
    pub enabled: bool,
}

impl Route {
    pub fn advertised(&self) -> &str {
        self.mapped_cidr.as_deref().unwrap_or(&self.cidr)
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Service {
    pub id: String,
    pub name: String,
    pub node_id: String,
    pub bind_ip: String,
    pub bind_port: u16,
    pub target_ip: String,
    pub target_port: u16,
    pub protocol: String,
    pub enabled: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AddressObject {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub entries: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub children: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Firewall {
    pub default_action: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub objects: Vec<AddressObject>,
    pub rules: Vec<Rule>,
}

impl Default for Firewall {
    fn default() -> Self {
        Self {
            default_action: "allow".to_owned(),
            objects: vec![],
            rules: vec![],
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Rule {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub sources: Vec<String>,
    pub destinations: Vec<String>,
    pub protocols: Vec<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub source_ports: String,
    pub ports: String,
    pub action: String,
}

impl<'de> Deserialize<'de> for Rule {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct RawRule {
            id: String,
            name: String,
            enabled: bool,
            sources: Vec<String>,
            destinations: Vec<String>,
            protocol: Option<String>,
            protocols: Option<Vec<String>>,
            #[serde(default)]
            source_ports: String,
            ports: String,
            action: String,
        }
        let raw = RawRule::deserialize(deserializer)?;
        let protocols = match (raw.protocol, raw.protocols) {
            (None, Some(list)) => list,
            (Some(single), None) => vec![single],
            (Some(_), Some(_)) => {
                return Err(serde::de::Error::custom(
                    "protocol 与 protocols 不能同时提供",
                ));
            }
            (None, None) => return Err(serde::de::Error::missing_field("protocols")),
        };
        Ok(Self {
            id: raw.id,
            name: raw.name,
            enabled: raw.enabled,
            sources: raw.sources,
            destinations: raw.destinations,
            protocols,
            source_ports: raw.source_ports,
            ports: raw.ports,
            action: raw.action,
        })
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Portal {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub endpoint: Option<String>,
    pub id: String,
    pub name: String,
    pub node_id: String,
    pub listen_port: u16,
    pub enabled: bool,
    pub clients: Vec<VpnClient>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VpnNetwork {
    pub id: String,
    pub name: String,
    pub cidr: String,
    pub enabled: bool,
    pub portal_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub allowed_ips: Vec<String>,
    pub clients: Vec<VpnClient>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VpnClient {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub allowed_ips: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub portal_id: Option<String>,
    pub id: String,
    pub name: String,
    pub ip: String,
    pub enabled: bool,
}

impl Policy {
    /// Resolve LayerNet route references on a copy for ET 2.7.2. Never write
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
    /// The overlay subnet is reserved even when TUN is off or a lease changes.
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
        let (first, last) = crate::compile::dhcp_bounds(node_ip, prefix)?;
        let network = first..=last;
        if network.contains(&bind) && bind != node_ip {
            return Err("虚拟网段内只能监听本节点的虚拟 IP");
        }
        let dst = s
            .target_ip
            .parse::<Ipv4Addr>()
            .map_err(|_| "目标必须是 IPv4 地址")?;
        if !dst.is_private() {
            return Err("服务目标必须是私有 IPv4 地址");
        }
        if s.enabled {
            if self.network_options.client_dhcp && (bind == node_ip || network.contains(&dst)) {
                return Err("客户端 DHCP 下不能使用依赖固定虚拟 IP 的端口转发，请先停用相关服务");
            }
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

    /// The single ET listener on a gateway serves legacy and independent clients.
    pub fn portal_clients<'a>(
        &'a self,
        portal: &'a Portal,
    ) -> impl Iterator<Item = (&'a VpnClient, Option<&'a VpnNetwork>)> {
        let legacy = portal
            .clients
            .iter()
            .filter(move |c| portal.enabled && c.enabled && c.portal_id.is_none())
            .map(|c| (c, None));
        let assigned = self
            .vpn_networks
            .iter()
            .filter(move |n| portal.enabled && n.enabled && n.portal_ids.contains(&portal.id))
            .flat_map(move |n| {
                n.clients
                    .iter()
                    .filter(move |c| c.enabled && c.portal_id.as_ref() == Some(&portal.id))
                    .map(move |c| (c, Some(n)))
            });
        legacy.chain(assigned)
    }

    /// Include disabled devices when reserving addresses.
    pub fn vpn_clients(&self) -> impl Iterator<Item = &VpnClient> {
        self.vpn
            .iter()
            .flat_map(|p| &p.clients)
            .chain(self.vpn_networks.iter().flat_map(|n| &n.clients))
    }

    fn vpn_assignments<'a>(
        &'a self,
        node_id: &'a str,
    ) -> impl Iterator<Item = (&'a str, &'a str, Option<&'a str>)> {
        self.vpn
            .iter()
            .filter(move |p| p.node_id == node_id)
            .flat_map(|p| self.portal_clients(p))
            .map(|(c, n)| (c.id.as_str(), c.ip.as_str(), n.map(|n| n.cidr.as_str())))
    }

    pub(super) fn vpn_routes(&self) -> impl Iterator<Item = &str> {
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

/// Candidate nodes for a policy-only deployment. Exact wire differences are
/// checked against the client's live readback before any write RPC.
pub fn affected(old: &Policy, new: &Policy, node_id: &str) -> bool {
    let old_settings = old.defaults.effective(old.overrides.get(node_id));
    let new_settings = new.defaults.effective(new.overrides.get(node_id));
    // A receiver's wire config may change without changing its settings:
    // resolve selected routes again, or derive the automatic list for VPN.
    let follows_routes = if new_settings.advanced.enable_manual_routes == Some(true) {
        new_settings
            .advanced
            .route_ids
            .as_ref()
            .is_some_and(|v| !v.is_empty())
    } else {
        new.vpn_routes().next().is_some()
            || new_settings
                .advanced
                .excluded_route_ids
                .as_ref()
                .is_some_and(|ids| !ids.is_empty())
    };
    old_settings != new_settings
        || old.network_options != new.network_options
        || ((follows_routes || !new.network_options.credentials.is_empty())
            && old.routes != new.routes)
        || old.peers_for(node_id).ne(new.peers_for(node_id))
        || (new_settings.advanced.listener_urls.is_none() && old.listen_port != new.listen_port)
        || old.firewall != new.firewall
        || old
            .routes
            .iter()
            .filter(|r| r.node_id == node_id && r.enabled)
            .ne(new
                .routes
                .iter()
                .filter(|r| r.node_id == node_id && r.enabled))
        || old
            .services
            .iter()
            .filter(|r| r.node_id == node_id && r.enabled)
            .ne(new
                .services
                .iter()
                .filter(|r| r.node_id == node_id && r.enabled))
        || old
            .vpn
            .iter()
            .filter(|r| r.node_id == node_id && r.enabled)
            .ne(new.vpn.iter().filter(|r| r.node_id == node_id && r.enabled))
        // A device move changes only its gateways' clients and inbound ACLs.
        // A change to the advertised VPN networks changes all return routes.
        || (old.vpn_networks != new.vpn_networks
            && (old.vpn_routes().ne(new.vpn_routes())
                || old.vpn_assignments(node_id).ne(new.vpn_assignments(node_id))))
}

pub use crate::compile::{Impact, InstancePlan};
pub use crate::firewall::{check, check_from, validate_firewall};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AddressPool {
    pub automatic: bool,
    pub start: String,
    pub end: String,
}
