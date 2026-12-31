//! Check ownership before touching any existing client instance.
use super::{BaseController, Desired, Outcome, Remote, compile, measured};
use easytier_proto::api::manage::{ConfigSource, GetNetworkInstanceConfigRequest, NetworkConfig};
use std::net::Ipv4Addr;
use uuid::Uuid;

/// Refuse to adopt arbitrary locally managed or network-connected instances.
/// ET reads Standalone back as Manual with no peers, so check the actual list.
pub(super) fn check_ownership(d: &Desired, source: i32, current: &NetworkConfig) -> Outcome<()> {
    // A rotated grant may still be on disk. Its public identity establishes
    // ownership only after management admission. Verification still requires
    // a fresh readback of the newly issued configuration.
    let issued = current.network_secret.is_none()
        && current.secure_mode.as_ref().is_some_and(|mode| {
            mode.enabled
                && mode.local_private_key.as_ref().is_some_and(|key| {
                    Some(key) == d.identity_keys.get(&format!("grant/{}", d.node_id))
                        || d.retired_grant_public.as_ref().is_some_and(|previous| {
                            crate::grant_public_key(key).as_ref() == Some(previous)
                        })
                })
        });
    if source != ConfigSource::Web as i32
        || current
            .instance_id
            .as_deref()
            .and_then(|s| s.parse::<Uuid>().ok())
            != Some(d.instance_id)
        || current.network_name.as_ref() != Some(&d.network_name)
        || (!issued && current.network_secret.as_ref() != Some(&d.network_secret))
    {
        return Err("实例标识、配置来源或网络身份不符，已停止下发");
    }
    if compile::isolated(current) {
        return Err("不能自动将隔离实例切换为托管网络");
    }
    Ok(())
}

pub(super) async fn read(client: &Remote, d: &Desired) -> Outcome<NetworkConfig> {
    let reply = measured(client.get_network_instance_config(
        BaseController::default(),
        GetNetworkInstanceConfigRequest {
            inst_id: Some(d.instance_id.into()),
        },
    ))
    .await
    .map_err(|_| "无法读取客户端上的实例配置")?;
    let current = reply.config.ok_or("客户端未返回实例配置")?;
    check_ownership(d, reply.source, &current)?;
    Ok(current)
}

fn address(config: &NetworkConfig) -> Option<Ipv4Addr> {
    config.virtual_ipv4.as_deref()?.parse().ok()
}

pub(super) fn compatible(d: &Desired, config: &NetworkConfig) -> bool {
    !compile::dynamic_ipv4(config)
        && address(config) == Some(d.ip)
        && config.network_length == Some(i32::from(d.prefix))
        && config.hostname.as_ref() == Some(&d.hostname)
        && compile::mtu(config) == Some(d.mtu)
}

pub(super) fn verify(
    d: &Desired,
    current: Option<&NetworkConfig>,
    target: &NetworkConfig,
) -> Outcome<()> {
    let actual = current.ok_or(if d.observing {
        crate::NO_INSTANCE
    } else {
        "客户端未发现目标实例，请发布新版本或重新连接"
    })?;
    let mismatch = if !compatible(d, actual) {
        Some("客户端回读的 IP、前缀、主机名或 MTU 与目标配置不一致")
    } else if !compile::policy_matches(actual, target) {
        Some("客户端回读的路由、服务、防火墙、VPN 或高级设置与目标配置不一致")
    } else {
        None
    };
    if let Some(error) = mismatch {
        return Err(if d.observing {
            crate::DIFFERENT_CONFIG
        } else {
            error
        });
    }
    Ok(())
}
