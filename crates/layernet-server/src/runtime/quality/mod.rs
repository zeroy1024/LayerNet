//! One observer owns the evidence for a direction. A route is not a
//! measurement of the individual transports, and one bad transport does not
//! imply an outage. Thresholds and lifecycle decisions are made here only.
mod channel;
mod direction;
pub(crate) mod history;
#[cfg(test)]
mod tests;

use channel::Channel;
use history::Point;
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Default, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum State {
    Healthy,
    #[default]
    Unknown,
    Partial,
    Degraded,
    Critical,
}
impl State {
    pub fn alert(self) -> bool {
        self >= Self::Degraded
    }
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Reason {
    Measured,
    Unmeasured,
    Pending,
    Alternate,
    Switching,
    Default,
    Active,
    All,
    Relayed,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct Report {
    pub state: State,
    pub reason: Reason,
    pub healthy_channels: usize,
    pub recovering: bool,
    pub worst_loss: Option<f64>,
    pub alert_loss: Option<f64>,
    pub since: Option<i64>,
    pub detected_at: Option<i64>,
    pub peak_loss: Option<f64>,
    pub reconnects: u32,
    pub default_switches: u32,
    pub active_switches: u32,
    #[serde(skip)]
    pub identity: Identity,
    #[serde(skip)]
    pub episode: Option<Uuid>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Identity {
    pub revision: i64,
    pub epoch: Uuid,
    pub peer: u64,
}

impl Identity {
    pub fn read(stats: &Value, revision: i64) -> Option<Self> {
        Some(Self {
            revision,
            peer: stats["peer_id"].as_u64()?,
            epoch: stats["counter_epoch"].as_str()?.parse().ok()?,
        })
    }
}

pub(crate) type Reports = BTreeMap<String, Report>;

#[derive(Serialize)]
pub(super) struct DirectionView<'a> {
    #[serde(flatten)]
    report: &'a Report,
    pub(super) pair_state: State,
}

// A peer can reconnect after the source snapshot. Recheck the *other*
// observation epoch before exposing its direction or merging both sides.
pub(super) fn validated<'a>(
    net: &'a super::Network,
    rows: &'a [super::Reading],
) -> Vec<BTreeMap<&'a str, DirectionView<'a>>> {
    let index: HashMap<_, _> = net
        .nodes
        .iter()
        .zip(rows)
        .enumerate()
        .filter_map(|(i, (n, r))| {
            Some((
                n.id.as_str(),
                (i, Identity::read(r.stats.as_ref()?, n.revision)?),
            ))
        })
        .collect();
    let mut result = vec![];
    for (n, r) in net.nodes.iter().zip(rows) {
        let mut reports = BTreeMap::new();
        if let Some((_, source)) = index.get(n.id.as_str()) {
            for (to, report) in r.quality.iter() {
                let Some((j, id)) = index.get(to.as_str()) else {
                    continue;
                };
                if &report.identity != id {
                    continue;
                }
                let reverse = rows[*j]
                    .quality
                    .get(&n.id)
                    .filter(|rev| &rev.identity == source)
                    .map(|rev| rev.state)
                    .unwrap_or_default();
                reports.insert(
                    to.as_str(),
                    DirectionView {
                        report,
                        pair_state: report.state.max(reverse),
                    },
                );
            }
        }
        result.push(reports);
    }
    result
}

#[derive(Debug, Clone)]
pub(crate) struct Event {
    pub episode: Uuid,
    pub target: String,
    pub revision: i64,
    pub kind: &'static str,
    pub text: String,
    pub at: i64,
}
#[derive(Debug)]
struct Episode {
    id: Uuid,
    start: i64,
    detected_at: i64,
    peak: f64,
    critical: bool,
    cause: String,
    pending: bool,
}

#[derive(Default)]
struct Direction {
    target: Option<Identity>,
    channels: BTreeMap<u64, Channel>,
    closed: BTreeMap<&'static str, u32>,
    episode: Option<Episode>,
    last_default: Option<u64>,
    last_active: Option<Vec<u64>>,
    reconnects: u32,
    default_switches: u32,
    active_switches: u32,
    relay: Option<bool>,
    missing: bool,
}

#[derive(Default)]
pub(crate) struct Monitor {
    source: Option<Identity>,
    last: i64,
    directions: HashMap<String, Direction>,
}

#[derive(Default)]
pub(crate) struct Update {
    pub reports: Reports,
    pub points: Vec<(String, Point)>,
    pub events: Vec<Event>,
}

impl Monitor {
    // Keep a failed opening or escalation dirty only while its evidence holds.
    // A new epoch cannot revive this episode.
    pub fn write_failed(&mut self, event: &Event) {
        if let Some(episode) = self
            .directions
            .get_mut(&event.target)
            .and_then(|d| d.episode.as_mut())
            && episode.id == event.episode
        {
            episode.pending = true;
        }
    }
    pub fn reset(&mut self, at: i64, why: &str) -> Update {
        let mut out = Update::default();
        for (id, mut d) in self.directions.drain() {
            d.end(&id, at, why, &mut out);
            let mut point = Point {
                at,
                gap: true,
                ..Default::default()
            };
            point.change(why.to_owned());
            out.points.push((id, point));
        }
        self.source = None;
        out
    }

    pub fn observe(
        &mut self,
        revision: i64,
        peers: &HashMap<u64, (String, Identity)>,
        stats: &mut Value,
        at: i64,
    ) -> Update {
        let source = Identity::read(stats, revision);
        let gap = if self.source.as_ref().is_some_and(|i| i.revision != revision) {
            "配置版本变化"
        } else if self.source != source {
            "实例或采样周期变化"
        } else {
            "遥测中断"
        };
        let mut out =
            if self.source != source || source.is_none() || !(0..=15).contains(&(at - self.last)) {
                self.reset(at, gap)
            } else {
                Update::default()
            };
        self.source = source;
        self.last = at;
        let Some(local) = &self.source else {
            return out;
        };
        let mut groups = HashMap::<u64, Vec<usize>>::new();
        for (index, c) in stats["peers"].as_array().into_iter().flatten().enumerate() {
            if let Some(peer) = c["peer_id"].as_u64()
                && peer != local.peer
                && peers.contains_key(&peer)
                && super::is_direct_channel(c)
            {
                groups.entry(peer).or_default().push(index);
            }
        }
        let mut relay = HashMap::new();
        for route in stats["routes"].as_array().into_iter().flatten() {
            if let (Some(peer), Some(next)) =
                (route["peer_id"].as_u64(), route["next_hop"].as_u64())
                && peer != local.peer
                && peers.contains_key(&peer)
            {
                relay.insert(peer, peer != next || route["via_derp"] == true);
                if peer != next || route["via_derp"] == true {
                    groups.entry(peer).or_default();
                }
            }
        }
        let mut old = std::mem::take(&mut self.directions);
        let mut empty = vec![];
        let rows = stats
            .get_mut("peers")
            .and_then(Value::as_array_mut)
            .unwrap_or(&mut empty);
        for (peer, indices) in groups {
            let (id, identity) = &peers[&peer];
            let mut d = old.remove(id).unwrap_or_default();
            let mut boundary = None;
            if let Some(prev) = &d.target
                && prev != identity
            {
                let why = if prev.revision != identity.revision {
                    "对端配置版本变化"
                } else {
                    "对端实例变化"
                };
                d.end(id, at, why, &mut out);
                boundary = Some(why);
                d = Direction::default();
            }
            let mut point = Point {
                at,
                gap: d.target.is_none() || d.missing,
                ..Default::default()
            };
            if let Some(reason) = boundary {
                point.change(reason.into());
            }
            if d.missing && !indices.is_empty() {
                d.reconnects += 1;
                point.reconnects = 1;
                point.change("直连重新建立".into());
            }
            d.missing = false;
            d.target = Some(identity.clone());
            let route = relay.get(&peer).copied();
            if let (Some(prev), Some(next)) = (d.relay, route)
                && prev != next
            {
                point.change(
                    if next {
                        "选路切换至中继"
                    } else {
                        "选路切回直连"
                    }
                    .into(),
                );
            }
            d.relay = route;
            let removed = d.channels(rows, &indices, &mut point);
            let mut report = d.assess(identity, at, indices.len() != d.channels.len());
            d.event(id, &mut report, at, &mut out, removed);
            if !point.protocols.is_empty() || !point.changes.is_empty() {
                out.points.push((id.clone(), point));
            }
            out.reports.insert(id.clone(), report);
            self.directions.insert(id.clone(), d);
        }
        let fresh: HashSet<_> = if old.is_empty() {
            HashSet::new()
        } else {
            peers.values().map(|(p, _)| p).collect()
        };
        for (id, mut d) in old {
            let exists = fresh.contains(&id);
            if d.missing && exists {
                self.directions.insert(id, d);
                continue;
            }
            if !d.missing {
                let why = if exists {
                    "直连通道已关闭"
                } else {
                    "对端离线或遥测过期"
                };
                d.end(&id, at, why, &mut out);
                let mut p = Point {
                    at,
                    gap: true,
                    ..Default::default()
                };
                p.change(why.into());
                out.points.push((id.clone(), p));
                if exists {
                    d.missing = true;
                    d.channels.clear();
                    d.closed.clear();
                    d.last_active = None;
                    d.last_default = None;
                    self.directions.insert(id, d);
                }
            }
        }
        out
    }
}
