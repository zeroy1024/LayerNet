use super::STALE;
use crate::{
    control::Control,
    domain::Preview,
    error::{ApiError, ApiResult},
};
use layernet_core::policy::Policy;
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct NetworkPatch {
    name: Option<String>,
    cidr: Option<String>,
    revision: i64,
    mtu: u32,
    policy: Option<Policy>,
}

pub(crate) async fn edit_network(
    c: &Control,
    net: &str,
    d: NetworkPatch,
    save: bool,
) -> ApiResult<Preview> {
    let (rev, mut draft) = c.blueprint(net).await?;
    if rev != d.revision {
        return Err(STALE);
    }
    draft.mtu = d.mtu.into();
    if let Some(n) = d.name {
        draft.name = n;
    }
    if let Some(cidr) = d.cidr {
        draft.cidr = cidr;
    }
    if let Some(policy) = d.policy {
        let current = &draft.policy;
        if current.overrides != policy.overrides
            || current.routes != policy.routes
            || current.services != policy.services
            || current.firewall != policy.firewall
            || current.vpn != policy.vpn
            || current.vpn_networks != policy.vpn_networks
        {
            return Err("请通过节点配置或对应的资源页面修改关联配置".into());
        }
        draft.policy = policy;
    }
    Ok(c.apply(net, rev, draft, "更新网络设置", save)
        .await?
        .preview)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct NodePatch {
    name: Option<String>,
    ip: Option<String>,
    mtu_override: Value,
    revision: i64,
    network_revision: i64,
    policy: Option<Policy>,
}

pub(crate) async fn edit_node(
    c: &Control,
    net: &str,
    id: &str,
    d: NodePatch,
    save: bool,
) -> ApiResult<Preview> {
    let (rev, mut draft) = c.blueprint(net).await?;
    if rev != d.network_revision || c.node(net, id).await?.revision != d.revision {
        return Err(STALE);
    }
    if let Some(mut policy) = d.policy {
        let overrides = policy.overrides.remove(id);
        draft.policy.overrides.remove(id);
        if policy != draft.policy {
            return Err("仅可修改当前节点的独立配置".into());
        }
        if let Some(values) = overrides {
            draft.policy.overrides.insert(id.to_owned(), values);
        }
    }
    let n = draft
        .nodes
        .iter_mut()
        .find(|n| n.id == id)
        .ok_or(ApiError::NotFound)?;
    n.mtu_override = serde_json::from_value::<Option<i64>>(d.mtu_override)
        .map_err(|_| "MTU 必须是整数或 null")?;
    if let Some(name) = d.name {
        n.name = name;
    }
    if let Some(ip) = d.ip {
        n.ip = ip;
    }
    let message = format!("更新节点 {}", n.name);
    Ok(c.apply(net, rev, draft, &message, save).await?.preview)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Change {
    revision: i64,
    policy: Policy,
    #[serde(default)]
    reset_mtu: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PreviewChange {
    revision: i64,
    policy: Policy,
    #[serde(default)]
    reset_mtu: Vec<String>,
    network: Option<PreviewNetwork>,
    node: Option<PreviewNode>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PreviewNetwork {
    name: String,
    cidr: String,
    mtu: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PreviewNode {
    id: String,
    name: String,
    ip: String,
    mtu_override: Value,
    revision: i64,
}

pub(crate) async fn preview(c: &Control, net: &str, d: PreviewChange) -> ApiResult<Preview> {
    if !d.reset_mtu.is_empty() && (d.network.is_some() || d.node.is_some()) {
        return Err("批量恢复 MTU 不能与网络或单节点编辑同时提交".into());
    }
    let result = match (d.network, d.node) {
        (Some(_), Some(_)) => return Err("一次只能预览一个网络或一个节点的配置".into()),
        (Some(network), None) => {
            edit_network(
                c,
                net,
                NetworkPatch {
                    name: Some(network.name),
                    cidr: Some(network.cidr),
                    mtu: network.mtu,
                    revision: d.revision,
                    policy: Some(d.policy),
                },
                false,
            )
            .await?
        }
        (None, Some(node)) => {
            edit_node(
                c,
                net,
                &node.id,
                NodePatch {
                    name: Some(node.name),
                    ip: Some(node.ip),
                    mtu_override: node.mtu_override,
                    network_revision: d.revision,
                    revision: node.revision,
                    policy: Some(d.policy),
                },
                false,
            )
            .await?
        }
        (None, None) => {
            let (rev, mut draft) = c.blueprint(net).await?;
            if rev != d.revision {
                return Err(STALE);
            }
            draft.reset_mtu(&d.reset_mtu)?;
            draft.policy = d.policy;
            c.apply(net, d.revision, draft, "", false).await?.preview
        }
    };
    Ok(result)
}

pub(crate) async fn publish(c: &Control, net: &str, d: Change) -> ApiResult<Policy> {
    let (rev, mut draft) = c.blueprint(net).await?;
    if rev != d.revision {
        return Err(STALE);
    }
    let mut parts = vec![];
    if draft.reset_mtu(&d.reset_mtu)? {
        parts.push("恢复节点 MTU 继承")
    }
    let old = &draft.policy;
    if old.ipv4_pool != d.policy.ipv4_pool {
        parts.push("地址分配")
    }
    let mut options = old.network_options.clone();
    if options.derp != d.policy.network_options.derp {
        parts.push("DERP 中继");
        options.derp.clone_from(&d.policy.network_options.derp);
    }
    if old.defaults != d.policy.defaults
        || old.peers != d.policy.peers
        || old.peer_owners != d.policy.peer_owners
        || old.listen_port != d.policy.listen_port
        || options != d.policy.network_options
    {
        parts.push("网络默认值")
    }
    if old.overrides != d.policy.overrides {
        parts.push("节点覆盖")
    }
    if old.routes != d.policy.routes {
        parts.push("路由")
    }
    if old.services != d.policy.services {
        parts.push("服务")
    }
    if old.firewall != d.policy.firewall {
        if old.firewall.objects != d.policy.firewall.objects
            && old.firewall.rules == d.policy.firewall.rules
            && old.firewall.default_action == d.policy.firewall.default_action
        {
            parts.push("地址对象")
        } else {
            parts.push("防火墙")
        }
    }
    if old.vpn != d.policy.vpn || old.vpn_networks != d.policy.vpn_networks {
        parts.push("VPN")
    }
    draft.policy = d.policy;
    let plan = c
        .apply(
            net,
            d.revision,
            draft,
            &format!("发布{}", parts.join("、")),
            true,
        )
        .await?;
    Ok(plan.target.policy)
}
