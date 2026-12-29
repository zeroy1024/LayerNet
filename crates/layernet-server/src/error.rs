use axum::{
    Json,
    extract::rejection::JsonRejection,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::json;

pub type ApiResult<T> = Result<T, ApiError>;
#[derive(Debug)]
pub enum ApiError {
    Invalid(&'static str),
    Conflict(&'static str),
    NotFound,
    TooLarge,
    Database,
}

impl From<&'static str> for ApiError {
    fn from(message: &'static str) -> Self {
        Self::Invalid(message)
    }
}
impl From<JsonRejection> for ApiError {
    fn from(rejection: JsonRejection) -> Self {
        if rejection.status() == StatusCode::PAYLOAD_TOO_LARGE {
            Self::TooLarge
        } else {
            Self::Invalid("请检查请求字段和数据类型")
        }
    }
}
impl From<crate::database::DbError> for ApiError {
    fn from(err: crate::database::DbError) -> Self {
        use crate::database::DbError;
        match err {
            DbError::Missing => Self::NotFound,
            DbError::Duplicate => Self::Conflict("名称或地址已存在"),
            DbError::ConcurrentWrite => crate::application::STALE,
            DbError::Storage | DbError::InvalidData => Self::Database,
        }
    }
}
impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let (code, message) = match self {
            Self::Invalid(msg) => (StatusCode::UNPROCESSABLE_ENTITY, msg),
            Self::Conflict(msg) => (StatusCode::CONFLICT, msg),
            Self::NotFound => (StatusCode::NOT_FOUND, "找不到网络或节点"),
            Self::TooLarge => (
                StatusCode::PAYLOAD_TOO_LARGE,
                "请求正文过大，请精简配置后重试",
            ),
            Self::Database => (StatusCode::INTERNAL_SERVER_ERROR, "数据库操作失败"),
        };
        (code, Json(json!({"error":message}))).into_response()
    }
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{self:?}")
    }
}
impl std::error::Error for ApiError {}
