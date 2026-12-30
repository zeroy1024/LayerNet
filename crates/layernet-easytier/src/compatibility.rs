//! Only use capabilities that are attested by the session or established
//! by the particular client implementation. A fork may extend these checks.
use easytier_proto::web::HeartbeatRequest;

/// Official management protocol and client tested by this adapter.
pub const ET_VERSION: &str = "2.7.2";

pub(crate) fn supports_management(secure: bool, request: &HeartbeatRequest) -> bool {
    secure && request.support_config_source
}

/// Interpret observations once per snapshot. Do not automatically extend
/// these assumptions to a new client when the release version changes.
#[derive(Default)]
pub(crate) struct TelemetrySemantics {
    pub direct_connection_ids: bool,
    pub udp_fec: bool,
    pub derp_ring: bool,
    pub zero_latency_is_unmeasured: bool,
}

pub(crate) fn telemetry(version: &str) -> TelemetrySemantics {
    let known = version.split('-').next() == Some("2.7.2");
    TelemetrySemantics {
        direct_connection_ids: known,
        udp_fec: known,
        derp_ring: known,
        zero_latency_is_unmeasured: known,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn management_requirements_do_not_depend_on_version() {
        for version in ["", "custom-build", "2.7.2", "2.7.2-local", "2.7.20"] {
            let mut request = HeartbeatRequest {
                easytier_version: version.into(),
                support_config_source: true,
                ..Default::default()
            };
            assert!(supports_management(true, &request));
            assert!(!supports_management(false, &request));
            request.support_config_source = false;
            assert!(!supports_management(true, &request));
        }
    }
}
