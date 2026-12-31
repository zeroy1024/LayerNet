use super::{ApiResult, Policy, Ports, range, routes::Subnets};
use layernet_core::Subnet;
use layernet_easytier::policy::MAX_VPN_PORTAL_CLIENTS;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    net::Ipv4Addr,
};

fn vpn_routes(values: &[String], ranges: &[(u32, u32)]) -> ApiResult<()> {
    if values.len() > 128 {
        return Err("VPN 路由最多 128 条".into());
    }
    for value in values {
        let (low, high) = range(value)?;
        if !ranges.iter().any(|&(a, b)| a <= low && high <= b) {
            return Err("VPN 路由需属于本网络、VPN 网段或已启用的代理网段".into());
        }
    }
    Ok(())
}

fn vpn_devices(
    policy: &Policy,
    targets: &mut HashSet<Ipv4Addr>,
    routes: &[(u32, u32)],
    originals: &[(&str, u32, u32)],
    register: &mut impl FnMut(&str, &str) -> ApiResult<()>,
) -> ApiResult<()> {
    let mut ranges = routes.to_vec();
    let mut capacity = HashMap::new();
    for portal in &policy.vpn {
        capacity.insert(portal.id.as_str(), (portal.enabled, MAX_VPN_PORTAL_CLIENTS));
    }
    // Reserve disabled pools too. A real subnet behind a mapped route must
    // stay reachable on its gateway, even though others see the alias.
    for network in &policy.vpn_networks {
        register(&network.id, &network.name)?;
        if network.clients.len() > 512 {
            return Err("单个 VPN 网络最多 512 台设备".into());
        }
        let (low, high) = range(&network.cidr)?;
        let overlaps = |a, b| low <= b && a <= high;
        if ranges.iter().any(|&(a, b)| overlaps(a, b))
            || originals.iter().any(|&(_, a, b)| overlaps(a, b))
        {
            return Err("VPN 地址池与 ET 网络、其他 VPN 地址池或已启用的代理网段重叠".into());
        }
        ranges.push((low, high));
        let mut seen = HashSet::new();
        for id in &network.portal_ids {
            if !capacity.contains_key(id.as_str()) || !seen.insert(id) {
                return Err("VPN 网络引用的接入节点不存在或重复".into());
            }
        }
    }

    for network in &policy.vpn_networks {
        let pool = Subnet::parse(&network.cidr)?;
        vpn_routes(&network.allowed_ips, &ranges)?;
        let mut names = HashSet::new();
        // Pools are disjoint. All devices reserve addresses in their pool,
        // while only active bindings provide forwarding targets.
        let mut reserved = HashSet::new();
        for client in &network.clients {
            register(&client.id, &client.name)?;
            if !network.portal_ids.contains(&client.portal_id) {
                return Err("VPN 设备必须选择所属网络关联的一个入口".into());
            }
            if !names.insert(client.name.to_lowercase()) {
                return Err("VPN 设备名称重复".into());
            }
            let (portal_enabled, available) = capacity
                .get_mut(client.portal_id.as_str())
                .ok_or("VPN 入口不存在")?;
            if client.enabled {
                *available = available
                    .checked_sub(1)
                    .ok_or("同一入口合计最多启用 64 台 VPN 设备")?;
            }
            vpn_routes(&client.allowed_ips, &ranges)?;
            if client.ip.parse::<Ipv4Addr>().is_err() {
                return Err("VPN 设备需要明确填写虚拟 IP".into());
            }
            let ip = pool.allocate(Some(&client.ip), &reserved)?;
            reserved.insert(ip);
            if client.enabled && network.enabled && *portal_enabled {
                targets.insert(ip);
            }
        }
    }
    Ok(())
}

pub(super) struct Assigned {
    pub prefix: u8,
    pub targets: HashSet<Ipv4Addr>,
}

pub(super) fn validate<'a>(
    p: &'a Policy,
    network: &str,
    addresses: &BTreeMap<String, String>,
    ranges: &Subnets<'_>,
    ports: &mut Ports<'a>,
    register: &mut impl FnMut(&str, &str) -> ApiResult<()>,
) -> ApiResult<Assigned> {
    let mut gateways = HashSet::new();
    let mut targets = addresses
        .values()
        .map(|s| s.parse::<Ipv4Addr>())
        .collect::<Result<HashSet<_>, _>>()
        .map_err(|_| "节点 IP 不合法")?;
    let subnet = Subnet::parse(network)?;
    if let Some(pool) = &p.ipv4_pool {
        let start = pool
            .start
            .parse::<Ipv4Addr>()
            .map_err(|_| "请填写自动分配起始地址")?;
        let end = pool
            .end
            .parse::<Ipv4Addr>()
            .map_err(|_| "请填写自动分配结束地址")?;
        subnet.allocate(Some(&pool.start), &HashSet::new())?;
        subnet.allocate(Some(&pool.end), &HashSet::new())?;
        if start > end {
            return Err("地址池起点不能晚于终点".into());
        }
    }
    for v in &p.vpn {
        register(&v.id, &v.name)?;
        if !gateways.insert(v.node_id.as_str()) || v.listen_port == 0 {
            return Err("每节点最多一个 VPN 入口，端口 1–65535".into());
        }
        if v.enabled && p.network_options.credentials.contains_key(&v.node_id) {
            return Err("使用节点凭证的节点不能启用 WireGuard VPN 入口，请改用正式节点".into());
        }
        if v.enabled && !ports.insert((v.node_id.as_str(), "udp", v.listen_port)) {
            return Err("VPN 端口与组网监听冲突".into());
        }
        if let Some(endpoint) = v.endpoint.as_ref() {
            let dest = endpoint
                .parse::<axum::http::uri::Authority>()
                .map_err(|_| "外部接入地址应为主机:端口")?;
            if endpoint.contains('@')
                || endpoint.len() > 260
                || dest.host().is_empty()
                || dest.port_u16().unwrap_or(0) == 0
                || matches!(dest.host(), "0.0.0.0" | "[::]")
            {
                return Err("请提供有效的 VPN 外部接入地址和端口".into());
            }
        }
    }

    vpn_devices(
        p,
        &mut targets,
        &ranges.advertised,
        &ranges.originals,
        register,
    )?;
    Ok(Assigned {
        prefix: subnet.prefix,
        targets,
    })
}
