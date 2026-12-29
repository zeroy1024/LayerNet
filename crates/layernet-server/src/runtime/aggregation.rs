//! Minute aggregates shared by both SQL backends and the rolling cache.
use crate::error::{ApiError, ApiResult};
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Default, serde::Serialize, Clone, Copy)]
pub(crate) struct Traffic {
    pub rx: Option<u64>,
    pub tx: Option<u64>,
}
impl Traffic {
    pub fn add(&mut self, other: Self) {
        for (sum, amount) in [(&mut self.rx, other.rx), (&mut self.tx, other.tx)] {
            if let Some(amount) = amount {
                *sum = Some(sum.unwrap_or_default().saturating_add(amount));
            }
        }
    }
    fn point(self, minute: i64) -> Value {
        json!({"minute":minute,"rx":self.rx,"tx":self.tx})
    }
}

// Keep unsaturated sums and separate direction counts. When a minute expires,
// the last valid zero must become unknown, even if other pairs still exist.
#[derive(Default, Clone, Copy)]
pub(crate) struct Total {
    pub sum: u128,
    pub count: i64,
}

impl Total {
    pub fn value(self) -> Option<u64> {
        (self.count > 0).then(|| self.sum.min(u64::MAX as u128) as u64)
    }
    pub fn add(&mut self, value: Option<u64>) {
        if let Some(n) = value {
            self.count += 1;
            self.sum += n as u128;
        }
    }
}

#[derive(Default, Clone)]
pub(crate) struct Node {
    pub pairs: i64,
    pub rx: Total,
    pub tx: Total,
    pub recent: BTreeMap<i64, Traffic>,
}
#[derive(Default, Clone)]
pub(crate) struct Overview {
    pub points: BTreeMap<i64, Traffic>,
    pub nodes: BTreeMap<String, Node>,
}

impl Overview {
    pub(super) fn append(&mut self, next: Self) {
        self.points.extend(next.points);
        for (id, delta) in next.nodes {
            let row = self.nodes.entry(id).or_default();
            row.pairs += delta.pairs;
            row.rx.count += delta.rx.count;
            row.rx.sum += delta.rx.sum;
            row.tx.count += delta.tx.count;
            row.tx.sum += delta.tx.sum;
            row.recent.extend(delta.recent);
        }
    }

    pub(super) fn expire(&mut self, old: Self, end: i64) -> ApiResult<()> {
        self.points.retain(|&t, _| t > end - 1440);
        for (id, delta) in old.nodes {
            let row = self.nodes.get_mut(&id).ok_or(ApiError::Database)?;
            row.pairs -= delta.pairs;
            for (total, part) in [(&mut row.rx, delta.rx), (&mut row.tx, delta.tx)] {
                total.sum = total.sum.checked_sub(part.sum).ok_or(ApiError::Database)?;
                total.count -= part.count;
                if total.count < 0 || row.pairs < total.count {
                    return Err(ApiError::Database);
                }
            }
        }
        self.nodes.retain(|_, row| {
            row.recent.retain(|&t, _| t > end - 15);
            row.pairs > 0
        });
        Ok(())
    }

    pub(super) fn render(self, end: i64) -> Value {
        let points = self.points;
        let nodes = self
            .nodes
            .into_iter()
            .map(|(id, row)| {
                let day = Traffic {
                    rx: row.rx.value(),
                    tx: row.tx.value(),
                };
                let recent = row
                    .recent
                    .into_iter()
                    .filter(|(t, _)| *t > end - 15)
                    .map(|(t, value)| value.point(t))
                    .collect::<Vec<_>>();
                json!({"node_id":id,"day":day,"recent":recent})
            })
            .collect::<Vec<_>>();
        // The current minute is incomplete. Its live rate travels with the
        // runtime snapshot and is combined with these completed-minute peaks.
        let mut peaks = BTreeMap::new();
        for duration in [15, 60, 360, 1440] {
            let mut peak = Traffic::default();
            for (_, value) in points.range((end - duration + 1)..end) {
                peak.rx = peak.rx.max(value.rx);
                peak.tx = peak.tx.max(value.tx);
            }
            let bps = |bytes: u64| bytes as f64 * 8.0 / 60.0;
            peaks.insert(
                duration,
                json!({"rx":peak.rx.map(bps),"tx":peak.tx.map(bps)}),
            );
        }
        let points = points
            .into_iter()
            .map(|(m, t)| t.point(m))
            .collect::<Vec<_>>();
        json!({"points":points,"nodes":nodes,"peaks":peaks})
    }
}
