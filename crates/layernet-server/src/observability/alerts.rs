use super::*;
pub(super) use crate::database::Incident;
#[derive(Default)]
pub(super) struct Rules {
    changes: BTreeMap<String, i64>,
    pub open: BTreeMap<String, Incident>,
    queue: VecDeque<Incident>,
}

impl Rules {
    // Missing data cannot confirm recovery. Require two normal ticks.
    pub fn check(
        &mut self,
        key: &str,
        message: &str,
        critical: bool,
        bad: Option<bool>,
        delay: i64,
        at: i64,
    ) {
        let Some(bad) = bad else {
            self.changes.remove(key);
            return;
        };
        if bad == self.open.contains_key(key) {
            self.changes.remove(key);
            return;
        }
        let since = *self.changes.entry(key.into()).or_insert(at);
        if at - since < if bad { delay } else { 10 } {
            return;
        }
        self.changes.remove(key);
        let event = if bad {
            let event = Incident {
                rule: key.into(),
                message: message.into(),
                severity: if critical { "critical" } else { "warning" }.into(),
                started: since,
                ended: None,
            };
            self.open.insert(key.into(), event.clone());
            event
        } else {
            let mut event = self.open.remove(key).unwrap();
            event.ended = Some(at.max(event.started));
            event
        };
        tracing::warn!(rule = key, active = bad, "控制面告警状态变化");
        if self.queue.len() >= 256 {
            self.queue.pop_front();
            tracing::error!("告警等待写入队列已满");
        }
        self.queue.push_back(event);
    }
    pub async fn load(&mut self, c: &Control) -> Result<(), crate::database::DbError> {
        let active = c.db.open_incidents().await?;
        for row in active {
            self.open.insert(row.rule.clone(), row);
        }
        Ok(())
    }
    pub async fn flush(&mut self, c: &Control) -> Result<(), crate::database::DbError> {
        while let Some(r) = self.queue.front() {
            c.db.save_incident(r).await?;
            self.queue.pop_front();
        }
        Ok(())
    }
}
pub async fn events(c: &Control) -> ApiResult<Value> {
    let events = c.db.recent_incidents().await?;
    Ok(json!({"events":events}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn confirmation_dedup_and_recovery() {
        let mut a = Rules::default();
        let test = |a: &mut Rules, t, v| a.check("slow", "慢", false, v, 60, t);
        test(&mut a, 0, Some(true));
        test(&mut a, 59, Some(true));
        assert!(a.open.is_empty());
        test(&mut a, 60, Some(true));
        test(&mut a, 61, Some(true));
        assert_eq!(a.queue.len(), 1);
        test(&mut a, 62, Some(false));
        test(&mut a, 70, None);
        test(&mut a, 80, Some(false));
        assert_eq!(a.open.len(), 1);
        test(&mut a, 90, Some(false));
        assert!(a.open.is_empty());
        assert_eq!(a.queue[1].ended, Some(90));
    }
}
