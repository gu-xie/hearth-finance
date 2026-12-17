//! Deterministic mock connectors (`MockSimpleFinConnector`, `MockTellerConnector`,
//! `MockPlaidConnector`) implementing [`FinanceConnector`] for demo mode (`HEARTH_DEMO_MODE=1`)
//! and local testing without real bank accounts.
//!
//! Each mock connector:
//! - Returns deterministic accounts and transactions on sync #1 (including pending charges).
//! - On sync #2+, promotes prior pending charges to posted (including a realistic tip adjustment)
//!   and injects fresh pending transactions so `reconcile.rs` is exercised end-to-end.
//! - Supports configurable fault simulation (`Healthy`, `NeedsReauth`, `RateLimited`, `Error`)
//!   for testing Connection Health dashboards and error recovery.
//! - Records sanitized `on_this_host` audit rows via [`NetworkLogger`] when an audit DB is attached.

use crate::{
    ConnectorAccount, ConnectorError, ConnectorHealth, ConnectorSyncBatch, ConnectorTransaction,
    FinanceConnector,
};
use async_trait::async_trait;
use hearth_core::db::Database;
use hearth_core::privacy::{NetworkLogger, RecordNetworkRequest};
use hearth_core::types::{AccountType, ConnectionStatus, ConnectorKind, NetworkPurpose};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, RwLock};

/// Controllable fault-injection mode for mock connectors in demo mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MockConnectorMode {
    Healthy,
    NeedsReauth,
    RateLimited,
    Error,
}

struct MockShared {
    provider_id: String,
    kind: ConnectorKind,
    mode: RwLock<MockConnectorMode>,
    sync_count: AtomicUsize,
    audit_db: Option<Arc<Mutex<Database>>>,
}

impl MockShared {
    fn new(
        provider_id: impl Into<String>,
        kind: ConnectorKind,
        mode: MockConnectorMode,
        audit_db: Option<Arc<Mutex<Database>>>,
    ) -> Self {
        Self {
            provider_id: provider_id.into(),
            kind,
            mode: RwLock::new(mode),
            sync_count: AtomicUsize::new(0),
            audit_db,
        }
    }

    fn current_mode(&self) -> MockConnectorMode {
        self.mode
            .read()
            .map(|g| *g)
            .unwrap_or(MockConnectorMode::Healthy)
    }

    fn set_mode(&self, mode: MockConnectorMode) {
        if let Ok(mut guard) = self.mode.write() {
            *guard = mode;
        }
    }

    fn next_sync_step(&self) -> usize {
        self.sync_count.fetch_add(1, Ordering::SeqCst) + 1
    }

    fn log_mock_call(
        &self,
        purpose: NetworkPurpose,
        path: &str,
        status_code: i32,
        bytes_received: i64,
        error: Option<String>,
    ) {
        if let Some(db) = &self.audit_db {
            if let Ok(guard) = db.lock() {
                let _ = NetworkLogger::record(
                    guard.conn(),
                    RecordNetworkRequest {
                        purpose,
                        provider_id: self.provider_id.clone(),
                        method: "GET".to_string(),
                        raw_url: format!("http://127.0.0.1/mock/{}{}", self.kind.as_str(), path),
                        status_code: Some(status_code),
                        bytes_sent: 0,
                        bytes_received,
                        duration_ms: 14,
                        blocked: false,
                        error,
                    },
                );
            }
        }
    }

    fn check_mode(&self, purpose: NetworkPurpose, path: &str) -> Result<(), ConnectorError> {
        match self.current_mode() {
            MockConnectorMode::Healthy => Ok(()),
            MockConnectorMode::NeedsReauth => {
                let msg = format!(
                    "{} mock connection requires re-authentication",
                    self.provider_id
                );
                self.log_mock_call(purpose, path, 401, 0, Some(msg.clone()));
                Err(ConnectorError::NeedsReauth(msg))
            }
            MockConnectorMode::RateLimited => {
                let msg = format!("{} mock connection rate limited", self.provider_id);
                self.log_mock_call(purpose, path, 429, 0, Some(msg.clone()));
                Err(ConnectorError::RateLimited(msg))
            }
            MockConnectorMode::Error => {
                let msg = format!("{} mock upstream 503 unavailable", self.provider_id);
                self.log_mock_call(purpose, path, 503, 0, Some(msg.clone()));
                Err(ConnectorError::UpstreamStatus {
                    status: 503,
                    message: msg,
                })
            }
        }
    }
}

/// Deterministic mock SimpleFIN Bridge connector.
pub struct MockSimpleFinConnector {
    shared: MockShared,
}

impl MockSimpleFinConnector {
    pub fn new(audit_db: Option<Arc<Mutex<Database>>>) -> Self {
        Self {
            shared: MockShared::new(
                "mock-simplefin",
                ConnectorKind::Simplefin,
                MockConnectorMode::Healthy,
                audit_db,
            ),
        }
    }

    pub fn set_mode(&self, mode: MockConnectorMode) {
        self.shared.set_mode(mode);
    }

    fn sample_accounts() -> Vec<ConnectorAccount> {
        vec![
            ConnectorAccount {
                external_id: "sfin-acct-checking".to_string(),
                name: "Joint Checking".to_string(),
                mask: Some("4821".to_string()),
                institution_name: "Chase".to_string(),
                account_type: AccountType::Checking,
                account_subtype: Some("checking".to_string()),
                currency: "USD".to_string(),
                current_balance_cents: 1_425_000,
                available_balance_cents: Some(1_418_500),
            },
            ConnectorAccount {
                external_id: "sfin-acct-sapphire".to_string(),
                name: "Joint Sapphire Card".to_string(),
                mask: Some("9012".to_string()),
                institution_name: "Chase".to_string(),
                account_type: AccountType::Credit,
                account_subtype: Some("credit_card".to_string()),
                currency: "USD".to_string(),
                current_balance_cents: -284_500,
                available_balance_cents: Some(2_215_500),
            },
        ]
    }
}

#[async_trait]
impl FinanceConnector for MockSimpleFinConnector {
    fn kind(&self) -> ConnectorKind {
        ConnectorKind::Simplefin
    }

    async fn health_check(&self) -> Result<ConnectorHealth, ConnectorError> {
        self.shared
            .check_mode(NetworkPurpose::HealthCheck, "/accounts")?;
        self.shared
            .log_mock_call(NetworkPurpose::HealthCheck, "/accounts", 200, 512, None);
        Ok(ConnectorHealth {
            status: ConnectionStatus::Healthy,
            message: Some("Mock SimpleFIN Bridge healthy (2 accounts)".to_string()),
            latency_ms: 14,
        })
    }

    async fn sync_accounts(&self) -> Result<Vec<ConnectorAccount>, ConnectorError> {
        self.shared
            .check_mode(NetworkPurpose::BankSync, "/accounts")?;
        let accts = Self::sample_accounts();
        self.shared
            .log_mock_call(NetworkPurpose::BankSync, "/accounts", 200, 1024, None);
        Ok(accts)
    }

    async fn sync_transactions(
        &self,
        _cursor: Option<&str>,
    ) -> Result<ConnectorSyncBatch, ConnectorError> {
        self.shared
            .check_mode(NetworkPurpose::BankSync, "/accounts")?;
        let step = self.shared.next_sync_step();
        let accounts = Self::sample_accounts();

        let transactions = if step == 1 {
            vec![
                ConnectorTransaction {
                    external_id: Some("sfin-tx-posted-1".to_string()),
                    account_external_id: "sfin-acct-sapphire".to_string(),
                    posted_date: "2026-12-15".to_string(),
                    authorized_date: Some("2026-12-14".to_string()),
                    amount_cents: -675,
                    currency: "USD".to_string(),
                    raw_name: "SQ *BLUE BOTTLE COFFEE".to_string(),
                    merchant_name: "Blue Bottle Coffee".to_string(),
                    is_pending: false,
                    category_hint: Some("Coffee & Cafes".to_string()),
                    notes: None,
                    tags: vec![],
                },
                ConnectorTransaction {
                    external_id: Some("sfin-tx-pend-1".to_string()),
                    account_external_id: "sfin-acct-sapphire".to_string(),
                    posted_date: "2026-12-16".to_string(),
                    authorized_date: Some("2026-12-16".to_string()),
                    amount_cents: -8000,
                    currency: "USD".to_string(),
                    raw_name: "TST* OSTERIA MOZZA PENDING".to_string(),
                    merchant_name: "Osteria Mozza".to_string(),
                    is_pending: true,
                    category_hint: Some("Dining".to_string()),
                    notes: None,
                    tags: vec![],
                },
            ]
        } else {
            // Sync #2+: promote Osteria Mozza pending -> posted with 20% tip, and inject a new pending charge.
            vec![
                ConnectorTransaction {
                    external_id: Some("sfin-tx-settled-1".to_string()),
                    account_external_id: "sfin-acct-sapphire".to_string(),
                    posted_date: "2026-12-17".to_string(),
                    authorized_date: Some("2026-12-16".to_string()),
                    amount_cents: -9600,
                    currency: "USD".to_string(),
                    raw_name: "OSTERIA MOZZA LOS ANGELES CA".to_string(),
                    merchant_name: "Osteria Mozza".to_string(),
                    is_pending: false,
                    category_hint: Some("Dining".to_string()),
                    notes: None,
                    tags: vec![],
                },
                ConnectorTransaction {
                    external_id: Some(format!("sfin-tx-pend-{step}")),
                    account_external_id: "sfin-acct-sapphire".to_string(),
                    posted_date: "2026-12-17".to_string(),
                    authorized_date: Some("2026-12-17".to_string()),
                    amount_cents: -4250 - (step as i64 * 100),
                    currency: "USD".to_string(),
                    raw_name: "TRADER JOE S #142".to_string(),
                    merchant_name: "Trader Joe's".to_string(),
                    is_pending: true,
                    category_hint: Some("Groceries".to_string()),
                    notes: None,
                    tags: vec![],
                },
            ]
        };

        self.shared
            .log_mock_call(NetworkPurpose::BankSync, "/accounts", 200, 2048, None);

        Ok(ConnectorSyncBatch {
            accounts,
            transactions,
            removed_external_ids: Vec::new(),
            next_cursor: Some(format!("{{\"sync_step\":{step}}}")),
            warnings: Vec::new(),
        })
    }
}

/// Deterministic mock Teller BYO connector.
pub struct MockTellerConnector {
    shared: MockShared,
}

impl MockTellerConnector {
    pub fn new(audit_db: Option<Arc<Mutex<Database>>>) -> Self {
        Self {
            shared: MockShared::new(
                "mock-teller",
                ConnectorKind::Teller,
                MockConnectorMode::Healthy,
                audit_db,
            ),
        }
    }

    pub fn set_mode(&self, mode: MockConnectorMode) {
        self.shared.set_mode(mode);
    }

    fn sample_accounts() -> Vec<ConnectorAccount> {
        vec![ConnectorAccount {
            external_id: "teller-acct-amex".to_string(),
            name: "Amex Personal Gold".to_string(),
            mask: Some("1008".to_string()),
            institution_name: "American Express".to_string(),
            account_type: AccountType::Credit,
            account_subtype: Some("credit_card".to_string()),
            currency: "USD".to_string(),
            current_balance_cents: -92_400,
            available_balance_cents: Some(1_907_600),
        }]
    }
}

#[async_trait]
impl FinanceConnector for MockTellerConnector {
    fn kind(&self) -> ConnectorKind {
        ConnectorKind::Teller
    }

    async fn health_check(&self) -> Result<ConnectorHealth, ConnectorError> {
        self.shared
            .check_mode(NetworkPurpose::HealthCheck, "/accounts")?;
        self.shared
            .log_mock_call(NetworkPurpose::HealthCheck, "/accounts", 200, 384, None);
        Ok(ConnectorHealth {
            status: ConnectionStatus::Healthy,
            message: Some("Mock Teller BYO mTLS healthy (1 account)".to_string()),
            latency_ms: 12,
        })
    }

    async fn sync_accounts(&self) -> Result<Vec<ConnectorAccount>, ConnectorError> {
        self.shared
            .check_mode(NetworkPurpose::BankSync, "/accounts")?;
        self.shared
            .log_mock_call(NetworkPurpose::BankSync, "/accounts", 200, 768, None);
        Ok(Self::sample_accounts())
    }

    async fn sync_transactions(
        &self,
        _cursor: Option<&str>,
    ) -> Result<ConnectorSyncBatch, ConnectorError> {
        self.shared
            .check_mode(NetworkPurpose::BankSync, "/accounts/transactions")?;
        let step = self.shared.next_sync_step();

        let transactions = if step == 1 {
            vec![ConnectorTransaction {
                external_id: Some("teller-tx-pend-1".to_string()),
                account_external_id: "teller-acct-amex".to_string(),
                posted_date: "2026-12-16".to_string(),
                authorized_date: None,
                amount_cents: -1850,
                currency: "USD".to_string(),
                raw_name: "SWEETGREEN #44".to_string(),
                merchant_name: "Sweetgreen".to_string(),
                is_pending: true,
                category_hint: Some("Dining".to_string()),
                notes: None,
                tags: vec![],
            }]
        } else {
            vec![
                ConnectorTransaction {
                    external_id: Some("teller-tx-pend-1".to_string()),
                    account_external_id: "teller-acct-amex".to_string(),
                    posted_date: "2026-12-17".to_string(),
                    authorized_date: None,
                    amount_cents: -1850,
                    currency: "USD".to_string(),
                    raw_name: "SWEETGREEN #44".to_string(),
                    merchant_name: "Sweetgreen".to_string(),
                    is_pending: false,
                    category_hint: Some("Dining".to_string()),
                    notes: None,
                    tags: vec![],
                },
                ConnectorTransaction {
                    external_id: Some(format!("teller-tx-new-{step}")),
                    account_external_id: "teller-acct-amex".to_string(),
                    posted_date: "2026-12-17".to_string(),
                    authorized_date: None,
                    amount_cents: -1599,
                    currency: "USD".to_string(),
                    raw_name: "SPOTIFY USA".to_string(),
                    merchant_name: "Spotify".to_string(),
                    is_pending: true,
                    category_hint: Some("Subscriptions".to_string()),
                    notes: None,
                    tags: vec![],
                },
            ]
        };

        self.shared.log_mock_call(
            NetworkPurpose::BankSync,
            "/accounts/transactions",
            200,
            1536,
            None,
        );

        Ok(ConnectorSyncBatch {
            accounts: Self::sample_accounts(),
            transactions,
            removed_external_ids: Vec::new(),
            next_cursor: Some(format!("{{\"sync_step\":{step}}}")),
            warnings: Vec::new(),
        })
    }
}

/// Deterministic mock Plaid BYO connector (defaults to `NeedsReauth` if desired via `with_mode`).
pub struct MockPlaidConnector {
    shared: MockShared,
}

impl MockPlaidConnector {
    pub fn new(audit_db: Option<Arc<Mutex<Database>>>) -> Self {
        Self::with_mode(MockConnectorMode::Healthy, audit_db)
    }

    pub fn with_mode(mode: MockConnectorMode, audit_db: Option<Arc<Mutex<Database>>>) -> Self {
        Self {
            shared: MockShared::new("mock-plaid", ConnectorKind::Plaid, mode, audit_db),
        }
    }

    pub fn set_mode(&self, mode: MockConnectorMode) {
        self.shared.set_mode(mode);
    }

    fn sample_accounts() -> Vec<ConnectorAccount> {
        vec![
            ConnectorAccount {
                external_id: "plaid-acct-vanguard".to_string(),
                name: "Vanguard Brokerage".to_string(),
                mask: Some("7741".to_string()),
                institution_name: "Vanguard".to_string(),
                account_type: AccountType::Investment,
                account_subtype: Some("brokerage".to_string()),
                currency: "USD".to_string(),
                current_balance_cents: 18_450_000,
                available_balance_cents: Some(320_000),
            },
            ConnectorAccount {
                external_id: "plaid-acct-mortgage".to_string(),
                name: "Primary Residence Mortgage".to_string(),
                mask: Some("0019".to_string()),
                institution_name: "First Republic".to_string(),
                account_type: AccountType::Mortgage,
                account_subtype: Some("mortgage".to_string()),
                currency: "USD".to_string(),
                current_balance_cents: -41_200_000,
                available_balance_cents: None,
            },
        ]
    }
}

#[async_trait]
impl FinanceConnector for MockPlaidConnector {
    fn kind(&self) -> ConnectorKind {
        ConnectorKind::Plaid
    }

    async fn health_check(&self) -> Result<ConnectorHealth, ConnectorError> {
        self.shared
            .check_mode(NetworkPurpose::HealthCheck, "/accounts/get")?;
        self.shared
            .log_mock_call(NetworkPurpose::HealthCheck, "/accounts/get", 200, 420, None);
        Ok(ConnectorHealth {
            status: ConnectionStatus::Healthy,
            message: Some("Mock Plaid BYO healthy (2 accounts)".to_string()),
            latency_ms: 16,
        })
    }

    async fn sync_accounts(&self) -> Result<Vec<ConnectorAccount>, ConnectorError> {
        self.shared
            .check_mode(NetworkPurpose::BankSync, "/accounts/get")?;
        self.shared
            .log_mock_call(NetworkPurpose::BankSync, "/accounts/get", 200, 890, None);
        Ok(Self::sample_accounts())
    }

    async fn sync_transactions(
        &self,
        _cursor: Option<&str>,
    ) -> Result<ConnectorSyncBatch, ConnectorError> {
        self.shared
            .check_mode(NetworkPurpose::BankSync, "/transactions/sync")?;
        let step = self.shared.next_sync_step();

        let transactions = if step == 1 {
            vec![ConnectorTransaction {
                external_id: Some("plaid-tx-div-1".to_string()),
                account_external_id: "plaid-acct-vanguard".to_string(),
                posted_date: "2026-12-15".to_string(),
                authorized_date: None,
                amount_cents: 42_500,
                currency: "USD".to_string(),
                raw_name: "VTI QUARTERLY DIVIDEND".to_string(),
                merchant_name: "Vanguard Dividend".to_string(),
                is_pending: false,
                category_hint: Some("Dividends & Interest".to_string()),
                notes: None,
                tags: vec![],
            }]
        } else {
            vec![ConnectorTransaction {
                external_id: Some(format!("plaid-tx-mtg-{step}")),
                account_external_id: "plaid-acct-mortgage".to_string(),
                posted_date: "2026-12-17".to_string(),
                authorized_date: None,
                amount_cents: -285_000,
                currency: "USD".to_string(),
                raw_name: "MONTHLY MORTGAGE PAYMENT".to_string(),
                merchant_name: "First Republic Mortgage".to_string(),
                is_pending: false,
                category_hint: Some("Mortgage & Rent".to_string()),
                notes: None,
                tags: vec![],
            }]
        };

        self.shared.log_mock_call(
            NetworkPurpose::BankSync,
            "/transactions/sync",
            200,
            1600,
            None,
        );

        Ok(ConnectorSyncBatch {
            accounts: Self::sample_accounts(),
            transactions,
            removed_external_ids: Vec::new(),
            next_cursor: Some(format!("plaid-mock-cursor-{step}")),
            warnings: Vec::new(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::reconcile::{apply_reconciliation_to_db, ReconcileConfig};
    use hearth_core::db::MasterKey;
    use hearth_core::privacy::NetworkLogFilter;
    use hearth_core::types::PrivacyScope;

    #[tokio::test]
    async fn mock_simplefin_promotes_pending_and_records_network_log() {
        let db = Arc::new(Mutex::new(
            Database::open_in_memory(&MasterKey::from_bytes([0x44; 32])).unwrap(),
        ));
        {
            let guard = db.lock().unwrap();
            let now = "2026-12-01T00:00:00Z";
            guard
                .conn()
                .execute(
                    "INSERT INTO users (id, email, display_name, role, password_hash, created_at, updated_at)
                     VALUES ('u1', 'a@b.c', 'Alex', 'admin', 'h', ?1, ?1)",
                    [now],
                )
                .unwrap();
            guard
                .conn()
                .execute(
                    "INSERT INTO accounts (
                        id, owner_user_id, visibility, external_id, name, institution_name,
                        account_type, currency, current_balance_cents, is_manual, is_hidden,
                        created_at, updated_at
                     ) VALUES (
                        'acct-sapphire', 'u1', 'shared', 'sfin-acct-sapphire', 'Sapphire', 'Chase',
                        'credit', 'USD', -284500, 0, 0, ?1, ?1
                     )",
                    [now],
                )
                .unwrap();
        }

        let mock = MockSimpleFinConnector::new(Some(Arc::clone(&db)));
        assert_eq!(mock.kind(), ConnectorKind::Simplefin);
        let health = mock.health_check().await.unwrap();
        assert_eq!(health.status, ConnectionStatus::Healthy);

        let batch1 = mock.sync_transactions(None).await.unwrap();
        let batch2 = mock
            .sync_transactions(batch1.next_cursor.as_deref())
            .await
            .unwrap();

        let guard = db.lock().unwrap();
        let cfg = ReconcileConfig::default();
        let s1 = apply_reconciliation_to_db(
            guard.conn(),
            "acct-sapphire",
            &batch1.transactions,
            &[],
            &cfg,
        )
        .unwrap();
        assert_eq!(s1.inserted, 2);

        let s2 = apply_reconciliation_to_db(
            guard.conn(),
            "acct-sapphire",
            &batch2.transactions,
            &[],
            &cfg,
        )
        .unwrap();
        assert_eq!(s2.promoted_pending, 1);
        assert_eq!(s2.inserted, 1);

        let logs = NetworkLogger::list(guard.conn(), &NetworkLogFilter::default()).unwrap();
        assert_eq!(logs.len(), 3);
        assert!(logs.iter().all(|l| l.privacy_scope == PrivacyScope::OnThisHost));
    }

    #[tokio::test]
    async fn mock_connectors_simulate_needs_reauth_and_rate_limit() {
        let plaid = MockPlaidConnector::with_mode(MockConnectorMode::NeedsReauth, None);
        let err = plaid.health_check().await.unwrap_err();
        assert!(matches!(err, ConnectorError::NeedsReauth(_)));
        assert_eq!(err.to_connection_status(), ConnectionStatus::NeedsReauth);

        plaid.set_mode(MockConnectorMode::Healthy);
        assert_eq!(
            plaid.health_check().await.unwrap().status,
            ConnectionStatus::Healthy
        );

        let teller = MockTellerConnector::new(None);
        teller.set_mode(MockConnectorMode::RateLimited);
        let err = teller.sync_accounts().await.unwrap_err();
        assert!(matches!(err, ConnectorError::RateLimited(_)));
    }
}
