//! Shared application state (`AppState`) for the Hearth Money Axum server.

use crate::error::ApiError;
use chrono::Utc;
use hearth_classify::{
    build_decision_router, DbNetworkAuditSink, DecisionProvider, MockDecisionProvider,
    NetworkAuditSink,
};
use hearth_connectors::mock::{
    MockConnectorMode, MockPlaidConnector, MockSimpleFinConnector, MockTellerConnector,
};
use hearth_core::config::{DecisionRouterMode, HearthConfig};
use hearth_core::db::{Database, MasterKey};
use hearth_core::demo::{seed_demo_data, DEMO_ALEX_ID};
use hearth_core::vault::{EncryptedSqlVault, SecretStore};
use hearth_insights::{InsightsProvider, MockInsightsProvider, OpenAiCompatibleInsightsProvider};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};
use tokio::sync::broadcast;

/// Server-Sent Event payload broadcast on `/api/v1/events`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SseEvent {
    pub event: String,
    pub data: serde_json::Value,
    pub timestamp: String,
}

/// Live mock connector instances for demo mode fault simulation & sync progression.
pub struct DemoMockConnectors {
    pub simplefin: Arc<MockSimpleFinConnector>,
    pub teller: Arc<MockTellerConnector>,
    pub plaid: Arc<MockPlaidConnector>,
    pub connection_modes: HashMap<String, MockConnectorMode>,
}

impl DemoMockConnectors {
    pub fn new(db: Arc<Mutex<Database>>) -> Self {
        Self {
            simplefin: Arc::new(MockSimpleFinConnector::new(Some(Arc::clone(&db)))),
            teller: Arc::new(MockTellerConnector::new(Some(Arc::clone(&db)))),
            plaid: Arc::new(MockPlaidConnector::new(Some(db))),
            connection_modes: HashMap::new(),
        }
    }

    pub fn reset(&mut self) {
        self.simplefin.set_mode(MockConnectorMode::Healthy);
        self.teller.set_mode(MockConnectorMode::Healthy);
        self.plaid.set_mode(MockConnectorMode::Healthy);
        self.connection_modes.clear();
    }
}

pub struct AppStateInner {
    pub db: Arc<Mutex<Database>>,
    pub vault: Arc<EncryptedSqlVault>,
    pub config: RwLock<HearthConfig>,
    pub decision_provider: RwLock<Arc<dyn DecisionProvider>>,
    pub insights_provider: RwLock<Arc<dyn InsightsProvider>>,
    pub events_tx: broadcast::Sender<SseEvent>,
    pub demo_mode: bool,
    pub demo_active_user_id: RwLock<String>,
    pub demo_mocks: RwLock<DemoMockConnectors>,
    pub static_dir: PathBuf,
    /// Strictly opt-in per-process shared secret used ONLY by `hearth-vault` for
    /// in-process multiplexed tunnel dispatch. Always `None` in standalone HTTP mode.
    pub tunnel_auth_secret: Option<String>,
}

/// Thread-safe, cheaply cloneable Axum state handle.
#[derive(Clone)]
pub struct AppState(pub Arc<AppStateInner>);

impl std::ops::Deref for AppState {
    type Target = AppStateInner;

    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl AppState {
    /// Builds `AppState` from an open SQLCipher `Database`, `MasterKey`, `HearthConfig`,
    /// and static asset directory. When `config.server.demo_mode` is true, automatically
    /// seeds the 12-month Alex & Sam demo household if the database has no users yet.
    pub fn new(
        db: Database,
        master_key: &MasterKey,
        config: HearthConfig,
        static_dir: PathBuf,
    ) -> anyhow::Result<Self> {
        Self::new_with_tunnel_secret(db, master_key, config, static_dir, None)
    }

    /// Builds `AppState` for the embedded `hearth-vault` agent with a per-process
    /// shared secret authorizing verified `X-Hearth-User-*` tunnel headers.
    pub fn new_for_vault_tunnel(
        db: Database,
        master_key: &MasterKey,
        config: HearthConfig,
        tunnel_auth_secret: String,
    ) -> anyhow::Result<Self> {
        Self::new_with_tunnel_secret(
            db,
            master_key,
            config,
            PathBuf::from("./dist"),
            Some(tunnel_auth_secret),
        )
    }

    fn new_with_tunnel_secret(
        db: Database,
        master_key: &MasterKey,
        config: HearthConfig,
        static_dir: PathBuf,
        tunnel_auth_secret: Option<String>,
    ) -> anyhow::Result<Self> {
        let demo_mode = config.server.demo_mode;
        let db = Arc::new(Mutex::new(db));
        let vault = Arc::new(EncryptedSqlVault::new(Arc::clone(&db), master_key)?);

        if demo_mode {
            let guard = db
                .lock()
                .map_err(|_| anyhow::anyhow!("database lock poisoned"))?;
            let user_count: i64 =
                guard
                    .conn()
                    .query_row("SELECT COUNT(*) FROM users", [], |r| r.get(0))?;
            if user_count == 0 {
                seed_demo_data(guard.conn())?;
            }
        }

        let decision_provider =
            Self::build_decision_provider(&config, demo_mode, &db, &vault);
        let insights_provider =
            Self::build_insights_provider(&config, demo_mode, &db, &vault);
        let (events_tx, _) = broadcast::channel(256);
        let demo_mocks = DemoMockConnectors::new(Arc::clone(&db));

        Ok(Self(Arc::new(AppStateInner {
            db,
            vault,
            config: RwLock::new(config),
            decision_provider: RwLock::new(decision_provider),
            insights_provider: RwLock::new(insights_provider),
            events_tx,
            demo_mode,
            demo_active_user_id: RwLock::new(DEMO_ALEX_ID.to_string()),
            demo_mocks: RwLock::new(demo_mocks),
            static_dir,
            tunnel_auth_secret,
        })))
    }

    /// Convenience constructor for ephemeral in-memory demo mode (used in tests & `--demo`).
    pub fn new_in_memory_demo() -> anyhow::Result<Self> {
        let key = MasterKey::from_bytes([0x42; 32]);
        let db = Database::open_in_memory(&key)?;
        let mut config = HearthConfig::default();
        config.server.demo_mode = true;
        Self::new(db, &key, config, PathBuf::from("./dist"))
    }

    /// Convenience constructor for ephemeral in-memory production-mode testing (setup required).
    pub fn new_in_memory_fresh() -> anyhow::Result<Self> {
        let key = MasterKey::from_bytes([0x24; 32]);
        let db = Database::open_in_memory(&key)?;
        let config = HearthConfig::default();
        Self::new(db, &key, config, PathBuf::from("./dist"))
    }

    fn build_decision_provider(
        config: &HearthConfig,
        demo_mode: bool,
        db: &Arc<Mutex<Database>>,
        vault: &Arc<EncryptedSqlVault>,
    ) -> Arc<dyn DecisionProvider> {
        if demo_mode && config.ai.decision.mode == DecisionRouterMode::Off {
            return Arc::new(MockDecisionProvider::new("mock-decision"));
        }
        let secrets: Arc<dyn SecretStore> = Arc::clone(vault) as Arc<dyn SecretStore>;
        let audit: Arc<dyn NetworkAuditSink> =
            Arc::new(DbNetworkAuditSink::new(Arc::clone(db)));
        match build_decision_router(
            &config.ai.decision,
            config.privacy.local_only_mode,
            Some(secrets),
            Some(audit),
        ) {
            Ok(router) => router,
            Err(err) => {
                tracing::warn!(error = %err, "falling back to MockDecisionProvider");
                Arc::new(MockDecisionProvider::new("mock-decision"))
            }
        }
    }

    fn build_insights_provider(
        config: &HearthConfig,
        demo_mode: bool,
        db: &Arc<Mutex<Database>>,
        vault: &Arc<EncryptedSqlVault>,
    ) -> Arc<dyn InsightsProvider> {
        if !config.ai.insights.enabled {
            return Arc::new(MockInsightsProvider::new(Arc::clone(db)));
        }
        let secrets: Arc<dyn SecretStore> = Arc::clone(vault) as Arc<dyn SecretStore>;
        match OpenAiCompatibleInsightsProvider::new(
            config.ai.insights.clone(),
            config.privacy.local_only_mode,
            Arc::clone(db),
            Some(secrets),
        ) {
            Ok(provider) => Arc::new(provider),
            Err(err) => {
                tracing::warn!(error = %err, demo_mode, "falling back to MockInsightsProvider");
                Arc::new(MockInsightsProvider::new(Arc::clone(db)))
            }
        }
    }

    /// Rebuilds the active `DecisionProvider` and `InsightsProvider` after config changes
    /// (such as toggling `local_only_mode` or updating AI endpoints).
    pub fn rebuild_ai_providers(&self) -> Result<(), ApiError> {
        let cfg = self
            .config
            .read()
            .map_err(|_| ApiError::internal("config lock poisoned"))?
            .clone();
        let dec = Self::build_decision_provider(&cfg, self.demo_mode, &self.db, &self.vault);
        let ins = Self::build_insights_provider(&cfg, self.demo_mode, &self.db, &self.vault);

        *self
            .decision_provider
            .write()
            .map_err(|_| ApiError::internal("decision provider lock poisoned"))? = dec;
        *self
            .insights_provider
            .write()
            .map_err(|_| ApiError::internal("insights provider lock poisoned"))? = ins;
        Ok(())
    }

    pub fn local_only_mode(&self) -> bool {
        self.config
            .read()
            .map(|c| c.privacy.local_only_mode)
            .unwrap_or(false)
    }

    pub fn emit_event(&self, event: impl Into<String>, data: serde_json::Value) {
        let _ = self.events_tx.send(SseEvent {
            event: event.into(),
            data,
            timestamp: Utc::now().to_rfc3339(),
        });
    }

    pub fn lock_db(&self) -> Result<std::sync::MutexGuard<'_, Database>, ApiError> {
        self.db
            .lock()
            .map_err(|_| ApiError::internal("database lock poisoned"))
    }
}
