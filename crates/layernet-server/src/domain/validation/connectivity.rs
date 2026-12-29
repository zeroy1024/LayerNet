use super::{ApiResult, Policy, Ports};
use layernet_core::policy::Advanced;
use layernet_easytier::policy::{
    protocol_default_port, validate_advanced, validate_network_options,
};
use std::collections::{BTreeMap, HashSet};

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

pub(super) fn validate<'a>(
    p: &Policy,
    addresses: &'a BTreeMap<String, String>,
    previous: Option<&Policy>,
    warnings: &mut Vec<String>,
) -> ApiResult<Ports<'a>> {
    validate_network_options(&p.network_options, &p.peers, addresses)?;
    let mesh = p.listen_port.unwrap_or(11010);
    let mut ports = HashSet::new();
    let mut direct_only = false;
    let mut inactive_exit = false;
    let mut socks = false;
    let mut proxy_input = false;
    let mut encryption = HashSet::new();
    for id in std::iter::once(None).chain(addresses.keys().map(Some)) {
        let effective = p.resolved_settings(id.map(String::as_str))?;
        let a = &effective.advanced;
        proxy_input |= a.disable_kcp_input == Some(false) || a.disable_quic_input == Some(false);
        validate_advanced(a)?;
        if a.disable_p2p == Some(true) && a.p2p_only == Some(true) {
            direct_only = true;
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
            encryption.insert(
                a.encryption_algorithm
                    .clone()
                    .unwrap_or_else(|| "aes-gcm".into()),
            );
        }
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
    for id in p.node_references() {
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
    Ok(ports)
}
