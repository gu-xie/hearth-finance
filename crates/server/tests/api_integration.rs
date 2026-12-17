//! Comprehensive Axum integration tests for Hearth Finance (`hearth-server`).

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use hearth_connectors::monarch::SAMPLE_MONARCH_TRANSACTIONS_CSV;
use hearth_core::demo::{DEMO_ALEX_ID, DEMO_SAM_ID};
use hearth_core::vault::SecretStore;
use hearth_server::build_router;
use hearth_server::state::AppState;
use serde_json::{json, Value};
use tower::ServiceExt;

async fn send_json(
    app: &axum::Router,
    method: Method,
    uri: &str,
    cookie: Option<&str>,
    body: Option<Value>,
) -> (StatusCode, axum::http::HeaderMap, Value) {
    let mut builder = Request::builder().method(method).uri(uri);
    if let Some(c) = cookie {
        builder = builder.header(header::COOKIE, c);
    }
    let req = if let Some(b) = body {
        builder
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(b.to_string()))
            .unwrap()
    } else {
        builder.body(Body::empty()).unwrap()
    };

    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let headers = resp.headers().clone();
    let bytes = axum::body::to_bytes(resp.into_body(), 10 * 1024 * 1024)
        .await
        .unwrap();
    let json_val = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap_or_else(|_| {
            Value::String(String::from_utf8_lossy(&bytes).to_string())
        })
    };
    (status, headers, json_val)
}

fn extract_session_cookie(headers: &axum::http::HeaderMap) -> String {
    let set_cookie = headers
        .get(header::SET_COOKIE)
        .expect("expected Set-Cookie header")
        .to_str()
        .unwrap();
    assert!(set_cookie.contains("HttpOnly"), "cookie must be HttpOnly");
    assert!(
        set_cookie.contains("SameSite=Strict"),
        "cookie must be SameSite=Strict"
    );
    set_cookie.split(';').next().unwrap().to_string()
}

#[tokio::test]
async fn multi_user_auth_and_shared_vs_private_isolation() {
    let state = AppState::new_in_memory_fresh().unwrap();
    let app = build_router(state);

    // 1. Fresh instance requires setup and blocks unauthenticated requests.
    let (status, headers, body) = send_json(&app, Method::GET, "/api/v1/auth/status", None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["setup_required"], true);
    assert_eq!(body["demo_mode"], false);
    // Verify strict security headers on every response.
    assert!(headers.get(header::CONTENT_SECURITY_POLICY).is_some());
    assert_eq!(
        headers.get(header::X_CONTENT_TYPE_OPTIONS).unwrap(),
        "nosniff"
    );
    assert_eq!(headers.get(header::X_FRAME_OPTIONS).unwrap(), "DENY");

    let (status, _, _) = send_json(&app, Method::GET, "/api/v1/accounts", None, None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // 2. Setup first admin user.
    let (status, headers, admin_user) = send_json(
        &app,
        Method::POST,
        "/api/v1/auth/setup",
        None,
        Some(json!({
            "email": "alex@hearth.local",
            "display_name": "Alex",
            "password": "correct-horse-battery"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(admin_user["role"], "admin");
    let alex_cookie = extract_session_cookie(&headers);

    // Duplicate setup is rejected with 409 Conflict.
    let (status, _, _) = send_json(
        &app,
        Method::POST,
        "/api/v1/auth/setup",
        None,
        Some(json!({
            "email": "hacker@evil.com",
            "display_name": "Hacker",
            "password": "password123"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);

    // 3. Admin adds a second household member (Sam).
    let (status, _, sam_user) = send_json(
        &app,
        Method::POST,
        "/api/v1/household/users",
        Some(&alex_cookie),
        Some(json!({
            "email": "sam@hearth.local",
            "display_name": "Sam",
            "role": "member",
            "password": "sam-secret-password"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(sam_user["role"], "member");

    // 4. Alex creates one shared account and one private account, plus transactions on each.
    let (status, _, shared_acct) = send_json(
        &app,
        Method::POST,
        "/api/v1/accounts",
        Some(&alex_cookie),
        Some(json!({
            "name": "Joint Checking",
            "institution_name": "Chase",
            "account_type": "checking",
            "visibility": "shared",
            "current_balance_cents": 500000
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let shared_acct_id = shared_acct["id"].as_str().unwrap().to_string();

    let (status, _, private_acct) = send_json(
        &app,
        Method::POST,
        "/api/v1/accounts",
        Some(&alex_cookie),
        Some(json!({
            "name": "Alex Secret Card",
            "institution_name": "Amex",
            "account_type": "credit",
            "visibility": "private",
            "current_balance_cents": -12500
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let private_acct_id = private_acct["id"].as_str().unwrap().to_string();

    let (status, _, shared_tx) = send_json(
        &app,
        Method::POST,
        "/api/v1/transactions",
        Some(&alex_cookie),
        Some(json!({
            "account_id": shared_acct_id,
            "posted_date": "2026-12-10",
            "amount_cents": -4500,
            "merchant_name": "Trader Joe's"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, _, private_tx) = send_json(
        &app,
        Method::POST,
        "/api/v1/transactions",
        Some(&alex_cookie),
        Some(json!({
            "account_id": private_acct_id,
            "posted_date": "2026-12-11",
            "amount_cents": -9900,
            "merchant_name": "Surprise Gift Shop"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let private_tx_id = private_tx["id"].as_str().unwrap().to_string();

    // 5. Sam logs in (wrong password fails, right password succeeds).
    let (status, _, _) = send_json(
        &app,
        Method::POST,
        "/api/v1/auth/login",
        None,
        Some(json!({ "email": "sam@hearth.local", "password": "wrong-password" })),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    let (status, headers, _) = send_json(
        &app,
        Method::POST,
        "/api/v1/auth/login",
        None,
        Some(json!({ "email": "sam@hearth.local", "password": "sam-secret-password" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let sam_cookie = extract_session_cookie(&headers);

    // 6. Sam sees ONLY shared account & transaction, NOT Alex's private account/tx.
    let (status, _, sam_accts) =
        send_json(&app, Method::GET, "/api/v1/accounts", Some(&sam_cookie), None).await;
    assert_eq!(status, StatusCode::OK);
    let sam_accts_arr = sam_accts.as_array().unwrap();
    assert_eq!(sam_accts_arr.len(), 1);
    assert_eq!(sam_accts_arr[0]["id"], shared_acct_id);

    let (status, _, sam_txs) =
        send_json(&app, Method::GET, "/api/v1/transactions", Some(&sam_cookie), None).await;
    assert_eq!(status, StatusCode::OK);
    let sam_txs_arr = sam_txs.as_array().unwrap();
    assert_eq!(sam_txs_arr.len(), 1);
    assert_eq!(sam_txs_arr[0]["id"], shared_tx["id"]);

    // Sam cannot access Alex's private transaction directly.
    let (status, _, _) = send_json(
        &app,
        Method::PATCH,
        &format!("/api/v1/transactions/{private_tx_id}"),
        Some(&sam_cookie),
        Some(json!({ "notes": "snooping" })),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // Sam (non-admin) cannot add household users.
    let (status, _, _) = send_json(
        &app,
        Method::POST,
        "/api/v1/household/users",
        Some(&sam_cookie),
        Some(json!({
            "email": "third@hearth.local",
            "display_name": "Third",
            "role": "member"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Logout invalidates session cookie.
    let (status, _, _) =
        send_json(&app, Method::POST, "/api/v1/auth/logout", Some(&sam_cookie), None).await;
    assert_eq!(status, StatusCode::OK);
    let (status, _, _) =
        send_json(&app, Method::GET, "/api/v1/auth/me", Some(&sam_cookie), None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn demo_mode_triage_splits_undo_search_and_user_switching() {
    let state = AppState::new_in_memory_demo().unwrap();
    let app = build_router(state);

    // Seamless auto-session as Alex in demo mode (no cookie required).
    let (status, _, auth) = send_json(&app, Method::GET, "/api/v1/auth/status", None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(auth["demo_mode"], true);
    assert_eq!(auth["setup_required"], false);
    assert_eq!(auth["current_user"]["id"], DEMO_ALEX_ID);

    let (status, _, alex_accts) = send_json(&app, Method::GET, "/api/v1/accounts", None, None).await;
    assert_eq!(status, StatusCode::OK);
    let alex_acct_count = alex_accts.as_array().unwrap().len();
    assert!(alex_acct_count >= 5);

    // Switch demo user to Sam -> Alex's private account disappears.
    let (status, headers, sam) = send_json(
        &app,
        Method::POST,
        "/api/v1/demo/switch-user",
        None,
        Some(json!({ "user_id": DEMO_SAM_ID })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(sam["id"], DEMO_SAM_ID);
    let sam_cookie = extract_session_cookie(&headers);

    let (status, _, sam_accts) =
        send_json(&app, Method::GET, "/api/v1/accounts", Some(&sam_cookie), None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(sam_accts.as_array().unwrap().len() < alex_acct_count);

    // Switch back to Alex.
    let (status, headers, _) = send_json(
        &app,
        Method::POST,
        "/api/v1/demo/switch-user",
        None,
        Some(json!({ "user_id": DEMO_ALEX_ID })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let alex_cookie = extract_session_cookie(&headers);

    // Structured search: `is:unreviewed`
    let (status, _, unreviewed) = send_json(
        &app,
        Method::GET,
        "/api/v1/transactions?q=is:unreviewed",
        Some(&alex_cookie),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let unreviewed_arr = unreviewed.as_array().unwrap();
    assert!(!unreviewed_arr.is_empty());

    let target_tx = &unreviewed_arr[0];
    let tx_id = target_tx["id"].as_str().unwrap().to_string();
    let orig_merchant = target_tx["merchant_name"].as_str().unwrap().to_string();
    let orig_amount = target_tx["amount_cents"].as_i64().unwrap();

    // Triage update -> locks category, marks reviewed.
    let (status, _, updated) = send_json(
        &app,
        Method::PATCH,
        &format!("/api/v1/transactions/{tx_id}"),
        Some(&alex_cookie),
        Some(json!({
            "merchant_name": "Edited Merchant Name",
            "is_reviewed": true,
            "notes": "Triaged in test"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(updated["merchant_name"], "Edited Merchant Name");
    assert_eq!(updated["is_reviewed"], true);

    // Undo reverts the triage edit.
    let (status, _, undo_res) =
        send_json(&app, Method::POST, "/api/v1/undo", Some(&alex_cookie), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(undo_res["undone"], true);

    // Split validation rejects mismatched sum.
    let (status, _, _) = send_json(
        &app,
        Method::POST,
        &format!("/api/v1/transactions/{tx_id}/split"),
        Some(&alex_cookie),
        Some(json!({
            "splits": [
                { "amount_cents": orig_amount + 100, "category_id": null, "tag_ids": [] },
                { "amount_cents": -50, "category_id": null, "tag_ids": [] }
            ]
        })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Split with exact sum succeeds and undo restores parent.
    let part1 = orig_amount / 2;
    let part2 = orig_amount - part1;
    let (status, _, split_children) = send_json(
        &app,
        Method::POST,
        &format!("/api/v1/transactions/{tx_id}/split"),
        Some(&alex_cookie),
        Some(json!({
            "splits": [
                { "amount_cents": part1, "category_id": null, "merchant_name": "Split A", "tag_ids": [] },
                { "amount_cents": part2, "category_id": null, "merchant_name": "Split B", "tag_ids": [] }
            ]
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(split_children.as_array().unwrap().len(), 2);

    let (status, _, undo_split) =
        send_json(&app, Method::POST, "/api/v1/undo", Some(&alex_cookie), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(undo_split["undone"], true);

    // Verify original merchant name was preserved across edits + undo.
    let (status, _, txs_after) = send_json(
        &app,
        Method::GET,
        &format!("/api/v1/transactions?q={}", url::form_urlencoded::byte_serialize(orig_merchant.as_bytes()).collect::<String>()),
        Some(&alex_cookie),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(txs_after.as_array().unwrap().iter().any(|t| t["id"] == tx_id));
}

#[tokio::test]
async fn spend_pulse_rules_dry_run_import_ai_and_privacy_endpoints() {
    let state = AppState::new_in_memory_demo().unwrap();
    let vault = state.vault.clone();
    let app = build_router(state);

    // 1. Spend Pulse & Cash Flow & Recurring & Net Worth.
    let (status, _, sp) = send_json(
        &app,
        Method::GET,
        "/api/v1/spend-pulse?baseline=avg_6m&pace_adjusted=true",
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(sp["rows"].is_array());
    assert!(sp["drivers"].is_array());

    let (status, _, cf) =
        send_json(&app, Method::GET, "/api/v1/analytics/cash-flow", None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(cf["income_cents"].is_i64());

    let (status, _, nw) =
        send_json(&app, Method::GET, "/api/v1/accounts/net-worth?months=12", None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(!nw.as_array().unwrap().is_empty());

    let (status, _, rec) =
        send_json(&app, Method::POST, "/api/v1/recurring/detect", None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(rec.is_array());

    // 2. Rules dry-run.
    let (status, _, dry) = send_json(
        &app,
        Method::POST,
        "/api/v1/rules/dry-run",
        None,
        Some(json!({
            "conditions": { "merchant_contains": "Blue Bottle" },
            "actions": { "rename_merchant": "Blue Bottle Coffee Co." }
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(dry["matched_count"].is_u64());

    // 3. Connections store credentials strictly in EncryptedSqlVault (never in response).
    let (status, _, conn_resp) = send_json(
        &app,
        Method::POST,
        "/api/v1/connections",
        None,
        Some(json!({
            "connector_kind": "simplefin",
            "display_name": "My SimpleFIN",
            "credentials": {
                "access_url": "https://user:topsecret@bridge.simplefin.org/simplefin"
            }
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let conn_str = conn_resp.to_string();
    assert!(
        !conn_str.contains("topsecret"),
        "raw credentials must never appear in connection response"
    );
    let conn_id = conn_resp["id"].as_str().unwrap();
    let stored = vault
        .get(&format!("connector.{conn_id}.access_url"))
        .unwrap()
        .expect("secret must be stored in vault");
    assert_eq!(
        stored.as_str(),
        "https://user:topsecret@bridge.simplefin.org/simplefin"
    );

    // Sync all in demo mode runs mock connectors and logs to network_log.
    let (status, _, sync_res) =
        send_json(&app, Method::POST, "/api/v1/connections/sync-all", None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(sync_res["updated_accounts"].as_u64().unwrap() > 0);

    // Simulate flaky connection in demo mode.
    let (status, _, flaky) = send_json(
        &app,
        Method::POST,
        "/api/v1/demo/simulate-flaky",
        None,
        Some(json!({ "connection_id": conn_id, "mode": "needs_reauth" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(flaky["status"], "needs_reauth");

    // 4. Monarch import preview & commit (idempotent).
    let (status, _, preview) = send_json(
        &app,
        Method::POST,
        "/api/v1/import/preview",
        None,
        Some(json!({
            "content": SAMPLE_MONARCH_TRANSACTIONS_CSV,
            "format": "monarch_csv"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(preview["total_rows"].as_u64().unwrap() > 0);

    let (status, _, commit) = send_json(
        &app,
        Method::POST,
        "/api/v1/import/commit",
        None,
        Some(preview),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(commit["imported_count"].as_u64().unwrap() > 0);

    // Re-previewing the same Monarch CSV flags duplicates.
    let (status, _, preview2) = send_json(
        &app,
        Method::POST,
        "/api/v1/import/preview",
        None,
        Some(json!({
            "content": SAMPLE_MONARCH_TRANSACTIONS_CSV,
            "format": "monarch_csv"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(preview2["duplicate_rows"].as_u64().unwrap() > 0);

    // 5. AI Status, Test Decision, Grounded Q&A, Rule Drafter.
    let (status, _, ai_status) = send_json(&app, Method::GET, "/api/v1/ai/status", None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(ai_status["decision_profile"]["privacy_scope"], "on_this_host");

    let (status, _, dec) = send_json(
        &app,
        Method::POST,
        "/api/v1/ai/test-decision",
        None,
        Some(json!({
            "task": "categorize_transaction",
            "kind": "choice",
            "prompt": "Merchant: BLUE BOTTLE COFFEE | Amount: -$6.75",
            "labels": ["Coffee & Cafes", "Dining", "Groceries"]
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(dec["confidence"].as_f64().unwrap() > 0.0);

    let (status, _, qa) = send_json(
        &app,
        Method::POST,
        "/api/v1/ai/ask",
        None,
        Some(json!({ "question": "How much did we spend on Dining this month?" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(!qa["answer"].as_str().unwrap().is_empty());
    assert!(qa["query_spec"].is_object());

    let (status, _, drafted) = send_json(
        &app,
        Method::POST,
        "/api/v1/ai/draft-rule",
        None,
        Some(json!({ "prompt": "Categorize Blue Bottle as Coffee & Cafes" })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(drafted["rule"]["name"].is_string());
    assert!(drafted["dry_run"]["matched_count"].is_u64());

    // 6. Privacy network_log, local_only_mode toggle, and JSON/CSV export.
    let (status, _, logs) = send_json(
        &app,
        Method::GET,
        "/api/v1/privacy/network-log",
        None,
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(!logs.as_array().unwrap().is_empty());

    let (status, _, local_only) = send_json(
        &app,
        Method::PATCH,
        "/api/v1/privacy/local-only",
        None,
        Some(json!({ "local_only_mode": true })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(local_only["local_only_mode"], true);

    let (status, headers, _) =
        send_json(&app, Method::GET, "/api/v1/export/csv", None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(headers
        .get(header::CONTENT_TYPE)
        .unwrap()
        .to_str()
        .unwrap()
        .contains("text/csv"));

    // 7. Demo reset succeeds cleanly.
    let (status, _, reset) =
        send_json(&app, Method::POST, "/api/v1/demo/reset", None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(reset["ok"], true);
}
