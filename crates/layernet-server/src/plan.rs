//! Each edit is one transaction over a complete, secret-free network snapshot.
//! History never contains join URLs, network identities or WireGuard key material.
use crate::database::Transaction;
use crate::{
    control::{Control, random_key, token_hash},
    error::{ApiError, ApiResult},
    validation,
};
use layernet_core::{Subnet, mtu, network_name, node_name};
use layernet_easytier::policy::{self, Impact, InstancePlan, Policy};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};
use uuid::Uuid;

pub const STALE: ApiError = ApiError::Conflict("配置已有更新，请刷新后重新预览");
pub const MAX_POLICY_BYTES: usize = 1024 * 1024;
pub fn encode<T: Serialize>(data: &T) -> ApiResult<String> {
    serde_json::to_string(data).map_err(|_| ApiError::Database)
}
// Explicit downgrades are rejected by validation.
pub fn secure_defaults(policy: &mut Policy) {
    policy.network_options.secure_mode.get_or_insert(true);
}

pub fn upgrade_managed(policy: &mut Policy) -> bool {
    let mut changed = !policy.network_options.secure();
    policy.network_options.secure_mode = Some(true);
    for advanced in std::iter::once(&mut policy.defaults.advanced)
        .chain(policy.overrides.values_mut().map(|o| &mut o.advanced))
    {
        if advanced.disable_encryption == Some(true) {
            advanced.disable_encryption = None;
            changed = true;
        }
        if advanced.encryption_algorithm.as_deref() == Some("xor") {
            advanced.encryption_algorithm = None;
            changed = true;
        }
    }
    changed
}

pub fn parse_policy(data: &str) -> serde_json::Result<Policy> {
    if data.is_empty() {
        return Ok(Policy::default());
    }
    serde_json::from_str(data)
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

#[derive(Serialize)]
pub struct Preview {
    pub affected: Vec<String>,
    pub impacts: BTreeMap<String, Impact>,
    pub warnings: Vec<String>,
}

impl Blueprint {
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

    // Legacy syntax is accepted only in persisted snapshots. Resolve IDs using
    // each snapshot's own addresses, including reservations in disabled rules.
    pub(crate) fn upgrade_firewall(&mut self) -> ApiResult<bool> {
        let mut addresses = self.addresses();
        addresses.extend(
            self.policy
                .vpn_networks
                .iter()
                .map(|network| (network.id.clone(), network.cidr.clone())),
        );
        addresses.extend(
            self.policy
                .vpn_clients()
                .map(|client| (client.id.clone(), client.ip.clone())),
        );
        let mut changed = false;
        for rule in &mut self.policy.firewall.rules {
            // The old destination-port parser trimmed all-whitespace lists and
            // allowed a leading '+'. Never strip '+' from a malformed number.
            if !rule.ports.is_empty() && rule.ports.len() <= 512 {
                if rule.ports.trim().is_empty() {
                    rule.ports.clear();
                    changed = true;
                } else if rule.ports.contains('+')
                    && !rule.protocols.is_empty()
                    && rule
                        .protocols
                        .iter()
                        .all(|p| matches!(p.as_str(), "tcp" | "udp"))
                    && rule.ports.split(',').all(|part| {
                        let (a, b) = part.split_once('-').unwrap_or((part, part));
                        matches!((a.trim().parse::<u16>(), b.trim().parse::<u16>()),
                            (Ok(lo), Ok(hi)) if lo > 0 && lo <= hi)
                    })
                {
                    rule.ports.retain(|c| c != '+');
                    changed = true;
                }
            }
            // Keep selector order and duplicates identical to the original ACL.
            for endpoint in rule.sources.iter_mut().chain(&mut rule.destinations) {
                if let Some((ip, bits)) = endpoint.split_once('/')
                    && let Ok(prefix) = bits.parse::<u8>()
                    && prefix <= 32
                    && bits != prefix.to_string()
                {
                    // Never mask host bits. The strict validator checks the IP.
                    *endpoint = format!("{ip}/{prefix}");
                    changed = true;
                }
                if Uuid::try_parse(endpoint).is_err() {
                    continue;
                }
                if rule.enabled && self.policy.network_options.client_dhcp {
                    return Err("客户端 DHCP 下无法确定已启用防火墙规则中的节点地址".into());
                }
                *endpoint = addresses
                    .get(endpoint)
                    .ok_or("旧防火墙规则引用了快照中不存在的节点、VPN 网络或设备")?
                    .clone();
                changed = true;
            }
        }
        Ok(changed)
    }

    // Size limits govern new payloads. An older database must still open
    // when default fields added since its creation expand the stored policy.
    pub fn validate_change(&self) -> ApiResult<Vec<String>> {
        self.validate_update(None)
    }
    fn validate_update(&self, previous: Option<&Self>) -> ApiResult<Vec<String>> {
        if encode(&self.policy)?.len() > MAX_POLICY_BYTES {
            return Err("完整策略超过 1 MiB，请减少资源或合并重复的节点设置".into());
        }
        self.check(previous)
    }
    pub fn validate(&self) -> ApiResult<Vec<String>> {
        self.check(None)
    }
    fn check(&self, previous: Option<&Self>) -> ApiResult<Vec<String>> {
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
            .map(|n| &n.ip)
            .chain(
                self.policy
                    .vpn
                    .iter()
                    .flat_map(|p| p.clients.iter().map(|c| &c.ip)),
            )
            .map(|s| s.parse())
            .collect::<Result<_, _>>()
            .map_err(|_| ApiError::Database)?;
        if requested.is_none_or(|s| s.trim().is_empty())
            && !self.policy.network_options.client_dhcp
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
    fn instance<'a>(&'a self, n: &'a Member) -> ApiResult<InstancePlan<'a>> {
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
            policy::validate_derp_identity(name, secret)?;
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
                self.instance(n)?.impact_from(&old.instance(before)?)?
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
        if self.policy.network_options.client_dhcp != old.policy.network_options.client_dhcp {
            warnings.push(
                "切换地址分配模式会重建全网实例并改变虚拟 IP，请同步检查 DNS 和依赖固定地址的配置"
                    .into(),
            );
        }
        if addr_change && !self.policy.network_options.client_dhcp {
            warnings.push("更改 IP 会重建对应节点的网络实例，原地址连接会中断".into());
        }
        if self.cidr != old.cidr && !self.policy.vpn.is_empty() {
            warnings.push("网络地址范围变化，请核对 VPN 设备的路由并重新获取配置文件".into());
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
        } else if rebuild > 0 && !addr_change {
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

pub async fn insert_node(tx: &mut Transaction, net: &str, n: &Member) -> ApiResult<String> {
    let token = random_key();
    tx.insert_member(net, n, &token_hash(&token), None).await?;
    Ok(token)
}
impl Control {
    pub async fn prepare(&self) -> anyhow::Result<()> {
        let mut tx = self.db.begin().await?;
        let mode = tx.initialize_mode().await?;
        anyhow::ensure!(
            mode == "managed",
            "拒绝加载旧 lab 或未知模式数据库，请使用独立的托管库"
        );
        let rows = tx.network_secrets().await?;
        for (net, secret, rev, et_name) in rows {
            crate::auth::check_plaintext_secret(&secret, "网络密钥")?;
            let name = match et_name {
                Some(name) => {
                    crate::auth::check_plaintext_secret(&name, "ET 网络名")?;
                    name
                }
                None => format!("ln-{net}"),
            };
            let keys = tx.portal_keys(&net).await?;
            for (_, key) in keys {
                crate::auth::check_key_32(&key, "VPN 入口密钥")?;
            }
            let identities = tx.identity_keys(&net).await?;
            for (_, key) in identities {
                crate::auth::check_key_32(&key, "ET 节点身份密钥")?;
            }
            let (_, mut snap) = tx.blueprint(&net).await?;
            let security = upgrade_managed(&mut snap.policy);
            let firewall = snap
                .upgrade_firewall()
                .map_err(|e| anyhow::anyhow!("存量防火墙升级失败 {net} {e}"))?;
            snap.validate()
                .map_err(|e| anyhow::anyhow!("存量网络校验失败 {e:?}"))?;
            snap.check_derp_identity(&name, &secret)
                .map_err(|e| anyhow::anyhow!("存量 DERP 网络身份校验失败 {e:?}"))?;
            if !tx.has_version(&net, rev).await? {
                tx.record(&net, "升级前配置基线").await?
            }
            if security || firewall {
                tx.save_policy(&net, &snap.policy).await?;
                // Legacy selectors already compiled to these exact addresses
                // and ports. No node needs a new revision for this alone.
                let mut changes = vec![];
                if security {
                    tx.invalidate_network_nodes(&net).await?;
                    changes.push("升级托管网络安全模式和传输加密");
                }
                if firewall {
                    changes.push("将旧防火墙规则转换为固定 IPv4 地址和规范的网段、端口格式");
                }
                tx.record(&net, &changes.join("，")).await?;
            }
        }
        tx.commit().await?;
        Ok(())
    }
    pub async fn enroll(
        &self,
        net: &str,
        id: &str,
        token: String,
        address: &str,
    ) -> ApiResult<Value> {
        Ok(
            json!({"node":self.node(net,id).await?,"management_url":format!("tcp://{address}/{token}"),"token":token}),
        )
    }
    pub async fn import(
        &self,
        mut draft: Blueprint,
        summary: &str,
    ) -> ApiResult<(String, Vec<(String, String)>)> {
        secure_defaults(&mut draft.policy);
        draft.validate_change()?;
        let net = Uuid::new_v4().to_string();
        let secret = random_key();
        draft.check_derp_identity(&format!("ln-{net}"), &secret)?;
        let mut tx = self.db.begin().await?;
        tx.insert_network(&net, &draft, &secret, None).await?;
        let mut tokens = vec![];
        for node in &draft.nodes {
            let token = insert_node(&mut tx, &net, node).await?;
            tokens.push((node.id.clone(), token));
        }
        tx.record(&net, summary).await?;
        tx.commit().await?;
        Ok((net, tokens))
    }
    pub async fn blueprint(&self, net: &str) -> ApiResult<(i64, Blueprint)> {
        let mut tx = self.db.begin().await?;
        let data = tx.blueprint(net).await?;
        tx.commit().await?;
        Ok(data)
    }
    pub async fn apply(
        &self,
        net: &str,
        revision: i64,
        next: &Blueprint,
        summary: &str,
        save: bool,
    ) -> ApiResult<Preview> {
        // Compilation can be expensive. Work against a snapshot without holding
        // the single SQLite writer or preventing other networks' heartbeats.
        let (base, old) = self.blueprint(net).await?;
        if base != revision {
            return Err(STALE);
        }
        let proposed = next.clone();
        let (preview, old) = tokio::task::spawn_blocking(move || (proposed.preview(&old), old))
            .await
            .map_err(|_| ApiError::Database)?;
        let preview = preview?;
        // Keep the lock order identical to authentication. An old in-flight
        // login cannot authorize a full member after its role changes.
        let _change = if save {
            Some(self.lifecycle.write().await)
        } else {
            None
        };
        let mut sessions = if save {
            Some(self.sessions.lock().await)
        } else {
            None
        };
        let mut tx = self.db.begin().await?;
        let rev = tx.revision(net).await?;
        if rev != revision {
            return Err(STALE);
        }
        if next.name != old.name && tx.name_conflict(net, &next.name).await? {
            return Err(ApiError::Conflict("该网络名已存在"));
        }
        if next
            .policy
            .network_options
            .derp
            .as_ref()
            .is_some_and(|d| d.enabled)
        {
            let (name, secret) = tx.network_secret(net).await?;
            let name = match name {
                Some(name) => {
                    crate::auth::check_plaintext_secret(&name, "ET 网络名")
                        .map_err(|_| ApiError::Database)?;
                    name
                }
                None => format!("ln-{net}"),
            };
            crate::auth::check_plaintext_secret(&secret, "网络密钥")
                .map_err(|_| ApiError::Database)?;
            next.check_derp_identity(&name, &secret)?;
        }
        let mut targets = std::collections::HashMap::new();
        if save && *next != old {
            tx.update_network(net, next).await?;
            // Vacate unique names and addresses before restoring a snapshot that swapped them.
            for (n, _) in next
                .nodes
                .iter()
                .zip(&old.nodes)
                .filter(|(n, p)| n.name != p.name || n.ip != p.ip)
            {
                tx.vacate_member(net, &n.id).await?;
            }
            for (n, previous) in next.nodes.iter().zip(&old.nodes) {
                if preview.impacts[&n.id] == Impact::Unchanged {
                    // Persist explicit inheritance choices even when they match
                    // today's defaults. No new runtime revision is necessary.
                    if n.mtu_override != previous.mtu_override
                        || n.ip != previous.ip
                        || n.name != previous.name
                    {
                        tx.save_inheritance(net, n).await?;
                    }
                    continue;
                }
                let version = tx.publish_member(net, n).await?;
                if sessions
                    .as_ref()
                    .is_some_and(|s| s.values().any(|live| live.node == n.id))
                {
                    targets.insert(n.id.clone(), version);
                }
            }
            for id in next
                .policy
                .network_options
                .credentials
                .keys()
                .filter(|id| !old.policy.network_options.credentials.contains_key(*id))
            {
                // Never revive an old full-member key on a later promotion.
                tx.forget_member_key(net, id).await?;
                if let Some(service) = self.gateway_service() {
                    // Reauthenticate on the next heartbeat even on rollback.
                    // The revocation can outlive a cancelled SQL transaction.
                    if let Some(active) = sessions
                        .as_mut()
                        .and_then(|map| map.values_mut().find(|s| s.net == net && &s.node == id))
                    {
                        active.invalidate();
                    }
                    service.revoke(net, id).await;
                }
            }
            tx.record(net, summary).await?;
        }
        tx.commit().await?;
        // Wake affected connections together, rather than starting one
        // restart per independently phased 1.5s heartbeat. Offline clients
        // still obtain the latest committed snapshot on their next login.
        if save && !preview.affected.is_empty() {
            self.monitor.publish(net, targets);
            let _ = self.deployments.send(preview.affected.clone().into());
        }
        Ok(preview)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
        secure_defaults(&mut policy);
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
