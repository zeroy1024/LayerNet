//! Reconcile only the managed Gateway. Manual peers belong to the ET configuration.
use crate::{Desired, Handler, coordinator::Endpoint};
use easytier_core::rpc::bidirect::BidirectRpcManager;
use easytier_proto::{
    api::{
        config::{
            ConfigPatchAction, ConfigRpcClientFactory, InstanceConfigPatch, PatchConfigRequest,
            UrlPatch,
        },
        instance::{
            ConnectorManageRpcClientFactory, InstanceIdentifier, ListConnectorRequest,
            instance_identifier::Selector,
        },
    },
    common::Url,
    rpc_types::controller::BaseController,
};
use std::{collections::BTreeSet, net::SocketAddrV4};
use tokio::sync::watch;
use uuid::Uuid;

type Targets = BTreeSet<String>;

// The fragment is local URL metadata, never a routing destination. It survives
// ListConnector and cannot be set by LayerNet's manual address form/API. This
// lets a restarted controller retract only its own prior dynamic connectors.
fn owned(url: &str, suffix: &str) -> Option<String> {
    // Only Gateway can introduce a DNS endpoint. Never broaden the
    // previous numeric-address marker to claim arbitrary hostnames.
    if let Some(bare) = url
        .strip_suffix("-dns")
        .and_then(|u| u.strip_suffix(suffix))
    {
        let host = bare.strip_prefix("tcp://")?;
        return (host.parse::<SocketAddrV4>().is_err()
            && crate::coordinator::valid_authority(host))
        .then(|| bare.to_owned());
    }
    // Older servers also tagged TCP/UDP node addresses. Remove those on
    // the first sync after upgrade, even when Gateway is disabled.
    let bare = url.strip_suffix(suffix)?;
    let (transport, socket) = bare.split_once("://")?;
    let addr = socket.parse::<SocketAddrV4>().ok()?;
    (matches!(transport, "tcp" | "udp") && addr.port() != 0 && addr.to_string() == socket)
        .then(|| bare.to_owned())
}

fn timeout() -> BaseController {
    BaseController {
        timeout_ms: 1800,
        ..Default::default()
    }
}

async fn listed(
    rpc: &BidirectRpcManager,
    instance: InstanceIdentifier,
    suffix: &str,
) -> Option<Targets> {
    let client = rpc
        .rpc_client()
        .scoped_client::<ConnectorManageRpcClientFactory<BaseController>>(1, 1, String::new());
    let reply = client
        .list_connector(
            timeout(),
            ListConnectorRequest {
                instance: Some(instance),
            },
        )
        .await
        .ok()?;
    Some(
        reply
            .connectors
            .iter()
            .filter_map(|item| owned(&item.url.as_ref()?.url, suffix))
            .collect(),
    )
}

fn changes(want: &Targets, actual: &Targets, suffix: &str) -> Vec<UrlPatch> {
    let make = |action: ConfigPatchAction, url: &str| UrlPatch {
        action: action as i32,
        url: Some(Url {
            url: if url
                .strip_prefix("tcp://")
                .is_some_and(|s| s.parse::<SocketAddrV4>().is_err())
            {
                format!("{url}{suffix}-dns")
            } else {
                format!("{url}{suffix}")
            },
        }),
    };
    want.difference(actual)
        .map(|url| make(ConfigPatchAction::Add, url))
        .chain(
            actual
                .difference(want)
                .map(|url| make(ConfigPatchAction::Remove, url)),
        )
        .collect()
}

fn target<'a>(address: Option<&'a str>, mut manual: impl Iterator<Item = &'a String>) -> Targets {
    let Some(address) = address else {
        return Targets::new();
    };
    let normalize = |v: &str| {
        v.parse::<Url>()
            .ok()
            .map(|u| u.url.trim_end_matches('/').to_owned())
            .unwrap_or_else(|| v.trim_end_matches('/').to_owned())
    };
    let gateway = normalize(address);
    if manual.any(|v| normalize(v) == gateway) {
        Targets::new()
    } else {
        Targets::from([address.to_owned()])
    }
}

pub(super) async fn sync(
    rpc: &BidirectRpcManager,
    handler: &dyn Handler,
    session: Uuid,
    d: &Desired,
    updates: &watch::Receiver<Option<Desired>>,
    endpoint: Option<&Endpoint<'_>>,
) -> bool {
    let want = target(
        endpoint.filter(|e| e.peer_id.is_some()).map(|e| e.address),
        d.policy.peers_for(&d.node_id.to_string()),
    );
    let instance = InstanceIdentifier {
        selector: Some(Selector::Id(d.instance_id.into())),
    };
    let suffix = format!("#layernet-{}", d.node_id);
    let Some(actual) = listed(rpc, instance.clone(), &suffix).await else {
        return false;
    };
    let connectors = changes(&want, &actual, &suffix);
    if connectors.is_empty() {
        return true;
    }
    if !handler.can_patch_connectors(session, d.revision).await
        || crate::reconcile::superseded(updates, d.revision)
    {
        return false;
    }
    let client = rpc
        .rpc_client()
        .scoped_client::<ConfigRpcClientFactory<BaseController>>(1, 1, String::new());
    let request = PatchConfigRequest {
        instance: Some(instance.clone()),
        patch: Some(InstanceConfigPatch {
            connectors,
            ..Default::default()
        }),
    };
    // A timeout can follow a successful write. Always re-read, never assume
    // the patch failed or replay it without seeing the new runtime list.
    let _result = client.patch_config(timeout(), request).await;
    let final_set = listed(rpc, instance, &suffix).await;
    final_set.as_ref() == Some(&want)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_gateway_can_be_added_and_manual_peers_take_precedence() {
        let url = "tcp://gateway.test:22020";
        let manual = [format!("{url}/")];
        assert!(target(Some(url), manual.iter()).is_empty());
        assert_eq!(
            target(Some(url), std::iter::empty()),
            Targets::from([url.to_string()])
        );
        let old = Targets::from(["udp://10.1.2.4:11010".into(), "tcp://10.1.2.3:11010".into()]);
        let delta = changes(&target(None, manual.iter()), &old, "#layernet-local");
        assert_eq!(delta.len(), 2);
        assert!(
            delta
                .iter()
                .all(|p| p.action == ConfigPatchAction::Remove as i32)
        );
    }

    #[test]
    fn gateway_dns_marker_roundtrips_without_claiming_manual_entries() {
        let suffix = "#layernet-local";
        let fqdn = "tcp://coord.example.net:22020";
        let want = Targets::from([fqdn.to_owned()]);
        let add = changes(&want, &Targets::new(), suffix);
        let installed = &add[0].url.as_ref().unwrap().url;
        assert_eq!(owned(installed, suffix).as_deref(), Some(fqdn));
        assert_eq!(changes(&Targets::new(), &want, suffix)[0].url, add[0].url);
        assert!(owned(fqdn, suffix).is_none());
        assert!(owned(installed, "#layernet-other").is_none());
        assert!(owned(&format!("{fqdn}{suffix}"), suffix).is_none());
    }

    #[test]
    fn deltas_protect_unowned_urls_and_do_not_replay_successful_writes() {
        let marker = "#layernet-local";
        let target = "tcp://10.1.2.3:11010";
        assert!(owned(target, marker).is_none());
        assert!(owned(&format!("{target}#layernet-other"), marker).is_none());
        assert!(owned("tcp://other:11010#layernet-local", marker).is_none());
        let want = Targets::from([target.to_owned()]);
        let old = Targets::from(["tcp://10.1.2.4:11010".into()]);
        let delta = changes(&want, &old, marker);
        assert_eq!(delta.len(), 2);
        assert_eq!(delta[0].action, ConfigPatchAction::Add as i32);
        assert_eq!(delta[1].action, ConfigPatchAction::Remove as i32);
        assert_eq!(
            owned(&delta[0].url.as_ref().unwrap().url, marker).as_deref(),
            Some(target)
        );
        assert!(changes(&want, &want, marker).is_empty());
    }
}
