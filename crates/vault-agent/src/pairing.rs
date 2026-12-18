//! Shared pairing, vault runtime setup, and launch-agent plist helpers used by
//! both the CLI and the macOS menu-bar GUI.

use crate::protocol::{PairInitResponse, PairPollResponse};
use crate::storage::{current_os_name, AgentConfig, VaultPaths};
use anyhow::{bail, Context, Result};
use axum::Router;
use hearth_core::config::HearthConfig;
use hearth_core::db::Database;
use hearth_server::build_router;
use hearth_server::state::{AppState, CloudRelayConfig, SseEvent};
use rand::rngs::OsRng;
use rand::RngCore;
use std::path::Path;
use std::time::Duration;
use tokio::sync::broadcast;
use zeroize::Zeroizing;

pub const LAUNCH_AGENT_LABEL: &str = "app.hearthmoney.vault";

pub struct VaultRuntime {
    pub tunnel_url: String,
    pub vault_token: String,
    pub tunnel_auth_secret: String,
    pub state: AppState,
    pub router: Router,
    pub events_tx: broadcast::Sender<SseEvent>,
}

pub fn build_http_client() -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .build()?)
}

pub async fn init_pairing(
    client: &reqwest::Client,
    server_url: &str,
    device_name: &str,
) -> Result<PairInitResponse> {
    let init_url = format!("{}/api/v1/vaults/pair/init", server_url.trim_end_matches('/'));
    let init: PairInitResponse = client
        .post(&init_url)
        .json(&serde_json::json!({
            "device_name": device_name,
            "os": current_os_name(),
            "app_version": env!("CARGO_PKG_VERSION"),
        }))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    Ok(init)
}

pub async fn poll_pairing_once(
    client: &reqwest::Client,
    server_url: &str,
    poll_token: &str,
) -> Result<PairPollResponse> {
    let poll_url = format!("{}/api/v1/vaults/pair/poll", server_url.trim_end_matches('/'));
    let resp = client
        .post(&poll_url)
        .json(&serde_json::json!({ "poll_token": poll_token }))
        .send()
        .await?;
    if resp.status() == reqwest::StatusCode::NOT_FOUND {
        bail!("pairing code expired before confirmation");
    }
    Ok(resp.error_for_status()?.json().await?)
}

pub fn save_paired_vault(
    paths: &VaultPaths,
    cfg: &mut AgentConfig,
    vault_token: &str,
    tunnel_url: &str,
) -> Result<()> {
    paths.ensure_dir()?;
    paths.save_vault_token(vault_token)?;
    cfg.tunnel_url = Some(tunnel_url.to_string());
    cfg.onboarding_completed = true;
    paths.save_config(cfg)?;
    let _ = paths.load_or_create_master_key()?;
    Ok(())
}

pub async fn revoke_self_vault(
    client: &reqwest::Client,
    server_url: &str,
    vault_token: &str,
) -> Result<()> {
    let url = format!(
        "{}/api/v1/vaults/self/revoke",
        server_url.trim_end_matches('/')
    );
    client
        .post(&url)
        .bearer_auth(vault_token)
        .send()
        .await?
        .error_for_status()?;
    Ok(())
}

pub fn open_vault_runtime(
    paths: &VaultPaths,
    server_override: Option<&str>,
) -> Result<VaultRuntime> {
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

    let cloud_base_url = server_override
        .unwrap_or(&cfg.server_url)
        .trim_end_matches('/')
        .to_string();

    let state = AppState::new_for_vault_tunnel_with_relay(
        db,
        &master_key,
        hearth_cfg,
        tunnel_auth_secret.clone(),
        Some(CloudRelayConfig {
            base_url: cloud_base_url,
            vault_token: Zeroizing::new(vault_token.to_string()),
        }),
    )?;
    let events_tx = state.events_tx.clone();
    let router = build_router(state.clone());

    Ok(VaultRuntime {
        tunnel_url,
        vault_token: vault_token.to_string(),
        tunnel_auth_secret,
        state,
        router,
        events_tx,
    })
}

fn xml_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

pub fn render_launch_agent_plist(exe_path: &Path) -> String {
    let escaped = xml_escape(&exe_path.to_string_lossy());
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{LAUNCH_AGENT_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>{escaped}</string>
    <string>--gui</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
</dict>
</plist>
"#
    )
}

#[cfg(test)]
mod tests {
    use super::render_launch_agent_plist;
    use std::path::Path;

    #[test]
    fn renders_launch_agent_plist_with_escaped_path() {
        let plist = render_launch_agent_plist(Path::new(
            "/Applications/Hearth Vault.app/Contents/MacOS/hearth-vault",
        ));
        assert!(plist.contains("<string>app.hearthmoney.vault</string>"));
        assert!(plist.contains(
            "<string>/Applications/Hearth Vault.app/Contents/MacOS/hearth-vault</string>"
        ));
        assert!(plist.contains("<string>--gui</string>"));
        assert!(plist.contains("<true/>"));

        let special = render_launch_agent_plist(Path::new("/tmp/a&b<c>/hearth-vault"));
        assert!(special.contains("/tmp/a&amp;b&lt;c&gt;/hearth-vault"));
    }
}
