//! User-initiated discovery of local and LAN AI servers (mirroring Hearth Mail's pattern).
//!
//! Nothing runs in the background: a scan happens only when explicitly triggered. It probes
//! `127.0.0.1` or a single user-supplied LAN/local host across well-known AI server ports,
//! reads model lists from Ollama's `/api/tags` or OpenAI-compatible `/v1/models`, and refuses
//! public (`external_host`) addresses. Every probe is recorded in `network_log`.

use crate::{build_no_redirect_client, enforce_outbound_policy, ClassifyError, NetworkAuditSink};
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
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
            let detail = format!("{err:?}");
            let reason = if detail.contains("Operation not permitted")
                || detail.contains("os error 1")
                || detail.contains("No route to host")
                || detail.contains("os error 65")
            {
                "local network blocked (permission or route)".to_string()
            } else if err.is_connect() {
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
            hint: None,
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
    let mut lan_blocked = false;
    for (_, (maybe_server, records)) in results {
        for rec in records {
            if rec
                .error
                .as_deref()
                .is_some_and(|e| e.contains("local network blocked"))
            {
                lan_blocked = true;
            }
            if let Some(sink) = audit {
                sink.record(rec);
            }
        }
        if let Some(server) = maybe_server {
            servers.push(server);
        }
    }

    let hint = if servers.is_empty()
        && lan_blocked
        && target.privacy_scope == PrivacyScope::OnYourNetwork
    {
        Some(
            "Your OS may be blocking Hearth Vault from reaching the local network. On macOS, enable Hearth Vault under System Settings → Privacy & Security → Local Network, then scan again."
                .to_string(),
        )
    } else {
        None
    };

    AiDiscoveryResult {
        host: target.host.clone(),
        privacy_scope: target.privacy_scope,
        probed,
        servers,
        hint,
    }
}

/// Derives the model-listing URL from a provider's configured endpoint.
pub fn models_url_for_endpoint(endpoint: &str) -> Result<String, String> {
    let trimmed = endpoint.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("Endpoint URL is required to fetch models".to_string());
    }
    let parsed = url::Url::parse(trimmed).map_err(|_| format!("Invalid endpoint URL: '{trimmed}'"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("Endpoint URL must use http:// or https://".to_string());
    }

    let origin = parsed.origin().ascii_serialization();
    let path = parsed.path().trim_end_matches('/');

    if path.ends_with("/models") {
        return Ok(trimmed.to_string());
    }
    for suffix in ["/chat/completions", "/completions", "/decide", "/decisions", "/systemone", "/messages"] {
        if let Some(prefix) = path.strip_suffix(suffix) {
            let base = if prefix.is_empty() { "/v1" } else { prefix };
            return Ok(format!("{origin}{base}/models"));
        }
    }
    if path.is_empty() {
        Ok(format!("{origin}/v1/models"))
    } else {
        Ok(format!("{origin}{path}/models"))
    }
}

/// Structured result of probing a provider's model-listing endpoint.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelProbeResult {
    pub host: String,
    pub privacy_scope: PrivacyScope,
    pub models_url: String,
    pub http_status: Option<u16>,
    pub latency_ms: u64,
    pub models: Vec<String>,
    pub error: Option<String>,
}

fn normalize_provider_models(host_lower: &str, mut models: Vec<String>) -> Vec<String> {
    // Both native Gemini (/v1beta/models) and Gemini's OpenAI-compatible
    // (/v1beta/openai/models) endpoints return IDs prefixed with "models/".
    if host_lower.contains("generativelanguage.googleapis.com") {
        models = models
            .into_iter()
            .map(|m| m.strip_prefix("models/").unwrap_or(&m).to_string())
            .collect();
        models.sort();
        models.dedup();
    }
    models
}

struct SingleModelsAttempt {
    url: String,
    http_status: Option<u16>,
    latency_ms: u64,
    models: Option<Vec<String>>,
    error: Option<String>,
}

async fn attempt_models_get(
    client: &reqwest::Client,
    url: &str,
    host_lower: &str,
    use_native_gemini_auth: bool,
    api_key: Option<&str>,
    audit: Option<&Arc<dyn NetworkAuditSink>>,
) -> SingleModelsAttempt {
    let is_anthropic = host_lower.contains("api.anthropic.com");
    let mut req = client.get(url);
    if let Some(key) = api_key.map(str::trim).filter(|k| !k.is_empty()) {
        if use_native_gemini_auth {
            req = req.header("x-goog-api-key", key);
        } else if is_anthropic {
            req = req
                .header("x-api-key", key)
                .header("anthropic-version", "2023-06-01");
        } else {
            req = req.bearer_auth(key);
        }
    }

    let started = Instant::now();
    match req.send().await {
        Err(err) => {
            let elapsed_ms = started.elapsed().as_millis() as u64;
            let msg = if err.is_timeout() {
                "request timed out (8s)".to_string()
            } else if err.is_connect() {
                format!("could not connect to {host_lower}")
            } else {
                err.to_string()
            };
            if let Some(sink) = audit {
                sink.record(RecordNetworkRequest {
                    purpose: NetworkPurpose::HealthCheck,
                    provider_id: "ai-models".to_string(),
                    method: "GET".to_string(),
                    raw_url: url.to_string(),
                    status_code: None,
                    bytes_sent: 0,
                    bytes_received: 0,
                    duration_ms: elapsed_ms as i64,
                    blocked: false,
                    error: Some(msg.clone()),
                });
            }
            SingleModelsAttempt {
                url: url.to_string(),
                http_status: None,
                latency_ms: elapsed_ms,
                models: None,
                error: Some(msg),
            }
        }
        Ok(resp) => {
            let status = resp.status();
            let bytes = match resp.bytes().await {
                Ok(b) => b,
                Err(err) => {
                    let elapsed_ms = started.elapsed().as_millis() as u64;
                    return SingleModelsAttempt {
                        url: url.to_string(),
                        http_status: Some(status.as_u16()),
                        latency_ms: elapsed_ms,
                        models: None,
                        error: Some(err.to_string()),
                    };
                }
            };
            let elapsed_ms = started.elapsed().as_millis() as u64;
            if let Some(sink) = audit {
                sink.record(RecordNetworkRequest {
                    purpose: NetworkPurpose::HealthCheck,
                    provider_id: "ai-models".to_string(),
                    method: "GET".to_string(),
                    raw_url: url.to_string(),
                    status_code: Some(status.as_u16() as i32),
                    bytes_sent: 0,
                    bytes_received: bytes.len() as i64,
                    duration_ms: elapsed_ms as i64,
                    blocked: false,
                    error: if status.is_success() {
                        None
                    } else {
                        Some(format!("HTTP {}", status.as_u16()))
                    },
                });
            }
            if !status.is_success() {
                let body_text: String = String::from_utf8_lossy(&bytes).chars().take(200).collect();
                let suffix = if body_text.trim().is_empty() {
                    String::new()
                } else {
                    format!(": {}", body_text.trim())
                };
                return SingleModelsAttempt {
                    url: url.to_string(),
                    http_status: Some(status.as_u16()),
                    latency_ms: elapsed_ms,
                    models: None,
                    error: Some(format!("HTTP {}{}", status.as_u16(), suffix)),
                };
            }
            match serde_json::from_slice::<Value>(&bytes) {
                Err(err) => SingleModelsAttempt {
                    url: url.to_string(),
                    http_status: Some(status.as_u16()),
                    latency_ms: elapsed_ms,
                    models: None,
                    error: Some(format!("invalid JSON response: {err}")),
                },
                Ok(parsed) => match parse_model_list(&parsed) {
                    Some(raw_models) => SingleModelsAttempt {
                        url: url.to_string(),
                        http_status: Some(status.as_u16()),
                        latency_ms: elapsed_ms,
                        models: Some(normalize_provider_models(host_lower, raw_models)),
                        error: None,
                    },
                    None => SingleModelsAttempt {
                        url: url.to_string(),
                        http_status: Some(status.as_u16()),
                        latency_ms: elapsed_ms,
                        models: None,
                        error: Some("response missing models list".to_string()),
                    },
                },
            }
        }
    }
}

/// Probes a provider's model-listing endpoint and returns structured connectivity diagnostics
/// (HTTP status, latency, privacy scope, models, or error). Enforces `local_only_mode`, disables
/// redirects, and records every attempt in `network_log` without ever logging the API key.
pub async fn probe_provider_models(
    endpoint: &str,
    api_key: Option<&str>,
    local_only_mode: bool,
    audit: Option<&Arc<dyn NetworkAuditSink>>,
) -> Result<ModelProbeResult, ClassifyError> {
    let models_url =
        models_url_for_endpoint(endpoint).map_err(ClassifyError::InvalidEndpoint)?;
    let classified = enforce_outbound_policy(
        &models_url,
        local_only_mode,
        "ai-models",
        "GET",
        NetworkPurpose::HealthCheck,
        audit,
    )?;

    let client = build_no_redirect_client(8_000)?;
    let host_lower = classified.host.to_ascii_lowercase();
    let is_gemini = host_lower.contains("generativelanguage.googleapis.com");
    let is_gemini_openai = is_gemini && models_url.contains("/openai");
    let use_native_gemini = is_gemini && !is_gemini_openai;

    let mut attempt =
        attempt_models_get(&client, &models_url, &host_lower, use_native_gemini, api_key, audit)
            .await;

    // Gemini's /v1beta/openai/models can reject or differ from the native /v1beta/models
    // endpoint; fall back once to native Gemini auth with `x-goog-api-key`.
    if attempt.models.is_none() && is_gemini_openai {
        if let Some(native_prefix) = models_url.split("/openai").next() {
            let native_url = format!("{}/models", native_prefix.trim_end_matches('/'));
            let fallback =
                attempt_models_get(&client, &native_url, &host_lower, true, api_key, audit).await;
            if fallback.models.is_some() {
                attempt = fallback;
            }
        }
    }

    Ok(ModelProbeResult {
        host: classified.host,
        privacy_scope: classified.scope,
        models_url: attempt.url,
        http_status: attempt.http_status,
        latency_ms: attempt.latency_ms,
        models: attempt.models.unwrap_or_default(),
        error: attempt.error,
    })
}

/// Fetches available model IDs from a configured provider endpoint using either the supplied
/// API key or none (for local servers). Enforces `local_only_mode`, disables redirects, and
/// records the request in `network_log` without ever logging the API key.
pub async fn fetch_provider_models(
    endpoint: &str,
    api_key: Option<&str>,
    local_only_mode: bool,
    audit: Option<&Arc<dyn NetworkAuditSink>>,
) -> Result<Vec<String>, ClassifyError> {
    let probe = probe_provider_models(endpoint, api_key, local_only_mode, audit).await?;
    if let Some(err) = probe.error {
        return Err(match probe.http_status {
            Some(status) => ClassifyError::HttpStatus { status, body: err },
            None => ClassifyError::InvalidResponse(err),
        });
    }
    Ok(probe.models)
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

    #[test]
    fn derives_models_url_from_provider_endpoints() {
        assert_eq!(
            models_url_for_endpoint("https://generativelanguage.googleapis.com/v1beta/decisions").unwrap(),
            "https://generativelanguage.googleapis.com/v1beta/models"
        );
        assert_eq!(
            models_url_for_endpoint("https://generativelanguage.googleapis.com/v1beta/openai").unwrap(),
            "https://generativelanguage.googleapis.com/v1beta/openai/models"
        );
        assert_eq!(
            models_url_for_endpoint("https://api.openai.com/v1/chat/completions").unwrap(),
            "https://api.openai.com/v1/models"
        );
        assert_eq!(
            models_url_for_endpoint("https://api.anthropic.com/v1").unwrap(),
            "https://api.anthropic.com/v1/models"
        );
        assert_eq!(
            models_url_for_endpoint("http://127.0.0.1:11434/v1").unwrap(),
            "http://127.0.0.1:11434/v1/models"
        );
        assert_eq!(
            models_url_for_endpoint("http://127.0.0.1:8787/v1/decide").unwrap(),
            "http://127.0.0.1:8787/v1/models"
        );
        assert_eq!(
            models_url_for_endpoint("https://api.typesafe.ai/v1/systemone").unwrap(),
            "https://api.typesafe.ai/v1/models"
        );
        assert_eq!(
            models_url_for_endpoint("https://api.us.typesafe.ai/v1/systemone").unwrap(),
            "https://api.us.typesafe.ai/v1/models"
        );
    }

    #[test]
    fn normalizes_gemini_models_prefix_regardless_of_path() {
        let raw = vec![
            "models/gemini-2.5-flash".to_string(),
            "models/gemini-decision-2".to_string(),
            "models/gemini-2.5-flash".to_string(),
        ];
        assert_eq!(
            normalize_provider_models("generativelanguage.googleapis.com", raw.clone()),
            vec!["gemini-2.5-flash", "gemini-decision-2"]
        );
        assert_eq!(normalize_provider_models("api.openai.com", raw.clone()), raw);
    }
}
