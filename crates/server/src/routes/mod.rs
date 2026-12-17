//! HTTP & SSE route modules mounted under `/api/v1`.

pub mod accounts;
pub mod ai;
pub mod analytics;
pub mod connections;
pub mod import;
pub mod privacy;
pub mod rules;
pub mod sandbox;
pub mod transactions;

use crate::auth;
use crate::error::ApiError;
use crate::state::AppState;
use axum::Router;

pub fn api_v1_router() -> Router<AppState> {
    Router::new()
        .merge(auth::router())
        .merge(accounts::router())
        .merge(connections::router())
        .merge(transactions::router())
        .merge(analytics::router())
        .merge(rules::router())
        .merge(import::router())
        .merge(ai::router())
        .merge(privacy::router())
        .merge(sandbox::router())
        .fallback(|| async { ApiError::not_found("API endpoint not found") })
}
