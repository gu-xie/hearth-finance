//! Hearth Money Core Crate (`hearth-core`).
//!
//! Provides the encrypted SQLCipher database layer, envelope-encrypted secret vault,
//! strict configuration loader, outbound URL privacy classification and network audit logger,
//! shared domain/wire types, and deterministic demo data generator.

pub mod config;
pub mod db;
pub mod demo;
pub mod privacy;
pub mod ssrf;
pub mod tenant;
pub mod types;
pub mod vault;

pub use config::{ConfigError, HearthConfig};
pub use db::{Database, DbError, MasterKey};
pub use demo::{
    clear_sample_data, sample_data_status, seed_demo_data, seed_demo_data_as_of,
    seed_sample_data_for_user, DemoError, DemoSeedSummary, SampleClearSummary, SampleDataStatus,
    SampleSeedSummary,
};
pub use privacy::{
    check_outbound_allowed, classify_url, sanitize_url_path, NetworkLogFilter, NetworkLogger,
    PrivacyError, UrlClassification,
};
pub use types::*;
pub use vault::{EncryptedSqlVault, InMemorySecretStore, SecretStore, VaultError};
