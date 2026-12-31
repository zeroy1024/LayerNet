use crate::{
    control::Control,
    error::{ApiError, ApiResult},
};
mod wireguard;

pub(crate) async fn profile(c: &Control, net: &str, id: &str) -> ApiResult<String> {
    let live = c.sessions.profiles().await;
    let mut tx = c.db.begin().await?;
    let (_, draft) = tx.blueprint(net).await?;
    let (portal, client, network) = draft
        .policy
        .vpn
        .iter()
        .find_map(|p| {
            draft
                .policy
                .portal_clients(p)
                .find(|(client, _)| client.id == id)
                .map(|(client, network)| (p, client, network))
        })
        .ok_or(ApiError::NotFound)?;
    let revision = tx.node_revision(net, &portal.node_id).await?;
    let config = live
        .verified(net, &portal.node_id, revision, id)
        .ok_or(ApiError::Conflict(
            "请等待入口在线并完成当前版本的回读，再获取客户端配置",
        ))?;
    let rendered = wireguard::render(config, &draft, portal, network, client)?;
    tx.event(
        net,
        Some(&portal.node_id),
        "audit",
        "导出 WireGuard 客户端配置",
    )
    .await?;
    tx.commit().await?;
    Ok(rendered)
}
