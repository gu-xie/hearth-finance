# Hearth Money — System Contracts

This document is the single source of truth for security invariants, SQLCipher schema, domain and wire types, AI decision/insights JSON contracts, and HTTP/SSE endpoints across all Rust crates and the React TypeScript SPA.

---

## 1. Security & Privacy Invariants (Hard Rules)

1. **Strict Read-Only Financial Guarantee**
   - No connector, AI provider, or API endpoint has payment, transfer, wire, or bank write-back capability.
   - All financial connections (`SimpleFIN`, `Teller BYO`, `Plaid BYO`) are read-only balance and transaction feeds.

2. **Zero Plaintext Secrets**
   - Bank credentials (SimpleFIN access URLs, Teller mTLS certificates/private keys/access tokens, Plaid `client_id`/`secret`/`access_token`) and BYO AI API keys live exclusively in the envelope-encrypted `secrets` table inside SQLCipher.
   - Each secret is encrypted with `XChaCha20-Poly1305` using a 32-byte subkey derived via `HKDF-SHA256` from the master key (`info = "hearth-money-vault-v1"`, with read-only fallback for legacy `v0.1.0` `"hearth-finance-vault-v1"` rows), with a fresh 24-byte random nonce per write and the secret key name bound as Additional Authenticated Data (AAD).
   - Key material and decrypted secrets are zeroized on drop via `zeroize`.
   - `config.toml` structs strictly use `#[serde(deny_unknown_fields)]` and reject secret fields (e.g., `api_key`, `password`, `token`, `secret`, `access_url`). Config may only reference a vault key name (e.g., `secret_key_name = "ai.insights.api_key"`).

3. **Zero Telemetry & Zero External Assets**
   - No analytics, crash reporting, external CDNs, tracking pixels, or external webfont requests.
   - Frontend uses 100% offline native system fonts and inline SVGs.
   - Server sends strict `Content-Security-Policy` disallowing external scripts, styles, and fonts.

4. **Network Transparency ("What Left My Server")**
   - Every outbound HTTP request (bank sync, AI decision, AI insights) is classified into a `PrivacyScope` (`on_this_host`, `on_your_network`, `external_host`) and recorded in `network_log`.
   - Query strings, fragments, and URL userinfo are stripped before persistence so tokens or credentials never leak into `network_log`.
   - Bank and AI HTTP clients disable automatic HTTP redirects.
   - When `privacy.local_only_mode = true`, any request targeting `external_host` is blocked before leaving the server and logged with `privacy_scope = "blocked"`.

5. **Human-in-the-Loop AI**
   - Deterministic rules always run before AI categorization.
   - AI never overrides `user_locked_category = true` and never silently saves rules.
   - Categorizations below `auto_apply_threshold` populate `ai_suggested_category_id` and route to the Triage Queue for explicit user confirmation.

6. **Multi-User Household Isolation**
   - Accounts have `visibility ∈ {"shared", "private"}`.
   - Every query scopes accounts and transactions by `visibility = 'shared' OR owner_user_id = current_user.id`.

---

## 2. Database & Encryption (`crates/core/migrations/0001_initial.sql`)

- Engine: **SQLCipher AES-256** (`rusqlite` with `bundled-sqlcipher-vendored-openssl`).
- Key derivation: `Argon2id` from user passphrase + 16-byte salt (or 64-char hex `HEARTH_MASTER_KEY`).
- Connection PRAGMAs:
  - `PRAGMA key = "x'<64-hex-chars>'";`
  - `PRAGMA foreign_keys = ON;`
  - `PRAGMA journal_mode = WAL;` (file-backed databases)
  - `PRAGMA busy_timeout = 5000;`
- Tables:
  - **Auth & Vault**: `users`, `sessions`, `vault_meta`, `secrets`
  - **Connections & Accounts**: `connections`, `accounts`, `account_balances`
  - **Ledger**: `categories`, `tags`, `transactions`, `transaction_tags`, `transactions_fts` (FTS5 virtual table with `AFTER INSERT`/`UPDATE`/`DELETE` triggers)
  - **Rules, Analytics & Reports**: `rules`, `category_baselines`, `recurring_series`, `saved_reports`
  - **Undo & Audit**: `op_log`, `network_log`, `schema_migrations`

---

## 3. Core Wire Types (Rust <-> TypeScript)

All monetary amounts are **signed 64-bit integer cents** (`i64` in Rust, `number` in TypeScript):
- Negative `amount_cents` = outflow / expense (e.g., `-4599` = `-$45.99`).
- Positive `amount_cents` = inflow / income / refund (e.g., `325000` = `+$3,250.00`).
- Dates use ISO-8601 `YYYY-MM-DD`; timestamps use RFC 3339 UTC (`YYYY-MM-DDTHH:MM:SSZ`).
- All enums serialize in `snake_case`.

| Enum | Values |
|---|---|
| `UserRole` | `admin`, `member` |
| `AccountVisibility` | `shared`, `private` |
| `AccountType` | `checking`, `savings`, `credit`, `investment`, `loan`, `mortgage`, `cash`, `other` |
| `ConnectorKind` | `simplefin`, `teller`, `plaid`, `manual`, `import` |
| `ConnectionStatus` | `healthy`, `needs_reauth`, `rate_limited`, `error`, `disconnected` |
| `PrivacyScope` | `on_this_host`, `on_your_network`, `external_host`, `blocked` |
| `NetworkPurpose` | `bank_sync`, `ai_decision`, `ai_insights`, `health_check` |
| `BaselineWindow` | `last_month`, `avg_3m`, `avg_6m`, `same_month_last_year` |
| `RecurringCadence` | `weekly`, `biweekly`, `monthly`, `quarterly`, `annual` |
| `RecurringStatus` | `active`, `paused`, `canceled`, `price_hike` |
| `DecisionKind` | `choice`, `score`, `yes_no` |

---

## 4. AI Decision Contract (`crates/classify`)

### `DecisionRequest`
```json
{
  "task": "categorize_transaction",
  "kind": "choice",
  "prompt": "Merchant: BLUE BOTTLE COFFEE | Raw: SQ *BLUE BOTTLE | Amount: -$6.75",
  "labels": ["Coffee & Cafes", "Dining", "Groceries", "Shopping"],
  "context": {
    "account_type": "credit",
    "amount_cents": -675
  }
}
```

### `DecisionResponse`
```json
{
  "label": "Coffee & Cafes",
  "confidence": 0.94,
  "scores": {
    "Coffee & Cafes": 0.94,
    "Dining": 0.04,
    "Groceries": 0.01,
    "Shopping": 0.01
  },
  "latency_ms": 14,
  "provider_id": "local-clef",
  "privacy_scope": "on_this_host",
  "leaves_device": false
}
```

---

## 5. Grounded Insights Contract (`crates/insights`)

### `QuerySpec` (Constrained Read-Only Query Plan)
Natural-language questions are translated into a validated `QuerySpec` executed safely by Rust against SQLCipher (never raw model-generated SQL):
```json
{
  "metric": "spend_by_category",
  "start_date": "2026-11-01",
  "end_date": "2026-11-30",
  "category_names": ["Dining"],
  "merchant_contains": null,
  "include_transfers": false,
  "limit": 20
}
```

### `InsightsAnswer`
```json
{
  "answer": "You spent $842.50 on Dining in November 2026 across 18 transactions.",
  "query_spec": { "...": "..." },
  "citations": [
    { "transaction_id": "tx-...", "merchant_name": "Osteria Mozza", "posted_date": "2026-11-14", "amount_cents": -14800 }
  ],
  "provider_id": "local-ollama",
  "privacy_scope": "on_this_host",
  "latency_ms": 310
}
```

---

## 6. HTTP & SSE API Surface (`crates/server`)

Base path: `/api/v1`

- **Auth & Household**:
  - `GET /auth/status` (setup required / vault locked / current user)
  - `POST /auth/setup` (first admin + master vault init)
  - `POST /auth/login`, `POST /auth/logout`
  - `GET /household/users`, `POST /household/users` (admin)
- **Accounts & Net Worth**:
  - `GET /accounts`, `POST /accounts`, `PATCH /accounts/:id`, `DELETE /accounts/:id`
  - `GET /accounts/net-worth?months=12`
- **Transactions & Triage**:
  - `GET /transactions` (paginated, FTS5 + structured search: `amount:>50 category:dining is:unreviewed`)
  - `POST /transactions`, `PATCH /transactions/:id`, `DELETE /transactions/:id`
  - `POST /transactions/:id/split`, `POST /transactions/bulk`
  - `POST /undo` (reverts last `op_log` entry for current user)
- **Categories & Tags**:
  - `GET /categories`, `POST /categories`, `PATCH /categories/:id`
  - `GET /tags`, `POST /tags`
- **Connectors & Import**:
  - `GET /connections`, `POST /connections`, `DELETE /connections/:id`
  - `POST /connections/:id/sync`, `POST /connections/sync-all`, `GET /connections/:id/health`
  - `GET /connections/sync-settings`, `PATCH /connections/sync-settings`
  - `POST /connections/simplefin/claim` (claims single-use base64 setup token inside the vault)
  - `GET /connections/plaid/config`, `PUT /connections/plaid/config` (shared BYO Plaid keys stored in SQLCipher)
  - `POST /connections/plaid/link-token` (new BYO item or update-mode re-auth via `connection_id` for BYO/Managed)
  - `POST /connections/plaid/exchange` (BYO `public_token` exchange straight into SQLCipher)
  - `POST /import/preview`, `POST /import/commit` (CSV, OFX/QFX, QIF, Monarch Money)
- **Rules**:
  - `GET /rules`, `POST /rules`, `PATCH /rules/:id`, `DELETE /rules/:id`
  - `POST /rules/dry-run`, `POST /rules/apply`
- **Analytics & Spend Pulse**:
  - `GET /spend-pulse?month=YYYY-MM&baseline=avg_6m&pace_adjusted=true`
  - `GET /analytics/cash-flow?month=YYYY-MM`
  - `GET /recurring`, `POST /recurring/detect`
  - `GET /reports`, `POST /reports`, `DELETE /reports/:id`
- **AI Decision & Insights**:
  - `GET /ai/status`, `POST /ai/test-decision`
  - `POST /ai/ask`, `POST /ai/draft-rule`
- **Privacy & Demo**:
  - `GET /privacy/network-log`, `PATCH /privacy/local-only`
  - `GET /export/json`, `GET /export/csv`
  - `GET /events` (SSE stream for sync progress & triage updates)
  - `POST /demo/reset`, `POST /demo/switch-user` (only enabled when `demo_mode = true`)
