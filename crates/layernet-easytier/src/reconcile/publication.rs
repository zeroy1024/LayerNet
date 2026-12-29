//! The only mutation path for a managed ET instance. Validate before
//! attempting a patch or full overwrite and check for superseding updates.
use super::{BaseController, Desired, Outcome, Remote, compile, measured, superseded};
use easytier_core::{config::toml::TomlConfig, rpc::bidirect::BidirectRpcManager};
use easytier_proto::api::{
    config::{ConfigRpcClientFactory, PatchConfigRequest},
    instance::{InstanceIdentifier, instance_identifier::Selector},
    manage::{ConfigSource, NetworkConfig, RunNetworkInstanceRequest, ValidateConfigRequest},
};
use tokio::sync::watch;
use uuid::Uuid;

pub(super) async fn publish(
    rpc: &BidirectRpcManager,
    client: &Remote,
    d: &Desired,
    updates: &watch::Receiver<Option<Desired>>,
    current: Option<&NetworkConfig>,
    target: &NetworkConfig,
    restart: bool,
) -> Outcome<bool> {
    let validated = measured(client.validate_config(
        BaseController::default(),
        ValidateConfigRequest {
            config: Some(target.clone()),
        },
    ))
    .await
    .map_err(|_| "客户端配置校验失败")?;
    // Check the client's own generated TOML before replacing a working
    // instance. Older clients may silently drop fields they don't support.
    if crate::derp::has_derp(target) {
        let cfg = TomlConfig::new_from_str(&validated.toml_config)
            .map_err(|_| "客户端返回的预检配置无效，已停止下发")?;
        let projected = easytier_core::config::api::network_config_from_toml(&cfg);
        if projected.secure_mode != target.secure_mode
            || !crate::derp::same_peers(&projected, target)
        {
            return Err("客户端未确认安全模式或完整 DERP 地址，已停止下发，请核对客户端版本");
        }
    }
    if superseded(updates, d.revision) {
        return Err("该配置已由新版本替代");
    }
    let delta = match current {
        Some(c) if !restart => compile::patch(c, target)?,
        _ => None,
    };
    if let Some(patch) = delta {
        let config_rpc = rpc
            .rpc_client()
            .scoped_client::<ConfigRpcClientFactory<BaseController>>(1, 1, String::new());
        if measured(config_rpc.patch_config(
            BaseController::default(),
            PatchConfigRequest {
                instance: Some(InstanceIdentifier {
                    selector: Some(Selector::Id(d.instance_id.into())),
                }),
                patch: Some(patch),
            },
        ))
        .await
        .is_ok()
        {
            return Ok(false);
        }
        if superseded(updates, d.revision) {
            return Err("该配置已由新版本替代");
        }
        // ET applies compound patches step by step without rollback. Fall back
        // to overwriting with the already-validated target config so the node
        // does not remain stranded in a partially-updated state.
        tracing::warn!("增量配置未能全部应用，回退至完整重建以恢复一致配置");
    }
    // MTU and failed partial patches require a full overwrite of the instance
    // whose ownership we verified above.
    let result = measured(client.run_network_instance(
        BaseController::default(),
        RunNetworkInstanceRequest {
            inst_id: Some(d.instance_id.into()),
            config: Some(target.clone()),
            overwrite: current.is_some(),
            source: ConfigSource::Web as i32,
        },
    ))
    .await
    .map_err(|_| "客户端未能启动或重建网络实例")?;
    if result.inst_id.map(Uuid::from) != Some(d.instance_id) {
        return Err("客户端返回了不同的实例 ID");
    }
    Ok(current.is_some())
}
