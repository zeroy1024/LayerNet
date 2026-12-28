//! Never pass gateway-supplied configuration lines through to wg-quick.
use super::{ApiError, ApiResult, Blueprint, VpnClient, VpnNetwork, profile_routes};
use base64::{Engine, engine::general_purpose::STANDARD};
use layernet_easytier::policy::Portal;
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
    network: Option<&VpnNetwork>,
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
    let override_routes = profile_routes(draft, network, client);
    let mut allowed = Vec::new();
    for cidr in routes.split(',').map(str::trim) {
        crate::validation::range(cidr).map_err(|_| invalid())?;
        if override_routes.is_none() {
            // Legacy clients inherit live routes only inside the published set.
            if cidr != draft.cidr
                && !draft
                    .policy
                    .routes
                    .iter()
                    .any(|r| r.enabled && r.advertised() == cidr)
            {
                return Err(invalid());
            }
            allowed.push(cidr);
        }
    }
    let routes = override_routes.unwrap_or_else(|| allowed.join(", "));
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
        let mut client = VpnClient {
            ip: "10.1.0.2".into(),
            ..Default::default()
        };
        let private = STANDARD.encode([1; 32]);
        let public = STANDARD.encode([2; 32]);
        let text = format!(
            "[Interface]\nPrivateKey = {private}\nAddress = 10.1.0.2/32\n\n[Peer]\nPublicKey = {public}\nAllowedIPs = 10.1.0.0/24\nEndpoint = 0.0.0.0:51820 # replace wildcard with the public address\nPersistentKeepalive = 25\n"
        );
        let export = |input: &str| render(input, &draft, &portal, None, &client);
        let result = export(&text.replace('\n', "\r\n")).unwrap();
        assert!(result.contains("Endpoint = vpn.example.org:1234\n"));
        assert!(!result.contains('#'));
        for bad in [
            text.replace("[Peer]", "PostUp = invalid\n[Peer]"),
            text.replace("[Interface]", "[Interface]\n[Interface]"),
            text.replace("Address = ", "Address = 10.1.0.2/32\nAddress = "),
            text.replace(&private, "invalid"),
            text.replace("10.1.0.2", "10.1.0.3"),
            text.replace("10.1.0.0/24", "10.2.0.0/24"),
            text.replace("51820", "51821"),
            text.replace("PersistentKeepalive = 25", ""),
            format!("{text}[Peer]\n"),
        ] {
            assert!(export(&bad).is_err());
        }
        client.allowed_ips.push("10.1.0.1/32".into());
        let scoped = render(&text, &draft, &portal, None, &client).unwrap();
        assert!(scoped.contains("AllowedIPs = 10.1.0.1/32\n"));
    }
}
