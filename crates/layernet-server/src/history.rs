//! Only completed minutes are cached. The open minute is always read from the
//! same snapshot as the membership revision and both edges of the rolling day.
use crate::{
    control::Control,
    error::{ApiError, ApiResult},
};
use serde_json::{Value, json};

use std::{
    collections::{BTreeMap, HashMap},
    sync::{Arc, Mutex},
};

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
    fn append(&mut self, next: Self) {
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

    fn expire(&mut self, old: Self, end: i64) -> ApiResult<()> {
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

    fn render(self, end: i64) -> Value {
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

struct Closed {
    revision: i64,
    end: i64, // exclusive
    data: Overview,
}
type Slot = Arc<tokio::sync::Mutex<Option<Closed>>>;

#[derive(Default, Clone)]
pub(crate) struct Cache(Arc<Mutex<HashMap<String, (i64, Slot)>>>);

pub(crate) struct PendingWrite<'a> {
    cache: &'a Cache,
    net: &'a str,
    minute: i64,
}

impl Drop for PendingWrite<'_> {
    fn drop(&mut self) {
        // Include cancellations: the database may have committed the sample
        // before the caller received its acknowledgement.
        self.cache.wrote(self.net, self.minute);
    }
}

impl Cache {
    pub(crate) fn writing<'a>(&'a self, net: &'a str, minute: i64) -> PendingWrite<'a> {
        PendingWrite {
            cache: self,
            net,
            minute,
        }
    }
    // A brief map lock only. SQL and concurrent requests for the same network
    // serialize on its own slot, never on the controller's session table.
    fn slot(&self, net: &str, end: i64) -> Slot {
        let mut map = self.0.lock().unwrap();
        if let Some((last, slot)) = map.get_mut(net)
            && end >= *last
        {
            *last = end;
            return slot.clone();
        }
        if map.len() >= 16
            && let Some(old) = map
                .iter()
                .min_by_key(|(_, (at, _))| *at)
                .map(|(k, _)| k.clone())
        {
            map.remove(&old);
        }
        let slot = Slot::default();
        map.insert(net.to_owned(), (end, slot.clone()));
        slot
    }

    // A write started before the minute rolled over may commit after the next
    // snapshot opened. Drop that window; the next read rebuilds from durable data.
    fn wrote(&self, net: &str, minute: i64) {
        let mut map = self.0.lock().unwrap();
        if map.get(net).is_some_and(|(end, _)| minute < *end) {
            map.remove(net);
        }
    }
}

pub(crate) async fn overview(c: &Control, net: &str, end: i64) -> ApiResult<Value> {
    let slot = c.history.slot(net, end);
    let mut saved = slot.lock().await;
    let mut tx = c.db.sample_window(net).await?;
    let revision = tx.revision;
    let from = end - 1439;
    let mut data = match saved.take() {
        Some(previous)
            if previous.revision == revision && (0..=60).contains(&(end - previous.end)) =>
        {
            let mut data = previous.data;
            if end > previous.end {
                let old = tx.range(previous.end - 1439, from - 1).await?;
                data.expire(old, end)?;
                data.append(tx.range(previous.end, end - 1).await?);
            }
            data
        }
        _ => tx.range(from, end - 1).await?,
    };
    let live = tx.range(end, end).await?;
    tx.commit().await?;
    *saved = Some(Closed {
        revision,
        end,
        data: data.clone(),
    });
    drop(saved);
    data.append(live);
    Ok(data.render(end))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    // Run the same rolling-vs-full comparison on SQLite and in both isolated
    // benchmark databases. The full query never consults the window cache.
    pub async fn verify_window(c: &Control) {
        let net = "edges";
        sqlx::query("INSERT INTO networks(id,name,cidr,mtu,network_secret) VALUES('edges','Edges','10.81.0.0/24',1380,$1)")
            .bind(crate::control::random_key()).execute(c.db.test_pool()).await.unwrap();
        for id in ["x", "y"] {
            sqlx::query(
                "INSERT INTO nodes(id,network_id,name,ip,token_digest) VALUES($1,'edges',$1,$2,$3)",
            )
            .bind(id)
            .bind(if id == "x" { "10.81.0.1" } else { "10.81.0.2" })
            .bind(crate::control::token_hash(id))
            .execute(c.db.test_pool())
            .await
            .unwrap();
        }
        // The first two valid rx deltas expire in separate steps. The other
        // direction includes resets, gaps and a true zero.
        for (id, t, rx, tx, epoch) in [
            ("x", -1440, 0i64, 9, "stable"),
            ("x", -1439, i64::MAX, 9, "stable"),
            ("x", -1438, 0, 5, "stable"),
            ("x", -1437, i64::MAX, 4, "stable"),
            ("x", -16, 0, 9, "a"),
            ("x", -15, i64::MAX, 6, "a"),
            ("x", -14, 0, 5, "b"),
            ("x", -13, 2, 4, "b"),
            ("x", -1, 1, 3, "stable"),
            ("x", 0, 3, 6, "stable"),
            ("x", 1, 8, 9, "stable"),
            ("y", -1440, 2, 5, "stable"),
            ("y", -1439, 2, 7, "stable"),
        ] {
            sqlx::query(
                "INSERT INTO samples(node_id,minute,rx,tx,counter_epoch) VALUES($1,$2,$3,$4,$5)",
            )
            .bind(id)
            .bind(2000i64 + t)
            .bind(rx)
            .bind(tx)
            .bind(epoch)
            .execute(c.db.test_pool())
            .await
            .unwrap();
        }
        async fn compare(c: &Control, end: i64) {
            let actual = overview(c, "edges", end).await.unwrap();
            let mut snapshot = c.db.sample_window("edges").await.unwrap();
            let full = snapshot.range(end - 1439, end).await.unwrap();
            snapshot.commit().await.unwrap();
            assert_eq!(actual, full.render(end), "window at {end}");
        }
        compare(c, 2000).await;
        sqlx::query("UPDATE samples SET rx=7 WHERE node_id='x' AND minute=2000")
            .execute(c.db.test_pool())
            .await
            .unwrap();
        compare(c, 2000).await;
        for end in [2001, 2002, 2003, 2017, 2077, 2138, 2001] {
            compare(c, end).await;
        }
        // A late update changes the delta on both sides of the minute.
        sqlx::query("UPDATE samples SET tx=8 WHERE node_id='x' AND minute=2000")
            .execute(c.db.test_pool())
            .await
            .unwrap();
        drop(c.history.writing(net, 2000));
        compare(c, 2001).await;
        sqlx::query("DELETE FROM nodes WHERE id='x'")
            .execute(c.db.test_pool())
            .await
            .unwrap();
        sqlx::query("UPDATE networks SET revision=revision+1 WHERE id='edges'")
            .execute(c.db.test_pool())
            .await
            .unwrap();
        compare(c, 2001).await;
        assert_eq!(overview(c, net, 2001).await.unwrap()["nodes"], json!([]));
    }

    #[tokio::test]
    async fn rolling_matches_full_after_expiry_resets_late_samples_and_removal() {
        let (c, _, _) = crate::control::tests::fixture().await;
        verify_window(&c).await;
    }
}
