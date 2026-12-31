use super::*;
use crate::{
    auth::{random_key, token_hash},
    control::tests::fixture,
};
use history::{History, PathKey};
use serde_json::json;

fn wire(id: u64, loss: f64, primary: bool, traffic: u64) -> Value {
    json!({"channel":id,"peer_id":2,"protocol":if id==1{"udp"}else{"tcp"},
        "loss_rate":loss,"latency_ms":id*10,"is_default":primary,
        "rx_bytes_per_sec":traffic,"tx_bytes_per_sec":0})
}

fn observe(m: &mut Monitor, at: i64, rows: Vec<Value>) -> Update {
    let peers = HashMap::from([(
        2,
        (
            "other".into(),
            Identity {
                peer: 2,
                revision: 3,
                epoch: Uuid::from_u128(7),
            },
        ),
    )]);
    let mut stats = json!({"peer_id":1,"counter_epoch":Uuid::from_u128(6),"peers":rows});
    m.observe(1, &peers, &mut stats, at)
}

#[test]
fn quality_holds_for_real_elapsed_time_and_recovery_has_hysteresis() {
    for (value, delay, hold) in [
        (0.03, 120, 120),
        (0.06, 60, 120),
        (0.13, 30, 60),
        (0.25, 15, 60),
    ] {
        let mut m = Monitor::default();
        for at in (0..delay).step_by(5) {
            let o = observe(&mut m, at, vec![wire(1, value, true, 1)]);
            assert!(o.events.is_empty());
            assert_eq!(o.reports["other"].reason, Reason::Pending);
        }
        let opened = observe(&mut m, delay, vec![wire(1, value, true, 1)]);
        assert_eq!(opened.events.len(), 1);
        assert_eq!(
            opened.reports["other"].state,
            if value > 0.1 {
                State::Critical
            } else {
                State::Degraded
            }
        );
        let episode = opened.events[0].episode;
        for at in (delay + 5..delay + hold + 5).step_by(5) {
            let o = observe(&mut m, at, vec![wire(1, 0., true, 1)]);
            assert!(o.reports["other"].recovering);
            assert!(
                o.events
                    .iter()
                    .all(|e| e.episode == episode && e.kind == "loss")
            );
        }
        let closed = observe(&mut m, delay + hold + 5, vec![wire(1, 0., true, 1)]);
        assert_eq!(closed.events[0].episode, episode);
        assert_eq!(closed.events[0].kind, "recovered");
        assert_eq!(closed.reports["other"].state, State::Healthy);
    }
}

#[test]
fn quality_does_not_promote_an_idle_backup_or_pick_the_fastest() {
    for (primary, rate, expected) in [
        (false, 30, Reason::Alternate),
        (true, 20, Reason::Default),
        (false, 5000, Reason::Active),
    ] {
        let mut m = Monitor::default();
        for at in (0..=45).step_by(5) {
            let mut rows = vec![wire(1, 0.16, primary, rate), wire(2, 0., !primary, 4000)];
            if at % 10 == 0 {
                rows.reverse()
            }
            let u = observe(&mut m, at, rows);
            let r = &u.reports["other"];
            if at >= 30 {
                assert_eq!(r.reason, expected);
                assert_eq!(r.state.alert(), primary || rate > 30);
                assert_eq!(r.healthy_channels, 1);
            }
            assert_eq!(r.default_switches, 0);
            assert_eq!(r.reconnects, 0);
            assert_eq!(
                u.events.len(),
                usize::from(at == 30 && (primary || rate > 30))
            );
        }
    }
}

#[test]
fn quality_missing_replaced_channels_and_epoch_changes_never_recover() {
    for case in 0..5 {
        let mut m = Monitor::default();
        for at in (0..=15).step_by(5) {
            observe(&mut m, at, vec![wire(1, 0.4, true, 600)]);
        }
        let mut row = wire(1, 0., true, 600);
        let out = match case {
            0 => observe(&mut m, 20, vec![]),
            1 => observe(&mut m, 20, vec![wire(2, 0., true, 0)]),
            2 => observe(&mut m, 45, vec![row]),
            3 => {
                row["loss_rate"] = Value::Null;
                observe(&mut m, 20, vec![row])
            }
            _ => m.reset(20, "配置变更"),
        };
        assert_eq!(out.events.len(), 1);
        assert_eq!(out.events[0].kind, "link_ended");
        if case == 0 {
            observe(&mut m, 25, vec![]);
            assert_eq!(
                observe(&mut m, 30, vec![wire(3, 0., false, 200)]).reports["other"].reconnects,
                1
            );
        }
        if case == 1 {
            assert_eq!(
                out.reports["other"].reconnects, 0,
                "UDP to TCP is a change of transport, not a UDP reconnect"
            );
        }
    }
}

#[test]
fn quality_flapping_defaults_and_overlapping_bands_share_one_episode() {
    let mut m = Monitor::default();
    let mut episode = None;
    for at in (0..=150).step_by(5) {
        let primary = at < 25 || at == 40 || at >= 80;
        let value = match at {
            0 => 0.43,
            5..=15 => 0.22,
            20..=95 => 0.03,
            _ => 0.,
        };
        let u = observe(
            &mut m,
            at,
            vec![wire(1, value, primary, 10), wire(2, 0., !primary, 10)],
        );
        let q = &u.reports["other"];
        if at == 15 {
            episode = q.episode;
            assert_eq!(q.detected_at, Some(0));
            assert_eq!(q.since, Some(15));
            assert_eq!(q.peak_loss, Some(0.43));
        }
        if (15..100).contains(&at) {
            assert!(episode.is_some());
            assert_eq!(q.episode, episode);
            if !primary {
                assert_eq!(q.reason, Reason::Switching);
            }
        }
        for event in u.events {
            assert_eq!(Some(event.episode), episode);
            assert_eq!(event.kind, if at == 100 { "recovered" } else { "loss" });
        }
        if at >= 100 {
            assert_eq!(q.state, State::Healthy);
        }
    }
}

#[test]
fn quality_switching_to_a_healthy_alternate_does_not_claim_recovery() {
    let mut m = Monitor::default();
    for at in (0..=85).step_by(5) {
        let u = observe(
            &mut m,
            at,
            vec![wire(1, 0.25, at <= 15, 10), wire(2, 0., at > 15, 30)],
        );
        if at == 75 {
            assert_eq!(u.events[0].kind, "link_ended");
            assert_eq!(u.reports["other"].state, State::Partial);
        } else if at > 15 {
            assert!(u.events.is_empty());
        }
    }
}

#[test]
fn quality_idle_direct_channels_do_not_require_a_default_or_traffic() {
    let mut m = Monitor::default();
    let mut udp = wire(1, 0., false, 0);
    let mut tcp = wire(2, 0., false, 12);
    udp["is_default"] = Value::Null;
    tcp["is_default"] = Value::Null;
    for at in [0, 5, 10] {
        let u = observe(&mut m, at, vec![udp.clone(), tcp.clone()]);
        let q = &u.reports["other"];
        if at == 0 {
            assert_eq!(q.state, State::Unknown);
            assert_eq!(q.reason, Reason::Unmeasured);
        } else {
            assert_eq!(q.healthy_channels, 2);
            assert_eq!(q.state, State::Healthy);
            assert_eq!(q.reason, Reason::Measured);
        }
        assert!(u.events.is_empty());
    }
    udp["loss_rate"] = json!(0.02);
    let u = observe(&mut m, 15, vec![udp.clone(), tcp.clone()]);
    assert_eq!(u.reports["other"].state, State::Healthy);
    udp["loss_rate"] = json!(0.16);
    for at in (20..=50).step_by(5) {
        let u = observe(&mut m, at, vec![udp.clone(), tcp.clone()]);
        let q = &u.reports["other"];
        assert_eq!(q.state, State::Partial);
        let expected = if at < 50 {
            Reason::Pending
        } else {
            Reason::Alternate
        };
        assert_eq!(q.reason, expected);
        assert!(u.events.is_empty());
    }
}

#[test]
fn quality_idle_channels_still_require_complete_measurements() {
    for missing in ["channel", "latency_ms", "loss_rate"] {
        let mut m = Monitor::default();
        let mut row = wire(1, 0., false, 0);
        row[missing] = Value::Null;
        for at in [0, 5] {
            let u = observe(&mut m, at, vec![row.clone(), wire(2, 0., false, 0)]);
            assert_eq!(u.reports["other"].state, State::Unknown);
            assert_eq!(u.reports["other"].reason, Reason::Unmeasured);
        }
    }
}

#[test]
fn quality_counts_reopened_transports_once() {
    let mut m = Monitor::default();
    let mut backup = wire(1, 0., false, 0);
    backup["is_default"] = Value::Null;
    for at in [0, 5, 10] {
        let u = observe(&mut m, at, vec![backup.clone(), wire(2, 0., false, 1)]);
        assert_eq!(u.reports["other"].reconnects, 0);
    }
    let removed = observe(&mut m, 15, vec![wire(2, 0., true, 1)]);
    assert!(removed.points[0].1.gap);
    assert_eq!(removed.reports["other"].reconnects, 0);
    observe(&mut m, 20, vec![wire(2, 0., true, 1)]);
    backup["channel"] = json!(3);
    for at in [25, 30] {
        let u = observe(&mut m, at, vec![wire(2, 0., true, 1), backup.clone()]);
        assert_eq!(u.reports["other"].reconnects, 1);
        assert_eq!(u.points[0].1.reconnects, u32::from(at == 25));
    }
}

#[test]
fn quality_relay_epoch_reset_and_stale_telemetry_never_join_incidents() {
    let mut m = Monitor::default();
    for at in (0..=15).step_by(5) {
        observe(&mut m, at, vec![wire(1, 0.4, true, 0)]);
    }
    let mut row = json!({"peer_id":1,"counter_epoch":Uuid::from_u128(6),"peers":[wire(1,0.4,true,0)],
        "routes":[{"peer_id":2,"next_hop":3}]});
    let mut peers = HashMap::from([(
        2,
        (
            "other".into(),
            Identity {
                peer: 2,
                revision: 3,
                epoch: Uuid::from_u128(7),
            },
        ),
    )]);
    let relay = m.observe(1, &peers, &mut row, 20);
    assert_eq!(relay.events[0].kind, "link_ended");
    assert_eq!(relay.reports["other"].reason, Reason::Relayed);
    assert!(!relay.reports["other"].state.alert());
    row["routes"][0]["next_hop"] = json!(2);
    peers.get_mut(&2).unwrap().1.epoch = Uuid::from_u128(8);
    let next = m.observe(1, &peers, &mut row, 25);
    assert!(next.points[0].1.gap);
    assert_eq!(next.reports["other"].reason, Reason::Pending);
    assert!(next.events.is_empty());
    let gap = m.observe(1, &peers, &mut row, 60);
    let mut h = History::default();
    let key = PathKey {
        network: "a".into(),
        source: "x".into(),
        target: "y".into(),
    };
    for (_, point) in gap.points {
        h.record(key.clone(), point);
    }
    for span in [5, 60, 300] {
        let data = h.data(&key, span, 0, 60);
        assert_eq!(data.len(), 1);
        assert!(data[0].gap);
        assert!(!data[0].changes.is_empty());
        assert_eq!(data[0].protocols["UDP"].loss, Some(0.4));
    }
}

#[test]
fn quality_first_role_measurement_and_rate_gaps_are_not_activity_changes() {
    let mut m = Monitor::default();
    for at in (0..=55).step_by(5) {
        let mut slow = wire(1, 0., false, 10);
        // Very small source frames still provide evidence of data on UDP.
        if at < 20 {
            slow["fec"] = json!({"delta":{"rx_sources":1}});
        }
        if at == 35 {
            slow["rx_bytes_per_sec"] = Value::Null;
        }
        let u = observe(&mut m, at, vec![slow, wire(2, 0., true, 4000)]);
        let r = &u.reports["other"];
        assert_eq!(r.active_switches, u32::from(at >= 30));
        if at == 30 {
            assert!(
                u.points[0]
                    .1
                    .changes
                    .iter()
                    .any(|c| c.text.contains("#1、#2 → #2"))
            );
        }
    }
}

#[test]
fn quality_transient_storage_failure_retains_the_original_episode_id_and_time() {
    let mut m = Monitor::default();
    for at in [0, 5, 10] {
        observe(&mut m, at, vec![wire(1, 0.4, true, 100)]);
    }
    let first = observe(&mut m, 15, vec![wire(1, 0.4, true, 100)]);
    let event = &first.events[0];
    m.write_failed(event);
    let again = observe(&mut m, 20, vec![wire(1, 0.4, true, 100)]);
    assert_eq!(again.events[0].episode, event.episode);
    assert_eq!(again.events[0].at, 15);
    assert!(
        observe(&mut m, 25, vec![wire(1, 0.4, true, 100)])
            .events
            .is_empty()
    );
    m.reset(30, "配置版本变化");
    m.write_failed(event);
    assert!(
        observe(&mut m, 35, vec![wire(1, 0.4, true, 100)])
            .events
            .is_empty()
    );
}

#[test]
fn quality_does_not_reopen_flushed_intervals_for_late_callbacks() {
    let key = PathKey {
        network: "n".into(),
        source: "a".into(),
        target: "b".into(),
    };
    let mut h = History::default();
    let mut point = Point {
        at: 45,
        ..Default::default()
    };
    point.observe(&wire(1, 0.25, true, 100));
    assert!(h.record(key.clone(), point.clone()));
    h.sweep(75);
    let written = h.pending();
    assert_eq!(written.len(), 1);
    h.written(&written);
    point.at = 55;
    assert!(!h.record(key.clone(), point));
    h.sweep(90);
    assert!(h.pending().is_empty());
    assert_eq!(h.data(&key, 300, 0, 90).len(), 1);
}

#[test]
fn quality_distinguishes_transports_and_tracks_roles_even_without_cached_default() {
    let mut m = Monitor::default();
    let mut points = vec![];
    for at in (0..=30).step_by(5) {
        let mut row = wire(1, 0.15, false, 2200);
        row["latency_ms"] = json!(at + 15);
        row["is_default"] = match at {
            0 => json!(true),
            5 => Value::Null,
            _ => json!(false),
        };
        row["fec"] = json!({"active":true,"delta":{"tx_sources":1,"tx_source_bytes":400,"tx_repair_bytes":500,"recovered":1}});
        let u = observe(&mut m, at, vec![row, wire(2, 0., at >= 10, 0)]);
        let p = &u.points[0].1;
        if at > 0 {
            assert_eq!(p.protocols["UDP"].jitter_ms, Some(5.));
        }
        assert_eq!(p.protocols["TCP"].loss, Some(0.));
        assert_eq!(p.protocols["UDP"].fec.as_ref().unwrap().recovered, 1);
        points.push(p.clone());
        if at == 30 {
            assert_eq!(u.reports["other"].default_switches, 1);
        }
    }
    let mut h = History::default();
    let key = PathKey {
        network: "a".into(),
        source: "x".into(),
        target: "y".into(),
    };
    for p in points {
        h.record(key.clone(), p);
    }
    let minute = h.data(&key, 60, 0, 60);
    let fec = minute[0].protocols["UDP"].fec.as_ref().unwrap();
    assert_eq!(fec.tx_repair_bytes, 3500);
    assert_eq!(fec.tx_source_bytes, 2800);
    assert_eq!(fec.recovered, 7);
    assert_eq!(
        minute[0]
            .changes
            .iter()
            .filter(|e| e.text.contains("默认"))
            .count(),
        1
    );
    h.sweep(1000);
    assert!(h.data(&key, 5, 0, 1000).is_empty());
    assert_eq!(h.pending().len(), 2);
}

#[tokio::test]
async fn quality_buckets_and_incidents_are_isolated_and_durable() {
    let (c, _, a) = fixture().await;
    verify_storage(c, a).await;
}

#[tokio::test]
#[ignore = "uses the empty loopback test cluster from make test-postgres"]
async fn postgres_quality() {
    let db = crate::database::postgres(
        "postgresql://layernet@127.0.0.1/link_test?sslrootcert=/work/.local/server.crt",
    )
    .await
    .unwrap();
    let (c, _, a) = crate::control::tests::fixture_with(db).await;
    verify_storage(c, a).await;
}

async fn verify_storage(c: crate::control::Control, a: String) {
    let b = Uuid::new_v4().to_string();
    sqlx::query("INSERT INTO nodes(id,network_id,name,ip,token_digest) VALUES($1,'a','Other','10.42.0.2',$2)")
        .bind(&b).bind(token_hash(&random_key())).execute(c.db.test_pool()).await.unwrap();
    let key = PathKey {
        network: "a".into(),
        source: a.clone(),
        target: b.clone(),
    };
    let mut m = Monitor::default();
    for at in (0..=90).step_by(5) {
        let mut update = observe(
            &mut m,
            at,
            vec![wire(1, if at <= 15 { 0.5 } else { 0. }, true, 15)],
        );
        for e in &mut update.events {
            e.target = b.clone();
            e.revision = 1;
            assert!(c.db.save_link_event(&a, 1, e).await.unwrap());
        }
        for (_, point) in update.points {
            c.links.lock().await.record(key.clone(), point);
        }
    }
    let events: Vec<(String, String)> = sqlx::query_as("SELECT kind,message FROM activity")
        .fetch_all(c.db.test_pool())
        .await
        .unwrap();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].0, "recovered");
    assert!(c.db.open_link_events(100).await.unwrap().is_empty());
    assert!(events[0].1.contains("Node → Other"));
    assert!(events[0].1.contains("50.0%"));
    c.shutdown_links().await;
    assert!(c.links.lock().await.pending().is_empty());
    let rows = c.db.resume_link_buckets(92).await.unwrap();
    assert_eq!(rows.len(), 2);
    let mut resumed = History::default();
    resumed.resume(rows);
    let mut next = Point {
        at: 95,
        gap: true,
        ..Default::default()
    };
    next.observe(&wire(2, 0., true, 900));
    resumed.record(key.clone(), next);
    let sample = &resumed.data(&key, 300, 0, 100)[0];
    assert!(sample.gap);
    assert_eq!(sample.protocols["UDP"].loss, Some(0.5));
    assert_eq!(sample.protocols["TCP"].loss, Some(0.0));
    let read = c.db.link_history(&key, 60, 0, 200).await.unwrap();
    assert_eq!(read.len(), 2);
    assert_eq!(read[0].protocols["UDP"].loss, Some(0.5));
    let mut foreign = key.clone();
    foreign.network = "b".into();
    assert!(c.db.has_link_members(&key).await.unwrap());
    assert!(!c.db.has_link_members(&foreign).await.unwrap());
    assert!(
        c.db.link_history(&foreign, 60, 0, 200)
            .await
            .unwrap()
            .is_empty()
    );
    c.db.prune_link_history(90000).await.unwrap();
    assert!(
        c.db.link_history(&key, 60, 0, 200)
            .await
            .unwrap()
            .is_empty()
    );
    assert_eq!(c.db.link_history(&key, 300, 0, 200).await.unwrap().len(), 1);
    c.db.prune_link_history(700000).await.unwrap();
    assert!(
        c.db.link_history(&key, 300, 0, 200)
            .await
            .unwrap()
            .is_empty()
    );
}
