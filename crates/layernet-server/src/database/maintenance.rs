//! Retention and local SQLite backups. No filesystem publication or authentication here.
use super::{Database, DbError, DbResult, Dialect, networks, sqlite_url};
use crate::plan::Blueprint;
use sqlx::{AnyConnection, Connection};
use std::path::Path;

impl Database {
    pub async fn backup_policy(&self) -> DbResult<(crate::maintenance::BackupPolicy, i64)> {
        let (revision,enabled,interval_hours,keep_count,start) =
            sqlx::query_as::<_,(i64,i64,i64,i64,i64)>(
                "SELECT revision,enabled,interval_hours,keep_count,started_at FROM backup_policy WHERE id=1")
                .fetch_one(&self.writer).await?;
        Ok((
            crate::maintenance::BackupPolicy {
                revision,
                enabled: enabled != 0,
                interval_hours,
                keep_count,
            },
            start,
        ))
    }
    pub async fn save_backup_policy(
        &self,
        policy: &crate::maintenance::BackupPolicy,
    ) -> DbResult<()> {
        let result=sqlx::query(
            "UPDATE backup_policy SET enabled=$1, interval_hours=$2, keep_count=$3, revision=revision+1
             WHERE id=1 AND revision=$4")
            .bind(i64::from(policy.enabled)).bind(policy.interval_hours)
            .bind(policy.keep_count).bind(policy.revision).execute(&self.writer).await?;
        if result.rows_affected() != 1 {
            return Err(DbError::ConcurrentWrite);
        }
        Ok(())
    }
    pub fn local_file(&self) -> Option<&Path> {
        self.local_file.as_deref()
    }
    pub async fn size_bytes(&self) -> DbResult<i64> {
        let sql = match self.dialect() {
            Dialect::Sqlite => {
                "SELECT page_size*page_count FROM pragma_page_size(),pragma_page_count()"
            }
            Dialect::Postgres => "SELECT pg_database_size(current_database())",
        };
        Ok(sqlx::query_scalar(sql).fetch_one(&self.writer).await?)
    }
    pub async fn vacuum_into(&self, dest: &str) -> DbResult<()> {
        if self.local_file.is_none() {
            return Err(DbError::Storage);
        }
        // A separate connection keeps the single control pool available for heartbeats.
        let mut db = AnyConnection::connect_with(&self.writer.connect_options()).await?;
        sqlx::query("VACUUM INTO ?")
            .bind(dest)
            .execute(&mut db)
            .await?;
        db.close().await?;
        Ok(())
    }
    pub async fn prune_monitor(&self, samples: i64, incidents: i64) -> DbResult<()> {
        sqlx::query("DELETE FROM control_samples WHERE at<$1")
            .bind(samples)
            .execute(&self.writer)
            .await?;
        sqlx::query("DELETE FROM control_incidents WHERE ended<$1")
            .bind(incidents)
            .execute(&self.writer)
            .await?;
        Ok(())
    }
    pub async fn prune_samples(&self, before: i64) -> DbResult<()> {
        sqlx::query("DELETE FROM samples WHERE minute<$1")
            .bind(before)
            .execute(&self.writer)
            .await?;
        Ok(())
    }
    pub async fn prune_activity(&self, before: i64) -> DbResult<()> {
        sqlx::query("DELETE FROM activity WHERE at<$1 AND kind NOT IN ('change','audit')")
            .bind(before)
            .execute(&self.writer)
            .await?;
        Ok(())
    }
    pub async fn prune_audit(&self, before: i64) -> DbResult<()> {
        sqlx::query("DELETE FROM activity WHERE at<$1 AND (kind IN ('change','audit') OR NOT EXISTS(SELECT 1 FROM networks w WHERE w.id=activity.network_id))").bind(before).execute(&self.writer).await?;
        Ok(())
    }
    pub async fn prune_revisions(&self) -> DbResult<()> {
        sqlx::query("DELETE FROM revisions WHERE (network_id, revision) IN (
                    SELECT r.network_id, r.revision FROM revisions r
                    JOIN networks w ON w.id=r.network_id
                    WHERE r.revision <> w.revision AND r.revision < COALESCE(
                        (SELECT r2.revision FROM revisions r2 WHERE r2.network_id=r.network_id ORDER BY r2.revision DESC LIMIT 1 OFFSET 199),
                        -1
                    )
                )").execute(&self.writer).await?;
        Ok(())
    }
}

pub(crate) struct Snapshot(AnyConnection);
impl Snapshot {
    pub async fn open(path: &Path) -> DbResult<Self> {
        let url = sqlite_url(path).map_err(|_| DbError::Storage)?;
        let mut db = AnyConnection::connect(&format!("{url}?mode=ro&immutable=true")).await?;
        sqlx::query("PRAGMA trusted_schema=OFF")
            .execute(&mut db)
            .await?;
        Ok(Self(db))
    }
    pub async fn intact(&mut self) -> DbResult<bool> {
        let result: String = sqlx::query_scalar("PRAGMA integrity_check")
            .fetch_one(&mut self.0)
            .await?;
        Ok(result == "ok"
            && sqlx::query("PRAGMA foreign_key_check")
                .fetch_optional(&mut self.0)
                .await?
                .is_none())
    }
    pub async fn mode(&mut self) -> DbResult<String> {
        let mode: String = sqlx::query_scalar("SELECT mode FROM controller_mode WHERE id=1")
            .fetch_one(&mut self.0)
            .await?;
        Ok(mode)
    }
    pub async fn networks(&mut self) -> DbResult<Vec<(String, String, Option<String>)>> {
        let has_et_name: i64 = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('networks') WHERE name='et_name')",
        )
        .fetch_one(&mut self.0)
        .await?;
        let rows: Vec<(String, String, Option<String>)> = if has_et_name != 0 {
            sqlx::query_as("SELECT id,network_secret,et_name FROM networks")
                .fetch_all(&mut self.0)
                .await?
        } else {
            sqlx::query_as::<_, (String, String)>("SELECT id,network_secret FROM networks")
                .fetch_all(&mut self.0)
                .await?
                .into_iter()
                .map(|(id, secret)| (id, secret, None))
                .collect()
        };
        Ok(rows)
    }
    pub async fn blueprint(&mut self, net: &str) -> DbResult<Blueprint> {
        Ok(networks::blueprint(&mut self.0, net).await?.1)
    }
    async fn has_table(&mut self, name: &str) -> DbResult<bool> {
        Ok(sqlx::query_scalar::<_, i64>(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name=$1)",
        )
        .bind(name)
        .fetch_one(&mut self.0)
        .await?
            != 0)
    }
    pub async fn portal_keys(&mut self) -> DbResult<Vec<(String, String, String)>> {
        if !self.has_table("portal_keys").await? {
            return Ok(Vec::new());
        }
        Ok(
            sqlx::query_as("SELECT network_id,portal_id,secret FROM portal_keys")
                .fetch_all(&mut self.0)
                .await?,
        )
    }
    // A backup taken before migration 0006 has no identity keys to verify.
    pub async fn identity_keys(&mut self) -> DbResult<Vec<(String, String, String)>> {
        if !self.has_table("identity_keys").await? {
            return Ok(Vec::new());
        }
        Ok(
            sqlx::query_as("SELECT network_id,subject,secret FROM identity_keys")
                .fetch_all(&mut self.0)
                .await?,
        )
    }
    pub async fn close(self) -> DbResult<()> {
        Ok(self.0.close().await?)
    }
}
