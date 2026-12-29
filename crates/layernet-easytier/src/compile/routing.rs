use super::vpn::vpn_subnet;
use super::{InstancePlan, NetworkConfig, Outcome, advanced, firewall};
use easytier_proto::common::Ipv4Inet;
use std::collections::HashSet;

// ET manual routes replace automatic proxy routes. Only synthesize a list
// while VPN return routes or active exclusions require it. Keep that derived
// list out of the saved policy so future announcements can still be added.
pub(super) fn apply_managed_routes(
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

pub(super) fn proxies(
    d: &InstancePlan<'_>,
    config: &mut NetworkConfig,
) -> Outcome<Vec<firewall::ForwardRoute>> {
    let p = d.policy;
    let id = d.node_id;
    let mut forward_routes = Vec::new();
    // Exit traffic can target any IPv4 address. Keep all matching ACL rules
    // on this node without advertising a default route to other members.
    if config.enable_exit_node == Some(true) {
        forward_routes.push(firewall::ForwardRoute {
            real: "0.0.0.0/0".into(),
            mapped: None,
        });
    }
    for route in p.routes_on(id) {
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
    Ok(forward_routes)
}

fn proxy(real: &str, mapped: Option<&str>) -> Outcome<(Ipv4Inet, Option<Ipv4Inet>)> {
    let cidr = advanced::ipv4_network(real)?;
    let mapped = mapped.map(advanced::ipv4_network).transpose()?;
    if mapped.is_some_and(|other| other.network_length != cidr.network_length) {
        return Err("代理网段与映射网段的前缀长度必须相同");
    }
    Ok((cidr, mapped))
}

pub(super) fn read_proxy(value: &str) -> Outcome<(Ipv4Inet, Option<Ipv4Inet>)> {
    match value.split_once("->") {
        Some((real, mapped)) => proxy(real, Some(mapped)),
        None => proxy(value, None),
    }
}
