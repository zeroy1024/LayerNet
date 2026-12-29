//! Read only whitelisted fields. Upstream management responses also contain
//! full configs, credentials and per-client VPN profiles.
#[cfg(test)]
mod tests;
mod topology;
use easytier_core::rpc::bidirect::BidirectRpcManager;
use easytier_proto::{
    api::{
        instance::{
            AclManageRpcClientFactory, GetAclStatsRequest, GetVpnPortalInfoRequest,
            InstanceIdentifier, VpnPortalClientState, VpnPortalInfo, VpnPortalRpcClientFactory,
            instance_identifier::Selector,
        },
        manage::NetworkInstanceRunningInfo,
    },
    rpc_types::controller::BaseController,
};
use serde_json::{Value, json};
use std::collections::HashMap;
use tokio::time::Instant;
use topology::topology;
pub(crate) use topology::{ChannelSamples, exclude_gateway};

use crate::{
    Desired,
    policy::{Policy, Portal},
};

pub(super) struct Snapshot {
    pub stats: Value,
    pub profiles: HashMap<String, String>,
}

fn vpn_snapshot(
    policy: &Policy,
    portal: &Portal,
    vpn: VpnPortalInfo,
    profiles: &mut HashMap<String, String>,
) -> Value {
    // A gateway can still report a device moved to another portal until it
    // receives the removal. Match both the assignment and its current IP.
    let assigned: HashMap<_, _> = policy
        .portal_clients(portal)
        .map(|(c, _)| (c.id.as_str(), c.ip.as_str()))
        .collect();
    let mut statuses = serde_json::Map::new();
    for client in vpn.clients {
        if assigned.get(client.name.as_str()).copied() != Some(client.virtual_ip.as_str()) {
            continue;
        }
        let state = match client.state() {
            VpnPortalClientState::Offline => "offline",
            VpnPortalClientState::Online => "online",
            VpnPortalClientState::Connecting => "connecting",
            VpnPortalClientState::Error => "error",
            _ => "unknown",
        };
        statuses.insert(
            client.name.clone(),
            json!({"state":state,"ip":client.virtual_ip}),
        );
        if !client.client_config.is_empty() {
            profiles.insert(client.name, client.client_config);
        }
    }
    Value::Object(statuses)
}

pub(super) async fn collect(
    rpc: &BidirectRpcManager,
    info: &NetworkInstanceRunningInfo,
    d: &Desired,
    sampled_at: Instant,
    channels: &mut ChannelSamples,
    (latency_first, relay_peer): (bool, Option<u32>),
    verified: bool,
) -> Snapshot {
    let id = d.node_id.to_string();
    let mut stats = topology(
        info,
        latency_first,
        d.instance_id,
        sampled_at,
        channels,
        relay_peer,
        verified,
    );
    let mut profiles = HashMap::new();
    let instance = Some(InstanceIdentifier {
        selector: Some(Selector::Id(d.instance_id.into())),
    });
    let timeout = || BaseController {
        timeout_ms: 1500,
        ..Default::default()
    };
    let acl = rpc
        .rpc_client()
        .scoped_client::<AclManageRpcClientFactory<BaseController>>(1, 1, String::new());
    if let Ok(reply) = acl
        .get_acl_stats(
            timeout(),
            GetAclStatsRequest {
                instance: instance.clone(),
            },
        )
        .await
        && let Some(acl) = reply.acl_stats
    {
        // A single user rule can compile into Inbound, Forward, and multiple protocol rules.
        let mut totals = HashMap::<String, (u64, u64)>::new();
        for entry in acl.rules {
            if let (Some(rule), Some(counter)) = (entry.rule, entry.stat) {
                let rule_id = rule.name.split(':').next().unwrap_or(&rule.name);
                if d.policy
                    .firewall
                    .rules
                    .iter()
                    .any(|r| r.id == rule_id && r.enabled)
                {
                    let values = totals.entry(rule_id.to_owned()).or_default();
                    values.0 = values.0.saturating_add(counter.packet_count);
                    values.1 = values.1.saturating_add(counter.byte_count);
                }
            }
        }
        stats["firewall"] = Value::Object(
            totals
                .into_iter()
                .map(|(id, (packets, bytes))| (id, json!({"packets":packets,"bytes":bytes})))
                .collect(),
        );
    }
    if let Some(portal) = d.policy.portals_on(&id).next() {
        let vpn = rpc
            .rpc_client()
            .scoped_client::<VpnPortalRpcClientFactory<BaseController>>(1, 1, String::new());
        if let Ok(reply) = vpn
            .get_vpn_portal_info(timeout(), GetVpnPortalInfoRequest { instance })
            .await
            && let Some(vpn) = reply.vpn_portal_info
        {
            stats["vpn"] = vpn_snapshot(&d.policy, portal, vpn, &mut profiles);
        }
    }
    Snapshot { stats, profiles }
}
