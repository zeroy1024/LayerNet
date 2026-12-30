//! Axum binding and response streaming for the backup service.
use super::{BackupPolicy, local, open_download, parse_id, run, save_policy, summary};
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
use serde_json::Value;

pub fn router() -> Router<Control> {
    Router::new()
        .route("/api/v1/maintenance", get(maintenance))
        .route("/api/v1/backups", post(backup))
        .route("/api/v1/backups/{backup}/restore", post(restore_copy))
        .route("/api/v1/maintenance/backup-policy", put(update_policy))
        .route("/api/v1/backups/{backup}/download", get(download))
}

async fn maintenance(State(c): State<Control>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    let mut status = summary(&c).await?;
    status["admin"] = c.auth.diagnostics(&headers).await;
    Ok(Json(status))
}

async fn update_policy(
    State(c): State<Control>,
    b: crate::api::Body<BackupPolicy>,
) -> ApiResult<Json<BackupPolicy>> {
    local(&c)?;
    save_policy(&c, b?.0).await.map(Json)
}

async fn backup(State(c): State<Control>) -> ApiResult<Json<Value>> {
    run(c, None).await.map(Json)
}
async fn restore_copy(State(c): State<Control>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    run(c, Some(parse_id(&id)?)).await.map(Json)
}

async fn download(
    State(c): State<Control>,
    Path(id): Path<String>,
) -> ApiResult<axum::response::Response> {
    use std::io::Read;
    let (mut input, filename, bytes) = open_download(&c, &id).await?;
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
