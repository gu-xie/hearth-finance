//! Multi-user household authentication (Argon2id + HttpOnly/SameSite=Strict session cookies),
//! household member management, and demo mode switch/reset/flaky endpoints.

use crate::db_helpers::{require_admin, row_to_connection, row_to_user, seed_default_categories_if_empty};
use crate::error::{ApiError, ApiResult};
use crate::state::AppState;
use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::{Algorithm, Argon2, Params, Version};
use axum::extract::{FromRequestParts, State};
use axum::http::header::{COOKIE, SET_COOKIE};
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderValue};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{Duration, Utc};
use hearth_connectors::mock::MockConnectorMode;
use hearth_core::demo::{seed_demo_data, DEMO_ALEX_ID};
use hearth_core::types::{ConnectionStatus, User, UserRole};
use rand::rngs::OsRng;
use rand::RngCore;
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

pub const SESSION_COOKIE_NAME: &str = "hearth_session";

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/auth/status", get(auth_status))
        .route("/auth/me", get(auth_me))
        .route("/auth/setup", post(auth_setup))
        .route("/auth/login", post(auth_login))
        .route("/auth/logout", post(auth_logout))
        .route(
            "/household/users",
            get(list_household_users).post(add_household_user),
        )
        .route("/demo/switch-user", post(demo_switch_user))
        .route("/demo/reset", post(demo_reset))
        .route("/demo/simulate-flaky", post(demo_simulate_flaky))
}

/// Authenticated user extractor. Checks `hearth_session` cookie; in `HEARTH_DEMO_MODE=1`,
/// automatically resolves the active demo user when no session cookie is present.
#[derive(Debug, Clone)]
pub struct AuthUser(pub User);

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        if let Some(user) = resolve_user_from_headers(&parts.headers, state)? {
            return Ok(Self(user));
        }
        Err(ApiError::unauthorized("authentication required"))
    }
}

pub fn hash_password(password: &str) -> ApiResult<String> {
    if password.len() < 6 {
        return Err(ApiError::bad_request(
            "password must be at least 6 characters",
        ));
    }
    let salt = SaltString::generate(&mut OsRng);
    // Balanced Argon2id params (16 MiB, 2 iterations) for responsive interactive auth
    // while still being memory-hard.
    let params = Params::new(16_384, 2, 1, None)
        .map_err(|e| ApiError::internal(format!("argon2 params: {e}")))?;
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let hash = argon2
        .hash_password(password.as_bytes(), &salt)
        .map_err(|e| ApiError::internal(format!("password hashing failed: {e}")))?;
    Ok(hash.to_string())
}

pub fn verify_password(password: &str, stored_hash: &str) -> bool {
    let Ok(parsed) = PasswordHash::new(stored_hash) else {
        return false;
    };
    Argon2::default()
        .verify_password(password.as_bytes(), &parsed)
        .is_ok()
}

fn hash_session_token(token: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(token.as_bytes());
    hex::encode(hasher.finalize())
}

fn generate_session_token() -> String {
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    hex::encode(bytes)
}

fn extract_cookie_token(headers: &HeaderMap) -> Option<String> {
    for val in headers.get_all(COOKIE) {
        let Ok(s) = val.to_str() else {
            continue;
        };
        for part in s.split(';') {
            let trimmed = part.trim();
            if let Some(rest) = trimmed.strip_prefix(&format!("{SESSION_COOKIE_NAME}=")) {
                let token = rest.trim();
                if !token.is_empty() {
                    return Some(token.to_string());
                }
            }
        }
    }
    None
}

fn build_session_cookie(token: &str, max_age_secs: u64, secure: bool) -> HeaderValue {
    let mut cookie = format!(
        "{SESSION_COOKIE_NAME}={token}; HttpOnly; SameSite=Strict; Path=/; Max-Age={max_age_secs}"
    );
    if secure {
        cookie.push_str("; Secure");
    }
    HeaderValue::from_str(&cookie).unwrap_or_else(|_| {
        HeaderValue::from_static("hearth_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0")
    })
}

fn build_clear_cookie(secure: bool) -> HeaderValue {
    build_session_cookie("", 0, secure)
}

fn create_session_in_db(
    conn: &Connection,
    user_id: &str,
    ttl_hours: u64,
) -> ApiResult<String> {
    let raw_token = generate_session_token();
    let token_hash = hash_session_token(&raw_token);
    let now = Utc::now();
    let expires = now + Duration::hours(ttl_hours.max(1) as i64);
    let session_id = format!("sess-{}", Uuid::new_v4());

    conn.execute(
        "INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        rusqlite::params![
            session_id,
            user_id,
            token_hash,
            expires.to_rfc3339(),
            now.to_rfc3339(),
        ],
    )?;
    Ok(raw_token)
}

fn resolve_user_from_headers(headers: &HeaderMap, state: &AppState) -> ApiResult<Option<User>> {
    let db = state.lock_db()?;
    let now = Utc::now().to_rfc3339();

    // Strictly opt-in trusted tunnel identity for embedded `hearth-vault` dispatch.
    if let Some(expected_secret) = state.tunnel_auth_secret.as_deref() {
        let provided = headers
            .get("x-hearth-tunnel-secret")
            .and_then(|v| v.to_str().ok());
        if provided == Some(expected_secret) {
            let user_id = headers
                .get("x-hearth-user-id")
                .and_then(|v| v.to_str().ok())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let email = headers
                .get("x-hearth-user-email")
                .and_then(|v| v.to_str().ok())
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| !s.is_empty());
            if let (Some(user_id), Some(email)) = (user_id, email) {
                let display_name = headers
                    .get("x-hearth-user-name")
                    .and_then(|v| v.to_str().ok())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(&email)
                    .to_string();
                let role_str = match headers
                    .get("x-hearth-user-role")
                    .and_then(|v| v.to_str().ok())
                    .map(str::trim)
                {
                    Some("admin") => "admin",
                    _ => "member",
                };
                db.conn().execute(
                    "INSERT INTO users (id, email, display_name, role, password_hash, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, '!tunnel-managed!', ?5, ?5)
                     ON CONFLICT(id) DO UPDATE SET
                       email = excluded.email,
                       display_name = excluded.display_name,
                       role = excluded.role,
                       updated_at = excluded.updated_at",
                    rusqlite::params![user_id, email, display_name, role_str, now],
                )?;
                seed_default_categories_if_empty(db.conn())?;
                let user = db
                    .conn()
                    .query_row(
                        "SELECT id, email, display_name, role, created_at, updated_at
                         FROM users WHERE id = ?1",
                        [user_id],
                        row_to_user,
                    )
                    .optional()?;
                return Ok(user);
            }
        }
    }

    if let Some(token) = extract_cookie_token(headers) {
        let token_hash = hash_session_token(&token);
        let user = db
            .conn()
            .query_row(
                "SELECT u.id, u.email, u.display_name, u.role, u.created_at, u.updated_at
                 FROM sessions s
                 JOIN users u ON u.id = s.user_id
                 WHERE s.token_hash = ?1 AND s.expires_at > ?2",
                rusqlite::params![token_hash, now],
                row_to_user,
            )
            .optional()?;
        if user.is_some() {
            return Ok(user);
        }
    }

    // Seamless auto-session in demo mode.
    if state.demo_mode {
        let active_id = state
            .demo_active_user_id
            .read()
            .map(|g| g.clone())
            .unwrap_or_else(|_| DEMO_ALEX_ID.to_string());
        let user = db
            .conn()
            .query_row(
                "SELECT id, email, display_name, role, created_at, updated_at
                 FROM users WHERE id = ?1",
                [&active_id],
                row_to_user,
            )
            .optional()?;
        if user.is_some() {
            return Ok(user);
        }
        // Fallback to first user if active_id was not found.
        let first = db
            .conn()
            .query_row(
                "SELECT id, email, display_name, role, created_at, updated_at
                 FROM users ORDER BY created_at ASC LIMIT 1",
                [],
                row_to_user,
            )
            .optional()?;
        return Ok(first);
    }

    Ok(None)
}

#[derive(Debug, Serialize)]
pub struct AuthStatusResponse {
    pub setup_required: bool,
    pub vault_locked: bool,
    pub demo_mode: bool,
    pub current_user: Option<User>,
}

async fn auth_status(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> ApiResult<Json<AuthStatusResponse>> {
    let user_count: i64 = {
        let db = state.lock_db()?;
        db.conn()
            .query_row("SELECT COUNT(*) FROM users", [], |r| r.get(0))?
    };
    let current_user = resolve_user_from_headers(&headers, &state)?;
    Ok(Json(AuthStatusResponse {
        setup_required: user_count == 0,
        vault_locked: false,
        demo_mode: state.demo_mode,
        current_user,
    }))
}

async fn auth_me(AuthUser(user): AuthUser) -> Json<User> {
    Json(user)
}

#[derive(Debug, Deserialize)]
struct SetupRequest {
    email: String,
    display_name: String,
    password: String,
}

async fn auth_setup(
    State(state): State<AppState>,
    Json(req): Json<SetupRequest>,
) -> ApiResult<impl IntoResponse> {
    let email = req.email.trim().to_ascii_lowercase();
    let display_name = req.display_name.trim().to_string();
    if email.is_empty() || !email.contains('@') {
        return Err(ApiError::bad_request("valid email is required"));
    }
    if display_name.is_empty() {
        return Err(ApiError::bad_request("display_name is required"));
    }

    let password_hash = hash_password(&req.password)?;
    let (ttl_hours, cookie_secure) = {
        let cfg = state
            .config
            .read()
            .map_err(|_| ApiError::internal("config lock poisoned"))?;
        (cfg.server.session_ttl_hours, cfg.server.cookie_secure)
    };

    let (user, raw_token) = {
        let db = state.lock_db()?;
        let existing_users: i64 =
            db.conn()
                .query_row("SELECT COUNT(*) FROM users", [], |r| r.get(0))?;
        if existing_users > 0 {
            return Err(ApiError::conflict("household is already initialized"));
        }

        let now = Utc::now().to_rfc3339();
        let user = User {
            id: format!("user-{}", Uuid::new_v4()),
            email: email.clone(),
            display_name,
            role: UserRole::Admin,
            created_at: now.clone(),
            updated_at: now.clone(),
        };

        db.conn().execute(
            "INSERT INTO users (id, email, display_name, role, password_hash, created_at, updated_at)
             VALUES (?1, ?2, ?3, 'admin', ?4, ?5, ?6)",
            rusqlite::params![
                user.id,
                user.email,
                user.display_name,
                password_hash,
                user.created_at,
                user.updated_at,
            ],
        )?;

        // Initialize vault_meta if not already set.
        let mut salt = [0u8; 16];
        OsRng.fill_bytes(&mut salt);
        db.conn().execute(
            "INSERT OR IGNORE INTO vault_meta (id, salt, verifier_hash, created_at)
             VALUES (1, ?1, ?2, ?3)",
            rusqlite::params![salt.as_slice(), password_hash, now],
        )?;

        seed_default_categories_if_empty(db.conn())?;
        let token = create_session_in_db(db.conn(), &user.id, ttl_hours)?;
        (user, token)
    };

    let mut headers = HeaderMap::new();
    headers.insert(
        SET_COOKIE,
        build_session_cookie(&raw_token, ttl_hours * 3600, cookie_secure),
    );
    Ok((headers, Json(user)))
}

#[derive(Debug, Deserialize)]
struct LoginRequest {
    email: String,
    password: String,
}

async fn auth_login(
    State(state): State<AppState>,
    Json(req): Json<LoginRequest>,
) -> ApiResult<impl IntoResponse> {
    let email = req.email.trim().to_ascii_lowercase();
    let (ttl_hours, cookie_secure) = {
        let cfg = state
            .config
            .read()
            .map_err(|_| ApiError::internal("config lock poisoned"))?;
        (cfg.server.session_ttl_hours, cfg.server.cookie_secure)
    };

    let (user, raw_token) = {
        let db = state.lock_db()?;
        let row: Option<(User, String)> = db
            .conn()
            .query_row(
                "SELECT id, email, display_name, role, created_at, updated_at, password_hash
                 FROM users WHERE lower(email) = ?1",
                [&email],
                |r| Ok((row_to_user(r)?, r.get::<_, String>(6)?)),
            )
            .optional()?;

        let Some((user, stored_hash)) = row else {
            return Err(ApiError::unauthorized("invalid email or password"));
        };
        if !verify_password(&req.password, &stored_hash) {
            return Err(ApiError::unauthorized("invalid email or password"));
        }

        let token = create_session_in_db(db.conn(), &user.id, ttl_hours)?;
        (user, token)
    };

    let mut headers = HeaderMap::new();
    headers.insert(
        SET_COOKIE,
        build_session_cookie(&raw_token, ttl_hours * 3600, cookie_secure),
    );
    Ok((headers, Json(user)))
}

async fn auth_logout(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> ApiResult<impl IntoResponse> {
    if let Some(token) = extract_cookie_token(&headers) {
        let token_hash = hash_session_token(&token);
        let db = state.lock_db()?;
        db.conn()
            .execute("DELETE FROM sessions WHERE token_hash = ?1", [token_hash])?;
    }
    let cookie_secure = state
        .config
        .read()
        .map(|c| c.server.cookie_secure)
        .unwrap_or(false);
    let mut resp_headers = HeaderMap::new();
    resp_headers.insert(SET_COOKIE, build_clear_cookie(cookie_secure));
    Ok((resp_headers, Json(serde_json::json!({ "ok": true }))))
}

async fn list_household_users(
    State(state): State<AppState>,
    AuthUser(_user): AuthUser,
) -> ApiResult<Json<Vec<User>>> {
    let db = state.lock_db()?;
    let mut stmt = db.conn().prepare(
        "SELECT id, email, display_name, role, created_at, updated_at
         FROM users ORDER BY created_at ASC",
    )?;
    let users = stmt
        .query_map([], row_to_user)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Json(users))
}

#[derive(Debug, Deserialize)]
struct AddHouseholdUserRequest {
    email: String,
    display_name: String,
    role: UserRole,
    password: Option<String>,
}

async fn add_household_user(
    State(state): State<AppState>,
    AuthUser(current_user): AuthUser,
    Json(req): Json<AddHouseholdUserRequest>,
) -> ApiResult<Json<User>> {
    require_admin(&current_user)?;
    let email = req.email.trim().to_ascii_lowercase();
    let display_name = req.display_name.trim().to_string();
    if email.is_empty() || !email.contains('@') {
        return Err(ApiError::bad_request("valid email is required"));
    }
    if display_name.is_empty() {
        return Err(ApiError::bad_request("display_name is required"));
    }

    let raw_pw = req
        .password
        .unwrap_or_else(|| format!("hearth-{}", Uuid::new_v4()));
    let password_hash = hash_password(&raw_pw)?;
    let now = Utc::now().to_rfc3339();
    let user = User {
        id: format!("user-{}", Uuid::new_v4()),
        email,
        display_name,
        role: req.role,
        created_at: now.clone(),
        updated_at: now,
    };

    let db = state.lock_db()?;
    let exists: i64 = db.conn().query_row(
        "SELECT COUNT(*) FROM users WHERE lower(email) = ?1",
        [&user.email],
        |r| r.get(0),
    )?;
    if exists > 0 {
        return Err(ApiError::conflict("a user with this email already exists"));
    }

    db.conn().execute(
        "INSERT INTO users (id, email, display_name, role, password_hash, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        rusqlite::params![
            user.id,
            user.email,
            user.display_name,
            user.role.as_str(),
            password_hash,
            user.created_at,
            user.updated_at,
        ],
    )?;

    Ok(Json(user))
}

// ============================================================================
// Demo Mode Endpoints (`HEARTH_DEMO_MODE=1`)
// ============================================================================

#[derive(Debug, Deserialize)]
struct DemoSwitchUserRequest {
    user_id: String,
}

async fn demo_switch_user(
    State(state): State<AppState>,
    Json(req): Json<DemoSwitchUserRequest>,
) -> ApiResult<impl IntoResponse> {
    if !state.demo_mode {
        return Err(ApiError::forbidden("demo mode is not enabled"));
    }

    let (ttl_hours, cookie_secure) = {
        let cfg = state
            .config
            .read()
            .map_err(|_| ApiError::internal("config lock poisoned"))?;
        (cfg.server.session_ttl_hours, cfg.server.cookie_secure)
    };

    let (user, raw_token) = {
        let db = state.lock_db()?;
        let user = db
            .conn()
            .query_row(
                "SELECT id, email, display_name, role, created_at, updated_at
                 FROM users WHERE id = ?1",
                [&req.user_id],
                row_to_user,
            )
            .optional()?
            .ok_or_else(|| ApiError::not_found(format!("user '{}' not found", req.user_id)))?;
        let token = create_session_in_db(db.conn(), &user.id, ttl_hours)?;
        (user, token)
    };

    if let Ok(mut active) = state.demo_active_user_id.write() {
        *active = user.id.clone();
    }

    let mut headers = HeaderMap::new();
    headers.insert(
        SET_COOKIE,
        build_session_cookie(&raw_token, ttl_hours * 3600, cookie_secure),
    );
    Ok((headers, Json(user)))
}

async fn demo_reset(State(state): State<AppState>) -> ApiResult<Json<serde_json::Value>> {
    if !state.demo_mode {
        return Err(ApiError::forbidden("demo mode is not enabled"));
    }

    let summary = {
        let db = state.lock_db()?;
        let conn = db.conn();
        conn.execute_batch(
            "DELETE FROM op_log;
             DELETE FROM network_log;
             DELETE FROM saved_reports;
             DELETE FROM recurring_series;
             DELETE FROM category_baselines;
             DELETE FROM rules;
             DELETE FROM transaction_tags;
             DELETE FROM transactions;
             DELETE FROM account_balances;
             DELETE FROM accounts;
             DELETE FROM connections;
             DELETE FROM tags;
             DELETE FROM categories;
             DELETE FROM sessions;
             DELETE FROM users;",
        )?;
        seed_demo_data(conn)
            .map_err(|e| ApiError::internal(format!("failed to reseed demo data: {e}")))?
    };

    if let Ok(mut active) = state.demo_active_user_id.write() {
        *active = DEMO_ALEX_ID.to_string();
    }
    if let Ok(mut mocks) = state.demo_mocks.write() {
        mocks.reset();
    }

    state.emit_event("demo_reset", serde_json::json!({ "ok": true }));
    Ok(Json(serde_json::json!({ "ok": true, "summary": summary })))
}

#[derive(Debug, Deserialize)]
struct SimulateFlakyRequest {
    connection_id: Option<String>,
    mode: Option<MockConnectorMode>,
}

async fn demo_simulate_flaky(
    State(state): State<AppState>,
    Json(req): Json<SimulateFlakyRequest>,
) -> ApiResult<Json<hearth_core::types::Connection>> {
    if !state.demo_mode {
        return Err(ApiError::forbidden("demo mode is not enabled"));
    }

    let mode = req.mode.unwrap_or(MockConnectorMode::NeedsReauth);
    let (new_status, err_msg) = match mode {
        MockConnectorMode::Healthy => (ConnectionStatus::Healthy, None),
        MockConnectorMode::NeedsReauth => (
            ConnectionStatus::NeedsReauth,
            Some("Simulated OAuth / bank token expiration — reconnect required".to_string()),
        ),
        MockConnectorMode::RateLimited => (
            ConnectionStatus::RateLimited,
            Some("Simulated upstream HTTP 429 rate limit".to_string()),
        ),
        MockConnectorMode::Error => (
            ConnectionStatus::Error,
            Some("Simulated upstream institution timeout".to_string()),
        ),
    };

    let conn_record = {
        let db = state.lock_db()?;
        let target_id = if let Some(id) = req.connection_id {
            id
        } else {
            db.conn()
                .query_row(
                    "SELECT id FROM connections ORDER BY created_at ASC LIMIT 1",
                    [],
                    |r| r.get::<_, String>(0),
                )
                .optional()?
                .ok_or_else(|| ApiError::not_found("no connections available"))?
        };

        let now = Utc::now().to_rfc3339();
        let affected = db.conn().execute(
            "UPDATE connections SET status = ?1, last_error = ?2, updated_at = ?3 WHERE id = ?4",
            rusqlite::params![new_status.as_str(), err_msg, now, target_id],
        )?;
        if affected == 0 {
            return Err(ApiError::not_found(format!(
                "connection '{target_id}' not found"
            )));
        }

        db.conn().query_row(
            "SELECT id, owner_user_id, connector_kind, display_name, status,
                    last_sync_at, last_error, cursor_json, config_json, created_at, updated_at
             FROM connections WHERE id = ?1",
            [&target_id],
            row_to_connection,
        )?
    };

    if let Ok(mut mocks) = state.demo_mocks.write() {
        mocks.connection_modes.insert(conn_record.id.clone(), mode);
        match conn_record.connector_kind {
            hearth_core::types::ConnectorKind::Simplefin => mocks.simplefin.set_mode(mode),
            hearth_core::types::ConnectorKind::Teller => mocks.teller.set_mode(mode),
            hearth_core::types::ConnectorKind::Plaid => mocks.plaid.set_mode(mode),
            _ => {}
        }
    }

    state.emit_event(
        "connection_health",
        serde_json::json!({
            "connection_id": conn_record.id,
            "status": conn_record.status,
        }),
    );

    Ok(Json(conn_record))
}
