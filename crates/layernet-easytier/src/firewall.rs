//! Compile and preview from the same, fully validated port and address sets.
//! EasyTier discards malformed selectors, which could turn an empty set into
//! a wildcard. Refuse the whole policy before sending such an ACL.
use std::{
    collections::{HashMap, HashSet},
    net::Ipv4Addr,
};

use easytier_proto::acl::{Acl, AclV1, Action, Chain, ChainType, Protocol, Rule as EtRule};

use crate::policy::{AddressObject, Policy, Rule};

type Result<T> = std::result::Result<T, &'static str>;
type PortRange = (u16, u16);
type Interval = (u32, u32);
type Decision = (String, Option<String>);

pub const MAX_OBJECTS: usize = 256;
pub const MAX_OBJECT_ENTRIES: usize = 128;
pub const MAX_OBJECT_CHILDREN: usize = 64;
pub const MAX_OBJECT_DEPTH: usize = 5;
pub const MAX_EXPANDED_CIDRS: usize = 256;
pub const OBJECT_PREFIX: &str = "object:";

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
struct Cidr(Ipv4Addr, u8);

impl Cidr {
    fn parse(s: &str) -> Result<Self> {
        let (ip, bits) = s.split_once('/').unwrap_or((s, "32"));
        let prefix = bits.parse::<u8>().map_err(|_| "防火墙 CIDR 前缀无效")?;
        let addr = ip
            .parse::<Ipv4Addr>()
            .map_err(|_| "防火墙只支持 IPv4 地址、IP 范围、网段、地址对象或单独的 *")?;
        if prefix > 32 || bits != prefix.to_string() || u32::from(addr) & !Self::mask(prefix) != 0 {
            return Err("防火墙 CIDR 必须是规范的 IPv4 网络地址及前缀");
        }
        Ok(Self(addr, prefix))
    }

    fn mask(prefix: u8) -> u32 {
        u32::MAX.checked_shl(32 - u32::from(prefix)).unwrap_or(0)
    }

    fn interval(&self) -> Interval {
        let start = u32::from(self.0);
        (start, start | !Self::mask(self.1))
    }

    fn contains(&self, ip: Ipv4Addr) -> bool {
        u32::from(ip) & Self::mask(self.1) == u32::from(self.0)
    }

    fn overlaps(&self, other: &Self) -> bool {
        self.contains(other.0) || other.contains(self.0)
    }

    // KCP/QUIC wrapped TCP proxy translates mapped destinations to real IPs
    // before running the Forward chain, whereas normal Data packets run Forward
    // against the advertised mapped subnet. Mirror overlapping rule selectors.
    fn translate(&self, mapped: Self, real: Self) -> Option<Self> {
        if mapped.1 != real.1 {
            return None;
        }
        if mapped.contains(self.0) {
            let offset = u32::from(self.0) & !Self::mask(mapped.1);
            Some(Self(Ipv4Addr::from(u32::from(real.0) | offset), self.1))
        } else if self.contains(mapped.0) {
            Some(real)
        } else {
            None
        }
    }
}

pub(super) struct ForwardRoute {
    pub real: String,
    pub mapped: Option<String>,
}

fn parse_interval(s: &str) -> Result<Interval> {
    if let Some((start, end)) = s.split_once('-') {
        let a = start
            .parse::<Ipv4Addr>()
            .map_err(|_| "IP 范围请填写有效的起始和结束 IPv4 地址")?;
        let b = end
            .parse::<Ipv4Addr>()
            .map_err(|_| "IP 范围请填写有效的起始和结束 IPv4 地址")?;
        let (lo, hi) = (u32::from(a), u32::from(b));
        if lo > hi {
            return Err("IP 范围起点不能大于终点");
        }
        return Ok((lo, hi));
    }
    Ok(Cidr::parse(s)?.interval())
}

fn merge_intervals(mut raw: Vec<Interval>) -> Vec<Interval> {
    if raw.is_empty() {
        return raw;
    }
    raw.sort_unstable();
    let mut merged: Vec<Interval> = Vec::with_capacity(raw.len());
    for (lo, hi) in raw {
        if let Some(last) = merged.last_mut()
            && (last.1 == u32::MAX || lo <= last.1 + 1)
        {
            if hi > last.1 {
                last.1 = hi;
            }
        } else {
            merged.push((lo, hi));
        }
    }
    merged
}

fn intervals_to_cidrs(intervals: &[Interval]) -> Result<Vec<Cidr>> {
    let mut out = Vec::new();
    for &(start, end) in intervals {
        let mut cur = u64::from(start);
        let last = u64::from(end);
        while cur <= last {
            let max_align = if cur == 0 {
                32
            } else {
                (cur as u32).trailing_zeros()
            };
            let remaining = last - cur + 1;
            let max_span = 63 - remaining.leading_zeros();
            let host_bits = max_align.min(max_span);
            let prefix = (32 - host_bits) as u8;
            out.push(Cidr(Ipv4Addr::from(cur as u32), prefix));
            if out.len() > MAX_EXPANDED_CIDRS {
                return Err("展开后的地址网段数超过 256 项，请合并或减少范围");
            }
            cur += 1u64 << host_bits;
        }
    }
    Ok(out)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Visit {
    Visiting,
    Done,
}

fn resolve_objects(objects: &[AddressObject]) -> Result<HashMap<&str, Vec<Interval>>> {
    if objects.len() > MAX_OBJECTS {
        return Err("地址对象最多 256 个");
    }
    let mut by_id = HashMap::with_capacity(objects.len());
    let mut names = HashSet::with_capacity(objects.len());
    for obj in objects {
        if obj.id.is_empty() || by_id.insert(obj.id.as_str(), obj).is_some() {
            return Err("地址对象 ID 无效或重复");
        }
        if !names.insert(obj.name.to_lowercase()) {
            return Err("地址对象名称不能重复");
        }
        if obj.entries.len() > MAX_OBJECT_ENTRIES || obj.children.len() > MAX_OBJECT_CHILDREN {
            return Err("单个地址对象的条目或嵌套子对象过多");
        }
        if obj.entries.is_empty() && obj.children.is_empty() {
            return Err("地址对象至少需要包含一个地址条目或子对象");
        }
    }
    let mut state: HashMap<&str, Visit> = HashMap::with_capacity(objects.len());
    let mut cache: HashMap<&str, (usize, Vec<Interval>)> = HashMap::with_capacity(objects.len());

    fn dfs<'a>(
        id: &'a str,
        by_id: &HashMap<&'a str, &'a AddressObject>,
        state: &mut HashMap<&'a str, Visit>,
        cache: &mut HashMap<&'a str, (usize, Vec<Interval>)>,
    ) -> Result<(usize, Vec<Interval>)> {
        if let Some(hit) = cache.get(id) {
            return Ok(hit.clone());
        }
        if state.get(id) == Some(&Visit::Visiting) {
            return Err("地址对象存在循环嵌套");
        }
        state.insert(id, Visit::Visiting);
        let obj = by_id[id];
        let mut intervals = Vec::new();
        for entry in &obj.entries {
            if entry == "*" {
                return Err("地址对象不能包含任意地址 *");
            }
            if entry.starts_with(OBJECT_PREFIX) {
                return Err("嵌套子对象请填写到子对象列表");
            }
            intervals.push(parse_interval(entry)?);
        }
        let mut seen_children = HashSet::with_capacity(obj.children.len());
        let mut max_depth = 0usize;
        for child in &obj.children {
            if !seen_children.insert(child.as_str()) {
                return Err("同一地址对象不能重复嵌套相同的子对象");
            }
            if child == id {
                return Err("地址对象不能嵌套自身");
            }
            let Some(&target) = by_id.get(child.as_str()) else {
                return Err("地址对象引用了不存在的子对象");
            };
            let (child_depth, child_intervals) = dfs(target.id.as_str(), by_id, state, cache)?;
            let depth = child_depth + 1;
            if depth > MAX_OBJECT_DEPTH {
                return Err("地址对象嵌套不能超过 5 层");
            }
            if depth > max_depth {
                max_depth = depth;
            }
            intervals.extend(child_intervals);
        }
        let merged = merge_intervals(intervals);
        if merged.is_empty() {
            return Err("地址对象展开后不能为空");
        }
        intervals_to_cidrs(&merged)?;
        state.insert(id, Visit::Done);
        cache.insert(id, (max_depth, merged.clone()));
        Ok((max_depth, merged))
    }

    for obj in objects {
        dfs(obj.id.as_str(), &by_id, &mut state, &mut cache)?;
    }
    Ok(cache
        .into_iter()
        .map(|(id, (_, intervals))| (id, intervals))
        .collect())
}

fn targets(
    values: &[String],
    objects: &HashMap<&str, Vec<Interval>>,
) -> Result<(Vec<Interval>, Vec<Cidr>)> {
    if values.len() == 1 && values[0] == "*" {
        return Ok((Vec::new(), Vec::new()));
    }
    if values.is_empty() || values.iter().any(|s| s == "*") {
        return Err("请填写源地址和目标地址，任意地址 * 必须单独使用");
    }
    let mut intervals = Vec::new();
    for value in values {
        if let Some(id) = value.strip_prefix(OBJECT_PREFIX) {
            let Some(resolved) = objects.get(id) else {
                return Err("防火墙规则引用了不存在的地址对象");
            };
            intervals.extend_from_slice(resolved);
        } else {
            intervals.push(parse_interval(value)?);
        }
    }
    let merged = merge_intervals(intervals);
    let cidrs = intervals_to_cidrs(&merged)?;
    Ok((merged, cidrs))
}

fn protocol_order(protocol: Protocol) -> u8 {
    match protocol {
        Protocol::Tcp => 0,
        Protocol::Udp => 1,
        Protocol::Icmp => 2,
        Protocol::Any => 3,
        _ => 4,
    }
}

fn protocol_tag(protocol: Protocol) -> &'static str {
    match protocol {
        Protocol::Tcp => "tcp",
        Protocol::Udp => "udp",
        Protocol::Icmp => "icmp",
        Protocol::Any => "any",
        _ => "unknown",
    }
}

fn parse_protocol(name: &str) -> Result<Protocol> {
    match name {
        "tcp" => Ok(Protocol::Tcp),
        "udp" => Ok(Protocol::Udp),
        "icmp" => Ok(Protocol::Icmp),
        "any" => Ok(Protocol::Any),
        _ => Err("防火墙协议无效"),
    }
}

fn parse_protocols(values: &[String]) -> Result<Vec<Protocol>> {
    if values.is_empty() {
        return Err("请选择至少一个防火墙协议");
    }
    let mut parsed = Vec::with_capacity(values.len());
    for value in values {
        let p = parse_protocol(value)?;
        if parsed.contains(&p) {
            return Err("防火墙协议不能重复");
        }
        parsed.push(p);
    }
    if parsed.contains(&Protocol::Any) && parsed.len() > 1 {
        return Err("任意协议不能与其他协议同时选择");
    }
    parsed.sort_by_key(|p| protocol_order(*p));
    Ok(parsed)
}

fn action(name: &str) -> Result<Action> {
    match name {
        "allow" => Ok(Action::Allow),
        "deny" => Ok(Action::Drop),
        _ => Err("防火墙动作无效"),
    }
}

fn ports(value: &str, protocols: &[Protocol]) -> Result<Vec<PortRange>> {
    if value.is_empty() {
        return Ok(Vec::new());
    }
    if !protocols
        .iter()
        .all(|p| matches!(p, Protocol::Udp | Protocol::Tcp))
    {
        return Err("仅 TCP 或 UDP 规则可指定端口");
    }
    let port = |s: &str| {
        let s = s.trim();
        if !s.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err("端口应为十进制数字");
        }
        s.parse::<u16>()
            .ok()
            .filter(|n| *n > 0)
            .ok_or("端口范围应为 1 至 65535")
    };
    value
        .split(',')
        .map(|s| {
            let (first, last) = s.split_once('-').unwrap_or((s, s));
            let pair = (port(first)?, port(last)?);
            if pair.0 > pair.1 {
                Err("端口范围起点不能大于终点")
            } else {
                Ok(pair)
            }
        })
        .collect()
}

fn encode_ports(ranges: &[PortRange]) -> Vec<String> {
    ranges
        .iter()
        .map(|&(first, last)| {
            if first == last {
                first.to_string()
            } else {
                format!("{first}-{last}")
            }
        })
        .collect()
}

struct Resolved<'a> {
    rule: &'a Rule,
    source_intervals: Vec<Interval>,
    destination_intervals: Vec<Interval>,
    source: Vec<Cidr>,
    destination: Vec<Cidr>,
    protocols: Vec<Protocol>,
    source_ports: Vec<PortRange>,
    ports: Vec<PortRange>,
    action: Action,
}

impl Resolved<'_> {
    fn covers(&self, other: &Self) -> bool {
        let covers_ips = |a: &[Interval], b: &[Interval]| {
            a.is_empty()
                || (!b.is_empty()
                    && b.iter()
                        .all(|&(lo, hi)| a.iter().any(|&(a_lo, a_hi)| a_lo <= lo && hi <= a_hi)))
        };
        let covers_ports = |a: &[PortRange], b: &[PortRange]| {
            a.is_empty()
                || (!b.is_empty()
                    && b.iter()
                        .all(|&(lo, hi)| a.iter().any(|&(start, end)| start <= lo && hi <= end)))
        };
        let covers_protocols = self.protocols.contains(&Protocol::Any)
            || other.protocols.iter().all(|p| self.protocols.contains(p));
        covers_protocols
            && covers_ports(&self.source_ports, &other.source_ports)
            && covers_ports(&self.ports, &other.ports)
            && covers_ips(&self.source_intervals, &other.source_intervals)
            && covers_ips(&self.destination_intervals, &other.destination_intervals)
    }

    fn matches_protocol(&self, proto: Protocol) -> bool {
        self.protocols.contains(&Protocol::Any) || self.protocols.contains(&proto)
    }
}

fn interval_contains(intervals: &[Interval], ip: Ipv4Addr) -> bool {
    let value = u32::from(ip);
    intervals.iter().any(|&(lo, hi)| lo <= value && value <= hi)
}

// Even disabled rules and unused objects must be valid, but only enabled rules
// participate in coverage warnings, flow checks and the emitted chains.
fn resolve_rules(policy: &Policy) -> Result<Vec<Resolved<'_>>> {
    action(&policy.firewall.default_action)?;
    if policy.firewall.rules.len() > u16::MAX.into() {
        return Err("规则数量超过客户端上限");
    }
    let objects = resolve_objects(&policy.firewall.objects)?;
    let mut rules = Vec::new();
    for rule in &policy.firewall.rules {
        let protocols = parse_protocols(&rule.protocols)?;
        let (source_intervals, source) = targets(&rule.sources, &objects)?;
        let (destination_intervals, destination) = targets(&rule.destinations, &objects)?;
        let resolved = Resolved {
            rule,
            source_intervals,
            destination_intervals,
            source,
            destination,
            source_ports: ports(&rule.source_ports, &protocols)?,
            ports: ports(&rule.ports, &protocols)?,
            protocols,
            action: action(&rule.action)?,
        };
        if rule.enabled {
            rules.push(resolved);
        }
    }
    Ok(rules)
}

pub fn validate_firewall(policy: &Policy) -> Result<Vec<String>> {
    let rules = resolve_rules(policy)?;
    let mut warnings = Vec::new();
    for (index, r) in rules.iter().enumerate() {
        if let Some(earlier) = rules[..index].iter().find(|earlier| earlier.covers(r)) {
            warnings.push(format!(
                "规则「{}」已被前面的「{}」覆盖",
                r.rule.name, earlier.rule.name
            ));
        }
    }
    Ok(warnings)
}

/// Preview a new flow. Stateful replies may be accepted by connection tracking.
pub fn check(
    policy: &Policy,
    source: &str,
    destination: &str,
    proto: &str,
    source_port: u16,
    port: u16,
) -> Result<Decision> {
    check_from(policy, source, proto, source_port)?(destination, port)
}

/// Parse the published rules once for a direct destination and its service entrances.
pub fn check_from<'a>(
    policy: &'a Policy,
    source: &str,
    proto: &str,
    source_port: u16,
) -> Result<impl Fn(&str, u16) -> Result<Decision> + 'a> {
    let src = source
        .parse::<Ipv4Addr>()
        .map_err(|_| "检查需要具体的 IPv4 地址")?;
    let proto = parse_protocol(proto)?;
    let port_matches = |ranges: &[PortRange], port: u16| {
        ranges.is_empty() || ranges.iter().any(|&(a, b)| (a..=b).contains(&port))
    };
    let rules: Vec<_> = resolve_rules(policy)?
        .into_iter()
        .filter(|r| {
            r.matches_protocol(proto)
                && (r.source_intervals.is_empty() || interval_contains(&r.source_intervals, src))
                && port_matches(&r.source_ports, source_port)
        })
        .collect();
    Ok(move |destination: &str, port: u16| {
        let dst = destination
            .parse::<Ipv4Addr>()
            .map_err(|_| "检查需要具体的 IPv4 地址")?;
        match proto {
            Protocol::Any => return Err("请指定 TCP、UDP 或 ICMP 协议"),
            Protocol::Icmp if source_port != 0 || port != 0 => return Err("ICMP 检查不能指定端口"),
            Protocol::Tcp | Protocol::Udp if source_port == 0 || port == 0 => {
                return Err("TCP 或 UDP 检查需要 1 至 65535 的源端口和目标端口");
            }
            _ => {}
        }
        for r in &rules {
            if (r.destination_intervals.is_empty()
                || interval_contains(&r.destination_intervals, dst))
                && port_matches(&r.ports, port)
            {
                return Ok((r.rule.action.clone(), Some(r.rule.id.clone())));
            }
        }
        Ok((policy.firewall.default_action.clone(), None))
    })
}

pub(super) fn compile(
    policy: &Policy,
    node_id: &str,
    local: Ipv4Addr,
    routes: &[ForwardRoute],
) -> Result<Option<Acl>> {
    let rules = resolve_rules(policy)?;
    let fallback = action(&policy.firewall.default_action)?;
    if rules.is_empty() && fallback == Action::Allow {
        return Ok(None);
    }
    let proxies = routes
        .iter()
        .map(|route| {
            let real = Cidr::parse(&route.real)?;
            let mapped = route.mapped.as_deref().map(Cidr::parse).transpose()?;
            Ok((real, mapped))
        })
        .collect::<Result<Vec<_>>>()?;
    // Attached VPN peers inherit their gateway's policy. They process
    // Inbound against their own virtual IPv4, not the gateway's address.
    let mut inbound_ips = vec![local];
    for portal in policy
        .vpn
        .iter()
        .filter(|v| v.enabled && v.node_id == node_id)
    {
        for (client, _) in policy.portal_clients(portal) {
            inbound_ips.push(client.ip.parse().map_err(|_| "VPN 客户端地址无效")?);
        }
    }
    let chain = |kind: ChainType, name: &str| Chain {
        name: name.to_owned(),
        chain_type: kind as i32,
        enabled: true,
        default_action: fallback as i32,
        ..Default::default()
    };
    // Missing ET chains implicitly allow. Keep both chains even with zero rules.
    let mut inbound = chain(ChainType::Inbound, "inbound");
    let mut forward = chain(ChainType::Forward, "forward");
    let encode = |ranges: &[Cidr]| -> Vec<String> {
        ranges
            .iter()
            .map(|Cidr(ip, bits)| format!("{ip}/{bits}"))
            .collect()
    };
    for (index, r) in rules.into_iter().enumerate() {
        let priority = u32::from(u16::MAX) - index as u32;
        let matches_inbound = policy.network_options.client_dhcp
            || r.destination.is_empty()
            || r.destination
                .iter()
                .any(|c| inbound_ips.iter().any(|&ip| c.contains(ip)));
        let matches_forward = r.destination.is_empty()
            || r.destination.iter().any(|c| {
                proxies
                    .iter()
                    .any(|&(real, mapped)| c.overlaps(&mapped.unwrap_or(real)))
            });
        let forward_destinations = if matches_forward && !r.destination.is_empty() {
            let mut dsts = r.destination.clone();
            for &(real, mapped) in &proxies {
                let Some(mapped) = mapped else {
                    continue;
                };
                for c in &r.destination {
                    if let Some(translated) = c.translate(mapped, real)
                        && !dsts.contains(&translated)
                    {
                        dsts.push(translated);
                    }
                }
            }
            Some(encode(&dsts))
        } else {
            None
        };
        let multi = r.protocols.len() > 1;
        let source_ports = encode_ports(&r.source_ports);
        let dst_ports = encode_ports(&r.ports);
        let source_ips = encode(&r.source);
        let destination_ips = encode(&r.destination);
        for &proto in &r.protocols {
            let name = if multi {
                format!("{}:{}", r.rule.id, protocol_tag(proto))
            } else {
                r.rule.id.clone()
            };
            let rule = EtRule {
                name,
                description: r.rule.name.clone(),
                priority,
                enabled: true,
                protocol: proto as i32,
                source_ports: source_ports.clone(),
                ports: dst_ports.clone(),
                source_ips: source_ips.clone(),
                destination_ips: destination_ips.clone(),
                action: r.action as i32,
                stateful: r.action == Action::Allow,
                ..Default::default()
            };
            if matches_inbound {
                inbound.rules.push(rule.clone());
            }
            if matches_forward {
                let mut forward_rule = rule;
                if let Some(dsts) = &forward_destinations {
                    forward_rule.destination_ips = dsts.clone();
                }
                forward.rules.push(forward_rule);
            }
        }
    }
    Ok(Some(Acl {
        acl_v1: Some(AclV1 {
            chains: vec![inbound, forward],
            group: None,
        }),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rule(name: &str, source_ports: &str, ports: &str) -> Rule {
        Rule {
            id: name.into(),
            name: name.into(),
            enabled: true,
            sources: vec!["10.0.0.0/24".into()],
            destinations: vec!["10.1.0.1".into()],
            protocols: vec!["tcp".into()],
            source_ports: source_ports.into(),
            ports: ports.into(),
            action: "allow".into(),
        }
    }

    #[test]
    fn checks_both_ports_and_stops_at_the_first_enabled_match() {
        let mut p = Policy::default();
        let mut disabled = rule("disabled", "", "");
        disabled.enabled = false;
        let mut deny = rule("deny", "", "443");
        deny.action = "deny".into();
        p.firewall.rules = vec![
            disabled,
            rule("allow", "1, 40000 - 65535", "443,8000-8002"),
            deny,
        ];
        let flow = |src, dst| check(&p, "10.0.0.3", "10.1.0.1", "tcp", src, dst).unwrap();
        for (src, dst) in [(1, 443), (40000, 8000), (65535, 8002)] {
            assert_eq!(flow(src, dst), ("allow".into(), Some("allow".into())));
        }
        assert_eq!(flow(39999, 443), ("deny".into(), Some("deny".into())));
        assert_eq!(flow(40000, 8003), ("allow".into(), None));
        assert_eq!(flow(443, 40000), ("allow".into(), None));
    }

    #[test]
    fn coverage_requires_both_port_sets_and_addresses_to_be_contained() {
        let mut p = Policy::default();
        let mut inside = rule("inside", "100,150-200", "443");
        inside.sources = vec!["10.0.0.9".into()];
        p.firewall.rules = vec![
            rule("first", "100-200", "440-450"),
            rule("different", "201", "443"),
            rule("partial", "150-250", "443"),
            inside,
            rule("any source", "", "443"),
        ];
        assert_eq!(
            validate_firewall(&p).unwrap(),
            ["规则「inside」已被前面的「first」覆盖"]
        );
    }

    #[test]
    fn rule_selectors_require_ipv4_networks_and_valid_transport_ports() {
        let empty = HashMap::new();
        for invalid in [
            "",
            "123e4567-e89b-12d3-a456-426614174000",
            "::1",
            "10.0.0.1/24",
            "10.0.0.0/024",
            "10.0.0.0/+24",
            "10.0.0.0/33",
            "10.0.0.20-10.0.0.10",
            "10.0.0.1-10.0.0.2-10.0.0.3",
            "10.0.0.1/24-10.0.0.2",
            "object:missing",
        ] {
            assert!(targets(&[invalid.into()], &empty).is_err(), "{invalid}");
        }
        assert!(targets(&[], &empty).is_err());
        assert!(targets(&["*".into(), "10.0.0.1".into()], &empty).is_err());
        assert!(targets(&["*".into()], &empty).unwrap().1.is_empty());
        assert!(targets(&["0.0.0.0/0".into(), "10.0.0.1/32".into()], &empty).is_ok());
        assert_eq!(
            targets(&["172.28.61.10-172.28.61.20".into()], &empty)
                .unwrap()
                .1,
            [
                Cidr(Ipv4Addr::new(172, 28, 61, 10), 31),
                Cidr(Ipv4Addr::new(172, 28, 61, 12), 30),
                Cidr(Ipv4Addr::new(172, 28, 61, 16), 30),
                Cidr(Ipv4Addr::new(172, 28, 61, 20), 32),
            ]
        );
        assert_eq!(
            targets(&["0.0.0.0-255.255.255.255".into()], &empty)
                .unwrap()
                .1,
            [Cidr(Ipv4Addr::new(0, 0, 0, 0), 0)]
        );
        for bad in [
            " ", "0", "65536", "+22", "3-1", "1-", "1,2,", "1,,2", "3-4-5",
        ] {
            assert!(ports(bad, &[Protocol::Tcp]).is_err(), "{bad}");
            assert!(ports(bad, &[Protocol::Udp]).is_err(), "{bad}");
            assert!(
                ports(bad, &[Protocol::Tcp, Protocol::Udp]).is_err(),
                "{bad}"
            );
        }
        for protos in [
            vec![Protocol::Any],
            vec![Protocol::Icmp],
            vec![Protocol::Tcp, Protocol::Icmp],
            vec![Protocol::Tcp, Protocol::Udp, Protocol::Icmp],
        ] {
            assert!(ports("53", &protos).is_err());
            assert!(ports("", &protos).unwrap().is_empty());
        }
        assert!(ports("53", &[Protocol::Tcp, Protocol::Udp]).is_ok());
    }

    #[test]
    fn address_objects_expand_nested_ranges_and_reject_cycles_or_wildcards() {
        let mut p = Policy::default();
        p.firewall.objects = vec![
            AddressObject {
                id: "obj-a".into(),
                name: "GalleryA".into(),
                entries: vec!["10.22.1.0/24".into(), "172.28.61.10-172.28.61.13".into()],
                children: vec![],
            },
            AddressObject {
                id: "obj-all".into(),
                name: "All".into(),
                entries: vec!["172.28.61.14".into()],
                children: vec!["obj-a".into()],
            },
        ];
        p.firewall.rules.push(Rule {
            id: "dns".into(),
            name: "DNS".into(),
            enabled: true,
            sources: vec!["object:obj-all".into()],
            destinations: vec!["10.42.0.31".into()],
            protocols: vec!["udp".into(), "tcp".into()],
            ports: "53".into(),
            action: "deny".into(),
            ..Default::default()
        });
        assert!(validate_firewall(&p).unwrap().is_empty());
        for proto in ["tcp", "udp"] {
            assert_eq!(
                check(&p, "172.28.61.12", "10.42.0.31", proto, 40000, 53).unwrap(),
                ("deny".into(), Some("dns".into()))
            );
            assert_eq!(
                check(&p, "172.28.61.14", "10.42.0.31", proto, 40000, 53).unwrap(),
                ("deny".into(), Some("dns".into()))
            );
            assert_eq!(
                check(&p, "172.28.61.15", "10.42.0.31", proto, 40000, 53).unwrap(),
                ("allow".into(), None)
            );
        }
        assert_eq!(
            check(&p, "172.28.61.12", "10.42.0.31", "icmp", 0, 0).unwrap(),
            ("allow".into(), None)
        );
        let acl = compile(&p, "n1", Ipv4Addr::new(10, 42, 0, 31), &[])
            .unwrap()
            .unwrap()
            .acl_v1
            .unwrap();
        let inbound = &acl.chains[0].rules;
        assert_eq!(inbound.len(), 2);
        assert_eq!(inbound[0].name, "dns:tcp");
        assert_eq!(inbound[1].name, "dns:udp");
        assert_eq!(
            inbound[0].source_ips,
            [
                "10.22.1.0/24",
                "172.28.61.10/31",
                "172.28.61.12/31",
                "172.28.61.14/32"
            ]
        );

        // Cycle rejection: A -> B -> A
        let mut cyclic = p.clone();
        cyclic.firewall.objects[0].children.push("obj-all".into());
        assert!(validate_firewall(&cyclic).is_err());

        // Self-cycle rejection
        let mut self_cycle = p.clone();
        self_cycle.firewall.objects[0].children.push("obj-a".into());
        assert!(validate_firewall(&self_cycle).is_err());

        // Wildcard inside object is forbidden
        let mut wild = p.clone();
        wild.firewall.objects[0].entries.push("*".into());
        assert!(validate_firewall(&wild).is_err());

        // Depth > 5 is rejected
        let mut deep = Policy::default();
        for i in 0..=MAX_OBJECT_DEPTH + 1 {
            deep.firewall.objects.push(AddressObject {
                id: format!("o{i}"),
                name: format!("Obj-{i}"),
                entries: if i == 0 {
                    vec!["10.0.0.1".into()]
                } else {
                    vec![]
                },
                children: if i == 0 {
                    vec![]
                } else {
                    vec![format!("o{}", i - 1)]
                },
            });
        }
        assert!(validate_firewall(&deep).is_err());
    }

    #[test]
    fn multi_protocol_validation_and_legacy_deserialization() {
        let legacy: Rule = serde_json::from_str(
            r#"{"id":"r1","name":"SSH","enabled":true,"sources":["*"],"destinations":["10.1.0.1"],"protocol":"tcp","ports":"22","action":"allow"}"#,
        )
        .unwrap();
        assert_eq!(legacy.protocols, ["tcp"]);
        assert!(
            serde_json::to_string(&legacy)
                .unwrap()
                .contains(r#""protocols":["tcp"]"#)
        );
        assert!(
            serde_json::from_str::<Rule>(
                r#"{"id":"r1","name":"SSH","enabled":true,"sources":["*"],"destinations":["10.1.0.1"],"protocol":"tcp","protocols":["tcp"],"ports":"22","action":"allow"}"#,
            )
            .is_err()
        );
        for bad in [
            vec![],
            vec!["any".into(), "tcp".into()],
            vec!["tcp".into(), "tcp".into()],
            vec!["gre".into()],
        ] {
            assert!(parse_protocols(&bad).is_err());
        }
        let mut p = Policy::default();
        p.firewall.rules = vec![
            Rule {
                id: "both".into(),
                name: "Both".into(),
                enabled: true,
                sources: vec!["10.0.0.0/24".into()],
                destinations: vec!["10.1.0.1".into()],
                protocols: vec!["tcp".into(), "udp".into()],
                ports: "53".into(),
                action: "allow".into(),
                ..Default::default()
            },
            Rule {
                id: "sub".into(),
                name: "Sub".into(),
                enabled: true,
                sources: vec!["10.0.0.2".into()],
                destinations: vec!["10.1.0.1".into()],
                protocols: vec!["udp".into()],
                ports: "53".into(),
                action: "deny".into(),
                ..Default::default()
            },
        ];
        assert_eq!(
            validate_firewall(&p).unwrap(),
            ["规则「Sub」已被前面的「Both」覆盖"]
        );
    }

    #[test]
    fn checks_require_host_addresses_and_protocol_specific_ports() {
        let p = Policy::default();
        for bad in ["*", "10.0.0.1/32", "10.0.0.0/24", "node-id"] {
            assert!(check(&p, bad, "10.1.0.1", "tcp", 1, 2).is_err());
            assert!(check(&p, "10.1.0.1", bad, "udp", 1, 2).is_err());
        }
        let flow = |proto, src, dst| check(&p, "10.0.0.3", "10.1.0.1", proto, src, dst);
        for proto in ["tcp", "udp"] {
            assert!(flow(proto, 0, 443).is_err());
            assert!(flow(proto, 12345, 0).is_err());
        }
        assert!(flow("any", 0, 0).is_err());
        assert!(flow("icmp", 1, 0).is_err());
        assert!(flow("icmp", 0, 1).is_err());
        assert!(flow("icmp", 0, 0).is_ok());
    }
}
