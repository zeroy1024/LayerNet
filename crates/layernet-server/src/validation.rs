use crate::error::ApiResult;
use layernet_core::{Subnet, network_name};
use layernet_easytier::policy::{
    Advanced, MAX_VPN_PORTAL_CLIENTS, Policy, VpnClient, protocol_default_port, validate_firewall,
};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    net::Ipv4Addr,
};
use uuid::Uuid;

pub(crate) fn range(s: &str) -> ApiResult<(u32, u32)> {
    let (ip, len) = s.split_once('/').ok_or("请输入 IPv4 CIDR")?;
    let ip = ip.parse::<Ipv4Addr>().map_err(|_| "请输入 IPv4 网络地址")?;
    let prefix = len.parse::<u8>().map_err(|_| "路由前缀无效")?;
    if prefix == 0 || prefix > 32 || !ip.is_private() {
        return Err("路由仅支持私有 IPv4 网段".into());
    }
    let mask = u32::MAX.checked_shr(prefix.into()).unwrap_or(0);
    let start = u32::from(ip);
    if start & mask != 0
        || s != format!("{ip}/{prefix}")
        || !Ipv4Addr::from(start | mask).is_private()
    {
        return Err("请填写规范的私有网络地址及前缀".into());
    }
    Ok((start, start | mask))
}
pub fn uuid(id: &str) -> ApiResult<()> {
    if !Uuid::parse_str(id).is_ok_and(|value| !value.is_nil() && value.to_string() == id) {
        return Err("资源 ID 必须是有效的非空 UUID".into());
    }
    Ok(())
}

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
    mesh: Subnet,
    ips: &mut HashSet<Ipv4Addr>,
    routes: &[(u32, u32)],
    originals: &[(&str, u32, u32)],
    register: &mut impl FnMut(&str, &str) -> ApiResult<()>,
) -> ApiResult<()> {
    let mut ranges = routes.to_vec();
    let mut capacity = HashMap::new();
    for portal in &policy.vpn {
        capacity.insert(portal.id.as_str(), MAX_VPN_PORTAL_CLIENTS);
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

    let mut validate_client = |client: &VpnClient,
                               pool: Subnet,
                               portal: &str,
                               names: &mut HashSet<String>|
     -> ApiResult<()> {
        register(&client.id, &client.name)?;
        if !names.insert(client.name.to_lowercase()) {
            return Err("VPN 设备名称重复".into());
        }
        if client.enabled {
            let available = capacity.get_mut(portal).ok_or("VPN 入口不存在")?;
            *available = available
                .checked_sub(1)
                .ok_or("同一入口合计最多启用 64 台 VPN 设备")?;
        }
        vpn_routes(&client.allowed_ips, &ranges)?;
        if client.ip.parse::<Ipv4Addr>().is_err() {
            return Err("VPN 设备需要明确填写虚拟 IP".into());
        }
        ips.insert(pool.allocate(Some(&client.ip), ips)?);
        Ok(())
    };
    for portal in &policy.vpn {
        let mut names = HashSet::new();
        for client in &portal.clients {
            if client.portal_id.is_some() {
                return Err("直属设备不能另选入口".into());
            }
            validate_client(client, mesh, &portal.id, &mut names)?;
        }
    }
    for network in &policy.vpn_networks {
        let pool = Subnet::parse(&network.cidr)?;
        vpn_routes(&network.allowed_ips, &ranges)?;
        let mut names = HashSet::new();
        for client in &network.clients {
            let portal = client
                .portal_id
                .as_ref()
                .filter(|id| network.portal_ids.contains(id))
                .ok_or("VPN 设备必须选择所属网络关联的一个入口")?;
            validate_client(client, pool, portal, &mut names)?;
        }
    }
    Ok(())
}

// Reserve transport sockets after merging the node override. A mapped
// listener is a published address, not a local bind. Ignore it here.
fn sockets(a: &Advanced, mesh: u16) -> ApiResult<HashSet<(&'static str, u16)>> {
    let mut entries = HashSet::new();
    if let Some(urls) = &a.listener_urls {
        let mut binds: Vec<(&str, u16, String)> = vec![];
        for value in urls {
            let url = url::Url::parse(value).map_err(|_| "监听地址无效")?;
            let proto = match url.scheme() {
                "wg" | "quic" | "udp" => "udp",
                "faketcp" => "faketcp",
                _ => "tcp",
            };
            let port = url
                .port()
                .or_else(|| protocol_default_port(url.scheme()))
                .ok_or("监听协议无效")?;
            let host = url.host_str().ok_or("缺少监听地址")?;
            let any = |s: &str| matches!(s, "0.0.0.0" | "[::]");
            if binds.iter().any(|(pr, n, h)| {
                *pr == proto
                    && *n == port
                    && (h == host
                        || (h.contains(':') == host.contains(':') && (any(h) || any(host))))
            }) {
                return Err("同一节点上多个组网监听地址冲突".into());
            }
            binds.push((proto, port, host.to_owned()));
            entries.insert((proto, port));
        }
    } else {
        entries.extend([("tcp", mesh), ("udp", mesh)]);
    }
    if let Some(port) = a.socks5_port.filter(|port| *port != 0)
        && !entries.insert(("tcp", port))
    {
        return Err("SOCKS5 端口与组网监听冲突".into());
    }
    Ok(entries)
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
    if !p.network_options.secure() {
        return Err("托管网络必须开启安全模式".into());
    }
    p.network_options.validate(&p.peers, addresses)?;
    let dynamic = p.network_options.client_dhcp;
    if dynamic && (!p.vpn.is_empty() || !p.vpn_networks.is_empty()) {
        return Err("WireGuard 设备需要固定地址池，请先移除 VPN 网络及入口或使用控制面分配".into());
    }
    let mesh = p.listen_port.unwrap_or(11010);
    let mut ports = HashSet::new();
    let mut direct_only = false;
    let mut inactive_exit = false;
    let mut insecure = false;
    let mut socks = false;
    let mut proxy_input = false;
    let mut encryption = HashSet::new();
    for id in std::iter::once(None).chain(addresses.keys().map(Some)) {
        let effective = p.resolved_settings(id.map(String::as_str))?;
        let a = &effective.advanced;
        proxy_input |= a.disable_kcp_input == Some(false) || a.disable_quic_input == Some(false);
        a.validate()?;
        if a.disable_p2p == Some(true) && a.p2p_only == Some(true) {
            direct_only = true;
        }
        if dynamic && a.exit_nodes.as_ref().is_some_and(|v| !v.is_empty()) {
            return Err("出口节点列表依赖固定虚拟 IP，请先清空或恢复控制面分配".into());
        }
        for exit in a.exit_nodes.iter().flatten() {
            let Some((gateway, _)) = addresses.iter().find(|(_, ip)| *ip == exit) else {
                return Err("出口地址应是当前网络中的节点虚拟 IP，请先更新出口列表".into());
            };
            inactive_exit |= p
                .defaults
                .effective(p.overrides.get(gateway))
                .advanced
                .enable_exit_node
                != Some(true);
        }
        {
            let reserved = sockets(a, mesh)?;
            if let Some(node) = id {
                ports.extend(
                    reserved
                        .into_iter()
                        .map(|(proto, port)| (node.as_str(), proto, port)),
                );
            }
            socks |= a.socks5_port.unwrap_or(0) > 0;
            insecure |= a.disable_encryption == Some(true)
                || a.encryption_algorithm.as_deref() == Some("xor");
            encryption.insert((
                a.disable_encryption.unwrap_or(false),
                a.encryption_algorithm
                    .clone()
                    .unwrap_or_else(|| "aes-gcm".into()),
            ));
        }
    }
    if insecure {
        return Err("托管网络不能关闭传输加密或使用 XOR".into());
    }
    if previous.is_none_or(|old| old.defaults != p.defaults || old.overrides != p.overrides) {
        if direct_only {
            warnings.push("同时关闭自动 P2P 并要求仅直连，没有现成直连的节点可能不可达".into());
        }
        if encryption.len() > 1 {
            warnings.push("节点间加密设置不一致，可能无法建立连接".into());
        }
        if inactive_exit {
            warnings.push("部分指定的出口节点尚未开启出口转发".into());
        }
        if proxy_input {
            warnings.push(
                "已允许 KCP 或 QUIC 代理入站。代理连接的来源地址可能不可信，请仅对可信节点开放。"
                    .into(),
            );
        }
        if socks {
            warnings.push("ET 的 SOCKS5 在所有 IPv4 接口监听，请确认宿主机限制了接入范围".into());
        }
    }
    if previous.is_none_or(|old| old.network_options.credentials != p.network_options.credentials)
        && p.network_options
            .credentials
            .values()
            .any(|g| g.expiry_unix <= crate::control::now())
    {
        warnings.push("有托管凭证已过期，对应节点可能无法建立新连接".into());
    }
    let mut ids: HashSet<String> = addresses.keys().cloned().collect();
    let mut register = |id: &str, name: &str| -> ApiResult<()> {
        uuid(id)?;
        if network_name(name)? != name || !ids.insert(id.to_owned()) {
            return Err("资源名称有首尾空白，或资源 ID 重复".into());
        }
        Ok(())
    };
    for id in p
        .overrides
        .keys()
        .chain(p.peer_owners.values())
        .chain(p.routes.iter().map(|r| &r.node_id))
        .chain(p.services.iter().map(|r| &r.node_id))
        .chain(p.vpn.iter().map(|r| &r.node_id))
    {
        if !addresses.contains_key(id) {
            return Err("配置引用了其他网络或不存在的节点".into());
        }
    }
    if mesh == 0 {
        return Err("组网监听端口不能为 0".into());
    }
    if p.peer_owners.keys().any(|url| !p.peers.contains(url)) {
        return Err("只能为已有的对端地址关联节点".into());
    }
    let mut owners = std::collections::HashMap::new();
    for peer in &p.peers {
        if peer.chars().any(|c| c.is_whitespace() || c.is_control()) {
            return Err("对端地址不能包含空白或控制字符".into());
        }
        let addr = url::Url::parse(peer).map_err(|_| "对端地址不是合法 URL")?;
        if addr.scheme() == "derp" {
            return Err("请在「设置 → 组网与中继」的 DERP 中继中管理此地址".into());
        }
        if !matches!(addr.scheme(), "udp" | "tcp" | "ws" | "wss" | "quic")
            || addr.host().is_none()
            || !addr.username().is_empty()
            || addr.password().is_some()
            || addr.query().is_some()
            || addr.fragment().is_some()
            || addr.port_or_known_default().unwrap_or_default() == 0
            || !matches!(addr.path(), "" | "/")
            || peer.len() > 260
        {
            return Err("对端地址只支持协议、主机及端口，不可含凭据".into());
        }
        let owner = p.peer_owners.get(peer);
        if owners.insert(addr, owner).is_some() {
            return Err("对端地址不能重复，请移除大小写或默认端口等价的重复条目".into());
        }
    }
    let mut routes = vec![range(network)?];
    let mut originals = Vec::new();
    for r in &p.routes {
        register(&r.id, &r.name)?;
        let real = range(&r.cidr)?;
        let seg = if let Some(mapped) = &r.mapped_cidr {
            let mapped = range(mapped)?;
            if mapped.1 - mapped.0 != real.1 - real.0 || mapped == real {
                return Err("子网映射须使用不同且等长的私有 IPv4 网段".into());
            }
            mapped
        } else {
            real
        };
        if r.enabled {
            if routes
                .iter()
                .any(|&(low, high)| seg.0 <= high && seg.1 >= low)
            {
                return Err("启用的路由与虚拟网络或其他路由重叠".into());
            }
            if originals.iter().any(|&(node, low, high)| {
                node == r.node_id.as_str() && real.0 <= high && real.1 >= low
            }) {
                return Err("同一节点不能代理相互重叠的实际网段".into());
            }
            originals.push((r.node_id.as_str(), real.0, real.1));
            routes.push(seg);
        }
    }
    let mut gateways = HashSet::new();
    let mut ips = addresses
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
        if !gateways.insert(v.node_id.as_str())
            || v.listen_port == 0
            || v.clients.len() > MAX_VPN_PORTAL_CLIENTS
        {
            return Err("每节点最多一个 VPN 入口，端口 1–65535，设备上限 64".into());
        }
        if v.enabled
            && p.network_options.secure()
            && p.network_options.credentials.contains_key(&v.node_id)
        {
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
    vpn_devices(p, subnet, &mut ips, &routes, &originals, &mut register)?;
    let mut wildcard = false;
    let mut custom = false;
    let targets_changed = previous.is_none_or(|old| {
        old.routes != p.routes || old.vpn != p.vpn || old.vpn_networks != p.vpn_networks
    });
    for s in &p.services {
        register(&s.id, &s.name)?;
        let local = addresses[&s.node_id]
            .parse()
            .map_err(|_| "节点 IP 不合法")?;
        let (bind, dst) = p.service_addresses(s, local, subnet.prefix)?;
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
                && !ips.contains(&dst)
                && !routes
                    .iter()
                    .skip(1)
                    .any(|&(a, b)| (a..=b).contains(&u32::from(dst)))
            {
                warnings.push(format!("{} 的目标尚无匹配节点或已启用路由", s.name))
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
    use layernet_easytier::policy::Service;

    fn forwarding() -> (Policy, BTreeMap<String, String>) {
        let node = Uuid::new_v4().to_string();
        let addresses = BTreeMap::from([
            (node.clone(), "10.42.0.2".into()),
            (Uuid::new_v4().to_string(), "10.42.0.3".into()),
        ]);
        let mut p = Policy::default();
        p.network_options.secure_mode = Some(true);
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
    fn only_virtual_binds_require_a_static_address_and_tun() {
        let (mut p, addresses) = forwarding();
        let check = |p: &Policy| validate(p, "10.42.0.0/24", &addresses);
        p.services[0].target_ip = "192.168.2.80".into();
        for (dhcp, no_tun) in [(true, false), (false, true), (true, true)] {
            p.network_options.client_dhcp = dhcp;
            p.defaults.advanced.no_tun = Some(no_tun);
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
        }
        p.services[0].bind_ip = "0.0.0.0".into();
        p.services[0].target_ip = "10.42.0.3".into();
        assert!(check(&p).is_err());
    }
}
