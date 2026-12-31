//! Resolve runtime-only identities within the same transaction as machine binding.
use crate::database::{Target, Transaction};
use layernet_core::{Subnet, engine::Desired, policy::Policy};
use std::{collections::BTreeMap, net::Ipv4Addr, sync::Arc};

async fn portal_key(
    tx: &mut Transaction,
    network: &str,
    node: &str,
    policy: &Policy,
) -> anyhow::Result<Option<String>> {
    let vpn_key = if let Some(portal) = policy.portals_on(node).next() {
        let stored = tx.portal_key(network, &portal.id).await?;
        Some(if let Some(value) = stored {
            crate::auth::check_key_32(&value, "VPN 入口密钥")?;
            value
        } else {
            use base64::{Engine, engine::general_purpose::STANDARD};
            let key = STANDARD.encode(crate::auth::random_bytes::<32>()?);
            tx.add_portal_key(network, &portal.id, &key).await?;
            key
        })
    } else {
        None
    };
    Ok(vpn_key)
}

async fn identity_keys(
    tx: &mut Transaction,
    network: &str,
    node: &str,
    policy: &Policy,
) -> anyhow::Result<BTreeMap<String, String>> {
    // Private keys are never part of a public blueprint. A member can
    // change roles, so also retain its old grant for ownership checks.
    let own_grant = format!("grant/{node}");
    let opts = &policy.network_options;
    let mut required = std::collections::BTreeSet::new();
    if !opts.credentials.contains_key(node) {
        required.insert(format!("node/{node}"));
    }
    required.extend(opts.credentials.keys().map(|id| format!("grant/{id}")));
    let mut identity_keys = std::collections::BTreeMap::new();
    let mut subjects = required.iter().collect::<Vec<_>>();
    subjects.push(&own_grant);
    let stored = tx.subject_keys(network, &subjects).await?;
    for (subject, key) in stored {
        crate::auth::check_key_32(&key, "ET 节点身份密钥")?;
        required.remove(&subject);
        identity_keys.insert(subject, key);
    }
    for subject in required {
        use base64::{Engine, engine::general_purpose::STANDARD};
        let key = STANDARD.encode(crate::auth::random_bytes::<32>()?);
        tx.add_identity_key(network, &subject, &key).await?;
        identity_keys.insert(subject, key);
    }
    Ok(identity_keys)
}

pub(super) async fn build(tx: &mut Transaction, t: Target, retry: bool) -> anyhow::Result<Desired> {
    let mut policy: Policy =
        serde_json::from_str(&t.policy).map_err(|_| anyhow::anyhow!("无效网络策略"))?;
    if !policy.network_options.credentials.is_empty() {
        let revoked = tx.revoked_nodes(&t.network_id).await?;
        for id in revoked {
            policy.network_options.credentials.remove(&id);
        }
    }
    let addresses = tx.addresses(&t.network_id).await?;
    crate::auth::check_plaintext_secret(&t.network_secret, "网络密钥")?;
    let network_secret = t.network_secret;
    let vpn_key = portal_key(tx, &t.network_id, &t.id, &policy).await?;
    let identity_keys = identity_keys(tx, &t.network_id, &t.id, &policy).await?;
    Ok(Desired {
        retry,
        retired_grant_public: t.retired_grant_public,
        identity_keys,
        network_id: t.network_id.clone(),
        policy: Arc::new(policy),
        addresses: Arc::new(addresses),
        vpn_key,
        instance_id: t.instance_id.parse()?,
        node_id: t.id.parse()?,
        observing: t.observing,
        network_name: match t.et_name {
            Some(name) => {
                crate::auth::check_plaintext_secret(&name, "ET 网络名")?;
                name
            }
            None => format!("ln-{}", t.network_id),
        },
        network_secret,
        hostname: t.name,
        ip: t.ip.parse::<Ipv4Addr>()?,
        prefix: Subnet::parse(&t.cidr).map_err(anyhow::Error::msg)?.prefix,
        mtu: t.effective_mtu.try_into()?,
        revision: t.revision,
    })
}
