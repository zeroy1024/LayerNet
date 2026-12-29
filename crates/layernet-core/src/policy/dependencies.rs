//! Borrow the current snapshot. Never cache references across revisions.
use super::{Policy, Portal, Route, Service};

impl Policy {
    /// Strong membership references include disabled resources. A literal IP in
    /// an ACL or forwarding destination is not a reference to the current owner.
    /// Grants and exit IPs have additional role/address checks during validation.
    pub fn node_references(&self) -> impl Iterator<Item = &String> {
        self.overrides
            .keys()
            .chain(self.peer_owners.values())
            .chain(self.routes.iter().map(|r| &r.node_id))
            .chain(self.services.iter().map(|s| &s.node_id))
            .chain(self.vpn.iter().map(|v| &v.node_id))
    }

    pub fn routes_on<'a>(&'a self, id: &'a str) -> impl Iterator<Item = &'a Route> {
        self.routes
            .iter()
            .filter(move |r| r.enabled && r.node_id == id)
    }

    pub fn services_on<'a>(&'a self, id: &'a str) -> impl Iterator<Item = &'a Service> {
        self.services
            .iter()
            .filter(move |s| s.enabled && s.node_id == id)
    }

    pub fn portals_on<'a>(&'a self, id: &'a str) -> impl Iterator<Item = &'a Portal> {
        self.vpn
            .iter()
            .filter(move |v| v.enabled && v.node_id == id)
    }
}

/// Candidate nodes for a policy-only deployment. Exact wire differences are
/// checked against the client's live readback before any write RPC.
pub fn affected(old: &Policy, new: &Policy, node_id: &str) -> bool {
    let old_settings = old.defaults.effective(old.overrides.get(node_id));
    let new_settings = new.defaults.effective(new.overrides.get(node_id));
    // A receiver's wire config may change without changing its settings:
    // resolve selected routes again, or derive the automatic list for VPN.
    let follows_routes = if new_settings.advanced.enable_manual_routes == Some(true) {
        new_settings
            .advanced
            .route_ids
            .as_ref()
            .is_some_and(|v| !v.is_empty())
    } else {
        new.vpn_routes().next().is_some()
            || new_settings
                .advanced
                .excluded_route_ids
                .as_ref()
                .is_some_and(|ids| !ids.is_empty())
    };
    old_settings != new_settings
        || old.network_options != new.network_options
        || ((follows_routes || !new.network_options.credentials.is_empty())
            && old.routes != new.routes)
        || old.peers_for(node_id).ne(new.peers_for(node_id))
        || (new_settings.advanced.listener_urls.is_none() && old.listen_port != new.listen_port)
        || old.firewall != new.firewall
        || old.routes_on(node_id).ne(new.routes_on(node_id))
        || old.services_on(node_id).ne(new.services_on(node_id))
        || old.portals_on(node_id).ne(new.portals_on(node_id))
        // A device move changes only its gateways' clients and inbound ACLs.
        // A change to the advertised VPN networks changes all return routes.
        || (old.vpn_networks != new.vpn_networks
            && (old.vpn_routes().ne(new.vpn_routes())
                || old.vpn_assignments(node_id).ne(new.vpn_assignments(node_id))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disabled_resources_keep_ownership_without_requiring_deployment() {
        let old = Policy::default();
        let mut next = old.clone();
        next.services.push(Service {
            node_id: "owner".into(),
            target_ip: "10.42.0.2".into(),
            ..Default::default()
        });
        assert_eq!(next.node_references().collect::<Vec<_>>(), ["owner"]);
        assert!(!affected(&old, &next, "owner"));
        next.services[0].enabled = true;
        assert!(affected(&old, &next, "owner"));
        assert!(!affected(&old, &next, "other"));
    }
}
