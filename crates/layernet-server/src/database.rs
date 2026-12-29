//! Application-facing storage. Pools and SQLx transactions stay private.
//! Use Database for independent statements and Transaction for a unit of work.
//! Shared SQL uses numbered parameters ($1, $2, ...) and integer flags on both drivers.
mod inventory;
mod maintenance;
mod monitoring;
mod networks;
mod nodes;
mod samples;
mod sessions;

pub(crate) use inventory::{NetworkRow, NodeRow};
pub(crate) use maintenance::Snapshot;
pub(crate) use monitoring::Incident;
pub(crate) use networks::ImportConflict;
pub(crate) use samples::{Sample, StoredSample};
pub(crate) use sessions::Target;

use anyhow::{Context, Result, ensure};
use sqlx::{AnyPool, any::AnyPoolOptions};
use std::{
    env,
    path::{Path, PathBuf},
};
use url::Url;

// SQLite exposes INTEGER even for boolean expressions through SQLx Any.
#[derive(sqlx::Type)]
#[sqlx(transparent)]
struct Flag(i64);

impl From<Flag> for bool {
    fn from(value: Flag) -> Self {
        value.0 != 0
    }
}

#[derive(Clone)]
pub struct Database {
    writer: AnyPool,
    reader: AnyPool,
    local_file: Option<PathBuf>,
}

#[derive(Clone, Copy)]
enum Dialect {
    Sqlite,
    Postgres,
}

/// Methods on this handle always use the transaction's own connection.
/// A dropped, uncommitted handle is rolled back by SQLx.
pub(crate) struct Transaction {
    inner: sqlx::Transaction<'static, sqlx::Any>,
    dialect: Dialect,
}

impl Database {
    pub async fn gateway_settings(&self) -> DbResult<crate::gateway::GatewaySettings> {
        let (revision, address, enabled, relay_data) =
            sqlx::query_as::<_, (i64, String, i64, i64)>(
                "SELECT revision,address,enabled,relay_data FROM gateway_settings WHERE id=1",
            )
            .fetch_one(&self.reader)
            .await?;
        Ok(crate::gateway::GatewaySettings {
            revision,
            address,
            enabled: enabled != 0,
            relay_data: relay_data != 0,
        })
    }
    pub async fn save_gateway(&self, settings: &crate::gateway::GatewaySettings) -> DbResult<()> {
        let result=sqlx::query("UPDATE gateway_settings SET revision=$1,address=$2,enabled=$3,relay_data=$4 WHERE id=1 AND revision=$5")
            .bind(settings.revision).bind(&settings.address).bind(i64::from(settings.enabled)).bind(i64::from(settings.relay_data)).bind(settings.revision-1).execute(&self.writer).await?;
        if result.rows_affected() != 1 {
            return Err(DbError::ConcurrentWrite);
        }
        Ok(())
    }
    fn dialect(&self) -> Dialect {
        if self.local_file.is_some() {
            Dialect::Sqlite
        } else {
            Dialect::Postgres
        }
    }
    pub fn is_sqlite(&self) -> bool {
        matches!(self.dialect(), Dialect::Sqlite)
    }

    pub async fn begin(&self) -> DbResult<Transaction> {
        Ok(Transaction {
            inner: self.writer.begin().await?,
            dialect: self.dialect(),
        })
    }

    pub async fn close(&self) {
        self.reader.close().await;
        self.writer.close().await;
    }

    #[cfg(test)]
    pub fn test_pool(&self) -> &AnyPool {
        &self.writer
    }

    #[cfg(test)]
    pub async fn memory() -> Self {
        sqlx::any::install_default_drivers();
        let writer = AnyPoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("../../migrations")
            .run(&writer)
            .await
            .unwrap();
        Self {
            reader: writer.clone(),
            writer,
            local_file: Some(":memory:".into()),
        }
    }
}

impl Transaction {
    pub async fn commit(self) -> DbResult<()> {
        Ok(self.inner.commit().await?)
    }
}

pub(crate) type DbResult<T> = std::result::Result<T, DbError>;

#[derive(Debug)]
pub(crate) enum DbError {
    Missing,
    Duplicate,
    ConcurrentWrite,
    InvalidData,
    Storage,
}

impl std::fmt::Display for DbError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "存储操作失败 ({self:?})")
    }
}
impl std::error::Error for DbError {}

impl From<sqlx::Error> for DbError {
    fn from(err: sqlx::Error) -> Self {
        match &err {
            sqlx::Error::RowNotFound => Self::Missing,
            sqlx::Error::Database(db) if db.is_unique_violation() => Self::Duplicate,
            sqlx::Error::Database(db)
                if matches!(db.code().as_deref(), Some("40001" | "40P01")) =>
            {
                Self::ConcurrentWrite
            }
            _ => {
                // Do not log statements, row values or connection strings.
                tracing::error!(code = ?err.as_database_error().and_then(|db| db.code()), "数据库操作失败");
                Self::Storage
            }
        }
    }
}

impl From<serde_json::Error> for DbError {
    fn from(_: serde_json::Error) -> Self {
        Self::InvalidData
    }
}

pub const POSTGRES_FILE: &str = "LAYERNET_POSTGRES_URL_FILE";

pub async fn open() -> Result<Database> {
    if let Some(file) = env::var_os(POSTGRES_FILE) {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            ensure!(
                std::fs::metadata(&file)?.permissions().mode() & 0o077 == 0,
                "PostgreSQL 连接文件需要仅属主可读（chmod 600）"
            );
        }
        let value = std::fs::read_to_string(file).context("读取 PostgreSQL 连接文件失败")?;
        return postgres(value.trim()).await;
    }
    sqlite(sqlite_path()?).await
}

pub(crate) fn sqlite_path() -> Result<PathBuf> {
    ensure!(
        env::var_os(POSTGRES_FILE).is_none(),
        "PostgreSQL 请使用数据库备份与恢复工具"
    );
    let path = env::var_os("LAYERNET_DB")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(".local/managed.db"));
    ensure!(
        !path.to_string_lossy().starts_with("postgres://")
            && !path.to_string_lossy().starts_with("postgresql://"),
        "LAYERNET_DB 只接受 SQLite 文件路径，PostgreSQL 请用 LAYERNET_POSTGRES_URL_FILE"
    );
    Ok(path)
}

// The lock lives beside the DB so an atomic replacement never changes its inode.
pub(crate) fn lock_sqlite(path: &Path) -> Result<std::fs::File> {
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        std::fs::create_dir_all(parent)?;
    }
    let mut name = path.as_os_str().to_owned();
    name.push(".lock");
    let mut options = std::fs::OpenOptions::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let file = options.create(true).append(true).open(name)?;
    file.try_lock()
        .context("数据库正在使用，请先停止 LayerNet 并确认没有其他恢复任务")?;
    Ok(file)
}

pub(crate) async fn postgres(value: &str) -> Result<Database> {
    let mut url = Url::parse(value).context("PostgreSQL 连接格式无效")?;
    ensure!(
        matches!(url.scheme(), "postgres" | "postgresql")
            && url.host().is_some()
            && url.path().len() > 1
            && url.fragment().is_none(),
        "请指定 PostgreSQL 主机和独立数据库"
    );
    if !url
        .query_pairs()
        .any(|(key, _)| matches!(key.as_ref(), "sslmode" | "ssl-mode"))
    {
        url.query_pairs_mut().append_pair("sslmode", "verify-full");
    }
    sqlx::any::install_default_drivers();
    // Read a consistent network and member set across statements. A conflicting
    // revision write aborts the whole transaction and is reported as HTTP 409.
    let db = AnyPoolOptions::new()
        .max_connections(6)
        .after_connect(|conn, _| {
            Box::pin(async move {
                sqlx::query("SET default_transaction_isolation = 'repeatable read'")
                    .execute(conn)
                    .await?;
                Ok(())
            })
        })
        .connect(url.as_str())
        .await
        .context("连接 PostgreSQL 失败")?;
    sqlx::migrate!("../../migrations/postgres").run(&db).await?;
    let sample_reader = AnyPoolOptions::new()
        .max_connections(2)
        .after_connect(|conn, _| {
            Box::pin(async move {
                sqlx::query("SET default_transaction_read_only = on")
                    .execute(conn)
                    .await?;
                Ok(())
            })
        })
        .connect_lazy(url.as_str())?;
    Ok(Database {
        writer: db,
        reader: sample_reader,
        local_file: None,
    })
}

fn sqlite_url(path: &Path) -> Result<String> {
    let absolute = std::fs::canonicalize(path)?;
    let file = Url::from_file_path(absolute).map_err(|_| anyhow::anyhow!("数据库路径无效"))?;
    Ok(format!("sqlite://{}", file.path()))
}

pub async fn sqlite(path: PathBuf) -> Result<Database> {
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        std::fs::create_dir_all(parent)?;
    }
    #[cfg(unix)]
    if let Ok(meta) = std::fs::metadata(&path) {
        use std::os::unix::fs::PermissionsExt;
        ensure!(
            meta.permissions().mode() & 0o077 == 0,
            "数据库文件权限过宽，需要仅属主可读写（chmod 600）"
        );
    }
    let mut options = std::fs::OpenOptions::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.create(true).append(true).open(&path)?;
    sqlx::any::install_default_drivers();
    let url = sqlite_url(&path)?;
    // Address allocation and configuration writes remain serialized on SQLite.
    let db = AnyPoolOptions::new()
        .max_connections(1)
        .after_connect(|conn, _| {
            Box::pin(async move {
                sqlx::query("PRAGMA foreign_keys=ON")
                    .execute(&mut *conn)
                    .await?;
                sqlx::query("PRAGMA journal_mode=WAL").execute(conn).await?;
                Ok(())
            })
        })
        .connect(&url)
        .await?;
    sqlx::migrate!("../../migrations").run(&db).await?;
    let sample_reader = AnyPoolOptions::new()
        .max_connections(2)
        .connect_lazy(&format!("{url}?mode=ro"))?;
    Ok(Database {
        writer: db,
        reader: sample_reader,
        local_file: Some(path),
    })
}
