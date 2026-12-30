//! Sparse options distinguish absence from false, zero and empty collections.
use serde::{Deserialize, Serialize};

// Share the switch names so storage, inheritance and adapters cover the same set.
macro_rules! advanced_fields {
    (switches { $($switch:ident,)* }
     fields { $($field:ident: $ty:ty,)* }) => {
        #[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
        #[serde(deny_unknown_fields)]
        pub struct Advanced {
            $(#[serde(skip_serializing_if = "Option::is_none")]
            pub $switch: Option<bool>,)*
            $(#[serde(skip_serializing_if = "Option::is_none")]
            pub $field: Option<$ty>,)*
        }
        impl Advanced {
            pub(super) fn effective(&self, overrides: &Self) -> Self {
                let mut effective = Self {
                    $($switch: overrides.$switch.or(self.$switch),)*
                    $($field: overrides.$field.as_ref().or(self.$field.as_ref()).cloned(),)*
                };
                // IDs and literal CIDRs are two halves of a single selection.
                // Overriding either list replaces both inherited lists.
                if overrides.route_ids.is_some() && overrides.routes.is_none() {
                    effective.routes = None;
                }
                if overrides.routes.is_some() && overrides.route_ids.is_none() {
                    effective.route_ids = None;
                }
                effective
            }

            pub fn is_empty(&self) -> bool {
                self == &Self::default()
            }
        }
        #[macro_export]
        macro_rules! visit_advanced_switches {
            ($visitor:ident) => {
                $visitor! { $($switch,)* }
            };
        }
    };
}

advanced_fields! {
    switches {
        disable_ipv6,
        enable_exit_node,
        no_tun,
        use_smoltcp,
        disable_p2p,
        relay_all_peer_rpc,
        multi_thread,
        bind_device,
        enable_kcp_proxy,
        disable_kcp_input,
        proxy_forward_by_system,
        enable_private_mode,
        enable_quic_proxy,
        disable_quic_input,
        disable_sym_hole_punching,
        p2p_only,
        lazy_p2p,
        need_p2p,
        disable_upnp,
        enable_udp_broadcast_relay,
        enable_udp_fec,
        enable_udp_fec_kcp,
        enable_udp_fec_quic,
        dhcpv6,
    }
    fields {
        prefer_peer_relay: bool,
        ipv6_public_addr_provider: bool,
        ipv6_public_addr_auto: bool,
        ipv6_public_addr_prefix: String,
        dhcp_ipv6_cidr: String,
        dev_name: String,
        socket_mark: u32,
        data_compress_algo: String,
        encryption_algorithm: String,
        instance_recv_bps_limit: String,
        relay_network_whitelist: Vec<String>,
        listener_urls: Vec<String>,
        mapped_listeners: Vec<String>,
        enable_manual_routes: bool,
        route_ids: Vec<String>,
        excluded_route_ids: Vec<String>,
        routes: Vec<String>,
        exit_nodes: Vec<String>,
        socks5_port: u16,
    }
}
