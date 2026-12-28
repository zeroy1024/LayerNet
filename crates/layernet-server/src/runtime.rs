//! Measurements are owned by the controller, independent of HTTP subscribers.
use crate::control::{Network, Session};
use layernet_easytier::policy::Policy;
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::sync::Arc;

const SLOTS: i64 = 180;
const SLOT_SECONDS: i64 = 5;
const LOSS_LIMIT: f64 = 0.02;

#[derive(Clone, Copy, Default, Serialize, Debug, PartialEq)]
pub(crate) struct Rate {
    rx: Option<f64>,
    tx: Option<f64>,
}

impl Rate {
    fn read(stats: &Value) -> Self {
        let bps = |field: &str| stats[field].as_f64().map(|v| v * 8.0);
        Self {
            rx: bps("rx_bytes_per_sec"),
            tx: bps("tx_bytes_per_sec"),
        }
    }

    fn add(&mut self, other: Self) {
        for (sum, value) in [(&mut self.rx, other.rx), (&mut self.tx, other.tx)] {
            if let Some(value) = value {
                *sum.get_or_insert(0.0) += value;
            }
        }
    }

    fn maximum(&mut self, other: Self) {
        for (peak, value) in [(&mut self.rx, other.rx), (&mut self.tx, other.tx)] {
            if let Some(value) = value {
                *peak = Some(peak.unwrap_or(0.0).max(value));
            }
        }
    }

    fn total(self) -> f64 {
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

    fn series(&self, network: &str, id: &str, at: i64) -> impl Iterator<Item = (i64, Rate)> {
        let end = at / SLOT_SECONDS;
        self.nodes
            .get(&format!("{network}:{id}"))
            .into_iter()
            .flatten()
            .copied()
            .filter(move |(s, _)| (0..SLOTS).contains(&(end - s)))
    }
}

// A per-direction incident uses the worst valid direct channel. Do not
// interpret a missing measurement or a reconnect as a recovery.
#[derive(Default, Clone)]
pub(crate) struct Incidents(HashMap<String, (i64, i64)>);

impl Incidents {
    pub fn active(&self, now: i64) -> impl Iterator<Item = &str> {
        self.0
            .iter()
            .filter(move |(_, (_, last))| (0..30).contains(&(now - last)))
            .map(|(id, _)| id.as_str())
    }

    fn change(&self, id: &str, loss: f64, at: i64) -> Option<(&'static str, String)> {
        let open = self
            .0
            .get(id)
            .filter(|(_, last)| (0..30).contains(&(at - last)));
        match (open, loss > LOSS_LIMIT) {
            (None, true) => Some(("loss", format!("丢包率 {:.2}%，超过 2%", loss * 100.0))),
            (Some((start, _)), false) => Some((
                "recovered",
                format!(
                    "丢包率恢复至 {:.2}%，异常持续 {} 秒",
                    loss * 100.0,
                    at - start
                ),
            )),
            _ => None,
        }
    }

    fn accept(&mut self, id: &str, loss: f64, at: i64) {
        if loss > LOSS_LIMIT {
            let state = self.0.entry(id.to_owned()).or_insert((at, at));
            if !(0..30).contains(&(at - state.1)) {
                state.0 = at;
            }
            state.1 = at;
        } else {
            self.0.remove(id);
        }
    }

    pub async fn observe(
        &mut self,
        db: &crate::database::Database,
        source: (&str, i64),
        peers: &HashMap<u64, (String, i64)>,
        stats: &Value,
        at: i64,
    ) -> bool {
        self.0
            .retain(|_, (_, last)| (0..30).contains(&(at - *last)));
        let mut worst = HashMap::<u64, f64>::new();
        for channel in direct_channels(stats) {
            if let (Some(peer), Some(loss)) =
                (channel["peer_id"].as_u64(), channel["loss_rate"].as_f64())
                && (0.0..=1.0).contains(&loss)
            {
                let value = worst.entry(peer).or_default();
                *value = value.max(loss);
            }
        }
        let mut changed = false;
        for (peer, loss) in worst {
            let Some((id, revision)) = peers.get(&peer) else {
                continue;
            };
            if let Some((kind, message)) = self.change(id, loss, at) {
                match db
                    .link_event(source, (id, *revision), kind, &message, at)
                    .await
                {
                    Ok(true) => changed = true,
                    Ok(_) => continue,
                    Err(_) => {
                        tracing::warn!("链路质量事件写入失败");
                        continue;
                    }
                }
            }
            self.accept(id, loss, at);
        }
        changed
    }
}

fn direct_channels(stats: &Value) -> impl Iterator<Item = &Value> {
    stats["peers"].as_array().into_iter().flatten().filter(|p| {
        let protocol = p["protocol"].as_str().unwrap_or_default();
        !protocol.eq_ignore_ascii_case("ring") && !protocol.eq_ignore_ascii_case("derp")
    })
}

pub(crate) fn resources(policy: &Policy) -> Value {
    let counts = |items: Vec<bool>| {
        json!({
            "total": items.len(), "enabled": items.iter().filter(|v| **v).count()
        })
    };
    let gateways: std::collections::BTreeSet<_> = policy
        .vpn
        .iter()
        .filter(|p| p.enabled)
        .map(|p| &p.node_id)
        .collect();
    let subnets: BTreeMap<_, Vec<_>> =
        policy
            .routes
            .iter()
            .filter(|r| r.enabled)
            .fold(BTreeMap::new(), |mut map, route| {
                map.entry(&route.node_id)
                    .or_insert_with(Vec::new)
                    .push(route.advertised());
                map
            });
    // Only expose the names of configured fields, never their values.
    let mut overrides = BTreeMap::new();
    for (id, settings) in &policy.overrides {
        let fields = json!(settings);
        let keys = fields
            .as_object()
            .into_iter()
            .flat_map(|o| o.keys())
            .filter(|k| k.as_str() != "advanced")
            .chain(
                fields["advanced"]
                    .as_object()
                    .into_iter()
                    .flat_map(|o| o.keys()),
            )
            .cloned()
            .collect::<Vec<_>>();
        overrides.insert(id, keys);
    }
    json!({
        "routes":counts(policy.routes.iter().map(|r| r.enabled).collect()),
        "services":counts(policy.services.iter().map(|r| r.enabled).collect()),
        "firewall":counts(policy.firewall.rules.iter().map(|r| r.enabled).collect()),
        "vpn":counts(policy.vpn_networks.iter().map(|r| r.enabled).collect()),
        "automatic":policy.ipv4_pool.as_ref().is_none_or(|p| p.automatic),
        "devices":policy.vpn.iter().map(|p| p.clients.len()).sum::<usize>(),
        "subnets":subnets,"gateways":gateways,"overrides":overrides,
    })
}

pub(crate) struct Reading {
    at: i64,
    stats: Option<Arc<Value>>,
    recent: Vec<(i64, Rate)>,
}

impl Reading {
    pub fn capture(
        network: &str,
        session: Option<&Session>,
        node: &crate::control::Node,
        windows: &Windows,
        now: i64,
    ) -> Self {
        let fresh = session.filter(|s| s.fresh_stats(node.revision, now).is_some());
        Self {
            at: fresh.map_or(0, |s| s.updated_at),
            stats: fresh.and_then(|s| s.stats.clone()),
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
            if !network.client_dhcp {
                ips.insert(node.ip.as_str(), i);
            } else if node.state == "applied"
                && let Some(ip) = &node.observed_ip
            {
                ips.insert(ip.as_str(), i);
            }
        }
    }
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
            "updated_at":row.at,"stats":row.stats.as_deref(),"trend":trend}),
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
        "direct":direct_count,"relay":pairs.len()-direct_count
    }})
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control::{random_key, tests::fixture, token_hash};
    use layernet_easytier::Handler;
    use uuid::Uuid;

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
                    "peer_id":id, "rx_bytes":10, "tx_bytes":20,
                    "rx_bytes_per_sec":rate,"tx_bytes_per_sec":0,
                    "peers":[{"peer_id":3-id,"loss_rate":loss,"protocol":"tcp"},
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
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].0, "loss");
        assert!(events[0].1.contains("Node → Other"));
        assert_eq!(events[1].0, "recovered");
        assert!(events[1].1.contains("持续"));
        for _ in 0..2 {
            let data = c.runtime_snapshot("a").await.unwrap();
            assert_eq!(data["summary"]["current"], json!({"rx":24.0,"tx":0.0}));
            assert_eq!(data["summary"]["direct"], 1);
            assert_eq!(data["nodes"][0]["direct"], 1);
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

    #[test]
    fn missing_or_expired_observation_cannot_infer_a_recovery() {
        let mut incidents = Incidents::default();
        incidents.accept("a", 0.09, 10);
        assert!(incidents.change("a", 0.07, 15).is_none());
        assert!(incidents.change("a", 0.01, 40).is_none());
        assert_eq!(incidents.change("a", 0.01, 20).unwrap().0, "recovered");
        assert_eq!(incidents.change("a", 0.03, 40).unwrap().0, "loss");
    }
}
