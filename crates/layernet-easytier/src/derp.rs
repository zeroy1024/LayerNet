//! DERP entries are part of the persistent ET peer list, not transient
//! connectors. Region names are for the console only.
use std::collections::HashSet;

use easytier_core::config::{
    toml::{ConfigLoader, NetworkIdentity, PeerConfig, TomlConfig},
    validate_derp_config,
};
use easytier_proto::api::manage::{NetworkConfig, NetworkPeerConfig};
use serde::{Deserialize, Serialize};
use url::{Host, Url};

type Result<T> = std::result::Result<T, &'static str>;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Derp {
    pub enabled: bool,
    pub endpoints: Vec<DerpEndpoint>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DerpEndpoint {
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub region: Option<String>,
    pub enabled: bool,
}

/// Mirror the authority conversion in ET 2.7.2 connectivity/derp: DERP uses
/// HTTPS with a fixed /derp request path. Check the original authority before
/// URL normalization can discard an empty user, path components or a bad port.
pub fn normalize_derp_url(value: &str) -> Result<String> {
    const FORMAT: &str = "DERP 地址应为 derp://主机[:端口]，IPv6 地址请加方括号";
    let (scheme, rest) = value.split_once("://").ok_or(FORMAT)?;
    let authority = rest.strip_suffix('/').unwrap_or(rest);
    if !scheme.eq_ignore_ascii_case("derp")
        || value.len() > 266
        || authority.is_empty()
        || authority.ends_with(':')
        || authority.contains(['@', '/', '\\', '?', '#', '%'])
        || !authority.bytes().all(|c| c.is_ascii_graphic())
    {
        return Err(FORMAT);
    }
    let relay = Url::parse(&format!("https://{authority}/derp")).map_err(|_| FORMAT)?;
    let host = relay.host().ok_or(FORMAT)?;
    match host {
        Host::Domain(name) => {
            if name.len() > 253
                || name.split('.').any(|label| {
                    label.is_empty()
                        || label.len() > 63
                        || label.starts_with('-')
                        || label.ends_with('-')
                        || !label
                            .bytes()
                            .all(|c| c.is_ascii_alphanumeric() || c == b'-')
                })
            {
                return Err("DERP 域名无效，请检查每段域名的长度、字符和连字符位置");
            }
        }
        Host::Ipv4(ip) => {
            // The URL parser also accepts non-canonical numeric hostnames
            // (e.g. shortened IPv4). Never silently route to a different host.
            if authority.split(':').next() != Some(ip.to_string().as_str())
                || ip.is_unspecified()
                || ip.is_multicast()
                || ip.is_broadcast()
            {
                return Err("DERP 主机必须是有效的 IPv4 单播地址");
            }
        }
        Host::Ipv6(ip) if ip.is_unspecified() || ip.is_multicast() => {
            return Err("DERP 主机必须是有效的 IPv6 单播地址");
        }
        Host::Ipv6(_) => {}
    }
    let port = relay.port().unwrap_or(443);
    if port == 0 {
        return Err("DERP 端口必须在 1 至 65535 之间");
    }
    Ok(format!("derp://{host}:{port}"))
}

/// Check the actual ET identity, not a display name or sealed secret. ET
/// activates its own validator only when a DERP peer exists. This in-memory
/// probe never dials or retains any credentials.
pub fn validate_derp_identity(name: &str, secret: &str) -> Result<()> {
    let probe = TomlConfig::default();
    probe.set_network_identity(NetworkIdentity::new(name.into(), secret.into()));
    probe.set_peers(vec![PeerConfig {
        uri: Url::parse("derp://relay.invalid:443").expect("valid DERP validation endpoint"),
        peer_public_key: None,
    }]);
    validate_derp_config(&probe).map_err(|_| {
        "当前 EasyTier 网络身份不符合 DERP 要求。请检查网络名是否为 3–64 个字符且非常见名称，密钥需至少 16 字节并包含两类以上字符"
    })
}

impl Derp {
    pub(super) fn active_urls(&self, secure_mode: bool) -> Result<Vec<String>> {
        if self.enabled && !secure_mode {
            return Err("请先启用网络安全模式，再开启 DERP");
        }
        if self.endpoints.len() > 256 {
            return Err("每个网络最多配置 256 个 DERP 地址");
        }
        let mut seen = HashSet::new();
        let mut active = Vec::new();
        for endpoint in &self.endpoints {
            if endpoint.region.as_ref().is_some_and(|name| {
                name.trim().is_empty()
                    || name.chars().count() > 80
                    || name.chars().any(char::is_control)
            }) {
                return Err("DERP 地区名称不可为空、含控制字符或超过 80 个字符");
            }
            let url = normalize_derp_url(&endpoint.url)?;
            if !seen.insert(url.clone()) {
                return Err("DERP 地址重复，请检查主机名与端口");
            }
            if self.enabled && endpoint.enabled {
                active.push(url);
            }
        }
        if self.enabled && active.is_empty() {
            return Err("开启 DERP 至少需要一个启用的地址");
        }
        // ET maintains these endpoints concurrently. Sorting only this subset
        // avoids rebuilding for changes to their presentation order.
        active.sort_unstable();
        Ok(active)
    }

    pub(super) fn apply(
        &self,
        secure_mode: bool,
        credential: bool,
        config: &mut NetworkConfig,
    ) -> Result<()> {
        let urls = self.active_urls(secure_mode)?;
        if !credential {
            for uri in urls {
                // ET prefers structured peers whenever a public key was
                // supplied. Keep both projections complete without pinning
                // the TLS relay as an ordinary ET peer.
                if !config.peers.is_empty() {
                    config.peers.push(NetworkPeerConfig {
                        uri: uri.clone(),
                        peer_public_key: None,
                    });
                }
                config.peer_urls.push(uri);
            }
        }
        Ok(())
    }
}

pub(super) fn has_derp(config: &NetworkConfig) -> bool {
    config
        .peer_urls
        .iter()
        .any(|url| url.starts_with("derp://"))
}

// Preserve ordinary peer order and equality. DERP endpoints have no priority,
// and a readback may omit port 443 or include a trailing slash.
fn peer_list<'a>(urls: impl Iterator<Item = &'a str>) -> Result<(Vec<&'a str>, Vec<String>)> {
    let mut ordinary = Vec::new();
    let mut relays = Vec::new();
    for url in urls {
        if url
            .get(..7)
            .is_some_and(|s| s.eq_ignore_ascii_case("derp://"))
        {
            relays.push(normalize_derp_url(url)?);
        } else {
            ordinary.push(url);
        }
    }
    relays.sort_unstable();
    Ok((ordinary, relays))
}

pub(super) fn same_peers(current: &NetworkConfig, target: &NetworkConfig) -> bool {
    if current.peer_urls == target.peer_urls
        && (current.peers.is_empty()
            || current
                .peers
                .iter()
                .map(|peer| &peer.uri)
                .eq(&current.peer_urls))
    {
        return true;
    }
    if !has_derp(target) {
        return current.peer_urls == target.peer_urls
            && !current
                .peers
                .iter()
                .any(|peer| peer.uri.starts_with("derp://"));
    }
    let Ok(expected) = peer_list(target.peer_urls.iter().map(String::as_str)) else {
        return false;
    };
    peer_list(current.peer_urls.iter().map(String::as_str)).is_ok_and(|list| list == expected)
        && (current.peers.is_empty()
            || peer_list(current.peers.iter().map(|p| p.uri.as_str()))
                .is_ok_and(|list| list == expected))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::policy::NetworkOptions;

    #[test]
    fn normalizes_host_and_port_without_accepting_extra_url_parts() {
        for (input, expected) in [
            ("DERP://Relay.Example/", "derp://relay.example:443"),
            ("derp://10.42.0.1:1234", "derp://10.42.0.1:1234"),
            ("derp://[2001:0db8::1]/", "derp://[2001:db8::1]:443"),
            ("derp://[::1]:8443", "derp://[::1]:8443"),
        ] {
            assert_eq!(normalize_derp_url(input).unwrap(), expected);
        }
        for bad in [
            "https://relay.test/derp",
            "derp://",
            "derp:///relay",
            "derp://:443",
            "derp://relay:",
            "derp://relay:0",
            "derp://relay:65536",
            "derp://relay:abc",
            "derp://@relay",
            "derp://user:pass@relay",
            "derp://relay/path",
            "derp://relay/../",
            "derp://relay/%2e",
            "derp://relay?",
            "derp://relay/#",
            "derp://host name",
            "derp://host\n.test",
            "derp://bad_name",
            "derp://-bad",
            "derp://example..test",
            "derp://host-.test",
            "derp://2001:db8::1",
            "derp://[fe80::1%25eth0]",
            "derp://[::]",
            "derp://[ff02::1]",
            "derp://0.0.0.0",
            "derp://127.1",
            "derp://0x7f000001",
            "derp://255.255.255.255",
        ] {
            assert!(normalize_derp_url(bad).is_err(), "{bad}");
        }
        assert!(normalize_derp_url(&format!("derp://{}.test", "a".repeat(64))).is_err());
    }

    #[test]
    fn validates_inactive_entries_and_keeps_legacy_options_empty() {
        let legacy: NetworkOptions = serde_json::from_str("{}").unwrap();
        assert!(legacy.is_empty());
        assert_eq!(serde_json::to_string(&legacy).unwrap(), "{}");
        let validate = |derp: &Derp, secure_mode: bool| {
            NetworkOptions {
                derp: Some(derp.clone()),
                secure_mode: Some(secure_mode),
                ..Default::default()
            }
            .validate(&[], &Default::default())
        };
        let mut derp = Derp::default();
        assert!(validate(&derp, false).is_ok());
        derp.enabled = true;
        assert!(validate(&derp, true).is_err());
        derp.endpoints.push(DerpEndpoint {
            url: "derp://edge.test".into(),
            ..Default::default()
        });
        assert!(validate(&derp, true).is_err());
        derp.endpoints[0].enabled = true;
        assert!(validate(&derp, false).is_err());
        assert!(validate(&derp, true).is_ok());
        derp.endpoints.push(DerpEndpoint {
            url: "derp://EDGE.test:443/".into(),
            ..Default::default()
        });
        assert!(validate(&derp, true).is_err());
        derp.enabled = false;
        assert!(validate(&derp, true).is_err());
        derp.endpoints[1].url = "derp://other.test".into();
        for invalid in ["".into(), " ".into(), "a\nb".into(), "中".repeat(81)] {
            derp.endpoints[1].region = Some(invalid);
            assert!(validate(&derp, true).is_err());
        }
        derp.endpoints[1].region = Some("中".repeat(80));
        derp.endpoints.extend((2..256).map(|i| DerpEndpoint {
            url: format!("derp://node-{i}.test"),
            ..Default::default()
        }));
        assert!(validate(&derp, true).is_ok());
        derp.endpoints.push(DerpEndpoint {
            url: "derp://last.test".into(),
            ..Default::default()
        });
        assert!(validate(&derp, true).is_err());
    }

    #[test]
    fn official_identity_validator_rejects_weak_or_common_inputs() {
        let secret = uuid::Uuid::new_v4().to_string();
        assert!(validate_derp_identity("home-net", &secret).is_ok());
        for name in ["ab", "DEFAULT", " vpn ", "EasyTier", &"a".repeat(65)] {
            assert!(validate_derp_identity(name, &secret).is_err());
        }
        for weak in ["short1", "alllowercasecharacters"] {
            let message = validate_derp_identity("home-net", weak).unwrap_err();
            assert!(!message.contains(weak));
        }
    }
}
