use super::{ApiResult, Policy};
use layernet_core::is_private_or_shared;
use std::net::Ipv4Addr;

pub(crate) fn range(s: &str) -> ApiResult<(u32, u32)> {
    let (ip, len) = s.split_once('/').ok_or("请输入 IPv4 CIDR")?;
    let ip = ip.parse::<Ipv4Addr>().map_err(|_| "请输入 IPv4 网络地址")?;
    let prefix = len.parse::<u8>().map_err(|_| "路由前缀无效")?;
    if prefix == 0 || prefix > 32 {
        return Err("路由前缀无效".into());
    }
    let mask = u32::MAX.checked_shr(prefix.into()).unwrap_or(0);
    let start = u32::from(ip);
    if start & mask != 0 || s != format!("{ip}/{prefix}") {
        return Err("请填写规范的 IPv4 网络地址及前缀".into());
    }
    if !is_private_or_shared(ip) || !is_private_or_shared(Ipv4Addr::from(start | mask)) {
        return Err("路由须完全位于私有 IPv4 地址段或 100.64.0.0/10 内".into());
    }
    Ok((start, start | mask))
}

pub(super) struct Subnets<'a> {
    pub advertised: Vec<(u32, u32)>,
    pub originals: Vec<(&'a str, u32, u32)>,
}

pub(super) fn validate<'a>(
    p: &'a Policy,
    network: &str,
    register: &mut impl FnMut(&str, &str) -> ApiResult<()>,
) -> ApiResult<Subnets<'a>> {
    let mut routes = vec![range(network)?];
    let mut originals = Vec::new();
    for r in &p.routes {
        register(&r.id, &r.name)?;
        let real = range(&r.cidr)?;
        let seg = if let Some(mapped) = &r.mapped_cidr {
            let mapped = range(mapped)?;
            if mapped.1 - mapped.0 != real.1 - real.0 || mapped == real {
                return Err("映射网段须与实际网段不同且前缀长度相同".into());
            }
            mapped
        } else {
            real
        };
        if r.enabled {
            if routes
                .iter()
                .any(|&(low, high)| seg.0 <= high && seg.1 >= low)
            {
                return Err("启用的路由与虚拟网络或其他路由重叠".into());
            }
            if originals.iter().any(|&(node, low, high)| {
                node == r.node_id.as_str() && real.0 <= high && real.1 >= low
            }) {
                return Err("同一节点不能代理相互重叠的实际网段".into());
            }
            originals.push((r.node_id.as_str(), real.0, real.1));
            routes.push(seg);
        }
    }
    Ok(Subnets {
        advertised: routes,
        originals,
    })
}
