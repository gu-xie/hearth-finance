//! SimpleFIN Bridge read-only connector.
//!
//! Implements the SimpleFIN Bridge protocol:
//! 1. Claim a base64-encoded setup token via `POST` -> persist the returned access URL
//!    directly in [`SecretStore`] (never stored in plaintext config).
//! 2. Fetch `/accounts?start-date=<unix_ts>` using HTTP Basic Auth extracted from the
//!    access URL, with automatic redirects disabled and every request recorded in `network_log`.

use crate::{
    parse_amount_to_cents, AuditedHttpClient, ConnectorAccount, ConnectorError, ConnectorHealth,
    ConnectorSyncBatch, ConnectorTransaction, FinanceConnector,
};
use async_trait::async_trait;
use base64::Engine;
use chrono::{DateTime, Duration, Utc};
use hearth_core::types::{AccountType, ConnectionStatus, ConnectorKind, NetworkPurpose};
use hearth_core::vault::SecretStore;
use reqwest::Method;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use url::Url;
use zeroize::Zeroizing;

/// Configuration for a SimpleFIN Bridge connection (references only the vault secret key).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SimpleFinConfig {
    /// Key inside `SecretStore` holding the claimed SimpleFIN access URL.
    pub access_url_secret_key: String,
    /// Default lookback window in days when no cursor is provided.
    #[serde(default = "default_lookback_days")]
    pub default_lookback_days: i64,
}

fn default_lookback_days() -> i64 {
    90
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct SimpleFinCursor {
    last_sync_unix: i64,
}

/// Claims a base64-encoded SimpleFIN setup token and stores the resulting access URL
/// directly inside `secret_store` under `access_url_secret_key`.
///
/// Returns the sanitized host of the claimed bridge URL (never the secret URL itself).
pub async fn claim_setup_token(
    setup_token: &str,
    secret_store: &dyn SecretStore,
    access_url_secret_key: &str,
    http: &AuditedHttpClient,
) -> Result<String, ConnectorError> {
    let decoded_bytes = base64::engine::general_purpose::STANDARD
        .decode(setup_token.trim())
        .map_err(|e| ConnectorError::InvalidConfig(format!("invalid SimpleFIN setup token base64: {e}")))?;
    let claim_url = Zeroizing::new(
        String::from_utf8(decoded_bytes)
            .map_err(|e| ConnectorError::InvalidConfig(format!("invalid SimpleFIN claim URL UTF-8: {e}")))?,
    );
    let parsed_claim = Url::parse(claim_url.trim())?;
    if !matches!(parsed_claim.scheme(), "https" | "http") {
        return Err(ConnectorError::InvalidConfig(
            "SimpleFIN claim URL must use http or https".to_string(),
        ));
    }

    let resp = http
        .execute(
            NetworkPurpose::BankSync,
            Method::POST,
            claim_url.trim(),
            None,
            None,
            None,
        )
        .await?;

    if resp.status == 403 || resp.status == 401 {
        return Err(ConnectorError::NeedsReauth(
            "SimpleFIN setup token is invalid or already claimed".to_string(),
        ));
    }
    if resp.status == 429 {
        return Err(ConnectorError::RateLimited(
            "SimpleFIN Bridge rate limit reached".to_string(),
        ));
    }
    if !(200..300).contains(&resp.status) {
        return Err(ConnectorError::UpstreamStatus {
            status: resp.status,
            message: "SimpleFIN setup token claim failed".to_string(),
        });
    }

    let access_url = Zeroizing::new(resp.body.trim().to_string());
    let parsed_access = Url::parse(&access_url)?;
    let host = parsed_access
        .host_str()
        .ok_or_else(|| ConnectorError::InvalidConfig("claimed SimpleFIN URL missing host".to_string()))?
        .to_string();

    secret_store.set(access_url_secret_key, &access_url)?;
    Ok(host)
}

/// Read-only SimpleFIN Bridge connector.
pub struct SimpleFinConnector {
    config: SimpleFinConfig,
    secret_store: Arc<dyn SecretStore>,
    http: AuditedHttpClient,
}

impl SimpleFinConnector {
    pub fn new(
        config: SimpleFinConfig,
        secret_store: Arc<dyn SecretStore>,
        http: AuditedHttpClient,
    ) -> Self {
        Self {
            config,
            secret_store,
            http,
        }
    }

    fn load_access_url(&self) -> Result<Zeroizing<String>, ConnectorError> {
        self.secret_store
            .get(&self.config.access_url_secret_key)?
            .ok_or_else(|| ConnectorError::MissingSecret(self.config.access_url_secret_key.clone()))
    }

    async fn fetch_accounts_raw(
        &self,
        purpose: NetworkPurpose,
        start_date_unix: Option<i64>,
        balances_only: bool,
    ) -> Result<(SimpleFinResponse, u64), ConnectorError> {
        let access_url = self.load_access_url()?;
        let mut parsed = Url::parse(access_url.trim())?;

        let username = Zeroizing::new(parsed.username().to_string());
        let password = parsed.password().map(|p| Zeroizing::new(p.to_string()));
        let _ = parsed.set_username("");
        let _ = parsed.set_password(None);

        let base_path = parsed.path().trim_end_matches('/');
        parsed.set_path(&format!("{base_path}/accounts"));

        {
            let mut qp = parsed.query_pairs_mut();
            if balances_only {
                qp.append_pair("balances-only", "1");
            } else {
                qp.append_pair("pending", "1");
                if let Some(ts) = start_date_unix {
                    qp.append_pair("start-date", &ts.to_string());
                }
            }
        }

        let basic_auth = if username.is_empty() {
            None
        } else {
            Some((username.as_str(), password.as_deref().map(String::as_str)))
        };

        let resp = self
            .http
            .execute(purpose, Method::GET, parsed.as_str(), basic_auth, None, None)
            .await?;

        if resp.status == 401 || resp.status == 403 {
            return Err(ConnectorError::NeedsReauth(
                "SimpleFIN Bridge rejected credentials (re-link required)".to_string(),
            ));
        }
        if resp.status == 429 {
            return Err(ConnectorError::RateLimited(
                "SimpleFIN Bridge rate limit exceeded".to_string(),
            ));
        }
        if !(200..300).contains(&resp.status) {
            return Err(ConnectorError::UpstreamStatus {
                status: resp.status,
                message: "SimpleFIN Bridge /accounts request failed".to_string(),
            });
        }

        let payload = parse_simplefin_payload(&resp.body)?;
        Ok((payload, resp.duration_ms))
    }
}

#[async_trait]
impl FinanceConnector for SimpleFinConnector {
    fn kind(&self) -> ConnectorKind {
        ConnectorKind::Simplefin
    }

    async fn health_check(&self) -> Result<ConnectorHealth, ConnectorError> {
        let (payload, latency_ms) = self
            .fetch_accounts_raw(NetworkPurpose::HealthCheck, None, true)
            .await?;
        let message = if payload.errors.is_empty() {
            Some(format!("Connected ({} accounts)", payload.accounts.len()))
        } else {
            Some(payload.errors.join("; "))
        };
        Ok(ConnectorHealth {
            status: ConnectionStatus::Healthy,
            message,
            latency_ms,
        })
    }

    async fn sync_accounts(&self) -> Result<Vec<ConnectorAccount>, ConnectorError> {
        let (payload, _) = self
            .fetch_accounts_raw(NetworkPurpose::BankSync, None, true)
            .await?;
        map_simplefin_batch(payload).map(|b| b.accounts)
    }

    async fn sync_transactions(
        &self,
        cursor: Option<&str>,
    ) -> Result<ConnectorSyncBatch, ConnectorError> {
        let start_date_unix = cursor
            .and_then(|c| serde_json::from_str::<SimpleFinCursor>(c).ok())
            .map(|c| {
                // Overlap by 7 days to capture pending-to-posted settlements safely.
                c.last_sync_unix.saturating_sub(7 * 86_400)
            })
            .unwrap_or_else(|| {
                (Utc::now() - Duration::days(self.config.default_lookback_days.max(1))).timestamp()
            });

        let (payload, _) = self
            .fetch_accounts_raw(NetworkPurpose::BankSync, Some(start_date_unix), false)
            .await?;
        let mut batch = map_simplefin_batch(payload)?;
        let next_cursor = serde_json::to_string(&SimpleFinCursor {
            last_sync_unix: Utc::now().timestamp(),
        })
        .ok();
        batch.next_cursor = next_cursor;
        Ok(batch)
    }
}

// ============================================================================
// SimpleFIN Wire Payload Types & Pure Mapping
// ============================================================================

#[derive(Debug, Clone, Deserialize)]
pub struct SimpleFinResponse {
    #[serde(default)]
    pub errors: Vec<String>,
    #[serde(default)]
    pub accounts: Vec<SimpleFinAccount>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SimpleFinOrg {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub domain: Option<String>,
    #[serde(rename = "sfin-url", default)]
    pub sfin_url: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SimpleFinAccount {
    pub id: String,
    pub name: String,
    #[serde(default = "default_usd")]
    pub currency: String,
    pub balance: String,
    #[serde(rename = "available-balance", default)]
    pub available_balance: Option<String>,
    #[serde(rename = "balance-date", default)]
    pub balance_date: Option<i64>,
    #[serde(default)]
    pub org: Option<SimpleFinOrg>,
    #[serde(default)]
    pub transactions: Vec<SimpleFinTransaction>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SimpleFinTransaction {
    pub id: String,
    #[serde(default)]
    pub posted: i64,
    pub amount: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub payee: Option<String>,
    #[serde(default)]
    pub memo: Option<String>,
    #[serde(default)]
    pub transacted_at: Option<i64>,
    #[serde(default)]
    pub pending: Option<bool>,
}

fn default_usd() -> String {
    "USD".to_string()
}

/// Parses a raw SimpleFIN `/accounts` JSON response body.
pub fn parse_simplefin_payload(json_body: &str) -> Result<SimpleFinResponse, ConnectorError> {
    serde_json::from_str::<SimpleFinResponse>(json_body)
        .map_err(|e| ConnectorError::Parse(format!("invalid SimpleFIN JSON payload: {e}")))
}

/// Maps a parsed [`SimpleFinResponse`] into normalized [`ConnectorSyncBatch`].
pub fn map_simplefin_batch(payload: SimpleFinResponse) -> Result<ConnectorSyncBatch, ConnectorError> {
    let mut accounts = Vec::with_capacity(payload.accounts.len());
    let mut transactions = Vec::new();

    for acct in payload.accounts {
        let balance_cents = parse_amount_to_cents(&acct.balance)?;
        let available_cents = acct
            .available_balance
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(parse_amount_to_cents)
            .transpose()?;

        let institution_name = acct
            .org
            .as_ref()
            .and_then(|o| o.name.clone().or_else(|| o.domain.clone()))
            .unwrap_or_else(|| "SimpleFIN Institution".to_string());

        let account_type = infer_account_type(&acct.name, balance_cents);
        let currency = if acct.currency.trim().is_empty() {
            "USD".to_string()
        } else {
            acct.currency.to_ascii_uppercase()
        };

        accounts.push(ConnectorAccount {
            external_id: acct.id.clone(),
            name: acct.name.clone(),
            mask: extract_mask_from_name(&acct.name),
            institution_name,
            account_type,
            account_subtype: None,
            currency: currency.clone(),
            current_balance_cents: balance_cents,
            available_balance_cents: available_cents,
        });

        for tx in acct.transactions {
            let amount_cents = parse_amount_to_cents(&tx.amount)?;
            let is_pending = tx.pending.unwrap_or(tx.posted == 0);
            let posted_ts = if tx.posted > 0 {
                tx.posted
            } else {
                tx.transacted_at.unwrap_or_else(|| Utc::now().timestamp())
            };
            let posted_date = unix_to_iso_date(posted_ts);
            let authorized_date = tx.transacted_at.filter(|&t| t > 0).map(unix_to_iso_date);

            let raw_name = if !tx.description.trim().is_empty() {
                tx.description.trim().to_string()
            } else if let Some(memo) = tx.memo.as_deref().filter(|m| !m.trim().is_empty()) {
                memo.trim().to_string()
            } else {
                tx.payee.clone().unwrap_or_else(|| "Unknown".to_string())
            };

            let merchant_name = tx
                .payee
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
                .unwrap_or_else(|| raw_name.clone());

            let notes = tx
                .memo
                .as_deref()
                .map(str::trim)
                .filter(|m| !m.is_empty() && *m != raw_name)
                .map(String::from);

            transactions.push(ConnectorTransaction {
                external_id: Some(tx.id),
                account_external_id: acct.id.clone(),
                posted_date,
                authorized_date,
                amount_cents,
                currency: currency.clone(),
                raw_name,
                merchant_name,
                is_pending,
                category_hint: None,
                notes,
                tags: Vec::new(),
            });
        }
    }

    Ok(ConnectorSyncBatch {
        accounts,
        transactions,
        removed_external_ids: Vec::new(),
        next_cursor: None,
        warnings: payload.errors,
    })
}

fn unix_to_iso_date(ts: i64) -> String {
    DateTime::<Utc>::from_timestamp(ts, 0)
        .unwrap_or_else(Utc::now)
        .format("%Y-%m-%d")
        .to_string()
}

fn infer_account_type(name: &str, balance_cents: i64) -> AccountType {
    let lower = name.to_ascii_lowercase();
    if lower.contains("checking") || lower.contains("chk") {
        AccountType::Checking
    } else if lower.contains("saving") || lower.contains("hysa") || lower.contains("money market") {
        AccountType::Savings
    } else if lower.contains("mortgage") {
        AccountType::Mortgage
    } else if lower.contains("loan") || lower.contains("auto") || lower.contains("student") {
        AccountType::Loan
    } else if lower.contains("credit")
        || lower.contains("card")
        || lower.contains("sapphire")
        || lower.contains("amex")
        || lower.contains("visa")
        || lower.contains("mastercard")
    {
        AccountType::Credit
    } else if lower.contains("401k")
        || lower.contains("ira")
        || lower.contains("brokerage")
        || lower.contains("invest")
        || lower.contains("vanguard")
        || lower.contains("fidelity")
    {
        AccountType::Investment
    } else if balance_cents < 0 {
        AccountType::Credit
    } else {
        AccountType::Checking
    }
}

fn extract_mask_from_name(name: &str) -> Option<String> {
    // Extract trailing 4 digits if present (e.g. "Chase Checking (...4821)")
    let digits: String = name.chars().rev().take_while(|c| c.is_ascii_digit() || *c == ')').filter(|c| c.is_ascii_digit()).collect();
    if digits.len() == 4 {
        Some(digits.chars().rev().collect())
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_simplefin_accounts_and_transactions() {
        let json = r#"{
            "errors": [],
            "accounts": [
                {
                    "org": { "name": "Chase Bank", "domain": "chase.com" },
                    "id": "ACT-sfin-1",
                    "name": "Chase Sapphire Reserve (...9012)",
                    "currency": "USD",
                    "balance": "-1245.67",
                    "available-balance": "18754.33",
                    "balance-date": 1765929600,
                    "transactions": [
                        {
                            "id": "TRN-100",
                            "posted": 1765843200,
                            "amount": "-6.75",
                            "description": "SQ *BLUE BOTTLE COFFEE",
                            "payee": "Blue Bottle Coffee",
                            "transacted_at": 1765756800,
                            "pending": false
                        },
                        {
                            "id": "TRN-101",
                            "posted": 0,
                            "amount": "-84.00",
                            "description": "TST* OSTERIA MOZZA",
                            "transacted_at": 1765929600,
                            "pending": true
                        }
                    ]
                }
            ]
        }"#;

        let parsed = parse_simplefin_payload(json).unwrap();
        let batch = map_simplefin_batch(parsed).unwrap();

        assert_eq!(batch.accounts.len(), 1);
        assert_eq!(batch.accounts[0].external_id, "ACT-sfin-1");
        assert_eq!(batch.accounts[0].institution_name, "Chase Bank");
        assert_eq!(batch.accounts[0].account_type, AccountType::Credit);
        assert_eq!(batch.accounts[0].mask.as_deref(), Some("9012"));
        assert_eq!(batch.accounts[0].current_balance_cents, -124_567);
        assert_eq!(batch.accounts[0].available_balance_cents, Some(1_875_433));

        assert_eq!(batch.transactions.len(), 2);
        assert_eq!(batch.transactions[0].external_id.as_deref(), Some("TRN-100"));
        assert_eq!(batch.transactions[0].amount_cents, -675);
        assert_eq!(batch.transactions[0].merchant_name, "Blue Bottle Coffee");
        assert!(!batch.transactions[0].is_pending);

        assert_eq!(batch.transactions[1].external_id.as_deref(), Some("TRN-101"));
        assert_eq!(batch.transactions[1].amount_cents, -8400);
        assert!(batch.transactions[1].is_pending);
    }
}
