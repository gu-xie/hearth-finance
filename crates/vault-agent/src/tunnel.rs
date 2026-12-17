//! Persistent outbound TLS WebSocket tunnel client connecting to `VaultRelayDO`.

use crate::dispatch::dispatch_tunnel_request;
use crate::protocol::{TunnelHttpRequestFrame, TunnelSseEventFrame};
use anyhow::Result;
use axum::Router;
use futures_util::{SinkExt, StreamExt};
use hearth_server::state::SseEvent;
use std::time::Duration;
use tokio::sync::{broadcast, mpsc};
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;

pub async fn run_tunnel_forever(
    tunnel_url: String,
    vault_token: String,
    tunnel_auth_secret: String,
    router: Router,
    events_tx: broadcast::Sender<SseEvent>,
) {
    let mut backoff_secs = 1u64;
    loop {
        tracing::info!(url = %tunnel_url, "connecting to Hearth Money vault relay");
        match run_single_connection(
            &tunnel_url,
            &vault_token,
            &tunnel_auth_secret,
            router.clone(),
            events_tx.subscribe(),
        )
        .await
        {
            Ok(()) => {
                tracing::info!("vault relay connection closed cleanly");
                backoff_secs = 1;
            }
            Err(err) => {
                tracing::warn!(error = %err, "vault relay disconnected");
            }
        }

        tracing::info!(retry_in_secs = backoff_secs, "reconnecting to vault relay");
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_secs(backoff_secs)) => {}
            _ = tokio::signal::ctrl_c() => {
                tracing::info!("received Ctrl+C, stopping Hearth Vault");
                return;
            }
        }
        backoff_secs = (backoff_secs * 2).min(30);
    }
}

async fn run_single_connection(
    tunnel_url: &str,
    vault_token: &str,
    tunnel_auth_secret: &str,
    router: Router,
    mut events_rx: broadcast::Receiver<SseEvent>,
) -> Result<()> {
    let mut req = tunnel_url.into_client_request()?;
    req.headers_mut().insert(
        http::header::AUTHORIZATION,
        http::HeaderValue::from_str(&format!("Bearer {vault_token}"))?,
    );

    let (ws_stream, _resp) = connect_async(req).await?;
    tracing::info!("connected to Hearth Money vault relay");

    let (mut ws_write, mut ws_read) = ws_stream.split();
    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<Message>();

    // Forward local SSE events to the relay for connected browser tabs.
    let sse_out = out_tx.clone();
    let sse_task = tokio::spawn(async move {
        while let Ok(evt) = events_rx.recv().await {
            let frame = TunnelSseEventFrame {
                kind: "sse_event".to_string(),
                event: evt.event,
                data: evt.data,
                timestamp: evt.timestamp,
            };
            if let Ok(text) = serde_json::to_string(&frame) {
                if sse_out.send(Message::Text(text.into())).is_err() {
                    break;
                }
            }
        }
    });

    // Edge-handled "ping" keepalive (Cloudflare Durable Object auto-responds "pong" without waking).
    let ping_out = out_tx.clone();
    let ping_task = tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(25));
        loop {
            interval.tick().await;
            if ping_out.send(Message::Text("ping".into())).is_err() {
                break;
            }
        }
    });

    let write_task = tokio::spawn(async move {
        while let Some(msg) = out_rx.recv().await {
            if ws_write.send(msg).await.is_err() {
                break;
            }
        }
    });

    while let Some(msg) = ws_read.next().await {
        match msg? {
            Message::Text(text) => {
                if text.as_str() == "pong" {
                    continue;
                }
                match serde_json::from_str::<TunnelHttpRequestFrame>(&text) {
                    Ok(frame) if frame.kind == "http_request" => {
                        let r = router.clone();
                        let secret = tunnel_auth_secret.to_string();
                        let tx = out_tx.clone();
                        tokio::spawn(async move {
                            let resp = dispatch_tunnel_request(r, &secret, frame).await;
                            if let Ok(encoded) = serde_json::to_string(&resp) {
                                let _ = tx.send(Message::Text(encoded.into()));
                            }
                        });
                    }
                    Ok(_) => {}
                    Err(err) => {
                        tracing::debug!(error = %err, "ignored unknown frame from relay");
                    }
                }
            }
            Message::Close(_) => break,
            _ => {}
        }
    }

    sse_task.abort();
    ping_task.abort();
    write_task.abort();
    Ok(())
}
