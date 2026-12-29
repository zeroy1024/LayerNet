use crate::{
    control::Control,
    domain::Blueprint,
    error::{ApiError, ApiResult},
};
use layernet_easytier::policy::check_from;
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Flow {
    source: String,
    destination: String,
    protocol: String,
    #[serde(default)]
    source_port: u16,
    #[serde(default)]
    port: u16,
}

pub(crate) async fn check(c: &Control, net: &str, flow: Flow) -> ApiResult<Value> {
    let (revision, draft) = c.blueprint(net).await?;
    let mut decision = flow_decision(&draft, &flow)?;
    decision["revision"] = json!(revision);
    Ok(decision)
}
fn flow_decision(draft: &Blueprint, flow: &Flow) -> ApiResult<Value> {
    let check = check_from(
        &draft.policy,
        &flow.source,
        &flow.protocol,
        flow.source_port,
    )?;
    let (action, id) = check(&flow.destination, flow.port)?;
    let reason = draft
        .policy
        .firewall
        .rules
        .iter()
        .find(|r| Some(&r.id) == id.as_ref())
        .map(|r| format!("首条匹配规则「{}」", r.name))
        .unwrap_or_else(|| "没有命中规则，使用默认策略".into());
    let mut result = json!({"action":action,"rule_id":id,"reason":reason});
    let mut forwarding = Vec::new();
    for service in draft
        .policy
        .services
        .iter()
        .filter(|s| s.enabled && s.protocol == flow.protocol)
    {
        let node = draft
            .nodes
            .iter()
            .find(|n| n.id == service.node_id)
            .ok_or(ApiError::Database)?;
        let wildcard = service.bind_ip == "0.0.0.0";
        // Host sockets outside ET have no overlay inbound decision.
        let overlay = (wildcard || service.bind_ip == node.ip)
            && draft
                .policy
                .overrides
                .get(&node.id)
                .and_then(|o| o.advanced.no_tun)
                .or(draft.policy.defaults.advanced.no_tun)
                != Some(true);
        let target = service.target_ip == flow.destination && service.target_port == flow.port;
        let listener = service.bind_port == flow.port
            && (service.bind_ip == flow.destination || (overlay && node.ip == flow.destination));
        if !target && !listener {
            continue;
        }
        let entry = if overlay {
            let (action, rule_id) = check(&node.ip, service.bind_port)?;
            Some(json!({"ip":node.ip,"action":action,"rule_id":rule_id}))
        } else {
            None
        };
        forwarding.push(json!({
            "service_id":service.id, "matched":if target {"target"} else {"listener"}, "entry":entry
        }));
    }
    if !forwarding.is_empty() {
        result["forwarding"] = Value::Array(forwarding);
    }
    Ok(result)
}

#[test]
fn security_forwarding_decisions_distinguish_target_listener_and_host() {
    use crate::domain::Member;
    use layernet_core::policy::{Policy, Rule, Service};
    let mut draft = Blueprint {
        name: "test".into(),
        cidr: "10.1.0.0/24".into(),
        mtu: 1380,
        nodes: vec![Member {
            name: "edge".into(),
            id: "n".into(),
            ip: "10.1.0.2".into(),
            mtu_override: None,
        }],
        policy: Policy::default(),
    };
    let service = Service {
        id: "s".into(),
        name: "web".into(),
        node_id: "n".into(),
        enabled: true,
        protocol: "tcp".into(),
        bind_ip: "10.1.0.2".into(),
        bind_port: 8080,
        target_ip: "192.168.1.9".into(),
        target_port: 80,
    };
    draft.policy.services.push(service.clone());
    let mut flow = Flow {
        source: "10.1.0.3".into(),
        source_port: 40000,
        protocol: "tcp".into(),
        destination: service.target_ip.clone(),
        port: 80,
    };
    let rule = Rule {
        id: "backend".into(),
        enabled: true,
        action: "deny".into(),
        protocols: vec!["tcp".into()],
        sources: vec!["10.1.0.0/24".into()],
        destinations: vec![service.target_ip.clone()],
        ports: "80".into(),
        ..Default::default()
    };
    draft.policy.firewall.rules.push(rule.clone());
    let direct = flow_decision(&draft, &flow).unwrap();
    assert_eq!(direct["action"], "deny");
    assert_eq!(direct["forwarding"][0]["entry"]["action"], "allow");
    draft.policy.services[0].bind_ip = "0.0.0.0".into();
    draft.policy.firewall.rules.insert(
        0,
        Rule {
            id: "entrance".into(),
            destinations: vec![service.bind_ip.clone()],
            ports: "8080".into(),
            ..rule
        },
    );
    flow.destination = service.bind_ip;
    flow.port = 8080;
    let inbound = flow_decision(&draft, &flow).unwrap();
    assert_eq!(inbound["forwarding"][0]["matched"], "listener");
    assert_eq!(inbound["forwarding"][0]["entry"]["rule_id"], "entrance");
    flow.destination = service.target_ip;
    flow.port = 80;
    draft.policy.services[0].bind_ip = "127.0.0.1".into();
    assert_eq!(
        flow_decision(&draft, &flow).unwrap()["forwarding"][0]["entry"],
        Value::Null
    );
    flow.protocol = "udp".into();
    assert!(
        flow_decision(&draft, &flow)
            .unwrap()
            .get("forwarding")
            .is_none()
    );
    draft.policy.services[0].protocol = "udp".into();
    assert_eq!(
        flow_decision(&draft, &flow).unwrap()["forwarding"][0]["matched"],
        "target"
    );
    draft.policy.services[0].enabled = false;
    assert!(
        flow_decision(&draft, &flow)
            .unwrap()
            .get("forwarding")
            .is_none()
    );
}
