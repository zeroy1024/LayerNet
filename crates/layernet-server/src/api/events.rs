use crate::{auth, control::Control};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{
        IntoResponse, Response,
        sse::{Event, KeepAlive, Sse},
    },
};
use serde_json::json;
use std::convert::Infallible;
use tokio_stream::wrappers::ReceiverStream;

// Events are invalidations only. Each refetch is authenticated independently.
pub(super) async fn stream(State(c): State<Control>, headers: HeaderMap) -> Response {
    let Ok(permit) = c.notifications.streams.clone().try_acquire_owned() else {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({"error":"实时连接数已达上限，请关闭多余页面后重试"})),
        )
            .into_response();
    };
    let keys = auth::cookies(&headers);
    let mut src = c.notifications.updates.subscribe();
    let mut revoked = c.auth.revocations();
    let (tx, rx) = tokio::sync::mpsc::channel::<Result<Event, Infallible>>(32);
    tokio::spawn(async move {
        let _permit = permit;
        let mut check_expiry = tokio::time::interval(std::time::Duration::from_secs(60));
        check_expiry.tick().await;
        loop {
            tokio::select! {
                _ = tx.closed() => break,
                _ = revoked.recv() => {
                    if !c.auth.session_active(&keys).await {
                        break;
                    }
                }
                _ = check_expiry.tick() => {
                    if !c.auth.session_active(&keys).await {
                        break;
                    }
                }
                event = src.recv() => {
                    if matches!(event, Err(tokio::sync::broadcast::error::RecvError::Closed)) {
                        break;
                    }
                    if !c.auth.session_active(&keys).await {
                        break;
                    }
                    if event.is_err() {
                        c.monitor.count("stream_drops");
                    }
                    let data = event.unwrap_or_else(|_| "refresh".into());
                    // Close a stalled stream rather than blocking revocation
                    // checks or silently dropping a scoped invalidation.
                    if tx.try_send(Ok(Event::default().data(data))).is_err() {
                        c.monitor.count("stream_drops");
                        break;
                    }
                }
            }
        }
    });
    Sse::new(ReceiverStream::new(rx))
        .keep_alive(KeepAlive::default())
        .into_response()
}
