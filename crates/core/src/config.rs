//! Strict configuration loader for Hearth Money (`config.toml`).
//!
//! All structs use `#[serde(deny_unknown_fields)]` so plaintext secrets such as
//! `api_key`, `password`, `token`, `secret`, or `access_url` are strictly rejected.
//! Credentials must live exclusively in the envelope-encrypted `secrets` vault.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum ConfigError {
    #[error("failed to read config file {path}: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error("invalid config.toml (unknown or secret fields are forbidden): {0}")]
    Parse(#[from] toml::de::Error),
    #[error("config validation error: {0}")]
    Validation(String),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields, default)]
pub struct HearthConfig {
    pub server: ServerConfig,
    pub database: DatabaseConfig,
    pub privacy: PrivacyConfig,
    pub sync: SyncConfig,
    pub ai: AiConfig,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct ServerConfig {
    pub host: String,
    pub port: u16,
    pub public_url: Option<String>,
    pub demo_mode: bool,
    pub cookie_secure: bool,
    pub session_ttl_hours: u64,
}

impl Default for ServerConfig {
    fn default() -> Self {
        Self {
            host: "127.0.0.1".to_string(),
            port: 8080,
            public_url: None,
            demo_mode: false,
            cookie_secure: false,
            session_ttl_hours: 24 * 14,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct DatabaseConfig {
    pub path: PathBuf,
}

impl Default for DatabaseConfig {
    fn default() -> Self {
        Self {
            path: PathBuf::from("./data/hearth.db"),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct PrivacyConfig {
    /// When true, blocks any outbound HTTP request targeting an `external_host`.
    pub local_only_mode: bool,
    pub redact_logs: bool,
}

impl Default for PrivacyConfig {
    fn default() -> Self {
        Self {
            local_only_mode: false,
            redact_logs: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct SyncConfig {
    pub enabled: bool,
    pub interval_minutes: u64,
    pub lookback_days: u32,
}

impl Default for SyncConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            interval_minutes: 360,
            lookback_days: 30,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields, default)]
pub struct AiConfig {
    pub decision: DecisionConfig,
    pub insights: InsightsConfig,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum DecisionRouterMode {
    #[default]
    Off,
    Jev,
    JevCompatible,
    Gemini,
    Logprob,
    Fallback,
    Compare,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DecisionEndpointConfig {
    pub provider_id: String,
    pub kind: DecisionRouterMode,
    pub endpoint: String,
    pub model: String,
    /// Optional vault key reference (never the secret value itself).
    pub secret_key_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct DecisionConfig {
    pub mode: DecisionRouterMode,
    pub primary: Option<DecisionEndpointConfig>,
    pub fallback: Option<DecisionEndpointConfig>,
    pub shadow: Option<DecisionEndpointConfig>,
    pub auto_apply_threshold: f64,
    pub timeout_ms: u64,
}

impl Default for DecisionConfig {
    fn default() -> Self {
        Self {
            mode: DecisionRouterMode::Off,
            primary: None,
            fallback: None,
            shadow: None,
            auto_apply_threshold: 0.85,
            timeout_ms: 8_000,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct InsightsConfig {
    pub enabled: bool,
    pub provider_id: String,
    pub endpoint: String,
    pub model: String,
    /// Optional vault key reference (never the secret value itself).
    pub secret_key_name: Option<String>,
    pub timeout_ms: u64,
}

impl Default for InsightsConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            provider_id: "local-ollama".to_string(),
            endpoint: "http://127.0.0.1:11434/v1".to_string(),
            model: "qwen2.5:7b-instruct".to_string(),
            secret_key_name: None,
            timeout_ms: 30_000,
        }
    }
}

impl HearthConfig {
    pub fn from_toml_str(input: &str) -> Result<Self, ConfigError> {
        let cfg: Self = toml::from_str(input)?;
        cfg.validate()?;
        Ok(cfg)
    }

    pub fn load_from_file(path: &Path) -> Result<Self, ConfigError> {
        let content = std::fs::read_to_string(path).map_err(|source| ConfigError::Io {
            path: path.to_path_buf(),
            source,
        })?;
        Self::from_toml_str(&content)
    }

    pub fn validate(&self) -> Result<(), ConfigError> {
        if !(0.0..=1.0).contains(&self.ai.decision.auto_apply_threshold) {
            return Err(ConfigError::Validation(
                "ai.decision.auto_apply_threshold must be between 0.0 and 1.0".to_string(),
            ));
        }
        if self.sync.interval_minutes == 0 {
            return Err(ConfigError::Validation(
                "sync.interval_minutes must be > 0".to_string(),
            ));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_config_is_valid() {
        let cfg = HearthConfig::default();
        assert!(cfg.validate().is_ok());
        assert_eq!(cfg.server.port, 8080);
        assert!(!cfg.privacy.local_only_mode);
        assert_eq!(cfg.ai.decision.mode, DecisionRouterMode::Off);
    }

    #[test]
    fn parses_valid_toml() {
        let raw = r#"
[server]
host = "0.0.0.0"
port = 9090
demo_mode = true

[privacy]
local_only_mode = true

[ai.decision]
mode = "jev_compatible"
auto_apply_threshold = 0.9

[ai.decision.primary]
provider_id = "local-clef"
kind = "jev_compatible"
endpoint = "http://127.0.0.1:8787/v1/decide"
model = "clef-finance-v1"
secret_key_name = "ai.decision.primary"

[ai.insights]
enabled = true
provider_id = "local-ollama"
endpoint = "http://127.0.0.1:11434/v1"
model = "llama3.1:8b"
"#;
        let cfg = HearthConfig::from_toml_str(raw).expect("valid config should parse");
        assert_eq!(cfg.server.port, 9090);
        assert!(cfg.privacy.local_only_mode);
        assert_eq!(cfg.ai.decision.mode, DecisionRouterMode::JevCompatible);
        assert_eq!(
            cfg.ai
                .decision
                .primary
                .as_ref()
                .and_then(|p| p.secret_key_name.as_deref()),
            Some("ai.decision.primary")
        );
    }

    #[test]
    fn rejects_plaintext_secrets_and_unknown_fields() {
        let bad_cases = [
            "[ai.insights]\napi_key = \"sk-12345\"\n",
            "[ai.decision]\napi_key = \"sk-secret\"\n",
            "[server]\npassword = \"hunter2\"\n",
            "simplefin_access_url = \"https://user:pass@bridge.simplefin.org\"\n",
            "[privacy]\ntoken = \"abc\"\n",
        ];

        for raw in bad_cases {
            let err = HearthConfig::from_toml_str(raw)
                .expect_err("config with plaintext secret field must be rejected");
            assert!(
                matches!(err, ConfigError::Parse(_)),
                "expected parse error for {raw}, got {err:?}"
            );
        }
    }

    #[test]
    fn rejects_out_of_range_threshold() {
        let raw = "[ai.decision]\nauto_apply_threshold = 1.5\n";
        let err = HearthConfig::from_toml_str(raw).expect_err("threshold > 1.0 must fail");
        assert!(matches!(err, ConfigError::Validation(_)));
    }
}
