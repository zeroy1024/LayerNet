//! Only opaque IDs cross the API. Web restores create validated copies;
//! only the offline command can switch the database.
use crate::database::Snapshot;
use crate::{
    control::Control,
    error::{ApiError, ApiResult},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::HeaderMap,
    routing::{get, post, put},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path as FilePath, PathBuf},
    sync::atomic::{AtomicI64, Ordering::Relaxed},
};
use tokio::sync::Mutex;
use uuid::Uuid;

mod offline;
pub use offline::restore_offline;

#[derive(Default)]
pub(crate) struct Backups {
    gate: Mutex<()>,
    changed: tokio::sync::Notify,
    retry: AtomicI64,
    start: AtomicI64,
    limit: AtomicI64,
}

impl Backups {
    pub fn age_limit(&self) -> Option<i64> {
        Some(self.limit.load(Relaxed)).filter(|v| *v > 0)
    }
    pub fn started_at(&self) -> Option<i64> {
        Some(self.start.load(Relaxed)).filter(|v| *v > 0)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct BackupPolicy {
    pub revision: i64,
    pub enabled: bool,
    pub interval_hours: i64,
    pub keep_count: i64,
}

#[derive(Serialize)]
pub(crate) struct SnapshotFile {
    id: Uuid,
    pub kind: &'static str,
    automatic: bool,
    pub at: i64,
    bytes: u64,
}

impl SnapshotFile {
    fn filename(&self) -> String {
        format!(
            "{}{}.{}",
            if self.automatic { "auto-" } else { "" },
            self.id,
            self.kind
        )
    }
}

fn local(c: &Control) -> ApiResult<&FilePath> {
    c.db.local_file()
        .ok_or(ApiError::Conflict("PostgreSQL 请使用数据库备份与恢复工具"))
}

async fn update_policy(
    State(c): State<Control>,
    b: crate::api::Body<BackupPolicy>,
) -> ApiResult<Json<BackupPolicy>> {
    local(&c)?;
    let Json(mut policy) = b?;
    if !matches!(policy.interval_hours, 6 | 12 | 24 | 168)
        || !matches!(policy.keep_count, 7 | 14 | 30 | 60)
    {
        return Err("请选择有效的备份间隔和保留数量".into());
    }
    let guard = c
        .backups
        .gate
        .try_lock()
        .map_err(|_| ApiError::Conflict("维护任务执行中，请稍后保存"))?;
    c.db.save_backup_policy(&policy).await?;
    policy.revision += 1;
    c.backups.retry.store(0, Relaxed);
    drop(guard);
    c.backups.changed.notify_one();
    c.auth.record("已更新自动备份策略").await;
    Ok(Json(policy))
}

pub fn router() -> Router<Control> {
    Router::new()
        .route("/api/v1/maintenance", get(maintenance))
        .route("/api/v1/backups", post(backup))
        .route("/api/v1/backups/{backup}/restore", post(restore_copy))
        .route("/api/v1/maintenance/backup-policy", put(update_policy))
        .route("/api/v1/backups/{backup}/download", get(download))
}

pub(crate) fn directory(path: &FilePath) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(".snapshots");
    name.into()
}

fn storage(err: std::io::Error) -> ApiError {
    tracing::warn!("维护目录访问失败: {err}");
    ApiError::Conflict("无法访问备份目录，请检查权限和剩余空间")
}

fn private_dir(path: &FilePath, create: bool) -> ApiResult<bool> {
    if create {
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        if let Err(e) = builder.create(path)
            && e.kind() != std::io::ErrorKind::AlreadyExists
        {
            return Err(storage(e));
        }
    }
    let info = match path.symlink_metadata() {
        Err(e) if !create && e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        other => other.map_err(storage)?,
    };
    if !info.is_dir() {
        return Err("备份路径不是独立目录".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if info.permissions().mode() & 0o077 != 0 {
            return Err("备份目录需要仅对服务账户开放".into());
        }
    }
    Ok(true)
}

pub(crate) fn snapshots(root: &FilePath) -> ApiResult<Vec<SnapshotFile>> {
    if !private_dir(root, false)? {
        return Ok(vec![]);
    }
    let mut rows = vec![];
    for entry in fs::read_dir(root).map_err(storage)? {
        let entry = entry.map_err(storage)?;
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|v| v.to_str()) else {
            continue;
        };
        let (stem, kind) = if let Some(stem) = name.strip_suffix(".backup") {
            (stem, "backup")
        } else if let Some(stem) = name.strip_suffix(".restored") {
            (stem, "restored")
        } else {
            continue;
        };
        let automatic = kind == "backup" && stem.starts_with("auto-");
        let Ok(id) = Uuid::parse_str(stem.strip_prefix("auto-").unwrap_or(stem)) else {
            continue;
        };
        if !entry.file_type().map_err(storage)?.is_file() {
            continue;
        }
        let meta = entry.metadata().map_err(storage)?;
        let at = meta
            .modified()
            .map_err(storage)?
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default();
        let row = SnapshotFile {
            id,
            kind,
            automatic,
            at: at.as_secs() as i64,
            bytes: meta.len(),
        };
        if row.filename() == name {
            rows.push((at, row));
        }
    }
    rows.sort_by_key(|(at, _)| std::cmp::Reverse(*at));
    Ok(rows.into_iter().map(|(_, v)| v).collect())
}

async fn maintenance(State(c): State<Control>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    let bytes = c.db.size_bytes().await?;
    let (root, files, readable) = if let Some(path) = c.db.local_file() {
        let root = directory(path);
        match snapshots(&root) {
            Ok(files) => (root, files, true),
            Err(_) => (root, vec![], false),
        }
    } else {
        (PathBuf::new(), vec![], true)
    };
    let schedule = if c.db.is_sqlite() {
        let (policy, start) = c.db.backup_policy().await?;
        let last = last_success(&files);
        let retry = c.backups.retry.load(Relaxed);
        let next = next_run(&policy, start, last, retry).filter(|_| readable);
        Some(
            json!({"readable":readable,"policy":policy,"last_at":last,"next_at":next,"retry_at":(retry>0).then_some(retry)}),
        )
    } else {
        None
    };
    let admin = c.auth.diagnostics(&headers).await;
    Ok(Json(
        json!({"sqlite":c.db.is_sqlite(),"bytes":bytes,"directory":root,"files":files,"schedule":schedule,"admin":admin}),
    ))
}

async fn inspect(path: &FilePath) -> ApiResult<()> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let mut db = Snapshot::open(path).await?;
    if !db.intact().await? {
        return Err("快照完整性校验失败".into());
    }
    let mode = db.mode().await?;
    if mode != "managed" {
        return Err("快照运行模式不匹配".into());
    }
    let rows = db.networks().await?;
    for (id, secret, et_name) in &rows {
        if crate::auth::looks_like_legacy_cipher(secret) {
            return Err(ApiError::Invalid(
                "快照包含旧版加密存储的网络密钥，当前版本不支持",
            ));
        }
        if secret.is_empty() {
            return Err("快照中的网络密钥为空".into());
        }
        let name = if let Some(name) = et_name {
            if crate::auth::looks_like_legacy_cipher(name) {
                return Err(ApiError::Invalid(
                    "快照包含旧版加密存储的网络身份，当前版本不支持",
                ));
            }
            if name.is_empty() {
                return Err("快照中的 ET 网络名为空".into());
            }
            name.clone()
        } else {
            format!("ln-{id}")
        };
        let mut snap = db.blueprint(id).await?;
        // Simulate startup without mutating the backup or its restored copy.
        crate::plan::upgrade_managed(&mut snap.policy);
        snap.upgrade_firewall()?;
        snap.validate()?;
        snap.check_derp_identity(&name, secret)?;
    }
    for (_, _, key) in db.portal_keys().await? {
        if crate::auth::looks_like_legacy_cipher(&key) {
            return Err(ApiError::Invalid(
                "快照包含旧版加密存储的 VPN 入口密钥，当前版本不支持",
            ));
        }
        if STANDARD.decode(&key).ok().is_none_or(|b| b.len() != 32) {
            return Err("快照中的 VPN 入口密钥长度错误".into());
        }
    }
    for (_, _, key) in db.identity_keys().await? {
        if crate::auth::looks_like_legacy_cipher(&key) {
            return Err(ApiError::Invalid(
                "快照包含旧版加密存储的 ET 节点身份密钥，当前版本不支持",
            ));
        }
        if STANDARD.decode(&key).ok().is_none_or(|b| b.len() != 32) {
            return Err("快照中的 ET 节点身份密钥长度错误".into());
        }
    }

    db.close().await?;
    Ok(())
}

// Only remove the unique temporary file that this request created. An
// interrupted or failed copy must never appear in the operator's file list.
struct PartialSnapshot(PathBuf);
impl Drop for PartialSnapshot {
    fn drop(&mut self) {
        if let Err(error) = fs::remove_file(&self.0)
            && error.kind() != std::io::ErrorKind::NotFound
        {
            tracing::warn!("未能回收临时快照: {error}");
        }
    }
}

async fn snapshot(
    c: &Control,
    path: &FilePath,
    source: Option<Uuid>,
    automatic_keep: Option<usize>,
) -> ApiResult<Json<Value>> {
    let root = directory(path);
    private_dir(&root, true)?;
    let id = Uuid::new_v4();
    let work = root.join(format!("{id}.partial"));
    let mut options = fs::OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut destination = options.open(&work).map_err(storage)?;
    let _partial = PartialSnapshot(work.clone());
    let kind = if let Some(original) = source {
        let input = backup_path(&root, original)?;
        inspect(&input).await?;
        // Copy a closed backup, never the active WAL database.
        tokio::task::spawn_blocking(move || {
            std::io::copy(&mut fs::File::open(input)?, &mut destination)?;
            destination.sync_all()
        })
        .await
        .map_err(|_| ApiError::Database)?
        .map_err(storage)?;
        "restored"
    } else {
        let dest = work.to_str().ok_or(ApiError::Invalid("备份目录编码无效"))?;
        drop(destination);
        c.db.vacuum_into(dest).await?;
        "backup"
    };
    inspect(&work).await?;
    let automatic = automatic_keep.is_some();
    let prefix = if automatic { "auto-" } else { "" };
    let output = root.join(format!("{prefix}{id}.{kind}"));
    fs::File::open(&work)
        .and_then(|file| file.sync_all())
        .map_err(storage)?;
    fs::hard_link(&work, &output).map_err(storage)?;
    #[cfg(unix)]
    fs::File::open(&root)
        .and_then(|dir| dir.sync_all())
        .map_err(storage)?;
    prune_snapshots(&root, kind, automatic, id, automatic_keep.unwrap_or(30));
    Ok(Json(json!({"id":id.to_string()})))
}

// Never let scheduled rotation displace manual backups or restored copies.
fn prune_snapshots(root: &FilePath, kind: &str, automatic: bool, keep: Uuid, count: usize) {
    let Ok(files) = snapshots(root) else { return };
    for file in files
        .into_iter()
        .filter(|f| f.id != keep && f.kind == kind && f.automatic == automatic)
        .skip(count - 1)
    {
        // Older installations may have promoted a restored copy in place.
        if root
            .join(format!("{}.lock", file.filename()))
            .try_exists()
            .unwrap_or(true)
        {
            continue;
        }
        let path = root.join(file.filename());
        if check_sidecars(&path).is_err() {
            continue;
        }
        if let Err(err) = fs::remove_file(path)
            && err.kind() != std::io::ErrorKind::NotFound
        {
            tracing::warn!("未能轮换旧快照: {err}");
        }
    }
}

fn ensure_standalone(path: &FilePath) -> ApiResult<()> {
    if !path.symlink_metadata().is_ok_and(|meta| meta.is_file()) {
        return Err("未找到独立快照文件".into());
    }
    check_sidecars(path)
}
fn check_sidecars(path: &FilePath) -> ApiResult<()> {
    for suffix in ["-wal", "-shm", "-journal"] {
        let mut sidecar = path.as_os_str().to_owned();
        sidecar.push(suffix);
        match fs::symlink_metadata(sidecar) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            _ => return Err("请使用已关闭且无附属日志的独立数据库文件".into()),
        }
    }
    Ok(())
}

fn backup_path(root: &FilePath, id: Uuid) -> ApiResult<PathBuf> {
    private_dir(root, false)?;
    let mut path = root.join(format!("{id}.backup"));
    if !path.try_exists().map_err(storage)? {
        path = root.join(format!("auto-{id}.backup"))
    }
    ensure_standalone(&path)?;
    Ok(path)
}

fn last_success(files: &[SnapshotFile]) -> Option<i64> {
    files.iter().find(|f| f.kind == "backup").map(|f| f.at)
}

fn next_run(policy: &BackupPolicy, start: i64, last: Option<i64>, retry: i64) -> Option<i64> {
    policy
        .enabled
        .then(|| (last.unwrap_or(start) + policy.interval_hours * 3600).max(retry))
}

async fn record(c: &Control, ok: bool, automatic: bool) {
    c.monitor.backup(ok);
    if ok {
        c.backups.retry.store(0, Relaxed);
    } else if automatic {
        c.backups.retry.store(crate::control::now() + 1800, Relaxed);
    }
    c.auth
        .record(match (automatic, ok) {
            (true, true) => "已完成并校验自动备份",
            (true, false) => "自动备份失败，30 分钟后重试",
            (false, true) => "已创建并校验数据库备份",
            (false, false) => "创建数据库备份失败",
        })
        .await;
}

async fn scheduled_backup(c: &Control) -> ApiResult<bool> {
    let (policy, start) = c.db.backup_policy().await?;
    c.backups.start.store(start, Relaxed);
    c.backups.limit.store(
        if policy.enabled {
            policy.interval_hours * 3600 + 7200
        } else {
            0
        },
        Relaxed,
    );
    let now = crate::control::now();
    if !policy.enabled {
        return Ok(false);
    }
    let path = local(c)?;
    let files = snapshots(&directory(path))?;
    if next_run(&policy, start, last_success(&files), 0).is_some_and(|at| at <= now) {
        let _ = snapshot(c, path, None, Some(policy.keep_count as usize)).await?;
        return Ok(true);
    }
    Ok(false)
}

pub async fn schedule(c: Control) {
    loop {
        let guard = c.backups.gate.lock().await;
        if crate::control::now() >= c.backups.retry.load(Relaxed) {
            match scheduled_backup(&c).await {
                Ok(false) => {}
                Ok(true) => record(&c, true, true).await,
                Err(error) => {
                    tracing::warn!(?error, "自动备份失败");
                    record(&c, false, true).await;
                }
            }
        }
        drop(guard);
        tokio::select! {
            _=c.backups.changed.notified()=>{},
            _=tokio::time::sleep(std::time::Duration::from_secs(60))=>{},
        }
    }
}

async fn run(c: Control, source: Option<Uuid>) -> ApiResult<Json<Value>> {
    // Keep the gate until the full maintenance operation completes, even on HTTP disconnect.
    tokio::spawn(async move {
        let _guard = c
            .backups
            .gate
            .try_lock()
            .map_err(|_| ApiError::Conflict("另一项维护任务正在执行"))?;
        let result = snapshot(&c, local(&c)?, source, None).await;
        if source.is_some() {
            c.auth
                .record(if result.is_ok() {
                    "已校验并生成恢复副本"
                } else {
                    "生成恢复副本失败"
                })
                .await;
        } else {
            record(&c, result.is_ok(), false).await;
        }
        result
    })
    .await
    .map_err(|_| ApiError::Database)?
}
async fn backup(State(c): State<Control>) -> ApiResult<Json<Value>> {
    run(c, None).await
}
async fn restore_copy(State(c): State<Control>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    run(c, Some(parse_id(&id)?)).await
}
fn parse_id(id: &str) -> ApiResult<Uuid> {
    Uuid::parse_str(id).map_err(|_| ApiError::Invalid("无效的备份标识"))
}

async fn download(
    State(c): State<Control>,
    Path(id): Path<String>,
) -> ApiResult<axum::response::Response> {
    use std::io::Read;
    let guard = c
        .backups
        .gate
        .try_lock()
        .map_err(|_| ApiError::Conflict("另一项维护任务正在执行"))?;
    let id = parse_id(&id)?;
    let path = backup_path(&directory(local(&c)?), id)?;
    inspect(&path).await?;
    let filename = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or(ApiError::Database)?;
    let mut input = fs::File::open(&path).map_err(storage)?;
    let bytes = input.metadata().map_err(storage)?.len();
    drop(guard);
    let (tx, rx) = tokio::sync::mpsc::channel(4);
    tokio::task::spawn_blocking(move || {
        let mut chunk = [0; 65536];
        loop {
            match input.read(&mut chunk) {
                Ok(0) => break,
                Ok(n) => {
                    if tx.blocking_send(Ok(chunk[..n].to_vec())).is_err() {
                        break;
                    }
                }
                Err(e) => {
                    let _ = tx.blocking_send(Err(e));
                    break;
                }
            }
        }
    });
    c.auth.record("已请求下载数据库备份").await;
    axum::response::Response::builder()
        .header("Content-Type", "application/octet-stream")
        .header("Content-Length", bytes)
        .header(
            "Content-Disposition",
            format!("attachment; filename=\"{filename}\""),
        )
        .body(axum::body::Body::from_stream(
            tokio_stream::wrappers::ReceiverStream::new(rx),
        ))
        .map_err(|_| ApiError::Database)
}
