//! One row per direction and interval, and one activity row per confirmed incident.
use super::{Database, DbError, DbResult, Dialect};
use crate::runtime::quality::{
    Event,
    history::{Bucket, MAX_OPEN, PathKey, Point},
};
use serde_json::json;

impl Database {
    pub async fn resume_link_buckets(&self, at: i64) -> DbResult<Vec<Bucket>> {
        let mut buckets = Vec::new();
        for span in [60_i64, 300] {
            let rows: Vec<(String, String, String, String)> = sqlx::query_as(
                "SELECT a.network_id,s.source_id,s.target_id,s.payload FROM link_samples s
                 JOIN nodes a ON a.id=s.source_id JOIN nodes b ON b.id=s.target_id
                 WHERE s.span=$1 AND s.at=$2 AND a.network_id=b.network_id LIMIT $3",
            )
            .bind(span)
            .bind(at / span * span)
            .bind((MAX_OPEN - buckets.len()) as i64)
            .fetch_all(&self.reader)
            .await?;
            for (network, source, target, payload) in rows {
                let point = serde_json::from_str(&payload).map_err(|_| DbError::InvalidData)?;
                buckets.push(Bucket {
                    key: PathKey {
                        network,
                        source,
                        target,
                    }
                    .into(),
                    span,
                    point,
                });
            }
        }
        Ok(buckets)
    }
    pub async fn has_link_members(&self, key: &PathKey) -> DbResult<bool> {
        let count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM nodes WHERE network_id=$1 AND id IN ($2,$3)")
                .bind(&key.network)
                .bind(&key.source)
                .bind(&key.target)
                .fetch_one(&self.reader)
                .await?;
        Ok(count == 2)
    }
    pub async fn save_link_event(&self, source: &str, revision: i64, e: &Event) -> DbResult<bool> {
        // A closing observation belongs to the previous interval. In particular
        // a new revision must be able to end, but never re-open, that alert.
        if e.kind != "loss" {
            let n = sqlx::query(
                "UPDATE activity SET kind=$1,at=$2,message=(
                SELECT a.name || ' → ' || b.name || ' · ' || $3
                FROM nodes a JOIN nodes b ON a.network_id=b.network_id WHERE a.id=$4 AND b.id=$5)
                WHERE link_episode=$6 AND kind='loss' AND node_id=$4 AND link_target=$5
                AND EXISTS(SELECT 1 FROM nodes WHERE id=$5 AND network_id=activity.network_id)
                AND EXISTS(SELECT 1 FROM nodes WHERE id=$4 AND network_id=activity.network_id)",
            )
            .bind(e.kind)
            .bind(e.at)
            .bind(&e.text)
            .bind(source)
            .bind(&e.target)
            .bind(e.episode.to_string())
            .execute(&self.writer)
            .await?;
            return Ok(n.rows_affected() != 0);
        }
        let n = sqlx::query(
            "INSERT INTO activity(network_id,node_id,kind,message,at,link_episode,link_target)
            SELECT a.network_id,a.id,'loss',a.name || ' → ' || b.name || ' · ' || $1,$2,$3,b.id
            FROM nodes a JOIN nodes b ON a.network_id=b.network_id
            WHERE a.id=$4 AND a.revision=$5 AND b.id=$6 AND b.revision=$7
              AND a.revoked=0 AND b.revoked=0
            ON CONFLICT(link_episode) DO UPDATE SET message=excluded.message
            WHERE activity.kind='loss'",
        )
        .bind(&e.text)
        .bind(e.at)
        .bind(e.episode.to_string())
        .bind(source)
        .bind(revision)
        .bind(&e.target)
        .bind(e.revision)
        .execute(&self.writer)
        .await?;
        Ok(n.rows_affected() != 0)
    }

    pub async fn open_link_events(
        &self,
        before: i64,
    ) -> DbResult<Vec<(String, String, String, String)>> {
        Ok(sqlx::query_as("SELECT network_id,node_id,link_target,link_episode FROM activity WHERE link_episode IS NOT NULL AND kind='loss' AND at<=$1")
            .bind(before).fetch_all(&self.reader).await?)
    }
    pub async fn interrupt_link(&self, episode: &str, at: i64, why: &str) -> DbResult<bool> {
        let result = sqlx::query(
            "UPDATE activity SET kind='link_ended', at=$1, message=message || ' · ' || $2
            WHERE link_episode=$3 AND kind='loss'",
        )
        .bind(at)
        .bind(why)
        .bind(episode)
        .execute(&self.writer)
        .await?;
        Ok(result.rows_affected() != 0)
    }

    pub async fn save_link_buckets(&self, batch: &[Bucket]) -> DbResult<()> {
        if batch.is_empty() {
            return Ok(());
        }
        // Both references must still be in the observed network. One bounded
        // SQL statement per batch; no database I/O per channel or per poll.
        let rows: Vec<_> = batch
            .iter()
            .map(|row| {
                json!([
                    row.key.network,
                    row.key.source,
                    row.key.target,
                    row.span,
                    row.point.at,
                    row.point
                ])
            })
            .collect();
        let sql=match self.dialect(){
            Dialect::Sqlite=>"INSERT INTO link_samples(source_id,target_id,span,at,payload)
                SELECT a.id,b.id,json_extract(j.value,'$[3]'),json_extract(j.value,'$[4]'),json_extract(j.value,'$[5]')
                FROM json_each($1) j JOIN nodes a ON a.id=json_extract(j.value,'$[1]')
                JOIN nodes b ON b.id=json_extract(j.value,'$[2]')
                WHERE a.network_id=json_extract(j.value,'$[0]') AND b.network_id=a.network_id
                ON CONFLICT(source_id,target_id,span,at) DO UPDATE SET payload=excluded.payload",
            Dialect::Postgres=>"INSERT INTO link_samples(source_id,target_id,span,at,payload)
                SELECT a.id,b.id,(j.value->>3)::integer,(j.value->>4)::bigint,j.value->>5
                FROM jsonb_array_elements($1::text::jsonb) j JOIN nodes a ON a.id=(j.value->>1)
                JOIN nodes b ON b.id=(j.value->>2)
                WHERE a.network_id=(j.value->>0) AND b.network_id=a.network_id
                ON CONFLICT(source_id,target_id,span,at) DO UPDATE SET payload=excluded.payload",
        };
        sqlx::query(sql)
            .bind(serde_json::to_string(&rows)?)
            .execute(&self.writer)
            .await?;
        Ok(())
    }
    pub async fn link_history(
        &self,
        k: &PathKey,
        span: i64,
        start: i64,
        end: i64,
    ) -> DbResult<Vec<Point>> {
        let rows: Vec<String> = sqlx::query_scalar(
            "SELECT payload FROM link_samples s
            JOIN nodes a ON a.id=s.source_id JOIN nodes b ON b.id=s.target_id
            WHERE a.network_id=$1 AND b.network_id=$1 AND source_id=$2 AND target_id=$3
            AND span=$4 AND at BETWEEN $5 AND $6 ORDER BY at",
        )
        .bind(&k.network)
        .bind(&k.source)
        .bind(&k.target)
        .bind(span)
        .bind(start)
        .bind(end)
        .fetch_all(&self.reader)
        .await?;
        rows.into_iter()
            .map(|s| serde_json::from_str(&s).map_err(|_| DbError::InvalidData))
            .collect()
    }
    pub async fn prune_link_history(&self, at: i64) -> DbResult<()> {
        for (span, ttl) in [(60_i64, 86400), (300, 7 * 86400)] {
            sqlx::query("DELETE FROM link_samples WHERE span=$1 AND at<$2")
                .bind(span)
                .bind(at - ttl)
                .execute(&self.writer)
                .await?;
        }
        Ok(())
    }
}
