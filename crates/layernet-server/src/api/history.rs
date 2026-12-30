use super::{Body, Revision};
use crate::{
    application::{STALE, networks::ensure_network},
    control::Control,
    domain::{Blueprint, Preview},
    error::{ApiError, ApiResult},
};
use axum::{
    Json,
    extract::{Path, State},
};
use serde_json::{Value, json};

pub(super) async fn history(
    State(c): State<Control>,
    Path(net): Path<String>,
) -> ApiResult<Json<Value>> {
    ensure_network(&c, &net).await?;
    Ok(Json(json!({"versions":c.db.versions(&net).await?})))
}
async fn saved(c: &Control, net: &str, rev: i64) -> ApiResult<Blueprint> {
    c.db.saved_version(net, rev).await.map_err(|err| match err {
        crate::database::DbError::InvalidData => ApiError::Invalid("历史版本的配置格式不受支持"),
        _ => ApiError::from(err),
    })
}

pub(super) async fn snapshot(
    State(c): State<Control>,
    Path((net, rev)): Path<(String, i64)>,
) -> ApiResult<Json<Value>> {
    let desired = saved(&c, &net, rev).await?;
    let (current, before) = c.blueprint(&net).await?;
    let name_conflict =
        desired.name != before.name && c.db.name_conflict(&net, &desired.name).await?;
    let (preview, blocked) = if name_conflict {
        (None, Some("该网络名已存在"))
    } else {
        match desired.preview(&before) {
            Ok(preview) => (Some(preview), None),
            Err(ApiError::Conflict(s) | ApiError::Invalid(s)) => (None, Some(s)),
            Err(err) => return Err(err),
        }
    };
    Ok(Json(
        json!({"revision":current,"snapshot":desired,"current":before,"preview":preview,"blocked":blocked}),
    ))
}
pub(super) async fn restore(
    State(c): State<Control>,
    Path((net, rev)): Path<(String, i64)>,
    b: Body<Revision>,
) -> ApiResult<Json<Preview>> {
    let data = b?.0;
    if data.revision <= rev {
        return Err(STALE);
    }
    let target = saved(&c, &net, rev).await?;
    Ok(Json(
        c.apply(
            &net,
            data.revision,
            target,
            &format!("恢复配置 v{rev}"),
            true,
        )
        .await?
        .preview,
    ))
}

pub(super) async fn events(
    State(c): State<Control>,
    Path(net): Path<String>,
) -> ApiResult<Json<Value>> {
    ensure_network(&c, &net).await?;
    let events = c.db.events(&net).await?;
    Ok(Json(json!({"events":events})))
}

#[cfg(test)]
mod tests {
    use crate::control::tests::fixture;

    #[tokio::test]
    async fn saved_version_rejects_obsolete_fields_without_conversion() {
        let (c, _, _) = fixture().await;
        let (rev, snapshot) = c.blueprint("a").await.unwrap();
        let mut data = serde_json::to_value(&snapshot).unwrap();
        data["policy"]["network_options"] = serde_json::json!({"secure_mode": true});
        sqlx::query(
            "INSERT INTO revisions(network_id,revision,summary,snapshot) VALUES('a',$1,'test',$2)",
        )
        .bind(rev)
        .bind(data.to_string())
        .execute(c.db.test_pool())
        .await
        .unwrap();
        assert!(matches!(
            super::saved(&c, "a", rev).await,
            Err(super::ApiError::Invalid(_))
        ));
        assert_eq!(c.blueprint("a").await.unwrap(), (rev, snapshot));
    }

    #[tokio::test]
    async fn firewall_snapshot_rejects_node_ids_and_keeps_literal_addresses() {
        let (c, _, id) = fixture().await;
        let (_, mut draft) = c.blueprint("a").await.unwrap();
        draft
            .policy
            .firewall
            .rules
            .push(layernet_core::policy::Rule {
                id: uuid::Uuid::new_v4().to_string(),
                name: "SSH".into(),
                enabled: true,
                sources: vec!["*".into()],
                destinations: vec![id],
                protocols: vec!["tcp".into()],
                ports: "22".into(),
                action: "allow".into(),
                ..Default::default()
            });
        assert!(draft.validate().is_err());
        draft.policy.firewall.rules[0].destinations = vec![draft.nodes[0].ip.clone()];
        draft.validate().unwrap();
        let mut changed = draft.clone();
        changed.nodes[0].ip = "10.42.0.3".into();
        changed.validate().unwrap();
        assert_eq!(changed.policy.firewall, draft.policy.firewall);
    }
}
