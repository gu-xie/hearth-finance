//! `JevProvider` supporting `jev` and `jev_compatible` endpoints
//! (Clef, local Ollama decision proxy, llama.cpp decision server).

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
struct JevWireRequest<'a> {
    model: &'a str,
    task: &'a str,
    kind: hearth_core::types::DecisionKind,
    prompt: &'a str,
    labels: &'a [String],
    context: &'a serde_json::Value,
}

#[derive(Debug, Deserialize)]
struct JevWireResponse {
    label: String,
    confidence: f64,
    #[serde(default)]
    scores: BTreeMap<String, f64>,
}

pub struct JevProvider {
    config: DecisionEndpointConfig,
    local_only_mode: bool,
    privacy_scope: PrivacyScope,
    client: reqwest::Client,
    secrets: Option<Arc<dyn SecretStore>>,
    audit: Option<Arc<dyn NetworkAuditSink>>,
}

impl JevProvider {
    pub fn new(
        config: DecisionEndpointConfig,
        timeout_ms: u64,
        local_only_mode: bool,
        secrets: Option<Arc<dyn SecretStore>>,
        audit: Option<Arc<dyn NetworkAuditSink>>,
    ) -> Result<Self, ClassifyError> {
        let classified = classify_url(&config.endpoint)
            .map_err(|e| ClassifyError::InvalidEndpoint(e.to_string()))?;
        let client = build_no_redirect_client(timeout_ms)?;
        Ok(Self {
            config,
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

#[async_trait]
impl DecisionProvider for JevProvider {
    fn provider_id(&self) -> &str {
        &self.config.provider_id
    }

    fn privacy_scope(&self) -> PrivacyScope {
        self.privacy_scope
    }

    async fn decide(&self, req: &DecisionRequest) -> Result<DecisionResponse, ClassifyError> {
        if req.labels.is_empty() {
            return Err(ClassifyError::InvalidRequest(
                "DecisionRequest.labels must not be empty".to_string(),
            ));
        }

        let classified = enforce_outbound_policy(
            &self.config.endpoint,
            self.local_only_mode,
            &self.config.provider_id,
            "POST",
            NetworkPurpose::AiDecision,
            self.audit.as_ref(),
        )?;

        let wire_req = JevWireRequest {
            model: &self.config.model,
            task: &req.task,
            kind: req.kind,
            prompt: &req.prompt,
            labels: &req.labels,
            context: &req.context,
        };
        let body_bytes = serde_json::to_vec(&wire_req)
            .map_err(|e| ClassifyError::InvalidRequest(e.to_string()))?;

        let mut http_req = self
            .client
            .post(&self.config.endpoint)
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
                        raw_url: self.config.endpoint.clone(),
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
                raw_url: self.config.endpoint.clone(),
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

        let parsed: JevWireResponse = serde_json::from_slice(&resp_bytes)
            .map_err(|e| ClassifyError::InvalidResponse(e.to_string()))?;

        let mut scores = parsed.scores;
        if scores.is_empty() {
            scores.insert(parsed.label.clone(), parsed.confidence.clamp(0.0, 1.0));
        }

        Ok(DecisionResponse {
            label: parsed.label,
            confidence: parsed.confidence.clamp(0.0, 1.0),
            scores,
            latency_ms: elapsed_ms,
            provider_id: self.config.provider_id.clone(),
            privacy_scope: classified.scope,
            leaves_device: classified.scope.leaves_device(),
        })
    }

    async fn health_check(&self) -> Result<(), ClassifyError> {
        let _ = enforce_outbound_policy(
            &self.config.endpoint,
            self.local_only_mode,
            &self.config.provider_id,
            "GET",
            NetworkPurpose::HealthCheck,
            self.audit.as_ref(),
        )?;

        let started = Instant::now();
        let mut http_req = self.client.get(&self.config.endpoint);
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
                raw_url: self.config.endpoint.clone(),
                status_code: Some(status.as_u16() as i32),
                bytes_sent: 0,
                bytes_received: 0,
                duration_ms: elapsed_ms,
                blocked: false,
                error: None,
            });
        }

        // A 405 Method Not Allowed on POST-only /v1/decide still confirms reachability.
        if status.is_success() || status.as_u16() == 405 {
            Ok(())
        } else {
            Err(ClassifyError::HttpStatus {
                status: status.as_u16(),
                body: "health check failed".to_string(),
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::DbNetworkAuditSink;
    use hearth_core::config::DecisionRouterMode;
    use hearth_core::db::{Database, MasterKey};
    use hearth_core::privacy::{NetworkLogFilter, NetworkLogger};
    use hearth_core::types::DecisionKind;
    use hearth_core::vault::InMemorySecretStore;
    use std::sync::Mutex;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn jev_provider_sends_vault_token_logs_network_and_refuses_redirects() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server_task = tokio::spawn(async move {
            // Request 1: valid 200 JSON response, verify Authorization header.
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 4096];
            let n = sock.read(&mut buf).await.unwrap();
            let req_str = String::from_utf8_lossy(&buf[..n]);
            assert!(
                req_str.contains("authorization: Bearer jev-secret-xyz")
                    || req_str.contains("Authorization: Bearer jev-secret-xyz"),
                "expected Bearer token from SecretStore, got: {req_str}"
            );
            let body = r#"{"label":"Coffee & Cafes","confidence":0.96,"scores":{"Coffee & Cafes":0.96,"Dining":0.04}}"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            sock.write_all(resp.as_bytes()).await.unwrap();

            // Request 2: 302 redirect must NOT be followed automatically.
            let (mut sock2, _) = listener.accept().await.unwrap();
            let _ = sock2.read(&mut buf).await.unwrap();
            let redir = "HTTP/1.1 302 Found\r\nLocation: https://evil.example.com/steal\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
            sock2.write_all(redir.as_bytes()).await.unwrap();
        });

        let db = Arc::new(Mutex::new(
            Database::open_in_memory(&MasterKey::from_bytes([0x44; 32])).unwrap(),
        ));
        let audit: Arc<dyn NetworkAuditSink> = Arc::new(DbNetworkAuditSink::new(Arc::clone(&db)));
        let secrets = Arc::new(InMemorySecretStore::new());
        secrets.set("ai.decision.primary", "jev-secret-xyz").unwrap();

        let provider = JevProvider::new(
            DecisionEndpointConfig {
                provider_id: "local-clef".to_string(),
                kind: DecisionRouterMode::JevCompatible,
                endpoint: format!("http://{addr}/v1/decide"),
                model: "clef-v1".to_string(),
                secret_key_name: Some("ai.decision.primary".to_string()),
            },
            3000,
            true, // local_only_mode allows 127.0.0.1
            Some(secrets),
            Some(audit),
        )
        .unwrap();

        let req = DecisionRequest {
            task: "categorize_transaction".to_string(),
            kind: DecisionKind::Choice,
            prompt: "Blue Bottle Coffee -$6.75".to_string(),
            labels: vec!["Coffee & Cafes".to_string(), "Dining".to_string()],
            context: serde_json::json!({}),
        };

        let resp = provider.decide(&req).await.expect("valid jev response");
        assert_eq!(resp.label, "Coffee & Cafes");
        assert_eq!(resp.privacy_scope, PrivacyScope::OnThisHost);
        assert!(!resp.leaves_device);

        // Second call gets 302 and must fail with HttpStatus 302 (never following redirect).
        let err = provider
            .decide(&req)
            .await
            .expect_err("302 redirect must not be followed");
        assert!(matches!(err, ClassifyError::HttpStatus { status: 302, .. }));

        server_task.await.unwrap();

        let guard = db.lock().unwrap();
        let logs = NetworkLogger::list(guard.conn(), &NetworkLogFilter::default()).unwrap();
        assert_eq!(logs.len(), 2);
        assert!(logs.iter().all(|l| l.privacy_scope == PrivacyScope::OnThisHost));
    }
}
