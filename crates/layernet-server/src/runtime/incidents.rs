use super::direct_channels;
use serde_json::Value;
use std::collections::HashMap;

const LOSS_LIMIT: f64 = 0.02;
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

#[cfg(test)]
mod tests {
    use super::*;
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
