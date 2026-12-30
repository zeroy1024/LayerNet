//! Short, observer-side history. Only direction/protocol rollups leave memory.
use super::channel::{loss, rate};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::sync::Arc;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub(crate) struct Measure {
    // All gauges are maxima over the measured channels in this protocol.
    // The rate is the peak of the per-poll sum, not a sum of per-channel peaks.
    pub loss: Option<f64>,
    pub rtt_ms: Option<f64>,
    pub jitter_ms: Option<f64>,
    pub bytes_per_sec: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fec: Option<Fec>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub(crate) struct Fec {
    pub sources: u64,
    pub repairs: u64,
    pub recovered: u64,
    pub rx_sources: u64,
    pub tx_source_bytes: u64,
    pub tx_repair_bytes: u64,
}
impl Fec {
    fn add(&mut self, other: &Self) {
        self.sources = self.sources.saturating_add(other.sources);
        self.repairs = self.repairs.saturating_add(other.repairs);
        self.recovered = self.recovered.saturating_add(other.recovered);
        self.rx_sources = self.rx_sources.saturating_add(other.rx_sources);
        self.tx_source_bytes = self.tx_source_bytes.saturating_add(other.tx_source_bytes);
        self.tx_repair_bytes = self.tx_repair_bytes.saturating_add(other.tx_repair_bytes);
    }
}
fn peak(dst: &mut Option<f64>, value: Option<f64>) {
    if let Some(v) = value {
        *dst = Some(dst.map_or(v, |p| p.max(v)));
    }
}
impl Measure {
    fn observe(&mut self, c: &Value) {
        peak(&mut self.loss, loss(c));
        peak(&mut self.rtt_ms, c["latency_ms"].as_f64());
        peak(&mut self.jitter_ms, c["jitter_ms"].as_f64());
        if let Some(v) = rate(c) {
            *self.bytes_per_sec.get_or_insert(0.) += v;
        }
        let delta = &c["fec"]["delta"];
        if delta.is_object() {
            let count = |name: &str| delta[name].as_u64().unwrap_or_default();
            self.fec.get_or_insert_with(Fec::default).add(&Fec {
                sources: count("tx_sources"),
                repairs: count("tx_repairs"),
                recovered: count("recovered"),
                rx_sources: count("rx_sources"),
                tx_source_bytes: count("tx_source_bytes"),
                tx_repair_bytes: count("tx_repair_bytes"),
            });
        }
    }
    fn merge(&mut self, m: &Self) {
        peak(&mut self.loss, m.loss);
        peak(&mut self.rtt_ms, m.rtt_ms);
        peak(&mut self.jitter_ms, m.jitter_ms);
        peak(&mut self.bytes_per_sec, m.bytes_per_sec);
        if let Some(f) = &m.fec {
            self.fec.get_or_insert_with(Fec::default).add(f);
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub(crate) struct Point {
    pub at: i64,
    pub gap: bool,
    pub protocols: HashMap<String, Measure>,
    pub reconnects: u32,
    pub changes: Vec<ChannelChange>,
    pub omitted: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct ChannelChange {
    at: i64,
    pub(super) text: String,
}

pub(super) fn protocol(c: &Value) -> &'static str {
    match c["protocol"].as_str() {
        Some("tcp") => "TCP",
        Some("udp") => "UDP",
        Some("ws") => "WS",
        Some("wss") => "WSS",
        Some("quic") => "QUIC",
        Some("wg") => "WG",
        Some("faketcp") => "FakeTCP",
        _ => "其他",
    }
}

impl Point {
    pub fn observe(&mut self, c: &Value) {
        self.protocols
            .entry(protocol(c).to_string())
            .or_default()
            .observe(c)
    }
    pub fn change(&mut self, text: String) {
        if self.changes.len() < 12 {
            self.changes.push(ChannelChange { at: self.at, text });
        } else {
            self.omitted += 1;
        }
    }
    fn merge(&mut self, p: &Self) {
        self.gap |= p.gap;
        self.reconnects += p.reconnects;
        for (key, m) in &p.protocols {
            self.protocols.entry(key.clone()).or_default().merge(m);
        }
        let room = 12 - self.changes.len();
        self.changes.extend(p.changes.iter().take(room).cloned());
        self.omitted += p.omitted + p.changes.len().saturating_sub(room) as u32;
    }
}

#[derive(Clone, Debug, Hash, PartialEq, Eq, Serialize)]
pub(crate) struct PathKey {
    pub network: String,
    pub source: String,
    pub target: String,
}

#[derive(Clone, Debug)]
pub(crate) struct Bucket {
    pub key: Arc<PathKey>,
    pub span: i64,
    pub point: Point,
}

// A global FIFO bounds the total, even for very large meshes. Readers copy
// only the requested direction. Gaps are never filled with synthetic zeros.
const MAX_RECENT: usize = 180 * 512;
pub(crate) const MAX_OPEN: usize = 32_768;
#[derive(Default)]
pub(crate) struct History {
    order: VecDeque<(i64, Arc<PathKey>)>,
    recent: HashMap<Arc<PathKey>, VecDeque<Point>>,
    open: HashMap<(Arc<PathKey>, i64), Point>,
    ready: VecDeque<Bucket>,
    closed_through: i64,
}

impl History {
    // Resume only the two incomplete aggregate intervals. No channel, role
    // or timer survives a restart. The first new observation has gap=true.
    pub fn resume(&mut self, rows: Vec<Bucket>) {
        for row in rows {
            self.open.insert((row.key, row.span), row.point);
        }
    }
    fn trim(&mut self, now: i64) {
        while self
            .order
            .front()
            .is_some_and(|(at, _)| now - *at >= 900 || self.order.len() > MAX_RECENT)
        {
            let (_, k) = self.order.pop_front().unwrap();
            if let Some(series) = self.recent.get_mut(&k) {
                series.pop_front();
                if series.is_empty() {
                    self.recent.remove(&k);
                }
            }
        }
    }
    pub fn record(&mut self, key: PathKey, point: Point) -> bool {
        if point.protocols.is_empty() && point.changes.is_empty() {
            return true;
        }
        let at = point.at;
        let key = self
            .recent
            .get_key_value(&key)
            .map(|(k, _)| k.clone())
            .unwrap_or_else(|| Arc::new(key));
        let series = self.recent.entry(key.clone()).or_default();
        if series.back().is_some_and(|v| v.at > at) {
            return true;
        }
        let simultaneous = series.back().is_some_and(|v| v.at == at);
        if simultaneous {
            // A new baseline and the old epoch's terminal marker can arrive
            // together. Keep the marker and the new reading, count each once.
            if !point.gap {
                return true;
            }
        } else {
            self.order.push_back((at, key.clone()));
        }
        let mut complete = true;
        for span in [60, 300] {
            let at = at / span * span;
            // A delayed callback must never replace an already flushed
            // interval with a single stale observation.
            if at + span <= self.closed_through {
                complete = false;
                continue;
            }
            let k = (key.clone(), span);
            if self.open.len() >= MAX_OPEN && !self.open.contains_key(&k) {
                complete = false;
                continue;
            }
            let bucket = self.open.entry(k).or_insert_with(|| Point {
                at,
                ..Default::default()
            });
            if bucket.at > at {
                complete = false;
                continue;
            }
            if bucket.at != at {
                let old = std::mem::replace(
                    bucket,
                    Point {
                        at,
                        ..Default::default()
                    },
                );
                if self.ready.len() >= MAX_OPEN {
                    complete = false;
                    self.ready.pop_front();
                }
                self.ready.push_back(Bucket {
                    key: key.clone(),
                    span,
                    point: old,
                });
            }
            bucket.merge(&point);
        }
        if simultaneous {
            series.back_mut().unwrap().merge(&point);
        } else {
            series.push_back(point);
        }
        self.trim(at);
        complete
    }
    pub fn sweep(&mut self, now: i64) {
        self.trim(now);
        // Leave a short grace period for samples already being processed.
        self.closed_through = now - 15;
        self.open.retain(|(key, span), p| {
            if p.at + span > self.closed_through || self.ready.len() >= MAX_OPEN {
                return true;
            }
            self.ready.push_back(Bucket {
                key: key.clone(),
                span: *span,
                point: std::mem::take(p),
            });
            false
        });
    }
    pub fn pending(&self) -> Vec<Bucket> {
        self.ready.iter().take(256).cloned().collect()
    }
    pub fn written(&mut self, rows: &[Bucket]) {
        for row in rows {
            if self.ready.front().is_some_and(|b| {
                b.key == row.key && b.span == row.span && b.point.at == row.point.at
            }) {
                self.ready.pop_front();
            }
        }
    }
    pub fn data(&self, key: &PathKey, span: i64, start: i64, end: i64) -> Vec<Point> {
        let include = |p: &Point| p.at >= start && p.at <= end;
        if span == 5 {
            return self
                .recent
                .get(key)
                .into_iter()
                .flatten()
                .filter(|p| include(p))
                .cloned()
                .collect();
        }
        let mut points: Vec<_> = self
            .ready
            .iter()
            .filter(|b| b.span == span && *b.key == *key && include(&b.point))
            .map(|b| b.point.clone())
            .collect();
        if let Some(p) = self
            .open
            .get(&(Arc::new(key.clone()), span))
            .filter(|p| include(p))
        {
            points.push(p.clone());
        }
        points
    }
}
