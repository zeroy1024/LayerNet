use super::Blueprint;
use crate::error::{ApiError, ApiResult};
use layernet_core::engine::{Impact, InstancePlan};
use layernet_core::{Subnet, policy};
use layernet_easytier::policy::{impact, validate_derp_identity};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Serialize)]
pub struct Preview {
    pub affected: Vec<String>,
    pub impacts: BTreeMap<String, Impact>,
    pub warnings: Vec<String>,
}

/// A preview belongs to one pair of snapshots. Recheck the base revision
/// under the transaction before using any of these per-node decisions.
pub(crate) struct ChangePlan {
    pub base_revision: i64,
    pub before: Blueprint,
    pub target: Blueprint,
    pub preview: Preview,
}

impl ChangePlan {
    pub fn compute(base_revision: i64, before: Blueprint, target: Blueprint) -> ApiResult<Self> {
        let preview = target.preview(&before)?;
        Ok(Self {
            base_revision,
            before,
            target,
            preview,
        })
    }
}

impl Blueprint {
    // An exported profile can outlive a disabled device. Compare retained
    // devices only, sharing the result for clients inheriting the same pools.
    fn vpn_route_changes(&self, old: &Self) -> usize {
        if self.policy.vpn_networks.is_empty()
            || old.policy.vpn_networks.is_empty()
            || (self.cidr == old.cidr
                && self.policy.routes == old.policy.routes
                && self.policy.vpn_networks == old.policy.vpn_networks)
        {
            return 0;
        }
        let mut previous = BTreeMap::new();
        for pool in &old.policy.vpn_networks {
            for device in &pool.clients {
                previous.insert(&device.id, (pool, device));
            }
        }
        let mut inherited = BTreeMap::new();
        let mut count = 0;
        for pool in &self.policy.vpn_networks {
            for device in &pool.clients {
                let Some(&(prior_pool, prior_device)) = previous.get(&device.id) else {
                    continue;
                };
                let compare = || {
                    BTreeSet::from_iter(self.vpn_profile_routes(pool, device))
                        != BTreeSet::from_iter(old.vpn_profile_routes(prior_pool, prior_device))
                };
                let changed =
                    if device.allowed_ips.is_empty() && prior_device.allowed_ips.is_empty() {
                        *inherited
                            .entry((&prior_pool.id, &pool.id))
                            .or_insert_with(compare)
                    } else {
                        compare()
                    };
                count += usize::from(changed);
            }
        }
        count
    }

    fn instance<'a>(&'a self, n: &'a super::Member) -> ApiResult<InstancePlan<'a>> {
        Ok(InstancePlan {
            policy: &self.policy,
            node_id: &n.id,
            hostname: &n.name,
            ip: n.ip.parse().map_err(|_| "节点 IP 不合法")?,
            prefix: Subnet::parse(&self.cidr)?.prefix,
            mtu: n
                .mtu_override
                .unwrap_or(self.mtu)
                .try_into()
                .map_err(|_| "MTU 无效")?,
        })
    }
    pub(crate) fn check_derp_identity(&self, name: &str, secret: &str) -> ApiResult<()> {
        if self
            .policy
            .network_options
            .derp
            .as_ref()
            .is_some_and(|d| d.enabled)
        {
            validate_derp_identity(name, secret)?;
        }
        Ok(())
    }

    pub fn preview(&self, old: &Self) -> ApiResult<Preview> {
        if self
            .nodes
            .iter()
            .map(|n| &n.id)
            .ne(old.nodes.iter().map(|n| &n.id))
        {
            return Err(ApiError::Conflict(
                "节点清单已经变化，不能直接回退。请先核对节点归属",
            ));
        }
        let mut warnings = self.validate_update(Some(old))?;
        let grants = &self.policy.network_options.credentials;
        let previous_grants = &old.policy.network_options.credentials;
        let derp = &self.policy.network_options.derp;
        if derp.as_ref().is_some_and(|d| d.enabled)
            && !grants.is_empty()
            && (derp != &old.policy.network_options.derp || grants != previous_grants)
        {
            warnings.push(format!(
                "{} 个节点使用专属凭证，将跳过 DERP 配置",
                grants.len()
            ));
        }
        if grants.keys().any(|id| !previous_grants.contains_key(id)) {
            warnings.push(
                "将改用节点专属凭证。已取得过网络密钥的节点仍可能保有原密钥，切换不会撤回已有副本"
                    .into(),
            );
        }
        if previous_grants.keys().any(|id| !grants.contains_key(id)) {
            warnings.push("取消凭证限制会向对应节点下发正式网络身份和网络密钥".into());
        }
        let mut addr_change = false;
        let mut affected = vec![];
        let mut impacts = BTreeMap::new();
        let mut rebuild = 0;
        let mut punch_changed = false;
        for (n, before) in self.nodes.iter().zip(&old.nodes) {
            addr_change |= n.ip != before.ip;
            let mtu_changed =
                n.mtu_override.unwrap_or(self.mtu) != before.mtu_override.unwrap_or(old.mtu);
            // Filter candidates first. The wire comparison excludes changes
            // to labels, inheritance sources, and rules irrelevant to this node.
            let impact = if n != before
                || self.cidr != old.cidr
                || mtu_changed
                || policy::affected(&old.policy, &self.policy, &n.id)
            {
                impact(&self.instance(n)?, &old.instance(before)?)?
            } else {
                Impact::Unchanged
            };
            if impact == Impact::Rebuild {
                let a = old
                    .policy
                    .defaults
                    .effective(old.policy.overrides.get(&n.id));
                let b = self
                    .policy
                    .defaults
                    .effective(self.policy.overrides.get(&n.id));
                punch_changed |= a.udp_punch != b.udp_punch || a.tcp_punch != b.tcp_punch;
                rebuild += 1;
            }
            if impact != Impact::Unchanged {
                affected.push(n.id.clone());
            }
            impacts.insert(n.id.clone(), impact);
        }
        if addr_change {
            warnings.push("更改 IP 会中断原地址上的连接".into());
        }
        let route_changes = self.vpn_route_changes(old);
        if route_changes > 0 {
            warnings.push(format!(
                "{route_changes} 台 VPN 设备的路由（AllowedIPs）将变化，请在下次使用前重新下载并导入配置"
            ));
        }
        if self.policy.vpn_networks != old.policy.vpn_networks {
            let previous_portals: BTreeMap<_, _> = old
                .policy
                .vpn_clients()
                .map(|c| (&c.id, &c.portal_id))
                .collect();
            if self.policy.vpn_clients().any(|c| {
                previous_portals
                    .get(&c.id)
                    .is_some_and(|&id| *id != c.portal_id)
            }) {
                warnings.push("切换入口会中断原隧道。请等待新旧网关均已同步，再下载并导入新配置。离线网关重连前仍保留旧授权".into());
            }
        }
        if self.policy.vpn_networks.iter().any(|n| n.enabled)
            && !old.policy.vpn_networks.iter().any(|n| n.enabled)
        {
            warnings.push("为 VPN 回程下发显式路由，保留节点的手动路由或本控制面管理的代理网段。未纳管节点通告的网段不会自动加入".into());
        }
        if punch_changed {
            warnings.push("更改打洞开关需要重建对应网络实例，切换期间连接可能短暂中断".into());
        } else if rebuild > 0 {
            warnings.push(format!(
                "预计 {rebuild} 个节点需要重建网络实例，连接可能短暂中断"
            ));
        }
        Ok(Preview {
            affected,
            impacts,
            warnings,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::{Member, encode};
    use policy::Policy;
    use uuid::Uuid;

    fn with_route() -> Blueprint {
        let nodes: Vec<_> = (1..=3)
            .map(|n| Member {
                id: Uuid::new_v4().to_string(),
                name: format!("Node{n}"),
                ip: format!("10.42.0.{n}"),
                mtu_override: None,
            })
            .collect();
        let mut policy = Policy::default();
        let route = policy::Route {
            id: Uuid::new_v4().to_string(),
            node_id: nodes[0].id.clone(),
            name: "LAN".into(),
            cidr: "192.168.20.0/24".into(),
            enabled: true,
            mapped_cidr: None,
        };
        let receiver = &mut policy
            .overrides
            .entry(nodes[1].id.clone())
            .or_default()
            .advanced;
        receiver.enable_manual_routes = Some(true);
        receiver.route_ids = Some(vec![route.id.clone()]);
        policy.routes.push(route);
        Blueprint {
            policy,
            nodes,
            name: "Lab".into(),
            cidr: "10.42.0.0/24".into(),
            mtu: 1380,
        }
    }

    #[test]
    fn preview_ip_change_only_warns_about_an_actual_rebuild() {
        for (no_tun, expected) in [(true, Impact::Patch), (false, Impact::Rebuild)] {
            let mut current = with_route();
            current.policy.defaults.advanced.no_tun = Some(no_tun);
            let mut next = current.clone();
            next.nodes[0].ip = "10.42.0.9".into();
            let preview = next.preview(&current).unwrap();
            assert_eq!(preview.impacts[&next.nodes[0].id], expected);
            assert!(preview.warnings.iter().any(|w| w.contains("原地址")));
            assert_eq!(preview.warnings.iter().any(|w| w.contains("重建")), !no_tun);
        }
    }

    #[test]
    fn preview_only_warns_for_new_risks() {
        let current = with_route();
        let mut restricted = current.clone();
        restricted.policy.firewall.default_action = "deny".into();
        let added = restricted.preview(&current).unwrap();
        assert!(added.warnings.iter().any(|w| w.contains("默认拒绝")));
        let mut renamed = restricted.clone();
        renamed.policy.routes[0].name = "Office".into();
        assert!(renamed.preview(&restricted).unwrap().warnings.is_empty());
        renamed.mtu -= 10;
        let changed = renamed.preview(&restricted).unwrap();
        assert!(changed.warnings.iter().any(|w| w.contains("重建")));
        assert!(!changed.warnings.iter().any(|w| w.contains("默认拒绝")));
    }

    #[test]
    fn service_advice_follows_the_edited_listener() {
        let mut current = with_route();
        current.policy.services.push(policy::Service {
            id: Uuid::new_v4().to_string(),
            node_id: current.nodes[0].id.clone(),
            name: "Web".into(),
            bind_ip: "0.0.0.0".into(),
            bind_port: 28880,
            target_ip: current.nodes[1].ip.clone(),
            target_port: 443,
            protocol: "tcp".into(),
            enabled: true,
        });
        let mut next = current.clone();
        next.policy.services[0].name = "Admin".into();
        assert!(next.preview(&current).unwrap().warnings.is_empty());
        next.policy.services[0].bind_port += 1;
        let preview = next.preview(&current).unwrap();
        assert!(preview.warnings.iter().any(|w| w.contains("全部 IPv4")));
        next.policy.services[0].bind_port = 0;
        assert!(next.preview(&current).is_err());
    }

    #[test]
    fn route_preview_tracks_receivers_and_does_not_deploy_labels() {
        let draft = with_route();
        let gateway = &draft.nodes[0].id;
        let receiver = &draft.nodes[1].id;
        let auto = &draft.nodes[2].id;
        let mut next = draft.clone();
        next.policy.routes[0].name = "New name".into();
        assert!(next.preview(&draft).unwrap().affected.is_empty());
        next.policy.routes[0].mapped_cidr = Some("10.55.0.0/24".into());
        let preview = next.preview(&draft).unwrap();
        assert_eq!(preview.affected, [gateway.clone(), receiver.clone()]);
        assert_eq!(preview.impacts[receiver], Impact::Patch);
        assert_eq!(preview.impacts[auto], Impact::Unchanged);
        let saved: Blueprint = serde_json::from_str(&encode(&next).unwrap()).unwrap();
        assert_eq!(next, saved);
        let mut paused = saved.clone();
        paused.policy.routes[0].enabled = false;
        assert_eq!(
            paused.preview(&saved).unwrap().impacts[receiver],
            Impact::Patch
        );
        assert_eq!(
            saved.preview(&paused).unwrap().impacts[receiver],
            Impact::Patch
        );
        let mut deleted = saved.clone();
        deleted.policy.routes.clear();
        assert!(deleted.preview(&saved).is_err());
        deleted
            .policy
            .overrides
            .get_mut(receiver)
            .unwrap()
            .advanced
            .route_ids = Some(Vec::new());
        assert_eq!(
            deleted.preview(&saved).unwrap().impacts[receiver],
            Impact::Patch
        );
        assert_eq!(
            deleted.preview(&paused).unwrap().impacts[receiver],
            Impact::Unchanged
        );
    }

    #[test]
    fn route_exclusions_preview_and_validate_before_deployment() {
        let current = with_route();
        let gateway = &current.nodes[0].id;
        let automatic = &current.nodes[2].id;
        let mut next = current.clone();
        let id = current.policy.routes[0].id.clone();
        next.policy.defaults.advanced.excluded_route_ids = Some(vec![id.clone()]);
        let preview = next.preview(&current).unwrap();
        assert_eq!(preview.affected, std::slice::from_ref(automatic));
        assert_eq!(preview.impacts[automatic], Impact::Patch);
        let saved: Blueprint = serde_json::from_str(&encode(&next).unwrap()).unwrap();
        assert_eq!(saved, next);
        next.policy
            .overrides
            .entry(gateway.clone())
            .or_default()
            .advanced
            .excluded_route_ids = Some(vec![id.clone()]);
        assert!(next.validate().is_err());
        next.policy.overrides.remove(gateway);
        next.policy.defaults.advanced.excluded_route_ids = Some(vec![id.clone(), id]);
        assert!(next.validate().is_err());
        next.policy.defaults.advanced.excluded_route_ids = Some(vec![Uuid::new_v4().to_string()]);
        assert!(next.validate().is_err());
    }

    #[test]
    fn route_references_validate_before_import_or_deployment() {
        let mut draft = with_route();
        let id = draft.policy.routes[0].id.clone();
        let gateway = draft.nodes[0].id.clone();
        let receiver = draft.nodes[1].id.clone();
        draft.validate().unwrap();
        for ids in [
            vec![id.clone(), id.clone()],
            vec![Uuid::new_v4().to_string()],
        ] {
            let mut invalid = draft.clone();
            invalid.policy.defaults.advanced.route_ids = Some(ids);
            assert!(matches!(invalid.validate(), Err(ApiError::Invalid(_))));
        }
        draft.policy.defaults.advanced.route_ids = Some(vec![id.clone()]);
        draft.policy.defaults.advanced.enable_manual_routes = Some(true);
        draft.validate().unwrap(); // inherited on the gateway, filtered there
        draft
            .policy
            .overrides
            .insert(gateway.clone(), draft.policy.overrides[&receiver].clone());
        assert!(matches!(draft.validate(), Err(ApiError::Invalid(_))));
        draft.policy.overrides.remove(&gateway);
        draft.policy.defaults.advanced.routes = Some(vec![draft.policy.routes[0].cidr.clone()]);
        assert!(matches!(draft.validate(), Err(ApiError::Invalid(_))));
        draft.policy.defaults.advanced.routes =
            Some((1..=128).map(|n| format!("10.50.0.{n}/32")).collect());
        assert!(matches!(draft.validate(), Err(ApiError::Invalid(_))));
        draft
            .policy
            .defaults
            .advanced
            .routes
            .as_mut()
            .unwrap()
            .pop();
        draft.validate().unwrap();
    }
}
