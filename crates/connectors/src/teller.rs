//! Teller BYO read-only connector (mTLS client certificate + private key + access token).
//!
//! All credentials (`cert_pem`, `key_pem`, `access_token`) are loaded from [`SecretStore`]
//! and zeroized on drop. HTTP calls use an mTLS [`AuditedHttpClient`] with redirects
//! disabled (`Policy::none()`) and full `network_log` audit logging.

use crate::{
    parse_amount_to_cents, AuditedHttpClient, ConnectorAccount, ConnectorError, ConnectorHealth,
    ConnectorSyncBatch, ConnectorTransaction, FinanceConnector,
};
use async_trait::async_trait;
use hearth_core::db::Database;
use hearth_core::types::{AccountType, ConnectionStatus, ConnectorKind, NetworkPurpose};
use hearth_core::vault::SecretStore;
use reqwest::Method;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use zeroize::Zeroizing;

pub const DEFAULT_TELLER_BASE_URL: &str = "https://api.teller.io";

/// Configuration for a Teller BYO connection (references vault secret keys only).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TellerConfig {
    /// Vault key holding the mTLS client certificate PEM.
    pub cert_secret_key: String,
    /// Vault key holding the mTLS client private key PEM.
    pub key_secret_key: String,
    /// Vault key holding the Teller enrollment access token.
    pub access_token_secret_key: String,
    /// Optional API base URL (defaults to `https://api.teller.io`).
    #[serde(default = "default_teller_base_url")]
    pub base_url: String,
    /// Provider ID recorded in `network_log`.
    #[serde(default = "default_provider_id")]
    pub provider_id: String,
}

fn default_teller_base_url() -> String {
    DEFAULT_TELLER_BASE_URL.to_string()
}

fn default_provider_id() -> String {
    "teller-byo".to_string()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct TellerCursor {
    /// Last seen transaction ID per account external ID for incremental `from_id` sync.
    #[serde(default)]
    last_tx_id_by_account: BTreeMap<String, String>,
}

/// Read-only Teller BYO connector using mTLS + HTTP Basic Auth (`access_token:`).
pub struct TellerConnector {
    config: TellerConfig,
    secret_store: Arc<dyn SecretStore>,
    local_only_mode: bool,
    audit_db: Option<Arc<Mutex<Database>>>,
}

struct TellerCredentials {
    cert: Zeroizing<String>,
    key: Zeroizing<String>,
    token: Zeroizing<String>,
}

impl TellerConnector {
    pub fn new(
        config: TellerConfig,
        secret_store: Arc<dyn SecretStore>,
        local_only_mode: bool,
        audit_db: Option<Arc<Mutex<Database>>>,
    ) -> Self {
        Self {
            config,
            secret_store,
            local_only_mode,
            audit_db,
        }
    }

    fn load_credentials(&self) -> Result<TellerCredentials, ConnectorError> {
        let cert = self
            .secret_store
            .get(&self.config.cert_secret_key)?
            .ok_or_else(|| ConnectorError::MissingSecret(self.config.cert_secret_key.clone()))?;
        let key = self
            .secret_store
            .get(&self.config.key_secret_key)?
            .ok_or_else(|| ConnectorError::MissingSecret(self.config.key_secret_key.clone()))?;
        let token = self
            .secret_store
            .get(&self.config.access_token_secret_key)?
            .ok_or_else(|| {
                ConnectorError::MissingSecret(self.config.access_token_secret_key.clone())
            })?;
        Ok(TellerCredentials { cert, key, token })
    }

    fn build_client(
        &self,
        cert_pem: &str,
        key_pem: &str,
    ) -> Result<AuditedHttpClient, ConnectorError> {
        AuditedHttpClient::with_mtls_pem(
            &self.config.provider_id,
            cert_pem,
            key_pem,
            self.local_only_mode,
            self.audit_db.clone(),
        )
    }

    fn base_url(&self) -> &str {
        self.config.base_url.trim_end_matches('/')
    }

    async fn get_json(
        &self,
        http: &AuditedHttpClient,
        token: &str,
        purpose: NetworkPurpose,
        path: &str,
    ) -> Result<(String, u64), ConnectorError> {
        let url = format!("{}{}", self.base_url(), path);
        let resp = http
            .execute(purpose, Method::GET, &url, Some((token, Some(""))), None, None)
            .await?;

        if resp.status == 401 || resp.status == 403 {
            return Err(ConnectorError::NeedsReauth(
                "Teller enrollment token invalid or expired (re-enrollment required)".to_string(),
            ));
        }
        if resp.status == 429 {
            return Err(ConnectorError::RateLimited(
                "Teller API rate limit exceeded".to_string(),
            ));
        }
        if !(200..300).contains(&resp.status) {
            return Err(ConnectorError::UpstreamStatus {
                status: resp.status,
                message: format!("Teller GET {path} failed"),
            });
        }
        Ok((resp.body, resp.duration_ms))
    }
}

#[async_trait]
impl FinanceConnector for TellerConnector {
    fn kind(&self) -> ConnectorKind {
        ConnectorKind::Teller
    }

    async fn health_check(&self) -> Result<ConnectorHealth, ConnectorError> {
        let creds = self.load_credentials()?;
        let http = self.build_client(&creds.cert, &creds.key)?;
        let (body, latency_ms) = self
            .get_json(&http, &creds.token, NetworkPurpose::HealthCheck, "/accounts")
            .await?;
        let raw_accounts = parse_teller_accounts(&body)?;
        Ok(ConnectorHealth {
            status: ConnectionStatus::Healthy,
            message: Some(format!("Connected ({} accounts)", raw_accounts.len())),
            latency_ms,
        })
    }

    async fn sync_accounts(&self) -> Result<Vec<ConnectorAccount>, ConnectorError> {
        let creds = self.load_credentials()?;
        let http = self.build_client(&creds.cert, &creds.key)?;
        let (accts_body, _) = self
            .get_json(&http, &creds.token, NetworkPurpose::BankSync, "/accounts")
            .await?;
        let raw_accounts = parse_teller_accounts(&accts_body)?;

        let mut out = Vec::with_capacity(raw_accounts.len());
        for acct in raw_accounts {
            let bal_path = format!("/accounts/{}/balances", acct.id);
            let balance = match self
                .get_json(&http, &creds.token, NetworkPurpose::BankSync, &bal_path)
                .await
            {
                Ok((bal_body, _)) => Some(parse_teller_balance(&bal_body)?),
                Err(ConnectorError::UpstreamStatus { status: 404, .. }) => None,
                Err(e) => return Err(e),
            };
            out.push(map_teller_account(&acct, balance.as_ref())?);
        }
        Ok(out)
    }

    async fn sync_transactions(
        &self,
        cursor: Option<&str>,
    ) -> Result<ConnectorSyncBatch, ConnectorError> {
        let creds = self.load_credentials()?;
        let http = self.build_client(&creds.cert, &creds.key)?;
        let prev_cursor: TellerCursor = cursor
            .and_then(|c| serde_json::from_str(c).ok())
            .unwrap_or_default();

        let (accts_body, _) = self
            .get_json(&http, &creds.token, NetworkPurpose::BankSync, "/accounts")
            .await?;
        let raw_accounts = parse_teller_accounts(&accts_body)?;

        let mut accounts = Vec::with_capacity(raw_accounts.len());
        let mut transactions = Vec::new();
        let mut next_cursor = prev_cursor.clone();

        for acct in raw_accounts {
            let bal_path = format!("/accounts/{}/balances", acct.id);
            let balance = match self
                .get_json(&http, &creds.token, NetworkPurpose::BankSync, &bal_path)
                .await
            {
                Ok((bal_body, _)) => Some(parse_teller_balance(&bal_body)?),
                Err(ConnectorError::UpstreamStatus { status: 404, .. }) => None,
                Err(e) => return Err(e),
            };
            let mapped_acct = map_teller_account(&acct, balance.as_ref())?;

            let mut tx_path = format!("/accounts/{}/transactions?count=250", acct.id);
            if let Some(from_id) = prev_cursor.last_tx_id_by_account.get(&acct.id) {
                tx_path.push_str(&format!("&from_id={from_id}"));
            }

            let (tx_body, _) = self
                .get_json(&http, &creds.token, NetworkPurpose::BankSync, &tx_path)
                .await?;
            let raw_txs = parse_teller_transactions(&tx_body)?;
            if let Some(first) = raw_txs.first() {
                next_cursor
                    .last_tx_id_by_account
                    .insert(acct.id.clone(), first.id.clone());
            }

            for rtx in raw_txs {
                transactions.push(map_teller_transaction(
                    &rtx,
                    &mapped_acct.currency,
                    mapped_acct.account_type.is_liability(),
                )?);
            }
            accounts.push(mapped_acct);
        }

        Ok(ConnectorSyncBatch {
            accounts,
            transactions,
            removed_external_ids: Vec::new(),
            next_cursor: serde_json::to_string(&next_cursor).ok(),
            warnings: Vec::new(),
        })
    }
}

// ============================================================================
// Teller Wire Payload Types & Pure Mapping
// ============================================================================

#[derive(Debug, Clone, Deserialize)]
pub struct TellerInstitution {
    pub id: Option<String>,
    pub name: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TellerAccountPayload {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub account_type: String,
    #[serde(default)]
    pub subtype: Option<String>,
    #[serde(default = "default_usd")]
    pub currency: String,
    #[serde(default)]
    pub last_four: Option<String>,
    #[serde(default)]
    pub institution: Option<TellerInstitution>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TellerBalancePayload {
    pub account_id: String,
    #[serde(default)]
    pub ledger: Option<String>,
    #[serde(default)]
    pub available: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TellerCounterparty {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(rename = "type", default)]
    pub counterparty_type: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TellerTransactionDetails {
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub counterparty: Option<TellerCounterparty>,
    #[serde(default)]
    pub processing_status: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TellerTransactionPayload {
    pub id: String,
    pub account_id: String,
    pub date: String,
    pub amount: String,
    pub description: String,
    pub status: String,
    #[serde(rename = "type", default)]
    pub tx_type: Option<String>,
    #[serde(default)]
    pub details: Option<TellerTransactionDetails>,
}

fn default_usd() -> String {
    "USD".to_string()
}

pub fn parse_teller_accounts(json_body: &str) -> Result<Vec<TellerAccountPayload>, ConnectorError> {
    serde_json::from_str(json_body)
        .map_err(|e| ConnectorError::Parse(format!("invalid Teller /accounts JSON: {e}")))
}

pub fn parse_teller_balance(json_body: &str) -> Result<TellerBalancePayload, ConnectorError> {
    serde_json::from_str(json_body)
        .map_err(|e| ConnectorError::Parse(format!("invalid Teller /balances JSON: {e}")))
}

pub fn parse_teller_transactions(
    json_body: &str,
) -> Result<Vec<TellerTransactionPayload>, ConnectorError> {
    serde_json::from_str(json_body)
        .map_err(|e| ConnectorError::Parse(format!("invalid Teller /transactions JSON: {e}")))
}

pub fn map_teller_account(
    acct: &TellerAccountPayload,
    balance: Option<&TellerBalancePayload>,
) -> Result<ConnectorAccount, ConnectorError> {
    let mapped_type = map_teller_account_type(&acct.account_type, acct.subtype.as_deref());
    let mut ledger_cents = balance
        .and_then(|b| b.ledger.as_deref())
        .filter(|s| !s.trim().is_empty())
        .map(parse_amount_to_cents)
        .transpose()?
        .unwrap_or(0);

    // Teller reports credit card ledger balances as positive amounts owed; Hearth represents
    // liabilities as negative cents.
    if mapped_type.is_liability() && ledger_cents > 0 {
        ledger_cents = -ledger_cents;
    }

    let available_cents = balance
        .and_then(|b| b.available.as_deref())
        .filter(|s| !s.trim().is_empty())
        .map(parse_amount_to_cents)
        .transpose()?;

    Ok(ConnectorAccount {
        external_id: acct.id.clone(),
        name: acct.name.clone(),
        mask: acct.last_four.clone(),
        institution_name: acct
            .institution
            .as_ref()
            .map(|i| i.name.clone())
            .unwrap_or_else(|| "Teller Institution".to_string()),
        account_type: mapped_type,
        account_subtype: acct.subtype.clone(),
        currency: acct.currency.to_ascii_uppercase(),
        current_balance_cents: ledger_cents,
        available_balance_cents: available_cents,
    })
}

pub fn map_teller_transaction(
    tx: &TellerTransactionPayload,
    currency: &str,
    is_credit_account: bool,
) -> Result<ConnectorTransaction, ConnectorError> {
    let mut amount_cents = parse_amount_to_cents(&tx.amount)?;
    // On Teller credit card accounts, positive amounts are charges (outflows) unless already signed.
    // On depository accounts, Teller already uses negative for outflows and positive for inflows.
    if is_credit_account && tx.tx_type.as_deref() == Some("card_payment") && amount_cents > 0 {
        amount_cents = -amount_cents;
    }

    let is_pending = tx.status.eq_ignore_ascii_case("pending")
        || tx
            .details
            .as_ref()
            .and_then(|d| d.processing_status.as_deref())
            .is_some_and(|s| s.eq_ignore_ascii_case("pending"));

    let merchant_name = tx
        .details
        .as_ref()
        .and_then(|d| d.counterparty.as_ref())
        .and_then(|c| c.name.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| tx.description.trim().to_string());

    let category_hint = tx
        .details
        .as_ref()
        .and_then(|d| d.category.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);

    Ok(ConnectorTransaction {
        external_id: Some(tx.id.clone()),
        account_external_id: tx.account_id.clone(),
        posted_date: tx.date.clone(),
        authorized_date: None,
        amount_cents,
        currency: currency.to_ascii_uppercase(),
        raw_name: tx.description.clone(),
        merchant_name,
        is_pending,
        category_hint,
        notes: None,
        tags: Vec::new(),
    })
}

fn map_teller_account_type(acct_type: &str, subtype: Option<&str>) -> AccountType {
    match (acct_type.to_ascii_lowercase().as_str(), subtype.map(str::to_ascii_lowercase).as_deref()) {
        ("credit", _) | (_, Some("credit_card")) => AccountType::Credit,
        ("depository", Some("savings" | "money_market" | "certificate_of_deposit")) => {
            AccountType::Savings
        }
        ("depository", _) => AccountType::Checking,
        ("loan", Some("mortgage")) => AccountType::Mortgage,
        ("loan", _) => AccountType::Loan,
        ("investment", _) => AccountType::Investment,
        _ => AccountType::Other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_teller_accounts_balances_and_transactions() {
        let accts_json = r#"[
            {
                "id": "acc_teller_1",
                "name": "Amex Gold",
                "type": "credit",
                "subtype": "credit_card",
                "currency": "USD",
                "last_four": "1008",
                "institution": { "id": "amex", "name": "American Express" }
            }
        ]"#;
        let bal_json = r#"{
            "account_id": "acc_teller_1",
            "ledger": "1420.55",
            "available": "18579.45"
        }"#;
        let txs_json = r#"[
            {
                "id": "txn_teller_1",
                "account_id": "acc_teller_1",
                "date": "2026-12-14",
                "amount": "-42.18",
                "description": "WHOLEFDS MKT 10293",
                "status": "posted",
                "type": "card_payment",
                "details": {
                    "category": "groceries",
                    "counterparty": { "name": "Whole Foods Market", "type": "organization" },
                    "processing_status": "complete"
                }
            },
            {
                "id": "txn_teller_2",
                "account_id": "acc_teller_1",
                "date": "2026-12-16",
                "amount": "19.50",
                "description": "SWEETGREEN #44",
                "status": "pending",
                "type": "card_payment",
                "details": {
                    "counterparty": { "name": "Sweetgreen", "type": "organization" },
                    "processing_status": "pending"
                }
            }
        ]"#;

        let accts = parse_teller_accounts(accts_json).unwrap();
        let bal = parse_teller_balance(bal_json).unwrap();
        let mapped_acct = map_teller_account(&accts[0], Some(&bal)).unwrap();
        assert_eq!(mapped_acct.account_type, AccountType::Credit);
        assert_eq!(mapped_acct.current_balance_cents, -142_055);
        assert_eq!(mapped_acct.mask.as_deref(), Some("1008"));

        let txs = parse_teller_transactions(txs_json).unwrap();
        let t1 = map_teller_transaction(&txs[0], "USD", true).unwrap();
        assert_eq!(t1.amount_cents, -4218);
        assert_eq!(t1.merchant_name, "Whole Foods Market");
        assert!(!t1.is_pending);

        let t2 = map_teller_transaction(&txs[1], "USD", true).unwrap();
        assert_eq!(t2.amount_cents, -1950);
        assert!(t2.is_pending);
    }
}
