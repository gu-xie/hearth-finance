//! Hearth Finance Server binary entrypoint.

use anyhow::Context;
use chrono::Utc;
use hearth_core::config::HearthConfig;
use hearth_core::db::{Database, MasterKey};
use hearth_core::demo::{clear_sample_data, seed_sample_data_for_user};
use hearth_server::build_router;
use hearth_server::state::AppState;
use rusqlite::OptionalExtension;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use tracing_subscriber::EnvFilter;
use zeroize::Zeroize;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CliCommand {
    Serve,
    SeedSampleData,
    ClearSampleData,
}

fn parse_cli_args<I, S>(args: I) -> anyhow::Result<CliCommand>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut cmd = CliCommand::Serve;
    for raw in args {
        match raw.as_ref() {
            "--seed-sample-data" => {
                if cmd == CliCommand::ClearSampleData {
                    anyhow::bail!("cannot combine --seed-sample-data and --clear-sample-data");
                }
                cmd = CliCommand::SeedSampleData;
            }
            "--clear-sample-data" => {
                if cmd == CliCommand::SeedSampleData {
                    anyhow::bail!("cannot combine --seed-sample-data and --clear-sample-data");
                }
                cmd = CliCommand::ClearSampleData;
            }
            other => {
                anyhow::bail!(
                    "unknown argument '{other}' (supported flags: --seed-sample-data, --clear-sample-data)"
                );
            }
        }
    }
    Ok(cmd)
}

#[derive(Default)]
struct EnvOverrides {
    config_path: Option<String>,
    demo_mode: Option<String>,
    host: Option<String>,
    port: Option<String>,
    db_path: Option<String>,
    local_only: Option<String>,
    cookie_secure: Option<String>,
    public_url: Option<String>,
}

impl EnvOverrides {
    fn from_process_env() -> Self {
        Self {
            config_path: std::env::var("HEARTH_CONFIG").ok(),
            demo_mode: std::env::var("HEARTH_DEMO_MODE").ok(),
            host: std::env::var("HEARTH_HOST").ok(),
            port: std::env::var("HEARTH_PORT").ok(),
            db_path: std::env::var("HEARTH_DB_PATH").ok(),
            local_only: std::env::var("HEARTH_LOCAL_ONLY").ok(),
            cookie_secure: std::env::var("HEARTH_COOKIE_SECURE").ok(),
            public_url: std::env::var("HEARTH_PUBLIC_URL").ok(),
        }
    }
}

fn parse_bool_str(val: &str) -> Option<bool> {
    let trimmed = val.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(matches!(
            trimmed.to_ascii_lowercase().as_str(),
            "1" | "true" | "yes" | "on"
        ))
    }
}

fn non_empty_env(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.trim().is_empty())
}

fn load_config_with(env: &EnvOverrides, default_config_path: &Path) -> anyhow::Result<HearthConfig> {
    let mut cfg = if let Some(path) = env.config_path.as_deref().filter(|p| !p.trim().is_empty()) {
        HearthConfig::load_from_file(Path::new(path))
            .with_context(|| format!("failed to load HEARTH_CONFIG from {path}"))?
    } else if default_config_path.exists() {
        HearthConfig::load_from_file(default_config_path)
            .with_context(|| format!("failed to load {}", default_config_path.display()))?
    } else {
        HearthConfig::default()
    };

    if let Some(demo) = env.demo_mode.as_deref().and_then(parse_bool_str) {
        cfg.server.demo_mode = demo;
    }
    if let Some(host) = env.host.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        cfg.server.host = host.to_string();
    }
    if let Some(port_str) = env.port.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let port = port_str
            .parse::<u16>()
            .with_context(|| format!("invalid HEARTH_PORT value '{port_str}'"))?;
        cfg.server.port = port;
    }
    if let Some(db_path) = env.db_path.as_deref().filter(|s| !s.trim().is_empty()) {
        cfg.database.path = PathBuf::from(db_path);
    }
    if let Some(local_only) = env.local_only.as_deref().and_then(parse_bool_str) {
        cfg.privacy.local_only_mode = local_only;
    }
    if let Some(cookie_secure) = env.cookie_secure.as_deref().and_then(parse_bool_str) {
        cfg.server.cookie_secure = cookie_secure;
    }
    if let Some(public_url) = env
        .public_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        cfg.server.public_url = Some(public_url.to_string());
    }

    cfg.validate()?;
    Ok(cfg)
}

fn load_config() -> anyhow::Result<HearthConfig> {
    let env = EnvOverrides::from_process_env();
    load_config_with(&env, Path::new("./config.toml"))
}

fn load_master_key_from_file(path: &Path) -> anyhow::Result<MasterKey> {
    let mut raw = std::fs::read_to_string(path).with_context(|| {
        format!("failed to read HEARTH_MASTER_KEY_FILE from {}", path.display())
    })?;
    let parsed = MasterKey::from_hex(raw.trim()).with_context(|| {
        format!(
            "invalid HEARTH_MASTER_KEY_FILE at {} (expected 64 hex chars)",
            path.display()
        )
    });
    raw.zeroize();
    parsed
}

fn resolve_master_key_with(
    master_key_file: Option<&str>,
    master_key_hex: Option<String>,
    demo_mode: bool,
    db_path: &Path,
) -> anyhow::Result<MasterKey> {
    if let Some(path) = master_key_file.filter(|p| !p.trim().is_empty()) {
        return load_master_key_from_file(Path::new(path));
    }
    if let Some(mut hex_key) = master_key_hex.filter(|k| !k.trim().is_empty()) {
        let parsed = MasterKey::from_hex(hex_key.trim())
            .context("invalid HEARTH_MASTER_KEY (expected 64 hex chars)");
        hex_key.zeroize();
        return parsed;
    }
    if demo_mode {
        return Ok(MasterKey::from_bytes([0x42; 32]));
    }
    if db_path.exists() {
        anyhow::bail!(
            "existing database found at {} without a master key; set HEARTH_MASTER_KEY or HEARTH_MASTER_KEY_FILE to unlock it",
            db_path.display()
        );
    }

    tracing::warn!(
        "HEARTH_MASTER_KEY and HEARTH_MASTER_KEY_FILE are not set; using ephemeral key (set 64-hex-char HEARTH_MASTER_KEY or HEARTH_MASTER_KEY_FILE for persistent encrypted storage)"
    );
    let mut bytes = [0u8; 32];
    rand::RngCore::fill_bytes(&mut rand::rngs::OsRng, &mut bytes);
    let key = MasterKey::from_bytes(bytes);
    bytes.zeroize();
    Ok(key)
}

fn resolve_master_key(demo_mode: bool, db_path: &Path) -> anyhow::Result<MasterKey> {
    let key_file = std::env::var("HEARTH_MASTER_KEY_FILE").ok();
    let key_hex = std::env::var("HEARTH_MASTER_KEY").ok();
    resolve_master_key_with(key_file.as_deref(), key_hex, demo_mode, db_path)
}

fn ensure_db_parent_dir(db_path: &Path) -> anyhow::Result<()> {
    if let Some(parent) = db_path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).with_context(|| {
                format!(
                    "failed to create parent directory {} for database {}",
                    parent.display(),
                    db_path.display()
                )
            })?;
        }
    }
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        if let Err(err) = tokio::signal::ctrl_c().await {
            tracing::error!(error = %err, "failed to install Ctrl+C signal handler");
        }
    };

    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut signal) => {
                signal.recv().await;
            }
            Err(err) => {
                tracing::error!(error = %err, "failed to install SIGTERM signal handler");
                std::future::pending::<()>().await;
            }
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {
            tracing::info!("received SIGINT (Ctrl+C), shutting down Hearth Finance server");
        }
        _ = terminate => {
            tracing::info!("received SIGTERM, shutting down Hearth Finance server");
        }
    }
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("hearth_server=info,tower_http=info")),
        )
        .init();

    let cli_cmd = parse_cli_args(std::env::args().skip(1))?;
    let cfg = load_config()?;
    let master_key = resolve_master_key(cfg.server.demo_mode, &cfg.database.path)?;

    match cli_cmd {
        CliCommand::SeedSampleData => {
            ensure_db_parent_dir(&cfg.database.path)?;
            let db = Database::open_file(&cfg.database.path, &master_key)?;
            let admin_id: Option<String> = db
                .conn()
                .query_row(
                    "SELECT id FROM users WHERE role = 'admin' ORDER BY created_at ASC LIMIT 1",
                    [],
                    |r| r.get(0),
                )
                .optional()?;
            let Some(admin_id) = admin_id else {
                anyhow::bail!(
                    "no admin user found in database {}; complete initial setup before running --seed-sample-data",
                    cfg.database.path.display()
                );
            };
            let summary = seed_sample_data_for_user(db.conn(), &admin_id, Utc::now().date_naive())?;
            println!(
                "Seeded 12-month sample dataset: {} accounts, {} transactions ({} unreviewed, {} pending), {} connections, {} rules, {} recurring series, {} reports, {} balance snapshots, {} network logs.",
                summary.accounts,
                summary.transactions,
                summary.unreviewed_transactions,
                summary.pending_transactions,
                summary.connections,
                summary.rules,
                summary.recurring_series,
                summary.saved_reports,
                summary.balance_snapshots,
                summary.network_logs,
            );
            return Ok(());
        }
        CliCommand::ClearSampleData => {
            ensure_db_parent_dir(&cfg.database.path)?;
            let db = Database::open_file(&cfg.database.path, &master_key)?;
            let summary = clear_sample_data(db.conn())?;
            println!(
                "Cleared sample dataset: deleted {} accounts, {} transactions, {} connections, {} rules, {} recurring series, {} reports, {} balance snapshots, {} tags, {} network logs.",
                summary.deleted_accounts,
                summary.deleted_transactions,
                summary.deleted_connections,
                summary.deleted_rules,
                summary.deleted_recurring_series,
                summary.deleted_saved_reports,
                summary.deleted_balance_snapshots,
                summary.deleted_tags,
                summary.deleted_network_logs,
            );
            return Ok(());
        }
        CliCommand::Serve => {}
    }

    let static_dir = non_empty_env("HEARTH_STATIC_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("./dist"));

    let db = if cfg.server.demo_mode && non_empty_env("HEARTH_DB_PATH").is_none() {
        tracing::info!("starting in HEARTH_DEMO_MODE=1 with in-memory encrypted SQLCipher database");
        Database::open_in_memory(&master_key)?
    } else {
        ensure_db_parent_dir(&cfg.database.path)?;
        tracing::info!(path = %cfg.database.path.display(), "opening encrypted SQLCipher database");
        Database::open_file(&cfg.database.path, &master_key)?
    };

    let addr: SocketAddr = format!("{}:{}", cfg.server.host, cfg.server.port)
        .parse()
        .context("invalid server bind address")?;

    let state = AppState::new(db, &master_key, cfg, static_dir)?;
    let app = build_router(state);

    tracing::info!(%addr, "Hearth Finance server listening");
    let listener = tokio::net::TcpListener::bind(addr).await?;
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    const VALID_HEX_A: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const VALID_HEX_B: &str = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

    #[test]
    fn master_key_file_loads_valid_trimmed_and_precedence() {
        let dir = TempDir::new().unwrap();
        let key_path = dir.path().join("master.key");
        std::fs::write(&key_path, format!("  \n{VALID_HEX_A}\r\n  ")).unwrap();

        let db_path = dir.path().join("hearth.db");
        let resolved = resolve_master_key_with(
            Some(key_path.to_str().unwrap()),
            Some(VALID_HEX_B.to_string()),
            false,
            &db_path,
        )
        .expect("valid key file with whitespace should load");

        let expected = MasterKey::from_hex(VALID_HEX_A).unwrap();
        assert_eq!(resolved.as_bytes(), expected.as_bytes());
    }

    #[test]
    fn master_key_file_fails_fast_on_missing_or_invalid() {
        let dir = TempDir::new().unwrap();
        let missing = dir.path().join("does-not-exist.key");
        let db_path = dir.path().join("hearth.db");

        let err = resolve_master_key_with(
            Some(missing.to_str().unwrap()),
            Some(VALID_HEX_B.to_string()),
            false,
            &db_path,
        )
        .expect_err("missing key file must fail fast even if HEARTH_MASTER_KEY is set");
        assert!(err.to_string().contains("HEARTH_MASTER_KEY_FILE"));

        let bad_file = dir.path().join("bad.key");
        std::fs::write(&bad_file, "not-64-hex-chars\n").unwrap();
        let err = resolve_master_key_with(
            Some(bad_file.to_str().unwrap()),
            None,
            false,
            &db_path,
        )
        .expect_err("invalid key file contents must fail fast");
        assert!(err.to_string().contains("HEARTH_MASTER_KEY_FILE"));
    }

    #[test]
    fn existing_persistent_db_requires_explicit_master_key() {
        let dir = TempDir::new().unwrap();
        let db_path = dir.path().join("existing.db");
        std::fs::write(&db_path, b"encrypted-placeholder").unwrap();

        let err = resolve_master_key_with(None, None, false, &db_path)
            .expect_err("existing DB without key must refuse ephemeral key");
        let msg = err.to_string();
        assert!(msg.contains("HEARTH_MASTER_KEY"));
        assert!(msg.contains("HEARTH_MASTER_KEY_FILE"));

        // Demo mode still works with deterministic demo key even if db_path exists.
        let demo_key = resolve_master_key_with(None, None, true, &db_path).unwrap();
        assert_eq!(demo_key.as_bytes(), &[0x42; 32]);

        // Non-existent DB without key in non-demo mode generates an ephemeral key.
        let fresh_path = dir.path().join("fresh.db");
        let eph = resolve_master_key_with(None, None, false, &fresh_path).unwrap();
        assert_ne!(eph.as_bytes(), &[0x42; 32]);
    }

    #[test]
    fn load_config_applies_cookie_secure_and_public_url_overrides() {
        let dir = TempDir::new().unwrap();
        let env = EnvOverrides {
            cookie_secure: Some("true".to_string()),
            public_url: Some("  https://hearth.tailnet.ts.net  ".to_string()),
            db_path: Some(dir.path().join("nested/data/hearth.db").to_str().unwrap().to_string()),
            ..Default::default()
        };

        let cfg = load_config_with(&env, &dir.path().join("missing.toml")).unwrap();
        assert!(cfg.server.cookie_secure);
        assert_eq!(
            cfg.server.public_url.as_deref(),
            Some("https://hearth.tailnet.ts.net")
        );

        ensure_db_parent_dir(&cfg.database.path).unwrap();
        assert!(cfg.database.path.parent().unwrap().is_dir());
    }
}
