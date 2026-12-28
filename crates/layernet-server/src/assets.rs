use axum::{
    http::{StatusCode, Uri, header},
    response::{IntoResponse, Response},
};

const ASSETS: &[(&str, &str, &[u8])] = include!(concat!(env!("OUT_DIR"), "/assets.rs"));

pub async fn serve(uri: Uri) -> Response {
    let path = if uri.path() == "/" {
        "/index.html"
    } else {
        uri.path()
    };
    if let Some((_, mime, data)) = ASSETS.iter().find(|(name, _, _)| *name == path) {
        return ([
            (header::CONTENT_TYPE, *mime),
            (header::CACHE_CONTROL, "no-cache"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::CONTENT_SECURITY_POLICY, "default-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'"),
        ], *data).into_response();
    }
    if ASSETS.is_empty() && path == "/index.html" {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            "请先构建 web 前端并重新编译 LayerNet，或启动 Vite 开发服务器。",
        )
            .into_response();
    }
    StatusCode::NOT_FOUND.into_response()
}
