//! The model shared by the controller and its network engine. No wire types.
//! Planning can only see public inputs. Identity material is supplied at runtime.
use crate::policy::Policy;
use std::{net::Ipv4Addr, sync::Arc};
use uuid::Uuid;

/// Only the variable, non-secret fields of a node's target configuration.
pub struct InstancePlan<'a> {
    pub policy: &'a Policy,
    pub node_id: &'a str,
    pub hostname: &'a str,
    pub ip: Ipv4Addr,
    pub prefix: u8,
    pub mtu: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Impact {
    Unchanged,
    Patch,
    Rebuild,
}

impl InstancePlan<'_> {
    // Each portal id owns an independent private key. Compare key identity
    // without creating, decrypting, or exposing any key during a preview.
    fn portal_id(&self) -> Option<&str> {
        self.policy
            .vpn
            .iter()
            .find(|v| v.enabled && v.node_id == self.node_id)
            .map(|v| v.id.as_str())
    }

    fn uses_credential(&self) -> bool {
        self.policy
            .network_options
            .credentials
            .contains_key(self.node_id)
    }

    pub fn changes_identity(&self, old: &Self) -> bool {
        self.portal_id() != old.portal_id() || self.uses_credential() != old.uses_credential()
    }
}

// Do not derive Debug or Serialize for values holding the network secret.
#[derive(Clone)]
pub struct Desired {
    pub network_id: String,
    pub instance_id: Uuid,
    pub node_id: Uuid,
    pub observing: bool,
    pub network_name: String,
    pub network_secret: String,
    pub hostname: String,
    pub ip: Ipv4Addr,
    pub prefix: u8,
    pub mtu: u32,
    pub revision: i64,
    /// Explicit operator retry for this revision on the current connection.
    pub retry: bool,
    pub policy: Arc<Policy>,
    pub addresses: Arc<std::collections::BTreeMap<String, String>>,
    pub vpn_key: Option<String>,
    /// For checking this member's saved instance only. Never issued to peers.
    pub retired_grant_public: Option<String>,
    pub identity_keys: std::collections::BTreeMap<String, String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Observed {
    pub hostname: String,
    pub ip: Ipv4Addr,
    pub mtu: u32,
}
