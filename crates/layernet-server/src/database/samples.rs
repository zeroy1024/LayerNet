//! Traffic history. Read windows own one consistent snapshot on the reader pool.
use super::{Database, DbError, DbResult, Dialect};
use crate::runtime::aggregation::{Node, Overview, Total, Traffic};
use sqlx::AnyConnection;
use tokio_stream::StreamExt;

#[derive(PartialEq)]
pub(crate) struct StoredSample {
    pub revision: i64,
    pub minute: i64,
    pub rx: i64,
    pub tx: i64,
    pub epoch: String,
}
#[derive(sqlx::FromRow, serde::Serialize)]
pub(crate) struct Sample {
    node_id: String,
    minute: i64,
    rx: i64,
    tx: i64,
    counter_epoch: String,
}

impl Database {
    pub async fn store_sample(&self, node: &str, sample: &StoredSample) -> DbResult<bool> {
        let result = sqlx::query(
            "INSERT INTO samples(node_id,minute,rx,tx,counter_epoch)
             SELECT id,$1,$2,$3,$4 FROM nodes WHERE id=$5 AND revision=$6 AND revoked=0
             ON CONFLICT(node_id,minute) DO UPDATE SET
                 rx=excluded.rx,tx=excluded.tx,counter_epoch=excluded.counter_epoch",
        )
        .bind(sample.minute)
        .bind(sample.rx)
        .bind(sample.tx)
        .bind(&sample.epoch)
        .bind(node)
        .bind(sample.revision)
        .execute(&self.writer)
        .await?;
        Ok(result.rows_affected() != 0)
    }
    pub async fn samples(
        &self,
        net: &str,
        node_id: Option<&str>,
        end: i64,
    ) -> DbResult<Vec<Sample>> {
        let mut query = sqlx::query_as::<_, Sample>(if node_id.is_some() {
            "SELECT node_id,minute,rx,tx,counter_epoch FROM samples s JOIN nodes n ON n.id=s.node_id
         WHERE n.network_id=$1 AND counter_epoch IS NOT NULL AND minute BETWEEN $2 AND $3 AND node_id=$4 ORDER BY minute"
        } else {
            "SELECT node_id,minute,rx,tx,counter_epoch FROM samples s JOIN nodes n ON n.id=s.node_id
         WHERE n.network_id=$1 AND counter_epoch IS NOT NULL AND minute BETWEEN $2 AND $3 ORDER BY minute"
        })
        .bind(net)
        .bind(end - 1440)
        .bind(end);
        if let Some(id) = node_id {
            query = query.bind(id);
        }
        let samples = query.fetch_all(&self.reader).await?;
        Ok(samples)
    }
    pub async fn sample_window<'a>(&self, net: &'a str) -> DbResult<SampleWindow<'a>> {
        let mut tx = match self.dialect() {
            Dialect::Sqlite => self.reader.begin().await?,
            Dialect::Postgres => {
                self.reader
                    .begin_with("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
                    .await?
            }
        };
        let revision: i64 = sqlx::query_scalar("SELECT revision FROM networks WHERE id=$1")
            .bind(net)
            .fetch_one(&mut *tx)
            .await?;
        Ok(SampleWindow {
            inner: tx,
            net,
            revision,
            dialect: self.dialect(),
        })
    }
}
pub(crate) struct SampleWindow<'a> {
    inner: sqlx::Transaction<'static, sqlx::Any>,
    net: &'a str,
    pub revision: i64,
    dialect: Dialect,
}
impl SampleWindow<'_> {
    pub async fn range(&mut self, start: i64, end: i64) -> DbResult<Overview> {
        match self.dialect {
            Dialect::Sqlite => sqlite_range(&mut self.inner, self.net, start, end).await,
            Dialect::Postgres => postgres_range(&mut self.inner, self.net, start, end).await,
        }
    }
    pub async fn commit(self) -> DbResult<()> {
        Ok(self.inner.commit().await?)
    }
}
async fn sqlite_range(
    db: &mut AnyConnection,
    net: &str,
    start: i64,
    end: i64,
) -> DbResult<Overview> {
    let mut rows = sqlx::query_as::<_, (String, String)>(
        "SELECT n.id, json_group_array(json_array(s.minute,
            CASE WHEN s.rx>=prev.rx THEN s.rx-prev.rx END,
            CASE WHEN s.tx>=prev.tx THEN s.tx-prev.tx END))
         FROM nodes n JOIN samples s ON s.node_id=n.id
         JOIN samples prev ON prev.node_id=n.id AND prev.minute=s.minute-1
              AND prev.counter_epoch = s.counter_epoch
         WHERE n.network_id=$1 AND s.minute BETWEEN $2 AND $3
         GROUP BY n.id",
    )
    .bind(net)
    .bind(start)
    .bind(end)
    .fetch(db);
    let mut data = Overview::default();
    while let Some((id, raw)) = rows.try_next().await? {
        let deltas: Vec<(i64, Option<u64>, Option<u64>)> =
            serde_json::from_str(&raw).map_err(|_| DbError::InvalidData)?;
        let node = data.nodes.entry(id).or_default();
        for (minute, rx, tx) in deltas {
            let delta = Traffic { rx, tx };
            node.pairs += 1;
            node.rx.add(rx);
            node.tx.add(tx);
            data.points.entry(minute).or_default().add(delta);
            if minute > end - 15 {
                node.recent.insert(minute, delta);
            }
        }
    }
    Ok(data)
}

#[derive(sqlx::FromRow)]
struct Aggregate {
    node_id: Option<String>,
    minute: Option<i64>,
    pairs: i64,
    rx_count: i64,
    tx_count: i64,
    rx: Option<String>,
    tx: Option<String>,
    recent: Option<String>,
}

fn total(sum: Option<String>, count: i64) -> DbResult<Total> {
    // PostgreSQL SUM(bigint) is numeric, possibly larger than a u64.
    let sum = sum
        .as_deref()
        .map(str::parse)
        .transpose()
        .map_err(|_| DbError::InvalidData)?
        .unwrap_or(0);
    Ok(Total { sum, count })
}

async fn postgres_range(
    db: &mut AnyConnection,
    net: &str,
    start: i64,
    end: i64,
) -> DbResult<Overview> {
    let mut rows = sqlx::query_as::<_, Aggregate>(include_str!("overview_postgres.sql"))
        .bind(net)
        .bind(start - 1)
        .bind(end)
        .fetch(db);
    let mut data = Overview::default();
    while let Some(row) = rows.try_next().await? {
        let rx = total(row.rx, row.rx_count)?;
        let tx = total(row.tx, row.tx_count)?;
        match (row.node_id, row.minute) {
            (None, Some(t)) => {
                data.points.insert(
                    t,
                    Traffic {
                        rx: rx.value(),
                        tx: tx.value(),
                    },
                );
            }
            (Some(id), None) => {
                let recent: Vec<(i64, Option<u64>, Option<u64>)> =
                    serde_json::from_str(row.recent.as_deref().unwrap_or("[]"))
                        .map_err(|_| DbError::InvalidData)?;
                let recent = recent
                    .into_iter()
                    .map(|(t, rx, tx)| (t, Traffic { rx, tx }))
                    .collect();
                data.nodes.insert(
                    id,
                    Node {
                        pairs: row.pairs,
                        rx,
                        tx,
                        recent,
                    },
                );
            }
            _ => return Err(DbError::InvalidData),
        }
    }
    Ok(data)
}
