use super::{Desired, Publication, Sample, reconcile, superseded};
use crate::{Handler, telemetry};
use easytier_core::rpc::bidirect::BidirectRpcManager;
use easytier_proto::{
    api::manage::WebClientServiceClientFactory, rpc_types::controller::BaseController,
};
use std::time::Duration;
use tokio::{sync::watch, time::Instant};
use uuid::Uuid;

pub(crate) async fn worker(
    rpc: &BidirectRpcManager,
    session: Uuid,
    handler: &dyn Handler,
    mut updates: watch::Receiver<Option<Desired>>,
) {
    let client = rpc
        .rpc_client()
        .scoped_client::<WebClientServiceClientFactory<BaseController>>(1, 1, String::new());
    let mut previous = None;
    let mut publication = Publication::default();
    let mut channels = telemetry::ChannelSamples::default();
    // Clean old managed connectors once per session, then skip RPCs for manual-only clients.
    let mut cleanup_pending = true;
    while updates.changed().await.is_ok() {
        let Some(desired) = updates.borrow_and_update().clone() else {
            break;
        };
        let revision = desired.revision;
        if previous.is_some_and(|(last, next)| last == revision && Instant::now() < next) {
            continue;
        }
        let started = Instant::now();
        publication.rebuilt = false;
        let attempted = publication.revision != Some(revision);
        let result = reconcile(rpc, client.as_ref(), &desired, &updates, &mut publication).await;
        handler.reconcile_observed(
            started.elapsed(),
            publication.rebuilt,
            publication.failure.is_some() && publication.revision == Some(revision) && attempted,
        );
        if superseded(&updates, revision) {
            continue;
        }
        let result = match result {
            Ok(Sample {
                verification,
                mut info,
                latency_first,
            }) => {
                let sampled_at = Instant::now();
                let can_sync = verification.is_ok();
                let gateway = handler.gateway();
                let endpoint = match &gateway {
                    Some(service)
                        if !desired.observing
                            && can_sync
                            && !desired
                                .policy
                                .network_options
                                .credentials
                                .contains_key(&desired.node_id.to_string()) =>
                    {
                        Some(service.endpoint(&desired).await)
                    }
                    _ => None,
                };
                // Even when publication or verification failed, an existing
                // gateway may still be present in the running snapshot.
                let existing = match &gateway {
                    Some(service) if endpoint.as_ref().is_none_or(|e| e.peer_id.is_none()) => {
                        service.existing_endpoint(&desired).await
                    }
                    _ => None,
                };
                let gateway_status = existing
                    .as_ref()
                    .or(endpoint.as_ref())
                    .map(|e| telemetry::exclude_gateway(&mut info, e, latency_first))
                    .unwrap_or_default();
                let mut snap = telemetry::collect(
                    rpc,
                    &info,
                    &desired,
                    sampled_at,
                    &mut channels,
                    (latency_first, gateway_status.relay_peer),
                    can_sync,
                )
                .await;
                if superseded(&updates, revision) {
                    continue;
                }
                if verification.is_err() {
                    snap.profiles.clear();
                }
                if can_sync
                    && !desired.observing
                    && info.my_node_info.is_some()
                    && (endpoint.is_some() || cleanup_pending)
                {
                    let synced = crate::gateway_connector::sync(
                        rpc,
                        handler,
                        session,
                        &desired,
                        &updates,
                        endpoint.as_ref(),
                    )
                    .await;
                    cleanup_pending = endpoint.is_some() || !synced;
                    if let Some(e) = &endpoint {
                        snap.stats["gateway"] =
                            serde_json::Value::from(if e.peer_id.is_none() || !synced {
                                "error"
                            } else if gateway_status.connected {
                                "connected"
                            } else {
                                "connecting"
                            });
                    }
                }
                if superseded(&updates, revision) {
                    continue;
                }
                handler
                    .telemetry(session, revision, snap.stats, snap.profiles)
                    .await;
                verification
            }
            Err(err) => {
                channels = telemetry::ChannelSamples::default();
                handler.clear_telemetry(session, revision).await;
                Err(err)
            }
        };
        previous = Some((revision, Instant::now() + Duration::from_secs(5)));
        handler
            .report(session, revision, result.map_err(str::to_owned))
            .await;
    }
}
