//! Translate a Tailscale-style map to a reviewable proposal. The source URL,
//! response body and any query parameters never enter the saved policy.
use crate::error::ApiResult;
use layernet_core::policy::DerpEndpoint;
use layernet_easytier::policy::normalize_derp_url;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    net::IpAddr,
    time::Duration,
};
use url::{Host, Url};

const MAX_BYTES: usize = 1024 * 1024;
// JSON-encoded string wrapper. The decoded text is limited independently.
pub const REQUEST_LIMIT: usize = MAX_BYTES * 2 + 1024;
const TOO_LARGE: &str = "DERP Map 不能超过 1 MiB";
const BAD_SOURCE: &str = "请输入 DERP Map JSON 或不含凭据和片段的公网 HTTPS 地址";
const FAILED: &str = "无法下载 DERP Map，请检查域名、证书和地址，或直接导入 JSON";
const INVALID: &str = "DERP Map 格式无效，请检查 Regions、RegionID 和 Nodes";

#[derive(Serialize)]
pub struct DerpMapResult {
    pub endpoints: Vec<DerpEndpoint>,
    pub skipped: usize,
}

#[derive(Deserialize)]
struct Map {
    #[serde(rename = "Regions")]
    regions: BTreeMap<u32, Region>,
}

#[derive(Deserialize)]
struct Region {
    #[serde(rename = "RegionID")]
    id: u32,
    #[serde(rename = "RegionName", default)]
    name: Option<String>,
    #[serde(rename = "RegionCode", default)]
    code: Option<String>,
    #[serde(rename = "Nodes")]
    nodes: Vec<Node>,
}

#[derive(Deserialize)]
struct Node {
    #[serde(rename = "RegionID")]
    id: u32,
    #[serde(rename = "HostName")]
    host: String,
    #[serde(rename = "DERPPort", default)]
    port: u16,
    #[serde(rename = "STUNOnly", default)]
    stun_only: bool,
    #[serde(rename = "InsecureForTests", default)]
    insecure: bool,
}

fn parse(input: &[u8]) -> ApiResult<DerpMapResult> {
    if input.len() > MAX_BYTES {
        return Err(TOO_LARGE.into());
    }
    let map: Map = serde_json::from_slice(input.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(input))
        .map_err(|_| INVALID)?;
    if map.regions.len() > 256 {
        return Err("DERP Map 最多支持 256 个区域".into());
    }
    let mut seen = HashSet::new();
    let mut endpoints = Vec::new();
    let mut skipped = 0;
    for (id, region) in map.regions {
        if id == 0 || region.id != id || region.nodes.len() > 32 {
            return Err("区域编号须与 RegionID 一致且大于零，每区最多 32 个节点".into());
        }
        let name = [region.name.as_deref(), region.code.as_deref()]
            .into_iter()
            .flatten()
            .map(str::trim)
            .find(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| format!("区域 {id}"));
        if name.chars().count() > 80 || name.chars().any(char::is_control) {
            return Err("DERP 地区名称不能含控制字符或超过 80 个字符".into());
        }
        for node in region.nodes {
            if node.stun_only {
                skipped += 1;
                continue;
            }
            if node.id != id
                || node.insecure
                || node.host.is_empty()
                || !node
                    .host
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.'))
            {
                return Err("DERP 节点区域、HostName 或 TLS 验证设置无效".into());
            }
            let port = if node.port == 0 { 443 } else { node.port };
            let url = normalize_derp_url(&format!("derp://{}:{port}", node.host))?;
            if !seen.insert(url.clone()) {
                skipped += 1;
                continue;
            }
            endpoints.push(DerpEndpoint {
                url,
                region: Some(name.clone()),
                enabled: true,
            });
        }
    }
    if endpoints.is_empty() {
        return Err("地图中没有可用的 DERP 中继节点".into());
    }
    Ok(DerpMapResult { endpoints, skipped })
}

// Apply the same public-only address policy as ET Web 2.7.2 to the map
// download. Configured DERP servers themselves may be on a private network.
fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            !v.is_private()
                && !v.is_loopback()
                && !v.is_link_local()
                && !v.is_documentation()
                && !matches!(
                    v.octets(),
                    [0 | 224..=255, ..]
                        | [100, 64..=127, ..]
                        | [192, 0, 0, _]
                        | [192, 88, 99, _]
                        | [198, 18..=19, ..]
                )
        }
        IpAddr::V6(v) => {
            matches!(v.segments()[0], 0x2000..=0x3fff)
                && !matches!(
                    v.segments(),
                    [0x2001, 0..=0x1ff | 0xdb8, ..] | [0x2002, ..] | [0x3fff, ..]
                )
        }
    }
}

fn source_url(source: &str) -> ApiResult<Url> {
    let url = Url::parse(source).map_err(|_| BAD_SOURCE)?;
    let authority = source
        .split_once("://")
        .map(|(_, v)| v.split(['/', '?', '#']).next().unwrap_or_default())
        .ok_or(BAD_SOURCE)?;
    if url.scheme() != "https"
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || authority.is_empty()
        || authority.contains('@')
        || source.contains('\\')
        || source.chars().any(|c| c.is_whitespace() || c.is_control())
        || url.port() == Some(0)
    {
        return Err(BAD_SOURCE.into());
    }
    Ok(url)
}

async fn fetch(url: Url) -> ApiResult<Vec<u8>> {
    let port = url.port().unwrap_or(443);
    let host = url.host().ok_or(BAD_SOURCE)?;
    let addresses: Vec<_> = match host {
        Host::Domain(name) => tokio::net::lookup_host((name, port))
            .await
            .map_err(|_| FAILED)?
            .collect(),
        Host::Ipv4(ip) => vec![(ip, port).into()],
        Host::Ipv6(ip) => vec![(ip, port).into()],
    };
    if addresses.is_empty() {
        return Err(FAILED.into());
    }
    if !addresses.iter().all(|a| public(a.ip())) {
        return Err("DERP Map 下载地址必须全部解析到公网 IP。内网地图请以文件或 JSON 导入".into());
    }
    // Pin the checked answers without replacing the URL hostname used by TLS.
    let mut builder = reqwest::Client::builder()
        .https_only(true)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none());
    if let Host::Domain(name) = host {
        builder = builder.resolve_to_addrs(name, &addresses);
    }
    let mut response = builder
        .build()
        .map_err(|_| FAILED)?
        .get(url)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .map_err(|_| FAILED)?;
    if response.status().is_redirection() {
        return Err("不跟随重定向，请填写直接返回地图的 HTTPS 地址".into());
    }
    if !response.status().is_success() {
        return Err(FAILED.into());
    }
    if response
        .content_length()
        .is_some_and(|n| n > MAX_BYTES as u64)
    {
        return Err(TOO_LARGE.into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| FAILED)? {
        if chunk.len() > MAX_BYTES - bytes.len() {
            return Err(TOO_LARGE.into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

pub async fn import(source: &str) -> ApiResult<DerpMapResult> {
    if source.len() > MAX_BYTES {
        return Err(TOO_LARGE.into());
    }
    let source = source.trim().trim_start_matches('\u{feff}').trim_start();
    if source.starts_with('{') {
        return parse(source.as_bytes());
    }
    let url = source_url(source)?;
    static DOWNLOADS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
    let _permit = DOWNLOADS
        .try_acquire()
        .map_err(|_| "其他地图正在下载，请稍后再试")?;
    let bytes = tokio::time::timeout(Duration::from_secs(10), fetch(url))
        .await
        .map_err(|_| "下载 DERP Map 超时，请检查地址或导入本地文件")??;
    parse(&bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn expands_regions_in_order_and_skips_stun_and_duplicates() {
        let map = json!({"Regions":{
            "8":{"RegionID":8,"RegionName":"香港","Nodes":[
                {"RegionID":8,"HostName":"a.example","DERPPort":443},
                {"RegionID":8,"HostName":"b.example","DERPPort":8443},
                {"RegionID":8,"HostName":"stun.example","STUNOnly":true}]},
            "1":{"RegionID":1,"RegionCode":"home","Nodes":[{"RegionID":1,"HostName":"A.example","DERPPort":0}]}
        }});
        let result = parse(&serde_json::to_vec(&map).unwrap()).unwrap();
        assert_eq!(result.skipped, 2);
        assert_eq!(result.endpoints.len(), 2);
        assert_eq!(result.endpoints[0].region.as_deref(), Some("home"));
        assert_eq!(result.endpoints[0].url, "derp://a.example:443");
        assert_eq!(result.endpoints[1].url, "derp://b.example:8443");
        assert_eq!(result.endpoints[1].region.as_deref(), Some("香港"));
    }

    #[test]
    fn invalid_map_is_never_partially_imported() {
        for bad in [
            json!({"RegionID":2,"HostName":"other.example"}),
            json!({"RegionID":1,"HostName":"test.example","InsecureForTests":true}),
            json!({"RegionID":1,"HostName":"name:443/path"}),
            json!({"RegionID":1,"HostName":"host","DERPPort":65536}),
        ] {
            let map = json!({"Regions":{"1":{"RegionID":1,"Nodes":[{"RegionID":1,"HostName":"valid.test"},bad]}}});
            assert!(parse(&serde_json::to_vec(&map).unwrap()).is_err());
        }
        assert!(parse(&vec![b' '; MAX_BYTES + 1]).is_err());
    }

    #[tokio::test]
    async fn reject_non_public_or_ambiguous_sources_before_connecting() {
        for src in [
            "http://example.org/map",
            "file:///etc/hosts",
            "https://user@host.example/map",
            "https://@host.example/",
            "https://host.example:0",
            "https://example.org/#q",
            "https://127.1/",
            "https://[::1]/",
            "https://[::ffff:127.0.0.1]/",
            "https://192.168.2.1/",
        ] {
            assert!(import(src).await.is_err(), "{src}");
        }
        for blocked in [
            "0.0.0.0",
            "192.0.2.42",
            "100.64.5.2",
            "169.254.169.254",
            "198.19.0.1",
            "224.0.0.2",
            "fd01::1",
            "2001:db8::1",
            "2002::1",
            "fe80::1",
        ] {
            assert!(!public(blocked.parse().unwrap()), "{blocked}");
        }
        for allowed in ["1.1.1.1", "2606:4700:4700::1111"] {
            assert!(public(allowed.parse().unwrap()));
        }
    }
}
