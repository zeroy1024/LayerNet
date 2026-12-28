//! Compile and preview from the same, fully validated port and address sets.
//! EasyTier discards malformed selectors, which could turn an empty set into
//! a wildcard. Refuse the whole policy before sending such an ACL.
use std::net::Ipv4Addr;

use easytier_proto::acl::{Acl, AclV1, Action, Chain, ChainType, Protocol, Rule as EtRule};

use crate::policy::{Policy, Rule};

type Result<T> = std::result::Result<T, &'static str>;
type PortRange = (u16, u16);
type Decision = (String, Option<String>);

#[derive(Clone, Copy, PartialEq, Eq)]
struct Cidr(Ipv4Addr, u8);

impl Cidr {
    fn parse(s: &str) -> Result<Self> {
        let (ip, bits) = s.split_once('/').unwrap_or((s, "32"));
        let prefix = bits.parse::<u8>().map_err(|_| "防火墙 CIDR 前缀无效")?;
        let addr = ip
            .parse::<Ipv4Addr>()
            .map_err(|_| "防火墙只支持 IPv4 地址、网段或单独的 *")?;
        if prefix > 32 || bits != prefix.to_string() || u32::from(addr) & !Self::mask(prefix) != 0 {
            return Err("防火墙 CIDR 必须是规范的 IPv4 网络地址及前缀");
        }
        Ok(Self(addr, prefix))
    }

    fn mask(prefix: u8) -> u32 {
        u32::MAX.checked_shl(32 - u32::from(prefix)).unwrap_or(0)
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

fn targets(values: &[String]) -> Result<Vec<Cidr>> {
    if values.len() == 1 && values[0] == "*" {
        return Ok(Vec::new());
    }
    if values.is_empty() || values.iter().any(|s| s == "*") {
        return Err("请填写源地址和目标地址，任意地址 * 必须单独使用");
    }
    values.iter().map(|s| Cidr::parse(s)).collect()
}

fn protocol(name: &str) -> Result<Protocol> {
    match name {
        "tcp" => Ok(Protocol::Tcp),
        "udp" => Ok(Protocol::Udp),
        "icmp" => Ok(Protocol::Icmp),
        "any" => Ok(Protocol::Any),
        _ => Err("防火墙协议无效"),
    }
}

fn action(name: &str) -> Result<Action> {
    match name {
        "allow" => Ok(Action::Allow),
        "deny" => Ok(Action::Drop),
        _ => Err("防火墙动作无效"),
    }
}

fn ports(value: &str, protocol: Protocol) -> Result<Vec<PortRange>> {
    if value.is_empty() {
        return Ok(Vec::new());
    }
    if !matches!(protocol, Protocol::Udp | Protocol::Tcp) {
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
    source: Vec<Cidr>,
    destination: Vec<Cidr>,
    protocol: Protocol,
    source_ports: Vec<PortRange>,
    ports: Vec<PortRange>,
    action: Action,
}

impl Resolved<'_> {
    fn covers(&self, other: &Self) -> bool {
        let covers_ips = |a: &[Cidr], b: &[Cidr]| {
            a.is_empty()
                || (!b.is_empty()
                    && b.iter()
                        .all(|dst| a.iter().any(|net| net.1 <= dst.1 && net.contains(dst.0))))
        };
        let covers_ports = |a: &[PortRange], b: &[PortRange]| {
            a.is_empty()
                || (!b.is_empty()
                    && b.iter()
                        .all(|&(lo, hi)| a.iter().any(|&(start, end)| start <= lo && hi <= end)))
        };
        (self.protocol == Protocol::Any || self.protocol == other.protocol)
            && covers_ports(&self.source_ports, &other.source_ports)
            && covers_ports(&self.ports, &other.ports)
            && covers_ips(&self.source, &other.source)
            && covers_ips(&self.destination, &other.destination)
    }
}

// Even disabled rules must be valid, but only enabled rules participate in
// coverage warnings, flow checks and the emitted chains.
fn resolve_rules(policy: &Policy) -> Result<Vec<Resolved<'_>>> {
    action(&policy.firewall.default_action)?;
    if policy.firewall.rules.len() > u16::MAX.into() {
        return Err("规则数量超过客户端上限");
    }
    let mut rules = Vec::new();
    for rule in &policy.firewall.rules {
        let protocol = protocol(&rule.protocol)?;
        let resolved = Resolved {
            rule,
            source: targets(&rule.sources)?,
            destination: targets(&rule.destinations)?,
            protocol,
            source_ports: ports(&rule.source_ports, protocol)?,
            ports: ports(&rule.ports, protocol)?,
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
    let proto = protocol(proto)?;
    let port_matches = |ranges: &[PortRange], port: u16| {
        ranges.is_empty() || ranges.iter().any(|&(a, b)| (a..=b).contains(&port))
    };
    let rules: Vec<_> = resolve_rules(policy)?
        .into_iter()
        .filter(|r| {
            (r.protocol == Protocol::Any || r.protocol == proto)
                && (r.source.is_empty() || r.source.iter().any(|x| x.contains(src)))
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
            if (r.destination.is_empty() || r.destination.iter().any(|x| x.contains(dst)))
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
    let encode = |ranges: &[Cidr]| {
        ranges
            .iter()
            .map(|Cidr(ip, bits)| format!("{ip}/{bits}"))
            .collect()
    };
    for (index, r) in rules.into_iter().enumerate() {
        let rule = EtRule {
            name: r.rule.id.clone(),
            description: r.rule.name.clone(),
            priority: u32::from(u16::MAX) - index as u32,
            enabled: true,
            protocol: r.protocol as i32,
            source_ports: encode_ports(&r.source_ports),
            ports: encode_ports(&r.ports),
            source_ips: encode(&r.source),
            destination_ips: encode(&r.destination),
            action: r.action as i32,
            stateful: r.action == Action::Allow,
            ..Default::default()
        };
        if policy.network_options.client_dhcp
            || r.destination.is_empty()
            || r.destination
                .iter()
                .any(|c| inbound_ips.iter().any(|&ip| c.contains(ip)))
        {
            inbound.rules.push(rule.clone());
        }
        let matches_forward = r.destination.is_empty()
            || r.destination.iter().any(|c| {
                proxies
                    .iter()
                    .any(|&(real, mapped)| c.overlaps(&mapped.unwrap_or(real)))
            });
        if matches_forward {
            let mut forward_rule = rule;
            if !r.destination.is_empty() {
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
                forward_rule.destination_ips = encode(&dsts);
            }
            forward.rules.push(forward_rule);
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
            protocol: "tcp".into(),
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
        for invalid in [
            "",
            "123e4567-e89b-12d3-a456-426614174000",
            "::1",
            "10.0.0.1/24",
            "10.0.0.0/024",
            "10.0.0.0/+24",
            "10.0.0.0/33",
        ] {
            assert!(targets(&[invalid.into()]).is_err(), "{invalid}");
        }
        assert!(targets(&[]).is_err());
        assert!(targets(&["*".into(), "10.0.0.1".into()]).is_err());
        assert!(targets(&["*".into()]).unwrap().is_empty());
        assert!(targets(&["0.0.0.0/0".into(), "10.0.0.1/32".into()]).is_ok());
        for bad in [
            " ", "0", "65536", "+22", "3-1", "1-", "1,2,", "1,,2", "3-4-5",
        ] {
            assert!(ports(bad, Protocol::Tcp).is_err(), "{bad}");
            assert!(ports(bad, Protocol::Udp).is_err(), "{bad}");
        }
        for proto in [Protocol::Any, Protocol::Icmp] {
            assert!(ports("53", proto).is_err());
            assert!(ports("", proto).unwrap().is_empty());
        }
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
