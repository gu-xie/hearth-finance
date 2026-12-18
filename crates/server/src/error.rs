//! Unified HTTP/JSON error type for the Hearth Money Axum server.

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::json;

#[derive(Debug)]
pub enum ApiError {
    BadRequest(String),
    Unauthorized(String),
    Forbidden(String),
    NotFound(String),
    Conflict(String),
    Unprocessable(String),
    Internal(String),
}

impl ApiError {
    pub fn bad_request(msg: impl Into<String>) -> Self {
        Self::BadRequest(msg.into())
    }

    pub fn unauthorized(msg: impl Into<String>) -> Self {
        Self::Unauthorized(msg.into())
    }

    pub fn forbidden(msg: impl Into<String>) -> Self {
        Self::Forbidden(msg.into())
    }

    pub fn not_found(msg: impl Into<String>) -> Self {
        Self::NotFound(msg.into())
    }

    pub fn conflict(msg: impl Into<String>) -> Self {
        Self::Conflict(msg.into())
    }

    pub fn unprocessable(msg: impl Into<String>) -> Self {
        Self::Unprocessable(msg.into())
    }

    pub fn internal(msg: impl Into<String>) -> Self {
        Self::Internal(msg.into())
    }

    pub fn message(&self) -> &str {
        match self {
            Self::BadRequest(m)
            | Self::Unauthorized(m)
            | Self::Forbidden(m)
            | Self::NotFound(m)
            | Self::Conflict(m)
            | Self::Unprocessable(m)
            | Self::Internal(m) => m.as_str(),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let (status, message) = match self {
            Self::BadRequest(m) => (StatusCode::BAD_REQUEST, m),
            Self::Unauthorized(m) => (StatusCode::UNAUTHORIZED, m),
            Self::Forbidden(m) => (StatusCode::FORBIDDEN, m),
            Self::NotFound(m) => (StatusCode::NOT_FOUND, m),
            Self::Conflict(m) => (StatusCode::CONFLICT, m),
            Self::Unprocessable(m) => (StatusCode::UNPROCESSABLE_ENTITY, m),
            Self::Internal(m) => {
                tracing::error!(error = %m, "internal server error");
                (StatusCode::INTERNAL_SERVER_ERROR, m)
            }
        };

        (status, Json(json!({ "error": message }))).into_response()
    }
}

impl From<rusqlite::Error> for ApiError {
    fn from(err: rusqlite::Error) -> Self {
        Self::Internal(format!("database error: {err}"))
    }
}

impl From<serde_json::Error> for ApiError {
    fn from(err: serde_json::Error) -> Self {
        Self::BadRequest(format!("json error: {err}"))
    }
}

impl From<hearth_core::VaultError> for ApiError {
    fn from(err: hearth_core::VaultError) -> Self {
        Self::Internal(format!("vault error: {err}"))
    }
}

impl From<hearth_core::DemoError> for ApiError {
    fn from(err: hearth_core::DemoError) -> Self {
        Self::Internal(format!("sample data error: {err}"))
    }
}

impl From<hearth_core::PrivacyError> for ApiError {
    fn from(err: hearth_core::PrivacyError) -> Self {
        match err {
            hearth_core::PrivacyError::BlockedByLocalOnly { .. } => {
                Self::Forbidden(err.to_string())
            }
            _ => Self::BadRequest(err.to_string()),
        }
    }
}

impl From<hearth_rules::RuleError> for ApiError {
    fn from(err: hearth_rules::RuleError) -> Self {
        Self::BadRequest(err.to_string())
    }
}

impl From<hearth_rules::SpendPulseError> for ApiError {
    fn from(err: hearth_rules::SpendPulseError) -> Self {
        match err {
            hearth_rules::SpendPulseError::InvalidMonth(_) => Self::BadRequest(err.to_string()),
            hearth_rules::SpendPulseError::Database(e) => Self::from(e),
        }
    }
}

impl From<hearth_connectors::ConnectorError> for ApiError {
    fn from(err: hearth_connectors::ConnectorError) -> Self {
        match err {
            hearth_connectors::ConnectorError::Parse(_)
            | hearth_connectors::ConnectorError::InvalidConfig(_) => {
                Self::BadRequest(err.to_string())
            }
            hearth_connectors::ConnectorError::Privacy(p) => Self::from(p),
            hearth_connectors::ConnectorError::Database(e) => Self::from(e),
            _ => Self::Internal(err.to_string()),
        }
    }
}

impl From<hearth_classify::ClassifyError> for ApiError {
    fn from(err: hearth_classify::ClassifyError) -> Self {
        match err {
            hearth_classify::ClassifyError::BlockedByLocalOnly { .. } => {
                Self::Forbidden(err.to_string())
            }
            hearth_classify::ClassifyError::InvalidRequest(_)
            | hearth_classify::ClassifyError::InvalidEndpoint(_)
            | hearth_classify::ClassifyError::Config(_) => Self::BadRequest(err.to_string()),
            hearth_classify::ClassifyError::ProviderDisabled => {
                Self::Unprocessable(err.to_string())
            }
            _ => Self::Internal(err.to_string()),
        }
    }
}

impl From<hearth_insights::InsightsError> for ApiError {
    fn from(err: hearth_insights::InsightsError) -> Self {
        match err {
            hearth_insights::InsightsError::BlockedByLocalOnly { .. } => {
                Self::Forbidden(err.to_string())
            }
            hearth_insights::InsightsError::Validation(_)
            | hearth_insights::InsightsError::InvalidEndpoint(_) => {
                Self::BadRequest(err.to_string())
            }
            hearth_insights::InsightsError::Disabled => Self::Unprocessable(err.to_string()),
            _ => Self::Internal(err.to_string()),
        }
    }
}

pub type ApiResult<T> = Result<T, ApiError>;
