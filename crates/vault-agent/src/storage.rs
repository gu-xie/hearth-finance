//! Local data directory, agent configuration, SQLCipher master key, and vault
//! device token storage (mode-0600 files by default, OS Keychain with `--features keychain`).

use anyhow::{Context, Result};
use hearth_core::db::MasterKey;
use rand::rngs::OsRng;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use zeroize::Zeroizing;

#[cfg(feature = "keychain")]
const KEYCHAIN_SERVICE: &str = "app.hearthmoney.vault";
#[cfg(feature = "keychain")]
const KEYCHAIN_MASTER_KEY_USER: &str = "master_key";
#[cfg(feature = "keychain")]
const KEYCHAIN_VAULT_TOKEN_USER: &str = "vault_token";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentConfig {
    pub server_url: String,
    pub tunnel_url: Option<String>,
    pub device_name: String,
}

impl Default for AgentConfig {
    fn default() -> Self {
        Self {
            server_url: "https://hearthmoney.app".to_string(),
            tunnel_url: None,
            device_name: default_device_name(),
        }
    }
}

pub fn default_device_name() -> String {
    std::env::var("HOSTNAME")
        .or_else(|_| std::env::var("COMPUTERNAME"))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("Hearth Vault ({})", current_os_name()))
}

pub fn current_os_name() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else {
        "linux"
    }
}

pub fn default_data_dir() -> PathBuf {
    if cfg!(target_os = "macos") {
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home)
                .join("Library")
                .join("Application Support")
                .join("HearthVault");
        }
    } else if cfg!(target_os = "windows") {
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            return PathBuf::from(local).join("HearthVault");
        }
    } else if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
        return PathBuf::from(xdg).join("hearth-vault");
    } else if let Ok(home) = std::env::var("HOME") {
        return PathBuf::from(home)
            .join(".local")
            .join("share")
            .join("hearth-vault");
    }
    PathBuf::from(".hearth-vault")
}

fn write_secret_file(path: &Path, content: &str) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(path, content).with_context(|| format!("writing secret file {}", path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

#[derive(Debug, Clone)]
pub struct VaultPaths {
    pub root: PathBuf,
    pub db_path: PathBuf,
    pub config_path: PathBuf,
    pub master_key_path: PathBuf,
    pub token_path: PathBuf,
}

impl VaultPaths {
    pub fn new(root: PathBuf) -> Self {
        Self {
            db_path: root.join("hearth.db"),
            config_path: root.join("agent.json"),
            master_key_path: root.join("master.key"),
            token_path: root.join("vault.token"),
            root,
        }
    }

    pub fn ensure_dir(&self) -> Result<()> {
        fs::create_dir_all(&self.root)
            .with_context(|| format!("creating vault data dir {}", self.root.display()))
    }

    pub fn load_config(&self) -> Result<AgentConfig> {
        if !self.config_path.exists() {
            return Ok(AgentConfig::default());
        }
        let raw = fs::read_to_string(&self.config_path)?;
        Ok(serde_json::from_str(&raw)?)
    }

    pub fn save_config(&self, cfg: &AgentConfig) -> Result<()> {
        self.ensure_dir()?;
        let raw = serde_json::to_string_pretty(cfg)?;
        fs::write(&self.config_path, raw)?;
        Ok(())
    }

    pub fn load_or_create_master_key(&self) -> Result<(MasterKey, Zeroizing<String>)> {
        #[cfg(feature = "keychain")]
        {
            if let Ok(entry) = keyring::Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_MASTER_KEY_USER) {
                if let Ok(existing_hex) = entry.get_password() {
                    let key = MasterKey::from_hex(&existing_hex)
                        .context("invalid master key in OS keychain")?;
                    return Ok((key, Zeroizing::new(existing_hex.trim().to_string())));
                }
            }
        }

        if self.master_key_path.exists() {
            let existing_hex = Zeroizing::new(fs::read_to_string(&self.master_key_path)?.trim().to_string());
            let key = MasterKey::from_hex(&existing_hex)?;
            return Ok((key, existing_hex));
        }

        let mut bytes = [0u8; 32];
        OsRng.fill_bytes(&mut bytes);
        let hex_key = Zeroizing::new(hex::encode(bytes));
        let key = MasterKey::from_bytes(bytes);

        #[cfg(feature = "keychain")]
        {
            if let Ok(entry) = keyring::Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_MASTER_KEY_USER) {
                if entry.set_password(&hex_key).is_ok() {
                    return Ok((key, hex_key));
                }
            }
        }

        self.ensure_dir()?;
        write_secret_file(&self.master_key_path, &hex_key)?;
        Ok((key, hex_key))
    }

    pub fn load_vault_token(&self) -> Result<Option<Zeroizing<String>>> {
        #[cfg(feature = "keychain")]
        {
            if let Ok(entry) = keyring::Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_VAULT_TOKEN_USER) {
                if let Ok(tok) = entry.get_password() {
                    let trimmed = tok.trim().to_string();
                    if !trimmed.is_empty() {
                        return Ok(Some(Zeroizing::new(trimmed)));
                    }
                }
            }
        }

        if self.token_path.exists() {
            let trimmed = fs::read_to_string(&self.token_path)?.trim().to_string();
            if !trimmed.is_empty() {
                return Ok(Some(Zeroizing::new(trimmed)));
            }
        }
        Ok(None)
    }

    pub fn save_vault_token(&self, token: &str) -> Result<()> {
        #[cfg(feature = "keychain")]
        {
            if let Ok(entry) = keyring::Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_VAULT_TOKEN_USER) {
                if entry.set_password(token).is_ok() {
                    return Ok(());
                }
            }
        }

        self.ensure_dir()?;
        write_secret_file(&self.token_path, token)
    }
}
