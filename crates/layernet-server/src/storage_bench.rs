//! Invoked only by make bench-storage, against disposable loopback databases.
use crate::control::{Control, now};
use crate::control::{random_key, token_hash};
use layernet_core::engine::Observed;
use layernet_easytier::Handler;
use serde_json::json;
use std::collections::HashMap;
use std::time::Instant;
use uuid::Uuid;

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "requires make bench-storage"]
async fn storage_benchmark() {
    for pg in [false, true] {
        let storage = if pg {
            crate::database::postgres(
                "postgresql://layernet@127.0.0.1/bench?sslrootcert=/work/.local/server.crt",
            )
            .await
            .unwrap()
        } else {
            crate::database::sqlite("/work/.local/bench.db".into())
                .await
                .unwrap()
        };
        let c = Control::new(
            storage,
            "127.0.0.1:0".parse().unwrap(),
            crate::auth::Auth::test(),
        );
        c.prepare().await.unwrap();
        println!("backend={}", if pg { "PostgreSQL" } else { "SQLite" });
        let policy = layernet_core::policy::Policy::default();
        for net in ["burst", "history"] {
            sqlx::query("INSERT INTO networks(id,name,cidr,mtu,network_secret,policy) VALUES($1,$1,'10.42.0.0/16',1380,$2,$3)")
                .bind(net).bind(random_key()).bind(crate::domain::encode(&policy).unwrap()).execute(c.db.test_pool()).await.unwrap();
        }
        let mut sessions = vec![];
        let mut tx = c.db.test_pool().begin().await.unwrap();
        for i in 0..576 {
            let token = random_key();
            let net = if i < 64 { "burst" } else { "history" };
            let id = Uuid::new_v4().to_string();
            let ip = format!("10.42.{}.{}", i / 254, 1 + i % 254);
            sqlx::query(
                "INSERT INTO nodes(id,network_id,name,ip,token_digest) VALUES($1,$2,$3,$4,$5)",
            )
            .bind(&id)
            .bind(net)
            .bind(format!("n{i}"))
            .bind(ip)
            .bind(token_hash(&token))
            .execute(&mut *tx)
            .await
            .unwrap();
            if i < 64 {
                sessions.push((Uuid::new_v4(), token));
            }
        }
        tx.commit().await.unwrap();
        let mut live = vec![];
        for (sid, token) in sessions {
            let desired = c
                .desired(&token, Uuid::new_v4(), sid, "2.7.2", None)
                .await
                .unwrap();
            live.push((
                sid,
                Observed {
                    hostname: desired.hostname,
                    ip: desired.ip,
                    mtu: desired.mtu,
                },
            ));
        }
        sqlx::query("CREATE TABLE writes (kind text NOT NULL)")
            .execute(c.db.test_pool())
            .await
            .unwrap();
        if pg {
            sqlx::query("CREATE FUNCTION count_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN INSERT INTO writes VALUES (TG_TABLE_NAME); RETURN NEW; END $$").execute(c.db.test_pool()).await.unwrap();
            sqlx::query("CREATE TRIGGER sample_count AFTER INSERT OR UPDATE ON samples FOR EACH ROW EXECUTE FUNCTION count_write()").execute(c.db.test_pool()).await.unwrap();
            sqlx::query("CREATE TRIGGER node_count AFTER UPDATE ON nodes FOR EACH ROW EXECUTE FUNCTION count_write()").execute(c.db.test_pool()).await.unwrap();
        } else {
            for sql in [
                "CREATE TRIGGER sample_count AFTER INSERT ON samples BEGIN INSERT INTO writes VALUES ('samples'); END",
                "CREATE TRIGGER sample_update AFTER UPDATE ON samples BEGIN INSERT INTO writes VALUES ('samples'); END",
                "CREATE TRIGGER node_count AFTER UPDATE ON nodes BEGIN INSERT INTO writes VALUES ('nodes'); END",
            ] {
                sqlx::query(sql).execute(c.db.test_pool()).await.unwrap();
            }
        }
        for stride in [4, 1] {
            sqlx::query("DELETE FROM writes")
                .execute(c.db.test_pool())
                .await
                .unwrap();
            let mut waits = vec![];
            let started = Instant::now();
            let minute = now() / 60;
            for tick in 0..12 {
                let mut tasks = tokio::task::JoinSet::new();
                for (sid, observed) in live.iter().cloned() {
                    let c = c.clone();
                    tasks.spawn(async move {
                        let value = 1000 / stride + tick / stride;
                        let stats =
                            json!({"rx_bytes":value,"tx_bytes":value*2,"counter_epoch":"stable"});
                        let (_, delay) = tokio::join!(biased;
                            async {
                                c.telemetry(sid,1,stats,HashMap::new()).await;
                                c.report(sid,1,Ok(observed)).await;
                            },
                            async {
                                let t=Instant::now();
                                let _guard=c.sessions.lock().await;
                                t.elapsed().as_micros()
                            }
                        );
                        delay
                    });
                }
                while let Some(res) = tasks.join_next().await {
                    waits.push(res.unwrap());
                }
            }
            let elapsed = started.elapsed().as_micros();
            waits.sort_unstable();
            let writes: Vec<(String, i64)> =
                sqlx::query_as("SELECT kind,count(*) FROM writes GROUP BY kind ORDER BY kind")
                    .fetch_all(c.db.test_pool())
                    .await
                    .unwrap();
            let expected = 1000 / stride + 11 / stride;
            let count: i64 = sqlx::query_scalar(
                "SELECT count(DISTINCT node_id) FROM samples WHERE rx=$1 AND tx=$2 AND counter_epoch='stable'",
            )
            .bind(expected as i64)
            .bind((2 * expected) as i64)
            .fetch_one(c.db.test_pool())
            .await
            .unwrap();
            assert_eq!(count, 64);
            if minute == now() / 60 {
                let expected_writes = if stride == 4 {
                    vec![("nodes".to_owned(), 64), ("samples".to_owned(), 192)]
                } else {
                    vec![("samples".to_owned(), 768)]
                };
                assert_eq!(writes, expected_writes);
            }
            assert!(
                c.network("burst")
                    .await
                    .unwrap()
                    .nodes
                    .iter()
                    .all(|n| n.state == "applied")
            );
            println!(
                "stride={stride} elapsed_us={elapsed} lock_p95_us={} writes={writes:?} minute_changed={}",
                waits[waits.len() * 95 / 100],
                minute != now() / 60
            );
        }
        sqlx::query(if pg {
            "DROP TRIGGER sample_count ON samples"
        } else {
            "DROP TRIGGER sample_count"
        })
        .execute(c.db.test_pool())
        .await
        .unwrap();
        let base = now() / 60;
        sqlx::query(
            "WITH RECURSIVE ticks(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM ticks WHERE i<1446)
         INSERT INTO samples(node_id,minute,rx,tx,counter_epoch)
         SELECT id,$1+i,i*2,i*3,id FROM nodes CROSS JOIN ticks WHERE network_id='history'",
        )
        .bind(base - 1440)
        .execute(c.db.test_pool())
        .await
        .unwrap();
        sqlx::query("ANALYZE samples")
            .execute(c.db.test_pool())
            .await
            .unwrap();
        let mut series = vec![];
        for step in [0, 0, 0, 0, 1, 2, 3, 4, 5] {
            let start = Instant::now();
            let data = c
                .traffic_history
                .overview(&c.db, "history", base + step)
                .await
                .unwrap();
            let body = serde_json::to_vec(&data).unwrap();
            series.push(start.elapsed().as_micros());
            assert!(!body.is_empty());
            let points = data["points"].as_array().unwrap();
            assert_eq!(points.len(), 1440);
            assert_eq!(points[0]["minute"], base + step - 1439);
            assert!(points.iter().all(|p| p["rx"] == 1024 && p["tx"] == 1536));
            let nodes = data["nodes"].as_array().unwrap();
            assert_eq!(nodes.len(), 512);
            assert!(
                nodes
                    .iter()
                    .all(|n| n["day"]["rx"] == 2880 && n["recent"].as_array().unwrap().len() == 15)
            );
        }
        println!("overview_us [cold, same x3, rolling x5] = {series:?}");
        crate::runtime::traffic_history::tests::verify_window(&c).await;
        verify_snapshot_and_rollback(&c.db, base).await;
    }
}

// Outside all timed sections. Both backends use separate reader and writer pools here.
async fn verify_snapshot_and_rollback(db: &crate::database::Database, minute: i64) {
    let net = "history";
    let mut window = db.sample_window(net).await.unwrap();
    let before = window.range(minute, minute).await.unwrap();
    assert_eq!(before.nodes.len(), 512);
    let member = before.nodes.keys().next().unwrap();
    let rev = window.revision;

    // Simulate cancellation after the audit and snapshot have been written.
    {
        let mut tx = db.begin().await.unwrap();
        tx.delete_node(net, member).await.unwrap();
        tx.bump_network(net).await.unwrap();
        tx.record(net, "cancelled").await.unwrap();
    }
    assert!(db.events(net).await.unwrap().is_empty());
    assert!(db.versions(net).await.unwrap().is_empty());
    let mut tx = db.begin().await.unwrap();
    assert_eq!(tx.revision(net).await.unwrap(), rev);
    assert!(tx.node_revision(net, member).await.is_ok());
    tx.delete_node(net, member).await.unwrap();
    tx.bump_network(net).await.unwrap();
    tx.record(net, "committed").await.unwrap();
    tx.commit().await.unwrap();

    assert!(
        window
            .range(minute, minute)
            .await
            .unwrap()
            .nodes
            .contains_key(member)
    );
    window.commit().await.unwrap();
    let mut next = db.sample_window(net).await.unwrap();
    assert_eq!(next.revision, rev + 1);
    let after = next.range(minute, minute).await.unwrap();
    assert_eq!(after.nodes.len(), 511);
    assert!(!after.nodes.contains_key(member));
    next.commit().await.unwrap();
    assert_eq!(
        db.saved_version(net, rev + 1).await.unwrap().nodes.len(),
        511
    );
    assert_eq!(db.events(net).await.unwrap().len(), 1);
}
