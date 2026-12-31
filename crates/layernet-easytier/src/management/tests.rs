use super::*;
use crate::Observed;
use async_trait::async_trait;
use easytier_proto::{
    rpc_types::controller::BaseController,
    web::{HeartbeatRequest, WebServerService},
};
use std::net::Ipv4Addr;
use tokio::sync::broadcast;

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
            node_id: Uuid::from_u128(1),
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
            retired_grant_public: None,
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
    request.easytier_version = crate::ET_VERSION.into();
    request.support_config_source = false;
    assert!(
        service
            .heartbeat(ctrl.clone(), request.clone())
            .await
            .is_err()
    );
    assert!(rx.borrow().is_none());
    assert!(service.identity.get().is_none());
    request.support_config_source = true;
    request.easytier_version = "custom-build".into();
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

#[tokio::test]
async fn lagged_notifications_recheck_the_current_member() {
    let (updates, mut rx) = watch::channel(None);
    let service = Service {
        handler: Arc::new(Auth),
        socket: None,
        session: Uuid::new_v4(),
        secure: true,
        updates,
        identity: OnceLock::new(),
    };
    let request = HeartbeatRequest {
        user_token: Uuid::new_v4().to_string(),
        machine_id: Some(Uuid::new_v4().into()),
        inst_id: Some(Uuid::new_v4().into()),
        support_config_source: true,
        ..Default::default()
    };
    service
        .heartbeat(BaseController::default(), request)
        .await
        .unwrap();
    service
        .updates
        .send_modify(|current| current.as_mut().unwrap().revision = 0);
    let own = rx.borrow_and_update().as_ref().unwrap().node_id;
    // Overflow discards the only notification that named this session.
    let (tx, changes) = broadcast::channel(1);
    tx.send(vec![own.to_string()].into()).unwrap();
    tx.send(vec![Uuid::from_u128(2).to_string()].into())
        .unwrap();
    drop(tx);
    service.push_changes(changes).await;
    assert_eq!(rx.borrow_and_update().as_ref().unwrap().revision, 1);
}
