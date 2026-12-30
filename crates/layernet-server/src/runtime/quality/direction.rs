//! Per-direction evidence, channel changes and incident transitions.
use super::channel::{Channel, rate};
use super::history::{Point, protocol};
use super::{Direction, Episode, Event, Identity, Reason, Report, State, Update};
use serde_json::Value;
use std::collections::HashSet;
use uuid::Uuid;

impl Channel {
    fn affects(&self, reason: Reason, at: i64) -> bool {
        self.level > 0
            && (reason == Reason::All
                || self.active == Some(true)
                || self.preferred(at)
                || (reason == Reason::Switching
                    && self
                        .last_exposed
                        .is_some_and(|last| (0..60).contains(&(at - last)))))
    }
}

impl Episode {
    fn event(&self, key: &str, revision: i64, at: i64, kind: &'static str, status: &str) -> Event {
        Event {
            episode: self.id,
            target: key.to_owned(),
            revision,
            at: if kind == "loss" { self.start } else { at },
            kind,
            text: if kind == "loss" {
                format!(
                    "{} · {} · 峰值 {:.1}%",
                    status,
                    self.cause,
                    self.peak * 100.
                )
            } else {
                format!(
                    "{} · {} · 峰值 {:.1}% · 持续 {} 秒",
                    status,
                    self.cause,
                    self.peak * 100.,
                    (at - self.detected_at).max(0)
                )
            },
        }
    }
}

impl Direction {
    pub(super) fn end(&mut self, id: &str, at: i64, why: &str, out: &mut Update) {
        if let (Some(episode), Some(target)) = (self.episode.take(), &self.target) {
            out.events
                .push(episode.event(id, target.revision, at, "link_ended", why));
        }
    }

    pub(super) fn channels(
        &mut self,
        rows: &mut [Value],
        indices: &[usize],
        point: &mut Point,
    ) -> bool {
        let at = point.at;
        let mut seen = HashSet::new();
        let mut active = Vec::new();
        let mut primary = None;
        let total = indices.iter().filter_map(|&i| rate(&rows[i])).sum::<f64>();
        let mut opened = vec![];
        for &i in indices {
            let c = &mut rows[i];
            let Some(id) = c["channel"].as_u64() else {
                continue;
            };
            if !seen.insert(id) {
                continue;
            }
            let channel = self.channels.entry(id).or_insert_with(|| {
                opened.push(id);
                Channel::new(protocol(c))
            });
            channel.sample(c, at, total);
            if c["is_default"] == true {
                primary = Some(id);
            }
            if channel.active == Some(true) {
                active.push(id);
            }
            point.observe(c);
        }
        active.sort_unstable();
        let mut removed = false;
        self.channels.retain(|id, c| {
            if seen.contains(id) {
                return true;
            }
            removed = true;
            if !point.gap {
                point.change(format!("{} #{id} 关闭", c.protocol));
                *self.closed.entry(c.protocol).or_default() += 1;
            }
            false
        });
        if !point.gap {
            for id in opened {
                let proto = self.channels[&id].protocol;
                let label = if let Some(n) = self.closed.get_mut(proto).filter(|n| **n > 0) {
                    *n -= 1;
                    point.reconnects += 1;
                    self.reconnects += 1;
                    "重新建立"
                } else {
                    "建立"
                };
                point.change(format!("{proto} #{id} {label}"));
            }
        }
        if let Some(id) = primary {
            if let Some(old) = self.last_default
                && old != id
                && !point.gap
            {
                point.change(format!("默认通道 #{old} → #{id}"));
                self.default_switches += 1;
            }
            self.last_default = Some(id);
        }
        let measured = indices.len() == self.channels.len()
            && !indices.is_empty()
            && self.channels.values().all(|c| c.active.is_some());
        if measured
            && !point.gap
            && let Some(before) = &self.last_active
            && before != &active
        {
            fn label(ids: &[u64]) -> String {
                if ids.is_empty() {
                    return "无".into();
                }
                ids.iter()
                    .take(6)
                    .map(|id| format!("#{id}"))
                    .collect::<Vec<_>>()
                    .join("、")
            }
            point.change(format!("活跃通道 {} → {}", label(before), label(&active)));
            self.active_switches += 1;
        }
        self.last_active = measured.then_some(active);
        point.gap |= removed;
        removed
    }

    pub(super) fn assess(&self, identity: &Identity, at: i64, unidentified: bool) -> Report {
        let valid = self.channels.values().filter(|c| c.loss.is_some());
        let healthy = valid
            .clone()
            .filter(|c| c.measured() && c.loss.is_some_and(|x| x <= 0.02) && c.level == 0)
            .count();
        let known = !unidentified
            && !self.channels.is_empty()
            && valid.clone().count() == self.channels.len();
        let worst = valid.clone().filter_map(|c| c.loss).reduce(f64::max);
        let bad = valid.clone().filter(|c| c.level > 0);
        let key = bad
            .clone()
            .filter(|c| c.active == Some(true) || c.preferred(at));
        let recent = |c: &Channel| {
            self.episode.is_some()
                && c.last_exposed
                    .is_some_and(|last| (0..60).contains(&(at - last)))
        };
        let all = known && bad.clone().count() == self.channels.len();
        let via_relay = self.relay == Some(true);
        let (state, reason) = if via_relay {
            (
                if bad.clone().next().is_some() {
                    State::Partial
                } else {
                    State::Unknown
                },
                Reason::Relayed,
            )
        } else if all {
            (
                if bad.clone().all(|c| c.level >= 3) {
                    State::Critical
                } else {
                    State::Degraded
                },
                Reason::All,
            )
        } else if key.clone().any(|c| c.active == Some(true)) {
            (State::Degraded, Reason::Active)
        } else if key.clone().next().is_some() {
            (State::Degraded, Reason::Default)
        } else if bad.clone().any(recent) {
            // Do not close/reopen a single incident each time the default
            // moves or an intermittent flow falls below the activity floor.
            (State::Degraded, Reason::Switching)
        } else if bad.clone().next().is_some() {
            (State::Partial, Reason::Alternate)
        } else if worst.is_some_and(|l| l > 0.02) {
            (State::Partial, Reason::Pending)
        } else if !known
            || healthy != self.channels.len()
            || !valid
                .clone()
                .any(|c| c.active == Some(true) || c.preferred(at))
        {
            (State::Unknown, Reason::Unmeasured)
        } else {
            (State::Healthy, Reason::Measured)
        };
        let mut triggering = bad.filter(|c| c.affects(reason, at));
        let alert_loss = state
            .alert()
            .then(|| triggering.clone().filter_map(|c| c.loss).reduce(f64::max))
            .flatten();
        Report {
            state,
            reason,
            healthy_channels: healthy,
            recovering: state.alert() && triggering.all(|c| c.recovering),
            worst_loss: worst,
            alert_loss,
            since: None,
            detected_at: None,
            peak_loss: None,
            reconnects: self.reconnects,
            default_switches: self.default_switches,
            active_switches: self.active_switches,
            identity: identity.clone(),
            episode: None,
        }
    }
    pub(super) fn event(
        &mut self,
        id: &str,
        report: &mut Report,
        at: i64,
        out: &mut Update,
        disappeared: bool,
    ) {
        if let Some(loss) = report.alert_loss {
            let critical = report.state == State::Critical;
            let affected = self
                .channels
                .values()
                .filter(|c| c.affects(report.reason, at));
            let peak = affected.clone().map(|c| c.peak).fold(loss, f64::max);
            let detected_at = affected.filter_map(|c| c.since).min().unwrap_or(at);
            let e = self.episode.get_or_insert_with(|| Episode {
                id: Uuid::new_v4(),
                start: at,
                detected_at,
                peak,
                critical,
                cause: String::new(),
                pending: true,
            });
            let changed = e.pending || e.critical != critical || peak > e.peak;
            e.peak = e.peak.max(peak);
            e.critical = critical;
            report.since = Some(e.start);
            report.detected_at = Some(e.detected_at);
            report.peak_loss = Some(e.peak);
            report.episode = Some(e.id);
            if changed {
                e.pending = false;
                e.cause = match report.reason {
                    Reason::Default => "默认通道持续丢包",
                    Reason::Active => "活跃通道持续丢包",
                    Reason::Switching => "通道切换观察中",
                    _ => "全部已测直连通道持续丢包",
                }
                .to_owned();
                let status = if critical {
                    "严重异常"
                } else {
                    "通信质量下降"
                };
                out.events
                    .push(e.event(id, report.identity.revision, at, "loss", status));
            }
        } else if report.reason == Reason::Relayed {
            self.end(id, at, "切换至中继", out);
        } else if disappeared || report.reason == Reason::Unmeasured {
            self.end(id, at, "通道关闭或测量中断", out);
        } else if report.state == State::Partial {
            self.end(id, at, "风险通道不再主用", out);
        } else if let Some(e) = self.episode.take() {
            out.events
                .push(e.event(id, report.identity.revision, at, "recovered", "链路恢复"));
        }
    }
}
