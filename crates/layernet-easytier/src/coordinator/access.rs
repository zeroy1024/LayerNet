//! Only a successful LayerNet management authorization creates an entry.
//! Peer traffic and background graph refreshes can never grant permissions.
use std::collections::HashMap;

use anyhow::{Context, Result, ensure};
use easytier_core::config::normalize_secure_mode_config;
use easytier_proto::common::SecureModeConfig;

use super::{Desired, link::Link};

pub(super) type Key = [u8; 32];

#[derive(Default)]
pub(super) struct Access(HashMap<String, HashMap<Key, Permit>>);

struct Permit {
    node: String,
    name: String,
    revision: i64,
    links: Vec<Link>,
}

impl Drop for Permit {
    fn drop(&mut self) {
        for link in &self.links {
            link.close();
        }
    }
}

fn identity(d: &Desired, node: &str) -> Result<Option<Key>> {
    // Managed grants are shared with other administrators. Only a formal
    // member's own, independent node key qualifies as a coordinator identity.
    if d.observing || d.policy.network_options.credentials.contains_key(node) {
        return Ok(None);
    }
    ensure!(
        d.policy.network_options.secure(),
        "Gateway 要求网络安全模式"
    );
    let private = d
        .identity_keys
        .get(&format!("node/{node}"))
        .context("Gateway 缺少节点身份")?;
    let mode = SecureModeConfig {
        enabled: true,
        local_private_key: Some(private.clone()),
        ..Default::default()
    };
    let public = normalize_secure_mode_config(mode)
        .and_then(|m| m.public_key())
        .map_err(|_| anyhow::anyhow!("Gateway 节点身份无效"))?;
    Ok(Some(*public.as_bytes()))
}

impl Access {
    pub(super) fn authorize(&mut self, d: &Desired) -> Result<()> {
        let node = d.node_id.to_string();
        let key = identity(d, &node);
        let Ok(Some(public)) = key else {
            self.revoke(&d.network_id, &node);
            return key.map(|_| ());
        };
        let permits = self.0.entry(d.network_id.clone()).or_default();
        if let Some(old) = permits.get_mut(&public)
            && old.node == node
            && old.name == d.network_name
        {
            // A heartbeat or an unrelated policy edit must not disconnect ET.
            old.revision = d.revision;
            return Ok(());
        }
        permits.retain(|_, p| p.node != node);
        ensure!(!permits.contains_key(&public), "Gateway 身份被多个节点共用");
        permits.insert(
            public,
            Permit {
                node,
                name: d.network_name.clone(),
                revision: d.revision,
                links: Vec::new(),
            },
        );
        Ok(())
    }

    pub(super) fn revoke(&mut self, network: &str, node: &str) {
        if let Some(permits) = self.0.get_mut(network) {
            permits.retain(|_, p| p.node != node);
            if permits.is_empty() {
                self.0.remove(network);
            }
        }
    }

    pub(super) fn remove(&mut self, network: &str) {
        self.0.remove(network);
    }

    pub(super) fn current(&self, d: &Desired) -> bool {
        let node = d.node_id.to_string();
        self.0.get(&d.network_id).is_some_and(|permits| {
            permits
                .values()
                .any(|p| p.node == node && p.name == d.network_name && p.revision == d.revision)
        })
    }

    pub(super) fn register(
        &mut self,
        network: &str,
        name: &str,
        key: &Key,
        link: Link,
    ) -> Result<()> {
        let permit = self
            .0
            .get_mut(network)
            .and_then(|permits| permits.get_mut(key))
            .filter(|p| p.name == name)
            .context("Gateway 身份未获授权")?;
        permit.links.retain(Link::open);
        permit.links.push(link);
        Ok(())
    }
}
