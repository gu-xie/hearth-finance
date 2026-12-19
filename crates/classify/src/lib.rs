//! DecisionProvider router (`jev`, `jev_compatible`, `logprob`, `off`, `fallback`,
//! `compare`, and `mock`) and finance decision tasks.
//!
//! Security & privacy invariants enforced on every outbound provider:
//! - Automatic HTTP redirects are strictly disabled (`reqwest::redirect::Policy::none()`).
//! - When `local_only_mode = true`, any `external_host` endpoint is blocked before leaving
//!   the server and recorded in `network_log` with `privacy_scope = "blocked"`.
//! - Every outbound request is audited in `network_log` with sanitized URLs (no query-string
//!   or userinfo secrets).
//! - API keys are read exclusively from `SecretStore` and zeroized on drop.

pub mod discovery;
pub mod gemini;
pub mod heuristics;
pub mod jev;
pub mod logprob;
pub mod mock;
pub mod router;
pub mod tasks;

use async_trait::async_trait;
use hearth_core::db::Database;
use hearth_core::privacy::{
    check_outbound_allowed, NetworkLogger, PrivacyError, RecordNetworkRequest, UrlClassification,
};
use hearth_core::types::{DecisionRequest, DecisionResponse, NetworkPurpose, PrivacyScope};
use hearth_core::vault::VaultError;
use reqwest::redirect::Policy;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use thiserror::Error;

pub use discovery::{
    fetch_provider_models, models_url_for_endpoint, parse_scan_target, probe_provider_models,
    scan_ai_servers, AiDiscoveryResult, AiServerKind, DiscoveredAiServer, ModelProbeResult,
};
pub use gemini::{
    GeminiDecisionProvider, DEFAULT_GEMINI_DECISIONS_ENDPOINT, DEFAULT_GEMINI_DECISION_MODEL,
};
pub use jev::{JevProvider, DEFAULT_JEV_ENDPOINT, DEFAULT_JEV_MODEL};
pub use logprob::LogprobProvider;
pub use mock::MockDecisionProvider;
pub use router::{
    build_decision_router, CompareMetrics, CompareRouter, FallbackRouter, OffProvider,
};
pub use heuristics::{
    build_category_criteria, classify_deterministic, select_candidate_categories,
    DeterministicMatch, TransactionAccountContext,
};
pub use tasks::{
    categorize_transaction, categorize_transaction_with_context, confirm_duplicate_or_transfer,
    score_anomaly, CategorizationOutcome,
};

#[derive(Debug, Error)]
pub enum ClassifyError {
    #[error("decision provider is disabled (mode = off)")]
    ProviderDisabled,
    #[error("outbound request to external host '{host}' blocked by local_only_mode")]
    BlockedByLocalOnly { host: String },
    #[error("invalid endpoint URL: {0}")]
    InvalidEndpoint(String),
    #[error("invalid decision request: {0}")]
    InvalidRequest(String),
    #[error("missing secret '{0}' in vault")]
    MissingSecret(String),
    #[error("vault error: {0}")]
    Vault(#[from] VaultError),
    #[error("privacy error: {0}")]
    Privacy(#[from] PrivacyError),
    #[error("HTTP error: {0}")]
    Http(#[from] reqwest::Error),
    #[error("provider returned HTTP {status}: {body}")]
    HttpStatus { status: u16, body: String },
    #[error("invalid provider response: {0}")]
    InvalidResponse(String),
    #[error("router configuration error: {0}")]
    Config(String),
}

/// Unified async trait implemented by all decision providers and routers.
#[async_trait]
pub trait DecisionProvider: Send + Sync {
    fn provider_id(&self) -> &str;
    fn privacy_scope(&self) -> PrivacyScope;
    async fn decide(&self, req: &DecisionRequest) -> Result<DecisionResponse, ClassifyError>;
    async fn health_check(&self) -> Result<(), ClassifyError>;
}

/// Sink for persisting sanitized outbound network audit records into `network_log`.
pub trait NetworkAuditSink: Send + Sync {
    fn record(&self, req: RecordNetworkRequest);
}

/// SQLCipher-backed `NetworkAuditSink` writing directly to `network_log`.
pub struct DbNetworkAuditSink {
    db: Arc<Mutex<Database>>,
}

impl DbNetworkAuditSink {
    pub fn new(db: Arc<Mutex<Database>>) -> Self {
        Self { db }
    }
}

impl NetworkAuditSink for DbNetworkAuditSink {
    fn record(&self, req: RecordNetworkRequest) {
        if let Ok(guard) = self.db.lock() {
            if let Err(err) = NetworkLogger::record(guard.conn(), req) {
                tracing::warn!(error = %err, "failed to record network_log entry");
            }
        }
    }
}

/// Builds a `reqwest::Client` with automatic HTTP redirects strictly disabled.
pub(crate) fn build_no_redirect_client(timeout_ms: u64) -> Result<reqwest::Client, ClassifyError> {
    reqwest::Client::builder()
        .redirect(Policy::none())
        .timeout(Duration::from_millis(timeout_ms.max(500)))
        .build()
        .map_err(ClassifyError::Http)
}

/// Enforces `local_only_mode` for an outbound endpoint. If blocked, records a
/// `privacy_scope = "blocked"` row in `network_log` before returning an error.
pub(crate) fn enforce_outbound_policy(
    endpoint: &str,
    local_only_mode: bool,
    provider_id: &str,
    method: &str,
    purpose: NetworkPurpose,
    audit: Option<&Arc<dyn NetworkAuditSink>>,
) -> Result<UrlClassification, ClassifyError> {
    match check_outbound_allowed(endpoint, local_only_mode) {
        Ok(classified) => Ok(classified),
        Err(PrivacyError::BlockedByLocalOnly { host }) => {
            if let Some(sink) = audit {
                sink.record(RecordNetworkRequest {
                    purpose,
                    provider_id: provider_id.to_string(),
                    method: method.to_string(),
                    raw_url: endpoint.to_string(),
                    status_code: None,
                    bytes_sent: 0,
                    bytes_received: 0,
                    duration_ms: 0,
                    blocked: true,
                    error: Some(format!(
                        "blocked by local_only_mode (external host '{host}')"
                    )),
                });
            }
            Err(ClassifyError::BlockedByLocalOnly { host })
        }
        Err(err) => Err(ClassifyError::Privacy(err)),
    }
}
