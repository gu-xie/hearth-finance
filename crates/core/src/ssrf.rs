//! SSRF protection for tenant-supplied outbound URLs (e.g. Cloud Vault BYO AI endpoints).
//!
//! Self-hosted mode explicitly permits `localhost`, `host.docker.internal`, and LAN hosts.
//! SaaS Cloud Vault mode MUST run every user-supplied URL through this guard so tenants
//! cannot probe internal infrastructure or cloud metadata services (`169.254.169.254`).

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use thiserror::Error;
use url::Url;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum SsrfError {
    #[error("invalid URL: {0}")]
    InvalidUrl(String),
    #[error("only https:// URLs are permitted in SaaS mode")]
    HttpsRequired,
    #[error("URLs with embedded username/password are not permitted")]
    CredentialsForbidden,
    #[error("URL must include a hostname")]
    MissingHost,
    #[error("hostname '{0}' is blocked by SSRF protection")]
    BlockedHost(String),
    #[error("IP address '{0}' is in a private or reserved range")]
    BlockedIp(IpAddr),
}

pub fn is_blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_blocked_ipv4(v4),
        IpAddr::V6(v6) => is_blocked_ipv6(v6),
    }
}

fn is_blocked_ipv4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_documentation()
        || ip.is_unspecified()
        || ip.is_multicast()
        // RFC 6598 CGNAT (100.64.0.0/10, also used by Tailscale)
        || (o[0] == 100 && (o[1] & 0b1100_0000) == 64)
        // Reserved 0.0.0.0/8 and 240.0.0.0/4
        || o[0] == 0
        || o[0] >= 240
}

fn is_blocked_ipv6(ip: Ipv6Addr) -> bool {
    if let Some(mapped) = ip.to_ipv4_mapped() {
        return is_blocked_ipv4(mapped);
    }
    let seg0 = ip.segments()[0];
    ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        // Unique Local Addresses (fc00::/7)
        || (seg0 & 0xfe00) == 0xfc00
        // Link-local unicast (fe80::/10)
        || (seg0 & 0xffc0) == 0xfe80
}

pub fn validate_saas_outbound_url(raw: &str) -> Result<Url, SsrfError> {
    let trimmed = raw.trim();
    let parsed = Url::parse(trimmed).map_err(|e| SsrfError::InvalidUrl(e.to_string()))?;

    if parsed.scheme() != "https" {
        return Err(SsrfError::HttpsRequired);
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(SsrfError::CredentialsForbidden);
    }

    let host = parsed
        .host_str()
        .ok_or(SsrfError::MissingHost)?
        .trim_end_matches('.')
        .to_ascii_lowercase();

    if host == "localhost"
        || host == "host.docker.internal"
        || host == "metadata.google.internal"
        || host == "metadata"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
        || host.ends_with(".ts.net")
    {
        return Err(SsrfError::BlockedHost(host));
    }

    let ip_candidate = host.trim_start_matches('[').trim_end_matches(']');
    if let Ok(ip) = ip_candidate.parse::<IpAddr>() {
        if is_blocked_ip(ip) {
            return Err(SsrfError::BlockedIp(ip));
        }
    }

    Ok(parsed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_public_https_and_blocks_internal_targets() {
        assert!(validate_saas_outbound_url("https://api.openai.com/v1/chat/completions").is_ok());
        assert!(validate_saas_outbound_url("https://openrouter.ai/api/v1").is_ok());

        for bad in [
            "http://api.openai.com/v1",
            "https://user:pass@api.openai.com/v1",
            "https://localhost:11434/v1",
            "https://host.docker.internal:11434/v1",
            "https://metadata.google.internal/computeMetadata/v1",
            "https://my-box.tailnet.ts.net/v1",
            "https://127.0.0.1:8080",
            "https://10.0.0.5/v1",
            "https://172.16.0.10/v1",
            "https://192.168.1.1/v1",
            "https://169.254.169.254/latest/meta-data/",
            "https://100.64.0.1/v1",
            "https://[::1]/v1",
            "https://[fc00::1]/v1",
            "https://[fe80::1]/v1",
            "https://[::ffff:127.0.0.1]/v1",
        ] {
            assert!(
                validate_saas_outbound_url(bad).is_err(),
                "expected SSRF guard to block {bad}"
            );
        }
    }
}
