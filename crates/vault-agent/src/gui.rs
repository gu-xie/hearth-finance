//! Native macOS menu-bar UI (`Hearth Vault.app`).
//!
//! Runs with `ActivationPolicy::Accessory` (`LSUIElement = true`) so it lives
//! cleanly in the macOS menu bar with no Dock icon.

use crate::pairing::{
    build_http_client, init_pairing, open_vault_runtime, poll_pairing_once,
    render_launch_agent_plist, save_paired_vault, LAUNCH_AGENT_LABEL,
};
use crate::protocol::PairPollResponse;
use crate::storage::VaultPaths;
use crate::tunnel::{run_tunnel_with_shutdown, TunnelState};
use anyhow::{Context, Result};
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::Duration;
use tao::event::{Event, StartCause};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy};
use tao::platform::macos::{ActivationPolicy, EventLoopExtMacOS};
use tokio::runtime::Runtime;
use tokio::sync::watch;
use tokio::task::JoinHandle;
use tray_icon::menu::{CheckMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon, TrayIcon, TrayIconBuilder};

static TRAY_ICON_PNG: &[u8] = include_bytes!("../assets/tray-icon.png");

#[derive(Debug)]
enum GuiEvent {
    Menu(MenuEvent),
    UpdateAvailable(String),
    UpdateFinished(Result<bool, String>),
    Tunnel(TunnelState),
    PairStarted { code: String },
    PairFailed(String),
    PairSucceeded { device_name: String },
}

struct RunningTunnel {
    shutdown_tx: watch::Sender<bool>,
    handle: JoinHandle<()>,
}

impl RunningTunnel {
    fn stop(self) {
        let _ = self.shutdown_tx.send(true);
        self.handle.abort();
    }
}

fn load_tray_icon() -> Result<Icon> {
    let img = image::load_from_memory_with_format(TRAY_ICON_PNG, image::ImageFormat::Png)
        .context("decoding embedded tray icon")?
        .into_rgba8();
    let (width, height) = img.dimensions();
    Icon::from_rgba(img.into_raw(), width, height).context("creating tray icon from RGBA")
}

fn open_in_browser(url: &str) {
    let _ = Command::new("open").arg(url).spawn();
}

fn copy_to_clipboard(value: &str) -> Result<()> {
    let mut child = Command::new("pbcopy")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .context("spawning pbcopy")?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(value.as_bytes())?;
    }
    let status = child.wait()?;
    if !status.success() {
        anyhow::bail!("pbcopy exited with {status}");
    }
    Ok(())
}

fn notify_macos(title: &str, body: &str) {
    let esc_title = title.replace('\\', "\\\\").replace('"', "\\\"");
    let esc_body = body.replace('\\', "\\\\").replace('"', "\\\"");
    let script = format!("display notification \"{esc_body}\" with title \"{esc_title}\"");
    let _ = Command::new("osascript").args(["-e", &script]).spawn();
}

fn launch_agent_plist_path() -> Option<PathBuf> {
    let home = std::env::var_os("HOME")?;
    Some(
        PathBuf::from(home)
            .join("Library")
            .join("LaunchAgents")
            .join(format!("{LAUNCH_AGENT_LABEL}.plist")),
    )
}

fn is_launch_at_login_enabled() -> bool {
    launch_agent_plist_path().is_some_and(|p| p.exists())
}

fn set_launch_at_login(enabled: bool) -> Result<()> {
    let plist_path = launch_agent_plist_path().context("HOME environment variable is not set")?;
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

    let handle = rt.spawn(async move {
        run_tunnel_with_shutdown(
            runtime.tunnel_url,
            runtime.vault_token,
            runtime.tunnel_auth_secret,
            runtime.router,
            runtime.events_tx,
            Some(status_tx),
            shutdown_rx,
        )
        .await;
    });

    let _ = proxy.send_event(GuiEvent::Tunnel(TunnelState::Connecting));
    Ok(RunningTunnel {
        shutdown_tx,
        handle,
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
            let _ = copy_to_clipboard(&init.code);
            open_in_browser(&init.verification_url);
            let _ = proxy.send_event(GuiEvent::PairStarted {
                code: init.code.clone(),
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

pub fn run_gui(paths: VaultPaths, server_override: Option<String>) -> Result<()> {
    let rt = Arc::new(
        tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .context("creating tokio runtime")?,
    );

    let mut event_loop = EventLoopBuilder::<GuiEvent>::with_user_event().build();
    event_loop.set_activation_policy(ActivationPolicy::Accessory);
    event_loop.set_activate_ignoring_other_apps(true);

    let proxy = event_loop.create_proxy();
    let menu_proxy = proxy.clone();
    MenuEvent::set_event_handler(Some(Arc::new(move |event| {
        let _ = menu_proxy.send_event(GuiEvent::Menu(event));
    })));

    let initial_cfg = paths.load_config().unwrap_or_default();
    let mut is_paired = paths.load_vault_token().ok().flatten().is_some();
    let mut server_url = server_override
        .clone()
        .unwrap_or_else(|| initial_cfg.server_url.clone())
        .trim_end_matches('/')
        .to_string();
    let mut pairing_code: Option<String> = None;
    let mut pairing_handle: Option<JoinHandle<()>> = None;
    let mut running_tunnel: Option<RunningTunnel> = None;

    let status_item = MenuItem::new(
        if is_paired {
            "Status: Starting…"
        } else {
            "Status: Not paired"
        },
        false,
        None,
    );
    let device_item = MenuItem::new(format!("Device: {}", initial_cfg.device_name), false, None);
    let open_web_item = MenuItem::new("Open Hearth Money", true, None);
    let pair_item = MenuItem::new("Pair Vault…", true, None);
    let copy_code_item = MenuItem::new("Copy Pairing Code", false, None);
    let toggle_vault_item = MenuItem::new(
        if is_paired {
            "Stop Vault"
        } else {
            "Start Vault"
        },
        is_paired,
        None,
    );
    let copy_key_item = MenuItem::new("Copy Recovery Key", true, None);
    let open_data_item = MenuItem::new("Open Data Folder", true, None);
    let login_item =
        CheckMenuItem::new("Launch at Login", true, is_launch_at_login_enabled(), None);
    let update_item = MenuItem::new("Check for Updates…", true, None);
    let notes_item = MenuItem::new("Release Notes", true, None);
    if std::env::var_os("HEARTH_DISABLE_UPDATE_CHECKS").is_none() {
        let updates = proxy.clone();
        rt.spawn(async move {
            loop {
                if let Ok(release) = crate::update::check().await {
                    if release.newer().unwrap_or(false) {
                        let _ =
                            updates.send_event(GuiEvent::UpdateAvailable(release.tag().to_owned()));
                    }
                }
                tokio::time::sleep(crate::update::INTERVAL).await;
            }
        });
    }
    let quit_item = MenuItem::new("Quit Hearth Vault", true, None);

    let menu = Menu::new();
    let _ = menu.append(&status_item);
    let _ = menu.append(&device_item);
    let _ = menu.append(&PredefinedMenuItem::separator());
    let _ = menu.append(&open_web_item);
    let _ = menu.append(&pair_item);
    let _ = menu.append(&copy_code_item);
    let _ = menu.append(&toggle_vault_item);
    let _ = menu.append(&PredefinedMenuItem::separator());
    let _ = menu.append(&copy_key_item);
    let _ = menu.append(&open_data_item);
    let _ = menu.append(&login_item);
    let _ = menu.append(&PredefinedMenuItem::separator());
    let _ = menu.append(&update_item);
    let _ = menu.append(&notes_item);
    let _ = menu.append(&quit_item);

    let mut tray_icon: Option<TrayIcon> = None;

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;

        match event {
            Event::NewEvents(StartCause::Init) => {
                match load_tray_icon().and_then(|icon| {
                    TrayIconBuilder::new()
                        .with_menu(Box::new(menu.clone()))
                        .with_tooltip("Hearth Vault")
                        .with_icon(icon)
                        .build()
                        .context("building tray icon")
                }) {
                    Ok(icon) => tray_icon = Some(icon),
                    Err(err) => {
                        tracing::error!(error = %err, "failed to create menu bar icon");
                        *control_flow = ControlFlow::Exit;
                        return;
                    }
                }

                if is_paired {
                    match spawn_tunnel(&rt, &paths, server_override.clone(), proxy.clone()) {
                        Ok(t) => running_tunnel = Some(t),
                        Err(err) => {
                            tracing::error!(error = %err, "failed to start vault tunnel");
                            status_item.set_text("Status: Error starting vault");
                            toggle_vault_item.set_text("Start Vault");
                        }
                    }
                } else {
                    // First-run UX: immediately initiate browser pairing so the user
                    // lands directly on the pairing screen instead of hunting the menu bar.
                    status_item.set_text("Status: Starting pairing…");
                    pairing_handle = Some(spawn_pairing(
                        &rt,
                        paths.clone(),
                        server_override.clone(),
                        proxy.clone(),
                    ));
                }
            }
            Event::UserEvent(GuiEvent::Tunnel(state)) => {
                if pairing_code.is_some() {
                    return;
                }
                match state {
                    TunnelState::Connected => {
                        status_item.set_text("Status: Connected");
                        toggle_vault_item.set_text("Stop Vault");
                        toggle_vault_item.set_enabled(true);
                        if let Some(ref icon) = tray_icon {
                            let _ = icon.set_tooltip(Some("Hearth Vault — Connected"));
                        }
                    }
                    TunnelState::Connecting => {
                        status_item.set_text("Status: Connecting…");
                        toggle_vault_item.set_text("Stop Vault");
                        toggle_vault_item.set_enabled(true);
                    }
                    TunnelState::Reconnecting { retry_in_secs, .. } => {
                        status_item.set_text(format!("Status: Reconnecting in {retry_in_secs}s…"));
                        toggle_vault_item.set_text("Stop Vault");
                        toggle_vault_item.set_enabled(true);
                    }
                    TunnelState::Stopped => {
                        status_item.set_text(if is_paired {
                            "Status: Stopped"
                        } else {
                            "Status: Not paired"
                        });
                        toggle_vault_item.set_text("Start Vault");
                        toggle_vault_item.set_enabled(is_paired);
                        if let Some(ref icon) = tray_icon {
                            let _ = icon.set_tooltip(Some("Hearth Vault — Offline"));
                        }
                    }
                }
            }
            Event::UserEvent(GuiEvent::PairStarted { code }) => {
                pairing_code = Some(code.clone());
                status_item.set_text(format!("Status: Pairing ({code})…"));
                copy_code_item.set_enabled(true);
                pair_item.set_text("Cancel Pairing");
                notify_macos(
                    "Hearth Vault Pairing",
                    &format!("Code {code} copied. Confirm it in your browser."),
                );
            }
            Event::UserEvent(GuiEvent::PairFailed(err)) => {
                tracing::warn!(error = %err, "pairing failed");
                pairing_code = None;
                pairing_handle = None;
                copy_code_item.set_enabled(false);
                pair_item.set_text("Pair Vault…");
                status_item.set_text(if is_paired {
                    "Status: Stopped"
                } else {
                    "Status: Pairing failed"
                });
                notify_macos("Hearth Vault", "Pairing did not complete. Try again.");
            }
            Event::UserEvent(GuiEvent::PairSucceeded { device_name }) => {
                pairing_code = None;
                pairing_handle = None;
                is_paired = true;
                copy_code_item.set_enabled(false);
                pair_item.set_text("Pair Vault…");
                device_item.set_text(format!("Device: {device_name}"));
                if let Ok(cfg) = paths.load_config() {
                    server_url = cfg.server_url.trim_end_matches('/').to_string();
                }
                if let Some(old) = running_tunnel.take() {
                    old.stop();
                }
                match spawn_tunnel(&rt, &paths, server_override.clone(), proxy.clone()) {
                    Ok(t) => running_tunnel = Some(t),
                    Err(err) => {
                        tracing::error!(error = %err, "failed to start vault after pairing");
                        status_item.set_text("Status: Paired (start failed)");
                    }
                }
                notify_macos("Hearth Vault", "Paired and connecting to Hearth Money.");
            }
            Event::UserEvent(GuiEvent::UpdateAvailable(tag)) => {
                update_item.set_text(format!("Review Update {tag}…"));
            }
            Event::UserEvent(GuiEvent::UpdateFinished(result)) => {
                update_item.set_enabled(true);
                quit_item.set_enabled(true);
                match result {
                    Ok(true) => {
                        if let Some(t) = running_tunnel.take() { t.stop(); }
                        tray_icon.take();
                        *control_flow = ControlFlow::Exit;
                    }
                    Ok(false) => {}
                    Err(error) => notify_macos("Update failed", &error),
                }
            }
            Event::UserEvent(GuiEvent::Menu(menu_event)) => {
                let id = menu_event.id();
                if id == notes_item.id() {
                    open_in_browser("https://github.com/gu-xie/hearth-money/releases/latest");
                } else if id == update_item.id() {
                    update_item.set_enabled(false);
                    quit_item.set_enabled(false);
                    let updates = proxy.clone();
                    rt.spawn(async move {
                        let result = review_update().await.map_err(|err| err.to_string());
                        let _ = updates.send_event(GuiEvent::UpdateFinished(result));
                    });
                } else if id == open_web_item.id() {
                    open_in_browser(&server_url);
                } else if id == pair_item.id() {
                    if let Some(handle) = pairing_handle.take() {
                        handle.abort();
                        pairing_code = None;
                        copy_code_item.set_enabled(false);
                        pair_item.set_text("Pair Vault…");
                        status_item.set_text(if running_tunnel.is_some() {
                            "Status: Connected"
                        } else if is_paired {
                            "Status: Stopped"
                        } else {
                            "Status: Not paired"
                        });
                    } else {
                        status_item.set_text("Status: Starting pairing…");
                        pairing_handle = Some(spawn_pairing(
                            &rt,
                            paths.clone(),
                            server_override.clone(),
                            proxy.clone(),
                        ));
                    }
                } else if id == copy_code_item.id() {
                    if let Some(ref code) = pairing_code {
                        let _ = copy_to_clipboard(code);
                    }
                } else if id == toggle_vault_item.id() {
                    if let Some(t) = running_tunnel.take() {
                        t.stop();
                        status_item.set_text("Status: Stopped");
                        toggle_vault_item.set_text("Start Vault");
                    } else if is_paired {
                        match spawn_tunnel(&rt, &paths, server_override.clone(), proxy.clone()) {
                            Ok(t) => running_tunnel = Some(t),
                            Err(err) => {
                                tracing::error!(error = %err, "failed to start vault");
                                status_item.set_text("Status: Error starting vault");
                            }
                        }
                    }
                } else if id == copy_key_item.id() {
                    match paths.load_or_create_master_key() {
                        Ok((_key, hex_key)) => {
                            if copy_to_clipboard(hex_key.as_str()).is_ok() {
                                notify_macos(
                                    "Hearth Vault",
                                    "Recovery key copied to clipboard. Store it in a password manager.",
                                );
                            }
                        }
                        Err(err) => {
                            tracing::error!(error = %err, "failed to export recovery key");
                            notify_macos("Hearth Vault", "Could not read recovery key.");
                        }
                    }
                } else if id == open_data_item.id() {
                    let _ = paths.ensure_dir();
                    let _ = Command::new("open").arg(&paths.root).spawn();
                } else if id == login_item.id() {
                    let desired = login_item.is_checked();
                    if let Err(err) = set_launch_at_login(desired) {
                        tracing::error!(error = %err, "failed to toggle launch at login");
                        login_item.set_checked(!desired);
                    }
                } else if id == quit_item.id() {
                    if let Some(handle) = pairing_handle.take() {
                        handle.abort();
                    }
                    if let Some(t) = running_tunnel.take() {
                        t.stop();
                    }
                    tray_icon.take();
                    *control_flow = ControlFlow::Exit;
                }
            }
            _ => {}
        }
    });
}

async fn review_update() -> Result<bool> {
    let release = crate::update::check().await?;
    if !release.newer()? {
        notify_macos("Hearth Vault", "You’re up to date.");
        return Ok(false);
    }
    // Pass remote text as an argument, never as AppleScript source.
    let prompt = format!(
        "Hearth Vault {}\n\n{}",
        release.tag(),
        release.notes().chars().take(900).collect::<String>()
    );
    let answer = Command::new("/usr/bin/osascript")
        .args(["-e", r#"on run argv
            display dialog (item 1 of argv) with title "Hearth Vault" buttons {"Later", "Install and Restart"} default button "Later"
            return button returned of result
        end run"#, "--", &prompt])
        .output()?;
    if answer.status.success()
        && String::from_utf8_lossy(&answer.stdout).trim() == "Install and Restart"
    {
        release.install(true).await?;
        return Ok(true);
    }
    Ok(false)
}
