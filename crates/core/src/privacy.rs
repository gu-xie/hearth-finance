//! Outbound URL privacy classification and "What Left My Server" network audit logger.

use crate::types::{NetworkLogEntry, NetworkPurpose, PrivacyScope};
use chrono::Utc;
use rusqlite::Connection;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use thiserror::Error;
use url::Url;
use uuid::Uuid;

#[derive(Debug, Error)]
pub enum PrivacyError {
    #[error("invalid URL: {0}")]
    InvalidUrl(#[from] url::ParseError),
    #[error("URL is missing a host")]
    MissingHost,
    #[error("outbound request to external host '{host}' blocked by local_only_mode")]
    BlockedByLocalOnly { host: String },
    #[error("database error: {0}")]
    Database(#[from] rusqlite::Error),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UrlClassification {
    pub host: String,
    pub sanitized_path: String,
    pub scope: PrivacyScope,
}

/// Strips URL userinfo, query strings, and fragments so secrets/tokens never enter logs.
pub fn sanitize_url_path(raw_url: &str) -> Result<(String, String), PrivacyError> {
    let parsed = Url::parse(raw_url)?;
    let host = parsed
        .host_str()
        .ok_or(PrivacyError::MissingHost)?
        .to_ascii_lowercase();
    let path = if parsed.path().is_empty() {
        "/".to_string()
    } else {
        parsed.path().to_string()
    };
    Ok((host, path))
}

/// Classifies an outbound URL into `on_this_host`, `on_your_network`, or `external_host`.
pub fn classify_url(raw_url: &str) -> Result<UrlClassification, PrivacyError> {
    let parsed = Url::parse(raw_url)?;
    let host_raw = parsed.host_str().ok_or(PrivacyError::MissingHost)?;
    let host = host_raw.to_ascii_lowercase();
    let sanitized_path = if parsed.path().is_empty() {
        "/".to_string()
    } else {
        parsed.path().to_string()
    };

    let scope = classify_host(&host);
    Ok(UrlClassification {
        host,
        sanitized_path,
        scope,
    })
}

/// Checks whether an outbound URL is permitted under `local_only_mode`.
pub fn check_outbound_allowed(
    raw_url: &str,
    local_only_mode: bool,
) -> Result<UrlClassification, PrivacyError> {
    let classified = classify_url(raw_url)?;
    if local_only_mode && classified.scope == PrivacyScope::ExternalHost {
        return Err(PrivacyError::BlockedByLocalOnly {
            host: classified.host,
        });
    }
    Ok(classified)
}

fn classify_host(host: &str) -> PrivacyScope {
    let trimmed = host.trim_matches(|c| c == '[' || c == ']');

    if trimmed == "localhost"
        || trimmed.ends_with(".localhost")
        || trimmed == "host.docker.internal"
    {
        return PrivacyScope::OnThisHost;
    }

    if let Ok(ip) = trimmed.parse::<IpAddr>() {
        return match ip {
            IpAddr::V4(v4) => classify_ipv4(v4),
            IpAddr::V6(v6) => classify_ipv6(v6),
        };
    }

    if trimmed.ends_with(".local")
        || trimmed.ends_with(".lan")
        || trimmed.ends_with(".home.arpa")
        || trimmed.ends_with(".ts.net")
        || !trimmed.contains('.')
    {
        return PrivacyScope::OnYourNetwork;
    }

    PrivacyScope::ExternalHost
}

fn classify_ipv4(ip: Ipv4Addr) -> PrivacyScope {
    let [a, b, _, _] = ip.octets();
    if ip.is_loopback() || ip.is_unspecified() {
        PrivacyScope::OnThisHost
    } else if ip.is_private()
        || ip.is_link_local()
        // Tailscale / CGNAT 100.64.0.0/10
        || (a == 100 && (64..=127).contains(&b))
    {
        PrivacyScope::OnYourNetwork
    } else {
        PrivacyScope::ExternalHost
    }
}

fn classify_ipv6(ip: Ipv6Addr) -> PrivacyScope {
    if ip.is_loopback() || ip.is_unspecified() {
        return PrivacyScope::OnThisHost;
    }
    if let Some(v4) = ip.to_ipv4_mapped() {
        return classify_ipv4(v4);
    }
    let seg0 = ip.segments()[0];
    // Unique local (fc00::/7) or link-local (fe80::/10)
    if (seg0 & 0xfe00) == 0xfc00 || (seg0 & 0xffc0) == 0xfe80 {
        PrivacyScope::OnYourNetwork
    } else {
        PrivacyScope::ExternalHost
    }
}

#[derive(Debug, Clone)]
pub struct RecordNetworkRequest {
    pub purpose: NetworkPurpose,
    pub provider_id: String,
    pub method: String,
    pub raw_url: String,
    pub status_code: Option<i32>,
    pub bytes_sent: i64,
    pub bytes_received: i64,
    pub duration_ms: i64,
    pub blocked: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct NetworkLogFilter {
    pub scope: Option<PrivacyScope>,
    pub purpose: Option<NetworkPurpose>,
    pub limit: Option<usize>,
}

/// Records and queries sanitized outbound network audit logs in SQLCipher.
pub struct NetworkLogger;

impl NetworkLogger {
    /// Sanitizes the URL (stripping query strings and credentials), classifies
    /// `PrivacyScope`, and inserts a row into `network_log`.
    pub fn record(
        conn: &Connection,
        req: RecordNetworkRequest,
    ) -> Result<NetworkLogEntry, PrivacyError> {
        let classified = classify_url(&req.raw_url)?;
        let scope = if req.blocked {
            PrivacyScope::Blocked
        } else {
            classified.scope
        };

        let entry = NetworkLogEntry {
            id: Uuid::new_v4().to_string(),
            purpose: req.purpose,
            provider_id: req.provider_id,
            method: req.method.to_ascii_uppercase(),
            host: classified.host,
            path: classified.sanitized_path,
            status_code: req.status_code,
            bytes_sent: req.bytes_sent,
            bytes_received: req.bytes_received,
            duration_ms: req.duration_ms,
            privacy_scope: scope,
            error: req.error,
            created_at: Utc::now().to_rfc3339(),
        };

        conn.execute(
            "INSERT INTO network_log (
                id, purpose, provider_id, method, host, path,
                status_code, bytes_sent, bytes_received, duration_ms,
                privacy_scope, error, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            rusqlite::params![
                entry.id,
                entry.purpose.as_str(),
                entry.provider_id,
                entry.method,
                entry.host,
                entry.path,
                entry.status_code,
                entry.bytes_sent,
                entry.bytes_received,
                entry.duration_ms,
                entry.privacy_scope.as_str(),
                entry.error,
                entry.created_at,
            ],
        )?;

        Ok(entry)
    }

    pub fn list(
        conn: &Connection,
        filter: &NetworkLogFilter,
    ) -> Result<Vec<NetworkLogEntry>, PrivacyError> {
        let limit = filter.limit.unwrap_or(100).min(1000) as i64;
        let scope_str = filter.scope.map(|s| s.as_str().to_string());
        let purpose_str = filter.purpose.map(|p| p.as_str().to_string());

        let mut stmt = conn.prepare(
            "SELECT id, purpose, provider_id, method, host, path,
                    status_code, bytes_sent, bytes_received, duration_ms,
                    privacy_scope, error, created_at
             FROM network_log
             WHERE (?1 IS NULL OR privacy_scope = ?1)
               AND (?2 IS NULL OR purpose = ?2)
             ORDER BY created_at DESC
             LIMIT ?3",
        )?;

        let rows = stmt
            .query_map(rusqlite::params![scope_str, purpose_str, limit], |r| {
                let purpose_raw: String = r.get(1)?;
                let scope_raw: String = r.get(10)?;
                Ok(NetworkLogEntry {
                    id: r.get(0)?,
                    purpose: NetworkPurpose::from_db_str(&purpose_raw)
                        .unwrap_or(NetworkPurpose::HealthCheck),
                    provider_id: r.get(2)?,
                    method: r.get(3)?,
                    host: r.get(4)?,
                    path: r.get(5)?,
                    status_code: r.get(6)?,
                    bytes_sent: r.get(7)?,
                    bytes_received: r.get(8)?,
                    duration_ms: r.get(9)?,
                    privacy_scope: PrivacyScope::from_db_str(&scope_raw)
                        .unwrap_or(PrivacyScope::ExternalHost),
                    error: r.get(11)?,
                    created_at: r.get(12)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;

        Ok(rows)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{Database, MasterKey};

    #[test]
    fn classifies_local_lan_tailscale_and_external_urls() {
        assert_eq!(
            classify_url("http://127.0.0.1:11434/v1/chat/completions")
                .unwrap()
                .scope,
            PrivacyScope::OnThisHost
        );
        assert_eq!(
            classify_url("http://localhost:8787/v1/decide")
                .unwrap()
                .scope,
            PrivacyScope::OnThisHost
        );
        assert_eq!(
            classify_url("http://[::1]:11434/api/tags").unwrap().scope,
            PrivacyScope::OnThisHost
        );
        assert_eq!(
            classify_url("http://192.168.1.42:11434/v1").unwrap().scope,
            PrivacyScope::OnYourNetwork
        );
        assert_eq!(
            classify_url("http://100.80.12.5:8787/v1/decide")
                .unwrap()
                .scope,
            PrivacyScope::OnYourNetwork
        );
        assert_eq!(
            classify_url("http://mac-studio.tail1234.ts.net:11434/v1")
                .unwrap()
                .scope,
            PrivacyScope::OnYourNetwork
        );
        assert_eq!(
            classify_url("https://api.openai.com/v1/chat/completions")
                .unwrap()
                .scope,
            PrivacyScope::ExternalHost
        );
    }

    #[test]
    fn local_only_mode_blocks_external_hosts_only() {
        assert!(check_outbound_allowed("http://127.0.0.1:11434/v1", true).is_ok());
        assert!(check_outbound_allowed("http://10.0.0.5:8787/v1", true).is_ok());
        let err = check_outbound_allowed("https://api.openai.com/v1/chat", true)
            .expect_err("external host must be blocked in local_only_mode");
        assert!(matches!(err, PrivacyError::BlockedByLocalOnly { .. }));
    }

    #[test]
    fn network_logger_strips_query_and_userinfo_secrets() {
        let db = Database::open_in_memory(&MasterKey::from_bytes([0x22; 32])).unwrap();
        let entry = NetworkLogger::record(
            db.conn(),
            RecordNetworkRequest {
                purpose: NetworkPurpose::BankSync,
                provider_id: "simplefin-bridge".to_string(),
                method: "get".to_string(),
                raw_url: "https://user:secretpass@beta-bridge.simplefin.org/simplefin/accounts?start-date=1700000000&token=LEAKME".to_string(),
                status_code: Some(200),
                bytes_sent: 0,
                bytes_received: 18420,
                duration_ms: 412,
                blocked: false,
                error: None,
            },
        )
        .unwrap();

        assert_eq!(entry.host, "beta-bridge.simplefin.org");
        assert_eq!(entry.path, "/simplefin/accounts");
        assert_eq!(entry.privacy_scope, PrivacyScope::ExternalHost);
        assert!(!entry.path.contains("LEAKME"));
        assert!(!entry.host.contains("secretpass"));

        let listed = NetworkLogger::list(db.conn(), &NetworkLogFilter::default()).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].path, "/simplefin/accounts");
    }
}
