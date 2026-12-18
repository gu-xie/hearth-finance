//! User-initiated discovery of local and LAN AI servers (mirroring Hearth Mail's pattern).
//!
//! Nothing runs in the background: a scan happens only when explicitly triggered. It probes
//! `127.0.0.1` or a single user-supplied LAN/local host across well-known AI server ports,
//! reads model lists from Ollama's `/api/tags` or OpenAI-compatible `/v1/models`, and refuses
//! public (`external_host`) addresses. Every probe is recorded in `network_log`.

use crate::NetworkAuditSink;
use hearth_core::config::DecisionRouterMode;
use hearth_core::privacy::{classify_url, RecordNetworkRequest};
use hearth_core::types::{NetworkPurpose, PrivacyScope};
use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::Arc;
use std::time::{Duration, Instant};

pub const DISCOVERY_PROVIDER_ID: &str = "ai-discovery";
pub const LOOPBACK_HOST: &str = "127.0.0.1";
const CONNECT_TIMEOUT: Duration = Duration::from_millis(700);
const REQUEST_TIMEOUT: Duration = Duration::from_millis(2500);
const MAX_MODELS: usize = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AiServerKind {
    Ollama,
    LmStudio,
    LlamaCpp,
    Vllm,
    Clef,
    OpenaiCompatible,
}

impl AiServerKind {
    pub fn label(self) -> &'static str {
        match self {
            Self::Ollama => "Ollama",
            Self::LmStudio => "LM Studio",
            Self::LlamaCpp => "llama.cpp",
            Self::Vllm => "vLLM",
            Self::Clef => "Clef / Jev",
            Self::OpenaiCompatible => "OpenAI-compatible",
        }
    }

    pub fn provider_id_slug(self) -> &'static str {
        match self {
            Self::Ollama => "local-ollama",
            Self::LmStudio => "local-lmstudio",
            Self::LlamaCpp => "local-llamacpp",
            Self::Vllm => "local-vllm",
            Self::Clef => "local-clef",
            Self::OpenaiCompatible => "local-openai",
        }
    }
}

pub const KNOWN_PORTS: &[(u16, AiServerKind)] = &[
    (11434, AiServerKind::Ollama),
    (1234, AiServerKind::LmStudio),
    (8080, AiServerKind::LlamaCpp),
    (8081, AiServerKind::LlamaCpp),
    (8000, AiServerKind::Vllm),
    (8787, AiServerKind::Clef),
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiscoveredAiServer {
    pub base_url: String,
    pub kind: AiServerKind,
    pub label: String,
    pub provider_id: String,
    pub models: Vec<String>,
    pub latency_ms: u64,
    pub privacy_scope: PrivacyScope,
    pub decision_url: String,
    pub decision_mode: DecisionRouterMode,
    pub insights_url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AiDiscoveryResult {
    pub host: String,
    pub privacy_scope: PrivacyScope,
    pub probed: Vec<String>,
    pub servers: Vec<DiscoveredAiServer>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScanTarget {
    pub host: String,
    pub ports: Vec<(u16, AiServerKind)>,
    pub privacy_scope: PrivacyScope,
}

/// Parses a user-supplied host (`10.0.0.5`, `studio.local:8081`, `http://192.168.1.4:1234/v1`).
/// Empty input scans `127.0.0.1`. Public (`external_host`) addresses are refused.
pub fn parse_scan_target(input: Option<&str>) -> Result<ScanTarget, String> {
    let raw = input
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(LOOPBACK_HOST);
    let with_scheme = if raw.contains("://") {
        raw.to_string()
    } else {
        format!("http://{raw}")
    };
    let parsed = url::Url::parse(&with_scheme)
        .map_err(|_| format!("'{raw}' is not a valid host name or IP address"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("Only http:// and https:// servers can be scanned".to_string());
    }
    let host = parsed
        .host_str()
        .filter(|h| !h.is_empty())
        .ok_or_else(|| format!("'{raw}' has no host"))?
        .to_string();
    let classified = classify_url(&format!("http://{host}")).map_err(|e| e.to_string())?;
    if classified.scope == PrivacyScope::ExternalHost {
        return Err(format!(
            "{host} is not on this machine or your local network. Discovery only scans localhost, private RFC 1918 addresses, and .local names."
        ));
    }
    let ports = match parsed.port() {
        Some(port) => vec![(
            port,
            KNOWN_PORTS
                .iter()
                .find(|(p, _)| *p == port)
                .map(|(_, k)| *k)
                .unwrap_or(AiServerKind::OpenaiCompatible),
        )],
        None => KNOWN_PORTS.to_vec(),
    };
    Ok(ScanTarget {
        host,
        ports,
        privacy_scope: classified.scope,
    })
}

fn host_for_url(host: &str) -> String {
    if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]")
    } else {
        host.to_string()
    }
}

/// Reads model IDs from OpenAI `/v1/models` (`data[].id`) or Ollama `/api/tags` (`models[].name`).
pub fn parse_model_list(body: &Value) -> Option<Vec<String>> {
    let items = body
        .get("data")
        .and_then(Value::as_array)
        .or_else(|| body.get("models").and_then(Value::as_array))?;
    let mut models: Vec<String> = items
        .iter()
        .filter_map(|m| {
            m.get("id")
                .or_else(|| m.get("name"))
                .or_else(|| m.get("model"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        })
        .take(MAX_MODELS)
        .collect();
    models.sort();
    models.dedup();
    Some(models)
}

async fn fetch_models(
    client: &reqwest::Client,
    host: &str,
    port: u16,
    path: &str,
) -> (Option<Vec<String>>, Duration, RecordNetworkRequest) {
    let raw_url = format!("http://{}:{port}{path}", host_for_url(host));
    let started = Instant::now();
    match client.get(&raw_url).send().await {
        Ok(resp) => {
            let status = resp.status();
            let bytes = resp.bytes().await.unwrap_or_default();
            let elapsed = started.elapsed();
            let models = if status.is_success() {
                serde_json::from_slice::<Value>(&bytes)
                    .ok()
                    .and_then(|v| parse_model_list(&v))
            } else {
                None
            };
            let record = RecordNetworkRequest {
                purpose: NetworkPurpose::HealthCheck,
                provider_id: DISCOVERY_PROVIDER_ID.to_string(),
                method: "GET".to_string(),
                raw_url,
                status_code: Some(status.as_u16() as i32),
                bytes_sent: 0,
                bytes_received: bytes.len() as i64,
                duration_ms: elapsed.as_millis() as i64,
                blocked: false,
                error: None,
            };
            (models, elapsed, record)
        }
        Err(err) => {
            let elapsed = started.elapsed();
            let reason = if err.is_connect() {
                "nothing listening".to_string()
            } else if err.is_timeout() {
                "timed out".to_string()
            } else {
                err.to_string()
            };
            let record = RecordNetworkRequest {
                purpose: NetworkPurpose::HealthCheck,
                provider_id: DISCOVERY_PROVIDER_ID.to_string(),
                method: "GET".to_string(),
                raw_url,
                status_code: None,
                bytes_sent: 0,
                bytes_received: 0,
                duration_ms: elapsed.as_millis() as i64,
                blocked: false,
                error: Some(reason),
            };
            (None, elapsed, record)
        }
    }
}

async fn probe_port(
    client: reqwest::Client,
    target_host: String,
    privacy_scope: PrivacyScope,
    port: u16,
    kind: AiServerKind,
) -> (Option<DiscoveredAiServer>, Vec<RecordNetworkRequest>) {
    let mut records = Vec::new();
    let paths: &[&str] = if kind == AiServerKind::Ollama {
        &["/api/tags", "/v1/models"]
    } else {
        &["/v1/models"]
    };
    for path in paths {
        let (models, elapsed, record) = fetch_models(&client, &target_host, port, path).await;
        let refused = record.status_code.is_none();
        records.push(record);
        if let Some(models) = models {
            let base_url = format!("http://{}:{port}", host_for_url(&target_host));
            let (decision_url, decision_mode) = if kind == AiServerKind::Clef {
                (
                    format!("{base_url}/v1/decide"),
                    DecisionRouterMode::JevCompatible,
                )
            } else {
                (
                    format!("{base_url}/v1/chat/completions"),
                    DecisionRouterMode::Logprob,
                )
            };
            let server = DiscoveredAiServer {
                insights_url: format!("{base_url}/v1"),
                decision_url,
                decision_mode,
                base_url,
                kind,
                label: kind.label().to_string(),
                provider_id: kind.provider_id_slug().to_string(),
                models,
                latency_ms: elapsed.as_millis().min(u128::from(u64::MAX)) as u64,
                privacy_scope,
            };
            return (Some(server), records);
        }
        if refused {
            break;
        }
    }
    (None, records)
}

/// Probes every port of `target` concurrently (no redirects, no proxy).
pub async fn scan_ai_servers(
    target: &ScanTarget,
    audit: Option<&Arc<dyn NetworkAuditSink>>,
) -> AiDiscoveryResult {
    let probed: Vec<String> = target
        .ports
        .iter()
        .map(|(p, _)| format!("{}:{p}", target.host))
        .collect();

    let Ok(client) = reqwest::Client::builder()
        .redirect(Policy::none())
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .no_proxy()
        .build()
    else {
        return AiDiscoveryResult {
            host: target.host.clone(),
            privacy_scope: target.privacy_scope,
            probed,
            servers: Vec::new(),
        };
    };

    let mut tasks = tokio::task::JoinSet::new();
    for (index, (port, kind)) in target.ports.iter().copied().enumerate() {
        let fut = probe_port(
            client.clone(),
            target.host.clone(),
            target.privacy_scope,
            port,
            kind,
        );
        tasks.spawn(async move { (index, fut.await) });
    }

    let mut results = Vec::new();
    while let Some(joined) = tasks.join_next().await {
        if let Ok(item) = joined {
            results.push(item);
        }
    }
    results.sort_by_key(|(index, _)| *index);

    let mut servers = Vec::new();
    for (_, (maybe_server, records)) in results {
        if let Some(sink) = audit {
            for rec in records {
                sink.record(rec);
            }
        }
        if let Some(server) = maybe_server {
            servers.push(server);
        }
    }

    AiDiscoveryResult {
        host: target.host.clone(),
        privacy_scope: target.privacy_scope,
        probed,
        servers,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_public_hosts_and_accepts_local_or_lan() {
        let local = parse_scan_target(None).unwrap();
        assert_eq!(local.host, "127.0.0.1");
        assert_eq!(local.ports.len(), KNOWN_PORTS.len());

        let lan = parse_scan_target(Some("192.168.1.42:11434")).unwrap();
        assert_eq!(lan.host, "192.168.1.42");
        assert_eq!(lan.ports, vec![(11434, AiServerKind::Ollama)]);
        assert_eq!(lan.privacy_scope, PrivacyScope::OnYourNetwork);

        assert!(parse_scan_target(Some("api.openai.com")).is_err());
        assert!(parse_scan_target(Some("https://8.8.8.8")).is_err());
    }

    #[test]
    fn parses_openai_and_ollama_model_lists() {
        let openai = serde_json::json!({
            "data": [{"id": "qwen2.5:7b"}, {"id": "llama3.2:3b"}]
        });
        assert_eq!(
            parse_model_list(&openai).unwrap(),
            vec!["llama3.2:3b", "qwen2.5:7b"]
        );

        let ollama = serde_json::json!({
            "models": [{"name": "mistral:latest"}, {"name": "mistral:latest"}]
        });
        assert_eq!(parse_model_list(&ollama).unwrap(), vec!["mistral:latest"]);
    }
}
