//! Hearth Finance Server binary entrypoint.

use anyhow::Context;
use hearth_core::config::HearthConfig;
use hearth_core::db::{Database, MasterKey};
use hearth_server::build_router;
use hearth_server::state::AppState;
use std::net::SocketAddr;
use std::path::PathBuf;
use tracing_subscriber::EnvFilter;

fn parse_bool_env(name: &str) -> Option<bool> {
    std::env::var(name).ok().map(|v| {
        matches!(
            v.trim().to_ascii_lowercase().as_str(),
            "1" | "true" | "yes" | "on"
        )
    })
}

fn load_config() -> anyhow::Result<HearthConfig> {
    let mut cfg = if let Ok(path) = std::env::var("HEARTH_CONFIG") {
        HearthConfig::load_from_file(&PathBuf::from(&path))
            .with_context(|| format!("failed to load HEARTH_CONFIG from {path}"))?
    } else if PathBuf::from("./config.toml").exists() {
        HearthConfig::load_from_file(&PathBuf::from("./config.toml"))
            .context("failed to load ./config.toml")?
    } else {
        HearthConfig::default()
    };

    if let Some(demo) = parse_bool_env("HEARTH_DEMO_MODE") {
        cfg.server.demo_mode = demo;
    }
    if let Ok(host) = std::env::var("HEARTH_HOST") {
        if !host.trim().is_empty() {
            cfg.server.host = host;
        }
    }
    if let Ok(port_str) = std::env::var("HEARTH_PORT") {
        if let Ok(port) = port_str.parse::<u16>() {
            cfg.server.port = port;
        }
    }
    if let Ok(db_path) = std::env::var("HEARTH_DB_PATH") {
        if !db_path.trim().is_empty() {
            cfg.database.path = PathBuf::from(db_path);
        }
    }
    if let Some(local_only) = parse_bool_env("HEARTH_LOCAL_ONLY") {
        cfg.privacy.local_only_mode = local_only;
    }

    cfg.validate()?;
    Ok(cfg)
}

fn resolve_master_key(demo_mode: bool) -> anyhow::Result<MasterKey> {
    if let Ok(hex_key) = std::env::var("HEARTH_MASTER_KEY") {
        return MasterKey::from_hex(&hex_key)
            .context("invalid HEARTH_MASTER_KEY (expected 64 hex chars)");
    }
    if demo_mode {
        return Ok(MasterKey::from_bytes([0x42; 32]));
    }
    // Derive a deterministic local dev key if neither demo mode nor HEARTH_MASTER_KEY is set,
    // logging a clear warning for production operators.
    tracing::warn!(
        "HEARTH_MASTER_KEY is not set; using ephemeral key (set 64-hex-char HEARTH_MASTER_KEY for persistent encrypted storage)"
    );
    let mut bytes = [0u8; 32];
    rand::RngCore::fill_bytes(&mut rand::rngs::OsRng, &mut bytes);
    Ok(MasterKey::from_bytes(bytes))
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("hearth_server=info,tower_http=info")),
        )
        .init();

    let cfg = load_config()?;
    let master_key = resolve_master_key(cfg.server.demo_mode)?;
    let static_dir = std::env::var("HEARTH_STATIC_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("./dist"));

    let db = if cfg.server.demo_mode && std::env::var("HEARTH_DB_PATH").is_err() {
        tracing::info!("starting in HEARTH_DEMO_MODE=1 with in-memory encrypted SQLCipher database");
        Database::open_in_memory(&master_key)?
    } else {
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
    axum::serve(listener, app).await?;
    Ok(())
}
