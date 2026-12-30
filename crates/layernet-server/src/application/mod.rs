//! Application commands own validation, transaction and notification order.
//! Queries own storage lookups and compose responses without HTTP types.
//! The HTTP adapter supplies decoded input, never an open transaction.
pub(crate) mod configuration;
mod deployment;
pub(crate) mod firewall;
pub(crate) mod history;
pub(crate) mod lifecycle;
pub(crate) mod networks;
pub(crate) mod telemetry;
pub(crate) mod vpn;

pub(crate) use deployment::STALE;
