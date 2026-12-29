use layernet_core::policy::Policy;
use serde_json::{Value, json};
use std::collections::BTreeMap;

pub(crate) fn resources(policy: &Policy) -> Value {
    let counts = |items: Vec<bool>| {
        json!({
            "total": items.len(), "enabled": items.iter().filter(|v| **v).count()
        })
    };
    let gateways: std::collections::BTreeSet<_> = policy
        .vpn
        .iter()
        .filter(|p| p.enabled)
        .map(|p| &p.node_id)
        .collect();
    let subnets: BTreeMap<_, Vec<_>> =
        policy
            .routes
            .iter()
            .filter(|r| r.enabled)
            .fold(BTreeMap::new(), |mut map, route| {
                map.entry(&route.node_id)
                    .or_insert_with(Vec::new)
                    .push(route.advertised());
                map
            });
    // Only expose the names of configured fields, never their values.
    let mut overrides = BTreeMap::new();
    for (id, settings) in &policy.overrides {
        let fields = json!(settings);
        let keys = fields
            .as_object()
            .into_iter()
            .flat_map(|o| o.keys())
            .filter(|k| k.as_str() != "advanced")
            .chain(
                fields["advanced"]
                    .as_object()
                    .into_iter()
                    .flat_map(|o| o.keys()),
            )
            .cloned()
            .collect::<Vec<_>>();
        overrides.insert(id, keys);
    }
    json!({
        "routes":counts(policy.routes.iter().map(|r| r.enabled).collect()),
        "services":counts(policy.services.iter().map(|r| r.enabled).collect()),
        "firewall":counts(policy.firewall.rules.iter().map(|r| r.enabled).collect()),
        "vpn":counts(policy.vpn_networks.iter().map(|r| r.enabled).collect()),
        "automatic":policy.ipv4_pool.as_ref().is_none_or(|p| p.automatic),
        "subnets":subnets,"gateways":gateways,"overrides":overrides,
    })
}
