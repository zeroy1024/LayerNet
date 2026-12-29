use super::{Body, Revision};
use crate::{
    application::{
        configuration::{NetworkPatch, edit_network},
        networks::{self, NewNetwork},
    },
    control::{Control, Network},
    domain::{Blueprint, Preview},
    error::ApiResult,
};
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use serde_json::{Value, json};

pub(super) async fn list(State(c): State<Control>) -> ApiResult<Json<Value>> {
    let mut inventory = json!({"networks":c.overview().await?,"management_addr":c.entry.borrow().address(c.management_listen)});
    if let Some(service) = c.gateway_service() {
        inventory["gateway"] =
            json!({"address":service.address(),"relay_data":service.relay_data()});
    }
    Ok(Json(inventory))
}

pub(super) async fn create_network(
    State(c): State<Control>,
    b: Body<NewNetwork>,
) -> ApiResult<(StatusCode, Json<Network>)> {
    Ok((StatusCode::CREATED, Json(networks::create(&c, b?.0).await?)))
}
pub(super) async fn update_network(
    State(c): State<Control>,
    Path(net): Path<String>,
    b: Body<NetworkPatch>,
) -> ApiResult<Json<Network>> {
    edit_network(&c, &net, b?.0, true).await?;
    Ok(Json(c.network(&net).await?))
}

pub(super) async fn delete_network(
    State(c): State<Control>,
    Path(net): Path<String>,
    b: Body<Revision>,
) -> ApiResult<StatusCode> {
    networks::delete(&c, &net, b?.revision).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn import_preview(
    State(c): State<Control>,
    b: Body<Blueprint>,
) -> ApiResult<Json<Preview>> {
    networks::preview_import(&c, b?.0).await.map(Json)
}
pub(super) async fn import(State(c): State<Control>, b: Body<Blueprint>) -> ApiResult<Json<Value>> {
    networks::import_network(&c, b?.0).await.map(Json)
}
