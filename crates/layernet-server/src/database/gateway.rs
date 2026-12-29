//! The advertised entry has its own revision, independent of network policy.
use super::{Database, DbError, DbResult};
use crate::gateway::GatewaySettings;

impl Database {
    pub async fn gateway_settings(&self) -> DbResult<GatewaySettings> {
        let (revision, address, enabled, relay_data) =
            sqlx::query_as::<_, (i64, String, i64, i64)>(
                "SELECT revision,address,enabled,relay_data FROM gateway_settings WHERE id=1",
            )
            .fetch_one(&self.reader)
            .await?;
        Ok(GatewaySettings {
            revision,
            address,
            enabled: enabled != 0,
            relay_data: relay_data != 0,
        })
    }
    pub async fn save_gateway(&self, settings: &GatewaySettings) -> DbResult<()> {
        let result=sqlx::query("UPDATE gateway_settings SET revision=$1,address=$2,enabled=$3,relay_data=$4 WHERE id=1 AND revision=$5")
            .bind(settings.revision).bind(&settings.address).bind(i64::from(settings.enabled)).bind(i64::from(settings.relay_data)).bind(settings.revision-1).execute(&self.writer).await?;
        if result.rows_affected() != 1 {
            return Err(DbError::ConcurrentWrite);
        }
        Ok(())
    }
}
