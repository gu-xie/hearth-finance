//! Reversible 12-month sample dataset endpoints (`/api/v1/sandbox/{status,seed,clear}`).

use crate::auth::AuthUser;
use crate::db_helpers::require_admin;
use crate::error::ApiResult;
use crate::state::AppState;
use axum::extract::State;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::Utc;
use hearth_core::demo::{
    clear_sample_data, sample_data_status, seed_sample_data_for_user, SampleClearSummary,
    SampleDataStatus, SampleSeedSummary,
};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/sandbox/status", get(get_sandbox_status))
        .route("/sandbox/seed", post(seed_sandbox))
        .route("/sandbox/clear", post(clear_sandbox))
}

async fn get_sandbox_status(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
) -> ApiResult<Json<SampleDataStatus>> {
    let db = state.lock_db()?;
    let status = sample_data_status(db.conn(), &user.id)?;
    Ok(Json(status))
}

async fn seed_sandbox(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
) -> ApiResult<Json<SampleSeedSummary>> {
    require_admin(&user)?;

    let summary = {
        let db = state.lock_db()?;
        seed_sample_data_for_user(db.conn(), &user.id, Utc::now().date_naive())?
    };

    state.emit_event(
        "sandbox_updated",
        serde_json::json!({
            "action": "seeded",
            "accounts": summary.accounts,
            "transactions": summary.transactions,
            "connections": summary.connections,
        }),
    );

    Ok(Json(summary))
}

async fn clear_sandbox(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
) -> ApiResult<Json<SampleClearSummary>> {
    require_admin(&user)?;

    let summary = {
        let db = state.lock_db()?;
        clear_sample_data(db.conn())?
    };

    state.emit_event(
        "sandbox_updated",
        serde_json::json!({
            "action": "cleared",
            "deleted_accounts": summary.deleted_accounts,
            "deleted_transactions": summary.deleted_transactions,
            "deleted_connections": summary.deleted_connections,
        }),
    );

    Ok(Json(summary))
}
