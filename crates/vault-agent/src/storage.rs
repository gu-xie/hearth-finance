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
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default)]
    pub auto_update: bool,
    #[serde(default)]
    pub onboarding_completed: bool,
}

fn default_theme() -> String {
    "dark".to_string()
}

impl Default for AgentConfig {
    fn default() -> Self {
        Self {
            server_url: "https://hearthmoney.app".to_string(),
            tunnel_url: None,
            device_name: default_device_name(),
            theme: default_theme(),
            auto_update: false,
            onboarding_completed: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SecretBackend {
    Keychain,
    File,
    None,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StorageSummary {
    pub root: String,
    pub db_exists: bool,
    pub db_size_bytes: u64,
    pub has_config: bool,
    pub has_master_key: bool,
    pub master_key_backend: SecretBackend,
    pub has_vault_token: bool,
    pub vault_token_backend: SecretBackend,
    pub keychain_compiled: bool,
}

#[derive(Debug, Clone)]
pub struct ResetOptions {
    pub full: bool,
    pub backup_dir: Option<PathBuf>,
    pub remove_launch_agent: bool,
    pub clear_keychain: bool,
}

impl Default for ResetOptions {
    fn default() -> Self {
        Self {
            full: false,
            backup_dir: None,
            remove_launch_agent: true,
            clear_keychain: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResetReport {
    pub full: bool,
    pub removed_files: Vec<String>,
    pub removed_keychain_items: Vec<String>,
    pub backup_path: Option<String>,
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

    pub fn has_keychain_secret(&self, user: &str) -> bool {
        #[cfg(feature = "keychain")]
        {
            if let Ok(entry) = keyring::Entry::new(KEYCHAIN_SERVICE, user) {
                return entry
                    .get_password()
                    .ok()
                    .map(Zeroizing::new)
                    .is_some_and(|v| !v.trim().is_empty());
            }
        }
        let _ = user;
        false
    }

    fn delete_keychain_secret(user: &str) -> bool {
        #[cfg(feature = "keychain")]
        {
            if let Ok(entry) = keyring::Entry::new(KEYCHAIN_SERVICE, user) {
                return entry.delete_credential().is_ok();
            }
        }
        let _ = user;
        false
    }

    pub fn master_key_backend(&self) -> SecretBackend {
        if self.has_keychain_secret("master_key") {
            SecretBackend::Keychain
        } else if self.master_key_path.exists() {
            SecretBackend::File
        } else {
            SecretBackend::None
        }
    }

    pub fn vault_token_backend(&self) -> SecretBackend {
        if self.has_keychain_secret("vault_token") {
            SecretBackend::Keychain
        } else if self.token_path.exists() {
            SecretBackend::File
        } else {
            SecretBackend::None
        }
    }

    pub fn has_master_key(&self) -> bool {
        self.master_key_backend() != SecretBackend::None
    }

    pub fn db_size_bytes(&self) -> u64 {
        let mut total = 0u64;
        for p in self.db_related_paths() {
            if let Ok(meta) = fs::metadata(p) {
                total = total.saturating_add(meta.len());
            }
        }
        total
    }

    fn db_related_paths(&self) -> [PathBuf; 3] {
        let base = self.db_path.to_string_lossy();
        [
            self.db_path.clone(),
            PathBuf::from(format!("{base}-wal")),
            PathBuf::from(format!("{base}-shm")),
        ]
    }

    pub fn summary(&self) -> StorageSummary {
        let master_backend = self.master_key_backend();
        let token_backend = self.vault_token_backend();
        StorageSummary {
            root: self.root.display().to_string(),
            db_exists: self.db_path.exists(),
            db_size_bytes: self.db_size_bytes(),
            has_config: self.config_path.exists(),
            has_master_key: master_backend != SecretBackend::None,
            master_key_backend: master_backend,
            has_vault_token: token_backend != SecretBackend::None,
            vault_token_backend: token_backend,
            keychain_compiled: cfg!(feature = "keychain"),
        }
    }

    /// Validates and persists a user-supplied 64-character hex master key.
    pub fn import_master_key(&self, hex_input: &str) -> Result<()> {
        let normalized = Zeroizing::new(
            hex_input
                .chars()
                .filter(|c| !c.is_whitespace() && *c != '-')
                .collect::<String>()
                .to_lowercase(),
        );
        let _ = MasterKey::from_hex(normalized.as_str())
            .context("recovery key must be 64 hexadecimal characters (32 bytes)")?;

        #[cfg(feature = "keychain")]
        {
            if let Ok(entry) = keyring::Entry::new(KEYCHAIN_SERVICE, KEYCHAIN_MASTER_KEY_USER) {
                match entry.set_password(normalized.as_str()) {
                    Ok(()) => {
                        if self.master_key_path.exists() {
                            let _ = fs::remove_file(&self.master_key_path);
                        }
                        return Ok(());
                    }
                    Err(err) if self.has_keychain_secret(KEYCHAIN_MASTER_KEY_USER) => {
                        anyhow::bail!(
                            "failed to overwrite existing master key in OS keychain: {err}"
                        );
                    }
                    Err(_) => {}
                }
            }
        }

        self.ensure_dir()?;
        write_secret_file(&self.master_key_path, normalized.as_str())
    }

    /// Backs up the encrypted SQLCipher ledger (`hearth.db` + `-wal`) and `agent.json`.
    /// Never copies plaintext `master.key` or `vault.token` files.
    pub fn backup_encrypted_data(&self, dest_dir: &Path) -> Result<PathBuf> {
        fs::create_dir_all(dest_dir)
            .with_context(|| format!("creating backup directory {}", dest_dir.display()))?;
        let base = self.db_path.to_string_lossy();
        let wal = PathBuf::from(format!("{base}-wal"));
        for src in [&self.db_path, &wal, &self.config_path] {
            if src.exists() {
                if let Some(name) = src.file_name() {
                    fs::copy(src, dest_dir.join(name))
                        .with_context(|| format!("backing up {}", src.display()))?;
                }
            }
        }
        Ok(dest_dir.to_path_buf())
    }

    /// Resets vault state so onboarding can be re-run cleanly.
    /// - Soft reset (`full == false`): clears `vault.token` (file + Keychain) and `agent.json`,
    ///   preserving `hearth.db` and `master.key`.
    /// - Full reset (`full == true`): also removes `hearth.db*` and `master.key` (file + Keychain).
    pub fn reset(&self, opts: &ResetOptions) -> Result<ResetReport> {
        let mut report = ResetReport {
            full: opts.full,
            removed_files: Vec::new(),
            removed_keychain_items: Vec::new(),
            backup_path: None,
        };

        if let Some(ref backup_dir) = opts.backup_dir {
            if self.db_path.exists() || self.config_path.exists() {
                let saved = self.backup_encrypted_data(backup_dir)?;
                report.backup_path = Some(saved.display().to_string());
            }
        }

        let mut files_to_remove: Vec<PathBuf> =
            vec![self.token_path.clone(), self.config_path.clone()];
        if opts.full {
            files_to_remove.extend(self.db_related_paths());
            files_to_remove.push(self.master_key_path.clone());
        }

        for path in files_to_remove {
            if path.exists() {
                fs::remove_file(&path)
                    .with_context(|| format!("removing {}", path.display()))?;
                if let Some(name) = path.file_name() {
                    report
                        .removed_files
                        .push(name.to_string_lossy().into_owned());
                }
            }
        }

        if opts.clear_keychain {
            if Self::delete_keychain_secret("vault_token") {
                report.removed_keychain_items.push("vault_token".to_string());
            }
            if opts.full && Self::delete_keychain_secret("master_key") {
                report.removed_keychain_items.push("master_key".to_string());
            }
        }

        if opts.remove_launch_agent {
            if let Some(plist) = launch_agent_plist_path() {
                if plist.exists() {
                    fs::remove_file(&plist)
                        .with_context(|| format!("removing {}", plist.display()))?;
                    report
                        .removed_files
                        .push("app.hearthmoney.vault.plist".to_string());
                }
            }
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                if let Ok(status) = std::process::Command::new("reg")
                    .args([
                        "delete",
                        r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                        "/v",
                        "HearthVault",
                        "/f",
                    ])
                    .creation_flags(CREATE_NO_WINDOW)
                    .status()
                {
                    if status.success() {
                        report
                            .removed_files
                            .push(r"HKCU\...\Run\HearthVault".to_string());
                    }
                }
            }
        }

        Ok(report)
    }
}

pub fn launch_agent_plist_path() -> Option<PathBuf> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    let home = std::env::var_os("HOME")?;
    Some(
        PathBuf::from(home)
            .join("Library")
            .join("LaunchAgents")
            .join("app.hearthmoney.vault.plist"),
    )
}

pub fn default_backup_dir() -> Option<PathBuf> {
    let home = if cfg!(target_os = "windows") {
        std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?
    } else {
        std::env::var_os("HOME")?
    };
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    Some(
        PathBuf::from(home)
            .join("Desktop")
            .join(format!("HearthVault-backup-{stamp}")),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_paths() -> (tempfile::TempDir, VaultPaths) {
        let dir = tempfile::tempdir().expect("tempdir");
        let paths = VaultPaths::new(dir.path().to_path_buf());
        paths.ensure_dir().expect("ensure dir");
        (dir, paths)
    }

    #[test]
    fn soft_reset_preserves_db_and_master_key() {
        let (_dir, paths) = temp_paths();
        fs::write(&paths.db_path, b"encrypted-db").unwrap();
        fs::write(&paths.master_key_path, "00".repeat(32)).unwrap();
        fs::write(&paths.token_path, "tok-123").unwrap();
        paths.save_config(&AgentConfig::default()).unwrap();

        let report = paths
            .reset(&ResetOptions {
                full: false,
                backup_dir: None,
                remove_launch_agent: false,
                clear_keychain: false,
            })
            .unwrap();

        assert!(!report.full);
        assert!(paths.db_path.exists());
        assert!(paths.master_key_path.exists());
        assert!(!paths.token_path.exists());
        assert!(!paths.config_path.exists());
    }

    #[test]
    fn full_reset_with_backup_wipes_all_and_excludes_plaintext_keys_from_backup() {
        let (_dir, paths) = temp_paths();
        let backup_root = tempfile::tempdir().unwrap();
        let backup_dest = backup_root.path().join("snap");

        let wal_path = PathBuf::from(format!("{}-wal", paths.db_path.to_string_lossy()));
        let shm_path = PathBuf::from(format!("{}-shm", paths.db_path.to_string_lossy()));
        fs::write(&paths.db_path, b"encrypted-db").unwrap();
        fs::write(&wal_path, b"encrypted-wal").unwrap();
        fs::write(&shm_path, b"shm").unwrap();
        fs::write(&paths.master_key_path, "aa".repeat(32)).unwrap();
        fs::write(&paths.token_path, "tok-123").unwrap();
        paths.save_config(&AgentConfig::default()).unwrap();

        let report = paths
            .reset(&ResetOptions {
                full: true,
                backup_dir: Some(backup_dest.clone()),
                remove_launch_agent: false,
                clear_keychain: false,
            })
            .unwrap();

        assert!(report.full);
        assert_eq!(report.backup_path.as_deref(), Some(backup_dest.to_string_lossy().as_ref()));
        assert!(!paths.db_path.exists());
        assert!(!wal_path.exists());
        assert!(!shm_path.exists());
        assert!(!paths.master_key_path.exists());
        assert!(!paths.token_path.exists());
        assert!(!paths.config_path.exists());

        // Backup contains encrypted db + config, never plaintext keys.
        assert!(backup_dest.join("hearth.db").exists());
        assert!(backup_dest.join("hearth.db-wal").exists());
        assert!(backup_dest.join("agent.json").exists());
        assert!(!backup_dest.join("master.key").exists());
        assert!(!backup_dest.join("vault.token").exists());
    }

    #[test]
    fn import_master_key_rejects_invalid_hex() {
        let (_dir, paths) = temp_paths();
        assert!(paths.import_master_key("not-hex").is_err());
        assert!(paths.import_master_key("abcd").is_err());
    }
}
