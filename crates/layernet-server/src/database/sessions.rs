//! Persistent identities and version-checked node observations.
//! Callers handle authentication, live session ownership and key encryption.
use super::{Database, DbResult, Dialect, Flag, Transaction};
use std::collections::BTreeMap;

#[derive(sqlx::FromRow)]
pub(crate) struct Target {
    #[sqlx(try_from = "Flag")]
    pub observing: bool,
    pub instance_id: String,
    pub et_name: Option<String>,
    pub id: String,
    pub network_id: String,
    pub network_revision: i64,
    pub network_secret: String,
    pub policy: String,
    pub name: String,
    pub ip: String,
    pub cidr: String,
    pub effective_mtu: i64,
    pub revision: i64,
    pub machine_id: Option<String>,
    pub version: Option<String>,
}

#[derive(sqlx::FromRow)]
pub(crate) struct Heartbeat {
    pub node_revision: i64,
    pub network_revision: i64,
    #[sqlx(try_from = "Flag")]
    pub observing: bool,
    pub token_digest: Vec<u8>,
}

impl Database {
    pub async fn heartbeat(&self, id: &str) -> DbResult<Option<Heartbeat>> {
        Ok(sqlx::query_as("SELECT n.revision AS node_revision, w.revision AS network_revision, n.observing, n.token_digest
            FROM nodes n JOIN networks w ON w.id=n.network_id WHERE n.id=$1 AND n.revoked=0")
        .bind(id).fetch_optional(&self.writer).await?)
    }
    pub async fn current_revision(&self, id: &str) -> DbResult<Option<i64>> {
        Ok(
            sqlx::query_scalar("SELECT revision FROM nodes WHERE id=$1 AND revoked=0")
                .bind(id)
                .fetch_optional(&self.writer)
                .await?,
        )
    }
    pub async fn save_observation(
        &self,
        node: &str,
        revision: i64,
        ip: String,
        mtu: u32,
        hostname: &str,
        dynamic: bool,
    ) -> DbResult<bool> {
        // The expression bypasses the SQLite name column's NOCASE collation.
        let stored = sqlx::query(
            "UPDATE nodes SET applied_revision=$1, observed_ip=$2, observed_mtu=$3, observed_name=$4
             WHERE id=$5 AND revision=$1 AND revoked=0 AND (ip=$2 OR $6) AND (name || '')=$4
             AND coalesce(mtu_override,(SELECT mtu FROM networks WHERE id=nodes.network_id))=$3"
        )
        .bind(revision)
        .bind(ip)
        .bind(i64::from(mtu))
        .bind(hostname)
        .bind(node)
        .bind(dynamic)
        .execute(&self.writer)
        .await?;

        Ok(stored.rows_affected() == 1)
    }
}

impl Transaction {
    pub async fn target(&mut self, digest: &[u8]) -> DbResult<Option<Target>> {
        let target = sqlx::query_as::<_, Target>(
            "SELECT n.id,n.observing,coalesce(n.et_instance,n.id) AS instance_id,w.et_name,n.network_id, w.revision AS network_revision, w.network_secret, w.policy, n.name, n.ip, w.cidr,
             coalesce(n.mtu_override,w.mtu) AS effective_mtu, n.revision, n.machine_id, n.version
             FROM nodes n JOIN networks w ON w.id=n.network_id WHERE n.token_digest=$1 AND n.revoked=0",
        )
        .bind(digest)
        .fetch_optional(&mut *self.inner)
        .await?;

        Ok(target)
    }
    pub async fn revoked_nodes(&mut self, net: &str) -> DbResult<Vec<String>> {
        Ok(
            sqlx::query_scalar("SELECT id FROM nodes WHERE network_id=$1 AND revoked=1")
                .bind(net)
                .fetch_all(&mut *self.inner)
                .await?,
        )
    }
    pub async fn addresses(&mut self, net: &str) -> DbResult<BTreeMap<String, String>> {
        Ok(
            sqlx::query_as::<_, (String, String)>("SELECT id,ip FROM nodes WHERE network_id=$1")
                .bind(net)
                .fetch_all(&mut *self.inner)
                .await?
                .into_iter()
                .collect(),
        )
    }
    pub async fn network_secrets(
        &mut self,
    ) -> DbResult<Vec<(String, String, i64, Option<String>)>> {
        Ok(
            sqlx::query_as("SELECT id,network_secret,revision,et_name FROM networks")
                .fetch_all(&mut *self.inner)
                .await?,
        )
    }
    pub async fn network_secret(&mut self, net: &str) -> DbResult<(Option<String>, String)> {
        Ok(
            sqlx::query_as("SELECT et_name,network_secret FROM networks WHERE id=$1")
                .bind(net)
                .fetch_one(&mut *self.inner)
                .await?,
        )
    }
    pub async fn portal_keys(&mut self, net: &str) -> DbResult<Vec<(String, String)>> {
        Ok(
            sqlx::query_as("SELECT portal_id,secret FROM portal_keys WHERE network_id=$1")
                .bind(net)
                .fetch_all(&mut *self.inner)
                .await?,
        )
    }
    pub async fn portal_key(&mut self, net: &str, id: &str) -> DbResult<Option<String>> {
        Ok(sqlx::query_scalar(
            "SELECT secret FROM portal_keys WHERE network_id=$1 AND portal_id=$2",
        )
        .bind(net)
        .bind(id)
        .fetch_optional(&mut *self.inner)
        .await?)
    }
    pub async fn add_portal_key(&mut self, net: &str, id: &str, sealed: &str) -> DbResult<()> {
        sqlx::query("INSERT INTO portal_keys(network_id,portal_id,secret) VALUES($1,$2,$3)")
            .bind(net)
            .bind(id)
            .bind(sealed)
            .execute(&mut *self.inner)
            .await?;
        Ok(())
    }
    pub async fn identity_keys(&mut self, net: &str) -> DbResult<Vec<(String, String)>> {
        Ok(
            sqlx::query_as("SELECT subject,secret FROM identity_keys WHERE network_id=$1")
                .bind(net)
                .fetch_all(&mut *self.inner)
                .await?,
        )
    }
    pub async fn subject_keys(
        &mut self,
        net: &str,
        subjects: &[&String],
    ) -> DbResult<Vec<(String, String)>> {
        let sql = match self.dialect {
            Dialect::Sqlite => {
                "SELECT subject,secret FROM identity_keys WHERE network_id=$1 AND subject IN (SELECT value FROM json_each($2))"
            }
            Dialect::Postgres => {
                "SELECT subject,secret FROM identity_keys WHERE network_id=$1 AND subject IN (SELECT json_array_elements_text($2::json))"
            }
        };
        Ok(sqlx::query_as(sql)
            .bind(net)
            .bind(serde_json::to_string(subjects)?)
            .fetch_all(&mut *self.inner)
            .await?)
    }
    pub async fn add_identity_key(
        &mut self,
        net: &str,
        subject: &str,
        sealed: &str,
    ) -> DbResult<()> {
        sqlx::query("INSERT INTO identity_keys(network_id,subject,secret) VALUES($1,$2,$3)")
            .bind(net)
            .bind(subject)
            .bind(sealed)
            .execute(&mut *self.inner)
            .await?;
        Ok(())
    }
    pub async fn bind_machine(&mut self, id: &str, machine: &str, version: &str) -> DbResult<()> {
        sqlx::query("UPDATE nodes SET machine_id=$1, version=$2 WHERE id=$3")
            .bind(machine)
            .bind(version)
            .bind(id)
            .execute(&mut *self.inner)
            .await?;
        Ok(())
    }
}

impl Database {
    pub async fn link_event(
        &self,
        source: (&str, i64),
        peer: (&str, i64),
        kind: &str,
        message: &str,
        at: i64,
    ) -> DbResult<bool> {
        // Both identities must still be members at the revisions observed.
        let result = sqlx::query(
            "INSERT INTO activity(network_id,node_id,kind,message,at)
                     SELECT a.network_id,a.id,$1,a.name || ' → ' || b.name || ' · ' || $2,$3
                     FROM nodes a JOIN nodes b ON a.network_id=b.network_id
                     WHERE a.id=$4 AND a.revision=$5 AND b.id=$6 AND b.revision=$7
                     AND a.revoked=0 AND b.revoked=0",
        )
        .bind(kind)
        .bind(message)
        .bind(at)
        .bind(source.0)
        .bind(source.1)
        .bind(peer.0)
        .bind(peer.1)
        .execute(&self.writer)
        .await?;
        Ok(result.rows_affected() == 1)
    }
}
