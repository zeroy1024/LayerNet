use super::{BaseController, Desired, Observed, Outcome, Remote, Sample, measured};
use easytier_proto::api::manage::{CollectNetworkInfoRequest, NetworkInstanceRunningInfo};
use std::{net::Ipv4Addr, time::Duration};
use tokio::time::Instant;

pub(super) async fn runtime_snapshot(
    client: &Remote,
    d: &Desired,
) -> Outcome<Option<NetworkInstanceRunningInfo>> {
    let reply = measured(client.collect_network_info(
        BaseController::default(),
        CollectNetworkInfoRequest {
            inst_ids: vec![d.instance_id.into()],
        },
    ))
    .await
    .map_err(|_| "无法读取客户端运行状态")?;
    Ok(reply
        .info
        .and_then(|mut info| info.map.remove(&d.instance_id.to_string())))
}

pub(super) async fn running(
    client: &Remote,
    d: &Desired,
) -> Outcome<Option<NetworkInstanceRunningInfo>> {
    let info = runtime_snapshot(client, d).await?;
    if info
        .as_ref()
        .and_then(|i| i.error_msg.as_deref())
        .is_some_and(|s| !s.is_empty())
    {
        return Err("客户端报告实例运行错误");
    }
    Ok(info.filter(|info| info.running))
}

// RunNetworkInstance only acknowledges launch. Wait for the client's own
// running snapshot before reporting success, without resending the mutation.
pub(super) async fn wait_running(
    client: &Remote,
    d: &Desired,
    latency_first: bool,
) -> Outcome<Sample> {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if let Some(info) = running(client, d).await?
            && let Some(node) = info.my_node_info.as_ref()
            && node.hostname == d.hostname
            && node.virtual_ipv4.is_some_and(|ip| {
                ip.address.map(Ipv4Addr::from) == Some(d.ip)
                    && ip.network_length == u32::from(d.prefix)
            })
        {
            let verification = Ok(Observed {
                hostname: node.hostname.clone(),
                ip: d.ip,
                mtu: d.mtu,
            });
            return Ok(Sample {
                verification,
                info,
                latency_first,
            });
        }
        if Instant::now() >= deadline {
            return Err("配置已回读，实例尚未以指定地址就绪");
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}
