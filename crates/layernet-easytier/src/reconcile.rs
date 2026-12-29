//! One serialized publisher per authenticated ET management connection.
//! Keep upstream error bodies (which may contain TOML) out of the web API.
mod publication;
mod runtime;
#[cfg(test)]
mod tests;
mod verification;
mod worker;

use crate::{Desired, Observed, compile};
use easytier_core::rpc::bidirect::BidirectRpcManager;
use easytier_proto::{
    api::manage::{ListNetworkInstanceRequest, NetworkInstanceRunningInfo, WebClientService},
    rpc_types::controller::BaseController,
};
use publication::publish;
use runtime::{running, runtime_snapshot, wait_running};
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use tokio::{sync::watch, time::Instant};
use uuid::Uuid;
use verification::{read, verify};
pub(crate) use worker::worker;
static CALLS: AtomicU64 = AtomicU64::new(0);
static MICROS: AtomicU64 = AtomicU64::new(0);
static TIMEOUTS: AtomicU64 = AtomicU64::new(0);

/// Process totals for the six management RPCs used during reconciliation.
pub fn rpc_totals() -> (u64, u64, u64) {
    (
        CALLS.load(Relaxed),
        MICROS.load(Relaxed),
        TIMEOUTS.load(Relaxed),
    )
}
async fn measured<T>(
    call: impl Future<Output = easytier_proto::rpc_types::error::Result<T>>,
) -> easytier_proto::rpc_types::error::Result<T> {
    let start = Instant::now();
    let reply = call.await;
    CALLS.fetch_add(1, Relaxed);
    MICROS.fetch_add(start.elapsed().as_micros() as u64, Relaxed);
    if matches!(
        reply,
        Err(easytier_proto::rpc_types::error::Error::Timeout(_))
    ) {
        TIMEOUTS.fetch_add(1, Relaxed);
    }
    reply
}
type Remote = dyn WebClientService<Controller = BaseController> + Send + Sync;
type Outcome<T> = Result<T, &'static str>;

// Scoped to one authenticated connection. A failed launch or patch may already
// have taken effect on ET, even if no response reached this worker.
#[derive(Default)]
struct Publication {
    rebuilt: bool,
    revision: Option<i64>,
    failure: Option<&'static str>,
}

struct Sample {
    verification: Outcome<Observed>,
    info: NetworkInstanceRunningInfo,
    latency_first: bool,
}

pub(super) fn superseded(updates: &watch::Receiver<Option<Desired>>, revision: i64) -> bool {
    updates
        .borrow()
        .as_ref()
        .is_none_or(|d| d.revision != revision)
}

async fn reconcile(
    rpc: &BidirectRpcManager,
    client: &Remote,
    d: &Desired,
    updates: &watch::Receiver<Option<Desired>>,
    publication: &mut Publication,
) -> Outcome<Sample> {
    let target = compile::generate(d)?;
    let instances = measured(
        client.list_network_instance(BaseController::default(), ListNetworkInstanceRequest {}),
    )
    .await
    .map_err(|_| "无法读取客户端实例列表")?
    .inst_ids;
    if instances.iter().any(|id| Uuid::from(*id) != d.instance_id) {
        return Err("客户端存在其他未纳管实例，请使用独立的客户端进程");
    }
    let mut current = if instances.is_empty() {
        None
    } else {
        Some(read(client, d).await?)
    };
    let mut verification = verify(d, current.as_ref(), &target);
    // Once a revision is already present or attempted, drift is reported
    // read-only. Only a new revision or a new session can start another write.
    if !d.observing && publication.revision.is_none_or(|last| d.revision > last) {
        publication.revision = Some(d.revision);
        publication.failure = None;
        // A saved configuration can survive a failed launch. Only an explicit
        // retry with a positive stopped report may overwrite a matching config.
        // Missing snapshots, failed RPCs and an instance still starting do not
        // establish that it is stopped.
        let restart = d.retry
            && current.is_some()
            && runtime_snapshot(client, d)
                .await?
                .is_some_and(|info| !info.running);
        if verification.is_err() || restart {
            match publish(rpc, client, d, updates, current.as_ref(), &target, restart).await {
                Ok(rebuilt) => publication.rebuilt = rebuilt,
                Err(error) => {
                    publication.failure = Some(error);
                    return Err(error);
                }
            }
            current = Some(read(client, d).await?);
            verification = verify(d, current.as_ref(), &target);
        }
    }
    if let Err(error) = verification {
        let error = if !d.observing && publication.revision == Some(d.revision) {
            publication.failure.unwrap_or(error)
        } else {
            error
        };
        // Only sample a running instance after a fresh ownership check.
        // A telemetry failure must not mask the original publication error.
        if let Some(config) = current
            && let Ok(Some(info)) = running(client, d).await
        {
            return Ok(Sample {
                verification: Err(error),
                info,
                latency_first: config.latency_first.unwrap_or(false),
            });
        }
        return Err(error);
    }
    publication.failure = None;
    wait_running(client, d, target.latency_first.unwrap_or(false)).await
}
