//! Keep route order and body limits together. Protected routes are mounted
//! before auth::guard, login/session and health probes only use the outer guard.
mod events;
mod guard;
mod history;
mod networks;
mod nodes;
mod policies;
pub(crate) mod system;
pub(crate) mod telemetry;

use crate::{auth, control::Control, derp_map, domain};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, rejection::JsonRejection},
    middleware,
    routing::{get, patch, post},
};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Revision {
    pub revision: i64,
}

pub type Body<T> = Result<Json<T>, JsonRejection>;
pub fn router(c: Control, loopback_only: bool) -> Router {
    // Reserve room for revision, editor fields and up to 512 reset UUIDs.
    let edit_limit = domain::MAX_POLICY_BYTES + 24 * 1024;
    Router::new()
        .route(
            "/api/v1/networks/{net}",
            patch(networks::update_network).delete(networks::delete_network),
        )
        .route(
            "/api/v1/networks/{net}/nodes/{id}",
            patch(nodes::update_node).delete(nodes::remove),
        )
        .route(
            "/api/v1/networks/{net}/policy",
            get(policies::policy).put(policies::save),
        )
        .route("/api/v1/networks/{net}/preview", post(policies::preview))
        .layer(DefaultBodyLimit::max(edit_limit))
        .route(
            "/api/v1/gateway",
            get(system::read_gateway).put(system::update_gateway),
        )
        .route(
            "/api/v1/networks",
            get(networks::list).post(networks::create_network),
        )
        .route("/api/v1/networks/{net}/nodes", post(nodes::create_node))
        .route(
            "/api/v1/networks/{net}/nodes/{id}/rotate",
            post(nodes::rotate),
        )
        .route(
            "/api/v1/networks/{net}/nodes/{id}/revoke",
            post(nodes::revoke),
        )
        .route(
            "/api/v1/networks/{net}/nodes/{id}/activate",
            post(nodes::activate),
        )
        .route(
            "/api/v1/networks/{net}/nodes/{id}/retry",
            post(nodes::retry),
        )
        .route("/api/v1/networks/{net}/check", post(policies::test_flow))
        .route("/api/v1/import/preview", post(networks::import_preview))
        .route("/api/v1/import", post(networks::import))
        .route("/api/v1/stream", get(events::stream))
        .route("/api/v1/status", get(system::status))
        .route("/api/v1/status/history", get(system::control_history))
        .route("/api/v1/status/events", get(system::control_events))
        .route("/api/v1/openapi.json", get(openapi))
        .route("/api/v1/metrics", get(system::metrics))
        .route("/api/v1/networks/{net}/history", get(history::history))
        .route(
            "/api/v1/networks/{net}/history/{rev}",
            get(history::snapshot),
        )
        .route(
            "/api/v1/networks/{net}/history/{rev}/restore",
            post(history::restore),
        )
        .route("/api/v1/networks/{net}/events", get(history::events))
        .route("/api/v1/networks/{net}/samples", get(telemetry::samples))
        .route(
            "/api/v1/networks/{net}/link-history",
            get(telemetry::link_history),
        )
        .route(
            "/api/v1/networks/{net}/telemetry",
            get(telemetry::telemetry),
        )
        .route(
            "/api/v1/networks/{net}/vpn/{id}/profile",
            post(policies::profile),
        )
        .merge(crate::maintenance::router())
        .merge(
            Router::new()
                .route(
                    "/api/v1/networks/{net}/derp-map",
                    post(policies::import_derp_map),
                )
                .layer(DefaultBodyLimit::max(derp_map::REQUEST_LIMIT)),
        )
        .route_layer(middleware::from_fn_with_state(c.clone(), auth::guard))
        .route("/api/v1/login", post(auth::login))
        .route("/api/v1/logout", post(auth::logout))
        .route("/api/v1/session", get(auth::session))
        .merge(crate::observability::probes())
        .layer(DefaultBodyLimit::max(domain::MAX_POLICY_BYTES))
        .layer(middleware::from_fn_with_state(
            (c.clone(), loopback_only),
            guard::api_guard,
        ))
        .with_state(c)
}

async fn openapi() -> impl axum::response::IntoResponse {
    (
        [(axum::http::header::CONTENT_TYPE, "application/json")],
        include_str!("../../../docs/openapi.json"),
    )
}
