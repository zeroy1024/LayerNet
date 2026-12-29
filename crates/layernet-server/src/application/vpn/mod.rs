use crate::{
    control::Control,
    domain::Blueprint,
    error::{ApiError, ApiResult},
    now,
};
use layernet_core::policy::{VpnClient, VpnNetwork};
mod wireguard;

// ET generates AllowedIPs from the attached peer's subnet and the routes
// currently known to the gateway. A separate pool needs the mesh as well.
// Resolve from the saved policy so an offline proxy cannot change a download.
fn profile_routes(draft: &Blueprint, network: &VpnNetwork, client: &VpnClient) -> String {
    if !client.allowed_ips.is_empty() {
        return client.allowed_ips.join(", ");
    }
    if !network.allowed_ips.is_empty() {
        return network.allowed_ips.join(", ");
    }
    let mut routes = vec![draft.cidr.as_str(), network.cidr.as_str()];
    routes.extend(
        draft
            .policy
            .routes
            .iter()
            .filter(|r| r.enabled)
            .map(|r| r.advertised()),
    );
    routes.join(", ")
}

pub(crate) async fn profile(c: &Control, net: &str, id: &str) -> ApiResult<String> {
    let live = c.sessions.lock().await;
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
        .values()
        .find(|s| {
            s.node == portal.node_id
                && s.verified == Some(revision)
                && s.error.is_none()
                && s.fresh_stats(revision, now()).is_some()
        })
        .and_then(|s| s.profiles.get(id))
        .filter(|text| !text.is_empty())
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
