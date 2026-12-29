use crate::control::Control;
use axum::{
    Json,
    extract::{Request, State},
    http::{StatusCode, header, uri::Authority},
    middleware::Next,
    response::{IntoResponse, Response},
};
use serde_json::json;
use uuid::Uuid;

fn is_read_only_post(path: &str) -> bool {
    path == "/api/v1/login"
        || path == "/api/v1/import/preview"
        || path.ends_with("/preview")
        || path.ends_with("/check")
        || path.ends_with("/derp-map")
        || path.ends_with("/profile")
}

pub(super) async fn api_guard(
    State((c, loopback_only)): State<(Control, bool)>,
    req: Request,
    next: Next,
) -> Response {
    let authority = req
        .headers()
        .get(header::HOST)
        .and_then(|h| h.to_str().ok())
        .and_then(|h| h.parse::<Authority>().ok());
    let host_ok = if loopback_only {
        authority.is_some_and(|a| matches!(a.host(), "127.0.0.1" | "localhost"))
    } else {
        authority.is_some()
    };
    if !host_ok || req.headers().get("x-layernet").is_none_or(|v| v != "1") {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error": if loopback_only { "仅允许本地控制台访问" } else { "请求缺少控制台标识" }})),
        )
            .into_response();
    }
    let timer = req
        .uri()
        .path()
        .starts_with("/api/v1/")
        .then(|| c.monitor.request());
    let notify = req.method() != axum::http::Method::GET && !is_read_only_post(req.uri().path());
    let scope = req
        .uri()
        .path()
        .strip_prefix("/api/v1/networks/")
        .and_then(|rest| rest.split('/').next())
        .and_then(|net| Uuid::parse_str(net).ok());
    let mut res = next.run(req).await;
    if timer.is_some() && res.status().is_server_error() {
        c.monitor.count("http_errors");
    }
    if notify && res.status().is_success() {
        let _ = c
            .notifications
            .updates
            .send(scope.map_or_else(|| "refresh".into(), |net| format!("config:{net}")));
    }
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .to_string();
    if let Ok(value) = now_ms.parse() {
        res.headers_mut().insert("x-layernet-time", value);
    }
    res.headers_mut()
        .insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    res
}
