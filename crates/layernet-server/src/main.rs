mod api;
mod application;
mod assets;
mod auth;
mod control;
mod database;
mod derp_map;
mod domain;
mod error;
mod gateway;
mod maintenance;
mod observability;
mod runtime;
mod staging;
#[cfg(test)]
mod storage_bench;

use anyhow::{Context, Result, ensure};
use std::{
    env,
    net::{Ipv4Addr, SocketAddr},
    sync::Arc,
};
use tokio::net::TcpListener;

use control::Control;

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

fn optional_env(name: &str) -> Result<Option<String>> {
    env::var_os(name)
        .map(|s| {
            s.into_string()
                .map_err(|_| anyhow::anyhow!("无效的 {name}"))
        })
        .transpose()
}

// Never infer a public ET endpoint from a wildcard bind or an HTTP Host header.
fn listen_addr(key: &str, value: &str) -> Result<SocketAddr> {
    let addr: SocketAddr = value.parse().with_context(|| format!("无效的 {key}"))?;
    if addr.ip() == Ipv4Addr::LOCALHOST {
        return Ok(addr);
    }
    let std::net::IpAddr::V4(ip) = addr.ip() else {
        anyhow::bail!("{key} 需要 IPv4 监听地址")
    };
    ensure!(
        addr.port() != 0
            && (ip.is_unspecified()
                || (!ip.is_loopback()
                    && !ip.is_link_local()
                    && (1..224).contains(&ip.octets()[0]))),
        "{key} 需要有效的 IPv4 监听地址和固定端口"
    );
    Ok(addr)
}

fn http_addr() -> Result<SocketAddr> {
    listen_addr(
        "LAYERNET_HTTP_ADDR",
        optional_env("LAYERNET_HTTP_ADDR")?
            .as_deref()
            .unwrap_or("127.0.0.1:18080"),
    )
}

async fn healthcheck() -> Result<()> {
    let mut addr = http_addr()?;
    if addr.ip().is_unspecified() {
        addr.set_ip(Ipv4Addr::LOCALHOST.into());
    }
    let status = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(3))
        .build()?
        .get(format!("http://{addr}/healthz"))
        .header("X-LayerNet", "1")
        .send()
        .await?
        .status();
    ensure!(
        status == reqwest::StatusCode::NO_CONTENT,
        "/healthz 返回 {status}"
    );
    Ok(())
}

async fn shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut terminate = signal(SignalKind::terminate()).ok();
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = async {
                if let Some(sig) = &mut terminate {
                    sig.recv().await;
                } else {
                    std::future::pending::<()>().await;
                }
            } => {}
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_target(false)
        .with_max_level(tracing::Level::WARN)
        .init();
    match std::env::args().nth(1).as_deref() {
        Some("healthcheck") => return healthcheck().await,
        Some("restore") => return maintenance::restore_offline().await,
        Some("stage-import") => return staging::stage().await,
        Some("--version") => {
            println!(
                "LayerNet {} · EasyTier {}",
                env!("CARGO_PKG_VERSION"),
                layernet_easytier::ET_VERSION
            );
            return Ok(());
        }
        Some(_) => anyhow::bail!("未知命令，未启动服务"),
        None => {}
    }
    let http_addr = http_addr()?;
    let et_addr = listen_addr(
        "LAYERNET_ET_ADDR",
        optional_env("LAYERNET_ET_ADDR")?
            .as_deref()
            .unwrap_or("127.0.0.1:22020"),
    )?;
    let backup_limit = optional_env("LAYERNET_BACKUP_MAX_AGE_SECONDS")?
        .map(|s| s.parse::<i64>())
        .transpose()
        .context("备份时限必须是秒数")?;
    ensure!(backup_limit.is_none_or(|v| v > 0), "备份时限必须为正数");
    let auth = auth::Auth::load()?;
    let http = TcpListener::bind(http_addr)
        .await
        .context("无法监听 HTTP 端口")?;
    let et = TcpListener::bind(et_addr)
        .await
        .context("无法监听 ET 管理端口")?;
    let _sqlite_lock = if env::var_os(database::POSTGRES_FILE).is_none() {
        Some(database::lock_sqlite(&database::sqlite_path()?)?)
    } else {
        None
    };
    let db = database::open().await?;
    let control = Control::new(db, et.local_addr()?, auth);
    control.load_entry().await?;
    if !et_addr.ip().is_loopback() {
        tracing::warn!("原生管理通道强制加密，客户端不验证预设服务端身份");
    }
    control.prepare().await?;
    if control.resume_links().await.is_err() {
        control.monitor.count("storage_failures");
        tracing::warn!("无法读取当前链路采样区间，将从新观测开始汇总");
    }
    control.auth.record("控制面启动").await;
    if control.db.is_sqlite() {
        tokio::spawn(maintenance::schedule(control.clone()));
    }
    tokio::spawn(observability::run(control.clone(), backup_limit));
    let worker = control.clone();
    let housekeeping = tokio::spawn(async move { worker.housekeeping().await });
    let app = api::router(control.clone(), http_addr.ip().is_loopback())
        .fallback(axum::routing::get(assets::serve));
    println!(
        "LayerNet {} · HTTP http://{} · ET {}",
        if et_addr.ip().is_loopback() {
            "仅本机"
        } else {
            "ET 远程接入"
        },
        http.local_addr()?,
        et.local_addr()?
    );
    let result = tokio::select! {
        result = axum::serve(http,app) => result.context("HTTP 服务异常"),
        result = layernet_easytier::run(et,Arc::new(control.clone())) => result.context("ET 管理服务异常"),
        _ = shutdown_signal() => Ok(()),
    };
    if let Some(service) = control.gateway.service() {
        service.shutdown().await;
    }
    housekeeping.abort();
    let _ = housekeeping.await;
    if tokio::time::timeout(std::time::Duration::from_secs(3), control.shutdown_links())
        .await
        .is_err()
    {
        tracing::warn!("链路历史收尾超时，部分区间未保存");
    }
    control.db.close().await;
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn listeners_check_bind_address() {
        for key in ["LAYERNET_HTTP_ADDR", "LAYERNET_ET_ADDR"] {
            assert!(listen_addr(key, "127.0.0.1:0").is_ok());
            assert!(listen_addr(key, "0.0.0.0:18080").is_ok());
            for invalid in [
                "0.0.0.0:0",
                "127.0.0.2:22020",
                "224.0.0.1:22020",
                "[::]:22020",
            ] {
                assert!(listen_addr(key, invalid).is_err());
            }
        }
    }
}
