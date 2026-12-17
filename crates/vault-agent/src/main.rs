//! `hearth-vault` CLI & daemon entrypoint.

use anyhow::{bail, Context, Result};
use hearth_core::config::HearthConfig;
use hearth_core::db::Database;
use hearth_server::build_router;
use hearth_server::state::AppState;
use hearth_vault::protocol::{PairInitResponse, PairPollResponse};
use hearth_vault::storage::{current_os_name, default_data_dir, AgentConfig, VaultPaths};
use hearth_vault::tunnel::run_tunnel_forever;
use rand::rngs::OsRng;
use rand::RngCore;
use std::path::PathBuf;
use std::time::Duration;

fn print_usage() {
    println!(
        "hearth-vault {} — Hearth Money Privacy Vault Agent

USAGE:
  hearth-vault pair [--server https://hearthmoney.app] [--name \"My Mac\"] [--data-dir PATH]
  hearth-vault run [--headless] [--server https://hearthmoney.app] [--data-dir PATH]
  hearth-vault status [--data-dir PATH]
  hearth-vault export-recovery-key [--data-dir PATH]",
        env!("CARGO_PKG_VERSION")
    );
}

struct CliOpts {
    command: String,
    server: Option<String>,
    name: Option<String>,
    data_dir: Option<PathBuf>,
}

fn parse_args() -> Result<CliOpts> {
    let mut args = std::env::args().skip(1);
    let command = args.next().unwrap_or_else(|| "help".to_string());
    let mut server = None;
    let mut name = None;
    let mut data_dir = None;

    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--server" => server = Some(args.next().context("missing value for --server")?),
            "--name" => name = Some(args.next().context("missing value for --name")?),
            "--data-dir" => {
                data_dir = Some(PathBuf::from(
                    args.next().context("missing value for --data-dir")?,
                ))
            }
            "--headless" => {}
            "-h" | "--help" => {
                return Ok(CliOpts {
                    command: "help".to_string(),
                    server: None,
                    name: None,
                    data_dir: None,
                });
            }
            other => bail!("unknown argument: {other}"),
        }
    }

    Ok(CliOpts {
        command,
        server,
        name,
        data_dir,
    })
}

async fn cmd_pair(paths: &VaultPaths, server_override: Option<String>, name_override: Option<String>) -> Result<()> {
    paths.ensure_dir()?;
    let mut cfg = paths.load_config()?;
    if let Some(s) = server_override {
        cfg.server_url = s.trim_end_matches('/').to_string();
    }
    if let Some(n) = name_override {
        cfg.device_name = n;
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .build()?;
    let init_url = format!("{}/api/v1/vaults/pair/init", cfg.server_url);
    let init: PairInitResponse = client
        .post(&init_url)
        .json(&serde_json::json!({
            "device_name": cfg.device_name,
            "os": current_os_name(),
            "app_version": env!("CARGO_PKG_VERSION"),
        }))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;

    println!("\nPair your Hearth Money Privacy Vault:");
    println!("  Code: {}", init.code);
    println!("  Open: {}\n", init.verification_url);
    println!("Waiting for confirmation in your browser...");

    let poll_url = format!("{}/api/v1/vaults/pair/poll", cfg.server_url);
    let poll_interval = Duration::from_secs(init.poll_interval_seconds.max(2));
    loop {
        tokio::time::sleep(poll_interval).await;
        let resp = client
            .post(&poll_url)
            .json(&serde_json::json!({ "poll_token": init.poll_token }))
            .send()
            .await?;
        if resp.status() == reqwest::StatusCode::NOT_FOUND {
            bail!("pairing code expired before confirmation");
        }
        let parsed: PairPollResponse = resp.error_for_status()?.json().await?;
        if let PairPollResponse::Paired {
            vault_token,
            tunnel_url,
            ..
        } = parsed
        {
            paths.save_vault_token(&vault_token)?;
            cfg.tunnel_url = Some(tunnel_url.clone());
            paths.save_config(&cfg)?;
            let _ = paths.load_or_create_master_key()?;
            println!("Paired successfully!");
            println!("  Device: {}", cfg.device_name);
            println!("  Tunnel: {tunnel_url}");
            println!("  Data:   {}", paths.root.display());
            println!("\nRun `hearth-vault run --headless` to connect your vault.");
            return Ok(());
        }
    }
}

async fn cmd_run(paths: &VaultPaths, server_override: Option<String>) -> Result<()> {
    paths.ensure_dir()?;
    let cfg: AgentConfig = paths.load_config()?;
    let vault_token = paths
        .load_vault_token()?
        .context("vault is not paired yet — run `hearth-vault pair` first")?;
    let (master_key, _hex) = paths.load_or_create_master_key()?;

    let tunnel_url = if let Some(s) = server_override {
        format!(
            "{}/api/v1/vault-tunnel",
            s.trim_end_matches('/').replacen("http", "ws", 1)
        )
    } else if let Some(u) = cfg.tunnel_url {
        u
    } else {
        format!(
            "{}/api/v1/vault-tunnel",
            cfg.server_url.trim_end_matches('/').replacen("http", "ws", 1)
        )
    };

    let mut hearth_cfg = HearthConfig::default();
    hearth_cfg.database.path = paths.db_path.clone();
    let db = Database::open_file(&paths.db_path, &master_key)?;

    let mut secret_bytes = [0u8; 32];
    OsRng.fill_bytes(&mut secret_bytes);
    let tunnel_auth_secret = hex::encode(secret_bytes);

    let state = AppState::new_for_vault_tunnel(db, &master_key, hearth_cfg, tunnel_auth_secret.clone())?;
    let events_tx = state.events_tx.clone();
    let router = build_router(state);

    run_tunnel_forever(
        tunnel_url,
        vault_token.to_string(),
        tunnel_auth_secret,
        router,
        events_tx,
    )
    .await;
    Ok(())
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "hearth_vault=info,hearth_server=warn".into()),
        )
        .init();

    let opts = parse_args()?;
    let paths = VaultPaths::new(opts.data_dir.unwrap_or_else(default_data_dir));

    match opts.command.as_str() {
        "pair" => cmd_pair(&paths, opts.server, opts.name).await,
        "run" => cmd_run(&paths, opts.server).await,
        "status" => {
            let cfg = paths.load_config()?;
            let paired = paths.load_vault_token()?.is_some();
            println!("Hearth Vault {}", env!("CARGO_PKG_VERSION"));
            println!("  Data dir: {}", paths.root.display());
            println!("  Device:   {}", cfg.device_name);
            println!("  Server:   {}", cfg.server_url);
            println!("  Paired:   {}", if paired { "yes" } else { "no" });
            Ok(())
        }
        "export-recovery-key" => {
            let (_key, hex_key) = paths.load_or_create_master_key()?;
            println!("Store this 64-character recovery key offline (e.g. password manager):");
            println!("{}", hex_key.as_str());
            Ok(())
        }
        _ => {
            print_usage();
            Ok(())
        }
    }
}
