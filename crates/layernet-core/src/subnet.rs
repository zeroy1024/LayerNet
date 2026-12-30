use std::{collections::HashSet, net::Ipv4Addr};

/// Address space for managed networks, routes and services (RFC 1918 and RFC 6598).
pub fn is_private_or_shared(ip: Ipv4Addr) -> bool {
    ip.is_private() || matches!(ip.octets(), [100, 64..=127, ..])
}

pub fn ipv4_bounds(ip: Ipv4Addr, prefix: u8) -> Result<(Ipv4Addr, Ipv4Addr), &'static str> {
    if prefix > 30 {
        return Err("IPv4 网段必须包含可用主机地址");
    }
    let host_mask = u32::MAX >> prefix;
    let first = u32::from(ip) & !host_mask;
    Ok((first.into(), (first | host_mask).into()))
}

#[derive(Debug, Clone, Copy)]
pub struct Subnet {
    network: u32,
    broadcast: u32,
    pub prefix: u8,
}

impl Subnet {
    pub fn parse(raw: &str) -> Result<Self, &'static str> {
        const FORMAT: &str = "请输入 IPv4 网络地址，例如 10.42.0.0/24";
        let (addr, bits) = raw.trim().split_once('/').ok_or(FORMAT)?;
        let ip = addr.parse::<Ipv4Addr>().map_err(|_| FORMAT)?;
        let prefix = bits.parse::<u8>().map_err(|_| FORMAT)?;
        if !is_private_or_shared(ip) || !(16..=30).contains(&prefix) {
            return Err("请在私有 IPv4 地址段或 100.64.0.0/10 内选择 /16 至 /30 的子网");
        }
        let network = u32::from(ip);
        let mask = u32::MAX >> prefix;
        if network & mask != 0 || bits != prefix.to_string() {
            return Err("CIDR 必须从该网段的网络地址开始");
        }
        Ok(Self {
            network,
            broadcast: network | mask,
            prefix,
        })
    }

    pub fn allocate(
        self,
        requested: Option<&str>,
        used: &HashSet<Ipv4Addr>,
    ) -> Result<Ipv4Addr, &'static str> {
        if let Some(raw) = requested.map(str::trim).filter(|s| !s.is_empty()) {
            let ip = raw.parse::<Ipv4Addr>().map_err(|_| "IPv4 地址格式不正确")?;
            if !(self.network + 1..self.broadcast).contains(&u32::from(ip)) {
                return Err("IP 必须在网络可用范围内，不能是网络地址或广播地址");
            }
            if used.contains(&ip) {
                return Err("该网络中的 IP 地址已被占用");
            }
            return Ok(ip);
        }
        (self.network + 1..self.broadcast)
            .map(Ipv4Addr::from)
            .find(|ip| !used.contains(ip))
            .ok_or("此网络没有可用的 IP 地址")
    }
}
