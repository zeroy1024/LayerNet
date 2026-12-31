//! Public snapshots contain no management tokens, network keys or VPN private keys.
use super::validation;
use crate::error::{ApiError, ApiResult};
use layernet_core::{
    Subnet, mtu, network_name, node_name,
    policy::{Policy, VpnClient, VpnNetwork},
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

pub const MAX_POLICY_BYTES: usize = 1024 * 1024;
pub fn encode<T: Serialize>(data: &T) -> ApiResult<String> {
    serde_json::to_string(data).map_err(|_| ApiError::Database)
}
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
#[serde(deny_unknown_fields)]
pub struct Member {
    pub id: String,
    pub name: String,
    pub ip: String,
    pub mtu_override: Option<i64>,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
#[serde(deny_unknown_fields)]
pub struct Blueprint {
    pub name: String,
    pub cidr: String,
    pub mtu: i64,
    pub nodes: Vec<Member>,
    pub policy: Policy,
}

impl Blueprint {
    // Previews and downloads must resolve the same saved routes, even if
    // the gateway has not yet learned a proxy or a node is offline.
    pub(crate) fn vpn_profile_routes<'a>(
        &'a self,
        network: &'a VpnNetwork,
        client: &'a VpnClient,
    ) -> Vec<&'a str> {
        for custom in [&client.allowed_ips, &network.allowed_ips] {
            if !custom.is_empty() {
                return custom.iter().map(String::as_str).collect();
            }
        }
        let mut routes = vec![self.cidr.as_str(), network.cidr.as_str()];
        routes.extend(
            self.policy
                .routes
                .iter()
                .filter(|r| r.enabled)
                .map(|r| r.advertised()),
        );
        routes
    }

    pub fn reset_mtu(&mut self, ids: &[String]) -> ApiResult<bool> {
        let mut selected: HashSet<_> = ids.iter().map(String::as_str).collect();
        if selected.len() != ids.len() || selected.len() > self.nodes.len() {
            return Err("批量恢复 MTU 的节点重复或不存在".into());
        }
        let mut changed = false;
        for member in &mut self.nodes {
            if selected.remove(member.id.as_str()) {
                changed |= member.mtu_override.take().is_some();
            }
        }
        if !selected.is_empty() {
            return Err("批量恢复 MTU 只能选择本网络节点".into());
        }
        Ok(changed)
    }

    pub fn addresses(&self) -> BTreeMap<String, String> {
        self.nodes
            .iter()
            .map(|m| (m.id.clone(), m.ip.clone()))
            .collect()
    }

    pub fn validate(&self) -> ApiResult<Vec<String>> {
        self.validate_update(None)
    }
    pub(super) fn validate_update(&self, previous: Option<&Self>) -> ApiResult<Vec<String>> {
        if encode(&self.policy)?.len() > MAX_POLICY_BYTES {
            return Err("完整策略超过 1 MiB，请减少资源或合并重复的节点设置".into());
        }
        if network_name(&self.name)? != self.name || self.cidr.trim() != self.cidr {
            return Err("网络名或地址包含首尾空白".into());
        }
        let subnet = Subnet::parse(&self.cidr)?;
        mtu(u32::try_from(self.mtu).map_err(|_| "MTU 无效")?)?;
        let mut assigned = HashSet::new();
        let mut names = HashSet::new();
        let mut ids = HashSet::new();
        if self.nodes.len() > 512 {
            return Err("单网络最多支持 512 个节点".into());
        }
        for n in &self.nodes {
            validation::uuid(&n.id)?;
            if !ids.insert(&n.id) || !names.insert(n.name.to_lowercase()) {
                return Err(ApiError::Conflict("节点名或节点 ID 重复"));
            }
            if node_name(&n.name)? != n.name {
                return Err("节点名首尾不能有空白".into());
            }
            if let Some(v) = n.mtu_override {
                mtu(u32::try_from(v).map_err(|_| "MTU 无效")?)?;
            }
            let ip = subnet.allocate(Some(&n.ip), &assigned)?;
            if ip.to_string() != n.ip {
                return Err("节点 IP 不合法".into());
            }
            assigned.insert(ip);
        }
        let addresses = self.addresses();
        let baseline = previous.filter(|old| old.cidr == self.cidr && old.addresses() == addresses);
        match baseline {
            Some(old) => validation::validate_against(
                &self.policy,
                &self.cidr,
                &addresses,
                Some(&old.policy),
            ),
            None => validation::validate(&self.policy, &self.cidr, &addresses),
        }
    }
    pub fn allocate(&self, requested: Option<&str>) -> ApiResult<String> {
        let occupied: HashSet<std::net::Ipv4Addr> = self
            .nodes
            .iter()
            .map(|n| n.ip.parse())
            .collect::<Result<_, _>>()
            .map_err(|_| ApiError::Database)?;
        if requested.is_none_or(|s| s.trim().is_empty())
            && let Some(pool) = &self.policy.ipv4_pool
        {
            use std::net::Ipv4Addr;
            if !pool.automatic {
                return Err("自动分配已关闭，请手动指定节点地址".into());
            }
            let start = pool
                .start
                .parse::<Ipv4Addr>()
                .map_err(|_| ApiError::Database)?;
            let end = pool
                .end
                .parse::<Ipv4Addr>()
                .map_err(|_| ApiError::Database)?;
            return (u32::from(start)..=u32::from(end))
                .map(Ipv4Addr::from)
                .find(|ip| !occupied.contains(ip))
                .map(|ip| ip.to_string())
                .ok_or(ApiError::Conflict("自动分配地址池已满"));
        }
        Ok(Subnet::parse(&self.cidr)?
            .allocate(requested, &occupied)?
            .to_string())
    }
}
