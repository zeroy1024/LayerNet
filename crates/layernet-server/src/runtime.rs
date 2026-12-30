//! Measurements are owned by the controller, independent of HTTP subscribers.
use crate::control::Network;
pub(crate) mod aggregation;
mod incidents;
pub(crate) mod quality;
mod resources;
pub(crate) mod traffic_history;
mod windows;
pub(crate) use resources::resources;
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;
pub(crate) use windows::Windows;
use windows::{Rate, SLOT_SECONDS};

fn is_direct_channel(p: &Value) -> bool {
    let protocol = p["protocol"].as_str().unwrap_or_default();
    !protocol.eq_ignore_ascii_case("ring") && !protocol.eq_ignore_ascii_case("derp")
}
fn direct_channels(stats: &Value) -> impl Iterator<Item = &Value> {
    stats["peers"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|p| is_direct_channel(p))
}

pub(crate) struct Reading {
    quality: Arc<quality::Reports>,
    at: i64,
    stats: Option<Arc<Value>>,
    recent: Vec<(i64, Rate)>,
}

impl Reading {
    pub fn capture(
        network: &str,
        sample: Option<(i64, Arc<Value>)>,
        quality: Arc<quality::Reports>,
        node: &crate::control::Node,
        windows: &Windows,
        now: i64,
    ) -> Self {
        Self {
            quality,
            at: sample.as_ref().map_or(0, |(at, _)| *at),
            stats: sample.map(|(_, stats)| stats),
            recent: windows.series(network, &node.id, now).collect(),
        }
    }
}

// Build outside the session lock. An undirected pair counts once, even when
// both peers report it or several transports are available.
pub(crate) fn snapshot(network: Network, rows: Vec<Reading>, now: i64) -> Value {
    let mut peers = HashMap::new();
    let mut ips = HashMap::new();
    for (i, (node, row)) in network.nodes.iter().zip(&rows).enumerate() {
        if let Some(peer) = row.stats.as_ref().and_then(|s| s["peer_id"].as_u64()) {
            peers.insert(peer, i);
        } else if node.online {
            ips.insert(node.ip.as_str(), i);
        }
    }
    let directions = quality::validated(&network, &rows);
    let mut pairs = HashSet::new();
    let mut direct = vec![0; rows.len()];
    #[derive(Default, Serialize)]
    struct Hits {
        packets: u64,
        reporting: usize,
    }
    let mut firewall = HashMap::<&str, Hits>::new();
    let mut series = BTreeMap::<i64, Rate>::new();
    let mut current = Rate::default();
    let mut ranked = vec![];
    let mut nodes = vec![];
    for (i, (node, row)) in network.nodes.iter().zip(&rows).enumerate() {
        let mut trend = BTreeMap::<i64, (Rate, u32)>::new();
        for &(slot, rate) in &row.recent {
            series.entry(slot).or_default().add(rate);
            let (sum, count) = trend.entry(slot * SLOT_SECONDS / 60).or_default();
            sum.add(rate);
            *count += 1;
        }
        let trend: Vec<_> = trend
            .into_iter()
            .map(|(minute, (sum, count))| (minute, sum.total() / f64::from(count)))
            .collect();
        if let Some(stats) = &row.stats {
            let rate = Rate::read(stats);
            current.add(rate);
            ranked.push((i, rate.total()));
            for channel in direct_channels(stats) {
                if let Some(&j) = channel["peer_id"].as_u64().and_then(|id| peers.get(&id))
                    && i != j
                    && pairs.insert((i.min(j), i.max(j)))
                {
                    direct[i] += 1;
                    direct[j] += 1;
                }
            }
            if node.state == "applied"
                && let Some(rules) = stats["firewall"].as_object()
            {
                for (id, rule) in rules {
                    if let Some(packets) = rule["packets"].as_u64() {
                        let total = firewall.entry(id).or_default();
                        total.packets = total.packets.saturating_add(packets);
                        total.reporting += 1;
                    }
                }
            }
        }
        nodes.push(
            json!({"id":node.id,"revision":node.revision,"online":node.online,
            "updated_at":row.at,"stats":row.stats.as_deref(),"trend":trend,"quality":directions[i]}),
        );
    }
    let direct_count = pairs.len();
    for (i, row) in rows.iter().enumerate() {
        let Some(stats) = &row.stats else { continue };
        if stats["peer_id"].is_u64() && (direct[i] > 0 || direct_channels(stats).next().is_none()) {
            nodes[i]["direct"] = json!(direct[i]);
        }
        for route in stats["routes"].as_array().into_iter().flatten() {
            if route["next_hop"] == route["peer_id"] {
                continue;
            }
            let target = route["peer_id"]
                .as_u64()
                .and_then(|id| peers.get(&id))
                .or_else(|| route["ip"].as_str().and_then(|ip| ips.get(ip)));
            if let Some(&j) = target
                && i != j
            {
                pairs.insert((i.min(j), i.max(j)));
            }
        }
    }
    ranked.sort_by(|a, b| b.1.total_cmp(&a.1));
    for (rank, (i, value)) in ranked.into_iter().enumerate() {
        if value >= 0.0 {
            nodes[i]["rank"] = json!(rank);
        }
    }
    #[derive(Default, Serialize)]
    struct Counts {
        healthy: usize,
        unknown: usize,
        partial: usize,
        degraded: usize,
        critical: usize,
    }
    let mut counts = Counts::default();
    for &(i, j) in &pairs {
        let state = directions[i]
            .get(network.nodes[j].id.as_str())
            .or_else(|| directions[j].get(network.nodes[i].id.as_str()))
            .map(|q| q.pair_state)
            .unwrap_or_default();
        match state {
            quality::State::Healthy => counts.healthy += 1,
            quality::State::Unknown => counts.unknown += 1,
            quality::State::Partial => counts.partial += 1,
            quality::State::Degraded => counts.degraded += 1,
            quality::State::Critical => counts.critical += 1,
        }
    }
    let mut peak = current;
    let points = series
        .into_iter()
        .map(|(slot, rate)| {
            peak.maximum(rate);
            json!({"minute":slot as f64 / 12.0,"rx":rate.rx,"tx":rate.tx})
        })
        .collect::<Vec<_>>();
    json!({"at":now,"nodes":nodes,"summary":{
        "current":current,"peak":peak,"points":points,"firewall":firewall,
        "direct":direct_count,"relay":pairs.len()-direct_count,
        "quality":counts
    }})
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        auth::{random_key, token_hash},
        control::tests::fixture,
    };
    use layernet_easytier::Handler;
    use uuid::Uuid;

    #[tokio::test]
    async fn initial_snapshot_and_incidents_do_not_depend_on_subscribers() {
        let (c, token, _) = fixture().await;
        let other = random_key();
        sqlx::query("INSERT INTO nodes(id,network_id,name,ip,token_digest) VALUES($1,'a','Other','10.42.0.2',$2)")
            .bind(Uuid::new_v4().to_string()).bind(token_hash(&other))
            .execute(c.db.test_pool()).await.unwrap();
        let a = Uuid::new_v4();
        let b = Uuid::new_v4();
        for (sid, key) in [(a, &token), (b, &other)] {
            c.desired(key, Uuid::new_v4(), sid, "2.7.2", None)
                .await
                .unwrap();
        }
        let send = |sid, id: u64, rate: u64, loss: Option<f64>| {
            c.telemetry(
                sid,
                1,
                json!({
                    "peer_id":id, "rx_bytes":10, "tx_bytes":20, "counter_epoch":sid,
                    "rx_bytes_per_sec":rate,"tx_bytes_per_sec":0,
                    "peers":[{"peer_id":3-id,"channel":1,"loss_rate":loss,"protocol":"tcp"},
                        {"peer_id":3-id,"loss_rate":0.99,"protocol":"ring"},
                        {"peer_id":99,"loss_rate":0.15,"protocol":"tcp"}]
                }),
                HashMap::new(),
            )
        };
        send(b, 2, 2, Some(0.0)).await;
        send(a, 1, 1, Some(0.05)).await;
        send(a, 1, 1, Some(0.09)).await;
        send(a, 1, 1, None).await;
        send(a, 1, 1, Some(0.02)).await;
        let events: Vec<(String, String)> = sqlx::query_as(
            "SELECT kind,message FROM activity WHERE kind IN ('loss','recovered') ORDER BY id",
        )
        .fetch_all(c.db.test_pool())
        .await
        .unwrap();
        assert!(
            events.is_empty(),
            "short spikes and missing readings cannot open or recover incidents"
        );
        for _ in 0..2 {
            let data = c.runtime_snapshot("a").await.unwrap();
            assert_eq!(data["summary"]["current"], json!({"rx":24.0,"tx":0.0}));
            assert_eq!(data["summary"]["direct"], 1);
            assert_eq!(data["nodes"][0]["direct"], 1);
            assert_eq!(data["nodes"][0]["quality"].as_object().unwrap().len(), 1);
            assert_eq!(
                data["nodes"][0]["quality"]
                    .as_object()
                    .unwrap()
                    .values()
                    .next()
                    .unwrap()["state"],
                "unknown"
            );
            assert_eq!(data["nodes"][1]["rank"], 0);
            assert_eq!(data["nodes"][0]["rank"], 1);
            assert_eq!(data["summary"]["peak"]["rx"], 24.0);
            assert!(!data["summary"]["points"].as_array().unwrap().is_empty());
        }
        c.disconnected(b).await;
        let snapshot = c.runtime_snapshot("a").await.unwrap();
        assert_eq!(snapshot["summary"]["current"]["rx"], 8.0);
        assert!(snapshot["nodes"][1]["stats"].is_null());
        assert!(snapshot["nodes"][1]["rank"].is_null());
        assert!(!snapshot["nodes"][1]["trend"].as_array().unwrap().is_empty());
    }
}
