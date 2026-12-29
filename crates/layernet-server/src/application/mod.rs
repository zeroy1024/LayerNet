//! Commands own validation, transaction and notification order.
//! The HTTP adapter supplies decoded input, never an open transaction.
pub(crate) mod configuration;
mod deployment;
pub(crate) mod firewall;
pub(crate) mod lifecycle;
pub(crate) mod networks;
pub(crate) mod vpn;

pub(crate) use deployment::STALE;
