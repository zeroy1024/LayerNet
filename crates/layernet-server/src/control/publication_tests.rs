//! Compare the public preview, persisted history, node revision and the
//! notification independently. A change in just one of these is a regression.
use super::tests::fixture;
use crate::error::ApiError;
use layernet_easytier::Handler;
use serde_json::{Value, json};

#[tokio::test]
async fn inheritance_only_then_rebuild_preserves_publication_boundaries() {
    let (c, _, id) = fixture().await;
    let mut notifications = c.changes();
    let (rev, original) = c.blueprint("a").await.unwrap();
    let node_rev = c.node("a", &id).await.unwrap().revision;
    let mut next = original.clone();
    next.nodes[0].mtu_override = Some(next.mtu);

    // The original draft moves into the blocking task and back, including
    // its backing allocation. Publishing reuses it for the HTTP response.
    let allocation = next.nodes.as_ptr();
    let plan = c.apply("a", rev, next, "", false).await.unwrap();
    assert_eq!(plan.target.nodes.as_ptr(), allocation);
    let mut next = plan.target;
    let preview = plan.preview;
    let expected = json!({"affected": [], "impacts": {&id: "unchanged"}, "warnings": []});
    assert_eq!(json!(preview), expected);
    assert_eq!(c.blueprint("a").await.unwrap(), (rev, original));
    assert_eq!(c.db.revision_count().await.unwrap(), 0);
    assert!(c.db.events("a").await.unwrap().is_empty());

    let saved = c
        .apply("a", rev, next.clone(), "pin", true)
        .await
        .unwrap()
        .preview;
    assert_eq!(json!(saved), expected);
    assert_eq!(c.db.saved_version("a", rev + 1).await.unwrap(), next);
    assert_eq!(c.node("a", &id).await.unwrap().revision, node_rev);
    c.apply("a", rev + 1, next.clone(), "noop", true)
        .await
        .unwrap();
    assert_eq!(c.db.revision_count().await.unwrap(), 1);
    assert!(notifications.try_recv().is_err());

    next.nodes[0].mtu_override = Some(1400);
    let preview = c
        .apply("a", rev + 1, next.clone(), "", false)
        .await
        .unwrap()
        .preview;
    assert_eq!(
        json!(preview),
        json!({"affected": [&id], "impacts": {&id: "rebuild"},
            "warnings": ["预计 1 个节点需要重建网络实例，连接可能短暂中断"]})
    );
    assert!(notifications.try_recv().is_err());
    let saved = c
        .apply("a", rev + 1, next.clone(), "mtu", true)
        .await
        .unwrap()
        .preview;
    assert_eq!(json!(saved), json!(preview));
    assert_eq!(
        notifications.try_recv().unwrap().as_ref(),
        std::slice::from_ref(&id)
    );
    assert_eq!(c.node("a", &id).await.unwrap().revision, node_rev + 1);
    assert_eq!(c.db.saved_version("a", rev + 2).await.unwrap(), next);
    assert!(matches!(
        c.apply("a", rev + 1, next, "stale", true).await,
        Err(ApiError::Conflict(_))
    ));
    let events: Value = json!(c.db.events("a").await.unwrap());
    assert_eq!(events.as_array().unwrap().len(), 2);
    assert_eq!(events[0]["kind"], "change");
    assert_eq!(events[0]["message"], format!("v{} · mtu", rev + 2));
    assert!(notifications.try_recv().is_err());
}

#[tokio::test]
async fn first_validation_error_is_stable_and_does_not_publish() {
    let (c, _, _) = fixture().await;
    let mut notifications = c.changes();
    let (rev, original) = c.blueprint("a").await.unwrap();
    let mut next = original.clone();
    next.mtu = 0;
    next.nodes[0].ip = "10.42.0.0".into();
    for save in [false, true] {
        assert!(matches!(
            c.apply("a", rev, next.clone(), "invalid", save).await,
            Err(ApiError::Invalid("MTU 必须为 576 到 9000 之间的整数"))
        ));
    }
    assert_eq!(c.blueprint("a").await.unwrap(), (rev, original));
    assert_eq!(c.db.revision_count().await.unwrap(), 0);
    assert!(notifications.try_recv().is_err());
}
