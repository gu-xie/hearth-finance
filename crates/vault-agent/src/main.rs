//! `hearth-vault` CLI, daemon, and macOS/Windows tray GUI entrypoint.
#![cfg_attr(
    all(target_os = "windows", feature = "gui"),
    windows_subsystem = "windows"
)]

use anyhow::{bail, Context, Result};
use hearth_vault::pairing::{
    build_http_client, init_pairing, open_vault_runtime, poll_pairing_once, revoke_self_vault,
    save_paired_vault,
};
use hearth_vault::protocol::PairPollResponse;
use hearth_vault::storage::{default_backup_dir, default_data_dir, ResetOptions, VaultPaths};
use hearth_vault::tunnel::run_tunnel_forever;
use hearth_vault::update;
use std::path::PathBuf;
use std::time::Duration;

fn print_usage() {
    println!(
        "hearth-vault {} — Hearth Money Privacy Vault Agent

USAGE:
  hearth-vault pair [--server https://hearthmoney.app] [--name \"My Mac\"] [--data-dir PATH]
  hearth-vault run [--auto-update] [--headless] [--server https://hearthmoney.app] [--data-dir PATH]
  hearth-vault check-update
  hearth-vault update
  hearth-vault status [--data-dir PATH]
  hearth-vault diagnostics [--data-dir PATH]
  hearth-vault export-recovery-key [--data-dir PATH]
  hearth-vault reset [--full] [--backup [PATH]] [--revoke] [--keep-launch-agent] [--yes] [--data-dir PATH]
  hearth-vault --gui [--server https://hearthmoney.app] [--data-dir PATH]
  hearth-vault --smoke-test",
        env!("CARGO_PKG_VERSION")
    );
}

struct CliOpts {
    auto_update: bool,
    full: bool,
    revoke: bool,
    keep_launch_agent: bool,
    yes: bool,
    backup: Option<Option<PathBuf>>,
    command: String,
    server: Option<String>,
    name: Option<String>,
    data_dir: Option<PathBuf>,
}

fn help_opts() -> CliOpts {
    CliOpts {
        auto_update: false,
        full: false,
        revoke: false,
        keep_launch_agent: false,
        yes: false,
        backup: None,
        command: "help".to_string(),
        server: None,
        name: None,
        data_dir: None,
    }
}

fn default_command() -> String {
    #[cfg(all(feature = "gui", any(target_os = "macos", target_os = "windows")))]
    {
        "gui".to_string()
    }
    #[cfg(not(all(feature = "gui", any(target_os = "macos", target_os = "windows"))))]
    {
        "run".to_string()
    }
}

fn open_in_browser(url: &str) {
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open").arg(url).spawn();
    }
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("cmd")
            .args(["/C", "start", "", url])
            .spawn();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = std::process::Command::new("xdg-open").arg(url).spawn();
    }
}

fn parse_args() -> Result<CliOpts> {
    // macOS LaunchServices may pass a legacy `-psn_0_...` argument when opening a .app bundle.
    let mut args = std::env::args()
        .skip(1)
        .filter(|arg| !arg.starts_with("-psn_"))
        .peekable();

    let command = match args.peek().map(String::as_str) {
        None => default_command(),
        Some("--gui") => {
            args.next();
            "gui".to_string()
        }
        Some("--smoke-test") => {
            args.next();
            "smoke-test".to_string()
        }
        Some("-h" | "--help") => return Ok(help_opts()),
        Some(_) => args.next().unwrap_or_else(default_command),
    };

    let mut auto_update = false;
    let mut full = false;
    let mut revoke = false;
    let mut keep_launch_agent = false;
    let mut yes = false;
    let mut backup: Option<Option<PathBuf>> = None;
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
            "--backup" => {
                if let Some(next) = args.peek() {
                    if !next.starts_with('-') {
                        backup = Some(Some(PathBuf::from(args.next().unwrap())));
                    } else {
                        backup = Some(None);
                    }
                } else {
                    backup = Some(None);
                }
            }
            "--full" => full = true,
            "--revoke" => revoke = true,
            "--keep-launch-agent" => keep_launch_agent = true,
            "--yes" | "-y" => yes = true,
            "--headless" => {}
            "--auto-update" => auto_update = true,
            "-h" | "--help" => return Ok(help_opts()),
            other => bail!("unknown argument: {other}"),
        }
    }

    Ok(CliOpts {
        auto_update,
        full,
        revoke,
        keep_launch_agent,
        yes,
        backup,
        command,
        server,
        name,
        data_dir,
    })
}

async fn cmd_pair(
    paths: &VaultPaths,
    server_override: Option<String>,
    name_override: Option<String>,
) -> Result<()> {
    paths.ensure_dir()?;
    let mut cfg = paths.load_config()?;
    if let Some(s) = server_override {
        cfg.server_url = s.trim_end_matches('/').to_string();
    }
    if let Some(n) = name_override {
        cfg.device_name = n;
    }

    let client = build_http_client()?;
    let init = init_pairing(&client, &cfg.server_url, &cfg.device_name).await?;

    println!("\nPair your Hearth Money Privacy Vault:");
    println!("  Code: {}", init.code);
    println!("  Open: {}\n", init.verification_url);
    open_in_browser(&init.verification_url);
    println!("Opened pairing screen in your browser. Waiting for confirmation...");

    let poll_interval = Duration::from_secs(init.poll_interval_seconds.max(1));
    let mut consecutive_errors: u32 = 0;
    loop {
        tokio::time::sleep(poll_interval).await;
        match poll_pairing_once(&client, &cfg.server_url, &init.poll_token).await {
            Ok(PairPollResponse::Paired {
                vault_token,
                tunnel_url,
                ..
            }) => {
                save_paired_vault(paths, &mut cfg, &vault_token, &tunnel_url)?;
                println!("Paired successfully!");
                println!("  Device: {}", cfg.device_name);
                println!("  Tunnel: {tunnel_url}");
                println!("  Data:   {}", paths.root.display());
                return Ok(());
            }
            Ok(PairPollResponse::Pending) => {
                consecutive_errors = 0;
            }
            Err(err) => {
                let msg = err.to_string();
                if msg.contains("expired") {
                    return Err(err);
                }
                consecutive_errors += 1;
                if consecutive_errors >= 5 {
                    return Err(err);
                }
                tracing::warn!(error = %err, attempt = consecutive_errors, "transient pairing poll error, retrying");
            }
        }
    }
}

async fn monitor_updates(automatic: bool) {
    loop {
        let result: Result<bool> = async {
            let release = update::check().await?;
            if release.newer()? {
                eprintln!(
                    "Hearth Vault {} available.\n{}",
                    release.tag(),
                    release.notes()
                );
                if automatic {
                    release.install(true).await?;
                    return Ok(true);
                }
            }
            Ok(false)
        }
        .await;
        match result {
            Ok(true) => return,
            Err(error) => tracing::warn!(%error, "Vault update failed"),
            Ok(false) => {}
        }
        tokio::time::sleep(update::INTERVAL).await;
    }
}

async fn cmd_run(
    paths: &VaultPaths,
    server_override: Option<String>,
    automatic: bool,
) -> Result<()> {
    paths.ensure_dir()?;
    if paths.load_vault_token()?.is_none() {
        cmd_pair(paths, server_override.clone(), None).await?;
    }
    let runtime = open_vault_runtime(paths, server_override.as_deref())?;
    let sync_handle = hearth_server::routes::connections::spawn_background_sync(runtime.state);
    let tunnel = run_tunnel_forever(
        runtime.tunnel_url,
        runtime.vault_token,
        runtime.tunnel_auth_secret,
        runtime.router,
        runtime.events_tx,
    );
    if std::env::var_os("HEARTH_DISABLE_UPDATE_CHECKS").is_some()
        || !cfg!(any(target_os = "windows", target_os = "macos"))
    {
        tunnel.await;
    } else {
        tokio::select! {
            _ = tunnel => (),
            _ = monitor_updates(automatic) => (),
        }
    }
    sync_handle.abort();
    Ok(())
}

fn redact_claim_path(path: &str) -> String {
    let mut out = Vec::new();
    let mut redact_next = false;
    for seg in path.split('/') {
        if redact_next && !seg.is_empty() {
            out.push("redacted");
            redact_next = false;
            continue;
        }
        out.push(seg);
        if seg.eq_ignore_ascii_case("claim") {
            redact_next = true;
        }
    }
    out.join("/")
}

fn sanitize_server_host(raw: &str) -> String {
    url::Url::parse(raw)
        .ok()
        .and_then(|u| u.host_str().map(String::from))
        .unwrap_or_else(|| "(invalid server url)".to_string())
}

fn format_diagnostics_report(db: &hearth_core::db::Database) -> Result<String> {
    use hearth_core::privacy::{NetworkLogFilter, NetworkLogger};
    use hearth_core::types::PrivacyScope;
    use std::fmt::Write as _;

    let conn = db.conn();
    let mut out = String::new();
    let _ = writeln!(out, "\nConnections:");
    let mut cstmt = conn.prepare(
        "SELECT connector_kind, status, last_sync_at, last_error, config_json
         FROM connections ORDER BY created_at ASC",
    )?;
    let mut has_conns = false;
    let rows = cstmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, Option<String>>(2)?,
            r.get::<_, Option<String>>(3)?,
            r.get::<_, String>(4)?,
        ))
    })?;
    for row in rows {
        has_conns = true;
        let (kind, status, last_sync, last_err, cfg_json): (
            String,
            String,
            Option<String>,
            Option<String>,
            String,
        ) = row?;
        let bridge_host = serde_json::from_str::<serde_json::Value>(&cfg_json)
            .ok()
            .and_then(|v| v.get("bridge_host").and_then(|h| h.as_str()).map(String::from));
        let _ = writeln!(
            out,
            "  - [{}] status={}{}{}{}",
            kind,
            status,
            bridge_host
                .map(|h| format!(" · host={h}"))
                .unwrap_or_default(),
            last_sync
                .map(|s| format!(" · last_sync={s}"))
                .unwrap_or_default(),
            if last_err.is_some() {
                " · has_error=yes"
            } else {
                ""
            }
        );
    }
    if !has_conns {
        let _ = writeln!(out, "  (none)");
    }

    let _ = writeln!(out, "\nRecent Outbound Network Telemetry (last 20):");
    let entries = NetworkLogger::list(
        conn,
        &NetworkLogFilter {
            limit: Some(20),
            ..Default::default()
        },
    )?;
    if entries.is_empty() {
        let _ = writeln!(out, "  (none)");
    } else {
        for entry in entries {
            let status_label = if entry.privacy_scope == PrivacyScope::Blocked {
                "BLOCKED".to_string()
            } else {
                entry
                    .status_code
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| "ERR".to_string())
            };
            let safe_path = redact_claim_path(&entry.path);
            let _ = writeln!(
                out,
                "  - {} [{}] {} {}{} -> {} ({}ms) scope={}",
                entry.created_at,
                entry.purpose.as_str(),
                entry.method,
                entry.host,
                safe_path,
                status_label,
                entry.duration_ms,
                entry.privacy_scope.as_str(),
            );
        }
    }

    Ok(out)
}

fn cmd_diagnostics(paths: &VaultPaths) -> Result<()> {
    let cfg = paths.load_config()?;
    let paired = paths.load_vault_token()?.is_some();
    println!(
        "Hearth Vault {} Diagnostics (sanitized — no secrets, paths, account names, or balances)",
        env!("CARGO_PKG_VERSION")
    );
    println!("  Server:   {}", sanitize_server_host(&cfg.server_url));
    println!("  Paired:   {}", if paired { "yes" } else { "no" });

    let db_path = &paths.db_path;
    if !db_path.exists() {
        println!("  Database: not initialized yet");
        return Ok(());
    }
    println!("  Database: initialized");

    let (master_key, _) = paths.load_or_create_master_key()?;
    let db = hearth_core::db::Database::open_file(db_path, &master_key)
        .context("failed to open encrypted vault database")?;
    print!("{}", format_diagnostics_report(&db)?);
    Ok(())
}

fn build_tokio_runtime() -> Result<tokio::runtime::Runtime> {
    Ok(tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?)
}

fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "hearth_vault=info,hearth_server=warn".into()),
        )
        .init();

    let opts = parse_args()?;
    if opts.command != "smoke-test" {
        update::cleanup_stale_staging();
    }
    let paths = VaultPaths::new(opts.data_dir.unwrap_or_else(default_data_dir));

    match opts.command.as_str() {
        "smoke-test" => {
            println!("hearth-vault {} ok", env!("CARGO_PKG_VERSION"));
            Ok(())
        }
        "gui" => {
            #[cfg(all(feature = "gui", any(target_os = "macos", target_os = "windows")))]
            {
                hearth_vault::gui::run_gui(paths, opts.server)
            }
            #[cfg(not(all(feature = "gui", any(target_os = "macos", target_os = "windows"))))]
            {
                bail!("GUI mode is only available on macOS and Windows builds compiled with `--features gui`");
            }
        }
        "pair" => build_tokio_runtime()?.block_on(cmd_pair(&paths, opts.server, opts.name)),
        "run" => build_tokio_runtime()?.block_on(cmd_run(&paths, opts.server, opts.auto_update)),
        "check-update" | "update" => build_tokio_runtime()?.block_on(async {
            let release = update::check().await?;
            println!(
                "Installed {} · Latest {}\n{}",
                env!("CARGO_PKG_VERSION"),
                release.tag(),
                release.notes()
            );
            if !release.newer()? {
                println!("Already up to date.");
            } else if opts.command == "update" {
                release.install(false).await?;
                println!("Update installed. Restart Hearth Vault.");
            }
            Ok(())
        }),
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
        "diagnostics" => cmd_diagnostics(&paths),
        "export-recovery-key" => {
            let (_key, hex_key) = paths.load_or_create_master_key()?;
            println!("Store this 64-character recovery key offline (e.g. password manager):");
            println!("{}", hex_key.as_str());
            Ok(())
        }
        "reset" => {
            if opts.full && !opts.yes {
                bail!(
                    "refusing to wipe encrypted ledger and master key without `--yes` (pass `--backup` to save an encrypted copy of hearth.db first)"
                );
            }
            if opts.revoke {
                if let (Ok(cfg), Ok(Some(token))) = (paths.load_config(), paths.load_vault_token())
                {
                    let server = opts.server.as_deref().unwrap_or(&cfg.server_url);
                    let _ = build_tokio_runtime()?.block_on(async {
                        let client = build_http_client()?;
                        if let Err(err) = revoke_self_vault(&client, server, token.as_str()).await {
                            tracing::warn!(%err, "could not revoke vault remotely; continuing local reset");
                        }
                        Ok::<_, anyhow::Error>(())
                    });
                }
            }
            let backup_dir = match opts.backup {
                Some(Some(p)) => Some(p),
                Some(None) => Some(default_backup_dir().context(
                    "could not determine default backup directory (HOME/USERPROFILE unset); pass `--backup PATH` explicitly",
                )?),
                None => None,
            };
            let report = paths.reset(&ResetOptions {
                full: opts.full,
                backup_dir,
                remove_launch_agent: !opts.keep_launch_agent,
                clear_keychain: true,
            })?;
            println!(
                "{} reset complete.",
                if report.full { "Full" } else { "Soft" }
            );
            if let Some(ref b) = report.backup_path {
                println!("  Encrypted backup: {b}");
            }
            println!(
                "  Removed files:    {}",
                if report.removed_files.is_empty() {
                    "(none)".to_string()
                } else {
                    report.removed_files.join(", ")
                }
            );
            if !report.removed_keychain_items.is_empty() {
                println!(
                    "  Keychain cleared: {}",
                    report.removed_keychain_items.join(", ")
                );
            }
            Ok(())
        }
        _ => {
            print_usage();
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diagnostics_report_queries_schema_and_redacts_claim_tokens() {
        use hearth_core::db::{Database, MasterKey};
        use hearth_core::privacy::{NetworkLogger, RecordNetworkRequest};
        use hearth_core::types::NetworkPurpose;

        let db = Database::open_in_memory(&MasterKey::from_bytes([3u8; 32])).unwrap();
        NetworkLogger::record(
            db.conn(),
            RecordNetworkRequest {
                purpose: NetworkPurpose::BankSync,
                provider_id: "simplefin-test".to_string(),
                method: "POST".to_string(),
                raw_url: "https://beta-bridge.simplefin.org/simplefin/claim/SECRET_TOKEN_XYZ"
                    .to_string(),
                status_code: Some(307),
                bytes_sent: 0,
                bytes_received: 0,
                duration_ms: 42,
                blocked: false,
                error: Some("redirect HTTP 307".to_string()),
            },
        )
        .unwrap();

        let report = format_diagnostics_report(&db).unwrap();
        assert!(report.contains("beta-bridge.simplefin.org/simplefin/claim/redacted"));
        assert!(!report.contains("SECRET_TOKEN_XYZ"));
        assert!(report.contains("-> 307 (42ms)"));
    }
}
