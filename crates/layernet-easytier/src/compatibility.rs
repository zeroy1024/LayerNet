//! Only use capabilities that are attested by the session or established
//! by the particular client implementation. A fork may extend these checks.
use easytier_proto::web::HeartbeatRequest;

/// Official management protocol and client tested by this adapter.
pub const ET_VERSION: &str = "2.7.2";

pub(crate) fn supports_management(secure: bool, request: &HeartbeatRequest) -> bool {
    secure && request.support_config_source
}

/// The interpretation of directly_connected_conns is implementation-specific.
/// Unknown versions still work, but must not make unverified punch claims.
pub(crate) fn reports_direct_connections(version: &str) -> bool {
    version.split('-').next() == Some("2.7.2")
}
