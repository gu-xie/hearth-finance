//! `LogprobProvider` for OpenAI-compatible `/chat/completions` endpoints
//! supporting `logprobs: true` and `top_logprobs`.

use crate::{
    build_no_redirect_client, enforce_outbound_policy, ClassifyError, DecisionProvider,
    NetworkAuditSink,
};
use async_trait::async_trait;
use hearth_core::config::DecisionEndpointConfig;
use hearth_core::privacy::{classify_url, RecordNetworkRequest};
use hearth_core::types::{DecisionRequest, DecisionResponse, NetworkPurpose, PrivacyScope};
use hearth_core::vault::SecretStore;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Instant;

#[derive(Debug, Serialize)]
struct ChatMessage {
    role: &'static str,
    content: String,
}

#[derive(Debug, Serialize)]
struct LogprobChatRequest<'a> {
    model: &'a str,
    messages: Vec<ChatMessage>,
    max_tokens: u32,
    temperature: f32,
    logprobs: bool,
    top_logprobs: u8,
}

#[derive(Debug, Deserialize)]
struct LogprobChatResponse {
    choices: Vec<LogprobChoice>,
}

#[derive(Debug, Deserialize)]
struct LogprobChoice {
    message: LogprobMessage,
    #[serde(default)]
    logprobs: Option<ChoiceLogprobs>,
}

#[derive(Debug, Deserialize)]
struct LogprobMessage {
    #[serde(default)]
    content: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ChoiceLogprobs {
    #[serde(default)]
    content: Vec<TokenLogprob>,
}

#[derive(Debug, Deserialize)]
struct TokenLogprob {
    token: String,
    logprob: f64,
    #[serde(default)]
    top_logprobs: Vec<TopLogprobEntry>,
}

#[derive(Debug, Deserialize)]
struct TopLogprobEntry {
    token: String,
    logprob: f64,
}

pub struct LogprobProvider {
    config: DecisionEndpointConfig,
    chat_url: String,
    local_only_mode: bool,
    privacy_scope: PrivacyScope,
    client: reqwest::Client,
    secrets: Option<Arc<dyn SecretStore>>,
    audit: Option<Arc<dyn NetworkAuditSink>>,
}

impl LogprobProvider {
    pub fn new(
        config: DecisionEndpointConfig,
        timeout_ms: u64,
        local_only_mode: bool,
        secrets: Option<Arc<dyn SecretStore>>,
        audit: Option<Arc<dyn NetworkAuditSink>>,
    ) -> Result<Self, ClassifyError> {
        let base = config.endpoint.trim_end_matches('/');
        let chat_url = if base.ends_with("/chat/completions") {
            base.to_string()
        } else {
            format!("{base}/chat/completions")
        };

        let classified = classify_url(&chat_url)
            .map_err(|e| ClassifyError::InvalidEndpoint(e.to_string()))?;
        let client = build_no_redirect_client(timeout_ms)?;

        Ok(Self {
            config,
            chat_url,
            local_only_mode,
            privacy_scope: classified.scope,
            client,
            secrets,
            audit,
        })
    }

    fn resolve_bearer_token(&self) -> Result<Option<zeroize::Zeroizing<String>>, ClassifyError> {
        let Some(key_name) = self.config.secret_key_name.as_deref() else {
            return Ok(None);
        };
        let Some(store) = self.secrets.as_ref() else {
            return Err(ClassifyError::MissingSecret(key_name.to_string()));
        };
        store
            .get(key_name)?
            .ok_or_else(|| ClassifyError::MissingSecret(key_name.to_string()))
            .map(Some)
    }
}

/// Maps single-letter option codes (`A`, `B`, `C`, ...) back to labels and
/// converts raw token logprobs into a normalized probability distribution.
fn extract_scores_from_logprobs(
    labels: &[String],
    resp: &LogprobChatResponse,
) -> Result<(String, f64, BTreeMap<String, f64>), ClassifyError> {
    let choice = resp
        .choices
        .first()
        .ok_or_else(|| ClassifyError::InvalidResponse("empty choices array".to_string()))?;

    let mut code_to_label: BTreeMap<String, String> = BTreeMap::new();
    for (idx, label) in labels.iter().enumerate() {
        let code = ((b'A' + (idx as u8)) as char).to_string();
        code_to_label.insert(code, label.clone());
    }

    let mut raw_probs: BTreeMap<String, f64> = BTreeMap::new();

    if let Some(first_tok) = choice
        .logprobs
        .as_ref()
        .and_then(|lp| lp.content.first())
    {
        if !first_tok.top_logprobs.is_empty() {
            for entry in &first_tok.top_logprobs {
                let cleaned = entry.token.trim().to_ascii_uppercase();
                if let Some(label) = code_to_label.get(&cleaned) {
                    let p = entry.logprob.exp();
                    *raw_probs.entry(label.clone()).or_insert(0.0) += p;
                }
            }
        } else {
            let cleaned = first_tok.token.trim().to_ascii_uppercase();
            if let Some(label) = code_to_label.get(&cleaned) {
                raw_probs.insert(label.clone(), first_tok.logprob.exp());
            }
        }
    }

    // Fallback to text content if logprobs were omitted or did not match a code.
    if raw_probs.is_empty() {
        let content = choice
            .message
            .content
            .as_deref()
            .unwrap_or_default()
            .trim();
        let first_char = content
            .chars()
            .next()
            .map(|c| c.to_ascii_uppercase().to_string())
            .unwrap_or_default();
        if let Some(label) = code_to_label.get(&first_char) {
            raw_probs.insert(label.clone(), 0.80);
        } else if let Some(found) = labels
            .iter()
            .find(|l| content.to_ascii_lowercase().contains(&l.to_ascii_lowercase()))
        {
            raw_probs.insert(found.clone(), 0.75);
        } else {
            return Err(ClassifyError::InvalidResponse(format!(
                "could not map completion '{content}' to any candidate label"
            )));
        }
    }

    let total: f64 = raw_probs.values().sum();
    let mut normalized = BTreeMap::new();
    if total > 0.0 {
        for (k, v) in raw_probs {
            normalized.insert(k, (v / total).clamp(0.0, 1.0));
        }
    }

    let (best_label, best_conf) = normalized
        .iter()
        .max_by(|a, b| a.1.partial_cmp(b.1).unwrap_or(std::cmp::Ordering::Equal))
        .map(|(k, v)| (k.clone(), *v))
        .ok_or_else(|| ClassifyError::InvalidResponse("no valid label scores".to_string()))?;

    Ok((best_label, best_conf, normalized))
}

#[async_trait]
impl DecisionProvider for LogprobProvider {
    fn provider_id(&self) -> &str {
        &self.config.provider_id
    }

    fn privacy_scope(&self) -> PrivacyScope {
        self.privacy_scope
    }

    async fn decide(&self, req: &DecisionRequest) -> Result<DecisionResponse, ClassifyError> {
        if req.labels.is_empty() || req.labels.len() > 26 {
            return Err(ClassifyError::InvalidRequest(
                "LogprobProvider requires 1..=26 candidate labels".to_string(),
            ));
        }

        let classified = enforce_outbound_policy(
            &self.chat_url,
            self.local_only_mode,
            &self.config.provider_id,
            "POST",
            NetworkPurpose::AiDecision,
            self.audit.as_ref(),
        )?;

        let custom_criteria = req
            .context
            .get("label_criteria")
            .and_then(|v| v.as_object());
        let options_list: String = req
            .labels
            .iter()
            .enumerate()
            .map(|(idx, label)| {
                let letter = (b'A' + idx as u8) as char;
                if let Some(desc) = custom_criteria
                    .and_then(|m| m.get(label))
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    format!("{letter}) {label} — {desc}")
                } else {
                    format!("{letter}) {label}")
                }
            })
            .collect::<Vec<_>>()
            .join("\n");

        let wire_req = LogprobChatRequest {
            model: &self.config.model,
            messages: vec![
                ChatMessage {
                    role: "system",
                    content: "You are a strict financial classifier. Reply with ONLY the single capital option letter (A, B, C, ...) that best matches the item.".to_string(),
                },
                ChatMessage {
                    role: "user",
                    content: format!(
                        "Task: {}\nItem: {}\nOptions:\n{}\nAnswer with one letter only:",
                        req.task, req.prompt, options_list
                    ),
                },
            ],
            max_tokens: 2,
            temperature: 0.0,
            logprobs: true,
            top_logprobs: req.labels.len().min(5) as u8,
        };

        let body_bytes = serde_json::to_vec(&wire_req)
            .map_err(|e| ClassifyError::InvalidRequest(e.to_string()))?;

        let mut http_req = self
            .client
            .post(&self.chat_url)
            .header("content-type", "application/json")
            .body(body_bytes.clone());

        if let Some(token) = self.resolve_bearer_token()? {
            http_req = http_req.bearer_auth(token.as_str());
        }

        let started = Instant::now();
        let resp = match http_req.send().await {
            Ok(r) => r,
            Err(err) => {
                let elapsed = started.elapsed().as_millis() as i64;
                if let Some(sink) = self.audit.as_ref() {
                    sink.record(RecordNetworkRequest {
                        purpose: NetworkPurpose::AiDecision,
                        provider_id: self.config.provider_id.clone(),
                        method: "POST".to_string(),
                        raw_url: self.chat_url.clone(),
                        status_code: None,
                        bytes_sent: body_bytes.len() as i64,
                        bytes_received: 0,
                        duration_ms: elapsed,
                        blocked: false,
                        error: Some(err.to_string()),
                    });
                }
                return Err(ClassifyError::Http(err));
            }
        };

        let status = resp.status();
        let resp_bytes = resp.bytes().await?;
        let elapsed_ms = started.elapsed().as_millis() as u64;

        if let Some(sink) = self.audit.as_ref() {
            sink.record(RecordNetworkRequest {
                purpose: NetworkPurpose::AiDecision,
                provider_id: self.config.provider_id.clone(),
                method: "POST".to_string(),
                raw_url: self.chat_url.clone(),
                status_code: Some(status.as_u16() as i32),
                bytes_sent: body_bytes.len() as i64,
                bytes_received: resp_bytes.len() as i64,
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
            let body_text = String::from_utf8_lossy(&resp_bytes)
                .chars()
                .take(256)
                .collect();
            return Err(ClassifyError::HttpStatus {
                status: status.as_u16(),
                body: body_text,
            });
        }

        let parsed: LogprobChatResponse = serde_json::from_slice(&resp_bytes)
            .map_err(|e| ClassifyError::InvalidResponse(e.to_string()))?;
        let (label, confidence, scores) = extract_scores_from_logprobs(&req.labels, &parsed)?;

        Ok(DecisionResponse {
            label,
            confidence,
            scores,
            latency_ms: elapsed_ms,
            provider_id: self.config.provider_id.clone(),
            privacy_scope: classified.scope,
            leaves_device: classified.scope.leaves_device(),
        })
    }

    async fn health_check(&self) -> Result<(), ClassifyError> {
        let models_url = format!(
            "{}/models",
            self.config
                .endpoint
                .trim_end_matches('/')
                .trim_end_matches("/chat/completions")
        );
        let _ = enforce_outbound_policy(
            &models_url,
            self.local_only_mode,
            &self.config.provider_id,
            "GET",
            NetworkPurpose::HealthCheck,
            self.audit.as_ref(),
        )?;

        let started = Instant::now();
        let mut http_req = self.client.get(&models_url);
        if let Some(token) = self.resolve_bearer_token()? {
            http_req = http_req.bearer_auth(token.as_str());
        }

        let resp = http_req.send().await?;
        let status = resp.status();
        let elapsed_ms = started.elapsed().as_millis() as i64;

        if let Some(sink) = self.audit.as_ref() {
            sink.record(RecordNetworkRequest {
                purpose: NetworkPurpose::HealthCheck,
                provider_id: self.config.provider_id.clone(),
                method: "GET".to_string(),
                raw_url: models_url,
                status_code: Some(status.as_u16() as i32),
                bytes_sent: 0,
                bytes_received: 0,
                duration_ms: elapsed_ms,
                blocked: false,
                error: None,
            });
        }

        if status.is_success() {
            Ok(())
        } else {
            Err(ClassifyError::HttpStatus {
                status: status.as_u16(),
                body: "models health check failed".to_string(),
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_top_logprobs_into_label_probabilities() {
        let labels = vec![
            "Coffee & Cafes".to_string(),
            "Dining".to_string(),
            "Groceries".to_string(),
        ];
        let resp = LogprobChatResponse {
            choices: vec![LogprobChoice {
                message: LogprobMessage {
                    content: Some("A".to_string()),
                },
                logprobs: Some(ChoiceLogprobs {
                    content: vec![TokenLogprob {
                        token: "A".to_string(),
                        logprob: -0.05,
                        top_logprobs: vec![
                            TopLogprobEntry {
                                token: "A".to_string(),
                                logprob: -0.05,
                            },
                            TopLogprobEntry {
                                token: "B".to_string(),
                                logprob: -3.2,
                            },
                            TopLogprobEntry {
                                token: "C".to_string(),
                                logprob: -4.8,
                            },
                        ],
                    }],
                }),
            }],
        };

        let (label, conf, scores) = extract_scores_from_logprobs(&labels, &resp).unwrap();
        assert_eq!(label, "Coffee & Cafes");
        assert!(conf > 0.90);
        assert_eq!(scores.len(), 3);
        let sum: f64 = scores.values().sum();
        assert!((sum - 1.0).abs() < 1e-6);
    }
}
