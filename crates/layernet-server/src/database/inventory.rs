//! Read network metadata and members under one snapshot.
use super::{Database, DbResult, Flag};
#[derive(sqlx::FromRow)]
pub(crate) struct NetworkRow {
    #[sqlx(try_from = "Flag")]
    pub client_dhcp: bool,
    pub id: String,
    pub name: String,
    pub cidr: String,
    pub mtu: i64,
    pub revision: i64,
    #[sqlx(default)]
    pub policy: String,
}
#[derive(sqlx::FromRow)]
pub(crate) struct NodeRow {
    #[sqlx(try_from = "Flag")]
    pub revoked: bool,
    #[sqlx(try_from = "Flag")]
    pub observing: bool,
    pub instance_id: String,
    pub id: String,
    pub network_id: String,
    pub name: String,
    pub ip: String,
    pub mtu_override: Option<i64>,
    pub effective_mtu: i64,
    pub revision: i64,
    pub applied_revision: Option<i64>,
    pub observed_mtu: Option<i64>,
    pub observed_name: Option<String>,
    pub observed_ip: Option<String>,
    pub version: Option<String>,
}

impl Database {
    pub async fn inventory(
        &self,
        network: Option<&str>,
        member: Option<&str>,
    ) -> DbResult<(Vec<NetworkRow>, Vec<NodeRow>)> {
        let mut tx = self.writer.begin().await?;
        let mut networks = sqlx::QueryBuilder::new("SELECT id, name, cidr, mtu, revision, ");
        if network.is_none() {
            networks.push("policy, ");
        }
        networks.push(if self.is_sqlite() {
            "coalesce(json_extract(nullif(policy,''),'$.network_options.client_dhcp'),0) AS client_dhcp FROM networks"
        } else {
            "CASE WHEN (nullif(policy,'')::json #>> '{network_options,client_dhcp}') = 'true' THEN 1 ELSE 0 END AS client_dhcp FROM networks"
        });
        if network.is_some() {
            networks.push(" WHERE id=$1");
        }
        let mut query = networks
            .push(" ORDER BY rowid")
            .build_query_as::<NetworkRow>();
        if let Some(id) = network {
            query = query.bind(id);
        }
        let nets = query.fetch_all(&mut *tx).await?;
        let mut members = sqlx::QueryBuilder::new(
            "SELECT n.id,n.revoked,n.observing,coalesce(n.et_instance,n.id) AS instance_id,n.network_id, n.name, n.ip, n.mtu_override, n.revision,
             n.applied_revision, n.observed_mtu, n.observed_ip, n.observed_name, n.version,
             coalesce(n.mtu_override,w.mtu) AS effective_mtu
             FROM nodes n JOIN networks w ON n.network_id=w.id");
        // DHCP status requires all peers in this network to detect lease collisions.
        let member =
            member.filter(|_| network.is_some() && !nets.first().is_some_and(|n| n.client_dhcp));
        if network.is_some() {
            members.push(" WHERE n.network_id=$1");
            if member.is_some() {
                members.push(" AND n.id=$2");
            }
        }
        let mut query = members
            .push(" ORDER BY n.rowid")
            .build_query_as::<NodeRow>();
        if let Some(id) = network {
            query = query.bind(id);
            if let Some(member) = member {
                query = query.bind(member);
            }
        }
        let nodes = query.fetch_all(&mut *tx).await?;
        tx.commit().await?;

        Ok((nets, nodes))
    }
}
