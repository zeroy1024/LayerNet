//! Process-local counters and bounded windows. No I/O while holding the meter lock.
mod alerts;
mod process;
mod status;
use crate::{control::Control, error::ApiResult, now};
use axum::{Router, extract::State, http::StatusCode, routing::get};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
pub(crate) use status::{metrics, status};
use std::{
    collections::{BTreeMap, HashMap, HashSet, VecDeque},
    fmt::Write,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::time::timeout;

#[derive(Clone, Default)]
pub struct Monitor(Arc<Mutex<Meters>>);

#[derive(Default)]
struct Meters {
    // Buckets saturate at one minute even under a request flood.
    http: VecDeque<(i64, [u64; 12])>,
    totals: BTreeMap<&'static str, u64>,
    inflight: u64,
    backup_failed: bool,
    cleanup_failed: Option<bool>,
    last_sample: Option<i64>,
    last_heartbeat: Option<i64>,
    joins: HashMap<String, VecDeque<i64>>,
    lost: HashMap<String, i64>,
    publish: HashMap<String, Rollout>,
    convergence_ms: Option<u64>,
    reconcile_ms: Option<u64>,
    frame: Option<Value>,
    points: VecDeque<Point>,
    ready: Option<Instant>,
    active: Vec<alerts::Incident>,
}
struct Rollout {
    start: Instant,
    targets: HashMap<String, i64>,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Point {
    pub(crate) at: i64,
    pub(crate) cpu: Option<f64>,
    pub(crate) rss: Option<u64>,
    pub(crate) p95: Option<u64>,
}
const BUCKETS: [u64; 12] = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 5000, 30000];
const TOTALS: &[&str] = &[
    "http_requests",
    "http_errors",
    "et_connects",
    "et_disconnects",
    "et_reconnects",
    "et_denied",
    "et_reconciles",
    "et_rebuilds",
    "et_publish_failures",
    "readback_failures",
    "rollouts",
    "converged",
    "reports",
    "sample_failures",
    "storage_failures",
    "cleanup_failures",
    "backups",
    "backup_failures",
    "stream_drops",
];
impl Meters {
    fn add(&mut self, key: &'static str) {
        *self.totals.entry(key).or_default() += 1;
    }
    fn p95(&self, at: i64) -> Option<u64> {
        let mut counts = [0u64; 12];
        for (_, bucket) in self
            .http
            .iter()
            .filter(|(t, _)| (0..60).contains(&(at - t)))
        {
            for (a, b) in counts.iter_mut().zip(bucket) {
                *a += *b;
            }
        }
        let mut left = (counts.iter().sum::<u64>() * 95).div_ceil(100);
        if left == 0 {
            return None;
        }
        for (n, ms) in counts.into_iter().zip(BUCKETS) {
            if left <= n {
                return Some(ms);
            }
            left -= n;
        }
        None
    }
    fn commit(&mut self, net: &str, node: &str, revision: i64) {
        if let Some(r) = self.publish.get_mut(net)
            && r.targets.get(node) == Some(&revision)
        {
            r.targets.remove(node);
            if r.targets.is_empty() {
                self.convergence_ms = Some(r.start.elapsed().as_millis() as u64);
                self.publish.remove(net);
                self.add("converged");
            }
        }
    }
}
pub struct RequestTimer(Monitor, Instant);
impl Drop for RequestTimer {
    fn drop(&mut self) {
        let mut m = self.0.lock();
        m.inflight -= 1;
        let at = now();
        if m.http.back().is_none_or(|b| b.0 != at) {
            m.http.push_back((at, [0; 12]));
        }
        if m.http.len() > 60 {
            m.http.pop_front();
        }
        let ms = self.1.elapsed().as_micros().div_ceil(1000) as u64;
        let slot = BUCKETS.partition_point(|&b| b < ms).min(11);
        m.http.back_mut().unwrap().1[slot] += 1;
    }
}
impl Monitor {
    fn lock(&self) -> std::sync::MutexGuard<'_, Meters> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
    pub fn count(&self, k: &'static str) {
        self.lock().add(k);
    }
    pub fn request(&self) -> RequestTimer {
        let mut m = self.lock();
        m.inflight += 1;
        m.add("http_requests");
        RequestTimer(self.clone(), Instant::now())
    }
    pub fn backup(&self, success: bool) {
        let mut m = self.lock();
        m.backup_failed = !success;
        m.add(if success {
            "backups"
        } else {
            "backup_failures"
        });
    }
    pub fn cleaned(&self, success: bool) {
        let mut m = self.lock();
        m.cleanup_failed = Some(!success);
        if !success {
            m.add("cleanup_failures")
        }
    }
    pub fn heartbeat(&self) {
        self.lock().last_heartbeat = Some(now())
    }
    pub fn reconcile(&self, elapsed: Duration, rebuild: bool, failed: bool) {
        let mut m = self.lock();
        m.add("et_reconciles");
        m.reconcile_ms = Some(elapsed.as_millis() as u64);
        if rebuild {
            m.add("et_rebuilds")
        }
        if failed {
            m.add("et_publish_failures")
        }
    }
    pub fn join(&self, node: &str) {
        let mut m = self.lock();
        m.add("et_connects");
        let times = m.joins.entry(node.to_owned()).or_default();
        let at = now();
        times.retain(|t| at - t < 600);
        times.push_back(at);
        if times.len() > 7 {
            times.pop_front();
        }
        if times.len() > 1 {
            m.add("et_reconnects");
        }
    }
    pub fn leave(&self, node: &str) {
        let mut m = self.lock();
        m.add("et_disconnects");
        m.lost.insert(node.to_owned(), now());
    }
    pub fn sample(&self) {
        let mut m = self.lock();
        m.add("reports");
        m.last_sample = Some(now());
    }
    pub fn publish(&self, net: &str, targets: HashMap<String, i64>) {
        let mut m = self.lock();
        m.add("rollouts");
        m.publish.remove(net);
        if !targets.is_empty() {
            m.publish.insert(
                net.to_owned(),
                Rollout {
                    start: Instant::now(),
                    targets,
                },
            );
        }
    }
    // Activation and retry deliver the same configuration under a new revision.
    // Preserve both the original publication time and the set of pending members.
    pub fn advance_target(&self, net: &str, id: &str, previous: i64) {
        let mut m = self.lock();
        if let Some(version) = m.publish.get_mut(net).and_then(|r| r.targets.get_mut(id))
            && *version == previous
        {
            *version += 1;
        }
    }
    // Identity changes can also replace the grant list on other members.
    // A superseded rollout cannot count as a successful readback.
    pub fn supersede(&self, net: &str, id: &str, refreshed: &[String]) {
        let mut m = self.lock();
        if m.publish.get(net).is_some_and(|r| {
            r.targets.contains_key(id) || refreshed.iter().any(|n| r.targets.contains_key(n))
        }) {
            m.publish.remove(net);
        }
    }
    pub fn verified(&self, net: &str, id: &str, version: i64) {
        self.lock().commit(net, id, version);
    }
    fn ready(&self) -> bool {
        self.lock()
            .ready
            .is_some_and(|at| at.elapsed() < Duration::from_secs(16))
    }
    pub fn snapshot(&self) -> Value {
        let mut frame = self.lock().frame.clone().unwrap_or_default();
        if !frame.is_null()
            && frame["at"]
                .as_i64()
                .is_none_or(|t| !(0..16).contains(&(now() - t)))
        {
            frame["health"] = json!("unknown");
        }
        frame
    }
    pub fn metrics(&self, out: &mut String) {
        let (totals, active) = {
            let m = self.lock();
            (m.totals.clone(), m.active.clone())
        };
        let _ = writeln!(out, "layernet_ready {}", u8::from(self.ready()));
        for key in TOTALS {
            let _ = writeln!(
                out,
                "# TYPE layernet_{key}_total counter\nlayernet_{key}_total {}",
                totals.get(key).copied().unwrap_or(0)
            );
        }
        if let Value::Object(frame) = self.snapshot()
            && frame["health"] != "unknown"
        {
            for (key, value) in frame {
                if value.is_number() {
                    let _ = writeln!(out, "layernet_control_{key} {value}");
                }
            }
        }
        for a in active {
            if !a.rule.bytes().all(|b| b.is_ascii_lowercase())
                || !matches!(a.severity.as_str(), "warning" | "critical")
            {
                continue;
            }
            let _ = writeln!(
                out,
                "layernet_alert{{rule=\"{}\",severity=\"{}\"}} 1",
                a.rule, a.severity
            );
        }
    }
}

pub fn probes() -> Router<Control> {
    Router::new()
        .route("/healthz", get(|| async { StatusCode::NO_CONTENT }))
        .route(
            "/readyz",
            get(|State(c): State<Control>| async move {
                if c.monitor.ready() {
                    StatusCode::NO_CONTENT
                } else {
                    StatusCode::SERVICE_UNAVAILABLE
                }
            }),
        )
}

pub async fn history(c: &Control, day: bool) -> ApiResult<Value> {
    if !day {
        return Ok(json!({"points":c.monitor.lock().points.clone()}));
    }
    let end = now();
    Ok(json!({"points":c.db.control_points(end-86400,end).await?}))
}

#[derive(Default)]
struct Nodes {
    online: usize,
    synced: usize,
    failed: usize,
    pending: usize,
    fresh: usize,
    gateway_connected: usize,
    gateway_errors: usize,
    relay_bps: Option<f64>,
    overdue: bool,
    burst: bool,
    flapping: bool,
}
#[derive(Default)]
struct Pending(HashMap<String, (i64, i64)>);

async fn nodes(
    c: &Control,
    at: i64,
    pending: &mut Pending,
) -> Result<Nodes, crate::database::DbError> {
    let rows = c.db.monitor_members().await?;
    let mut result = Nodes::default();
    let mut waiting = HashMap::new();
    let mut connected = HashSet::new();
    {
        let live = c.sessions.observations().await;
        for (id, rev, observing) in &rows {
            let Some(s) = live.get(id) else { continue };
            result.online += 1;
            connected.insert(id.clone());
            if let Some(stats) = s.fresh_stats(*rev, at) {
                result.fresh += 1;
                if let Some(rate) = stats["gateway_tx_bytes_per_sec"].as_f64() {
                    *result.relay_bps.get_or_insert(0.) += 8. * rate;
                }
                match stats["gateway"].as_str() {
                    Some("connected") => result.gateway_connected += 1,
                    Some("error") => result.gateway_errors += 1,
                    _ => (),
                }
            }
            if *observing {
                continue;
            }
            if s.verified == Some(*rev) && s.error_revision.is_none() {
                result.synced += 1;
                continue;
            }
            if s.error_revision == Some(*rev) {
                result.failed += 1
            } else {
                result.pending += 1
            }
            let start = pending
                .0
                .get(id)
                .filter(|(v, _)| v == rev)
                .map_or(at, |(_, t)| *t);
            waiting.insert(id.clone(), (*rev, start));
            result.overdue |= at - start >= 120;
        }
    }
    pending.0 = waiting;
    let mut m = c.monitor.lock();
    m.joins
        .retain(|_, ts| ts.back().is_some_and(|t| at - t < 600));
    result.flapping = m.joins.values().any(|ts| ts.len() >= 7 && at - ts[0] < 600);
    m.lost.retain(|_, t| at - *t < 60);
    let lost = m.lost.keys().filter(|id| !connected.contains(*id)).count();
    result.burst = lost >= 2 && lost > result.online;
    m.publish.retain(|_, r| r.start.elapsed().as_secs() < 86400);
    Ok(result)
}

pub use alerts::events;

pub async fn run(c: Control, backup_limit: Option<i64>) {
    let configured_limit = backup_limit.filter(|_| c.db.local_file().is_some());
    let start = Instant::now();
    let mut process = process::Process::new();
    let mut disk = process::Disk::default();
    let mut rules = alerts::Rules::default();
    let mut initialized = false;
    let mut previous = BTreeMap::new();
    let mut last_tick = Instant::now();
    let mut pending = Pending::default();
    let mut minute = 0;
    let mut disk_minute = 0;
    let mut storage_failed = false;
    let mut ticker = tokio::time::interval(Duration::from_secs(5));
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        ticker.tick().await;
        let at = now();
        let backup_limit = configured_limit.or_else(|| c.backups.age_limit());
        if !initialized {
            initialized = matches!(
                timeout(Duration::from_secs(2), rules.load(&c)).await,
                Ok(Ok(()))
            );
        }
        let t = Instant::now();
        let observation = timeout(Duration::from_secs(2), nodes(&c, at, &mut pending))
            .await
            .ok()
            .and_then(Result::ok);
        let probe_ms = t.elapsed().as_micros().div_ceil(1000) as u64;
        let gateway = c.gateway.service();
        let gateway_instances = if let Some(service) = &gateway {
            timeout(Duration::from_millis(500), service.instance_count())
                .await
                .ok()
        } else {
            None
        };
        let (cpu, rss, fds) = process.read();
        let (p95, totals, mut frame) = {
            let m = c.monitor.lock();
            (
                m.p95(at),
                m.totals.clone(),
                json!({
                    "http_inflight":m.inflight,"heartbeat_at":m.last_heartbeat,"sample_at":m.last_sample,
                    "convergence_ms":m.convergence_ms,"reconcile_ms":m.reconcile_ms,"converging":m.publish.len()
                }),
            )
        };
        let interval = last_tick.elapsed().as_secs_f64();
        last_tick = Instant::now();
        let delta = |key: &str| {
            totals
                .get(key)
                .copied()
                .unwrap_or(0)
                .saturating_sub(previous.get(key).copied().unwrap_or(0))
        };
        if interval >= 1. {
            frame["reports_per_second"] = json!(delta("reports") as f64 / interval);
            frame["requests_per_second"] = json!(delta("http_requests") as f64 / interval);
        }
        let point = Point { at, cpu, rss, p95 };
        if disk_minute != at / 60 || totals.get("backups") != previous.get("backups") {
            disk_minute = at / 60;
            disk = if let Some(path) = c.db.local_file().map(ToOwned::to_owned) {
                timeout(
                    Duration::from_secs(2),
                    tokio::task::spawn_blocking(move || process::disk(&path)),
                )
                .await
                .ok()
                .and_then(Result::ok)
                .unwrap_or_default()
            } else {
                let bytes = timeout(Duration::from_secs(2), c.db.size_bytes())
                    .await
                    .ok()
                    .and_then(Result::ok)
                    .and_then(|size| size.try_into().ok());
                process::Disk {
                    bytes,
                    ..Default::default()
                }
            };
        }
        if minute != at / 60 {
            storage_failed = !matches!(
                timeout(Duration::from_secs(2), c.db.write_point(&point)).await,
                Ok(Ok(()))
            );
            if storage_failed {
                c.monitor.count("storage_failures");
                tracing::warn!("控制面采样写入失败")
            } else {
                minute = at / 60
            }
        }
        let ready = initialized && observation.is_some() && !storage_failed;
        let changed = |name| totals.get(name) != previous.get(name);
        if initialized {
            rules.check(
                "storage",
                "控制面存储写入或读取异常",
                true,
                Some(!ready || changed("storage_failures")),
                0,
                at,
            );
            rules.check(
                "disk",
                "数据盘可用空间低于 10%",
                true,
                disk.free_percent.map(|v| v < 10.),
                10,
                at,
            );
            rules.check(
                "connections",
                "一分钟内超过半数管理连接断开",
                true,
                observation.as_ref().map(|n| n.burst),
                5,
                at,
            );
            rules.check(
                "flapping",
                "节点十分钟内重连超过五次",
                false,
                observation.as_ref().map(|n| n.flapping),
                0,
                at,
            );
            rules.check(
                "sync",
                "在线节点超过两分钟未完成同步",
                false,
                observation.as_ref().map(|n| n.overdue),
                0,
                at,
            );
            rules.check(
                "telemetry",
                "多个在线节点持续缺少有效遥测",
                false,
                observation.as_ref().map(|n| n.online - n.fresh >= 2),
                60,
                at,
            );
            rules.check(
                "gateway",
                "Gateway 实例或连接持续异常",
                false,
                observation.as_ref().map(|n| {
                    n.gateway_errors > 0 || gateway.is_some() && gateway_instances.is_none()
                }),
                60,
                at,
            );
            rules.check(
                "api",
                "接口 P95 持续超过 500 ms",
                false,
                p95.map(|p| p > 500),
                300,
                at,
            );
            rules.check(
                "sample",
                "节点采样写入失败",
                false,
                if changed("sample_failures") {
                    Some(true)
                } else {
                    changed("reports").then_some(false)
                },
                0,
                at,
            );
            rules.check(
                "cleanup",
                "历史数据清理失败",
                false,
                c.monitor.lock().cleanup_failed,
                0,
                at,
            );
            rules.check(
                "backup",
                "备份检查或创建失败",
                false,
                c.db.local_file()
                    .map(|_| !disk.readable || c.monitor.lock().backup_failed),
                0,
                at,
            );
            if backup_limit.is_none() && rules.open.contains_key("overdue") {
                rules.check("overdue", "最近备份已超过时限", false, Some(false), 0, at);
            }
            if let Some(max) = backup_limit {
                // Explicit age checks still flag a missing backup immediately.
                let last_backup = if configured_limit.is_some() {
                    disk.backup
                } else {
                    disk.backup.or_else(|| c.backups.started_at())
                };
                rules.check(
                    "overdue",
                    "最近备份已超过时限",
                    false,
                    disk.readable
                        .then(|| last_backup.is_none_or(|t| at - t > max)),
                    30,
                    at,
                );
            }
            if !matches!(
                timeout(Duration::from_secs(2), rules.flush(&c)).await,
                Ok(Ok(()))
            ) {
                c.monitor.count("storage_failures");
                tracing::warn!("控制面告警写入失败");
            }
        }
        let health = if !ready {
            "unavailable"
        } else if !rules.open.is_empty() {
            "degraded"
        } else {
            "healthy"
        };
        let active: Vec<_> = rules.open.values().cloned().collect();
        let (calls, micros, timeouts) = layernet_easytier::rpc_totals();
        let mut values = json!({
            "cleanup_ok":c.monitor.lock().cleanup_failed.map(|v|!v),
            "rpc_calls_total":calls,"rpc_seconds_total":micros as f64/1e6,"rpc_timeouts_total":timeouts,
            "gateway_start_errors_total":gateway.as_ref().map(|s|s.start_errors.load(std::sync::atomic::Ordering::Relaxed)),
            "gateway_admission_errors_total":gateway.as_ref().map(|s|s.admission_errors.load(std::sync::atomic::Ordering::Relaxed)),
            "health":health,"at":at,"uptime_seconds":start.elapsed().as_secs(),"cpu_percent":cpu,"rss_bytes":rss,"fds":fds,
            "http_p95_ms":p95,"streams":c.notifications.active_streams(),"probe_ms":probe_ms,"gateway_instances":gateway_instances,
            "db_bytes":disk.bytes,"wal_bytes":disk.wal,"disk_available_bytes":disk.available,"disk_free_percent":disk.free_percent,
            "backup_at":disk.backup,"backup_limit":backup_limit,"totals":totals,"alerts":active,
        });
        if let Some(n) = observation {
            let fields = json!({"online":n.online,"synced":n.synced,"failed":n.failed,"pending":n.pending,"fresh":n.fresh,
                "gateway_connected":n.gateway_connected,"gateway_errors":n.gateway_errors,"relay_bps":n.relay_bps});
            values
                .as_object_mut()
                .unwrap()
                .extend(fields.as_object().unwrap().clone());
        }
        frame
            .as_object_mut()
            .unwrap()
            .extend(values.as_object().unwrap().clone());
        previous = totals;
        let mut m = c.monitor.lock();
        m.ready = ready.then(Instant::now);
        m.active = active;
        m.frame = Some(frame);
        m.points.retain(|p| (0..3600).contains(&(at - p.at)));
        if m.points.len() >= 720 {
            m.points.pop_front();
        }
        m.points.push_back(point);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn rollout_retry_keeps_start_and_waits_for_the_new_revision() {
        use layernet_core::engine::Observed;
        use layernet_easytier::Handler;
        let (c, token, id) = crate::control::tests::fixture().await;
        let (machine, session) = (uuid::Uuid::new_v4(), uuid::Uuid::new_v4());
        c.desired(&token, machine, session, "2.7.2", None)
            .await
            .unwrap();
        let (rev, mut draft) = c.blueprint("a").await.unwrap();
        draft.mtu = 1300;
        c.apply("a", rev, draft, "test", true).await.unwrap();
        let start = c.monitor.lock().publish["a"].start;
        let failed = c
            .desired(&token, machine, session, "2.7.2", None)
            .await
            .unwrap();
        c.report(session, failed.revision, Err("同步失败".into()))
            .await;
        assert!(c.retry_node("a", &id, rev).await.is_err());
        assert_eq!(c.monitor.lock().publish["a"].targets[&id], failed.revision);
        c.retry_node("a", &id, rev + 1).await.unwrap();
        let retry = c
            .desired(&token, machine, session, "2.7.2", None)
            .await
            .unwrap();
        assert_eq!(retry.revision, failed.revision + 1);
        let observed = Observed {
            ip: retry.ip,
            mtu: retry.mtu,
            hostname: retry.hostname,
        };
        c.report(session, failed.revision, Ok(observed.clone()))
            .await;
        {
            let m = c.monitor.lock();
            assert_eq!(m.publish["a"].start, start);
            assert_eq!(m.publish["a"].targets[&id], retry.revision);
            assert!(m.convergence_ms.is_none());
        }
        c.report(session, retry.revision, Ok(observed)).await;
        let m = c.monitor.lock();
        assert!(m.publish.is_empty());
        assert!(m.convergence_ms.is_some());
        assert_eq!(m.totals["rollouts"], 1);
        assert_eq!(m.totals["converged"], 1);
    }

    #[tokio::test]
    async fn rollout_revocation_cancels_instead_of_confirming() {
        use crate::application::lifecycle;
        let (c, _, id) = crate::control::tests::fixture().await;
        let (rev, _) = c.blueprint("a").await.unwrap();
        c.monitor.publish("a", HashMap::from([(id.clone(), 1)]));
        assert!(lifecycle::revoke(&c, "a", &id, rev + 1).await.is_err());
        assert!(c.monitor.lock().publish.contains_key("a"));
        lifecycle::revoke(&c, "a", &id, rev).await.unwrap();
        c.monitor.verified("a", &id, 1);
        let m = c.monitor.lock();
        assert!(m.publish.is_empty());
        assert!(m.convergence_ms.is_none());
        assert!(!m.totals.contains_key("converged"));
    }

    #[test]
    fn rollout_changes_only_affect_matching_pending_targets() {
        let m = Monitor::default();
        m.publish("a", HashMap::from([("x".into(), 3), ("y".into(), 7)]));
        m.verified("a", "x", 3);
        m.advance_target("a", "x", 3);
        m.advance_target("a", "y", 5);
        m.supersede("b", "y", &[]);
        m.supersede("a", "other", &["x".into()]);
        assert_eq!(
            m.lock().publish["a"].targets,
            HashMap::from([("y".into(), 7)])
        );
        m.supersede("a", "other", &["y".into()]);
        m.verified("a", "y", 7);
        assert!(m.lock().publish.is_empty());
        assert!(m.lock().convergence_ms.is_none());
    }

    #[tokio::test]
    async fn rollout_requires_matching_report_and_disconnect_is_not_an_outage() {
        use layernet_core::engine::Observed;
        use layernet_easytier::Handler;
        let (c, token, _) = crate::control::tests::fixture().await;
        let machine = uuid::Uuid::new_v4();
        let session = uuid::Uuid::new_v4();
        let first = c
            .desired(&token, machine, session, "2.7.2", None)
            .await
            .unwrap();
        let (rev, mut draft) = c.blueprint("a").await.unwrap();
        draft.mtu = 1300;
        c.apply("a", rev, draft, "test", true).await.unwrap();
        assert_eq!(c.monitor.lock().publish.len(), 1);
        c.report(
            session,
            first.revision,
            Ok(Observed {
                ip: first.ip,
                mtu: first.mtu,
                hostname: first.hostname,
            }),
        )
        .await;
        assert!(c.monitor.lock().convergence_ms.is_none());
        let next = c
            .desired(&token, machine, session, "2.7.2", None)
            .await
            .unwrap();
        c.report(
            session,
            next.revision,
            Ok(Observed {
                ip: next.ip,
                mtu: next.mtu,
                hostname: next.hostname,
            }),
        )
        .await;
        assert!(c.monitor.lock().convergence_ms.is_some());
        c.disconnected(session).await;
        assert!(
            !nodes(&c, now(), &mut Pending::default())
                .await
                .unwrap()
                .burst
        );
    }
    #[tokio::test]
    async fn incidents_survive_restart_and_close_once() {
        let (c, _, _) = crate::control::tests::fixture().await;
        let mut rules = alerts::Rules::default();
        rules.check("sample", "写入失败", false, Some(true), 0, 1);
        rules.flush(&c).await.unwrap();
        let mut resumed = alerts::Rules::default();
        resumed.load(&c).await.unwrap();
        assert_eq!(resumed.open.len(), 1);
        for t in [2, 12] {
            resumed.check("sample", "写入失败", false, Some(false), 0, t);
        }
        resumed.flush(&c).await.unwrap();
        let rows = events(&c).await.unwrap();
        assert_eq!(rows["events"].as_array().unwrap().len(), 1);
        assert_eq!(rows["events"][0]["ended"], 12);
    }
    #[test]
    fn windows_expire_and_revisions_match() {
        let m = Monitor::default();
        let mut x = m.lock();
        assert_eq!(x.p95(1), None);
        x.http.push_back((2, [19, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0]));
        assert_eq!(x.p95(61), Some(1));
        assert_eq!(x.p95(62), None);
        drop(x);
        m.publish("n", HashMap::from([("a".into(), 3), ("b".into(), 2)]));
        m.verified("n", "a", 2);
        m.verified("n", "b", 2);
        assert!(m.lock().convergence_ms.is_none());
        m.verified("n", "a", 3);
        assert!(m.lock().convergence_ms.is_some());
    }
}
