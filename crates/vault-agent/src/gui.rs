//! Native macOS menu-bar & Windows system-tray control-panel UI (`Hearth Vault`).
//!
//! Uses a native menu-bar / system-tray icon and native context menu. Opening
//! setup or settings presents a dedicated `tao` + `wry` (`WKWebView` on macOS,
//! `WebView2` on Windows) window, hiding back to the tray when closed.

use crate::pairing::{
    build_http_client, init_pairing, open_vault_runtime, poll_pairing_once, revoke_self_vault,
    save_paired_vault,
};
#[cfg(target_os = "macos")]
use crate::pairing::render_launch_agent_plist;
use crate::protocol::PairPollResponse;
#[cfg(target_os = "macos")]
use crate::storage::launch_agent_plist_path;
use crate::storage::{default_backup_dir, ResetOptions, StorageSummary, VaultPaths};
use crate::tunnel::{build_remote_command_handler, run_tunnel_with_shutdown, TunnelState};
use crate::update::Release;
use anyhow::{Context, Result};
use chrono::{DateTime, Local, Utc};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
#[cfg(target_os = "macos")]
use std::fs;
use std::io::Write;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tao::dpi::{LogicalSize, PhysicalPosition};
use tao::event::{Event, StartCause, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget};
#[cfg(target_os = "macos")]
use tao::platform::macos::{
    ActivationPolicy, EventLoopExtMacOS, EventLoopWindowTargetExtMacOS,
};
use tao::window::{Theme, Window, WindowBuilder};
use tokio::runtime::Runtime;
use tokio::sync::watch;
use tokio::task::JoinHandle;
use tray_icon::menu::{CheckMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon, TrayIcon, TrayIconBuilder};
#[cfg(target_os = "windows")]
use tray_icon::{MouseButton, MouseButtonState, TrayIconEvent};
use url::Url;
use wry::{NewWindowResponse, WebView, WebViewBuilder};
use zeroize::Zeroizing;

#[cfg(target_os = "macos")]
static TRAY_TEMPLATE_PNG: &[u8] = include_bytes!("../assets/tray-icon-template.png");
#[cfg(target_os = "windows")]
static TRAY_COLOR_PNG: &[u8] = include_bytes!("../assets/tray-icon.png");
#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(target_os = "windows")]
const WINDOWS_RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
#[cfg(target_os = "windows")]
const WINDOWS_RUN_VALUE: &str = "HearthVault";
static UI_HTML: &str = include_str!("../assets/ui.html");
const MAX_LOGS: usize = 120;

#[derive(Debug)]
enum GuiEvent {
    Menu(MenuEvent),
    #[cfg(target_os = "windows")]
    TrayOpen,
    Ipc(String),
    Tunnel(TunnelState),
    PairStarted {
        code: String,
        verification_url: String,
        expires_at_epoch: Option<i64>,
    },
    PairFailed(String),
    PairSucceeded {
        device_name: String,
    },
    UpdateChecked(Result<Option<Release>, String>),
    RemoteUpdateStarted(String),
    UpdateFinished(Result<bool, String>),
    LatencyMeasured(Result<u64, String>),
    LocalNetworkChecked {
        status: String,
        detail: String,
        silent: bool,
    },
    ResetFinished {
        ok: bool,
        full: bool,
        warning: Option<String>,
        error: Option<String>,
    },
}

#[derive(Debug, Clone, Serialize)]
struct LogEntry {
    ts: String,
    kind: String,
    level: String,
    msg: String,
}

#[derive(Debug, Clone, Default, Serialize)]
struct PairingSnapshot {
    status: String,
    code: Option<String>,
    verification_url: Option<String>,
    expires_at_epoch: Option<i64>,
    error: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize)]
struct UpdateSnapshot {
    status: String,
    tag: Option<String>,
    notes: Option<String>,
    error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
struct UiSnapshot {
    os: String,
    version: String,
    mode: String,
    tab: String,
    open_reset: bool,
    reset_mode: String,
    theme: String,
    is_paired: bool,
    onboarding_completed: bool,
    device_name: String,
    server_url: String,
    tunnel_url: Option<String>,
    tunnel_state: String,
    tunnel_detail: Option<String>,
    connected_since_epoch: Option<i64>,
    latency_ms: Option<u64>,
    launch_at_login: bool,
    auto_update: bool,
    local_network_status: String,
    local_network_detail: Option<String>,
    storage: StorageSummary,
    pairing: PairingSnapshot,
    update: UpdateSnapshot,
    logs: Vec<LogEntry>,
}

#[derive(Debug, Deserialize)]
struct IpcEnvelope {
    cmd: String,
    #[serde(default)]
    payload: serde_json::Value,
}

struct RunningTunnel {
    shutdown_tx: watch::Sender<bool>,
    handle: JoinHandle<()>,
    sync_handle: JoinHandle<()>,
}

impl RunningTunnel {
    fn stop(self) {
        let _ = self.shutdown_tx.send(true);
        self.sync_handle.abort();
        self.handle.abort();
    }

    async fn stop_and_wait(self) {
        let _ = self.shutdown_tx.send(true);
        self.sync_handle.abort();
        let mut handle = self.handle;
        if tokio::time::timeout(Duration::from_secs(2), &mut handle)
            .await
            .is_err()
        {
            handle.abort();
            let _ = handle.await;
        }
    }
}

struct UiWindow {
    window: Window,
    webview: WebView,
}

struct AppController {
    paths: VaultPaths,
    server_override: Option<String>,
    mode: String,
    tab: String,
    open_reset: bool,
    reset_mode: String,
    theme: String,
    is_paired: bool,
    onboarding_completed: bool,
    device_name: String,
    server_url: String,
    tunnel_url: Option<String>,
    tunnel_state: TunnelState,
    connected_since_epoch: Option<i64>,
    latency_ms: Option<u64>,
    auto_update: bool,
    local_network_status: String,
    local_network_detail: Option<String>,
    storage_summary: StorageSummary,
    pairing: PairingSnapshot,
    update: UpdateSnapshot,
    available_release: Option<Release>,
    logs: VecDeque<LogEntry>,
    ui_ready: bool,
    ui_window: Option<UiWindow>,
    running_tunnel: Option<RunningTunnel>,
    pairing_handle: Option<JoinHandle<()>>,
}

impl AppController {
    fn log(&mut self, kind: &str, level: &str, msg: impl Into<String>) {
        if self.logs.len() >= MAX_LOGS {
            self.logs.pop_front();
        }
        self.logs.push_back(LogEntry {
            ts: Local::now().format("%H:%M:%S").to_string(),
            kind: kind.to_string(),
            level: level.to_string(),
            msg: msg.into(),
        });
    }

    fn reload_from_disk(&mut self) {
        let cfg = self.paths.load_config().unwrap_or_default();
        self.is_paired = self.paths.load_vault_token().ok().flatten().is_some();
        self.onboarding_completed = cfg.onboarding_completed || self.is_paired;
        self.device_name = cfg.device_name;
        self.server_url = self
            .server_override
            .clone()
            .unwrap_or(cfg.server_url)
            .trim_end_matches('/')
            .to_string();
        self.tunnel_url = cfg.tunnel_url;
        self.theme = if cfg.theme == "light" {
            "light".to_string()
        } else {
            "dark".to_string()
        };
        self.auto_update = cfg.auto_update;
        self.storage_summary = self.paths.summary();
    }

    fn refresh_storage(&mut self) {
        self.storage_summary = self.paths.summary();
    }

    fn snapshot(&self) -> UiSnapshot {
        let (ts, detail) = match &self.tunnel_state {
            TunnelState::Connected => ("connected".to_string(), None),
            TunnelState::Connecting => ("connecting".to_string(), None),
            TunnelState::Reconnecting { retry_in_secs, .. } => (
                "reconnecting".to_string(),
                Some(format!("Reconnecting in {retry_in_secs}s…")),
            ),
            TunnelState::Stopped => ("stopped".to_string(), None),
        };
        UiSnapshot {
            os: std::env::consts::OS.to_string(),
            version: env!("CARGO_PKG_VERSION").to_string(),
            mode: self.mode.clone(),
            tab: self.tab.clone(),
            open_reset: self.open_reset,
            reset_mode: self.reset_mode.clone(),
            theme: self.theme.clone(),
            is_paired: self.is_paired,
            onboarding_completed: self.onboarding_completed,
            device_name: self.device_name.clone(),
            server_url: self.server_url.clone(),
            tunnel_url: self.tunnel_url.clone(),
            tunnel_state: ts,
            tunnel_detail: detail,
            connected_since_epoch: self.connected_since_epoch,
            latency_ms: self.latency_ms,
            launch_at_login: is_launch_at_login_enabled(),
            auto_update: self.auto_update,
            local_network_status: self.local_network_status.clone(),
            local_network_detail: self.local_network_detail.clone(),
            storage: self.storage_summary.clone(),
            pairing: self.pairing.clone(),
            update: self.update.clone(),
            logs: self.logs.iter().cloned().collect(),
        }
    }

    fn push_state(&self) {
        if !self.ui_ready {
            return;
        }
        if let Some(ref ui) = self.ui_window {
            if let Ok(json) = serde_json::to_string(&self.snapshot()) {
                let script =
                    format!("window.__HEARTH_STATE__ && window.__HEARTH_STATE__({json});");
                let _ = ui.webview.evaluate_script(&script);
            }
        }
    }

    fn push_event(&self, value: &serde_json::Value) {
        if !self.ui_ready {
            return;
        }
        if let Some(ref ui) = self.ui_window {
            if let Ok(json) = serde_json::to_string(value) {
                let json = Zeroizing::new(json);
                let script = Zeroizing::new(format!(
                    "window.__HEARTH_EVENT__ && window.__HEARTH_EVENT__({});",
                    json.as_str()
                ));
                let _ = ui.webview.evaluate_script(script.as_str());
            }
        }
    }

    fn apply_window_theme(&self) {
        if let Some(ref ui) = self.ui_window {
            let t = if self.theme == "light" {
                Theme::Light
            } else {
                Theme::Dark
            };
            ui.window.set_theme(Some(t));
        }
    }

    fn ensure_window(
        &mut self,
        target: &EventLoopWindowTarget<GuiEvent>,
        proxy: &EventLoopProxy<GuiEvent>,
    ) {
        if let Some(ref ui) = self.ui_window {
            set_activation_regular(target);
            ui.window.set_visible(true);
            ui.window.set_focus();
            self.apply_window_theme();
            return;
        }

        let (width, height) = if self.mode == "onboarding" {
            (620.0, 560.0)
        } else {
            (740.0, 600.0)
        };
        let theme = if self.theme == "light" {
            Theme::Light
        } else {
            Theme::Dark
        };

        #[allow(unused_mut)]
        let mut builder = WindowBuilder::new()
            .with_title("Hearth Vault")
            .with_inner_size(LogicalSize::new(width, height))
            .with_min_inner_size(LogicalSize::new(560.0, 480.0))
            .with_theme(Some(theme))
            .with_visible(false);
        #[cfg(target_os = "windows")]
        if let Ok(win_icon) = load_window_icon() {
            builder = builder.with_window_icon(Some(win_icon));
        }
        let Ok(window) = builder.build(target) else {
            tracing::error!("failed to create Hearth Vault window");
            return;
        };

        if let Some(monitor) = window.current_monitor() {
            let m_size = monitor.size();
            let w_size = window.outer_size();
            let x = (m_size.width.saturating_sub(w_size.width)) / 2;
            let y = (m_size.height.saturating_sub(w_size.height)) / 2;
            window.set_outer_position(PhysicalPosition::new(x as i32, y as i32));
        }

        let ipc_proxy = proxy.clone();
        let Ok(webview) = WebViewBuilder::new()
            .with_html(UI_HTML)
            .with_navigation_handler(|url| url == "about:blank")
            .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
            .with_drag_drop_handler(|_| true)
            .with_ipc_handler(move |req| {
                let _ = ipc_proxy.send_event(GuiEvent::Ipc(req.into_body()));
            })
            .build(&window)
        else {
            tracing::error!("failed to build Hearth Vault WebView");
            return;
        };

        set_activation_regular(target);
        window.set_visible(true);
        window.set_focus();
        self.ui_ready = false;
        self.ui_window = Some(UiWindow { window, webview });
    }

    fn open_at(
        &mut self,
        target: &EventLoopWindowTarget<GuiEvent>,
        proxy: &EventLoopProxy<GuiEvent>,
        mode: &str,
        tab: Option<&str>,
        open_reset: bool,
        reset_mode: &str,
    ) {
        let was_open = self.ui_window.is_some();
        self.mode = mode.to_string();
        if let Some(t) = tab {
            self.tab = t.to_string();
        }
        self.open_reset = open_reset;
        self.reset_mode = reset_mode.to_string();
        self.ensure_window(target, proxy);
        if was_open && self.ui_ready {
            self.push_state();
            self.push_event(&serde_json::json!({
                "type": "navigate",
                "mode": self.mode,
                "tab": self.tab,
                "open_reset": self.open_reset,
                "reset_mode": self.reset_mode,
                "ob_step": 0,
            }));
        }
    }
}

fn set_activation_regular(_target: &EventLoopWindowTarget<GuiEvent>) {
    #[cfg(target_os = "macos")]
    _target.set_activation_policy_at_runtime(ActivationPolicy::Regular);
}

fn set_activation_accessory(_target: &EventLoopWindowTarget<GuiEvent>) {
    #[cfg(target_os = "macos")]
    _target.set_activation_policy_at_runtime(ActivationPolicy::Accessory);
}

fn load_tray_icon() -> Result<Icon> {
    #[cfg(target_os = "macos")]
    let raw = TRAY_TEMPLATE_PNG;
    #[cfg(target_os = "windows")]
    let raw = TRAY_COLOR_PNG;

    let img = image::load_from_memory_with_format(raw, image::ImageFormat::Png)
        .context("decoding embedded tray icon")?
        .into_rgba8();
    let (width, height) = img.dimensions();
    Icon::from_rgba(img.into_raw(), width, height).context("creating tray icon from RGBA")
}

#[cfg(target_os = "windows")]
fn load_window_icon() -> Result<tao::window::Icon> {
    let img = image::load_from_memory_with_format(TRAY_COLOR_PNG, image::ImageFormat::Png)
        .context("decoding embedded window icon")?
        .into_rgba8();
    let (width, height) = img.dimensions();
    tao::window::Icon::from_rgba(img.into_raw(), width, height)
        .context("creating window icon from RGBA")
}

fn open_in_browser(url: &str) {
    let Ok(parsed) = Url::parse(url) else {
        tracing::warn!(%url, "refusing to open malformed URL");
        return;
    };
    if !matches!(parsed.scheme(), "https" | "http") || parsed.host_str().is_none() {
        tracing::warn!(%url, "refusing to open non-http(s) URL");
        return;
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg(parsed.as_str()).spawn();
    }
    #[cfg(target_os = "windows")]
    {
        let _ = Command::new("cmd")
            .args(["/C", "start", "", parsed.as_str()])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn();
    }
}

fn open_folder(path: &Path) {
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg(path).spawn();
    }
    #[cfg(target_os = "windows")]
    {
        let _ = Command::new("explorer").arg(path).spawn();
    }
}

/// Discovers the default LAN gateway IP on macOS via `/sbin/route -n get default`.
#[cfg(target_os = "macos")]
fn default_lan_gateway() -> Option<std::net::IpAddr> {
    let out = Command::new("/sbin/route")
        .args(["-n", "get", "default"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("gateway:") {
            if let Ok(ip) = rest.trim().parse::<std::net::IpAddr>() {
                if !ip.is_loopback() {
                    return Some(ip);
                }
            }
        }
    }
    None
}

/// Triggers the native macOS Local Network privacy prompt via a real unicast TCP
/// connection to the local LAN gateway (plus an mDNS query) and verifies whether
/// macOS allowed or blocked the local network packet.
fn spawn_local_network_probe(rt: &Arc<Runtime>, proxy: EventLoopProxy<GuiEvent>, silent: bool) {
    rt.spawn(async move {
        #[cfg(target_os = "macos")]
        let (status, detail) = tokio::task::spawn_blocking(|| {
            if let Ok(sock) = std::net::UdpSocket::bind("0.0.0.0:0") {
                let _ = sock.set_nonblocking(true);
                const MDNS_QUERY: &[u8] = &[
                    0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x09,
                    b'_', b's', b'e', b'r', b'v', b'i', b'c', b'e', b's', 0x07, b'_', b'd', b'n',
                    b's', b'-', b's', b'd', 0x04, b'_', b'u', b'd', b'p', 0x05, b'l', b'o', b'c',
                    b'a', b'l', 0x00, 0x00, 0x0c, 0x00, 0x01,
                ];
                let _ = sock.send_to(MDNS_QUERY, "224.0.0.251:5353");
            }

            let Some(gateway) = default_lan_gateway() else {
                return (
                    "unknown".to_string(),
                    "No default local gateway found — connect to Wi-Fi or Ethernet and try again."
                        .to_string(),
                );
            };

            let mut saw_denied = false;
            for port in [53u16, 80, 443] {
                let addr = std::net::SocketAddr::new(gateway, port);
                match std::net::TcpStream::connect_timeout(&addr, Duration::from_millis(1200)) {
                    Ok(_) => {
                        return (
                            "allowed".to_string(),
                            format!("Verified — reached local gateway {gateway}:{port}"),
                        );
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::ConnectionRefused => {
                        return (
                            "allowed".to_string(),
                            format!("Verified — local gateway {gateway} responded"),
                        );
                    }
                    Err(err) => {
                        // macOS Local Network privacy blocks with EHOSTUNREACH (65), ENETDOWN (50), or EPERM (1).
                        if matches!(err.raw_os_error(), Some(1 | 50 | 65)) {
                            saw_denied = true;
                        }
                    }
                }
            }

            if saw_denied {
                (
                    "denied".to_string(),
                    format!(
                        "Blocked by macOS reaching {gateway} — enable Hearth Vault in System Settings → Privacy & Security → Local Network, then re-check."
                    ),
                )
            } else {
                (
                    "unknown".to_string(),
                    format!("Local gateway {gateway} did not respond on ports 53/80/443."),
                )
            }
        })
        .await
        .unwrap_or_else(|_| ("unknown".to_string(), "Local network probe failed.".to_string()));

        #[cfg(not(target_os = "macos"))]
        let (status, detail) = (
            "allowed".to_string(),
            "Local network access is available.".to_string(),
        );

        let _ = proxy.send_event(GuiEvent::LocalNetworkChecked {
            status,
            detail,
            silent,
        });
    });
}

fn open_local_network_settings() {
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork")
            .spawn();
    }
}

fn copy_to_clipboard(value: &str) -> Result<()> {
    #[cfg(target_os = "macos")]
    let mut cmd = Command::new("pbcopy");
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = Command::new("clip");
        c.creation_flags(CREATE_NO_WINDOW);
        c
    };

    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .context("spawning clipboard helper")?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(value.as_bytes())?;
    }
    let status = child.wait()?;
    if !status.success() {
        anyhow::bail!("clipboard helper exited with {status}");
    }
    Ok(())
}

fn is_launch_at_login_enabled() -> bool {
    #[cfg(target_os = "macos")]
    {
        launch_agent_plist_path().is_some_and(|p| p.exists())
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("reg")
            .args(["query", WINDOWS_RUN_KEY, "/v", WINDOWS_RUN_VALUE])
            .creation_flags(CREATE_NO_WINDOW)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    }
}

fn set_launch_at_login(enabled: bool) -> Result<()> {
    #[cfg(target_os = "macos")]
    {
        let plist_path =
            launch_agent_plist_path().context("HOME environment variable is not set")?;
        if enabled {
            let exe = std::env::current_exe().context("resolving current executable path")?;
            if let Some(parent) = plist_path.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::write(&plist_path, render_launch_agent_plist(&exe))?;
        } else if plist_path.exists() {
            fs::remove_file(&plist_path)?;
        }
        Ok(())
    }
    #[cfg(target_os = "windows")]
    {
        if enabled {
            let exe = std::env::current_exe().context("resolving current executable path")?;
            let value = format!("\"{}\" --gui", exe.display());
            let status = Command::new("reg")
                .args([
                    "add",
                    WINDOWS_RUN_KEY,
                    "/v",
                    WINDOWS_RUN_VALUE,
                    "/t",
                    "REG_SZ",
                    "/d",
                    &value,
                    "/f",
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .context("adding Windows Startup registry entry")?;
            if !status.success() {
                anyhow::bail!("reg add exited with {status}");
            }
        } else {
            let _ = Command::new("reg")
                .args(["delete", WINDOWS_RUN_KEY, "/v", WINDOWS_RUN_VALUE, "/f"])
                .creation_flags(CREATE_NO_WINDOW)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
        Ok(())
    }
}

fn spawn_tunnel(
    rt: &Arc<Runtime>,
    paths: &VaultPaths,
    server_override: Option<String>,
    proxy: EventLoopProxy<GuiEvent>,
) -> Result<RunningTunnel> {
    let runtime = open_vault_runtime(paths, server_override.as_deref())?;
    let (status_tx, mut status_rx) = watch::channel(TunnelState::Connecting);
    let (shutdown_tx, shutdown_rx) = watch::channel(false);

    let proxy_clone = proxy.clone();
    rt.spawn(async move {
        while status_rx.changed().await.is_ok() {
            let state = status_rx.borrow().clone();
            let _ = proxy_clone.send_event(GuiEvent::Tunnel(state));
        }
    });

    let start_proxy = proxy.clone();
    let finish_proxy = proxy.clone();
    let cmd_handler = build_remote_command_handler(
        runtime.events_tx.clone(),
        Some(Arc::new(move |tag: String| {
            let _ = start_proxy.send_event(GuiEvent::RemoteUpdateStarted(tag));
        })),
        Some(Arc::new(move |res: std::result::Result<(), String>| {
            let mapped = res.map(|()| true);
            let _ = finish_proxy.send_event(GuiEvent::UpdateFinished(mapped));
        })),
    );

    let handle = rt.spawn(async move {
        run_tunnel_with_shutdown(
            runtime.tunnel_url,
            runtime.vault_token,
            runtime.tunnel_auth_secret,
            runtime.router,
            runtime.events_tx,
            Some(status_tx),
            shutdown_rx,
            Some(cmd_handler),
        )
        .await;
    });

    let sync_handle = {
        let _guard = rt.enter();
        hearth_server::routes::connections::spawn_background_sync(runtime.state)
    };

    let _ = proxy.send_event(GuiEvent::Tunnel(TunnelState::Connecting));
    Ok(RunningTunnel {
        shutdown_tx,
        handle,
        sync_handle,
    })
}

fn spawn_pairing(
    rt: &Arc<Runtime>,
    paths: VaultPaths,
    server_override: Option<String>,
    proxy: EventLoopProxy<GuiEvent>,
) -> JoinHandle<()> {
    rt.spawn(async move {
        let result: Result<String> = async {
            paths.ensure_dir()?;
            let mut cfg = paths.load_config()?;
            if let Some(s) = server_override {
                cfg.server_url = s.trim_end_matches('/').to_string();
            }
            let client = build_http_client()?;
            let init = init_pairing(&client, &cfg.server_url, &cfg.device_name).await?;
            let expires_at_epoch = DateTime::parse_from_rfc3339(&init.expires_at)
                .ok()
                .map(|dt| dt.timestamp());
            let _ = proxy.send_event(GuiEvent::PairStarted {
                code: init.code.clone(),
                verification_url: init.verification_url.clone(),
                expires_at_epoch,
            });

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
                        save_paired_vault(&paths, &mut cfg, &vault_token, &tunnel_url)?;
                        return Ok(cfg.device_name);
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
        .await;

        match result {
            Ok(device_name) => {
                let _ = proxy.send_event(GuiEvent::PairSucceeded { device_name });
            }
            Err(err) => {
                let _ = proxy.send_event(GuiEvent::PairFailed(err.to_string()));
            }
        }
    })
}

fn spawn_latency_probe(rt: &Arc<Runtime>, server_url: String, proxy: EventLoopProxy<GuiEvent>) {
    rt.spawn(async move {
        let url = format!("{}/healthz", server_url.trim_end_matches('/'));
        let res = async {
            let client = build_http_client()?;
            let start = Instant::now();
            client.get(&url).send().await?.error_for_status()?;
            Ok::<_, anyhow::Error>(start.elapsed().as_millis() as u64)
        }
        .await
        .map_err(|e| e.to_string());
        let _ = proxy.send_event(GuiEvent::LatencyMeasured(res));
    });
}

fn spawn_update_check(rt: &Arc<Runtime>, proxy: EventLoopProxy<GuiEvent>) {
    rt.spawn(async move {
        let res = async {
            let release = crate::update::check().await?;
            if release.newer()? {
                Ok(Some(release))
            } else {
                Ok(None)
            }
        }
        .await
        .map_err(|e: anyhow::Error| e.to_string());
        let _ = proxy.send_event(GuiEvent::UpdateChecked(res));
    });
}

struct TrayMenuItems {
    status: MenuItem,
    device: MenuItem,
    open_panel: MenuItem,
    open_web: MenuItem,
    toggle_vault: MenuItem,
    copy_key: MenuItem,
    open_data: MenuItem,
    login: CheckMenuItem,
    update: MenuItem,
    settings: MenuItem,
    reset: MenuItem,
    quit: MenuItem,
}

impl TrayMenuItems {
    fn sync(&self, app: &AppController, tray_icon: &Option<TrayIcon>) {
        let (status_label, tooltip) = if app.pairing.status == "waiting" {
            let code = app.pairing.code.as_deref().unwrap_or("");
            (
                format!("Status: Pairing ({code})…"),
                format!("Hearth Vault — Pairing ({code})"),
            )
        } else {
            match &app.tunnel_state {
                TunnelState::Connected => (
                    "Status: Connected".to_string(),
                    "Hearth Vault — Connected".to_string(),
                ),
                TunnelState::Connecting => (
                    "Status: Connecting…".to_string(),
                    "Hearth Vault — Connecting".to_string(),
                ),
                TunnelState::Reconnecting { retry_in_secs, .. } => (
                    format!("Status: Reconnecting in {retry_in_secs}s…"),
                    "Hearth Vault — Reconnecting".to_string(),
                ),
                TunnelState::Stopped => {
                    if app.is_paired {
                        (
                            "Status: Paused".to_string(),
                            "Hearth Vault — Paused".to_string(),
                        )
                    } else {
                        (
                            "Status: Not Paired".to_string(),
                            "Hearth Vault — Setup Required".to_string(),
                        )
                    }
                }
            }
        };
        self.status.set_text(&status_label);
        self.device.set_text(format!("Device: {}", app.device_name));
        self.open_panel.set_text(if app.is_paired {
            "Open Hearth Vault"
        } else {
            "Continue Setup…"
        });
        let running = app.running_tunnel.is_some();
        self.toggle_vault.set_text(if running {
            "Pause Vault"
        } else {
            "Start Vault"
        });
        self.toggle_vault.set_enabled(app.is_paired);
        self.login.set_checked(is_launch_at_login_enabled());
        if app.update.status == "available" {
            if let Some(ref tag) = app.update.tag {
                self.update.set_text(format!("Review Update {tag}…"));
            }
        } else {
            self.update.set_text("Check for Updates…");
        }
        if let Some(ref icon) = tray_icon {
            let _ = icon.set_tooltip(Some(&tooltip));
        }
    }
}

pub fn run_gui(paths: VaultPaths, server_override: Option<String>) -> Result<()> {
    let rt = Arc::new(
        tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .context("creating tokio runtime")?,
    );

    #[allow(unused_mut)]
    let mut event_loop = EventLoopBuilder::<GuiEvent>::with_user_event().build();
    #[cfg(target_os = "macos")]
    {
        event_loop.set_activation_policy(ActivationPolicy::Accessory);
        event_loop.set_activate_ignoring_other_apps(true);
    }

    let proxy = event_loop.create_proxy();
    let menu_proxy = proxy.clone();
    MenuEvent::set_event_handler(Some(Arc::new(move |event| {
        let _ = menu_proxy.send_event(GuiEvent::Menu(event));
    })));
    #[cfg(target_os = "windows")]
    {
        let tray_proxy = proxy.clone();
        TrayIconEvent::set_event_handler(Some(move |event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            }
            | TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } => {
                let _ = tray_proxy.send_event(GuiEvent::TrayOpen);
            }
            _ => {}
        }));
    }

    let mut app = AppController {
        paths,
        server_override,
        mode: "control".to_string(),
        tab: "overview".to_string(),
        open_reset: false,
        reset_mode: "soft".to_string(),
        theme: "dark".to_string(),
        is_paired: false,
        onboarding_completed: false,
        device_name: String::new(),
        server_url: String::new(),
        tunnel_url: None,
        tunnel_state: TunnelState::Stopped,
        connected_since_epoch: None,
        latency_ms: None,
        auto_update: false,
        local_network_status: if cfg!(target_os = "macos") {
            "checking".to_string()
        } else {
            "allowed".to_string()
        },
        local_network_detail: None,
        storage_summary: StorageSummary {
            root: String::new(),
            db_exists: false,
            db_size_bytes: 0,
            has_config: false,
            has_master_key: false,
            master_key_backend: crate::storage::SecretBackend::None,
            has_vault_token: false,
            vault_token_backend: crate::storage::SecretBackend::None,
            keychain_compiled: cfg!(feature = "keychain"),
        },
        pairing: PairingSnapshot {
            status: "idle".to_string(),
            ..Default::default()
        },
        update: UpdateSnapshot {
            status: "idle".to_string(),
            ..Default::default()
        },
        available_release: None,
        logs: VecDeque::new(),
        ui_ready: false,
        ui_window: None,
        running_tunnel: None,
        pairing_handle: None,
    };
    app.reload_from_disk();
    if !app.is_paired || !app.onboarding_completed {
        app.mode = "onboarding".to_string();
    }
    app.log(
        "system",
        "info",
        format!("Hearth Vault v{} started", env!("CARGO_PKG_VERSION")),
    );

    let items = TrayMenuItems {
        status: MenuItem::new("Status: Starting…", false, None),
        device: MenuItem::new(format!("Device: {}", app.device_name), false, None),
        open_panel: MenuItem::new("Open Hearth Vault", true, None),
        open_web: MenuItem::new("Open Hearth Money", true, None),
        toggle_vault: MenuItem::new("Pause Vault", app.is_paired, None),
        copy_key: MenuItem::new("Copy Recovery Key", true, None),
        open_data: MenuItem::new("Open Data Folder", true, None),
        login: CheckMenuItem::new("Launch at Login", true, is_launch_at_login_enabled(), None),
        update: MenuItem::new("Check for Updates…", true, None),
        settings: MenuItem::new("Settings…", true, None),
        reset: MenuItem::new("Reset Vault…", true, None),
        quit: MenuItem::new("Quit Hearth Vault", true, None),
    };

    let menu = Menu::new();
    let _ = menu.append(&items.status);
    let _ = menu.append(&items.device);
    let _ = menu.append(&PredefinedMenuItem::separator());
    let _ = menu.append(&items.open_panel);
    let _ = menu.append(&items.open_web);
    let _ = menu.append(&PredefinedMenuItem::separator());
    let _ = menu.append(&items.toggle_vault);
    let _ = menu.append(&items.copy_key);
    let _ = menu.append(&items.open_data);
    let _ = menu.append(&items.login);
    let _ = menu.append(&PredefinedMenuItem::separator());
    let _ = menu.append(&items.update);
    let _ = menu.append(&items.settings);
    let _ = menu.append(&items.reset);
    let _ = menu.append(&PredefinedMenuItem::separator());
    let _ = menu.append(&items.quit);

    if std::env::var_os("HEARTH_DISABLE_UPDATE_CHECKS").is_none() {
        let updates_proxy = proxy.clone();
        rt.spawn(async move {
            loop {
                let res = async {
                    let release = crate::update::check().await?;
                    if release.newer()? {
                        Ok(Some(release))
                    } else {
                        Ok(None)
                    }
                }
                .await
                .map_err(|e: anyhow::Error| e.to_string());
                if let Ok(Some(_)) = &res {
                    let _ = updates_proxy.send_event(GuiEvent::UpdateChecked(res));
                }
                tokio::time::sleep(crate::update::INTERVAL).await;
            }
        });
    }

    let mut tray_icon: Option<TrayIcon> = None;

    event_loop.run(move |event, target, control_flow| {
        *control_flow = ControlFlow::Wait;

        match event {
            Event::NewEvents(StartCause::Init) => {
                match load_tray_icon().and_then(|icon| {
                    let builder = TrayIconBuilder::new()
                        .with_menu(Box::new(menu.clone()))
                        .with_tooltip("Hearth Vault");
                    #[cfg(target_os = "macos")]
                    let builder = builder.with_icon_templated(icon);
                    #[cfg(target_os = "windows")]
                    let builder = builder.with_icon(icon);
                    builder.build().context("building tray icon")
                }) {
                    Ok(icon) => tray_icon = Some(icon),
                    Err(err) => {
                        tracing::error!(error = %err, "failed to create system tray icon");
                        *control_flow = ControlFlow::Exit;
                        return;
                    }
                }

                if app.is_paired {
                    match spawn_tunnel(&rt, &app.paths, app.server_override.clone(), proxy.clone())
                    {
                        Ok(t) => app.running_tunnel = Some(t),
                        Err(err) => {
                            app.log("tunnel", "err", format!("Failed to start tunnel: {err}"));
                        }
                    }
                } else {
                    app.ensure_window(target, &proxy);
                }
                #[cfg(target_os = "macos")]
                spawn_local_network_probe(&rt, proxy.clone(), true);
                items.sync(&app, &tray_icon);
            }
            Event::Reopen { .. } => {
                let mode = if app.is_paired && app.onboarding_completed {
                    "control"
                } else {
                    "onboarding"
                };
                app.open_at(target, &proxy, mode, None, false, "soft");
            }
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                app.push_event(&serde_json::json!({ "type": "clear_secrets" }));
                if let Some(ref ui) = app.ui_window {
                    ui.window.set_visible(false);
                }
                set_activation_accessory(target);
            }
            #[cfg(target_os = "windows")]
            Event::UserEvent(GuiEvent::TrayOpen) => {
                let mode = if app.is_paired && app.onboarding_completed {
                    "control"
                } else {
                    "onboarding"
                };
                app.open_at(target, &proxy, mode, None, false, "soft");
            }
            Event::UserEvent(GuiEvent::Tunnel(state)) => {
                match &state {
                    TunnelState::Connected => {
                        if !matches!(app.tunnel_state, TunnelState::Connected) {
                            app.connected_since_epoch = Some(Utc::now().timestamp());
                            app.log("tunnel", "ok", "Connected to vault relay");
                            spawn_latency_probe(&rt, app.server_url.clone(), proxy.clone());
                        }
                    }
                    TunnelState::Connecting => {
                        app.connected_since_epoch = None;
                    }
                    TunnelState::Reconnecting {
                        retry_in_secs,
                        error,
                    } => {
                        app.connected_since_epoch = None;
                        let msg = if let Some(e) = error {
                            format!("Disconnected ({e}); retrying in {retry_in_secs}s")
                        } else {
                            format!("Reconnecting in {retry_in_secs}s")
                        };
                        app.log("tunnel", "warn", msg);
                    }
                    TunnelState::Stopped => {
                        app.connected_since_epoch = None;
                    }
                }
                app.tunnel_state = state;
                items.sync(&app, &tray_icon);
                app.push_state();
            }
            Event::UserEvent(GuiEvent::LocalNetworkChecked {
                status,
                detail,
                silent,
            }) => {
                let level = match status.as_str() {
                    "allowed" => "ok",
                    "denied" => "warn",
                    _ => "info",
                };
                app.local_network_status = status.clone();
                app.local_network_detail = Some(detail.clone());
                if !silent || status == "denied" {
                    app.log("system", level, format!("Local Network: {detail}"));
                }
                if !silent {
                    let toast = match status.as_str() {
                        "allowed" => format!("Local Network access verified ({detail})"),
                        "denied" => {
                            "Local Network blocked — enable Hearth Vault in System Settings → Privacy & Security → Local Network".to_string()
                        }
                        _ => detail,
                    };
                    app.push_event(&serde_json::json!({
                        "type": "toast",
                        "message": toast,
                    }));
                }
                app.push_state();
            }
            Event::UserEvent(GuiEvent::LatencyMeasured(res)) => {
                match res {
                    Ok(ms) => {
                        app.latency_ms = Some(ms);
                        app.log("tunnel", "info", format!("Relay latency {ms} ms"));
                        app.push_event(&serde_json::json!({
                            "type": "toast",
                            "message": format!("Relay reachable · {ms} ms"),
                        }));
                    }
                    Err(err) => {
                        app.log("tunnel", "warn", format!("Relay ping failed: {err}"));
                        app.push_event(&serde_json::json!({
                            "type": "toast",
                            "message": "Could not reach relay server",
                        }));
                    }
                }
                app.push_state();
            }
            Event::UserEvent(GuiEvent::PairStarted {
                code,
                verification_url,
                expires_at_epoch,
            }) => {
                app.pairing = PairingSnapshot {
                    status: "waiting".to_string(),
                    code: Some(code.clone()),
                    verification_url: Some(verification_url),
                    expires_at_epoch,
                    error: None,
                };
                app.log("pairing", "info", format!("Pairing code {code} generated"));
                items.sync(&app, &tray_icon);
                app.push_state();
            }
            Event::UserEvent(GuiEvent::PairFailed(err)) => {
                app.pairing_handle = None;
                app.pairing = PairingSnapshot {
                    status: "error".to_string(),
                    code: None,
                    verification_url: None,
                    expires_at_epoch: None,
                    error: Some(err.clone()),
                };
                app.log("pairing", "err", format!("Pairing failed: {err}"));
                items.sync(&app, &tray_icon);
                app.push_state();
            }
            Event::UserEvent(GuiEvent::PairSucceeded { device_name }) => {
                app.pairing_handle = None;
                app.pairing = PairingSnapshot {
                    status: "paired".to_string(),
                    ..Default::default()
                };
                app.reload_from_disk();
                app.log("pairing", "ok", format!("Paired as {device_name}"));
                if let Some(old) = app.running_tunnel.take() {
                    old.stop();
                }
                match spawn_tunnel(&rt, &app.paths, app.server_override.clone(), proxy.clone()) {
                    Ok(t) => app.running_tunnel = Some(t),
                    Err(err) => {
                        app.log("tunnel", "err", format!("Start after pair failed: {err}"));
                    }
                }
                items.sync(&app, &tray_icon);
                app.push_state();
            }
            Event::UserEvent(GuiEvent::UpdateChecked(res)) => {
                match res {
                    Ok(Some(release)) => {
                        let tag = release.tag().to_string();
                        let notes = release.notes();
                        app.log("update", "info", format!("Update {tag} available"));
                        app.update = UpdateSnapshot {
                            status: "available".to_string(),
                            tag: Some(tag),
                            notes: Some(notes),
                            error: None,
                        };
                        app.available_release = Some(release);
                    }
                    Ok(None) => {
                        app.update = UpdateSnapshot {
                            status: "up_to_date".to_string(),
                            tag: None,
                            notes: None,
                            error: None,
                        };
                        app.available_release = None;
                        app.log("update", "ok", "Up to date");
                    }
                    Err(err) => {
                        app.update = UpdateSnapshot {
                            status: "error".to_string(),
                            tag: None,
                            notes: None,
                            error: Some(err.clone()),
                        };
                        app.log("update", "warn", format!("Update check failed: {err}"));
                    }
                }
                items.sync(&app, &tray_icon);
                app.push_state();
            }
            Event::UserEvent(GuiEvent::RemoteUpdateStarted(tag)) => {
                app.update = UpdateSnapshot {
                    status: "installing".to_string(),
                    tag: Some(tag.clone()),
                    notes: app.update.notes.clone(),
                    error: None,
                };
                items.quit.set_enabled(false);
                app.log(
                    "update",
                    "info",
                    format!("Remote update to {tag} triggered from Hearth Money web"),
                );
                items.sync(&app, &tray_icon);
                app.push_state();
            }
            Event::UserEvent(GuiEvent::UpdateFinished(res)) => {
                items.quit.set_enabled(true);
                match res {
                    Ok(true) => {
                        if let Some(t) = app.running_tunnel.take() {
                            t.stop();
                        }
                        tray_icon.take();
                        *control_flow = ControlFlow::Exit;
                    }
                    Ok(false) => {}
                    Err(err) => {
                        app.update.status = "error".to_string();
                        app.update.error = Some(err.clone());
                        app.log("update", "err", format!("Update install failed: {err}"));
                        app.push_event(&serde_json::json!({
                            "type": "toast",
                            "message": format!("Update failed: {err}"),
                        }));
                        app.push_state();
                    }
                }
            }
            Event::UserEvent(GuiEvent::ResetFinished {
                ok,
                full,
                warning,
                error,
            }) => {
                if ok {
                    app.reload_from_disk();
                    app.onboarding_completed = false;
                    app.mode = "onboarding".to_string();
                    app.open_reset = false;
                    app.tunnel_state = TunnelState::Stopped;
                    app.connected_since_epoch = None;
                    app.latency_ms = None;
                    app.pairing = PairingSnapshot {
                        status: "idle".to_string(),
                        ..Default::default()
                    };
                    app.log(
                        "system",
                        "warn",
                        if full {
                            "Full factory reset completed"
                        } else {
                            "Vault unpaired (ledger preserved)"
                        },
                    );
                } else if let Some(ref e) = error {
                    app.log("system", "err", format!("Reset failed: {e}"));
                }
                items.sync(&app, &tray_icon);
                app.push_state();
                app.push_event(&serde_json::json!({
                    "type": "reset_done",
                    "ok": ok,
                    "full": full,
                    "warning": warning,
                    "error": error,
                }));
            }
            Event::UserEvent(GuiEvent::Menu(menu_event)) => {
                let id = menu_event.id();
                if id == items.open_panel.id() {
                    let mode = if app.is_paired && app.onboarding_completed {
                        "control"
                    } else {
                        "onboarding"
                    };
                    app.open_at(target, &proxy, mode, Some("overview"), false, "soft");
                } else if id == items.open_web.id() {
                    open_in_browser(&app.server_url);
                } else if id == items.toggle_vault.id() {
                    toggle_tunnel(&mut app, &rt, &proxy);
                    items.sync(&app, &tray_icon);
                    app.push_state();
                } else if id == items.copy_key.id() {
                    if let Ok((_k, hex_key)) = app.paths.load_or_create_master_key() {
                        let _ = copy_to_clipboard(hex_key.as_str());
                        app.log("system", "info", "Recovery key copied to clipboard");
                    }
                } else if id == items.open_data.id() {
                    let _ = app.paths.ensure_dir();
                    open_folder(&app.paths.root);
                } else if id == items.login.id() {
                    let desired = items.login.is_checked();
                    if set_launch_at_login(desired).is_err() {
                        items.login.set_checked(!desired);
                    }
                    app.push_state();
                } else if id == items.update.id() {
                    if app.update.status != "available" && app.update.status != "installing" {
                        app.update.status = "checking".to_string();
                        spawn_update_check(&rt, proxy.clone());
                    }
                    app.open_at(target, &proxy, "control", Some("updates"), false, "soft");
                } else if id == items.settings.id() {
                    app.open_at(target, &proxy, "control", Some("settings"), false, "soft");
                } else if id == items.reset.id() {
                    app.open_at(target, &proxy, "control", Some("settings"), true, "soft");
                } else if id == items.quit.id() {
                    if let Some(h) = app.pairing_handle.take() {
                        h.abort();
                    }
                    if let Some(t) = app.running_tunnel.take() {
                        t.stop();
                    }
                    tray_icon.take();
                    *control_flow = ControlFlow::Exit;
                }
            }
            Event::UserEvent(GuiEvent::Ipc(raw)) => {
                let Ok(env) = serde_json::from_str::<IpcEnvelope>(&raw) else {
                    return;
                };
                match env.cmd.as_str() {
                    "ready" => {
                        app.ui_ready = true;
                        app.push_state();
                    }
                    "save_setup" => {
                        let mut cfg = app.paths.load_config().unwrap_or_default();
                        if let Some(name) = env.payload["device_name"]
                            .as_str()
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                        {
                            cfg.device_name = name.to_string();
                        }
                        if let Some(url) = env.payload["server_url"]
                            .as_str()
                            .map(str::trim)
                            .filter(|s| s.starts_with("https://") || s.starts_with("http://"))
                        {
                            cfg.server_url = url.trim_end_matches('/').to_string();
                        }
                        let _ = app.paths.save_config(&cfg);
                        if let Some(login) = env.payload["launch_at_login"].as_bool() {
                            let _ = set_launch_at_login(login);
                        }
                        app.reload_from_disk();
                        items.sync(&app, &tray_icon);
                        app.push_state();
                    }
                    "prepare_recovery_key" => {
                        let target_view = env.payload["target"].as_str().unwrap_or("security");
                        match app.paths.load_or_create_master_key() {
                            Ok((_k, hex_key)) => {
                                app.refresh_storage();
                                app.push_state();
                                app.push_event(&serde_json::json!({
                                    "type": "recovery_key",
                                    "hex": hex_key.as_str(),
                                    "target": target_view,
                                }));
                            }
                            Err(err) => {
                                app.push_event(&serde_json::json!({
                                    "type": "toast",
                                    "message": format!("Could not read recovery key: {err}"),
                                }));
                            }
                        }
                    }
                    "import_recovery_key" => {
                        let hex = env.payload["hex"].as_str().unwrap_or("");
                        match app.paths.import_master_key(hex) {
                            Ok(()) => {
                                app.refresh_storage();
                                app.log("system", "ok", "Imported recovery key");
                                app.push_state();
                                app.push_event(&serde_json::json!({
                                    "type": "import_result",
                                    "ok": true,
                                }));
                            }
                            Err(err) => {
                                app.push_event(&serde_json::json!({
                                    "type": "import_result",
                                    "ok": false,
                                    "error": err.to_string(),
                                }));
                            }
                        }
                    }
                    "copy_recovery_key" => {
                        if let Ok((_k, hex_key)) = app.paths.load_or_create_master_key() {
                            if copy_to_clipboard(hex_key.as_str()).is_ok() {
                                app.push_event(&serde_json::json!({
                                    "type": "toast",
                                    "message": "Recovery key copied to clipboard",
                                }));
                            }
                        }
                    }
                    "copy_text" => {
                        if let Some(text) = env.payload["text"].as_str() {
                            let label = env.payload["label"].as_str().unwrap_or("Copied");
                            if copy_to_clipboard(text).is_ok() {
                                app.push_event(&serde_json::json!({
                                    "type": "toast",
                                    "message": format!("{label} copied"),
                                }));
                            }
                        }
                    }
                    "start_pairing" => {
                        if let Some(h) = app.pairing_handle.take() {
                            h.abort();
                        }
                        app.pairing = PairingSnapshot {
                            status: "starting".to_string(),
                            ..Default::default()
                        };
                        app.pairing_handle = Some(spawn_pairing(
                            &rt,
                            app.paths.clone(),
                            app.server_override.clone(),
                            proxy.clone(),
                        ));
                        items.sync(&app, &tray_icon);
                        app.push_state();
                    }
                    "cancel_pairing" => {
                        if let Some(h) = app.pairing_handle.take() {
                            h.abort();
                        }
                        app.pairing = PairingSnapshot {
                            status: "idle".to_string(),
                            ..Default::default()
                        };
                        items.sync(&app, &tray_icon);
                        app.push_state();
                    }
                    "open_url" => {
                        if let Some(url) = env.payload["url"].as_str() {
                            let same_origin = Url::parse(url)
                                .ok()
                                .zip(Url::parse(&app.server_url).ok())
                                .is_some_and(|(u, s)| u.origin() == s.origin());
                            let is_repo_link = url.starts_with("https://github.com/gu-xie/hearth-money/");
                            if same_origin || is_repo_link {
                                open_in_browser(url);
                            } else {
                                tracing::warn!(%url, "refusing to open verification URL on mismatched origin");
                                app.push_event(&serde_json::json!({
                                    "type": "toast",
                                    "message": "Blocked verification URL on unexpected host",
                                }));
                            }
                        }
                    }
                    "open_web_app" => open_in_browser(&app.server_url),
                    "open_data_folder" => {
                        let _ = app.paths.ensure_dir();
                        open_folder(&app.paths.root);
                    }
                    "request_local_network" => {
                        app.local_network_status = "checking".to_string();
                        app.local_network_detail =
                            Some("Probing local gateway & requesting macOS permission…".to_string());
                        app.push_state();
                        spawn_local_network_probe(&rt, proxy.clone(), false);
                    }
                    "open_local_network_settings" => {
                        open_local_network_settings();
                    }
                    "toggle_tunnel" => {
                        toggle_tunnel(&mut app, &rt, &proxy);
                        items.sync(&app, &tray_icon);
                        app.push_state();
                    }
                    "test_connection" => {
                        spawn_latency_probe(&rt, app.server_url.clone(), proxy.clone());
                    }
                    "save_settings" => {
                        let mut cfg = app.paths.load_config().unwrap_or_default();
                        if let Some(name) = env.payload["device_name"]
                            .as_str()
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                        {
                            cfg.device_name = name.to_string();
                            app.push_event(&serde_json::json!({
                                "type": "toast",
                                "message": "Device name saved",
                            }));
                        }
                        if let Some(theme) = env.payload["theme"].as_str() {
                            cfg.theme = if theme == "light" {
                                "light".to_string()
                            } else {
                                "dark".to_string()
                            };
                        }
                        let _ = app.paths.save_config(&cfg);
                        if let Some(login) = env.payload["launch_at_login"].as_bool() {
                            let _ = set_launch_at_login(login);
                        }
                        app.reload_from_disk();
                        app.apply_window_theme();
                        items.sync(&app, &tray_icon);
                        app.push_state();
                    }
                    "check_updates" => {
                        app.update.status = "checking".to_string();
                        app.push_state();
                        spawn_update_check(&rt, proxy.clone());
                    }
                    "install_update" => {
                        if let Some(release) = app.available_release.take() {
                            app.update.status = "installing".to_string();
                            items.quit.set_enabled(false);
                            app.push_state();
                            let updates_proxy = proxy.clone();
                            rt.spawn(async move {
                                let res = release.install(true).await.map(|()| true).map_err(|e| e.to_string());
                                let _ = updates_proxy.send_event(GuiEvent::UpdateFinished(res));
                            });
                        }
                    }
                    "complete_onboarding" => {
                        let mut cfg = app.paths.load_config().unwrap_or_default();
                        cfg.onboarding_completed = true;
                        let _ = app.paths.save_config(&cfg);
                        app.onboarding_completed = true;
                        app.mode = "control".to_string();
                        app.tab = "overview".to_string();
                        if let Some(ref ui) = app.ui_window {
                            ui.window.set_inner_size(LogicalSize::new(740.0, 600.0));
                        }
                        app.push_state();
                        app.push_event(&serde_json::json!({
                            "type": "navigate",
                            "mode": "control",
                            "tab": "overview",
                        }));
                    }
                    "reset_vault" => {
                        let full = env.payload["full"].as_bool().unwrap_or(false);
                        let backup = env.payload["backup"].as_bool().unwrap_or(false);
                        let revoke = env.payload["revoke"].as_bool().unwrap_or(false);
                        let backup_dir = if backup {
                            match default_backup_dir() {
                                Some(dir) => Some(dir),
                                None => {
                                    app.push_event(&serde_json::json!({
                                        "type": "reset_done",
                                        "ok": false,
                                        "full": full,
                                        "warning": serde_json::Value::Null,
                                        "error": "Could not determine backup folder (HOME unset); reset aborted.",
                                    }));
                                    return;
                                }
                            }
                        } else {
                            None
                        };
                        if let Some(h) = app.pairing_handle.take() {
                            h.abort();
                        }
                        let tunnel_to_stop = app.running_tunnel.take();
                        app.tunnel_state = TunnelState::Stopped;
                        let paths = app.paths.clone();
                        let server_url = app.server_url.clone();
                        let reset_proxy = proxy.clone();
                        rt.spawn(async move {
                            if let Some(t) = tunnel_to_stop {
                                t.stop_and_wait().await;
                            }
                            let mut warning = None;
                            if revoke {
                                if let Ok(Some(token)) = paths.load_vault_token() {
                                    if let Ok(client) = build_http_client() {
                                        if let Err(err) =
                                            revoke_self_vault(&client, &server_url, token.as_str())
                                                .await
                                        {
                                            tracing::warn!(%err, "remote self-revoke failed during reset");
                                            warning = Some(
                                                "Reset locally (server could not be reached to revoke)"
                                                    .to_string(),
                                            );
                                        }
                                    }
                                }
                            }
                            let opts = ResetOptions {
                                full,
                                backup_dir,
                                remove_launch_agent: true,
                                clear_keychain: true,
                            };
                            match paths.reset(&opts) {
                                Ok(_) => {
                                    let _ = reset_proxy.send_event(GuiEvent::ResetFinished {
                                        ok: true,
                                        full,
                                        warning,
                                        error: None,
                                    });
                                }
                                Err(err) => {
                                    let _ = reset_proxy.send_event(GuiEvent::ResetFinished {
                                        ok: false,
                                        full,
                                        warning: None,
                                        error: Some(err.to_string()),
                                    });
                                }
                            }
                        });
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    });
}

fn toggle_tunnel(app: &mut AppController, rt: &Arc<Runtime>, proxy: &EventLoopProxy<GuiEvent>) {
    if let Some(t) = app.running_tunnel.take() {
        t.stop();
        app.tunnel_state = TunnelState::Stopped;
        app.connected_since_epoch = None;
        app.log("tunnel", "info", "Vault tunnel paused");
    } else if app.is_paired {
        match spawn_tunnel(rt, &app.paths, app.server_override.clone(), proxy.clone()) {
            Ok(t) => {
                app.running_tunnel = Some(t);
                app.log("tunnel", "info", "Starting vault tunnel");
            }
            Err(err) => {
                app.log("tunnel", "err", format!("Failed to start vault: {err}"));
            }
        }
    }
}
