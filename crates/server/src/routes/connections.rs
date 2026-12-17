//! Financial connections CRUD (secrets stored exclusively in `EncryptedSqlVault`),
//! connection health checks, and sync pipeline (`FinanceConnector` -> `reconcile` ->
//! deterministic `rules` -> `DecisionProvider` categorization).

use crate::auth::AuthUser;
use crate::db_helpers::{
    load_all_categories, load_all_rules, row_to_connection, row_to_transaction,
};
use crate::error::{ApiError, ApiResult};
use crate::state::AppState;
use axum::extract::{Path, State};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use chrono::Utc;
use hearth_classify::{categorize_transaction, CategorizationOutcome};
use hearth_connectors::plaid::{PlaidConfig, PlaidConnector, PlaidEnvironment};
use hearth_connectors::reconcile::{apply_reconciliation_to_db, ReconcileConfig};
use hearth_connectors::simplefin::{SimpleFinConfig, SimpleFinConnector};
use hearth_connectors::teller::{TellerConfig, TellerConnector, DEFAULT_TELLER_BASE_URL};
use hearth_connectors::{ConnectorHealth, FinanceConnector};
use hearth_core::types::{
    AccountVisibility, Connection as HearthConnection, ConnectionStatus, ConnectorKind, UserRole,
};
use hearth_core::vault::SecretStore;
use hearth_rules::apply_rules;
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;
use uuid::Uuid;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/connections", get(list_connections).post(create_connection))
        .route("/connections/sync-all", post(sync_all_connections))
        .route("/connections/{id}", delete(delete_connection))
        .route("/connections/{id}/health", get(connection_health))
        .route("/connections/{id}/sync", post(sync_single_connection))
}

async fn list_connections(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
) -> ApiResult<Json<Vec<HearthConnection>>> {
    let db = state.lock_db()?;
    let mut stmt = if user.role == UserRole::Admin {
        db.conn().prepare(
            "SELECT id, owner_user_id, connector_kind, display_name, status,
                    last_sync_at, last_error, cursor_json, config_json, created_at, updated_at
             FROM connections ORDER BY created_at ASC",
        )?
    } else {
        db.conn().prepare(
            "SELECT id, owner_user_id, connector_kind, display_name, status,
                    last_sync_at, last_error, cursor_json, config_json, created_at, updated_at
             FROM connections WHERE owner_user_id = ?1 ORDER BY created_at ASC",
        )?
    };

    let rows = if user.role == UserRole::Admin {
        stmt.query_map([], row_to_connection)?
            .collect::<Result<Vec<_>, _>>()?
    } else {
        stmt.query_map([&user.id], row_to_connection)?
            .collect::<Result<Vec<_>, _>>()?
    };

    Ok(Json(rows))
}

#[derive(Debug, Deserialize)]
struct CreateConnectionRequest {
    connector_kind: ConnectorKind,
    display_name: String,
    /// Sensitive credentials (e.g. `access_url`, `access_token`, `cert_pem`, `key_pem`,
    /// `client_id`, `secret`) stored strictly in `EncryptedSqlVault`, never in `config_json`.
    credentials: Option<HashMap<String, String>>,
    /// Non-secret metadata (e.g. `environment`: `"sandbox"` | `"production"`).
    config: Option<serde_json::Value>,
}

async fn create_connection(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(req): Json<CreateConnectionRequest>,
) -> ApiResult<Json<HearthConnection>> {
    let display_name = req.display_name.trim().to_string();
    if display_name.is_empty() {
        return Err(ApiError::bad_request("display_name is required"));
    }

    let conn_id = format!("conn-{}", Uuid::new_v4());
    let mut secret_refs = serde_json::Map::new();

    // Store all credentials strictly in EncryptedSqlVault.
    if let Some(creds) = req.credentials {
        for (field, value) in creds {
            let trimmed = value.trim();
            if trimmed.is_empty() {
                continue;
            }
            let vault_key = format!("connector.{conn_id}.{field}");
            state.vault.set(&vault_key, trimmed)?;
            secret_refs.insert(format!("{field}_key"), serde_json::Value::String(vault_key));
        }
    }

    let mut cfg_obj = req
        .config
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    if !secret_refs.is_empty() {
        cfg_obj.insert("vault_keys".to_string(), serde_json::Value::Object(secret_refs));
    }
    let config_json = serde_json::to_string(&cfg_obj)?;

    let now = Utc::now().to_rfc3339();
    let record = HearthConnection {
        id: conn_id,
        owner_user_id: user.id.clone(),
        connector_kind: req.connector_kind,
        display_name,
        status: ConnectionStatus::Healthy,
        last_sync_at: None,
        last_error: None,
        cursor_json: None,
        config_json,
        created_at: now.clone(),
        updated_at: now,
    };

    let db = state.lock_db()?;
    db.conn().execute(
        "INSERT INTO connections (
            id, owner_user_id, connector_kind, display_name, status,
            last_sync_at, last_error, cursor_json, config_json, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, NULL, NULL, NULL, ?6, ?7, ?8)",
        rusqlite::params![
            record.id,
            record.owner_user_id,
            record.connector_kind.as_str(),
            record.display_name,
            record.status.as_str(),
            record.config_json,
            record.created_at,
            record.updated_at,
        ],
    )?;

    Ok(Json(record))
}

async fn delete_connection(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let existing = {
        let db = state.lock_db()?;
        db.conn()
            .query_row(
                "SELECT id, owner_user_id, connector_kind, display_name, status,
                        last_sync_at, last_error, cursor_json, config_json, created_at, updated_at
                 FROM connections WHERE id = ?1",
                [&id],
                row_to_connection,
            )
            .optional()?
            .ok_or_else(|| ApiError::not_found(format!("connection '{id}' not found")))?
    };

    if existing.owner_user_id != user.id && user.role != UserRole::Admin {
        return Err(ApiError::forbidden(
            "only the connection owner or an admin can delete it",
        ));
    }

    // Purge any associated vault secrets.
    let prefix = format!("connector.{id}.");
    for key in state.vault.list_keys()? {
        if key.starts_with(&prefix) {
            let _ = state.vault.delete(&key);
        }
    }

    let db = state.lock_db()?;
    db.conn()
        .execute("DELETE FROM connections WHERE id = ?1", [&id])?;
    Ok(Json(serde_json::json!({ "deleted": true, "id": id })))
}

fn build_connector_for_record(
    state: &AppState,
    record: &HearthConnection,
) -> ApiResult<Arc<dyn FinanceConnector>> {
    if state.demo_mode {
        let mocks = state
            .demo_mocks
            .read()
            .map_err(|_| ApiError::internal("mock connectors lock poisoned"))?;
        return match record.connector_kind {
            ConnectorKind::Simplefin => {
                Ok(Arc::clone(&mocks.simplefin) as Arc<dyn FinanceConnector>)
            }
            ConnectorKind::Teller => Ok(Arc::clone(&mocks.teller) as Arc<dyn FinanceConnector>),
            ConnectorKind::Plaid => Ok(Arc::clone(&mocks.plaid) as Arc<dyn FinanceConnector>),
            ConnectorKind::Manual | ConnectorKind::Import => Err(ApiError::bad_request(
                "manual/import connections do not support remote sync",
            )),
        };
    }

    let local_only = state.local_only_mode();
    let secrets: Arc<dyn SecretStore> = Arc::clone(&state.vault) as Arc<dyn SecretStore>;
    let audit_db = Some(Arc::clone(&state.db));

    match record.connector_kind {
        ConnectorKind::Simplefin => {
            let cfg = SimpleFinConfig {
                access_url_secret_key: format!("connector.{}.access_url", record.id),
                default_lookback_days: 30,
            };
            let http = hearth_connectors::AuditedHttpClient::new(
                format!("simplefin-{}", record.id),
                local_only,
                audit_db,
            )?;
            Ok(Arc::new(SimpleFinConnector::new(cfg, secrets, http)))
        }
        ConnectorKind::Teller => {
            let cfg = TellerConfig {
                provider_id: format!("teller-{}", record.id),
                base_url: DEFAULT_TELLER_BASE_URL.to_string(),
                access_token_secret_key: format!("connector.{}.access_token", record.id),
                cert_secret_key: format!("connector.{}.cert_pem", record.id),
                key_secret_key: format!("connector.{}.key_pem", record.id),
            };
            Ok(Arc::new(TellerConnector::new(
                cfg, secrets, local_only, audit_db,
            )))
        }
        ConnectorKind::Plaid => {
            let cfg = PlaidConfig {
                environment: PlaidEnvironment::Production,
                base_url_override: None,
                client_id_secret_key: format!("connector.{}.client_id", record.id),
                secret_key: format!("connector.{}.secret", record.id),
                access_token_secret_key: format!("connector.{}.access_token", record.id),
            };
            let http = hearth_connectors::AuditedHttpClient::new(
                format!("plaid-{}", record.id),
                local_only,
                audit_db,
            )?;
            Ok(Arc::new(PlaidConnector::new(cfg, secrets, http)))
        }
        ConnectorKind::Manual | ConnectorKind::Import => Err(ApiError::bad_request(
            "manual/import connections do not support remote sync",
        )),
    }
}

async fn connection_health(
    State(state): State<AppState>,
    AuthUser(_user): AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<ConnectorHealth>> {
    let record = {
        let db = state.lock_db()?;
        db.conn()
            .query_row(
                "SELECT id, owner_user_id, connector_kind, display_name, status,
                        last_sync_at, last_error, cursor_json, config_json, created_at, updated_at
                 FROM connections WHERE id = ?1",
                [&id],
                row_to_connection,
            )
            .optional()?
            .ok_or_else(|| ApiError::not_found(format!("connection '{id}' not found")))?
    };

    let connector = build_connector_for_record(&state, &record)?;
    let health = match connector.health_check().await {
        Ok(h) => h,
        Err(err) => ConnectorHealth {
            status: err.to_connection_status(),
            message: Some(err.to_string()),
            latency_ms: 0,
        },
    };

    {
        let db = state.lock_db()?;
        let now = Utc::now().to_rfc3339();
        let last_err = if health.status == ConnectionStatus::Healthy {
            None
        } else {
            health.message.clone()
        };
        db.conn().execute(
            "UPDATE connections SET status = ?1, last_error = ?2, updated_at = ?3 WHERE id = ?4",
            rusqlite::params![health.status.as_str(), last_err, now, id],
        )?;
    }

    Ok(Json(health))
}

#[derive(Debug, Default, Serialize)]
pub struct SyncResult {
    pub added: usize,
    pub promoted_pending: usize,
    pub updated_accounts: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub connection_id: Option<String>,
}

fn serialize_top_ai_scores(scores: &BTreeMap<String, f64>) -> Option<String> {
    if scores.is_empty() {
        return None;
    }
    let mut pairs: Vec<(&String, &f64)> = scores.iter().collect();
    pairs.sort_by(|a, b| b.1.total_cmp(a.1));
    let top: BTreeMap<String, f64> = pairs
        .into_iter()
        .take(3)
        .map(|(k, &v)| (k.clone(), (v * 1000.0).round() / 1000.0))
        .collect();
    serde_json::to_string(&top).ok()
}

async fn run_connection_sync(
    state: &AppState,
    record: &HearthConnection,
) -> ApiResult<SyncResult> {
    let connector = build_connector_for_record(state, record)?;
    state.emit_event(
        "sync_started",
        serde_json::json!({ "connection_id": record.id, "display_name": record.display_name }),
    );

    let batch = match connector
        .sync_transactions(record.cursor_json.as_deref())
        .await
    {
        Ok(b) => b,
        Err(err) => {
            let status = err.to_connection_status();
            let now = Utc::now().to_rfc3339();
            if let Ok(db) = state.lock_db() {
                let _ = db.conn().execute(
                    "UPDATE connections SET status = ?1, last_error = ?2, updated_at = ?3 WHERE id = ?4",
                    rusqlite::params![status.as_str(), err.to_string(), now, record.id],
                );
            }
            state.emit_event(
                "sync_error",
                serde_json::json!({
                    "connection_id": record.id,
                    "status": status,
                    "error": err.to_string(),
                }),
            );
            return Err(ApiError::from(err));
        }
    };

    let now = Utc::now();
    let now_str = now.to_rfc3339();
    let today = now.format("%Y-%m-%d").to_string();

    let mut result = SyncResult {
        added: 0,
        promoted_pending: 0,
        updated_accounts: 0,
        connection_id: Some(record.id.clone()),
    };

    let mut newly_synced_account_ids: Vec<String> = Vec::new();

    {
        let db = state.lock_db()?;
        let conn = db.conn();
        let mut ext_to_local_acct: HashMap<String, String> = HashMap::new();

        for acct in &batch.accounts {
            let existing_id: Option<String> = conn
                .query_row(
                    "SELECT id FROM accounts WHERE connection_id = ?1 AND external_id = ?2",
                    rusqlite::params![record.id, acct.external_id],
                    |r| r.get(0),
                )
                .optional()?;

            let local_id = if let Some(id) = existing_id {
                conn.execute(
                    "UPDATE accounts
                     SET name = ?1, mask = ?2, institution_name = ?3,
                         current_balance_cents = ?4, available_balance_cents = ?5, updated_at = ?6
                     WHERE id = ?7",
                    rusqlite::params![
                        acct.name,
                        acct.mask,
                        acct.institution_name,
                        acct.current_balance_cents,
                        acct.available_balance_cents,
                        now_str,
                        id,
                    ],
                )?;
                id
            } else {
                let id = format!("acct-{}", Uuid::new_v4());
                conn.execute(
                    "INSERT INTO accounts (
                        id, connection_id, owner_user_id, visibility, external_id, name, mask,
                        institution_name, account_type, account_subtype, currency,
                        current_balance_cents, available_balance_cents, is_manual, is_hidden,
                        created_at, updated_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, 0, 0, ?14, ?15)",
                    rusqlite::params![
                        id,
                        record.id,
                        record.owner_user_id,
                        AccountVisibility::Shared.as_str(),
                        acct.external_id,
                        acct.name,
                        acct.mask,
                        acct.institution_name,
                        acct.account_type.as_str(),
                        acct.account_subtype,
                        acct.currency,
                        acct.current_balance_cents,
                        acct.available_balance_cents,
                        now_str,
                        now_str,
                    ],
                )?;
                id
            };

            conn.execute(
                "INSERT INTO account_balances (id, account_id, as_of_date, balance_cents, source)
                 VALUES (?1, ?2, ?3, ?4, 'sync')
                 ON CONFLICT(account_id, as_of_date) DO UPDATE SET balance_cents = excluded.balance_cents",
                rusqlite::params![
                    format!("bal-{}", Uuid::new_v4()),
                    local_id,
                    today,
                    acct.current_balance_cents,
                ],
            )?;

            ext_to_local_acct.insert(acct.external_id.clone(), local_id.clone());
            newly_synced_account_ids.push(local_id);
            result.updated_accounts += 1;
        }

        // Group incoming transactions by local account ID and reconcile.
        let mut by_acct: HashMap<String, Vec<hearth_connectors::ConnectorTransaction>> =
            HashMap::new();
        for tx in &batch.transactions {
            if let Some(local_id) = ext_to_local_acct.get(&tx.account_external_id) {
                by_acct.entry(local_id.clone()).or_default().push(tx.clone());
            }
        }

        let rec_cfg = ReconcileConfig::default();
        for (acct_id, txs) in by_acct {
            let summary = apply_reconciliation_to_db(
                conn,
                &acct_id,
                &txs,
                &batch.removed_external_ids,
                &rec_cfg,
            )?;
            result.added += summary.inserted;
            result.promoted_pending += summary.promoted_pending;
        }

        conn.execute(
            "UPDATE connections
             SET status = 'healthy', last_sync_at = ?1, last_error = NULL,
                 cursor_json = COALESCE(?2, cursor_json), updated_at = ?1
             WHERE id = ?3",
            rusqlite::params![now_str, batch.next_cursor, record.id],
        )?;
    }

    // Post-sync pipeline: deterministic rules first, then DecisionProvider for uncategorized txs.
    if result.added > 0 {
        let (rules, categories, uncategorized_txs, threshold) = {
            let db = state.lock_db()?;
            let conn = db.conn();
            let rules = load_all_rules(conn)?;
            let categories = load_all_categories(conn)?;
            let mut stmt = conn.prepare(
                "SELECT id, account_id, external_id, fingerprint, posted_date,
                        authorized_date, amount_cents, currency, raw_name, merchant_name,
                        category_id, notes, is_pending, is_reviewed, is_hidden,
                        is_transfer, transfer_pair_id, parent_transaction_id,
                        ai_confidence, ai_provider_id, ai_suggested_category_id,
                        user_locked_category, created_at, updated_at,
                        ai_scores_json, ai_privacy_scope, ai_latency_ms
                 FROM transactions
                 WHERE category_id IS NULL AND user_locked_category = 0 AND is_hidden = 0
                 ORDER BY created_at DESC LIMIT 100",
            )?;
            let txs = stmt
                .query_map([], row_to_transaction)?
                .collect::<Result<Vec<_>, _>>()?;
            let threshold = state
                .config
                .read()
                .map(|c| c.ai.decision.auto_apply_threshold)
                .unwrap_or(0.85);
            (rules, categories, txs, threshold)
        };

        let decision_provider = state
            .decision_provider
            .read()
            .map_err(|_| ApiError::internal("decision provider lock poisoned"))?
            .clone();

        for tx in uncategorized_txs {
            if !newly_synced_account_ids.contains(&tx.account_id) {
                continue;
            }
            let app = apply_rules(&rules, &tx)?;
            let rule_matched = !app.matched_rule_ids.is_empty();
            if rule_matched {
                let db = state.lock_db()?;
                let now_u = Utc::now().to_rfc3339();
                db.conn().execute(
                    "UPDATE transactions
                     SET category_id = ?1, merchant_name = ?2, is_hidden = ?3, is_reviewed = ?4, updated_at = ?5
                     WHERE id = ?6",
                    rusqlite::params![
                        app.transaction.category_id,
                        app.transaction.merchant_name,
                        i32::from(app.transaction.is_hidden),
                        i32::from(app.transaction.is_reviewed),
                        now_u,
                        tx.id,
                    ],
                )?;
                continue;
            }

            if let Ok(outcome) = categorize_transaction(
                decision_provider.as_ref(),
                &tx,
                &categories,
                false,
                threshold,
            )
            .await
            {
                let db = state.lock_db()?;
                let now_u = Utc::now().to_rfc3339();
                match outcome {
                    CategorizationOutcome::AutoApplied {
                        category_id,
                        confidence,
                        provider_id,
                        response,
                    } => {
                        let scores_json = serialize_top_ai_scores(&response.scores);
                        let scope_str = response.privacy_scope.as_str();
                        let latency_ms = i64::try_from(response.latency_ms).unwrap_or(0);
                        db.conn().execute(
                            "UPDATE transactions
                             SET category_id = ?1, ai_confidence = ?2, ai_provider_id = ?3,
                                 ai_scores_json = ?4, ai_privacy_scope = ?5, ai_latency_ms = ?6,
                                 updated_at = ?7
                             WHERE id = ?8 AND user_locked_category = 0",
                            rusqlite::params![
                                category_id,
                                confidence,
                                provider_id,
                                scores_json,
                                scope_str,
                                latency_ms,
                                now_u,
                                tx.id
                            ],
                        )?;
                    }
                    CategorizationOutcome::NeedsTriage {
                        suggested_category_id,
                        confidence,
                        provider_id,
                        response,
                    } => {
                        let scores_json = serialize_top_ai_scores(&response.scores);
                        let scope_str = response.privacy_scope.as_str();
                        let latency_ms = i64::try_from(response.latency_ms).unwrap_or(0);
                        db.conn().execute(
                            "UPDATE transactions
                             SET ai_suggested_category_id = ?1, ai_confidence = ?2, ai_provider_id = ?3,
                                 ai_scores_json = ?4, ai_privacy_scope = ?5, ai_latency_ms = ?6,
                                 updated_at = ?7
                             WHERE id = ?8 AND user_locked_category = 0",
                            rusqlite::params![
                                suggested_category_id,
                                confidence,
                                provider_id,
                                scores_json,
                                scope_str,
                                latency_ms,
                                now_u,
                                tx.id
                            ],
                        )?;
                    }
                    CategorizationOutcome::SkippedUserLocked
                    | CategorizationOutcome::SkippedRuleMatched => {}
                }
            }
        }
    }

    state.emit_event(
        "sync_completed",
        serde_json::json!({
            "connection_id": record.id,
            "added": result.added,
            "promoted_pending": result.promoted_pending,
            "updated_accounts": result.updated_accounts,
        }),
    );

    Ok(result)
}

async fn sync_single_connection(
    State(state): State<AppState>,
    AuthUser(_user): AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<SyncResult>> {
    let record = {
        let db = state.lock_db()?;
        db.conn()
            .query_row(
                "SELECT id, owner_user_id, connector_kind, display_name, status,
                        last_sync_at, last_error, cursor_json, config_json, created_at, updated_at
                 FROM connections WHERE id = ?1",
                [&id],
                row_to_connection,
            )
            .optional()?
            .ok_or_else(|| ApiError::not_found(format!("connection '{id}' not found")))?
    };

    let res = run_connection_sync(&state, &record).await?;
    Ok(Json(res))
}

async fn sync_all_connections(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
) -> ApiResult<Json<SyncResult>> {
    let connections = {
        let db = state.lock_db()?;
        let mut stmt = if user.role == UserRole::Admin {
            db.conn().prepare(
                "SELECT id, owner_user_id, connector_kind, display_name, status,
                        last_sync_at, last_error, cursor_json, config_json, created_at, updated_at
                 FROM connections WHERE connector_kind IN ('simplefin', 'teller', 'plaid')",
            )?
        } else {
            db.conn().prepare(
                "SELECT id, owner_user_id, connector_kind, display_name, status,
                        last_sync_at, last_error, cursor_json, config_json, created_at, updated_at
                 FROM connections
                 WHERE owner_user_id = ?1 AND connector_kind IN ('simplefin', 'teller', 'plaid')",
            )?
        };
        if user.role == UserRole::Admin {
            stmt.query_map([], row_to_connection)?
                .collect::<Result<Vec<_>, _>>()?
        } else {
            stmt.query_map([&user.id], row_to_connection)?
                .collect::<Result<Vec<_>, _>>()?
        }
    };

    let mut total = SyncResult::default();
    for conn_rec in &connections {
        if let Ok(res) = run_connection_sync(&state, conn_rec).await {
            total.added += res.added;
            total.promoted_pending += res.promoted_pending;
            total.updated_accounts += res.updated_accounts;
        }
    }

    Ok(Json(total))
}
