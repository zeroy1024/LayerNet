//! EasyTier 2.7.2 reverse management RPC, encrypted management sessions with opt-in remote TCP.
mod advanced;
mod compile;
pub mod coordinator;
mod derp;
mod firewall;
mod gateway_connector;
mod managed;
mod management_rpc;
pub mod policy;
mod reconcile;
pub use reconcile::rpc_totals;

pub const DHCP_PENDING: &str = "客户端 DHCP 正在分配 IPv4 地址";
const NO_INSTANCE: &str = "仅观察 · 未发现原实例，确认后将按暂存配置创建";
const DIFFERENT_CONFIG: &str = "仅观察 · 原实例与目标配置有差异，尚未写入";
/// Only a completed read-only comparison or an explicitly empty instance
/// list permits the administrator to confirm an adoption. Other errors block it.
pub fn migration_reviewed(message: &str) -> bool {
    matches!(message, NO_INSTANCE | DIFFERENT_CONFIG)
}
mod link;
mod telemetry;
mod transport;
pub use link::Link;

use std::{
    net::Ipv4Addr,
    sync::{Arc, OnceLock},
    time::Duration,
};

use async_trait::async_trait;
use easytier_core::{rpc::bidirect::BidirectRpcManager, tunnel::web_security};
use easytier_proto::{
    rpc_types::{controller::BaseController, error::Result as RpcResult},
    web::{
        GetFeatureRequest, GetFeatureResponse, HeartbeatRequest, HeartbeatResponse,
        WebServerService, WebServerServiceServer,
    },
};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::{OwnedSemaphorePermit, Semaphore, broadcast, watch},
    task::JoinSet,
};
use uuid::Uuid;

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
    pub policy: Arc<policy::Policy>,
    pub addresses: Arc<std::collections::BTreeMap<String, String>>,
    pub vpn_key: Option<String>,
    pub identity_keys: std::collections::BTreeMap<String, String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Observed {
    pub hostname: String,
    pub ip: Ipv4Addr,
    pub mtu: u32,
}

#[async_trait]
pub trait Handler: Send + Sync {
    fn remote_management(&self) -> bool {
        false
    }
    fn heartbeat_seen(&self) {}
    fn reconcile_observed(&self, _elapsed: Duration, _rebuild: bool, _failed: bool) {}
    fn gateway(&self) -> Option<Arc<coordinator::Gateway>> {
        None
    }

    /// Notifications carry only affected member IDs. Credentials and the
    /// current revision must be checked again before each publication.
    fn changes(&self) -> broadcast::Receiver<Arc<[String]>>;
    async fn desired(
        &self,
        token: &str,
        machine_id: Uuid,
        session: Uuid,
        version: &str,
        socket: Option<&Link>,
    ) -> Option<Desired>;
    async fn report(&self, session: Uuid, revision: i64, result: Result<Observed, String>);
    async fn telemetry(
        &self,
        _session: Uuid,
        _revision: i64,
        _stats: serde_json::Value,
        _profiles: std::collections::HashMap<String, String>,
    ) {
    }
    async fn clear_telemetry(&self, _session: Uuid, _revision: i64) {}
    async fn can_patch_connectors(&self, _session: Uuid, _revision: i64) -> bool {
        false
    }
    async fn disconnected(&self, session: Uuid);
}

pub async fn run(listener: TcpListener, handler: Arc<dyn Handler>) -> anyhow::Result<()> {
    let remote = handler.remote_management();
    anyhow::ensure!(
        remote || listener.local_addr()?.ip().is_loopback(),
        "ET 管理入口只允许本机回环地址"
    );
    anyhow::ensure!(
        web_security::web_secure_tunnel_supported(),
        "ET 管理通道未启用加密"
    );
    const MAX_SESSIONS: usize = 2048;
    // Bound unauthenticated sockets separately from established nodes.
    let pending = Arc::new(Semaphore::new(128));
    let mut sessions = JoinSet::new();
    loop {
        tokio::select! {
            incoming = listener.accept(), if sessions.len() < MAX_SESSIONS => {
                let (stream, _) = match incoming {
                    Ok(pair) => pair,
                    Err(_) => {
                        tracing::warn!("ET 管理监听接收连接失败");
                        tokio::time::sleep(Duration::from_millis(50)).await;
                        continue;
                    }
                };
                let Ok(permit) = pending.clone().try_acquire_owned() else { continue };
                sessions.spawn(session(stream, handler.clone(), remote, permit));
            }
            Some(done) = sessions.join_next(), if !sessions.is_empty() => {
                match done {
                    Ok(Ok(())) => {}
                    Ok(Err(_)) => tracing::warn!("ET 管理连接协商失败"),
                    Err(_) => tracing::error!("ET 管理任务意外退出"),
                }
            }
        }
    }
}

async fn session(
    stream: TcpStream,
    handler: Arc<dyn Handler>,
    remote: bool,
    permit: OwnedSemaphorePermit,
) -> anyhow::Result<()> {
    // RPC owns its tunnel after the handshake. Keep a shutdown handle so an
    // administrator can terminate a live session without waiting for a heartbeat.
    let (tunnel, socket) = match transport::accept(stream, remote).await? {
        transport::Incoming::Management(tunnel, link) => (tunnel, link),
        transport::Incoming::Peer(tunnel, link) => {
            if let Some(gateway) = handler.gateway() {
                gateway.accept_peer(tunnel, link).await;
            }
            return Ok(());
        }
    };
    let (tunnel, secure) = tokio::time::timeout(
        Duration::from_secs(8),
        web_security::accept_or_upgrade_server_tunnel(tunnel),
    )
    .await??;
    let session = Uuid::new_v4();
    let (tx, rx) = watch::channel(None);
    let rpc = BidirectRpcManager::new().set_rx_timeout(Some(Duration::from_secs(15)));
    let service = Arc::new(Service {
        handler: handler.clone(),
        socket: Some(socket),
        session,
        secure,
        identity: OnceLock::new(),
        updates: tx,
    });
    let mut admitted = rx.clone();
    let changes = handler.changes();
    rpc.rpc_server()
        .registry()
        .register(WebServerServiceServer::new(service.clone()), "");
    rpc.run_with_tunnel(management_rpc::bounded(tunnel, rx.clone()));

    // The initial feature probe is a separate TCP connection. It must never
    // authenticate, start a deployment or mark a real node offline.
    if secure {
        // Only a successful authenticated heartbeat can enqueue the first Desired.
        let worker = async {
            if matches!(
                tokio::time::timeout(Duration::from_secs(15), admitted.changed()).await,
                Ok(Ok(()))
            ) {
                drop(permit);
                drop(admitted);
                reconcile::worker(&rpc, session, handler.as_ref(), rx).await;
            }
        };
        tokio::select! {
            _ = rpc.wait() => {}
            _ = service.push_changes(changes) => {
                rpc.stop().await;
            }
            _ = worker => {
                rpc.stop().await;
            }
        }
        handler.disconnected(session).await;
    } else {
        if tokio::time::timeout(Duration::from_secs(5), rpc.wait())
            .await
            .is_err()
        {
            rpc.stop().await;
        }
        drop(permit);
    }
    Ok(())
}

#[derive(PartialEq)]
struct Identity {
    token: String,
    machine: Uuid,
    process: Uuid,
    version: String,
}

struct Service {
    socket: Option<Link>,
    session: Uuid,
    secure: bool,
    identity: OnceLock<Identity>,
    handler: Arc<dyn Handler>,
    updates: watch::Sender<Option<Desired>>,
}

impl Service {
    // Heartbeats and post-commit notifications race. Never put an older
    // snapshot back on the queue or lose a heartbeat's read-only resample.
    fn enqueue(&self, next: Desired, heartbeat: bool) {
        self.updates.send_if_modified(|current| {
            if current.as_ref().is_some_and(|prev| {
                prev.revision > next.revision || (!heartbeat && prev.revision == next.revision)
            }) {
                return false;
            }
            *current = Some(next);
            true
        });
    }

    async fn push_changes(&self, mut rx: broadcast::Receiver<Arc<[String]>>) {
        loop {
            let ids = match rx.recv().await {
                Ok(ids) => Some(ids),
                Err(broadcast::error::RecvError::Lagged(_)) => None,
                Err(broadcast::error::RecvError::Closed) => break,
            };
            let Some(identity) = self.identity.get() else {
                continue;
            };
            let Some(id) = self.updates.borrow().as_ref().map(|d| d.node_id) else {
                continue;
            };
            if ids.is_some_and(|ids| !ids.contains(&id.to_string())) {
                continue;
            }
            if let Some(next) = self
                .handler
                .desired(
                    &identity.token,
                    identity.machine,
                    self.session,
                    &identity.version,
                    self.socket.as_ref(),
                )
                .await
                && next.node_id == id
            {
                self.enqueue(next, false);
            }
        }
    }
}

#[async_trait]
impl WebServerService for Service {
    type Controller = BaseController;

    async fn get_feature(
        &self,
        _: BaseController,
        _: GetFeatureRequest,
    ) -> RpcResult<GetFeatureResponse> {
        Ok(GetFeatureResponse {
            support_encryption: web_security::web_secure_tunnel_supported(),
        })
    }

    async fn heartbeat(
        &self,
        _: BaseController,
        request: HeartbeatRequest,
    ) -> RpcResult<HeartbeatResponse> {
        let denied = || anyhow::anyhow!("LayerNet authorization failed");
        if !self.secure || !request.support_config_source || request.user_token.is_empty() {
            return Err(denied().into());
        }
        let identity = Identity {
            token: request.user_token,
            version: request.easytier_version,
            machine: request
                .machine_id
                .map(Uuid::from)
                .filter(|id| !id.is_nil())
                .ok_or_else(denied)?,
            process: request
                .inst_id
                .map(Uuid::from)
                .filter(|id| !id.is_nil())
                .ok_or_else(denied)?,
        };
        let current = self.identity.get_or_init(|| Identity {
            token: identity.token.clone(),
            machine: identity.machine,
            process: identity.process,
            version: identity.version.clone(),
        });
        if current != &identity {
            return Err(denied().into());
        }
        let next = self
            .handler
            .desired(
                &current.token,
                current.machine,
                self.session,
                &current.version,
                self.socket.as_ref(),
            )
            .await;
        let Some(next) = next else {
            tracing::warn!("ET 管理心跳拒绝接入");
            // ET reconnects after a heartbeat failure. Limit rapid retries.
            tokio::time::sleep(Duration::from_millis(500)).await;
            return Err(denied().into());
        };
        // The worker serializes reverse RPCs and coalesces queued revisions.
        // Return immediately so a slow restart cannot block the next heartbeat.
        self.handler.heartbeat_seen();
        self.enqueue(next, true);
        Ok(HeartbeatResponse {
            heartbeat_interval_ms: Some(1_500),
            heartbeat_timeout_ms: Some(10_000),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Auth;

    #[async_trait]
    impl Handler for Auth {
        fn changes(&self) -> broadcast::Receiver<Arc<[String]>> {
            broadcast::channel(1).1
        }
        async fn desired(
            &self,
            _: &str,
            _: Uuid,
            _: Uuid,
            _: &str,
            _: Option<&Link>,
        ) -> Option<Desired> {
            Some(Desired {
                network_id: "test".into(),
                instance_id: Uuid::new_v4(),
                node_id: Uuid::new_v4(),
                observing: false,
                network_name: "lab".into(),
                network_secret: Uuid::new_v4().to_string(),
                hostname: "node".into(),
                ip: Ipv4Addr::new(10, 42, 0, 1),
                prefix: 24,
                mtu: 1380,
                revision: 1,
                retry: false,
                policy: Default::default(),
                addresses: Default::default(),
                vpn_key: None,
                identity_keys: Default::default(),
            })
        }

        async fn report(&self, _: Uuid, _: i64, _: Result<Observed, String>) {}
        async fn disconnected(&self, _: Uuid) {}
    }

    #[tokio::test]
    async fn push_coalesces_duplicates_and_never_regresses_behind_a_heartbeat() {
        let (updates, mut rx) = watch::channel(None);
        let svc = Service {
            handler: Arc::new(Auth),
            socket: None,
            session: Uuid::new_v4(),
            secure: true,
            identity: OnceLock::new(),
            updates,
        };
        let old = Auth
            .desired("", Uuid::nil(), Uuid::nil(), "", None)
            .await
            .unwrap();
        let mut fresh = old.clone();
        fresh.revision += 1;
        svc.enqueue(fresh.clone(), false);
        assert_eq!(rx.borrow_and_update().as_ref().unwrap().revision, 2);
        svc.enqueue(old, true);
        svc.enqueue(fresh.clone(), false);
        assert!(!rx.has_changed().unwrap());
        svc.enqueue(fresh, true);
        assert!(rx.has_changed().unwrap());
    }

    #[tokio::test]
    async fn require_encrypted_heartbeat_and_stable_identity() {
        let (updates, mut rx) = watch::channel(None);
        let mut service = Service {
            handler: Arc::new(Auth),
            socket: None,
            session: Uuid::new_v4(),
            secure: false,
            updates,
            identity: OnceLock::new(),
        };
        let mut request = HeartbeatRequest {
            user_token: Uuid::new_v4().to_string(),
            machine_id: Some(Uuid::new_v4().into()),
            inst_id: Some(Uuid::new_v4().into()),
            support_config_source: true,
            ..Default::default()
        };
        let ctrl = BaseController::default();
        assert!(
            service
                .heartbeat(ctrl.clone(), request.clone())
                .await
                .is_err()
        );
        assert!(rx.borrow().is_none());
        service.secure = true;
        assert!(
            service
                .heartbeat(ctrl.clone(), request.clone())
                .await
                .is_ok()
        );
        assert!(rx.borrow_and_update().is_some());
        request.machine_id = Some(Uuid::new_v4().into());
        assert!(service.heartbeat(ctrl, request).await.is_err());
        assert!(!rx.has_changed().unwrap());
    }
}
