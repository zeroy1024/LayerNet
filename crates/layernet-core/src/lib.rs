//! Network rules shared by the HTTP API and configuration publisher.
use std::{collections::HashSet, net::Ipv4Addr};

pub const DEFAULT_MTU: u32 = 1380;

/// Address space for managed networks, routes and services (RFC 1918 and RFC 6598).
pub fn is_private_or_shared(ip: Ipv4Addr) -> bool {
    ip.is_private() || matches!(ip.octets(), [100, 64..=127, ..])
}

pub fn mtu(value: u32) -> Result<u32, &'static str> {
    (576..=9000)
        .contains(&value)
        .then_some(value)
        .ok_or("MTU 必须为 576 到 9000 之间的整数")
}

pub fn network_name(name: &str) -> Result<&str, &'static str> {
    let name = name.trim();
    if !(1..=48).contains(&name.chars().count()) || name.chars().any(char::is_control) {
        return Err("网络名需要 1 到 48 个字符，不允许控制字符");
    }
    Ok(name)
}

pub fn node_name(name: &str) -> Result<&str, &'static str> {
    let name = name.trim();
    if !(1..=32).contains(&name.len())
        || name.starts_with('-')
        || name.ends_with('-')
        || !name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
    {
        return Err("节点名使用 1 到 32 位字母、数字或短横线，首尾必须是字母或数字");
    }
    Ok(name)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_respect_reservations_and_capacity() {
        let net = Subnet::parse("192.168.7.4/30").unwrap();
        let mut used = HashSet::new();
        for ip in ["192.168.7.4", "192.168.7.7", "192.168.8.5"] {
            assert!(net.allocate(Some(ip), &used).is_err());
        }
        used.insert(net.allocate(Some("192.168.7.5"), &used).unwrap());
        assert!(net.allocate(Some("192.168.7.5"), &used).is_err());
        let remaining = net.allocate(None, &used).unwrap();
        assert_eq!(remaining.to_string(), "192.168.7.6");
        used.insert(remaining);
        assert!(net.allocate(None, &used).is_err());
    }

    #[test]
    fn cgnat_subnets_keep_prefix_and_host_limits() {
        assert!(Subnet::parse("100.64.0.0/16").is_ok());
        let net = Subnet::parse("100.127.255.252/30").unwrap();
        let mut used = HashSet::new();
        let first = net.allocate(None, &used).unwrap();
        assert_eq!(first, Ipv4Addr::new(100, 127, 255, 253));
        used.insert(first);
        assert!(net.allocate(Some("100.127.255.254"), &used).is_ok());
        assert!(net.allocate(Some("100.127.255.255"), &used).is_err());
        for cidr in [
            "100.63.255.0/24",
            "100.128.0.0/16",
            "100.64.0.0/10",
            "100.64.0.0/31",
            "100.64.0.1/24",
        ] {
            assert!(Subnet::parse(cidr).is_err(), "{cidr}");
        }
    }

    #[test]
    fn restrict_lab_networks() {
        for cidr in [
            "0.0.0.0/0",
            "203.0.113.0/24",
            "10.1.0.1/24",
            "10.1.0.0/31",
            "10.1.0.0/15",
            "172.32.0.0/24",
        ] {
            assert!(Subnet::parse(cidr).is_err());
        }
        assert_eq!(Subnet::parse("172.31.0.0/16").unwrap().prefix, 16);
        assert!(node_name("-invalid").is_err());
        assert!(node_name("Sol-Gateway").is_ok());
        assert!(mtu(575).is_err());
        assert_eq!(mtu(9000), Ok(9000));
    }
}
