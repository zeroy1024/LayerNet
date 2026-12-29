//! Compatibility is determined by advertised features and the actual
//! transport, never by guessing capabilities from the client's version.
use super::{Identity, Service};
use async_trait::async_trait;
use easytier_core::tunnel::web_security;
use easytier_proto::{
    rpc_types::{controller::BaseController, error::Result as RpcResult},
    web::{
        GetFeatureRequest, GetFeatureResponse, HeartbeatRequest, HeartbeatResponse,
        WebServerService,
    },
};
use std::time::Duration;
use uuid::Uuid;

impl Identity {
    fn from_heartbeat(secure: bool, request: HeartbeatRequest) -> Option<Self> {
        if !crate::compatibility::supports_management(secure, &request)
            || request.user_token.is_empty()
        {
            return None;
        }
        Some(Self {
            token: request.user_token,
            version: request.easytier_version,
            machine: request
                .machine_id
                .map(Uuid::from)
                .filter(|id| !id.is_nil())?,
            process: request.inst_id.map(Uuid::from).filter(|id| !id.is_nil())?,
        })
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
        let identity = Identity::from_heartbeat(self.secure, request).ok_or_else(denied)?;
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
