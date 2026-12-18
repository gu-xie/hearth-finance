//! Hearth Money Privacy Vault Agent (`hearth-vault`).

pub mod dispatch;
#[cfg(all(feature = "gui", any(target_os = "macos", target_os = "windows")))]
pub mod gui;
pub mod pairing;
pub mod protocol;
pub mod storage;
pub mod tunnel;
pub mod update;

#[cfg(test)]
mod tests {
    use super::dispatch::dispatch_tunnel_request;
    use super::protocol::{TunnelHttpRequestFrame, TunnelVerifiedUser};
    use base64::engine::general_purpose::STANDARD as BASE64;
    use base64::Engine;
    use hearth_core::config::HearthConfig;
    use hearth_core::db::{Database, MasterKey};
    use hearth_server::build_router;
    use hearth_server::state::AppState;
    use std::collections::BTreeMap;

    #[tokio::test]
    async fn tunnel_dispatch_upserts_verified_user_and_serves_api() {
        let key = MasterKey::from_bytes([0x55; 32]);
        let db = Database::open_in_memory(&key).expect("open in-memory db");
        let secret = "per-process-tunnel-secret-test".to_string();
        let state = AppState::new_for_vault_tunnel(db, &key, HearthConfig::default(), secret.clone())
            .expect("build state");
        let router = build_router(state);

        // Wrong tunnel secret is rejected with 401.
        let unauth_resp = dispatch_tunnel_request(
            router.clone(),
            "wrong-secret",
            TunnelHttpRequestFrame {
                kind: "http_request".to_string(),
                request_id: "req-1".to_string(),
                method: "GET".to_string(),
                path: "/api/v1/auth/me".to_string(),
                query: String::new(),
                headers: BTreeMap::new(),
                body_base64: String::new(),
                verified_user: TunnelVerifiedUser {
                    id: "user-alex".to_string(),
                    email: "alex@example.com".to_string(),
                    display_name: "Alex".to_string(),
                    role: "admin".to_string(),
                },
            },
        )
        .await;
        assert_eq!(unauth_resp.status, 401);

        // Valid tunnel secret upserts Alex, seeds default categories, and creates an account.
        let create_body = serde_json::json!({
            "name": "Checking",
            "institution_name": "Mercury",
            "account_type": "checking",
            "visibility": "shared",
            "current_balance_cents": 250000
        });
        let create_resp = dispatch_tunnel_request(
            router.clone(),
            &secret,
            TunnelHttpRequestFrame {
                kind: "http_request".to_string(),
                request_id: "req-2".to_string(),
                method: "POST".to_string(),
                path: "/api/v1/accounts".to_string(),
                query: String::new(),
                headers: BTreeMap::from([(
                    "content-type".to_string(),
                    "application/json".to_string(),
                )]),
                body_base64: BASE64.encode(create_body.to_string()),
                verified_user: TunnelVerifiedUser {
                    id: "user-alex".to_string(),
                    email: "alex@example.com".to_string(),
                    display_name: "Alex".to_string(),
                    role: "admin".to_string(),
                },
            },
        )
        .await;
        assert_eq!(create_resp.status, 200);

        // Spouse Sam can read the shared account over the same tunnel!
        let list_resp = dispatch_tunnel_request(
            router,
            &secret,
            TunnelHttpRequestFrame {
                kind: "http_request".to_string(),
                request_id: "req-3".to_string(),
                method: "GET".to_string(),
                path: "/api/v1/accounts".to_string(),
                query: String::new(),
                headers: BTreeMap::new(),
                body_base64: String::new(),
                verified_user: TunnelVerifiedUser {
                    id: "user-sam".to_string(),
                    email: "sam@example.com".to_string(),
                    display_name: "Sam".to_string(),
                    role: "member".to_string(),
                },
            },
        )
        .await;
        assert_eq!(list_resp.status, 200);
        let decoded = String::from_utf8(BASE64.decode(&list_resp.body_base64).unwrap()).unwrap();
        assert!(decoded.contains("Checking"));
        assert!(decoded.contains("Mercury"));
    }

    #[tokio::test]
    async fn remote_command_handler_reports_current_version_and_rejects_unknown_command() {
        let (events_tx, _rx) = tokio::sync::broadcast::channel(8);
        let handler = super::tunnel::build_remote_command_handler(events_tx, None, None);

        let resp = handler(super::protocol::TunnelVaultCommandFrame {
            kind: "vault_command".to_string(),
            request_id: "cmd-1".to_string(),
            command: "unknown_op".to_string(),
        })
        .await;

        assert_eq!(resp.kind, "vault_command_response");
        assert_eq!(resp.request_id, "cmd-1");
        assert!(!resp.ok);
        assert_eq!(resp.status, "unknown_command");
        assert_eq!(resp.current_version, super::update::current_version());
        assert!(resp.error.unwrap().contains("Unknown vault command"));
    }
}
