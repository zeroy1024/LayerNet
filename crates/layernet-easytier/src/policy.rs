//! LayerNet policy and the ET-specific validation and planning operations.
pub use crate::{
    advanced::validate_advanced,
    compile::impact,
    derp::{normalize_derp_url, validate_derp_identity},
    firewall::{check, check_from, validate_firewall},
    managed::validate_network_options,
};
pub use easytier_core::connectivity::protocol::protocol_default_port;
pub use easytier_core::gateway::vpn_portal::MAX_VPN_PORTAL_CLIENTS;
pub use layernet_core::engine::{Impact, InstancePlan};
pub use layernet_core::policy::*;
