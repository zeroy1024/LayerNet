use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet, VecDeque};

const SLOTS: i64 = 180;
pub(super) const SLOT_SECONDS: i64 = 5;

#[derive(Clone, Copy, Default, Serialize, Debug, PartialEq)]
pub(crate) struct Rate {
    pub(super) rx: Option<f64>,
    pub(super) tx: Option<f64>,
}

impl Rate {
    pub(super) fn read(stats: &Value) -> Self {
        let bps = |field: &str| stats[field].as_f64().map(|v| v * 8.0);
        Self {
            rx: bps("rx_bytes_per_sec"),
            tx: bps("tx_bytes_per_sec"),
        }
    }

    pub(super) fn add(&mut self, other: Self) {
        for (sum, value) in [(&mut self.rx, other.rx), (&mut self.tx, other.tx)] {
            if let Some(value) = value {
                *sum.get_or_insert(0.0) += value;
            }
        }
    }

    pub(super) fn maximum(&mut self, other: Self) {
        for (peak, value) in [(&mut self.rx, other.rx), (&mut self.tx, other.tx)] {
            if let Some(value) = value {
                *peak = Some(peak.unwrap_or(0.0).max(value));
            }
        }
    }

    pub(super) fn total(self) -> f64 {
        if self == Self::default() {
            -1.0
        } else {
            self.rx.unwrap_or_default() + self.tx.unwrap_or_default()
        }
    }
}

// One entry per measured slot. A disconnected node keeps its recent history
// but can never contribute to the current rate. Only current members are read.
#[derive(Default)]
pub(crate) struct Windows {
    nodes: HashMap<String, VecDeque<(i64, Rate)>>,
    pub pending: HashSet<String>,
    swept: i64,
}

impl Windows {
    pub fn record(&mut self, network: &str, id: &str, at: i64, previous: i64, stats: &Value) {
        let slot = at / SLOT_SECONDS;
        if self.swept != slot {
            self.nodes.retain(|_, series| {
                series
                    .back()
                    .is_some_and(|(s, _)| (0..SLOTS).contains(&(slot - s)))
            });
            self.swept = slot;
        }
        let rate = Rate::read(stats);
        if rate == Rate::default() {
            return;
        }
        let series = self.nodes.entry(format!("{network}:{id}")).or_default();
        while series.front().is_some_and(|(s, _)| *s <= slot - SLOTS) {
            series.pop_front();
        }
        if series.back().is_some_and(|(s, _)| *s == slot) {
            series.pop_back();
        }
        // Each rate is an interval average, not an instantaneous sample.
        // A 6 s poll can cover two 5 s marks. Never bridge an invalid interval.
        let first = if previous > 0 && (1..=15).contains(&(at - previous)) {
            (previous / SLOT_SECONDS + 1).min(slot)
        } else {
            slot
        };
        for mark in first..=slot {
            series.push_back((mark, rate));
        }
    }

    pub(super) fn series(
        &self,
        network: &str,
        id: &str,
        at: i64,
    ) -> impl Iterator<Item = (i64, Rate)> {
        let end = at / SLOT_SECONDS;
        self.nodes
            .get(&format!("{network}:{id}"))
            .into_iter()
            .flatten()
            .copied()
            .filter(move |(s, _)| (0..SLOTS).contains(&(end - s)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn window_has_one_reading_per_slot_and_expires_without_a_browser() {
        let mut windows = Windows::default();
        let sample = |rx| json!({"rx_bytes_per_sec":rx});
        windows.record("network", "a", 10, 0, &sample(1));
        windows.record("network", "a", 14, 0, &sample(2));
        windows.record("network", "a", 15, 0, &sample(0));
        windows.record("network", "b", 15, 0, &sample(9));
        let values: Vec<_> = windows.series("network", "a", 15).collect();
        assert_eq!(values.len(), 2);
        assert_eq!(values[0].1.rx, Some(16.0));
        assert_eq!(values[1].1.rx, Some(0.0));
        assert_eq!(values[1].1.tx, None);
        assert_eq!(windows.series("network", "a", 910).count(), 1);
        assert_eq!(windows.series("network", "a", 915).count(), 0);
        for i in 0..500 {
            windows.record("network", "a", i * 5 + 920, 0, &sample(i));
        }
        assert_eq!(windows.nodes["network:a"].len(), 180);
        assert!(!windows.nodes.contains_key("network:b"));
        assert_eq!(windows.series("other", "a", 3415).count(), 0);
    }

    #[test]
    fn interval_average_covers_crossed_marks_but_never_bridges_an_outage() {
        let mut windows = Windows::default();
        let sample = json!({"rx_bytes_per_sec":1.25});
        windows.record("network", "a", 20, 14, &sample);
        windows.record("network", "a", 45, 20, &sample);
        let slots: Vec<_> = windows
            .series("network", "a", 46)
            .map(|(slot, _)| slot)
            .collect();
        assert_eq!(slots, [3, 4, 9]);
    }
}
