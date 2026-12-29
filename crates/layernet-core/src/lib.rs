//! Shared LayerNet configuration and address rules. No transport or database dependencies.
pub mod engine;
pub mod policy;
mod subnet;
mod validation;

pub use subnet::{Subnet, ipv4_bounds};
pub use validation::{DEFAULT_MTU, mtu, network_name, node_name};

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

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
