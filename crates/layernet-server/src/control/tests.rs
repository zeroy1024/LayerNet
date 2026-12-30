use super::*;
use crate::auth::{random_key, token_hash};
use crate::error::ApiError;
use layernet_core::engine::Observed;
use layernet_easytier::Handler;
use std::collections::HashMap;

pub(crate) async fn fixture() -> (Control, String, String) {
    fixture_with(Database::memory().await).await
}

pub(crate) async fn fixture_with(storage: Database) -> (Control, String, String) {
    let db = storage.test_pool();
    let auth = Auth::test();
    let policy = layernet_core::policy::Policy::default();
    sqlx::query("INSERT INTO networks(id,name,cidr,mtu,network_secret) VALUES('a','Lab','10.42.0.0/24',1380,$1)")
            .bind(random_key()).execute(db).await.unwrap();
    sqlx::query("UPDATE networks SET policy=$1")
        .bind(crate::domain::encode(&policy).unwrap())
        .execute(db)
        .await
        .unwrap();
    let token = random_key();
    let id = Uuid::new_v4().to_string();
    sqlx::query("INSERT INTO nodes(id,network_id,name,ip,token_digest) VALUES($1,'a','Node','10.42.0.1',$2)")
            .bind(&id).bind(token_hash(&token)).execute(db).await.unwrap();
    (
        Control::new(storage, "127.0.0.1:0".parse().unwrap(), auth),
        token,
        id,
    )
}

#[tokio::test]
async fn quality_both_directions_share_one_pair_and_expire_on_peer_change() {
    let (c, token, source) = fixture().await;
    let second = random_key();
    let target = Uuid::new_v4().to_string();
    sqlx::query("INSERT INTO nodes(id,network_id,name,ip,token_digest) VALUES($1,'a','Remote','10.42.0.2',$2)")
        .bind(&target).bind(token_hash(&second)).execute(c.db.test_pool()).await.unwrap();
    let a = Uuid::new_v4();
    let b = Uuid::new_v4();
    for (sid, key) in [(a, &token), (b, &second)] {
        c.desired(key, Uuid::new_v4(), sid, "2.7.2", None)
            .await
            .unwrap();
    }
    let send =
        |sid, peer: i64, epoch: Uuid, stamp: i64| {
            c.record_telemetry(sid,1,serde_json::json!({
            "peer_id":peer,"counter_epoch":epoch,"rx_bytes":12,"tx_bytes":15,
            "peers":[{"channel":7,"peer_id":3-peer,"protocol":"udp","loss_rate":0.23,
                "latency_ms":20,"is_default":true,"tx_bytes_per_sec":0,"rx_bytes_per_sec":0}]
        }),HashMap::new(),stamp)
        };
    let at = now();
    for elapsed in (0..=60).step_by(5) {
        send(a, 1, a, at - 60 + elapsed).await;
        send(b, 2, b, at - 60 + elapsed).await;
    }
    let snapshot = c.runtime_snapshot("a").await.unwrap();
    assert_eq!(snapshot["summary"]["quality"]["critical"], 1);
    assert_eq!(
        snapshot["nodes"][0]["quality"][&target]["state"],
        "critical"
    );
    assert_eq!(
        snapshot["nodes"][1]["quality"][&source]["pair_state"],
        "critical"
    );
    assert_eq!(c.networks().await.unwrap()[0].degraded, Some(1));
    c.finish_stale_links(at).await.unwrap();
    assert_eq!(c.db.open_link_events(at).await.unwrap().len(), 2);
    // Only B has reported its new epoch. A's otherwise fresh report must
    // stop affecting the inventory immediately, before A's next sample.
    send(b, 2, Uuid::new_v4(), at).await;
    let switched = c.runtime_snapshot("a").await.unwrap();
    assert!(
        switched["nodes"][0]["quality"]
            .as_object()
            .unwrap()
            .is_empty()
    );
    assert_eq!(switched["summary"]["quality"]["critical"], 0);
    assert_eq!(c.networks().await.unwrap()[0].degraded, Some(0));
    c.finish_stale_links(at).await.unwrap();
    assert!(c.db.open_link_events(at).await.unwrap().is_empty());
    let kinds: Vec<String> =
        sqlx::query_scalar("SELECT kind FROM activity WHERE link_episode IS NOT NULL")
            .fetch_all(c.db.test_pool())
            .await
            .unwrap();
    assert_eq!(kinds, ["link_ended", "link_ended"]);
}

#[tokio::test]
async fn startup_rejects_obsolete_policy_without_rewriting_it() {
    let (c, _, _) = fixture().await;
    let (_, current) = c.blueprint("a").await.unwrap();
    let mut obsolete_gateway = serde_json::to_value(&current.policy).unwrap();
    obsolete_gateway["vpn"] = serde_json::json!([{
        "id": Uuid::new_v4(), "name": "Gateway", "node_id": current.nodes[0].id,
        "listen_port": 51820, "enabled": true, "clients": []
    }]);
    let with_switch = |enabled: bool| {
        let mut policy = serde_json::to_value(&current.policy).unwrap();
        policy["network_options"] = serde_json::json!({"secure_mode": enabled});
        policy.to_string()
    };
    for stored in [
        with_switch(true),
        with_switch(false),
        obsolete_gateway.to_string(),
        String::new(),
    ] {
        sqlx::query("UPDATE networks SET policy=$1 WHERE id='a'")
            .bind(&stored)
            .execute(c.db.test_pool())
            .await
            .unwrap();
        assert!(c.prepare().await.is_err());
        let saved: String = sqlx::query_scalar("SELECT policy FROM networks WHERE id='a'")
            .fetch_one(c.db.test_pool())
            .await
            .unwrap();
        assert_eq!(saved, stored);
    }
}

#[tokio::test]
async fn failed_role_change_resamples_the_authorized_identity_after_rollback() {
    let (c, token, id) = fixture().await;
    c.save_entry(crate::gateway::GatewaySettings {
        address: "lab.test:22020".into(),
        enabled: true,
        ..Default::default()
    })
    .await
    .unwrap();
    sqlx::query("INSERT INTO nodes(id,network_id,name,ip,token_digest) VALUES($1,'a','Other','10.42.0.2',$2)")
            .bind(Uuid::new_v4().to_string()).bind(token_hash(&random_key())).execute(c.db.test_pool()).await.unwrap();
    c.prepare().await.unwrap();
    let (machine, session) = (Uuid::new_v4(), Uuid::new_v4());
    let first = c
        .desired(&token, machine, session, "2.7.2", None)
        .await
        .unwrap();
    let (revision, mut next) = c.blueprint("a").await.unwrap();
    next.policy.network_options.credentials.insert(
        id.clone(),
        serde_json::from_value(serde_json::json!({
            "expiry_unix":now()+3600,"allow_relay":false,"reusable":false
        }))
        .unwrap(),
    );
    sqlx::query("CREATE TRIGGER fail_history BEFORE INSERT ON revisions BEGIN SELECT RAISE(ABORT,'rollback'); END;")
            .execute(c.db.test_pool()).await.unwrap();
    assert!(matches!(
        c.apply("a", revision, next.clone(), "role", true).await,
        Err(ApiError::Database)
    ));
    assert!(c.sessions.lock().await[&session].cached.is_none());
    let restored = c
        .desired(&token, machine, session, "2.7.2", None)
        .await
        .unwrap();
    assert!(restored.identity_keys == first.identity_keys);
    sqlx::query("DROP TRIGGER fail_history")
        .execute(c.db.test_pool())
        .await
        .unwrap();
    c.apply("a", revision, next.clone(), "role", true)
        .await
        .unwrap();
    let limited = c
        .desired(&token, machine, session, "2.7.2", None)
        .await
        .unwrap();
    assert!(!limited.identity_keys.contains_key(&format!("node/{id}")));
    next.policy.network_options.credentials.clear();
    c.apply("a", revision + 1, next, "promote", true)
        .await
        .unwrap();
    let promoted = c
        .desired(&token, machine, session, "2.7.2", None)
        .await
        .unwrap();
    let key = format!("node/{id}");
    assert!(promoted.identity_keys[&key] != first.identity_keys[&key]);
}

#[tokio::test]
async fn derp_checks_the_staged_identity_before_preview_or_commit() {
    let (c, _, _) = fixture().await;
    let (rev, mut next) = c.blueprint("a").await.unwrap();
    next.policy.network_options.derp = Some(
        serde_json::from_value(serde_json::json!({
            "enabled":true, "endpoints":[{"url":"derp://relay.example","enabled":true}]
        }))
        .unwrap(),
    );
    // The display name is independent of a migrated ET network name.
    assert!(c.apply("a", rev, next.clone(), "", false).await.is_ok());
    sqlx::query("UPDATE networks SET et_name=$1 WHERE id='a'")
        .bind("default")
        .execute(c.db.test_pool())
        .await
        .unwrap();
    for save in [false, true] {
        assert!(matches!(c.apply("a",rev,next.clone(),"DERP",save).await,
                Err(ApiError::Invalid(reason)) if reason.contains("DERP")));
    }
    let (current, stored) = c.blueprint("a").await.unwrap();
    assert_eq!(current, rev);
    assert!(stored.policy.network_options.derp.is_none());
}

#[tokio::test]
async fn gateway_changes_require_a_live_current_session() {
    let (c, token, _) = fixture().await;
    let session = Uuid::new_v4();
    let d = c
        .desired(&token, Uuid::new_v4(), session, "2.7.2", None)
        .await
        .unwrap();
    assert!(c.can_patch_connectors(session, d.revision).await);
    assert!(!c.can_patch_connectors(session, d.revision + 1).await);
    for flag in [1_i64, 0] {
        sqlx::query("UPDATE nodes SET observing=$1 WHERE id=$2")
            .bind(flag)
            .bind(d.node_id.to_string())
            .execute(c.db.test_pool())
            .await
            .unwrap();
        assert_eq!(c.can_patch_connectors(session, d.revision).await, flag == 0);
    }
    c.disconnected(session).await;
    assert!(!c.can_patch_connectors(session, d.revision).await);
}

#[tokio::test]
async fn only_committed_effective_changes_wake_members() {
    let (c, _, id) = fixture().await;
    c.prepare().await.unwrap();
    let mut changes = c.changes();
    let (rev, mut draft) = c.blueprint("a").await.unwrap();
    let seed = "tcp://seed.invalid:11010".to_string();
    draft.policy.peer_owners.insert(seed.clone(), id.clone());
    assert!(
        c.apply("a", rev, draft.clone(), "orphan", true)
            .await
            .is_err()
    );
    draft.policy.peers.push(seed.clone());
    draft
        .policy
        .peer_owners
        .insert(seed.clone(), Uuid::new_v4().to_string());
    assert!(
        c.apply("a", rev, draft.clone(), "foreign", true)
            .await
            .is_err()
    );
    draft.policy.peer_owners.insert(seed, id.clone());
    let preview = c
        .apply("a", rev, draft.clone(), "self", true)
        .await
        .unwrap()
        .preview;
    assert!(preview.affected.is_empty());
    draft.policy.peer_owners.clear();
    let preview = c
        .apply("a", rev + 1, draft.clone(), "external", false)
        .await
        .unwrap()
        .preview;
    assert_eq!(preview.affected, std::slice::from_ref(&id));
    assert!(
        c.apply("a", rev, draft.clone(), "stale", true)
            .await
            .is_err()
    );
    assert!(changes.try_recv().is_err());
    c.apply("a", rev + 1, draft, "external", true)
        .await
        .unwrap();
    assert_eq!(changes.try_recv().unwrap().as_ref(), &[id]);
    assert_eq!(c.blueprint("a").await.unwrap().0, rev + 2);
    assert!(changes.try_recv().is_err());
}

#[tokio::test]
async fn node_binds_once_and_only_the_current_session_can_report() {
    let (c, token, id) = fixture().await;
    let machine = Uuid::new_v4();
    let old = Uuid::new_v4();
    let new = Uuid::new_v4();
    let d = c
        .desired(&token, machine, old, "2.7.2", None)
        .await
        .unwrap();
    assert_eq!(d.instance_id.to_string(), id);
    assert!(
        c.desired(&token, machine, new, "2.7.2", None)
            .await
            .is_none()
    );
    c.disconnected(old).await;
    assert!(
        c.desired(&token, Uuid::new_v4(), new, "2.7.2", None)
            .await
            .is_none()
    );
    assert!(
        c.desired(&token, machine, new, "2.7.2", None)
            .await
            .is_some()
    );
    let observed = Observed {
        hostname: d.hostname,
        ip: d.ip,
        mtu: d.mtu,
    };
    c.report(old, 1, Ok(observed.clone())).await;
    assert_eq!(c.node("a", &id).await.unwrap().state, "pending");
    c.report(new, 1, Ok(observed)).await;
    assert_eq!(c.node("a", &id).await.unwrap().state, "applied");
    c.disconnected(new).await;
    assert_eq!(c.node("a", &id).await.unwrap().state, "offline");
    c.desired(&token, machine, Uuid::new_v4(), "2.7.2", None)
        .await
        .unwrap();
    assert_eq!(c.node("a", &id).await.unwrap().state, "pending");
}

#[tokio::test]
async fn retry_requires_a_current_failure_and_never_unlocks_observation() {
    let (c, token, id) = fixture().await;
    let session = Uuid::new_v4();
    c.desired(&token, Uuid::new_v4(), session, "2.7.2", None)
        .await
        .unwrap();
    assert!(c.retry_node("a", &id, 1).await.is_err());
    c.report(session, 1, Err("同步失败".into())).await;
    sqlx::query("UPDATE nodes SET observing=1")
        .execute(c.db.test_pool())
        .await
        .unwrap();
    assert!(c.retry_node("a", &id, 1).await.is_err());
    sqlx::query("UPDATE nodes SET observing=0")
        .execute(c.db.test_pool())
        .await
        .unwrap();
    c.retry_node("a", &id, 1).await.unwrap();
    assert_eq!(c.node("a", &id).await.unwrap().revision, 2);
    assert_eq!(c.network("a").await.unwrap().revision, 2);
    assert!(c.retry_node("a", &id, 1).await.is_err());
    assert!(c.retry_node("a", &id, 2).await.is_err());
}

#[tokio::test]
async fn heartbeat_cache_invalidates_on_revision_and_retry_wakes_node() {
    let (c, token, id) = fixture().await;
    let machine = Uuid::new_v4();
    let session = Uuid::new_v4();
    let mut deployments = c.changes();
    let first = c
        .desired(&token, machine, session, "2.7.2", None)
        .await
        .unwrap();
    // Repeated steady heartbeat reuses cached Desired without losing fields.
    let cached = c
        .desired(&token, machine, session, "2.7.2", None)
        .await
        .unwrap();
    assert_eq!(cached.revision, first.revision);
    assert!(!cached.retry);
    assert_eq!(cached.hostname, first.hostname);
    c.report(session, 1, Err("下发失败".into())).await;
    c.retry_node("a", &id, 1).await.unwrap();
    assert_eq!(
        deployments.try_recv().unwrap().as_ref(),
        std::slice::from_ref(&id)
    );
    let refreshed = c
        .desired(&token, machine, session, "2.7.2", None)
        .await
        .unwrap();
    assert_eq!(refreshed.revision, 2);
    assert!(refreshed.retry);
    c.disconnected(session).await;
    let reconnected = c
        .desired(&token, machine, Uuid::new_v4(), "2.7.2", None)
        .await
        .unwrap();
    assert!(!reconnected.retry);
}

#[tokio::test]
async fn only_the_assigned_ipv4_can_be_acknowledged() {
    let (c, token, id) = fixture().await;
    let sid = Uuid::new_v4();
    let desired = c
        .desired(&token, Uuid::new_v4(), sid, "2.7.2", None)
        .await
        .unwrap();
    let mut report = Observed {
        hostname: desired.hostname,
        ip: "10.42.0.10".parse().unwrap(),
        mtu: desired.mtu,
    };
    c.report(sid, desired.revision, Ok(report.clone())).await;
    let node = c.node("a", &id).await.unwrap();
    assert_eq!(node.state, "error");
    assert_eq!(node.ip, "10.42.0.1");
    assert_eq!(node.observed_ip, None);
    assert_eq!(node.applied_revision, None);
    report.ip = desired.ip;
    c.report(sid, desired.revision, Ok(report)).await;
    let node = c.node("a", &id).await.unwrap();
    assert_eq!(node.state, "applied");
    assert_eq!(node.observed_ip.as_deref(), Some("10.42.0.1"));
}

#[tokio::test]
async fn telemetry_is_current_only_until_failure_expiry_or_revision_change() {
    use axum::extract::{Path, State};
    let (c, token, _) = fixture().await;
    let sid = Uuid::new_v4();
    c.desired(&token, Uuid::new_v4(), sid, "2.7.2", None)
        .await
        .unwrap();
    let send = |rev, rx| {
        c.telemetry(
            sid,
            rev,
            serde_json::json!({"rx_bytes":rx,"tx_bytes":20,"counter_epoch":"one"}),
            HashMap::from([("client".into(), "profile".into())]),
        )
    };
    let read = || crate::api::telemetry::telemetry(State(c.clone()), Path("a".into()));
    let metrics = || crate::api::system::metrics(State(c.clone()));
    send(1, 10).await;
    assert_eq!(read().await.unwrap().0["nodes"][0]["stats"]["rx_bytes"], 10);
    assert!(
        metrics()
            .await
            .unwrap()
            .contains("layernet_rx_bytes_total{")
    );
    c.sessions.lock().await.get_mut(&sid).unwrap().updated_at -= 30;
    let stale = read().await.unwrap();
    assert!(stale.0["nodes"][0]["stats"].is_null());
    assert_eq!(stale.0["nodes"][0]["updated_at"], 0);
    assert!(
        !metrics()
            .await
            .unwrap()
            .contains("layernet_rx_bytes_total{")
    );
    send(1, 15).await;
    sqlx::query("UPDATE nodes SET revision=2")
        .execute(c.db.test_pool())
        .await
        .unwrap();
    assert!(read().await.unwrap().0["nodes"][0]["stats"].is_null());
    send(2, 30).await;
    send(1, 99).await;
    c.clear_telemetry(sid, 1).await;
    assert_eq!(read().await.unwrap().0["nodes"][0]["stats"]["rx_bytes"], 30);
    let latest: (i64, String) =
        sqlx::query_as("SELECT rx,counter_epoch FROM samples ORDER BY minute DESC LIMIT 1")
            .fetch_one(c.db.test_pool())
            .await
            .unwrap();
    assert_eq!(latest, (30, "one".into()));
    c.clear_telemetry(sid, 2).await;
    assert!(read().await.unwrap().0["nodes"][0]["stats"].is_null());
    assert!(c.sessions.lock().await[&sid].profiles.is_empty());
}

#[tokio::test]
async fn sampling_waits_outside_the_session_table_and_pins_its_owner() {
    let (c, token, _) = fixture().await;
    let sid = Uuid::new_v4();
    c.desired(&token, Uuid::new_v4(), sid, "2.7.2", None)
        .await
        .unwrap();
    let db = c.db.test_pool().acquire().await.unwrap();
    let send = || {
        c.telemetry(
            sid,
            1,
            serde_json::json!({"rx_bytes":1,"tx_bytes":2,"counter_epoch":sid}),
            HashMap::new(),
        )
    };
    let pending = send();
    tokio::pin!(pending);
    tokio::select! {
        biased;
        _=&mut pending=>panic!("unexpected progress with writer reserved"),
        _=std::future::ready(())=>{}
    }
    assert!(c.sessions.table.try_lock().is_ok());
    assert!(c.sessions.lifecycle.try_write().is_err());
    drop(db);
    pending.await;
    c.disconnected(sid).await;
    sqlx::query("DELETE FROM samples")
        .execute(c.db.test_pool())
        .await
        .unwrap();
    send().await;
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM samples")
            .fetch_one(c.db.test_pool())
            .await
            .unwrap(),
        0
    );
}

#[tokio::test]
async fn dedup_preserves_live_stats_epoch_changes_and_retries_failed_storage() {
    let (c, token, _) = fixture().await;
    let sid = Uuid::new_v4();
    c.desired(&token, Uuid::new_v4(), sid, "2.7.2", None)
        .await
        .unwrap();
    let send = |epoch: &str, seq| {
        c.telemetry(
            sid,
            1,
            serde_json::json!({"rx_bytes":10,"tx_bytes":20,"counter_epoch":epoch,"sequence":seq}),
            HashMap::new(),
        )
    };
    send("one", 1).await;
    send("one", 2).await;
    assert_eq!(
        c.sessions.lock().await[&sid].stats.as_ref().unwrap()["sequence"],
        2
    );
    sqlx::query("CREATE TRIGGER fail_sample BEFORE INSERT ON samples BEGIN SELECT RAISE(ABORT,'failed'); END")
            .execute(c.db.test_pool()).await.unwrap();
    send("two", 3).await;
    assert!(c.sessions.worker(sid).await.unwrap().sample.is_none());
    sqlx::query("DROP TRIGGER fail_sample")
        .execute(c.db.test_pool())
        .await
        .unwrap();
    send("two", 4).await;
    let epoch: String =
        sqlx::query_scalar("SELECT counter_epoch FROM samples ORDER BY minute DESC LIMIT 1")
            .fetch_one(c.db.test_pool())
            .await
            .unwrap();
    assert_eq!(epoch, "two");
    sqlx::query("UPDATE nodes SET revision=2")
        .execute(c.db.test_pool())
        .await
        .unwrap();
    send("two", 5).await;
    assert_eq!(
        c.sessions.lock().await[&sid].stats.as_ref().unwrap()["sequence"],
        4
    );
}

#[tokio::test]
async fn concurrent_saves_from_same_revision_commit_exactly_once() {
    let (c, _, _) = fixture().await;
    let (rev, mut first) = c.blueprint("a").await.unwrap();
    let mut second = first.clone();
    first.mtu = 1300;
    second.mtu = 1320;
    let (a, b) = tokio::join!(
        c.apply("a", rev, first.clone(), "first", true),
        c.apply("a", rev, second.clone(), "second", true)
    );
    let (current, stored) = c.blueprint("a").await.unwrap();
    assert_eq!(current, rev + 1);
    assert!(matches!(
        (&a, &b),
        (Ok(_), Err(ApiError::Conflict(_))) | (Err(ApiError::Conflict(_)), Ok(_))
    ));
    assert_eq!(stored, if a.is_ok() { first } else { second });
}

#[tokio::test]
async fn superseded_report_does_not_record_false_activity_error() {
    let (c, token, id) = fixture().await;
    let session = Uuid::new_v4();
    let d = c
        .desired(&token, Uuid::new_v4(), session, "2.7.2", None)
        .await
        .unwrap();
    // Simulate a concurrent publish moving nodes.revision ahead before the old report lands.
    sqlx::query("UPDATE nodes SET revision=2 WHERE id=$1")
        .bind(&id)
        .execute(c.db.test_pool())
        .await
        .unwrap();
    c.report(
        session,
        1,
        Ok(Observed {
            hostname: d.hostname,
            ip: d.ip,
            mtu: d.mtu,
        }),
    )
    .await;
    c.report(session, 1, Err("旧版本下发失败".into())).await;
    assert!(c.sessions.lock().await[&session].error.is_none());
    let errors: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM activity WHERE kind='error'")
        .fetch_one(c.db.test_pool())
        .await
        .unwrap();
    assert_eq!(errors, 0);
    assert_eq!(c.node("a", &id).await.unwrap().state, "pending");
}

#[test]
fn peer_validation_and_credential_vpn_exclusion() {
    let a = Uuid::new_v4().to_string();
    let b = Uuid::new_v4().to_string();
    let addresses = std::collections::BTreeMap::from([
        (a.clone(), "10.42.0.1".into()),
        (b.clone(), "10.42.0.2".into()),
    ]);
    let mut policy = layernet_core::policy::Policy {
        // Internal whitespace/control chars rejected.
        peers: vec!["tcp://10.0.0.1:11\n010".into()],
        ..Default::default()
    };
    assert!(crate::domain::validation::validate(&policy, "10.42.0.0/24", &addresses).is_err());
    // Normalized duplicate URLs rejected.
    policy.peers = vec!["wss://HOST.test:443".into(), "wss://host.test/".into()];
    assert!(crate::domain::validation::validate(&policy, "10.42.0.0/24", &addresses).is_err());
    policy.peers.clear();
    // Secure-mode credential node cannot host an enabled VPN portal.
    policy.network_options.credentials.insert(
        a.clone(),
        layernet_core::policy::NetworkOptions::default()
            .credentials
            .into_values()
            .next()
            .unwrap_or(
                serde_json::from_str(
                    r#"{"expiry_unix":2000000000,"allow_relay":false,"reusable":false}"#,
                )
                .unwrap(),
            ),
    );
    policy.vpn.push(layernet_core::policy::Portal {
        id: Uuid::new_v4().to_string(),
        name: "WG".into(),
        node_id: a.clone(),
        listen_port: 51820,
        enabled: true,
        ..Default::default()
    });
    assert!(crate::domain::validation::validate(&policy, "10.42.0.0/24", &addresses).is_err());
}

#[test]
fn automatic_and_explicit_ipv4_use_the_same_reservations() {
    let mut bp = crate::domain::Blueprint {
        name: "Lab".into(),
        cidr: "10.42.0.0/24".into(),
        mtu: 1380,
        nodes: vec![],
        policy: layernet_core::policy::Policy::default(),
    };
    assert_eq!(bp.allocate(None).unwrap(), "10.42.0.1");
    bp.policy.ipv4_pool = Some(layernet_core::policy::AddressPool {
        automatic: false,
        start: "10.42.0.10".into(),
        end: "10.42.0.20".into(),
    });
    assert!(bp.allocate(None).is_err());
    assert!(bp.allocate(Some(" ")).is_err());
    assert_eq!(bp.allocate(Some("10.42.0.9")).unwrap(), "10.42.0.9");
    bp.policy.ipv4_pool.as_mut().unwrap().automatic = true;
    let ip = bp.allocate(None).unwrap();
    assert_eq!(ip, "10.42.0.10");
    bp.nodes.push(crate::domain::Member {
        id: Uuid::new_v4().to_string(),
        name: "node".into(),
        ip,
        mtu_override: None,
    });
    assert!(bp.allocate(Some("10.42.0.10")).is_err());
    assert_eq!(bp.allocate(None).unwrap(), "10.42.0.11");
    assert_eq!(bp.allocate(Some("10.42.0.9")).unwrap(), "10.42.0.9");
}

#[tokio::test]
async fn stale_or_mismatching_reports_cannot_mark_a_new_revision_applied() {
    let (c, token, id) = fixture().await;
    let session = Uuid::new_v4();
    let d = c
        .desired(&token, Uuid::new_v4(), session, "2.7.2", None)
        .await
        .unwrap();
    sqlx::query("UPDATE nodes SET mtu_override=1320,revision=2")
        .execute(c.db.test_pool())
        .await
        .unwrap();
    let mut observed = Observed {
        hostname: d.hostname,
        ip: d.ip,
        mtu: 1380,
    };
    c.report(session, 1, Ok(observed.clone())).await;
    assert_eq!(c.node("a", &id).await.unwrap().state, "pending");
    c.report(session, 2, Ok(observed.clone())).await;
    let wrong = c.node("a", &id).await.unwrap();
    assert_eq!(wrong.state, "error");
    assert_eq!(wrong.applied_revision, None);
    observed.mtu = 1320;
    c.report(session, 2, Ok(observed)).await;
    c.report(session, 1, Err("old error".into())).await;
    let verified = c.node("a", &id).await.unwrap();
    assert_eq!(verified.state, "applied");
    assert_eq!(verified.applied_revision, Some(2));
    assert!(verified.error.is_none());
}

#[tokio::test]
async fn refresh_keeps_the_original_transport_shutdown_handle() {
    let (c, token, _) = fixture().await;
    let (machine, session) = (Uuid::new_v4(), Uuid::new_v4());
    let (closed, mut signal) = tokio::sync::oneshot::channel();
    c.authenticate(&token, machine, session, "2.7.2", || {
        Some(Box::new(move || closed.send(()).unwrap()))
    })
    .await
    .unwrap()
    .unwrap();
    let (revision, mut draft) = c.blueprint("a").await.unwrap();
    draft.mtu += 10;
    c.apply("a", revision, draft.clone(), "mtu", true)
        .await
        .unwrap();
    for _ in 0..2 {
        let updated = c
            .authenticate(&token, machine, session, "2.7.2", || {
                panic!("refresh replaced live transport")
            })
            .await
            .unwrap()
            .unwrap();
        assert_eq!(i64::from(updated.mtu), draft.mtu);
    }
    let active = c.sessions.lock().await.remove(&session).unwrap();
    active.close();
    assert!(signal.try_recv().is_ok());
}

#[tokio::test]
async fn only_persisted_gateway_changes_invalidate_cached_targets() {
    use crate::gateway::GatewaySettings;
    let (c, token, id) = fixture().await;
    let (machine, session) = (Uuid::new_v4(), Uuid::new_v4());
    let mut changes = c.changes();
    let settings = GatewaySettings {
        address: "first.test:22020".into(),
        enabled: true,
        ..Default::default()
    };
    c.save_entry(settings).await.unwrap();
    let initial = c
        .desired(&token, machine, session, "2.7.2", None)
        .await
        .unwrap();
    let revision = c.network("a").await.unwrap().revision;
    let original = c.gateway.service().unwrap();
    let next = GatewaySettings {
        address: "second.test:22020".into(),
        enabled: true,
        revision: 1,
        ..Default::default()
    };
    sqlx::query("CREATE TRIGGER reject_gateway BEFORE UPDATE ON gateway_settings BEGIN SELECT RAISE(ABORT,'rollback'); END;")
        .execute(c.db.test_pool()).await.unwrap();
    assert!(matches!(
        c.save_entry(next.clone()).await,
        Err(ApiError::Database)
    ));
    assert!(Arc::ptr_eq(&original, &c.gateway.service().unwrap()));
    assert!(c.sessions.lock().await[&session].cached.is_some());
    sqlx::query("DROP TRIGGER reject_gateway")
        .execute(c.db.test_pool())
        .await
        .unwrap();

    c.save_entry(next).await.unwrap();
    assert!(!Arc::ptr_eq(&original, &c.gateway.service().unwrap()));
    assert!(c.sessions.lock().await[&session].cached.is_none());
    assert_eq!(c.network("a").await.unwrap().revision, revision);
    let node = c.node("a", &id).await.unwrap();
    assert!(node.online);
    assert_eq!(node.revision, initial.revision);
    let refreshed = c
        .desired(&token, machine, session, "2.7.2", None)
        .await
        .unwrap();
    assert_eq!(refreshed.revision, initial.revision);
    assert!(refreshed.identity_keys == initial.identity_keys);
    assert!(changes.try_recv().is_err());
}

#[tokio::test]
async fn detached_observations_do_not_block_disconnect_or_resurrect_stale_metrics() {
    let (c, token, id) = fixture().await;
    let sid = Uuid::new_v4();
    let desired = c
        .desired(&token, Uuid::new_v4(), sid, "2.7.2", None)
        .await
        .unwrap();
    let rev = desired.revision;
    let labels = format!("network=\"a\",node=\"{id}\"");
    c.report(
        sid,
        rev,
        Ok(Observed {
            ip: desired.ip,
            mtu: desired.mtu,
            hostname: desired.hostname,
        }),
    )
    .await;
    c.telemetry(
        sid,
        rev,
        serde_json::json!({"rx_bytes":0, "tx_bytes":29, "counter_epoch":"one"}),
        HashMap::from([("client".into(), "test-profile".into())]),
    )
    .await;

    let read = c.sessions.observations().await;
    assert!(c.sessions.table.try_lock().is_ok());
    let entry = &read[&id];
    let at = entry.updated_at;
    assert_eq!(entry.verified, Some(rev));
    assert!(entry.error_revision.is_none());
    assert_eq!(entry.fresh_stats(rev, at + 29).unwrap()["tx_bytes"], 29);
    assert!(entry.fresh_stats(rev, at + 30).is_none());
    assert!(entry.fresh_stats(rev, at - 1).is_none());
    assert!(entry.fresh_stats(rev + 1, at).is_none());

    let metrics = crate::observability::metrics(&c).await.unwrap();
    for (key, value) in [
        ("online", 1),
        ("synced", 1),
        ("last_report_timestamp_seconds", at),
        ("rx_bytes_total", 0),
        ("tx_bytes_total", 29),
    ] {
        assert!(
            metrics
                .lines()
                .any(|line| line == format!("layernet_{key}{{{labels}}} {value}")),
            "{key}"
        );
    }
    assert!(!metrics.contains("test-profile"));
    c.disconnected(sid).await;
    assert_eq!(entry.fresh_stats(rev, at).unwrap()["tx_bytes"], 29);
    let offline = crate::observability::metrics(&c).await.unwrap();
    for key in ["online", "synced"] {
        assert!(
            offline
                .lines()
                .any(|line| line == format!("layernet_{key}{{{labels}}} 0"))
        );
    }
    assert!(!offline.contains("layernet_last_report_timestamp_seconds{"));
    assert!(!offline.contains("layernet_rx_bytes_total{"));
    assert!(!offline.contains("layernet_tx_bytes_total{"));
}

#[tokio::test]
async fn profile_access_requires_the_verified_current_session_for_the_same_network() {
    let (c, token, node) = fixture().await;
    let sid = Uuid::new_v4();
    let desired = c
        .desired(&token, Uuid::new_v4(), sid, "2.7.2", None)
        .await
        .unwrap();
    let rev = desired.revision;
    c.telemetry(
        sid,
        rev,
        serde_json::json!({"rx_bytes":1, "tx_bytes":2, "counter_epoch":"one"}),
        HashMap::from([("client".into(), "test-profile".into())]),
    )
    .await;
    assert!(
        c.sessions
            .profiles()
            .await
            .verified("a", &node, rev, "client")
            .is_none()
    );
    c.report(
        sid,
        rev,
        Ok(Observed {
            ip: desired.ip,
            mtu: desired.mtu,
            hostname: desired.hostname,
        }),
    )
    .await;
    {
        let profiles = c.sessions.profiles().await;
        assert!(c.sessions.table.try_lock().is_err());
        assert!(profiles.verified("a", &node, rev, "client").is_some());
        assert!(profiles.verified("b", &node, rev, "client").is_none());
        assert!(profiles.verified("a", &node, rev + 1, "client").is_none());
        assert!(profiles.verified("a", &node, rev, "other").is_none());
    }
    c.sessions.lock().await.get_mut(&sid).unwrap().updated_at -= 30;
    assert!(
        c.sessions
            .profiles()
            .await
            .verified("a", &node, rev, "client")
            .is_none()
    );
}
