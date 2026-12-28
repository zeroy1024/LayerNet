//! Network-wide ET settings. Secrets are injected only into an outgoing RPC,
//! never into a policy, preview, event, import or history snapshot.
use crate::{Desired, compile::InstancePlan, derp::Derp};
use easytier_core::config::{dns::compile_dns, normalize_secure_mode_config};
use easytier_proto::{
    api::manage::{ManagedCredentialConfig, NetworkConfig, NetworkPeerConfig},
    common::SecureModeConfig,
    core_config::{
        DnsConfigRaw, DnsRecordRaw, DnsRecordType, DnsZoneConfigRaw, RepeatedDnsRecordRaw,
        RepeatedDnsZoneConfigRaw,
    },
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

type Result<T> = std::result::Result<T, &'static str>;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NetworkOptions {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub derp: Option<Derp>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub client_dhcp: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dns: Option<Dns>,
    // Omitted in old snapshots. Explicit false is a
    // downgrade request, distinct from a managed network's omitted default.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "secure_flag"
    )]
    pub secure_mode: Option<bool>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub peer_keys: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub credentials: BTreeMap<String, Grant>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Grant {
    pub expiry_unix: i64,
    pub allow_relay: bool,
    pub reusable: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Dns {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub domain: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub zones: Vec<Zone>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Zone {
    pub origin: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ttl: Option<u32>,
    pub records: Vec<Record>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Record {
    pub name: String,
    pub kind: String,
    pub value: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ttl: Option<u32>,
}

impl Dns {
    fn raw(&self) -> Result<DnsConfigRaw> {
        if self.zones.len() > 64 || self.zones.iter().map(|z| z.records.len()).sum::<usize>() > 1024
        {
            return Err("每个网络最多 64 个 DNS 区域、1024 条记录");
        }
        let mut items = Vec::new();
        for zone in &self.zones {
            let mut records = Vec::new();
            for r in &zone.records {
                let kind = DnsRecordType::from_str_name(&r.kind)
                    .filter(|v| *v as i32 != 0)
                    .ok_or("DNS 记录类型无效")?;
                if r.name.trim().is_empty() || r.value.is_empty() || r.value.len() > 4096 {
                    return Err("DNS 记录需填写名称和记录值，记录值最多 4096 字节");
                }
                records.push(DnsRecordRaw {
                    name: r.name.clone(),
                    r#type: kind as i32,
                    ttl: r.ttl,
                    value: Some(r.value.clone()),
                });
            }
            items.push(DnsZoneConfigRaw {
                origin: zone.origin.clone(),
                ttl: zone.ttl,
                records: Some(RepeatedDnsRecordRaw { items: records }),
            });
        }
        Ok(DnsConfigRaw {
            domain: self.domain.clone(),
            zone: (!items.is_empty()).then_some(RepeatedDnsZoneConfigRaw { items }),
        })
    }
}

fn secure_flag<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> std::result::Result<Option<bool>, D::Error> {
    bool::deserialize(input).map(Some)
}

impl NetworkOptions {
    pub fn secure(&self) -> bool {
        self.secure_mode == Some(true)
    }

    pub fn is_empty(&self) -> bool {
        !self.client_dhcp
            && self.derp.is_none()
            && self.dns.is_none()
            && !self.secure()
            && self.peer_keys.is_empty()
            && self.credentials.is_empty()
    }

    pub fn validate(&self, peers: &[String], addresses: &BTreeMap<String, String>) -> Result<()> {
        if let Some(derp) = &self.derp {
            derp.active_urls(self.secure())?;
        }
        if let Some(dns) = &self.dns {
            let raw = dns.raw()?;
            if raw.domain.is_none() && raw.zone.is_none() {
                return Err("请指定 DNS 域名或区域");
            }
            compile_dns(&raw)
                .map_err(|_| "DNS 域名或记录无效，请检查区域、记录值、重复记录和同组 TTL")?;
        }
        if !self.secure() && (!self.peer_keys.is_empty() || !self.credentials.is_empty()) {
            return Err("绑定对端公钥和节点凭证需要先启用网络安全模式");
        }
        for (url, key) in &self.peer_keys {
            if !peers.contains(url) {
                return Err("绑定公钥的对端地址不存在");
            }
            let entry = SecureModeConfig {
                enabled: true,
                local_public_key: Some(key.clone()),
                ..Default::default()
            };
            if entry.public_key().is_err() {
                return Err("对端公钥必须是 32 字节的 Base64 编码");
            }
        }
        if !self.credentials.is_empty() && self.credentials.len() >= addresses.len() {
            return Err("请至少保留一个使用网络身份的正式节点");
        }
        for (id, grant) in &self.credentials {
            if !addresses.contains_key(id) || !(1..=253402300799).contains(&grant.expiry_unix) {
                return Err("凭证所属节点或到期时间无效");
            }
        }
        Ok(())
    }
}

// Use the published subnet, including an optional address translation, for
// each delegated proxy. A credential is tied to exactly one managed member.
pub(super) fn grants(policy: &crate::policy::Policy) -> Vec<ManagedCredentialConfig> {
    policy
        .network_options
        .credentials
        .iter()
        .map(|(id, grant)| ManagedCredentialConfig {
            credential_id: id.clone(),
            expiry_unix: grant.expiry_unix,
            reusable: Some(grant.reusable),
            allow_relay: grant.allow_relay,
            allowed_proxy_cidrs: policy
                .routes
                .iter()
                .filter(|r| r.enabled && r.node_id == *id)
                .map(|r| r.advertised().to_owned())
                .collect(),
            ..Default::default()
        })
        .collect()
}

pub(super) fn apply(d: &InstancePlan<'_>, c: &mut NetworkConfig) -> Result<()> {
    let opts = &d.policy.network_options;
    if crate::derp::has_derp(c) {
        return Err("DERP 地址请在网络 DERP 配置中管理，不能添加为手动对端");
    }
    c.dns = opts.dns.as_ref().map(Dns::raw).transpose()?;
    if opts.secure() {
        c.secure_mode = Some(SecureModeConfig {
            enabled: true,
            ..Default::default()
        });
        if !opts.credentials.contains_key(d.node_id) {
            c.managed_credentials = grants(d.policy);
        }
        if !opts.peer_keys.is_empty() {
            c.peers = d
                .policy
                .peers_for(d.node_id)
                .zip(&c.peer_urls)
                .map(|(src, uri)| NetworkPeerConfig {
                    uri: uri.clone(),
                    peer_public_key: opts.peer_keys.get(src).cloned(),
                })
                .collect();
        }
    }
    if let Some(derp) = &opts.derp {
        derp.apply(opts.secure(), opts.credentials.contains_key(d.node_id), c)?;
    }
    Ok(())
}

pub(super) fn attach_identity(d: &Desired, c: &mut NetworkConfig) -> Result<()> {
    if let Some(mode) = &mut c.secure_mode {
        let id = d.node_id.to_string();
        let label = if d.policy.network_options.credentials.contains_key(&id) {
            if c.vpn_portal_config.is_some() {
                return Err("使用节点凭证的节点不能启用 WireGuard VPN 入口，请改用正式节点");
            }
            c.network_secret = None;
            format!("grant/{id}")
        } else {
            format!("node/{id}")
        };
        mode.local_private_key = Some(
            d.identity_keys
                .get(&label)
                .ok_or("缺少安全模式的节点密钥")?
                .clone(),
        );
        *mode = normalize_secure_mode_config(mode.clone()).map_err(|_| "节点身份密钥无效")?;
        for grant in &mut c.managed_credentials {
            grant.credential_secret = d
                .identity_keys
                .get(&format!("grant/{}", grant.credential_id))
                .ok_or("缺少托管凭证")?
                .clone();
        }
    }
    Ok(())
}

pub(super) fn changed(c: &NetworkConfig, t: &NetworkConfig) -> bool {
    let pins = |cfg: &NetworkConfig| {
        cfg.peers
            .iter()
            .filter(|p| p.peer_public_key.is_some())
            .cloned()
            .collect::<Vec<_>>()
    };
    c.dns != t.dns
        || c.secure_mode != t.secure_mode
        || c.managed_credentials != t.managed_credentials
        || pins(c) != pins(t)
}

#[cfg(test)]
mod tests {
    use super::*;
    use easytier_core::config::api_input::NetworkConfigExt;

    #[test]
    fn validate_dns_before_publication_and_preserve_key_pins() {
        let dns = Dns {
            domain: Some("home.test".into()),
            zones: vec![Zone {
                origin: "home.test".into(),
                ttl: Some(300),
                records: vec![Record {
                    name: "files".into(),
                    kind: "A".into(),
                    ttl: None,
                    value: "10.42.0.2".into(),
                }],
            }],
        };
        let key = normalize_secure_mode_config(SecureModeConfig {
            enabled: true,
            ..Default::default()
        })
        .unwrap()
        .local_public_key
        .unwrap();
        let url = String::from("tcp://10.2.4.2:11010");
        let mut options = NetworkOptions {
            secure_mode: Some(true),
            peer_keys: BTreeMap::from([(url.clone(), key.clone())]),
            dns: Some(dns.clone()),
            ..Default::default()
        };
        assert!(
            options
                .validate(std::slice::from_ref(&url), &Default::default())
                .is_ok()
        );
        assert!(options.validate(&[], &Default::default()).is_err());
        let net = NetworkConfig {
            networking_method: Some(easytier_proto::api::manage::NetworkingMethod::Manual as i32),
            dns: Some(dns.raw().unwrap()),
            peers: vec![NetworkPeerConfig {
                uri: url.clone(),
                peer_public_key: Some(key),
            }],
            ..Default::default()
        };
        let mut returned = NetworkConfig::new_from_config(net.gen_config().unwrap()).unwrap();
        assert!(!changed(&returned, &net));
        returned.peers[0].peer_public_key = None;
        assert!(changed(&returned, &net));
        options.dns.as_mut().unwrap().zones[0].records[0].value = "bad".into();
        assert!(options.validate(&[url], &Default::default()).is_err());
    }
}
