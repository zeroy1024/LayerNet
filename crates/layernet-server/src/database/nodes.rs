//! Node lifecycle mutations always run inside the caller's network transaction.
use super::{DbResult, Dialect, Flag, Transaction};
use crate::domain::Member;

#[derive(sqlx::FromRow)]
pub(crate) struct NodeStatus {
    pub network_revision: i64,
    pub node_revision: i64,
    pub name: String,
    pub et_instance: Option<String>,
    #[sqlx(try_from = "Flag")]
    pub observing: bool,
}

impl Transaction {
    pub async fn insert_member(
        &mut self,
        net: &str,
        n: &Member,
        digest: &[u8],
        staged_instance: Option<&str>,
    ) -> DbResult<()> {
        sqlx::query("INSERT INTO nodes(id,network_id,name,ip,mtu_override,token_digest,et_instance,observing)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8)")
        .bind(&n.id).bind(net).bind(&n.name).bind(&n.ip).bind(n.mtu_override)
        .bind(digest).bind(staged_instance).bind(i64::from(staged_instance.is_some())).execute(&mut *self.inner).await?;
        Ok(())
    }

    pub async fn node_revision(&mut self, net: &str, id: &str) -> DbResult<i64> {
        Ok(
            sqlx::query_scalar("SELECT revision FROM nodes WHERE id=$1 AND network_id=$2")
                .bind(id)
                .bind(net)
                .fetch_one(&mut *self.inner)
                .await?,
        )
    }
    pub async fn node_status(&mut self, net: &str, id: &str) -> DbResult<NodeStatus> {
        Ok(sqlx::query_as(
            "SELECT w.revision AS network_revision, n.revision AS node_revision, n.name, n.et_instance, n.observing
             FROM nodes n JOIN networks w ON n.network_id=w.id
             WHERE n.network_id=$1 AND n.id=$2",
        )
        .bind(net)
        .bind(id)
        .fetch_one(&mut *self.inner)
        .await?)
    }
    pub async fn activate(&mut self, net: &str, id: &str) -> DbResult<()> {
        sqlx::query(
            "UPDATE nodes SET observing=0,revision=revision+1 WHERE id=$1 AND network_id=$2",
        )
        .bind(id)
        .bind(net)
        .execute(&mut *self.inner)
        .await?;
        self.bump_network(net).await
    }
    pub async fn retry_node(&mut self, net: &str, id: &str) -> DbResult<()> {
        sqlx::query("UPDATE nodes SET revision=revision+1 WHERE id=$1 AND network_id=$2")
            .bind(id)
            .bind(net)
            .execute(&mut *self.inner)
            .await?;
        self.bump_network(net).await
    }

    pub async fn revoke_node(&mut self, net: &str, id: &str, digest: &[u8]) -> DbResult<bool> {
        Ok(sqlx::query(
            "UPDATE nodes SET revoked=1,token_digest=$1,applied_revision=NULL,revision=revision+1
            WHERE id=$2 AND network_id=$3 AND revoked=0",
        )
        .bind(digest)
        .bind(id)
        .bind(net)
        .execute(&mut *self.inner)
        .await?
        .rows_affected()
            == 1)
    }
    pub async fn rotate_node(&mut self, net: &str, id: &str, digest: &[u8]) -> DbResult<()> {
        sqlx::query("UPDATE nodes SET revoked=0,token_digest=$1,machine_id=NULL,version=NULL,applied_revision=NULL,
            observed_ip=NULL,observed_mtu=NULL,observed_name=NULL,revision=revision+1 WHERE id=$2 AND network_id=$3")
            .bind(digest).bind(id).bind(net).execute(&mut *self.inner).await?;
        Ok(())
    }
    pub async fn delete_node(&mut self, net: &str, id: &str) -> DbResult<()> {
        sqlx::query("DELETE FROM nodes WHERE id=$1 AND network_id=$2")
            .bind(id)
            .bind(net)
            .execute(&mut *self.inner)
            .await?;
        Ok(())
    }
    pub async fn remember_grant_owner(
        &mut self,
        net: &str,
        id: &str,
        public: &str,
    ) -> DbResult<()> {
        // A second rotation before the member reconnects must keep the original owner.
        sqlx::query("UPDATE nodes SET retired_grant_public=$1 WHERE network_id=$2 AND id=$3 AND retired_grant_public IS NULL")
            .bind(public)
            .bind(net)
            .bind(id)
            .execute(&mut *self.inner)
            .await?;
        Ok(())
    }
    pub async fn forget_node_keys(&mut self, net: &str, id: &str) -> DbResult<()> {
        sqlx::query("DELETE FROM identity_keys WHERE network_id=$1 AND subject IN ($2,$3)")
            .bind(net)
            .bind(format!("node/{id}"))
            .bind(format!("grant/{id}"))
            .execute(&mut *self.inner)
            .await?;
        Ok(())
    }
    pub async fn forget_member_key(&mut self, net: &str, id: &str) -> DbResult<()> {
        sqlx::query("DELETE FROM identity_keys WHERE network_id=$1 AND subject=$2")
            .bind(net)
            .bind(format!("node/{id}"))
            .execute(&mut *self.inner)
            .await?;
        Ok(())
    }
    pub async fn other_active_nodes(&mut self, net: &str, id: &str) -> DbResult<Vec<String>> {
        Ok(
            sqlx::query_scalar("SELECT id FROM nodes WHERE network_id=$1 AND revoked=0 AND id<>$2")
                .bind(net)
                .bind(id)
                .fetch_all(&mut *self.inner)
                .await?,
        )
    }
    pub async fn has_managed_nodes(&mut self, net: &str) -> DbResult<bool> {
        Ok(sqlx::query_scalar::<_, i64>(
            "SELECT 1 FROM nodes WHERE network_id=$1 AND observing=0 AND revoked=0 LIMIT 1",
        )
        .bind(net)
        .fetch_optional(&mut *self.inner)
        .await?
        .is_some())
    }
    pub async fn bump_nodes(&mut self, net: &str, ids: &[String]) -> DbResult<()> {
        let sql = match self.dialect {
            Dialect::Sqlite => {
                "UPDATE nodes SET revision=revision+1 WHERE network_id=$1 AND id IN (SELECT value FROM json_each($2))"
            }
            Dialect::Postgres => {
                "UPDATE nodes SET revision=revision+1 WHERE network_id=$1 AND id IN (SELECT json_array_elements_text($2::json))"
            }
        };
        sqlx::query(sql)
            .bind(net)
            .bind(serde_json::to_string(ids)?)
            .execute(&mut *self.inner)
            .await?;
        Ok(())
    }
    // Vacate every changing name/address before applying a batch of swaps.
    pub async fn vacate_member(&mut self, net: &str, id: &str) -> DbResult<()> {
        sqlx::query("UPDATE nodes SET name=$1, ip=$2 WHERE id=$3 AND network_id=$4")
            .bind(format!("~{id}"))
            .bind(format!("~{id}"))
            .bind(id)
            .bind(net)
            .execute(&mut *self.inner)
            .await?;
        Ok(())
    }
    pub async fn save_inheritance(&mut self, net: &str, n: &Member) -> DbResult<()> {
        sqlx::query("UPDATE nodes SET mtu_override=$1,ip=$2,name=$3 WHERE id=$4 AND network_id=$5")
            .bind(n.mtu_override)
            .bind(&n.ip)
            .bind(&n.name)
            .bind(&n.id)
            .bind(net)
            .execute(&mut *self.inner)
            .await?;
        Ok(())
    }
    pub async fn publish_member(&mut self, net: &str, n: &Member) -> DbResult<i64> {
        Ok(sqlx::query_scalar("UPDATE nodes SET name=$1,ip=$2,mtu_override=$3,revision=revision+1 WHERE id=$4 AND network_id=$5 RETURNING revision")
            .bind(&n.name).bind(&n.ip).bind(n.mtu_override).bind(&n.id).bind(net).fetch_one(&mut *self.inner).await?)
    }
}
