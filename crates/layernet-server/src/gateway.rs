//! One advertised endpoint for client enrollment and the optional ET Gateway.
use crate::{
    application::STALE,
    control::Control,
    error::{ApiError, ApiResult},
};
use layernet_easytier::gateway::{Gateway, valid_authority};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{net::SocketAddr, sync::Arc};

#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GatewaySettings {
    pub revision: i64,
    pub address: String,
    pub enabled: bool,
    pub relay_data: bool,
}

#[derive(Clone, Default)]
pub struct Entry {
    pub settings: GatewaySettings,
    pub gateway: Option<Arc<Gateway>>,
}

impl GatewaySettings {
    fn build(mut self) -> ApiResult<Entry> {
        let raw = self.address.trim();
        let host = raw.strip_prefix("tcp://").unwrap_or(raw);
        if !raw.is_empty()
            && (!valid_authority(host) || host.to_ascii_lowercase().contains(".localhost:"))
        {
            return Err("接入地址应为可达的域名或 IPv4 加端口，例如 et.example.com:22020".into());
        }
        if self.relay_data && !self.enabled {
            return Err("启用业务中继前请先开启 Gateway".into());
        }
        if self.enabled && host.is_empty() {
            return Err("启用 Gateway 前请填写接入地址".into());
        }
        let gateway = if self.enabled {
            Some(Arc::new(
                Gateway::new(host, self.relay_data)
                    .map_err(|_| ApiError::Invalid("Gateway 地址无效"))?,
            ))
        } else {
            None
        };
        self.address = host.to_owned();
        Ok(Entry {
            settings: self,
            gateway,
        })
    }
}

impl Entry {
    pub fn address(&self, listen: SocketAddr) -> Option<String> {
        if !self.settings.address.is_empty() {
            Some(self.settings.address.clone())
        } else {
            listen.ip().is_loopback().then(|| listen.to_string())
        }
    }

    pub fn status(&self, listen: SocketAddr) -> Value {
        json!({"listen":listen.to_string(),"effective_address":self.address(listen),"settings":self.settings})
    }
}

impl Control {
    pub fn gateway_service(&self) -> Option<Arc<Gateway>> {
        self.entry.borrow().gateway.clone()
    }

    pub fn enrollment_address(&self) -> ApiResult<String> {
        self.entry
            .borrow()
            .address(self.management_listen)
            .ok_or(ApiError::Conflict("请先在「系统 → Gateway」填写接入地址"))
    }

    pub async fn load_entry(&self) -> anyhow::Result<()> {
        let settings = self.db.gateway_settings().await?;
        let entry = settings
            .build()
            .map_err(|_| anyhow::anyhow!("接入设置无效，请检查数据库"))?;
        self.entry.send_replace(entry);
        Ok(())
    }

    pub async fn save_entry(&self, settings: GatewaySettings) -> ApiResult<Value> {
        // Serialize changes with node authentication and revocation. No client
        // receives authorization on a new Gateway from a stale cached heartbeat.
        let _guard = self.sessions.change().await;
        let revision = self.entry.borrow().settings.revision;
        if settings.revision != revision {
            return Err(STALE);
        }
        let mut next = settings.build()?;
        if next.settings == self.entry.borrow().settings {
            return Ok(next.status(self.management_listen));
        }
        next.settings.revision = revision.checked_add(1).ok_or(ApiError::Database)?;
        let status = next.status(self.management_listen);
        self.db.save_gateway(&next.settings).await?;
        let previous = self.entry.send_replace(next);
        if let Some(service) = previous.gateway {
            service.shutdown().await;
        }
        for session in self.sessions.lock().await.values_mut() {
            session.invalidate();
        }
        self.auth.record("更新 ET 接入地址与 Gateway 设置").await;
        Ok(status)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn gateway_settings_require_valid_address_and_persist() {
        let (mut c, _, _) = crate::control::tests::fixture().await;
        c.management_listen = "0.0.0.0:22020".parse().unwrap();
        assert!(c.enrollment_address().is_err());
        for address in [
            "",
            "127.0.0.1:22020",
            "0.0.0.0:22",
            "foo.localhost:42",
            "tcp://",
            "ws://a:1",
            "host:0",
            "bad/path:123",
            "user@host:80",
        ] {
            assert!(
                c.save_entry(GatewaySettings {
                    address: address.into(),
                    enabled: true,
                    ..Default::default()
                })
                .await
                .is_err()
            );
        }
        assert!(
            c.save_entry(GatewaySettings {
                relay_data: true,
                ..Default::default()
            })
            .await
            .is_err()
        );
        let request = GatewaySettings {
            address: "tcp://example.com:443".into(),
            enabled: true,
            ..Default::default()
        };
        c.save_entry(request.clone()).await.unwrap();
        assert!(matches!(
            c.save_entry(request).await,
            Err(ApiError::Conflict(_))
        ));
        let original = c.gateway_service().unwrap();
        let unchanged = c.entry.borrow().settings.clone();
        c.save_entry(unchanged).await.unwrap();
        assert!(Arc::ptr_eq(&original, &c.gateway_service().unwrap()));
        c.entry.send_replace(Entry::default());
        c.load_entry().await.unwrap();
        assert_eq!(c.enrollment_address().unwrap(), "example.com:443");
        assert_eq!(
            c.gateway_service().unwrap().address(),
            "tcp://example.com:443"
        );
    }
}
