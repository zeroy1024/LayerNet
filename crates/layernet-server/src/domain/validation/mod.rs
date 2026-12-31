//! Check resources in a fixed order. IDs and listening sockets are shared
//! across resource types, including when a preview is requested.
mod connectivity;
mod routes;
mod vpn;

use crate::error::ApiResult;
use layernet_core::{network_name, policy::Policy};
use layernet_easytier::policy::validate_firewall;
use std::collections::{BTreeMap, HashSet};
use uuid::Uuid;

pub(crate) use routes::range;
type Ports<'a> = HashSet<(&'a str, &'a str, u16)>;

pub fn uuid(id: &str) -> ApiResult<()> {
    if !Uuid::parse_str(id).is_ok_and(|value| !value.is_nil() && value.to_string() == id) {
        return Err("资源 ID 必须是有效的非空 UUID".into());
    }
    Ok(())
}

pub fn validate(
    p: &Policy,
    network: &str,
    addresses: &BTreeMap<String, String>,
) -> ApiResult<Vec<String>> {
    validate_against(p, network, addresses, None)
}

// Validate every field even in previews. Limit advice to the settings the
// operator is changing, without comparing translated warning strings.
pub(crate) fn validate_against(
    p: &Policy,
    network: &str,
    addresses: &BTreeMap<String, String>,
    previous: Option<&Policy>,
) -> ApiResult<Vec<String>> {
    if p.routes.len() > 512
        || p.services.len() > 512
        || p.firewall.objects.len() > 256
        || p.firewall.rules.len() > 512
        || p.vpn.len() > 128
        || p.vpn_networks.len() > 128
        || p.peers.len() > 32
    {
        return Err("单次发布超过资源上限".into());
    }
    let mut warnings = vec![];

    let mut ports = connectivity::validate(p, addresses, previous, &mut warnings)?;
    let mut ids: HashSet<String> = addresses.keys().cloned().collect();
    let mut register = |id: &str, name: &str| -> ApiResult<()> {
        uuid(id)?;
        if network_name(name)? != name || !ids.insert(id.to_owned()) {
            return Err("资源名称有首尾空白，或资源 ID 重复".into());
        }
        Ok(())
    };
    let ranges = routes::validate(p, network, &mut register)?;
    let assigned = vpn::validate(p, network, addresses, &ranges, &mut ports, &mut register)?;
    let targets_changed = previous.is_none_or(|old| {
        old.routes != p.routes || old.vpn != p.vpn || old.vpn_networks != p.vpn_networks
    });
    let mut wildcard = false;
    let mut custom = false;
    for s in &p.services {
        register(&s.id, &s.name)?;
        let local = addresses[&s.node_id]
            .parse()
            .map_err(|_| "节点 IP 不合法")?;
        let (bind, dst) = p.service_addresses(s, local, assigned.prefix)?;
        if s.enabled {
            if !ports.insert((&s.node_id, &s.protocol, s.bind_port)) {
                return Err("同一节点的服务与其他监听端口冲突".into());
            }
            let changed = previous.is_none_or(|old| {
                !old.services.iter().any(|prior| {
                    prior.id == s.id
                        && prior.enabled
                        && prior.node_id == s.node_id
                        && prior.protocol == s.protocol
                        && prior.bind_ip == s.bind_ip
                        && prior.bind_port == s.bind_port
                        && prior.target_ip == s.target_ip
                        && prior.target_port == s.target_port
                })
            });
            wildcard |= changed && bind.is_unspecified();
            custom |= changed && !bind.is_unspecified() && !bind.is_loopback() && bind != local;
            if (changed || targets_changed)
                && !assigned.targets.contains(&dst)
                && !ranges
                    .advertised
                    .iter()
                    .skip(1)
                    .any(|&(a, b)| (a..=b).contains(&u32::from(dst)))
            {
                warnings.push(format!(
                    "{} 的目标未匹配节点、已启用的子网路由或 VPN 设备",
                    s.name
                ))
            }
        }
    }
    if wildcard {
        warnings.push(
            "有服务监听全部 IPv4 接口，可能包含公网接口，请通过宿主机防火墙限制访问来源".into(),
        );
    }
    if custom {
        warnings.push(
            "有服务监听指定 IPv4 地址，请确认该地址已配置在监听节点上，并核对宿主机的来源限制"
                .into(),
        );
    }
    for o in &p.firewall.objects {
        register(&o.id, &o.name)?;
        if o.entries.len() > 128 || o.children.len() > 64 {
            return Err("单个地址对象的条目或嵌套子对象过多".into());
        }
    }
    for r in &p.firewall.rules {
        register(&r.id, &r.name)?;
        if r.sources.len() > 128
            || r.destinations.len() > 128
            || r.source_ports.len() > 512
            || r.ports.len() > 512
        {
            return Err("单条规则的来源、目标或端口过多".into());
        }
    }
    let firewall = validate_firewall(p)?;
    if previous.is_none_or(|old| old.firewall != p.firewall) {
        warnings.extend(firewall);
    }
    if p.firewall.default_action == "deny"
        && previous.is_none_or(|old| old.firewall.default_action != "deny")
    {
        warnings.push("默认拒绝将阻止未命中允许规则的新连接，请确认保留管理路径".into())
    }
    Ok(warnings)
}

#[cfg(test)]
mod tests {
    use super::*;
    use layernet_core::policy::Service;

    fn forwarding() -> (Policy, BTreeMap<String, String>) {
        let node = Uuid::new_v4().to_string();
        let addresses = BTreeMap::from([
            (node.clone(), "10.42.0.2".into()),
            (Uuid::new_v4().to_string(), "10.42.0.3".into()),
        ]);
        let mut p = Policy::default();
        p.services.push(Service {
            id: Uuid::new_v4().to_string(),
            name: "HTTP".into(),
            node_id: node,
            bind_ip: "0.0.0.0".into(),
            bind_port: 8080,
            target_ip: "10.42.0.3".into(),
            target_port: 8080,
            protocol: "tcp".into(),
            enabled: true,
        });
        (p, addresses)
    }

    #[test]
    fn service_binds_reserve_overlay_addresses_and_reject_invalid_endpoints() {
        let (mut p, addresses) = forwarding();
        let check = |p: &Policy| validate(p, "10.42.0.0/24", &addresses);
        assert!(check(&p).unwrap().iter().any(|w| w.contains("全部 IPv4")));
        p.services[0].target_ip = "10.42.0.2".into();
        assert!(check(&p).is_err()); // A wildcard listener includes this node's own IP.
        p.services[0].target_port = 80;
        for ip in [
            "::1",
            "localhost",
            "192.168.0.1/24",
            "0.1.2.3",
            "224.0.0.1",
            "240.0.0.1",
            "255.255.255.255",
            "10.42.0.3",
            "10.42.0.4",
        ] {
            p.services[0].bind_ip = ip.into();
            assert!(check(&p).is_err(), "{ip}");
        }
        p.services[0].bind_ip = "10.42.0.2".into();
        assert!(check(&p).is_ok());
        let mut moved = addresses.clone();
        moved.insert(p.services[0].node_id.clone(), "10.42.0.5".into());
        assert!(validate(&p, "10.42.0.0/24", &moved).is_err());
        p.services[0].bind_ip = "0.0.0.0".into();
        let mut other = p.services[0].clone();
        other.id = Uuid::new_v4().to_string();
        other.bind_ip = "192.168.1.8".into();
        p.services.push(other);
        assert!(check(&p).is_err());
        p.services[1].protocol = "udp".into();
        assert!(check(&p).unwrap().iter().any(|w| w.contains("指定 IPv4")));
        p.services[0].bind_port = 11010;
        assert!(check(&p).is_err());
    }

    #[test]
    fn only_virtual_binds_require_tun() {
        let (mut p, addresses) = forwarding();
        let check = |p: &Policy| validate(p, "10.42.0.0/24", &addresses);
        p.services[0].target_ip = "192.168.2.80".into();
        p.defaults.advanced.no_tun = Some(true);
        for ip in [
            "0.0.0.0",
            "127.0.0.1",
            "127.0.0.2",
            "192.168.1.8",
            "169.254.1.2",
            "203.0.113.8",
        ] {
            p.services[0].bind_ip = ip.into();
            assert!(check(&p).is_ok(), "{ip}");
        }
        p.services[0].bind_ip = "10.42.0.2".into();
        assert!(check(&p).is_err());
        p.services[0].enabled = false;
        assert!(check(&p).is_ok());
        p.services[0].enabled = true;
        p.services[0].bind_ip = "0.0.0.0".into();
        p.services[0].target_ip = "10.42.0.3".into();
        assert!(check(&p).is_ok());
    }
}
