//! Network configuration, persisted revisions and audit log.
use super::{Database, DbResult, Dialect, Transaction};
use crate::plan::{Blueprint, Member, parse_policy};
use layernet_easytier::policy::Policy;
use sqlx::{Any, AnyConnection, Executor, Row};

#[derive(sqlx::FromRow, serde::Serialize)]
pub(crate) struct Version {
    revision: i64,
    at: i64,
    summary: String,
}
#[derive(sqlx::FromRow, serde::Serialize)]
pub(crate) struct Event {
    id: i64,
    at: i64,
    node_id: Option<String>,
    kind: String,
    message: String,
}

pub(super) async fn blueprint(conn: &mut AnyConnection, net: &str) -> DbResult<(i64, Blueprint)> {
    let (rev, name, cidr, mtu, policy): (i64, String, String, i64, String) =
        sqlx::query_as("SELECT revision,name,cidr,mtu,policy FROM networks WHERE id=$1")
            .bind(net)
            .fetch_one(&mut *conn)
            .await?;
    let nodes =
        sqlx::query("SELECT id,name,ip,mtu_override FROM nodes WHERE network_id=$1 ORDER BY rowid")
            .bind(net)
            .try_map(|r: sqlx::any::AnyRow| {
                Ok(Member {
                    id: r.try_get("id")?,
                    name: r.try_get("name")?,
                    ip: r.try_get("ip")?,
                    mtu_override: r.try_get("mtu_override")?,
                })
            })
            .fetch_all(conn)
            .await?;
    Ok((
        rev,
        Blueprint {
            name,
            cidr,
            mtu,
            nodes,
            policy: parse_policy(&policy)?,
        },
    ))
}

async fn name_conflict<'e>(
    db: impl Executor<'e, Database = Any>,
    net: &str,
    name: &str,
) -> DbResult<bool> {
    Ok(sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM networks WHERE lower(name)=$1 AND id<>$2",
    )
    .bind(name.to_ascii_lowercase())
    .bind(net)
    .fetch_one(db)
    .await?
        != 0)
}

async fn event<'e>(
    db: impl Executor<'e, Database = Any>,
    net: &str,
    node: Option<&str>,
    kind: &str,
    message: &str,
) -> DbResult<()> {
    sqlx::query("INSERT INTO activity(network_id,node_id,kind,message) VALUES($1,$2,$3,$4)")
        .bind(net)
        .bind(node)
        .bind(kind)
        .bind(message)
        .execute(db)
        .await?;
    Ok(())
}

impl Database {
    pub async fn network_exists(&self, net: &str) -> DbResult<bool> {
        Ok(
            sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM networks WHERE id=$1")
                .bind(net)
                .fetch_one(&self.writer)
                .await?
                != 0,
        )
    }
    pub async fn name_conflict(&self, net: &str, name: &str) -> DbResult<bool> {
        name_conflict(&self.writer, net, name).await
    }
    pub async fn import_conflicts(&self, draft: &Blueprint) -> DbResult<Option<ImportConflict>> {
        let mut conn = self.writer.acquire().await?;
        let exists: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM networks WHERE lower(name)=$1")
            .bind(draft.name.to_ascii_lowercase())
            .fetch_one(&mut *conn)
            .await?;
        if exists != 0 {
            return Ok(Some(ImportConflict::Name));
        }
        let ids = draft.nodes.iter().map(|n| &n.id).collect::<Vec<_>>();
        let sql = match self.dialect() {
            Dialect::Sqlite => {
                "SELECT COUNT(*) FROM nodes WHERE id IN (SELECT value FROM json_each($1))"
            }
            Dialect::Postgres => {
                "SELECT COUNT(*) FROM nodes WHERE id IN (SELECT json_array_elements_text($1::json))"
            }
        };
        let exists: i64 = sqlx::query_scalar(sql)
            .bind(serde_json::to_string(&ids)?)
            .fetch_one(&mut *conn)
            .await?;
        Ok((exists != 0).then_some(ImportConflict::Node))
    }
    pub async fn versions(&self, net: &str) -> DbResult<Vec<Version>> {
        Ok(sqlx::query_as("SELECT revision,at,summary FROM revisions WHERE network_id=$1 ORDER BY revision DESC LIMIT 200")
            .bind(net).fetch_all(&self.writer).await?)
    }
    pub async fn saved_version(&self, net: &str, rev: i64) -> DbResult<Blueprint> {
        let text: String = sqlx::query_scalar(
            "SELECT snapshot FROM revisions WHERE network_id=$1 AND revision=$2",
        )
        .bind(net)
        .bind(rev)
        .fetch_one(&self.writer)
        .await?;
        Ok(serde_json::from_str(&text)?)
    }
    pub async fn revision_count(&self) -> DbResult<i64> {
        Ok(sqlx::query_scalar("SELECT COUNT(*) FROM revisions")
            .fetch_one(&self.writer)
            .await?)
    }
    pub async fn events(&self, net: &str) -> DbResult<Vec<Event>> {
        Ok(sqlx::query_as("SELECT id,at,node_id,kind,message FROM activity WHERE network_id=$1 ORDER BY id DESC LIMIT 300")
            .bind(net).fetch_all(&self.writer).await?)
    }
    pub async fn node_event(
        &self,
        net: &str,
        node: &str,
        kind: &str,
        message: &str,
    ) -> DbResult<()> {
        event(&self.writer, net, Some(node), kind, message).await
    }
}

pub(crate) enum ImportConflict {
    Name,
    Node,
}

impl Transaction {
    pub async fn initialize_mode(&mut self) -> DbResult<String> {
        sqlx::query("INSERT INTO controller_mode VALUES(1,'managed') ON CONFLICT(id) DO NOTHING")
            .execute(&mut *self.inner)
            .await?;
        Ok(
            sqlx::query_scalar("SELECT mode FROM controller_mode WHERE id=1")
                .fetch_one(&mut *self.inner)
                .await?,
        )
    }
    pub async fn stage_managed_mode(&mut self) -> DbResult<()> {
        sqlx::query("INSERT INTO controller_mode(id,mode) VALUES(1,'managed')")
            .execute(&mut *self.inner)
            .await?;
        Ok(())
    }
    pub async fn blueprint(&mut self, net: &str) -> DbResult<(i64, Blueprint)> {
        blueprint(&mut self.inner, net).await
    }
    pub async fn name_conflict(&mut self, net: &str, name: &str) -> DbResult<bool> {
        name_conflict(&mut *self.inner, net, name).await
    }
    pub async fn revision(&mut self, net: &str) -> DbResult<i64> {
        Ok(
            sqlx::query_scalar("SELECT revision FROM networks WHERE id=$1")
                .bind(net)
                .fetch_one(&mut *self.inner)
                .await?,
        )
    }
    pub async fn has_version(&mut self, net: &str, rev: i64) -> DbResult<bool> {
        Ok(sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM revisions WHERE network_id=$1 AND revision=$2",
        )
        .bind(net)
        .bind(rev)
        .fetch_one(&mut *self.inner)
        .await?
            != 0)
    }
    pub async fn event(
        &mut self,
        net: &str,
        node: Option<&str>,
        kind: &str,
        message: &str,
    ) -> DbResult<()> {
        event(&mut *self.inner, net, node, kind, message).await
    }
    pub async fn record(&mut self, net: &str, summary: &str) -> DbResult<()> {
        let (rev, snapshot) = self.blueprint(net).await?;
        sqlx::query(
            "INSERT INTO revisions(network_id,revision,summary,snapshot) VALUES($1,$2,$3,$4)",
        )
        .bind(net)
        .bind(rev)
        .bind(summary)
        .bind(serde_json::to_string(&snapshot)?)
        .execute(&mut *self.inner)
        .await?;
        self.event(net, None, "change", &format!("v{rev} · {summary}"))
            .await
    }
    pub async fn insert_network(
        &mut self,
        net: &str,
        draft: &Blueprint,
        secret: &str,
        et_name: Option<&str>,
    ) -> DbResult<()> {
        sqlx::query("INSERT INTO networks(id,name,cidr,mtu,network_secret,policy,et_name) VALUES($1,$2,$3,$4,$5,$6,$7)")
            .bind(net).bind(&draft.name).bind(&draft.cidr).bind(draft.mtu).bind(secret)
            .bind(serde_json::to_string(&draft.policy)?).bind(et_name).execute(&mut *self.inner).await?;
        Ok(())
    }
    pub async fn delete_network(&mut self, net: &str) -> DbResult<()> {
        sqlx::query("DELETE FROM networks WHERE id=$1")
            .bind(net)
            .execute(&mut *self.inner)
            .await?;
        Ok(())
    }
    pub async fn bump_network(&mut self, net: &str) -> DbResult<()> {
        sqlx::query("UPDATE networks SET revision=revision+1 WHERE id=$1")
            .bind(net)
            .execute(&mut *self.inner)
            .await?;
        Ok(())
    }
    pub async fn save_policy(&mut self, net: &str, policy: &Policy) -> DbResult<()> {
        sqlx::query("UPDATE networks SET revision=revision+1,policy=$1 WHERE id=$2")
            .bind(serde_json::to_string(policy)?)
            .bind(net)
            .execute(&mut *self.inner)
            .await?;
        Ok(())
    }
    pub async fn update_network(&mut self, net: &str, next: &Blueprint) -> DbResult<()> {
        sqlx::query(
            "UPDATE networks SET revision=revision+1,name=$1,cidr=$2,mtu=$3,policy=$4 WHERE id=$5",
        )
        .bind(&next.name)
        .bind(&next.cidr)
        .bind(next.mtu)
        .bind(serde_json::to_string(&next.policy)?)
        .bind(net)
        .execute(&mut *self.inner)
        .await?;
        Ok(())
    }
}
