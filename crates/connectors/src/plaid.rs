//! Plaid BYO read-only connector (`/link/token/create`, `/item/public_token/exchange`,
//! `/accounts/get`, and cursor-based `/transactions/sync`).
//!
//! Credentials (`client_id`, `secret`, `access_token`) are loaded exclusively from
//! [`SecretStore`] and zeroized on drop. All HTTP requests flow through [`AuditedHttpClient`]
//! with `Policy::none()` and full `network_log` auditing.

use crate::{
    AuditedHttpClient, ConnectorAccount, ConnectorError, ConnectorHealth, ConnectorSyncBatch,
    ConnectorTransaction, FinanceConnector,
};
use async_trait::async_trait;
use hearth_core::types::{AccountType, ConnectionStatus, ConnectorKind, NetworkPurpose};
use hearth_core::vault::SecretStore;
use reqwest::header::{HeaderMap, HeaderValue, AUTHORIZATION};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use zeroize::Zeroizing;

/// Plaid deployment environment.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlaidEnvironment {
    Sandbox,
    Development,
    Production,
}

impl PlaidEnvironment {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Sandbox => "sandbox",
            Self::Development => "development",
            Self::Production => "production",
        }
    }

    pub fn from_str_lossy(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "sandbox" => Self::Sandbox,
            "development" => Self::Development,
            _ => Self::Production,
        }
    }

    pub fn base_url(&self) -> &'static str {
        match self {
            Self::Sandbox => "https://sandbox.plaid.com",
            Self::Development => "https://development.plaid.com",
            Self::Production => "https://production.plaid.com",
        }
    }
}

/// Configuration for a Plaid connection (references vault secret keys only).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlaidConfig {
    pub environment: PlaidEnvironment,
    /// Optional custom base URL override (managed vault proxy URL or local mock server).
    #[serde(default)]
    pub base_url_override: Option<String>,
    /// Vault key holding the Plaid `client_id` (unused when `managed_proxy` is true).
    #[serde(default)]
    pub client_id_secret_key: String,
    /// Vault key holding the Plaid `secret` (unused when `managed_proxy` is true).
    #[serde(default)]
    pub secret_key: String,
    /// Vault key holding the item `access_token`.
    pub access_token_secret_key: String,
    /// Optional human-readable institution name (e.g. `"Chase"`) applied to synced accounts.
    #[serde(default)]
    pub institution_name: Option<String>,
    /// When true, authenticates with a bearer token against the stateless cloud Plaid proxy
    /// instead of reading `client_id`/`secret` from the local vault.
    #[serde(default)]
    pub managed_proxy: bool,
}

impl PlaidConfig {
    pub fn base_url(&self) -> &str {
        self.base_url_override
            .as_deref()
            .map(|u| u.trim_end_matches('/'))
            .unwrap_or_else(|| self.environment.base_url())
    }
}

/// Result of exchanging a Plaid Link `public_token` for an `access_token` (stored in vault).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlaidExchangeResult {
    pub item_id: String,
}

/// Options for creating a read-only Plaid Link token (new item or update mode).
#[derive(Debug, Clone, Default)]
pub struct PlaidLinkTokenOptions<'a> {
    pub client_user_id: &'a str,
    pub client_name: &'a str,
    /// Optional HTTPS OAuth redirect URI (for mobile/Safari OAuth banks like Chase).
    pub redirect_uri: Option<&'a str>,
    /// Optional Plaid `institution_id` (e.g. `"ins_56"`) to open directly to that institution.
    pub institution_id: Option<&'a str>,
    /// When `true`, initializes Link in update mode using the stored `access_token`
    /// (to re-authenticate an existing item without creating duplicates).
    pub update_mode: bool,
}

/// Read-only Plaid connector (supports direct BYO credentials and stateless managed proxy).
pub struct PlaidConnector {
    config: PlaidConfig,
    secret_store: Arc<dyn SecretStore>,
    http: AuditedHttpClient,
    bearer_token: Option<Zeroizing<String>>,
}

impl PlaidConnector {
    pub fn new(
        config: PlaidConfig,
        secret_store: Arc<dyn SecretStore>,
        http: AuditedHttpClient,
    ) -> Self {
        Self {
            config,
            secret_store,
            http,
            bearer_token: None,
        }
    }

    /// Attaches a vault bearer token used when `config.managed_proxy` is enabled.
    pub fn with_bearer_token(mut self, token: impl Into<String>) -> Self {
        self.bearer_token = Some(Zeroizing::new(token.into()));
        self
    }

    fn load_client_creds(&self) -> Result<(Zeroizing<String>, Zeroizing<String>), ConnectorError> {
        let client_id = self
            .secret_store
            .get(&self.config.client_id_secret_key)?
            .ok_or_else(|| {
                ConnectorError::MissingSecret(self.config.client_id_secret_key.clone())
            })?;
        let secret = self
            .secret_store
            .get(&self.config.secret_key)?
            .ok_or_else(|| ConnectorError::MissingSecret(self.config.secret_key.clone()))?;
        Ok((client_id, secret))
    }

    fn load_access_token(&self) -> Result<Zeroizing<String>, ConnectorError> {
        self.secret_store
            .get(&self.config.access_token_secret_key)?
            .ok_or_else(|| {
                ConnectorError::MissingSecret(self.config.access_token_secret_key.clone())
            })
    }

    fn resolved_institution_name<'a>(&'a self, fallback: Option<&'a str>) -> Option<&'a str> {
        self.config
            .institution_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or(fallback)
    }

    async fn post_plaid(
        &self,
        purpose: NetworkPurpose,
        path: &str,
        mut body: serde_json::Value,
    ) -> Result<(String, u64), ConnectorError> {
        let mut headers = None;
        if self.config.managed_proxy {
            let token = self.bearer_token.as_ref().ok_or_else(|| {
                ConnectorError::InvalidConfig(
                    "managed Plaid proxy requires a paired vault bearer token".to_string(),
                )
            })?;
            let header_val =
                HeaderValue::from_str(&format!("Bearer {}", token.as_str())).map_err(|_| {
                    ConnectorError::InvalidConfig("invalid vault bearer token header".to_string())
                })?;
            let mut map = HeaderMap::new();
            map.insert(AUTHORIZATION, header_val);
            headers = Some(map);
            if let Some(obj) = body.as_object_mut() {
                obj.remove("client_id");
                obj.remove("secret");
            }
        } else {
            let (client_id, secret) = self.load_client_creds()?;
            if let Some(obj) = body.as_object_mut() {
                obj.insert(
                    "client_id".to_string(),
                    serde_json::Value::String(client_id.as_str().to_string()),
                );
                obj.insert(
                    "secret".to_string(),
                    serde_json::Value::String(secret.as_str().to_string()),
                );
            }
        }

        let url = format!("{}{}", self.config.base_url(), path);
        let serialized = serde_json::to_string(&body)
            .map_err(|e| ConnectorError::Parse(format!("failed to serialize Plaid request: {e}")))?;

        let resp = self
            .http
            .execute(purpose, Method::POST, &url, None, headers, Some(serialized))
            .await?;

        if !(200..300).contains(&resp.status) {
            return Err(parse_plaid_error(resp.status, &resp.body));
        }

        Ok((resp.body, resp.duration_ms))
    }

    /// Creates a read-only Plaid Link token (`products: ["transactions"]`) for onboarding.
    pub async fn create_link_token(
        &self,
        client_user_id: &str,
        client_name: &str,
    ) -> Result<String, ConnectorError> {
        self.create_link_token_with_options(PlaidLinkTokenOptions {
            client_user_id,
            client_name,
            redirect_uri: None,
            institution_id: None,
            update_mode: false,
        })
        .await
    }

    /// Creates a read-only Plaid Link token with optional OAuth redirect URI, institution
    /// pre-selection, or update mode (re-authenticating the stored `access_token`).
    pub async fn create_link_token_with_options(
        &self,
        opts: PlaidLinkTokenOptions<'_>,
    ) -> Result<String, ConnectorError> {
        let mut payload = serde_json::json!({
            "client_name": opts.client_name,
            "user": { "client_user_id": opts.client_user_id },
            "country_codes": ["US"],
            "language": "en"
        });
        if opts.update_mode {
            let access_token = self.load_access_token()?;
            payload["access_token"] = serde_json::Value::String(access_token.as_str().to_string());
        } else {
            payload["products"] = serde_json::json!(["transactions"]);
            if let Some(inst) = opts.institution_id.map(str::trim).filter(|s| !s.is_empty()) {
                payload["institution_id"] = serde_json::Value::String(inst.to_string());
            }
        }
        if let Some(uri) = opts.redirect_uri.map(str::trim).filter(|s| !s.is_empty()) {
            payload["redirect_uri"] = serde_json::Value::String(uri.to_string());
        }

        let (body, _) = self
            .post_plaid(NetworkPurpose::BankSync, "/link/token/create", payload)
            .await?;

        let parsed: PlaidLinkTokenResponse = serde_json::from_str(&body)
            .map_err(|e| ConnectorError::Parse(format!("invalid Plaid link token response: {e}")))?;
        Ok(parsed.link_token)
    }

    /// Exchanges a Plaid Link `public_token` for a long-lived `access_token`, persisting
    /// the `access_token` straight into `SecretStore` (never returning it in plaintext).
    pub async fn exchange_public_token(
        &self,
        public_token: &str,
    ) -> Result<PlaidExchangeResult, ConnectorError> {
        let payload = serde_json::json!({
            "public_token": public_token
        });

        let (body, _) = self
            .post_plaid(
                NetworkPurpose::BankSync,
                "/item/public_token/exchange",
                payload,
            )
            .await?;

        let parsed: PlaidExchangeResponse = serde_json::from_str(&body)
            .map_err(|e| ConnectorError::Parse(format!("invalid Plaid exchange response: {e}")))?;
        let access_token = Zeroizing::new(parsed.access_token);
        self.secret_store
            .set(&self.config.access_token_secret_key, &access_token)?;

        Ok(PlaidExchangeResult {
            item_id: parsed.item_id,
        })
    }
}

#[async_trait]
impl FinanceConnector for PlaidConnector {
    fn kind(&self) -> ConnectorKind {
        ConnectorKind::Plaid
    }

    async fn health_check(&self) -> Result<ConnectorHealth, ConnectorError> {
        let access_token = self.load_access_token()?;
        let payload = serde_json::json!({
            "access_token": access_token.as_str()
        });

        let (body, latency_ms) = self
            .post_plaid(NetworkPurpose::HealthCheck, "/accounts/get", payload)
            .await?;
        let parsed = parse_plaid_accounts_response(&body)?;
        Ok(ConnectorHealth {
            status: ConnectionStatus::Healthy,
            message: Some(format!("Connected ({} accounts)", parsed.accounts.len())),
            latency_ms,
        })
    }

    async fn sync_accounts(&self) -> Result<Vec<ConnectorAccount>, ConnectorError> {
        let access_token = self.load_access_token()?;
        let payload = serde_json::json!({
            "access_token": access_token.as_str()
        });

        let (body, _) = self
            .post_plaid(NetworkPurpose::BankSync, "/accounts/get", payload)
            .await?;
        let parsed = parse_plaid_accounts_response(&body)?;
        let inst = self.resolved_institution_name(
            parsed.item.as_ref().and_then(|i| i.institution_id.as_deref()),
        );
        Ok(parsed
            .accounts
            .iter()
            .map(|a| map_plaid_account(a, inst))
            .collect())
    }

    async fn sync_transactions(
        &self,
        cursor: Option<&str>,
    ) -> Result<ConnectorSyncBatch, ConnectorError> {
        let access_token = self.load_access_token()?;

        let mut current_cursor = cursor.map(String::from);
        let mut all_accounts: Vec<ConnectorAccount> = Vec::new();
        let mut all_transactions: Vec<ConnectorTransaction> = Vec::new();
        let mut all_removed: Vec<String> = Vec::new();
        let inst = self.resolved_institution_name(None);

        // Paginate `/transactions/sync` until `has_more == false` (bounded to 50 pages).
        for _ in 0..50 {
            let mut req = serde_json::json!({
                "access_token": access_token.as_str(),
                "count": 250
            });
            if let Some(c) = current_cursor.as_deref().filter(|s| !s.is_empty()) {
                req["cursor"] = serde_json::Value::String(c.to_string());
            }

            let (body, _) = self
                .post_plaid(NetworkPurpose::BankSync, "/transactions/sync", req)
                .await?;
            let page = parse_plaid_sync_response(&body)?;

            if !page.accounts.is_empty() {
                all_accounts = page
                    .accounts
                    .iter()
                    .map(|a| map_plaid_account(a, inst))
                    .collect();
            }

            for tx in page.added.iter().chain(page.modified.iter()) {
                all_transactions.push(map_plaid_transaction(tx));
            }
            for rem in &page.removed {
                all_removed.push(rem.transaction_id.clone());
            }

            current_cursor = Some(page.next_cursor);
            if !page.has_more {
                break;
            }
        }

        Ok(ConnectorSyncBatch {
            accounts: all_accounts,
            transactions: all_transactions,
            removed_external_ids: all_removed,
            next_cursor: current_cursor,
            warnings: Vec::new(),
        })
    }
}

// ============================================================================
// Plaid Wire Payload Types & Pure Mapping
// ============================================================================

#[derive(Debug, Deserialize)]
struct PlaidLinkTokenResponse {
    link_token: String,
}

#[derive(Debug, Deserialize)]
struct PlaidExchangeResponse {
    access_token: String,
    item_id: String,
}

#[derive(Debug, Deserialize)]
struct PlaidErrorPayload {
    error_code: Option<String>,
    error_message: Option<String>,
    /// Cloud proxy error payloads use `error` instead of `error_message`.
    error: Option<String>,
    code: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PlaidItem {
    pub item_id: Option<String>,
    pub institution_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PlaidBalances {
    pub current: Option<f64>,
    pub available: Option<f64>,
    pub iso_currency_code: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PlaidAccountPayload {
    pub account_id: String,
    pub name: String,
    #[serde(default)]
    pub official_name: Option<String>,
    #[serde(default)]
    pub mask: Option<String>,
    #[serde(rename = "type")]
    pub account_type: String,
    #[serde(default)]
    pub subtype: Option<String>,
    pub balances: PlaidBalances,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PlaidAccountsGetResponse {
    #[serde(default)]
    pub accounts: Vec<PlaidAccountPayload>,
    #[serde(default)]
    pub item: Option<PlaidItem>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PlaidPersonalFinanceCategory {
    #[serde(default)]
    pub primary: Option<String>,
    #[serde(default)]
    pub detailed: Option<String>,
    #[serde(default)]
    pub confidence_level: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PlaidTransactionPayload {
    pub transaction_id: String,
    pub account_id: String,
    /// Plaid convention: positive = outflow/spend, negative = inflow/refund.
    pub amount: f64,
    #[serde(default)]
    pub iso_currency_code: Option<String>,
    pub date: String,
    #[serde(default)]
    pub authorized_date: Option<String>,
    pub name: String,
    #[serde(default)]
    pub merchant_name: Option<String>,
    #[serde(default)]
    pub pending: bool,
    #[serde(default)]
    pub payment_channel: Option<String>,
    #[serde(default)]
    pub personal_finance_category: Option<PlaidPersonalFinanceCategory>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PlaidRemovedTransaction {
    pub transaction_id: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PlaidTransactionsSyncResponse {
    #[serde(default)]
    pub accounts: Vec<PlaidAccountPayload>,
    #[serde(default)]
    pub added: Vec<PlaidTransactionPayload>,
    #[serde(default)]
    pub modified: Vec<PlaidTransactionPayload>,
    #[serde(default)]
    pub removed: Vec<PlaidRemovedTransaction>,
    pub next_cursor: String,
    #[serde(default)]
    pub has_more: bool,
}

pub fn parse_plaid_accounts_response(
    json_body: &str,
) -> Result<PlaidAccountsGetResponse, ConnectorError> {
    serde_json::from_str(json_body)
        .map_err(|e| ConnectorError::Parse(format!("invalid Plaid /accounts/get JSON: {e}")))
}

pub fn parse_plaid_sync_response(
    json_body: &str,
) -> Result<PlaidTransactionsSyncResponse, ConnectorError> {
    serde_json::from_str(json_body)
        .map_err(|e| ConnectorError::Parse(format!("invalid Plaid /transactions/sync JSON: {e}")))
}

pub fn parse_plaid_error(status: u16, body: &str) -> ConnectorError {
    if let Ok(parsed) = serde_json::from_str::<PlaidErrorPayload>(body) {
        let code = parsed
            .error_code
            .as_deref()
            .or(parsed.code.as_deref())
            .unwrap_or("");
        let msg = parsed
            .error_message
            .or(parsed.error)
            .unwrap_or_else(|| format!("Plaid error ({code})"));
        return match code {
            "ITEM_LOGIN_REQUIRED" | "INVALID_ACCESS_TOKEN" | "INVALID_CREDENTIALS" => {
                ConnectorError::NeedsReauth(format!("{code}: {msg}"))
            }
            "RATE_LIMIT_EXCEEDED" | "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION" => {
                ConnectorError::RateLimited(format!("{code}: {msg}"))
            }
            _ if status == 429 => ConnectorError::RateLimited(msg),
            _ if status == 401 || status == 403 => ConnectorError::NeedsReauth(msg),
            _ => ConnectorError::UpstreamStatus {
                status,
                message: msg,
            },
        };
    }

    match status {
        401 | 403 => ConnectorError::NeedsReauth("Plaid authentication failed".to_string()),
        429 => ConnectorError::RateLimited("Plaid rate limit exceeded".to_string()),
        _ => ConnectorError::UpstreamStatus {
            status,
            message: "Plaid API error".to_string(),
        },
    }
}

pub fn map_plaid_account(
    acct: &PlaidAccountPayload,
    institution_name: Option<&str>,
) -> ConnectorAccount {
    let mapped_type = map_plaid_account_type(&acct.account_type, acct.subtype.as_deref());
    let mut current_cents = acct
        .balances
        .current
        .map(|v| (v * 100.0).round() as i64)
        .unwrap_or(0);
    // Plaid reports credit/loan balances as positive amounts owed; Hearth uses negative cents for liabilities.
    if mapped_type.is_liability() && current_cents > 0 {
        current_cents = -current_cents;
    }

    let available_cents = acct
        .balances
        .available
        .map(|v| (v * 100.0).round() as i64);

    ConnectorAccount {
        external_id: acct.account_id.clone(),
        name: acct.official_name.clone().unwrap_or_else(|| acct.name.clone()),
        mask: acct.mask.clone(),
        institution_name: institution_name
            .unwrap_or("Plaid Institution")
            .to_string(),
        account_type: mapped_type,
        account_subtype: acct.subtype.clone(),
        currency: acct
            .balances
            .iso_currency_code
            .clone()
            .unwrap_or_else(|| "USD".to_string())
            .to_ascii_uppercase(),
        current_balance_cents: current_cents,
        available_balance_cents: available_cents,
    }
}

pub fn map_plaid_transaction(tx: &PlaidTransactionPayload) -> ConnectorTransaction {
    // Plaid uses positive for outflow and negative for inflow -> negate to match Hearth's convention.
    let amount_cents = -(tx.amount * 100.0).round() as i64;
    let merchant_name = tx
        .merchant_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| tx.name.trim().to_string());

    let category_hint = tx.personal_finance_category.as_ref().and_then(|c| {
        let primary = c.primary.as_deref().map(str::trim).filter(|s| !s.is_empty());
        let detailed = c.detailed.as_deref().map(str::trim).filter(|s| !s.is_empty());
        match (primary, detailed) {
            (Some(p), Some(d)) if !d.eq_ignore_ascii_case(p) => Some(format!("{p} > {d}")),
            (Some(p), _) => Some(p.to_string()),
            (None, Some(d)) => Some(d.to_string()),
            (None, None) => None,
        }
    });

    ConnectorTransaction {
        external_id: Some(tx.transaction_id.clone()),
        account_external_id: tx.account_id.clone(),
        posted_date: tx.date.clone(),
        authorized_date: tx.authorized_date.clone(),
        amount_cents,
        currency: tx
            .iso_currency_code
            .clone()
            .unwrap_or_else(|| "USD".to_string())
            .to_ascii_uppercase(),
        raw_name: tx.name.clone(),
        merchant_name,
        is_pending: tx.pending,
        category_hint,
        notes: None,
        tags: Vec::new(),
    }
}

fn map_plaid_account_type(acct_type: &str, subtype: Option<&str>) -> AccountType {
    match (acct_type.to_ascii_lowercase().as_str(), subtype.map(str::to_ascii_lowercase).as_deref()) {
        ("credit", _) => AccountType::Credit,
        ("depository", Some("savings" | "money market" | "cd" | "hsa")) => AccountType::Savings,
        ("depository", _) => AccountType::Checking,
        ("loan", Some("mortgage")) => AccountType::Mortgage,
        ("loan", _) => AccountType::Loan,
        ("investment" | "brokerage", _) => AccountType::Investment,
        _ => AccountType::Other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_plaid_sync_and_inverts_sign_convention() {
        let json = r#"{
            "accounts": [
                {
                    "account_id": "plaid_acct_1",
                    "name": "Vanguard Brokerage",
                    "mask": "7741",
                    "type": "investment",
                    "subtype": "brokerage",
                    "balances": { "current": 45200.50, "available": 1200.00, "iso_currency_code": "USD" }
                },
                {
                    "account_id": "plaid_acct_2",
                    "name": "Home Mortgage",
                    "mask": "0019",
                    "type": "loan",
                    "subtype": "mortgage",
                    "balances": { "current": 340000.00, "available": null, "iso_currency_code": "USD" }
                }
            ],
            "added": [
                {
                    "transaction_id": "plaid_tx_1",
                    "account_id": "plaid_acct_1",
                    "amount": 25.50,
                    "iso_currency_code": "USD",
                    "date": "2026-12-15",
                    "authorized_date": "2026-12-14",
                    "name": "BLUE BOTTLE COFFEE",
                    "merchant_name": "Blue Bottle Coffee",
                    "pending": false,
                    "personal_finance_category": { "primary": "FOOD_AND_DRINK" }
                },
                {
                    "transaction_id": "plaid_tx_2",
                    "account_id": "plaid_acct_1",
                    "amount": -150.00,
                    "iso_currency_code": "USD",
                    "date": "2026-12-16",
                    "name": "VANGUARD DIVIDEND",
                    "pending": false
                }
            ],
            "modified": [],
            "removed": [{ "transaction_id": "plaid_tx_old_pending" }],
            "next_cursor": "cursor-abc-123",
            "has_more": false
        }"#;

        let resp = parse_plaid_sync_response(json).unwrap();
        assert_eq!(resp.next_cursor, "cursor-abc-123");
        assert_eq!(resp.removed.len(), 1);

        let a1 = map_plaid_account(&resp.accounts[0], Some("Vanguard"));
        assert_eq!(a1.account_type, AccountType::Investment);
        assert_eq!(a1.current_balance_cents, 4_520_050);

        let a2 = map_plaid_account(&resp.accounts[1], Some("Vanguard"));
        assert_eq!(a2.account_type, AccountType::Mortgage);
        assert_eq!(a2.current_balance_cents, -34_000_000);

        let t1 = map_plaid_transaction(&resp.added[0]);
        assert_eq!(t1.amount_cents, -2550); // Plaid positive -> Hearth negative outflow
        assert_eq!(t1.category_hint.as_deref(), Some("FOOD_AND_DRINK"));

        let t2 = map_plaid_transaction(&resp.added[1]);
        assert_eq!(t2.amount_cents, 15_000); // Plaid negative -> Hearth positive inflow
    }

    #[test]
    fn maps_plaid_item_login_required_to_needs_reauth() {
        let err = parse_plaid_error(
            400,
            r#"{"error_code":"ITEM_LOGIN_REQUIRED","error_message":"the login details of this item have changed"}"#,
        );
        assert!(matches!(err, ConnectorError::NeedsReauth(_)));
        assert_eq!(err.to_connection_status(), ConnectionStatus::NeedsReauth);
    }

    #[test]
    fn parses_cloud_proxy_error_and_environment() {
        let err = parse_plaid_error(
            403,
            r#"{"error":"Managed Plaid Link requires the Pro Managed Sync plan.","code":"plan_upgrade_required"}"#,
        );
        assert!(matches!(err, ConnectorError::NeedsReauth(_)));
        assert!(err.to_string().contains("Pro Managed Sync"));

        assert_eq!(PlaidEnvironment::from_str_lossy("sandbox"), PlaidEnvironment::Sandbox);
        assert_eq!(PlaidEnvironment::from_str_lossy("DEVELOPMENT"), PlaidEnvironment::Development);
        assert_eq!(PlaidEnvironment::from_str_lossy("production"), PlaidEnvironment::Production);
        assert_eq!(PlaidEnvironment::from_str_lossy("unknown"), PlaidEnvironment::Production);
    }
}
