//! Times are observation times, not counts of independent ET probes.
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::VecDeque;

// Enter above the first value for this many seconds. Leave at or below the
// second value after the longer recovery window. Track *all* bands at once:
// crossing back and forth between 6% and 12% must not reset the 5% timer.
const BANDS: [(f64, i64, f64, i64); 4] = [
    (0.02, 120, 0.01, 120),
    (0.05, 60, 0.02, 120),
    (0.10, 30, 0.05, 60),
    (0.20, 15, 0.10, 60),
];

#[derive(Default)]
struct Threshold {
    above: Option<i64>,
    below: Option<i64>,
    confirmed: bool,
}

#[derive(Default)]
pub(super) struct Channel {
    bands: [Threshold; 4],
    samples: VecDeque<Reading>,
    pub protocol: &'static str,
    pub active: Option<bool>,
    // ET can clear the default ID between assignments. A missing ID isn't
    // a switch, nor should a single cache miss close a confirmed alert.
    pub last_default: Option<i64>,
    pub last_exposed: Option<i64>,
    pub loss: Option<f64>,
    pub peak: f64,
    pub since: Option<i64>,
    pub level: usize,
    pub recovering: bool,
}

struct Reading {
    at: i64,
    rtt: Option<f64>,
    bytes_per_sec: Option<f64>,
    total: f64,
    data: bool,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Band {
    #[default]
    Unknown,
    Normal,
    Mild,
    High,
    Severe,
    Extreme,
}
fn band(value: Option<f64>) -> Band {
    match value {
        None => Band::Unknown,
        Some(v) => [
            Band::Normal,
            Band::Mild,
            Band::High,
            Band::Severe,
            Band::Extreme,
        ][BANDS.partition_point(|b| v > b.0)],
    }
}

pub(super) fn rate(c: &Value) -> Option<f64> {
    let total = c["tx_bytes_per_sec"].as_f64()? + c["rx_bytes_per_sec"].as_f64()?;
    (total.is_finite() && total >= 0.).then_some(total)
}

pub(super) fn loss(c: &Value) -> Option<f64> {
    c["loss_rate"].as_f64().filter(|x| (0.0..=1.).contains(x))
}

impl Channel {
    pub fn new(protocol: &'static str) -> Self {
        Self {
            protocol,
            ..Self::default()
        }
    }
    pub fn sample(&mut self, c: &mut Value, at: i64, total: f64) {
        let reading = Reading {
            at,
            rtt: c["latency_ms"].as_f64(),
            bytes_per_sec: rate(c),
            total,
            data: ["tx_sources", "rx_sources"]
                .iter()
                .any(|k| c["fec"]["delta"][*k].as_u64().is_some_and(|v| v > 0)),
        };
        if self.samples.back().is_some_and(|r| r.at == at) {
            self.samples.pop_back();
        }
        self.samples.push_back(reading);
        while self.samples.front().is_some_and(|r| r.at <= at - 60) {
            self.samples.pop_front();
        }
        let mut sum = 0.;
        let mut diffs = 0;
        let mut last: Option<f64> = None;
        let mut rates = 0;
        let mut bytes = 0.;
        let mut data = 0;
        let mut recent = 0.;
        let mut intervals = 0;
        let mut combined = 0.;
        for r in &self.samples {
            if let (Some(prev), Some(ms)) = (last, r.rtt) {
                sum += (ms - prev).abs();
                diffs += 1;
            }
            last = r.rtt;
            if let Some(v) = r.bytes_per_sec {
                bytes += v;
                rates += 1;
                if r.data {
                    data += 1;
                }
                if r.at > at - 15 {
                    recent += v;
                    combined += r.total;
                    intervals += 1;
                }
            }
        }
        // Rates include control traffic. Require sustained activity above a
        // floor; even low-volume FEC source frames are direct data evidence.
        self.active = (intervals > 0 && rates >= 2 && rate(c).is_some()).then(|| {
            let share = combined > 0. && recent >= 0.25 * combined;
            let recent = recent / f64::from(intervals);
            data >= 2 && self.samples.iter().any(|r| r.at > at - 15 && r.data)
                || recent >= 256. && (bytes / f64::from(rates) >= 1024. || share)
        });
        c["jitter_ms"] = json!((diffs > 0).then(|| sum / f64::from(diffs)));
        c["active"] = json!(self.active);
        if c["is_default"] == true {
            self.last_default = Some(at);
        }
        if c["is_default"] == false {
            self.last_default = None;
        }
        if self.preferred(at) || self.active == Some(true) {
            self.last_exposed = Some(at);
        }
        self.loss = loss(c);
        let confirmed = self.level > 0;
        self.level = 0;
        self.recovering = false;
        for (i, (high, delay, low, hold)) in BANDS.into_iter().enumerate() {
            let timer = &mut self.bands[i];
            let Some(v) = self.loss else {
                // Missing measurements do not advance either clock.
                *timer = Threshold::default();
                continue;
            };
            if v > high {
                if at - *timer.above.get_or_insert(at) >= delay {
                    timer.confirmed = true;
                }
            } else {
                timer.above = None;
            }
            if timer.confirmed && v <= low {
                if at - *timer.below.get_or_insert(at) >= hold {
                    *timer = Threshold::default();
                }
            } else {
                timer.below = None;
            }
            if timer.confirmed {
                self.level = i + 1;
                self.recovering = timer.below.is_some();
            }
        }
        if let Some(value) = self.loss.filter(|&v| v > BANDS[0].0 || self.level > 0) {
            self.since.get_or_insert(at);
            self.peak = self.peak.max(value);
            // A severe spike may clear before a milder, still ongoing loss
            // has crossed its longer threshold. Keep this episode continuous.
            if confirmed && self.level == 0 {
                self.level = 1;
                self.recovering = true;
            }
        } else {
            self.since = None;
            self.peak = 0.;
        }
        c["loss_band"] = json!(band(self.loss));
        c["confirmed_level"] = json!(self.level);
    }
    pub fn measured(&self) -> bool {
        self.samples.len() >= 2
            && self.samples.back().is_some_and(|r| r.rtt.is_some())
            && self.loss.is_some()
    }
    pub fn preferred(&self, at: i64) -> bool {
        self.last_default
            .is_some_and(|t| (0..15).contains(&(at - t)))
    }
}
