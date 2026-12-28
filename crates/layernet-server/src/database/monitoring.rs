//! Control-plane metrics and incidents.
use super::{Database, DbResult};
use crate::observability::Point;
#[derive(Clone, Debug, serde::Serialize, sqlx::FromRow)]
pub(crate) struct Incident {
    pub rule: String,
    pub severity: String,
    pub message: String,
    pub started: i64,
    pub ended: Option<i64>,
}

type StoredPoint = (i64, Option<f64>, Option<i64>, Option<i64>);
impl Database {
    pub async fn control_points(&self, start: i64, end: i64) -> DbResult<Vec<Point>> {
        let rows: Vec<StoredPoint> = sqlx::query_as(
            "SELECT at,cpu,rss,p95 FROM control_samples WHERE at>=$1 AND at<=$2 ORDER BY at",
        )
        .bind(start)
        .bind(end)
        .fetch_all(&self.reader)
        .await?;
        Ok(rows
            .into_iter()
            .map(|(at, cpu, rss, p95)| Point {
                at,
                cpu,
                rss: rss.map(|n| n as u64),
                p95: p95.map(|n| n as u64),
            })
            .collect())
    }
    pub async fn write_point(&self, p: &Point) -> DbResult<()> {
        sqlx::query(
            "INSERT INTO control_samples(at,cpu,rss,p95) VALUES($1,$2,$3,$4)
        ON CONFLICT(at) DO UPDATE SET cpu=excluded.cpu,rss=excluded.rss,p95=excluded.p95",
        )
        .bind(p.at / 60 * 60)
        .bind(p.cpu)
        .bind(p.rss.map(|v| v as i64))
        .bind(p.p95.map(|v| v as i64))
        .execute(&self.writer)
        .await?;
        Ok(())
    }
    pub async fn monitor_members(&self) -> DbResult<Vec<(String, i64, bool)>> {
        let rows: Vec<(String, i64, i64)> =
            sqlx::query_as("SELECT id,revision,observing FROM nodes WHERE revoked=0")
                .fetch_all(&self.writer)
                .await?;
        Ok(rows
            .into_iter()
            .map(|(id, rev, obs)| (id, rev, obs != 0))
            .collect())
    }
    pub async fn open_incidents(&self) -> DbResult<Vec<Incident>> {
        Ok(sqlx::query_as(
            "SELECT rule,severity,message,started,ended FROM control_incidents WHERE ended IS NULL",
        )
        .fetch_all(&self.writer)
        .await?)
    }
    pub async fn save_incident(&self, r: &Incident) -> DbResult<()> {
        sqlx::query("INSERT INTO control_incidents(rule,severity,message,started,ended) VALUES($1,$2,$3,$4,$5) ON CONFLICT(rule,started) DO UPDATE SET ended=excluded.ended")
                .bind(&r.rule).bind(&r.severity).bind(&r.message).bind(r.started).bind(r.ended).execute(&self.writer).await?;
        Ok(())
    }
    pub async fn recent_incidents(&self) -> DbResult<Vec<Incident>> {
        Ok(sqlx::query_as("SELECT rule,severity,message,started,ended FROM control_incidents ORDER BY ended IS NULL DESC,coalesce(ended,started) DESC LIMIT 300").fetch_all(&self.reader).await?)
    }
}
