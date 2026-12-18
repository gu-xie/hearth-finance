//! AI Decision & Insights status/config (never exposing raw API keys),
//! health check, decision test, grounded Financial Q&A, and plain-English rule drafter.

use crate::auth::AuthUser;
use crate::db_helpers::{load_all_categories, load_visible_transactions, require_admin};
use crate::error::{ApiError, ApiResult};
use crate::state::AppState;
use axum::extract::State;
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::Utc;
use hearth_classify::{
    fetch_provider_models, parse_scan_target, scan_ai_servers, AiDiscoveryResult,
    DbNetworkAuditSink, NetworkAuditSink, DEFAULT_GEMINI_DECISIONS_ENDPOINT,
    DEFAULT_GEMINI_DECISION_MODEL,
};
use hearth_core::config::{DecisionEndpointConfig, DecisionRouterMode};
use hearth_core::privacy::classify_url;
use hearth_core::types::{
    DecisionRequest, DecisionResponse, InsightsAnswer, PrivacyScope, RuleActions, RuleConditions,
    RuleDryRunResult,
};
use hearth_core::vault::SecretStore;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/ai/status", get(get_ai_status))
        .route("/ai/config", patch(update_ai_config))
        .route("/ai/health", get(ai_health))
        .route("/ai/discover", post(discover_ai_servers))
        .route("/ai/models", post(list_ai_models))
        .route("/ai/test-decision", post(test_ai_decision))
        .route("/ai/ask", post(ask_hearth))
        .route("/ai/draft-rule", post(draft_rule))
}

#[derive(Debug, Clone, Serialize)]
pub struct AiProviderProfile {
    pub id: String,
    pub role: &'static str,
    pub name: String,
    pub kind: String,
    pub endpoint: String,
    pub host: String,
    pub model: String,
    pub privacy_scope: PrivacyScope,
    pub enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto_apply_threshold: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AiStatus {
    pub local_only_mode: bool,
    pub decision_profile: AiProviderProfile,
    pub insights_profile: AiProviderProfile,
    pub shadow_profile: Option<AiProviderProfile>,
}

fn host_and_scope(endpoint: &str) -> (String, PrivacyScope) {
    match classify_url(endpoint) {
        Ok(c) => (c.host, c.scope),
        Err(_) => ("127.0.0.1".to_string(), PrivacyScope::OnThisHost),
    }
}

fn build_ai_status(state: &AppState) -> ApiResult<AiStatus> {
    let cfg = state
        .config
        .read()
        .map_err(|_| ApiError::internal("config lock poisoned"))?
        .clone();

    let decision_profile = if let Some(ref primary) = cfg.ai.decision.primary {
        let (host, scope) = host_and_scope(&primary.endpoint);
        AiProviderProfile {
            id: primary.provider_id.clone(),
            role: "decision",
            name: primary.provider_id.clone(),
            kind: format!("{:?}", primary.kind).to_ascii_lowercase(),
            endpoint: primary.endpoint.clone(),
            host,
            model: primary.model.clone(),
            privacy_scope: scope,
            enabled: cfg.ai.decision.mode != DecisionRouterMode::Off,
            auto_apply_threshold: Some(cfg.ai.decision.auto_apply_threshold),
        }
    } else if state.demo_mode {
        AiProviderProfile {
            id: "mock-decision".to_string(),
            role: "decision",
            name: "Local Decision Engine (Demo)".to_string(),
            kind: "jev_compatible".to_string(),
            endpoint: "http://127.0.0.1:8787/v1/decide".to_string(),
            host: "127.0.0.1".to_string(),
            model: "hearth-mock-v1".to_string(),
            privacy_scope: PrivacyScope::OnThisHost,
            enabled: true,
            auto_apply_threshold: Some(cfg.ai.decision.auto_apply_threshold),
        }
    } else {
        AiProviderProfile {
            id: "off".to_string(),
            role: "decision",
            name: "Disabled".to_string(),
            kind: "off".to_string(),
            endpoint: String::new(),
            host: "127.0.0.1".to_string(),
            model: String::new(),
            privacy_scope: PrivacyScope::OnThisHost,
            enabled: false,
            auto_apply_threshold: Some(cfg.ai.decision.auto_apply_threshold),
        }
    };

    let (ins_host, ins_scope) = host_and_scope(&cfg.ai.insights.endpoint);
    let insights_profile = if cfg.ai.insights.enabled {
        AiProviderProfile {
            id: cfg.ai.insights.provider_id.clone(),
            role: "insights",
            name: cfg.ai.insights.provider_id.clone(),
            kind: "openai_compatible".to_string(),
            endpoint: cfg.ai.insights.endpoint.clone(),
            host: ins_host,
            model: cfg.ai.insights.model.clone(),
            privacy_scope: ins_scope,
            enabled: true,
            auto_apply_threshold: None,
        }
    } else {
        AiProviderProfile {
            id: "mock-insights".to_string(),
            role: "insights",
            name: "Local Grounded Insights (SQLCipher)".to_string(),
            kind: "local_grounded".to_string(),
            endpoint: "http://127.0.0.1:11434/v1".to_string(),
            host: "127.0.0.1".to_string(),
            model: cfg.ai.insights.model.clone(),
            privacy_scope: PrivacyScope::OnThisHost,
            enabled: true,
            auto_apply_threshold: None,
        }
    };

    let shadow_profile = cfg.ai.decision.shadow.as_ref().map(|s| {
        let (host, scope) = host_and_scope(&s.endpoint);
        AiProviderProfile {
            id: s.provider_id.clone(),
            role: "decision",
            name: s.provider_id.clone(),
            kind: format!("{:?}", s.kind).to_ascii_lowercase(),
            endpoint: s.endpoint.clone(),
            host,
            model: s.model.clone(),
            privacy_scope: scope,
            enabled: true,
            auto_apply_threshold: None,
        }
    });

    Ok(AiStatus {
        local_only_mode: cfg.privacy.local_only_mode,
        decision_profile,
        insights_profile,
        shadow_profile,
    })
}

async fn get_ai_status(
    State(state): State<AppState>,
    AuthUser(_user): AuthUser,
) -> ApiResult<Json<AiStatus>> {
    Ok(Json(build_ai_status(&state)?))
}

#[derive(Debug, Deserialize)]
struct UpdateAiConfigRequest {
    decision_mode: Option<DecisionRouterMode>,
    decision_endpoint: Option<String>,
    decision_model: Option<String>,
    decision_provider_id: Option<String>,
    decision_api_key: Option<String>,
    auto_apply_threshold: Option<f64>,
    insights_enabled: Option<bool>,
    insights_endpoint: Option<String>,
    insights_model: Option<String>,
    insights_provider_id: Option<String>,
    insights_api_key: Option<String>,
}

async fn update_ai_config(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(req): Json<UpdateAiConfigRequest>,
) -> ApiResult<Json<AiStatus>> {
    require_admin(&user)?;

    if let Some(t) = req.auto_apply_threshold {
        if !(0.0..=1.0).contains(&t) {
            return Err(ApiError::bad_request(
                "auto_apply_threshold must be between 0.0 and 1.0",
            ));
        }
    }

    // Store any supplied API keys strictly in EncryptedSqlVault.
    let mut decision_secret_key = None;
    if let Some(ref key) = req.decision_api_key {
        if !key.trim().is_empty() {
            let k = "ai.decision.primary.api_key".to_string();
            state.vault.set(&k, key.trim())?;
            decision_secret_key = Some(k);
        }
    }
    let mut insights_secret_key = None;
    if let Some(ref key) = req.insights_api_key {
        if !key.trim().is_empty() {
            let k = "ai.insights.api_key".to_string();
            state.vault.set(&k, key.trim())?;
            insights_secret_key = Some(k);
        }
    }

    {
        let mut cfg = state
            .config
            .write()
            .map_err(|_| ApiError::internal("config lock poisoned"))?;
        if let Some(mode) = req.decision_mode {
            cfg.ai.decision.mode = mode;
        }
        if let Some(t) = req.auto_apply_threshold {
            cfg.ai.decision.auto_apply_threshold = t;
        }
        if req.decision_endpoint.is_some()
            || req.decision_model.is_some()
            || req.decision_provider_id.is_some()
            || decision_secret_key.is_some()
        {
            let existing = cfg.ai.decision.primary.clone();
            let resolved_kind = req
                .decision_mode
                .or_else(|| existing.as_ref().map(|e| e.kind))
                .unwrap_or(DecisionRouterMode::JevCompatible);
            let default_endpoint = if resolved_kind == DecisionRouterMode::Gemini {
                DEFAULT_GEMINI_DECISIONS_ENDPOINT
            } else {
                "http://127.0.0.1:8787/v1/decide"
            };
            let default_model = if resolved_kind == DecisionRouterMode::Gemini {
                DEFAULT_GEMINI_DECISION_MODEL
            } else {
                "clef-finance-v1"
            };
            cfg.ai.decision.primary = Some(DecisionEndpointConfig {
                provider_id: req
                    .decision_provider_id
                    .or_else(|| existing.as_ref().map(|e| e.provider_id.clone()))
                    .unwrap_or_else(|| "custom-decision".to_string()),
                kind: resolved_kind,
                endpoint: req
                    .decision_endpoint
                    .or_else(|| existing.as_ref().map(|e| e.endpoint.clone()))
                    .unwrap_or_else(|| default_endpoint.to_string()),
                model: req
                    .decision_model
                    .or_else(|| existing.as_ref().map(|e| e.model.clone()))
                    .unwrap_or_else(|| default_model.to_string()),
                secret_key_name: decision_secret_key
                    .or_else(|| existing.and_then(|e| e.secret_key_name)),
            });
        }
        if let Some(enabled) = req.insights_enabled {
            cfg.ai.insights.enabled = enabled;
        }
        if let Some(ep) = req.insights_endpoint {
            cfg.ai.insights.endpoint = ep;
        }
        if let Some(model) = req.insights_model {
            cfg.ai.insights.model = model;
        }
        if let Some(pid) = req.insights_provider_id {
            cfg.ai.insights.provider_id = pid;
        }
        if let Some(sk) = insights_secret_key {
            cfg.ai.insights.secret_key_name = Some(sk);
        }
    }

    state.rebuild_ai_providers()?;
    Ok(Json(build_ai_status(&state)?))
}

#[derive(Debug, Deserialize)]
struct DiscoverAiRequest {
    host: Option<String>,
}

async fn discover_ai_servers(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    body: Option<Json<DiscoverAiRequest>>,
) -> ApiResult<Json<AiDiscoveryResult>> {
    require_admin(&user)?;
    let host = body.and_then(|Json(b)| b.host);
    let target = parse_scan_target(host.as_deref()).map_err(ApiError::bad_request)?;
    let audit: Arc<dyn NetworkAuditSink> = Arc::new(DbNetworkAuditSink::new(state.db.clone()));
    let result = scan_ai_servers(&target, Some(&audit)).await;
    Ok(Json(result))
}

#[derive(Debug, Deserialize)]
struct ListAiModelsRequest {
    endpoint: String,
    api_key: Option<String>,
    role: Option<String>,
}

#[derive(Debug, Serialize)]
struct ListAiModelsResponse {
    models: Vec<String>,
}

async fn list_ai_models(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(req): Json<ListAiModelsRequest>,
) -> ApiResult<Json<ListAiModelsResponse>> {
    require_admin(&user)?;
    let local_only = state.local_only_mode();
    let inline_key = req.api_key.as_deref().map(str::trim).filter(|k| !k.is_empty());
    let stored_key = if inline_key.is_none() {
        let vault_key_name = match req.role.as_deref() {
            Some("insights") => "ai.insights.api_key",
            _ => "ai.decision.primary.api_key",
        };
        state.vault.get(vault_key_name).ok().flatten()
    } else {
        None
    };
    let effective_key = inline_key.or_else(|| stored_key.as_deref().map(String::as_str));
    let audit: Arc<dyn NetworkAuditSink> = Arc::new(DbNetworkAuditSink::new(state.db.clone()));
    let models = fetch_provider_models(&req.endpoint, effective_key, local_only, Some(&audit))
        .await
        .map_err(|e| ApiError::bad_request(e.to_string()))?;
    Ok(Json(ListAiModelsResponse { models }))
}

async fn ai_health(
    State(state): State<AppState>,
    AuthUser(_user): AuthUser,
) -> ApiResult<Json<serde_json::Value>> {
    let dec = state
        .decision_provider
        .read()
        .map_err(|_| ApiError::internal("decision provider lock poisoned"))?
        .clone();
    let ins = state
        .insights_provider
        .read()
        .map_err(|_| ApiError::internal("insights provider lock poisoned"))?
        .clone();

    let dec_res = dec.health_check().await;
    let ins_res = ins.health_check().await;

    Ok(Json(serde_json::json!({
        "decision": {
            "provider_id": dec.provider_id(),
            "privacy_scope": dec.privacy_scope(),
            "healthy": dec_res.is_ok(),
            "error": dec_res.err().map(|e| e.to_string()),
        },
        "insights": {
            "provider_id": ins.provider_id(),
            "privacy_scope": ins.privacy_scope(),
            "healthy": ins_res.is_ok(),
            "error": ins_res.err().map(|e| e.to_string()),
        }
    })))
}

async fn test_ai_decision(
    State(state): State<AppState>,
    AuthUser(_user): AuthUser,
    Json(req): Json<DecisionRequest>,
) -> ApiResult<Json<DecisionResponse>> {
    let dec = state
        .decision_provider
        .read()
        .map_err(|_| ApiError::internal("decision provider lock poisoned"))?
        .clone();
    let resp = dec.decide(&req).await?;
    Ok(Json(resp))
}

#[derive(Debug, Deserialize)]
struct AskRequest {
    question: String,
}

async fn ask_hearth(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(req): Json<AskRequest>,
) -> ApiResult<Json<InsightsAnswer>> {
    let q = req.question.trim();
    if q.is_empty() {
        return Err(ApiError::bad_request("question must not be empty"));
    }
    let ins = state
        .insights_provider
        .read()
        .map_err(|_| ApiError::internal("insights provider lock poisoned"))?
        .clone();
    let today = Utc::now().date_naive();
    let answer = ins.ask(q, &user.id, today).await?;
    Ok(Json(answer))
}

#[derive(Debug, Deserialize)]
struct DraftRuleRequest {
    prompt: String,
}

#[derive(Debug, Serialize)]
pub struct DraftRulePayload {
    pub name: String,
    pub priority: i32,
    pub is_enabled: bool,
    pub conditions: RuleConditions,
    pub actions: RuleActions,
    pub stop_processing: bool,
}

#[derive(Debug, Serialize)]
pub struct DraftRuleResponse {
    pub rule: DraftRulePayload,
    pub dry_run: RuleDryRunResult,
    pub provider_id: String,
    pub privacy_scope: PrivacyScope,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
}

async fn draft_rule(
    State(state): State<AppState>,
    AuthUser(user): AuthUser,
    Json(req): Json<DraftRuleRequest>,
) -> ApiResult<Json<DraftRuleResponse>> {
    let prompt = req.prompt.trim();
    if prompt.is_empty() {
        return Err(ApiError::bad_request("prompt must not be empty"));
    }

    let (categories, txs) = {
        let db = state.lock_db()?;
        (
            load_all_categories(db.conn())?,
            load_visible_transactions(db.conn(), &user.id)?,
        )
    };

    let ins = state
        .insights_provider
        .read()
        .map_err(|_| ApiError::internal("insights provider lock poisoned"))?
        .clone();

    let drafted = ins.draft_rule(prompt, &categories, &txs).await?;
    Ok(Json(DraftRuleResponse {
        rule: DraftRulePayload {
            name: drafted.rule.name,
            priority: drafted.rule.priority,
            is_enabled: drafted.rule.is_enabled,
            conditions: drafted.rule.conditions,
            actions: drafted.rule.actions,
            stop_processing: drafted.rule.stop_processing,
        },
        dry_run: drafted.dry_run,
        provider_id: drafted.provider_id,
        privacy_scope: drafted.privacy_scope,
        host: Some("127.0.0.1".to_string()),
    }))
}
