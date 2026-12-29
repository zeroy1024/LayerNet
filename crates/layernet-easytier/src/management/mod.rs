//! Connection admission precedes session workers. Plain feature probes
//! never authenticate a node and cannot trigger reverse RPCs.
mod heartbeat;
mod rpc;
mod session;
#[cfg(test)]
mod tests;
use crate::{Desired, Handler, Link, reconcile, transport};
use easytier_core::{rpc::bidirect::BidirectRpcManager, tunnel::web_security};
use easytier_proto::web::WebServerServiceServer;
use std::{
    sync::{Arc, OnceLock},
    time::Duration,
};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::{OwnedSemaphorePermit, Semaphore, watch},
    task::JoinSet,
};
use uuid::Uuid;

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
    rpc.run_with_tunnel(rpc::bounded(tunnel, rx.clone()));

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
