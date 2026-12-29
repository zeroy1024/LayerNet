//! Single-administrator control. Only the public UI and login endpoints are
//! reachable without a session.
use crate::{api::Body, control::Control};
use axum::{
    Json,
    extract::{Request, State},
    http::{HeaderMap, StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, VecDeque},
    env, fs,
    path::Path,
    sync::Arc,
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;
use tokio::sync::{Mutex, broadcast};
use uuid::Uuid;

const LEGACY_CIPHER_ERR: &str = "为旧版加密格式，当前版本已移除主密钥加密，请使用新库重新初始化";

pub(crate) fn token_hash(token: &str) -> Vec<u8> {
    Sha256::digest(token.as_bytes()).to_vec()
}

pub(crate) fn random_key() -> String {
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

pub(crate) fn random_bytes<const N: usize>() -> anyhow::Result<[u8; N]> {
    let mut bytes = [0u8; N];
    getrandom::fill(&mut bytes).map_err(|e| anyhow::anyhow!("无法生成随机密钥: {e}"))?;
    Ok(bytes)
}

#[cfg(test)]
pub(crate) fn random_hex_32() -> anyhow::Result<String> {
    use std::fmt::Write as _;
    let bytes = random_bytes::<32>()?;
    let mut out = String::with_capacity(64);
    for byte in bytes {
        let _ = write!(out, "{byte:02x}");
    }
    Ok(out)
}

pub(crate) fn looks_like_legacy_cipher(value: &str) -> bool {
    value
        .strip_prefix("v1.")
        .and_then(|data| STANDARD.decode(data).ok())
        .is_some_and(|bytes| bytes.len() >= 28)
}

pub(crate) fn check_plaintext_secret(value: &str, label: &str) -> anyhow::Result<()> {
    anyhow::ensure!(!value.is_empty(), "{label}为空");
    anyhow::ensure!(
        !looks_like_legacy_cipher(value),
        "{label}{LEGACY_CIPHER_ERR}"
    );
    Ok(())
}

pub(crate) fn check_key_32(value: &str, label: &str) -> anyhow::Result<()> {
    anyhow::ensure!(
        !looks_like_legacy_cipher(value),
        "{label}{LEGACY_CIPHER_ERR}"
    );
    anyhow::ensure!(
        STANDARD.decode(value).ok().is_some_and(|b| b.len() == 32),
        "{label}长度错误"
    );
    Ok(())
}

#[derive(Clone)]
pub struct Auth {
    admin: Vec<u8>,
    metrics: Option<Vec<u8>>,
    store: Arc<Mutex<Logins>>,
    revocations: broadcast::Sender<()>,
}
#[derive(Default)]
struct Logins {
    sessions: HashMap<Vec<u8>, Instant>,
    attempts: VecDeque<Instant>,
    metrics_attempts: VecDeque<Instant>,
    events: VecDeque<(i64, &'static str)>,
}

impl Logins {
    fn record(&mut self, message: &'static str) {
        self.events.push_front((crate::now(), message));
        self.events.truncate(100);
    }
}

fn validate_token(var: &str, raw: &str) -> anyhow::Result<String> {
    let key = raw.trim();
    anyhow::ensure!(
        key.len() >= 32 && key.len() <= 256 && key.bytes().all(|c| c.is_ascii_graphic()),
        "{var} 需提供 32 至 256 个可见 ASCII 字符"
    );
    Ok(key.to_owned())
}

fn read_secret_file(var: &str, path: &Path) -> anyhow::Result<String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let meta = fs::metadata(path)?;
        anyhow::ensure!(
            meta.permissions().mode() & 0o077 == 0,
            "{var} 权限过宽，需要仅属主可读（chmod 600）"
        );
    }
    let bytes = fs::read_to_string(path)?;
    validate_token(var, &bytes)
}

impl Auth {
    pub(crate) async fn record(&self, message: &'static str) {
        self.store.lock().await.record(message);
    }

    pub(crate) fn revocations(&self) -> broadcast::Receiver<()> {
        self.revocations.subscribe()
    }

    pub(crate) async fn session_active(&self, keys: &[Vec<u8>]) -> bool {
        if keys.is_empty() {
            return false;
        }
        let mut db = self.store.lock().await;
        let now = Instant::now();
        db.sessions.retain(|_, end| *end > now);
        keys.iter().any(|key| db.sessions.contains_key(key))
    }

    pub(crate) async fn diagnostics(&self, h: &HeaderMap) -> Value {
        let mut db = self.store.lock().await;
        let now = Instant::now();
        db.sessions.retain(|_, end| *end > now);
        let remaining = cookies(h)
            .into_iter()
            .find_map(|key| db.sessions.get(&key))
            .map(|end| end.duration_since(now).as_secs());
        json!({"sessions":db.sessions.len(),"remaining":remaining,"events":db.events})
    }

    fn new(admin: &str, metrics: Option<String>) -> Self {
        Self {
            admin: token_hash(admin),
            metrics: metrics.map(|s| token_hash(&s)),
            store: Default::default(),
            revocations: broadcast::channel(16).0,
        }
    }

    pub(crate) fn offline() -> Self {
        Self::new(&random_key(), None)
    }

    #[cfg(test)]
    pub(crate) fn test() -> Self {
        Self::offline()
    }

    pub fn load() -> anyhow::Result<Self> {
        let raw = env::var_os("LAYERNET_ADMIN_TOKEN")
            .ok_or_else(|| anyhow::anyhow!("缺少必需的环境变量 LAYERNET_ADMIN_TOKEN"))?;
        let text = raw
            .into_string()
            .map_err(|_| anyhow::anyhow!("无效的 LAYERNET_ADMIN_TOKEN"))?;
        let admin = validate_token("LAYERNET_ADMIN_TOKEN", &text)?;
        let metrics = match env::var_os("LAYERNET_METRICS_TOKEN_FILE") {
            Some(path) => Some(read_secret_file(
                "LAYERNET_METRICS_TOKEN_FILE",
                Path::new(&path),
            )?),
            None => None,
        };
        anyhow::ensure!(
            metrics.as_ref().is_none_or(|key| key != &admin),
            "采集凭据不可复用管理员凭据"
        );
        Ok(Self::new(&admin, metrics))
    }

    async fn valid(&self, h: &HeaderMap) -> bool {
        let keys = cookies(h);
        self.session_active(&keys).await
    }

    async fn check_metrics_bearer(
        &self,
        method: &axum::http::Method,
        path: &str,
        headers: &HeaderMap,
    ) -> Option<StatusCode> {
        if *method != axum::http::Method::GET || path != "/api/v1/metrics" {
            return None;
        }
        let bearer = headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))?;
        let digest = token_hash(bearer);
        let mut db = self.store.lock().await;
        let now = Instant::now();
        db.metrics_attempts
            .retain(|t| now.duration_since(*t) < Duration::from_secs(60));
        if db.metrics_attempts.len() >= 16 {
            return Some(StatusCode::TOO_MANY_REQUESTS);
        }
        if let Some(expected) = &self.metrics
            && bool::from(expected.ct_eq(&digest))
        {
            db.metrics_attempts.clear();
            return Some(StatusCode::OK);
        }
        db.metrics_attempts.push_back(now);
        db.record("指标采集凭据校验失败");
        Some(StatusCode::UNAUTHORIZED)
    }
}

pub(crate) fn cookies(headers: &HeaderMap) -> Vec<Vec<u8>> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|s| s.split(';'))
        .filter_map(|item| item.trim().strip_prefix("ln_sid=").map(token_hash))
        .collect()
}

pub async fn guard(State(c): State<Control>, request: Request, next: Next) -> Response {
    match c
        .auth
        .check_metrics_bearer(request.method(), request.uri().path(), request.headers())
        .await
    {
        Some(StatusCode::OK) => return next.run(request).await,
        Some(StatusCode::TOO_MANY_REQUESTS) => {
            return (
                StatusCode::TOO_MANY_REQUESTS,
                Json(json!({"error":"采集认证尝试过于频繁，请稍后再试"})),
            )
                .into_response();
        }
        Some(_) => {
            return (
                StatusCode::UNAUTHORIZED,
                Json(json!({"error":"请先登录控制面"})),
            )
                .into_response();
        }
        None => {}
    }
    if !c.auth.valid(request.headers()).await {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({"error":"请先登录控制面"})),
        )
            .into_response();
    }
    next.run(request).await
}

pub async fn session(State(c): State<Control>, h: HeaderMap) -> Json<Value> {
    Json(json!({"authenticated":c.auth.valid(&h).await}))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Login {
    token: String,
}
pub async fn login(State(c): State<Control>, body: Body<Login>) -> Response {
    let Json(body) = match body {
        Ok(b) => b,
        Err(err) => return crate::error::ApiError::from(err).into_response(),
    };
    let digest = &c.auth.admin;
    let mut db = c.auth.store.lock().await;
    let now = Instant::now();
    db.attempts
        .retain(|t| now.duration_since(*t) < Duration::from_secs(60));
    if db.attempts.len() >= 8 {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({"error":"尝试过于频繁，请稍后再试"})),
        )
            .into_response();
    }
    if !bool::from(digest.ct_eq(&token_hash(body.token.trim()))) {
        db.record("管理员登录失败");
        db.attempts.push_back(now);
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({"error":"登录凭据无效"})),
        )
            .into_response();
    }
    db.record("管理员登录成功");
    db.attempts.clear();
    db.sessions.retain(|_, t| *t > now);
    if db.sessions.len() >= 32
        && let Some(key) = db
            .sessions
            .iter()
            .min_by_key(|(_, v)| **v)
            .map(|(k, _)| k.clone())
    {
        db.sessions.remove(&key);
    }
    let key = random_key();
    db.sessions
        .insert(token_hash(&key), now + Duration::from_secs(28800));
    (
        [(
            header::SET_COOKIE,
            format!("ln_sid={key}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=28800"),
        )],
        Json(json!({"authenticated":true})),
    )
        .into_response()
}

pub async fn logout(State(c): State<Control>, headers: HeaderMap) -> Response {
    let keys = cookies(&headers);
    if !keys.is_empty() {
        let mut db = c.auth.store.lock().await;
        let mut removed = false;
        for key in keys {
            removed |= db.sessions.remove(&key).is_some();
        }
        if removed {
            db.record("管理员退出登录");
            let _ = c.auth.revocations.send(());
        }
    }
    (
        [(
            header::SET_COOKIE,
            "ln_sid=; Path=/api; HttpOnly; SameSite=Strict; Max-Age=0",
        )],
        Json(json!({"authenticated":false})),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_cipher_detection_rejects_old_v1_payloads() {
        let legacy = format!("v1.{}", STANDARD.encode([7u8; 40]));
        assert!(looks_like_legacy_cipher(&legacy));
        assert!(check_plaintext_secret(&legacy, "网络密钥").is_err());
        assert!(check_key_32(&legacy, "VPN 入口密钥").is_err());

        let plain = random_hex_32().unwrap();
        assert!(!looks_like_legacy_cipher(&plain));
        assert!(check_plaintext_secret(&plain, "网络密钥").is_ok());
        assert!(check_plaintext_secret("v1.short", "网络名").is_ok());

        let key32 = STANDARD.encode(random_bytes::<32>().unwrap());
        assert!(check_key_32(&key32, "VPN 入口密钥").is_ok());
        assert!(check_key_32("not-a-key", "VPN 入口密钥").is_err());
    }

    #[test]
    fn admin_token_validation_enforces_length_and_ascii() {
        assert!(validate_token("LAYERNET_ADMIN_TOKEN", &"a".repeat(31)).is_err());
        assert!(validate_token("LAYERNET_ADMIN_TOKEN", &"a".repeat(32)).is_ok());
        assert!(validate_token("LAYERNET_ADMIN_TOKEN", &"a".repeat(256)).is_ok());
        assert!(validate_token("LAYERNET_ADMIN_TOKEN", &"a".repeat(257)).is_err());
        assert!(
            validate_token(
                "LAYERNET_ADMIN_TOKEN",
                "contains space 12345678901234567890"
            )
            .is_err()
        );
        assert!(
            validate_token(
                "LAYERNET_ADMIN_TOKEN",
                "  valid-token-12345678901234567890  "
            )
            .is_ok()
        );
    }
}
