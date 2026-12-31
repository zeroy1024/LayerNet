//! Never pass gateway-supplied configuration lines through to wg-quick.
use super::{ApiError, ApiResult};
use crate::domain::Blueprint;
use base64::{Engine, engine::general_purpose::STANDARD};
use layernet_core::policy::{Portal, VpnClient, VpnNetwork};
use std::net::SocketAddr;

fn invalid() -> ApiError {
    ApiError::Conflict("入口返回的 WireGuard 配置与当前策略不符，已阻止导出")
}

fn key(value: &str) -> ApiResult<&str> {
    let mut bytes = [0; 32];
    if STANDARD.decode_slice(value, &mut bytes) != Ok(32) || bytes == [0; 32] {
        return Err(invalid());
    }
    Ok(value)
}

pub(super) fn render(
    text: &str,
    draft: &Blueprint,
    portal: &Portal,
    network: &VpnNetwork,
    client: &VpnClient,
) -> ApiResult<String> {
    let endpoint = portal
        .endpoint
        .as_deref()
        .ok_or(ApiError::Conflict("请先配置外部可达的 VPN 接入地址"))?;
    // The saved endpoint was validated on publication. Only accept ET 2.7.2's
    // two sections and fixed fields, exactly once, including its listener comment.
    let mut lines = text.lines().filter(|line| !line.is_empty());
    let mut field = |prefix: &str| {
        lines
            .next()
            .and_then(|s| s.strip_prefix(prefix))
            .ok_or_else(invalid)
    };
    if !field("[Interface]")?.is_empty() {
        return Err(invalid());
    }
    let private = key(field("PrivateKey = ")?)?;
    let address = format!("{}/32", client.ip);
    if field("Address = ")? != address || !field("[Peer]")?.is_empty() {
        return Err(invalid());
    }
    let public = key(field("PublicKey = ")?)?;
    let routes = field("AllowedIPs = ")?;
    let listener = field("Endpoint = ")?;
    let listener = listener
        .strip_suffix(" # replace wildcard with the public address")
        .unwrap_or(listener);
    if !listener
        .parse::<SocketAddr>()
        .is_ok_and(|a| a.port() == portal.listen_port)
        || field("PersistentKeepalive = ")? != "25"
        || lines.next().is_some()
    {
        return Err(invalid());
    }
    for cidr in routes.split(',').map(str::trim) {
        // ET 2.7.2 prints single-host proxy announcements without /32.
        // Normalize only the readback and retain the published range checks.
        let host;
        let cidr = if cidr.contains('/') {
            cidr
        } else {
            host = format!("{cidr}/32");
            &host
        };
        crate::domain::validation::range(cidr).map_err(|_| invalid())?;
    }
    let routes = draft.vpn_profile_routes(network, client).join(", ");
    Ok(format!(
        "[Interface]\nPrivateKey = {private}\nAddress = {address}\n\n[Peer]\nPublicKey = {public}\nAllowedIPs = {routes}\nEndpoint = {endpoint}\nPersistentKeepalive = 25\n"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn security_wireguard_exports_only_validated_fields() {
        let draft = Blueprint {
            name: "test".into(),
            cidr: "10.1.0.0/24".into(),
            mtu: 1380,
            nodes: vec![],
            policy: Default::default(),
        };
        let portal = Portal {
            listen_port: 51820,
            endpoint: Some("vpn.example.org:1234".into()),
            ..Default::default()
        };
        let network = VpnNetwork {
            cidr: "10.2.0.0/24".into(),
            ..Default::default()
        };
        let mut client = VpnClient {
            ip: "10.2.0.2".into(),
            ..Default::default()
        };
        let private = STANDARD.encode([1; 32]);
        let public = STANDARD.encode([2; 32]);
        let text = format!(
            "[Interface]\nPrivateKey = {private}\nAddress = 10.2.0.2/32\n\n[Peer]\nPublicKey = {public}\nAllowedIPs = 10.1.0.0/24\nEndpoint = 0.0.0.0:51820 # replace wildcard with the public address\nPersistentKeepalive = 25\n"
        );
        let export = |input: &str| render(input, &draft, &portal, &network, &client);
        let result = export(&text.replace('\n', "\r\n")).unwrap();
        assert!(result.contains("Endpoint = vpn.example.org:1234\n"));
        assert!(!result.contains('#'));
        assert!(result.contains("AllowedIPs = 10.1.0.0/24, 10.2.0.0/24"));
        let injected = export(&text.replace("10.1.0.0/24", "10.3.0.0/24")).unwrap();
        assert_eq!(injected, result);
        for host in ["10.3.0.8", "10.3.0.8/32", "100.64.1.8"] {
            let readback = text.replace("10.1.0.0/24", &format!("10.1.0.0/24, {host}"));
            assert!(export(&readback).unwrap() == result);
        }
        for bad in [
            text.replace("[Peer]", "PostUp = invalid\n[Peer]"),
            text.replace("[Interface]", "[Interface]\n[Interface]"),
            text.replace("Address = ", "Address = 10.2.0.2/32\nAddress = "),
            text.replace(&private, "invalid"),
            text.replace("10.2.0.2", "10.1.0.3"),
            text.replace("10.1.0.0/24", "bad-cidr"),
            text.replace("10.1.0.0/24", "203.0.113.1"),
            text.replace("10.1.0.0/24", "10.3.0.8/24"),
            text.replace("51820", "51821"),
            text.replace("PersistentKeepalive = 25", ""),
            format!("{text}[Peer]\n"),
        ] {
            assert!(export(&bad).is_err());
        }
        client.allowed_ips.push("10.1.0.1/32".into());
        let scoped = render(&text, &draft, &portal, &network, &client).unwrap();
        assert!(scoped.contains("AllowedIPs = 10.1.0.1/32\n"));
    }
}
