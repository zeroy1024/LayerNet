//! Network defaults and node overrides use the same sparse field set. Keep
//! absence distinct from false, zero and empty collections all the way to ET.
use std::{
    collections::HashSet,
    net::{IpAddr, Ipv4Addr},
};

use easytier_core::{
    config::{DhcpConfig, EncryptionAlgorithm},
    connectivity::protocol::protocol_default_port,
    peers::public_ipv6::is_global_routable_public_ipv6_prefix,
};
use easytier_proto::{
    api::{
        config::{ConfigPatchAction, ExitNodePatch, InstanceConfigPatch, RoutePatch, UrlPatch},
        manage::NetworkConfig,
    },
    common::{CompressionAlgoPb, Ipv4Inet},
};
use serde::{Deserialize, Serialize};

type Outcome<T> = Result<T, &'static str>;

// Declare each field once so adding a switch cannot silently omit inheritance,
// compilation or comparison. Defaults here describe ET's sparse readback. The
// LayerNet-specific defaults live in compile.rs.
macro_rules! advanced_fields {
    (switches { $($switch:ident: $default:literal,)* }
     fields { $($field:ident: $ty:ty,)* }) => {
        #[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
        #[serde(deny_unknown_fields)]
        pub struct Advanced {
            $(#[serde(skip_serializing_if = "Option::is_none")]
            pub $switch: Option<bool>,)*
            $(#[serde(skip_serializing_if = "Option::is_none")]
            pub $field: Option<$ty>,)*
        }
        impl Advanced {
            pub(super) fn effective(&self, overrides: &Self) -> Self {
                let mut effective = Self {
                    $($switch: overrides.$switch.or(self.$switch),)*
                    $($field: overrides.$field.as_ref().or(self.$field.as_ref()).cloned(),)*
                };
                // IDs and literal CIDRs are two halves of a single selection.
                // Overriding either list replaces both inherited lists.
                if overrides.route_ids.is_some() && overrides.routes.is_none() {
                    effective.routes = None;
                }
                if overrides.routes.is_some() && overrides.route_ids.is_none() {
                    effective.route_ids = None;
                }
                effective
            }

            fn apply_switches(&self, c: &mut NetworkConfig) {
                $(c.$switch = self.$switch.or(c.$switch);)*
            }
        }

        fn switches_changed(c: &NetworkConfig, t: &NetworkConfig) -> bool {
            $(c.$switch.unwrap_or($default) != t.$switch.unwrap_or($default))||*
        }
    };
}

advanced_fields! {
    switches {
        disable_ipv6: false,
        enable_exit_node: false,
        no_tun: false,
        use_smoltcp: false,
        disable_p2p: false,
        relay_all_peer_rpc: false,
        multi_thread: true,
        bind_device: true,
        enable_kcp_proxy: false,
        disable_kcp_input: false,
        proxy_forward_by_system: false,
        enable_private_mode: false,
        enable_quic_proxy: false,
        disable_quic_input: false,
        disable_sym_hole_punching: false,
        p2p_only: false,
        lazy_p2p: false,
        need_p2p: false,
        disable_upnp: false,
        enable_udp_broadcast_relay: false,
        enable_udp_fec: false,
        enable_udp_fec_kcp: false,
        enable_udp_fec_quic: false,
        dhcpv6: false,
    }
    fields {
        prefer_peer_relay: bool,
        ipv6_public_addr_provider: bool,
        ipv6_public_addr_auto: bool,
        ipv6_public_addr_prefix: String,
        dhcp_ipv6_cidr: String,
        dev_name: String,
        socket_mark: u32,
        data_compress_algo: String,
        encryption_algorithm: String,
        instance_recv_bps_limit: String,
        relay_network_whitelist: Vec<String>,
        listener_urls: Vec<String>,
        mapped_listeners: Vec<String>,
        enable_manual_routes: bool,
        route_ids: Vec<String>,
        excluded_route_ids: Vec<String>,
        routes: Vec<String>,
        exit_nodes: Vec<String>,
        socks5_port: u16,
    }
}

fn unique(values: Vec<String>) -> Outcome<Vec<String>> {
    let mut seen = HashSet::new();
    if values.iter().any(|v| !seen.insert(v)) {
        return Err("同一高级配置列表不可重复填写相同的地址或条目");
    }
    Ok(values)
}

fn listeners(values: &[String]) -> Outcome<Vec<String>> {
    let mut result = Vec::new();
    for value in values {
        if value.len() > 260 {
            return Err("每条监听地址或映射监听地址最多 260 字节");
        }
        let url = url::Url::parse(value).map_err(|_| "监听地址或映射监听地址格式无效")?;
        if protocol_default_port(url.scheme()).is_none()
            || url.host().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || !matches!(url.path(), "" | "/")
            || value.chars().any(|c| c.is_whitespace() || c.is_control())
            || url.port() == Some(0)
        {
            return Err("监听地址只允许 ET 组网协议、主机和有效端口，不可含凭据");
        }
        result.push(url.to_string());
    }
    unique(result)
}

pub(super) fn ipv4_network(value: &str) -> Outcome<Ipv4Inet> {
    let network = value.parse::<Ipv4Inet>().map_err(|_| "IPv4 网段无效")?;
    let ip = network.address.ok_or("缺少 IPv4 网络地址")?.addr;
    let mask = u32::MAX
        .checked_shl(32 - network.network_length)
        .unwrap_or(0);
    if ip & !mask != 0 {
        return Err("IPv4 网段必须填写网络地址");
    }
    Ok(network)
}

// Use ET's CIDR parsers and eligibility checks. The DHCPv6 bootstrap subnet
// is allowed to be private, whereas the public provider requires unicast.
fn ipv6_prefix(value: Option<&str>, dhcp: bool) -> Outcome<Option<String>> {
    let Some(value) = value.filter(|v| !v.is_empty()) else {
        return Ok(None);
    };
    let cidr = if dhcp {
        DhcpConfig::from_cidr(value)
            .map_err(|_| "DHCPv6 需要 fc00::/7 或 2000::/3 内的有效子网，前缀最长 /126")?
            .cidr()
            .ok_or("DHCPv6 子网无效")?
    } else {
        let prefix = value.parse().map_err(|_| "IPv6 公网前缀无效")?;
        if !is_global_routable_public_ipv6_prefix(prefix) {
            return Err("IPv6 公网前缀不能使用本地、组播或未指定地址");
        }
        prefix
    };
    Ok(Some(cidr.to_string()))
}

impl Advanced {
    pub fn is_empty(&self) -> bool {
        self == &Self::default()
    }

    pub fn validate(&self) -> Outcome<()> {
        self.apply(&mut NetworkConfig::default(), None)
    }

    pub(super) fn apply(&self, c: &mut NetworkConfig, local: Option<Ipv4Addr>) -> Outcome<()> {
        if [
            &self.listener_urls,
            &self.mapped_listeners,
            &self.relay_network_whitelist,
            &self.routes,
            &self.exit_nodes,
        ]
        .into_iter()
        .flatten()
        .any(|values| values.len() > 128)
        {
            return Err("高级配置中的每个列表最多 128 项");
        }
        self.apply_switches(c);
        c.prefer_peer_relay = self.prefer_peer_relay;
        c.ipv6_public_addr_auto = self.ipv6_public_addr_auto;
        c.ipv6_public_addr_provider = self.ipv6_public_addr_provider;
        c.ipv6_public_addr_prefix = ipv6_prefix(self.ipv6_public_addr_prefix.as_deref(), false)?;
        let dhcp_prefix = ipv6_prefix(self.dhcp_ipv6_cidr.as_deref(), true)?;
        if c.dhcpv6 == Some(true) {
            c.dhcp_ipv6_cidr = dhcp_prefix;
        }
        if let Some(name) = &self.dev_name {
            if name.len() > 64 {
                return Err("虚拟网卡名称最多 64 字节");
            }
            if name.trim() != name
                || name.contains(['/', '\\'])
                || matches!(name.as_str(), "." | "..")
                || name.chars().any(char::is_control)
            {
                return Err("虚拟网卡名称不能包含路径、控制字符或首尾空白");
            }
            c.dev_name = Some(name.clone());
        }
        c.socket_mark = self.socket_mark;
        if let Some(value) = self.data_compress_algo.as_deref() {
            c.data_compress_algo = Some(match value {
                "none" => CompressionAlgoPb::None,
                "zstd" => CompressionAlgoPb::Zstd,
                "lzo" => CompressionAlgoPb::Lzo,
                _ => return Err("数据压缩算法仅支持 none、zstd 和 lzo"),
            } as i32);
        }
        if let Some(value) = &self.encryption_algorithm {
            let algo = value
                .parse::<EncryptionAlgorithm>()
                .map_err(|_| "不支持的加密算法")?;
            if algo.as_ref() != value
                || !matches!(value.as_str(), "aes-gcm" | "aes-256-gcm" | "chacha20")
            {
                return Err("加密算法仅支持 aes-gcm、aes-256-gcm 和 chacha20");
            }
            c.encryption_algorithm = Some(value.clone());
        }
        if let Some(value) = self
            .instance_recv_bps_limit
            .as_deref()
            .filter(|v| !v.is_empty())
        {
            c.instance_recv_bps_limit = Some(
                value
                    .parse::<u64>()
                    .ok()
                    .filter(|n| {
                        *n > 0 && value.len() <= 20 && value.bytes().all(|b| b.is_ascii_digit())
                    })
                    .ok_or("接收限速请填写正整数（字节/秒），留空表示不限速")?,
            );
        }
        if let Some(names) = &self.relay_network_whitelist {
            if names.iter().any(|n| n.len() > 128) {
                return Err("中继白名单每项最多 128 字节");
            }
            if names.iter().any(|n| {
                n.is_empty()
                    || n.contains(',')
                    || n.chars().any(|c| c.is_whitespace() || c.is_control())
            }) {
                return Err("中继白名单每项应为一个网络名或模式，不能包含空格和逗号");
            }
            if names.len() > 1 && names.iter().any(|n| n == "*") {
                return Err("通配符 * 不能与其他中继白名单条目同时填写");
            }
            if !names.is_empty() && !names.iter().any(|n| n == "*") {
                c.relay_network_whitelist = unique(names.clone())?;
                c.enable_relay_network_whitelist = Some(true);
            }
        }
        if let Some(values) = &self.listener_urls {
            c.listener_urls = listeners(values)?;
        }
        if let Some(values) = &self.mapped_listeners {
            c.mapped_listeners = listeners(values)?;
        }
        let mut routes = Vec::new();
        for value in self.routes.iter().flatten() {
            routes.push(ipv4_network(value)?.to_string());
        }
        let routes = unique(routes)?;
        if self.enable_manual_routes == Some(true) {
            c.enable_manual_routes = Some(true);
            c.routes = routes;
        }
        let mut exits = Vec::new();
        for value in self.exit_nodes.iter().flatten() {
            let addr = value
                .parse::<IpAddr>()
                .map_err(|_| "出口节点必须填写虚拟 IP")?;
            if addr.is_unspecified()
                || addr.is_multicast()
                || addr.is_loopback()
                || addr == Ipv4Addr::BROADCAST
            {
                return Err("出口节点必须填写可用的单播虚拟 IP");
            }
            if Some(addr) != local.map(IpAddr::V4) {
                exits.push(addr.to_string());
            }
        }
        c.exit_nodes = unique(exits)?;
        if let Some(port) = self.socks5_port.filter(|&port| port != 0) {
            c.enable_socks5 = Some(true);
            c.socks5_port = Some(i32::from(port));
        }
        Ok(())
    }
}

// Recognize pre-existing isolated clients so they cannot be adopted automatically.
pub(super) fn isolated(c: &NetworkConfig) -> bool {
    c.no_tun != Some(false)
        && c.enable_private_mode != Some(true)
        && c.disable_p2p != Some(false)
        && c.disable_ipv6 != Some(false)
        && c.disable_upnp != Some(false)
        && c.disable_sym_hole_punching != Some(false)
        && c.bind_device != Some(true)
        && c.enable_exit_node != Some(true)
        && c.relay_all_peer_rpc != Some(true)
        && c.enable_udp_broadcast_relay != Some(true)
        && c.proxy_forward_by_system != Some(true)
        && c.enable_socks5 != Some(true)
        && c.enable_manual_routes != Some(true)
        && c.dhcpv6 != Some(true)
        && c.ipv6_public_addr_provider != Some(true)
        && c.ipv6_public_addr_auto != Some(true)
        && c.ipv6_public_addr_prefix.is_none()
        && c.listener_urls.is_empty()
        && c.mapped_listeners.is_empty()
        && c.exit_nodes.is_empty()
        && c.routes.is_empty()
}

fn algorithm(c: &NetworkConfig) -> &str {
    c.encryption_algorithm
        .as_deref()
        .filter(|v| !v.is_empty())
        .unwrap_or("aes-gcm")
}

fn whitelist(c: &NetworkConfig) -> Option<&[String]> {
    (c.enable_relay_network_whitelist == Some(true)).then_some(&c.relay_network_whitelist)
}

pub(super) fn needs_rebuild(c: &NetworkConfig, t: &NetworkConfig) -> bool {
    c.disable_encryption == Some(true)
        || switches_changed(c, t)
        || c.dev_name.as_deref().unwrap_or_default() != t.dev_name.as_deref().unwrap_or_default()
        || c.socket_mark != t.socket_mark
        || c.instance_recv_bps_limit.unwrap_or(u64::MAX)
            != t.instance_recv_bps_limit.unwrap_or(u64::MAX)
        || algorithm(c) != algorithm(t)
        || c.data_compress_algo
            .unwrap_or(CompressionAlgoPb::None as i32)
            != t.data_compress_algo
                .unwrap_or(CompressionAlgoPb::None as i32)
        || whitelist(c) != whitelist(t)
        || c.dhcp_ipv6_cidr != t.dhcp_ipv6_cidr
        || c.enable_socks5.unwrap_or(false) != t.enable_socks5.unwrap_or(false)
        || c.socks5_port.unwrap_or(0) != t.socks5_port.unwrap_or(0)
        || c.listener_urls != t.listener_urls
}

const CLEAR: i32 = ConfigPatchAction::Clear as i32;
const ADD: i32 = ConfigPatchAction::Add as i32;

// ET omits several false values on readback. An omitted patch member means
// "unchanged", so turning a feature off always sends an explicit false.
fn toggle(before: Option<bool>, after: Option<bool>) -> Option<bool> {
    (before.unwrap_or(false) != after.unwrap_or(false)).then_some(after.unwrap_or(false))
}

pub(super) fn patch(
    c: &NetworkConfig,
    t: &NetworkConfig,
    out: &mut InstanceConfigPatch,
) -> Outcome<()> {
    out.prefer_peer_relay = toggle(c.prefer_peer_relay, t.prefer_peer_relay);
    out.ipv6_public_addr_provider =
        toggle(c.ipv6_public_addr_provider, t.ipv6_public_addr_provider);
    out.ipv6_public_addr_auto = toggle(c.ipv6_public_addr_auto, t.ipv6_public_addr_auto);
    if c.ipv6_public_addr_prefix != t.ipv6_public_addr_prefix {
        out.ipv6_public_addr_prefix = Some(t.ipv6_public_addr_prefix.clone().unwrap_or_default());
    }
    if c.routes != t.routes || toggle(c.enable_manual_routes, t.enable_manual_routes).is_some() {
        out.enable_manual_routes = Some(t.enable_manual_routes.unwrap_or(false));
        out.routes.push(RoutePatch {
            action: CLEAR,
            cidr: None,
        });
        for value in &t.routes {
            out.routes.push(RoutePatch {
                action: ADD,
                cidr: Some(ipv4_network(value)?),
            });
        }
    }
    if c.exit_nodes != t.exit_nodes {
        out.exit_nodes.push(ExitNodePatch {
            action: CLEAR,
            node: None,
        });
        for value in &t.exit_nodes {
            out.exit_nodes.push(ExitNodePatch {
                action: ADD,
                node: Some(value.parse().map_err(|_| "出口节点 IP 无效")?),
            });
        }
    }
    if c.mapped_listeners != t.mapped_listeners {
        out.mapped_listeners.push(UrlPatch {
            action: CLEAR,
            url: None,
        });
        for value in &t.mapped_listeners {
            out.mapped_listeners.push(UrlPatch {
                action: ADD,
                url: Some(value.parse().map_err(|_| "映射监听地址无效")?),
            });
        }
    }
    Ok(())
}
