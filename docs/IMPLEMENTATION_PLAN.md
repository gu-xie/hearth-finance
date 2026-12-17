# Hearth Finance — Implementation Plan

## Goal Description

Build **Hearth Finance**, a zero-subscription, self-hosted, privacy-first personal & household finance web application that replaces Monarch Money while directly fixing its core pain points:

1. **Zero subscription & zero cloud lock-in**: Self-hosted Rust + React single-container Docker app accessed from desktop and mobile browsers over LAN or Tailscale. All financial data stays encrypted at rest on user-owned hardware (`SQLCipher` AES-256 + envelope-encrypted credential vault).
2. **Resilient bank sync & bulletproof deduplication**: Full live-sync from day 1 behind a unified `FinanceConnector` trait supporting **SimpleFIN Bridge**, **Teller BYO**, **Plaid BYO**, and **CSV/OFX/QFX/QIF + Monarch Money migration imports** — with pending-to-posted reconciliation, connector-switching without history loss, and a transparent connection health dashboard.
3. **Deterministic rules + own AI inference & Decision Models**: Mirrors Hearth Mail's two-tier AI architecture:
   - **Ordered Deterministic Rules Engine** runs first (instant, predictable, dry-run previewable).
   - **`DecisionProvider` router** (`jev`, `jev_compatible` for Clef/Ollama/llama.cpp, `logprob`, `off`, `fallback`, `compare`) handles auto-categorization, merchant cleanup, duplicate/transfer confirmation, and anomaly/subscription-spike detection with confidence thresholds.
   - **`InsightsProvider`** (local Ollama/llama.cpp/vLLM or BYO OpenAI-compatible) powers grounded natural-language financial Q&A, custom report generation, and plain-English rule drafting.
4. **Instant, keyboard-first UX & privacy transparency**: Adopts Hearth Mail's smoked-graphite / frosted-glass design system (dark & light, zero external webfonts, `tabular-nums`, `J/K` triage inbox, `⌘K` command palette, `Z` undo, `P` privacy blur), multi-user household accounts (shared + private), and a full **"What Left My Server"** outbound network audit log (`network_log`) with `PrivacyScope` badges and `local_only_mode`.

---

## User Review Required

> [!IMPORTANT]
> **Security & Operational Invariants (Hard Rules)**
> 1. **Strict Read-Only Financial Guarantee**: No connector, AI provider, or API endpoint has payment, transfer, or bank write-back capability.
> 2. **Zero Plaintext Secrets**: Bank tokens (SimpleFIN access URLs, Teller mTLS certs/keys/tokens, Plaid `client_id`/`secret`/`access_token`) and AI API keys live exclusively in the envelope-encrypted `secrets` vault table (encrypted with `XChaCha20-Poly1305` using a subkey derived via HKDF from the master key, and zeroized in memory via `zeroize`). `config.toml` uses `#[serde(deny_unknown_fields)]` and never accepts secret values.
> 3. **Zero Telemetry & Zero External Assets**: No analytics, no crash reporting, no external CDNs or webfont requests.
> 4. **Network Transparency**: Every outbound HTTP request (bank sync, AI decision, AI insights) is recorded in `network_log` with `PrivacyScope` (`on_this_host`, `on_your_network`, `external_host`), without query-string secrets, and bank/AI HTTP clients disable automatic redirects.
> 5. **Human-in-the-Loop AI**: AI never silently saves rules or overrides user-locked edits; low-confidence categorizations route to the Triage Queue with per-label probabilities for one-key confirmation.

> [!NOTE]
> **Implementation Phasing & Verification Strategy**
> Because Hearth Finance is a full greenfield system (Rust workspace + 7 crates + Axum server + React 19 SPA + Docker packaging), we will build and verify it in **vertical, testable milestones** inside this repository:
> - **Phase 0 (Foundation, Design System & Contracts)**: Cargo workspace, `CONTRACTS.md`, `design/DESIGN_TOKENS.md` (implementing the approved [DESIGN_SYSTEM.md](./DESIGN_SYSTEM.md) mockups & tokens), SQLCipher schema & migrations, integer-cents domain types, Argon2id + envelope-encrypted `SecretStore`, `config.toml`, `network_log`, `HEARTH_DEMO_MODE=1` seed generator.
> - **Phase 1 (Auth, Household & Core Ledger API)**: Axum HTTP/JSON server, multi-user household auth (Argon2id + HttpOnly session cookies + RBAC/shared-vs-private scoping), accounts/net-worth, transactions CRUD + splits + FTS5 search + `op_log` undo.
> - **Phase 2 (Connectors, Deduplication & Monarch Importer)**: Unified `FinanceConnector` trait, SimpleFIN Bridge, Teller BYO (mTLS), Plaid BYO (`/transactions/sync`), CSV/OFX/QFX/QIF parser, Monarch Money migration importer, pending-to-posted reconciliation, sync scheduler & health dashboard.
> - **Phase 3 (Rules Engine, Spend Pulse Analytics, Decision Models & Generative Insights)**: Deterministic ordered rules engine with dry-run preview, **Spend Pulse** consumption & pace-adjusted MoM variance engine (with merchant-level variance drivers), `crates/classify` (`DecisionProvider` router: `jev`, `jev_compatible`, `logprob`, `off`, `fallback`, `compare`), `crates/insights` (grounded SQL-tool Q&A, custom report & rule drafting), recurring bill & anomaly detector.
> - **Phase 4 (Frontend SPA — Hearth Design System)**: React 19 + TypeScript + Vite SPA implementing the approved mockups in [DESIGN_SYSTEM.md](./DESIGN_SYSTEM.md): Dashboard & Net Worth + Sankey Cash Flow, Keyboard-First Triage Inbox, **Spend Pulse (Consumption & Variance)**, Accounts & Connection Health, Rules & AI Settings, Custom Reports, Recurring Calendar, Privacy & Network Log ("What Left My Server"), Monarch Import Wizard, and responsive mobile drawer layout.
> - **Phase 5 (Docker Packaging, E2E Verification & Walkthrough)**: Multi-stage `Dockerfile`, `docker-compose.yml`, full `cargo test`, `cargo clippy`, `pnpm typecheck`, `pnpm test`, `pnpm build`, live browser verification in demo mode, and `walkthrough.md`.

---

## System Architecture

```mermaid
flowchart TB
  subgraph Client["Browser (Desktop & Mobile over LAN / Tailscale)"]
    SPA["React 19 + TypeScript SPA<br/>Hearth Design Tokens · J/K Triage · Spend Pulse · ⌘K · Privacy Blur"]
  end

  subgraph Container["Docker Container (Single Rust Binary + Embedded Static Assets)"]
    Axum["crates/server (Axum HTTP/JSON + SSE)<br/>Session Auth · Household RBAC · CSP/CSRF"]
    Core["crates/core (hearth-core)<br/>SQLCipher AES-256 · FTS5 · Envelope Vault · op_log · network_log"]
    Rules["crates/rules<br/>Deterministic Rules · Spend Pulse Variance · Recurring · Deduplication"]
    Classify["crates/classify<br/>DecisionProvider (Jev / Clef / Ollama / logprob / Compare)"]
    Insights["crates/insights<br/>InsightsProvider (Grounded Q&A · Report & Rule Drafter)"]
    Conn["crates/connectors<br/>SimpleFIN · Teller BYO · Plaid BYO · CSV/OFX/QFX · Monarch"]
  end

  subgraph External["User-Controlled External Endpoints (All Logged in network_log)"]
    Banks["SimpleFIN Bridge / Teller API / Plaid API"]
    LocalAI["Local / LAN AI (Ollama / llama.cpp / Clef / Jev)"]
    CloudAI["Optional BYO Cloud AI (Blocked when local_only_mode = true)"]
  end

  SPA <-->|"HTTPS / Local HTTP (JSON + SSE)"| Axum
  Axum --> Core
  Axum --> Rules
  Axum --> Classify
  Axum --> Insights
  Axum --> Conn
  Conn -->|"Read-Only Sync"| Banks
  Classify -->|"DecisionRequest"| LocalAI
  Classify -.->|"Optional BYO"| CloudAI
  Insights -->|"OpenAI-compatible"| LocalAI
  Insights -.->|"Optional BYO"| CloudAI
```

---

## First-Class Mock Data, Showcase & Local Testing Architecture

Hearth Finance is designed so every workflow — bank sync, pending-to-posted reconciliation, multi-user household visibility, keyboard triage, Spend Pulse variance, AI Decision Models, Financial Q&A, Monarch CSV import, and **What Left My Server** — can be showcased and tested locally with **zero real bank accounts and zero external AI servers**:

1. **One-Command Full-Stack Demo (`HEARTH_DEMO_MODE=1` / `./scripts/demo.sh`)**:
   - Boots the real Rust + Axum + SQLCipher server with an ephemeral encrypted database, auto-unlocked vault, and deterministic 12-month household dataset (`Alex & Sam`, 6 shared/private accounts, ~600 transactions, 12 unreviewed triage items, recurring bills with a price hike, transfers, splits, and realistic Spend Pulse variance).
   - Exposes a subtle **Demo Bar** with 1-click **Switch User (Alex / Sam)**, **Simulate Bank Sync**, **Simulate Flaky Connection**, and **Reset Demo Data** (`POST /api/v1/demo/reset`).
2. **Mock Connectors (`crates/connectors/src/mock.rs`)**:
   - `MockSimpleFinConnector`, `MockTellerConnector`, and `MockPlaidConnector` implement the exact `FinanceConnector` trait.
   - Triggering **Sync All** runs the real `reconcile.rs` deduplication engine — adding new pending charges, promoting pending charges to posted (verifying user edits survive), and recording entries in `network_log`.
   - Ships bundled synthetic **Monarch Money `transactions.csv` & `balance-history.csv`** sample fixtures accessible via a 1-click **"Load Sample Monarch Export"** button in the Import Wizard.
3. **Mock Decision & Insights Providers (`crates/classify/src/mock.rs`, `crates/insights/src/mock.rs`)**:
   - `MockDecisionProvider` returns deterministic `DecisionResponse` payloads (top-3 label probabilities, realistic `12–18ms` latency, `on_this_host` scope) so Triage Inbox confidence chips, shadow-compare mode, and auto-categorization work immediately without Ollama/Clef.
   - `MockInsightsProvider` executes real local SQLCipher queries via `QuerySpec` and formats grounded natural-language answers and draft rules locally — while letting you switch to real Ollama/Clef/Jev/BYO endpoints anytime.
4. **Standalone Frontend Demo Adapter (`src/demo/demoApi.ts`)**:
   - Mirrors `hearth-mail`'s `demoFallback.ts`: running `pnpm dev` with `VITE_DEMO_MODE=1` serves a rich, stateful in-browser mock API so UI/UX and design-system changes can be previewed and tested in milliseconds even without running `cargo`.

---

## Proposed Changes

### Workspace & Documentation Foundation

#### [NEW] `Cargo.toml`
Root Rust workspace registering all crates and shared dependencies (`axum`, `tokio`, `rusqlite` with `bundled-sqlcipher-vendored-openssl` + `fts5`, `argon2`, `chacha20poly1305`, `hkdf`, `sha2`, `zeroize`, `reqwest` with `rustls-tls`, `serde`, `serde_json`, `toml`, `chrono`, `uuid`, `csv`, `thiserror`, `tracing`, `tower-http`).

#### [NEW] `LICENSE` & `CONTRACTS.md` & `design/DESIGN_TOKENS.md`
- `LICENSE`: AGPL-3.0-only (matching Hearth Mail).
- `CONTRACTS.md`: Single source of truth for security invariants, SQLCipher schema, Rust/TS wire types, `DecisionRequest`/`DecisionResponse` JSON contract, and API endpoints.
- `design/DESIGN_TOKENS.md`: Committed design system specification matching [DESIGN_SYSTEM.md](./DESIGN_SYSTEM.md) (smoked-graphite dark & crisp alabaster light tokens, 100% offline system fonts, `tabular-nums`, `PrivacyBadge` & Spend Pulse variance contracts, 44px chrome rhythm).

---

### Core Crate (`crates/core`)

#### [NEW] `crates/core/migrations/0001_initial.sql`
SQLCipher AES-256 database with `PRAGMA foreign_keys = ON` and `PRAGMA journal_mode = WAL`. Core tables:
- **Household & Auth**: `users(id, email, display_name, role, password_hash, created_at, updated_at)`, `sessions(id, user_id, token_hash, expires_at, created_at)`, `vault_meta(id, salt, verifier_hash, created_at)`, `secrets(key, nonce, ciphertext, updated_at)`.
- **Connections & Accounts**: `connections(id, owner_user_id, connector_kind, display_name, status, last_sync_at, last_error, cursor_json, config_json, created_at, updated_at)`, `accounts(id, connection_id, owner_user_id, visibility, external_id, name, mask, institution_name, account_type, account_subtype, currency, current_balance_cents, available_balance_cents, is_manual, is_hidden, created_at, updated_at)`, `account_balances(id, account_id, as_of_date, balance_cents, source)`.
- **Categories, Tags & Transactions**: `categories(id, group_name, name, icon, color, is_income, is_transfer, is_system, sort_order)`, `tags(id, name, color)`, `transactions(id, account_id, external_id, fingerprint, posted_date, authorized_date, amount_cents, currency, raw_name, merchant_name, category_id, notes, is_pending, is_reviewed, is_hidden, is_transfer, transfer_pair_id, parent_transaction_id, ai_confidence, ai_provider_id, ai_suggested_category_id, user_locked_category, created_at, updated_at)`, `transaction_tags(transaction_id, tag_id)`, `transactions_fts` (FTS5 virtual table indexing `merchant_name`, `raw_name`, `notes`).
- **Rules, Spend Pulse Preferences, Recurring & Reports**: `rules(id, name, priority, is_enabled, conditions_json, actions_json, stop_processing, created_at, updated_at)`, `category_baselines(category_id, default_baseline_window, optional_soft_cap_cents, excluded_from_pulse)`, `recurring_series(id, merchant_name, category_id, account_id, cadence, expected_amount_cents, last_amount_cents, next_expected_date, status, price_change_pct, created_at, updated_at)`, `saved_reports(id, owner_user_id, name, report_type, query_json, created_at, updated_at)`.
- **Undo & Audit**: `op_log(id, user_id, entity_type, entity_id, op_kind, before_json, after_json, undone_at, created_at)` and `network_log(id, purpose, provider_id, method, host, path, status_code, bytes_sent, bytes_received, duration_ms, privacy_scope, error, created_at)`.

#### [NEW] `crates/core/src/{lib.rs, db.rs, vault.rs, config.rs, types.rs, privacy.rs, demo.rs}`
- `db.rs`: SQLCipher initialization, key derivation (`Argon2id` or `HEARTH_MASTER_KEY`), migration runner, FTS5 sync triggers.
- `vault.rs`: `SecretStore` trait with `EncryptedSqlVault` (`XChaCha20-Poly1305` + HKDF subkey + `zeroize`) and `InMemorySecretStore` for unit tests.
- `config.rs`: `HearthConfig` loaded from `config.toml` with `#[serde(deny_unknown_fields)]` (AI provider configs, `local_only_mode`, sync schedule, demo mode, household settings).
- `privacy.rs`: URL classification into `PrivacyScope` (`on_this_host`, `on_your_network`, `external_host`) and `NetworkLogger` that strips query strings/credentials before persisting to `network_log`.
- `demo.rs`: Deterministic `HEARTH_DEMO_MODE=1` generator seeding 2 household users (Alex & Sam), 6 accounts (shared checking, joint credit card, high-yield savings, mortgage, private personal card, brokerage), 12 months of realistic transactions (~600 rows including pending items, transfers, splits, duplicates to resolve, recurring bills with a price hike, and realistic seasonal/dining variance for Spend Pulse), rules, and balance history.

---

### Connectors & Reconciliation Crate (`crates/connectors`)

#### [NEW] `crates/connectors/src/{lib.rs, simplefin.rs, teller.rs, plaid.rs, import.rs, monarch.rs, reconcile.rs}`
- **`FinanceConnector` trait**: `kind()`, `health_check()`, `sync_accounts()`, `sync_transactions(cursor)` — strictly read-only, routes all HTTP calls through `NetworkLogger` with redirects disabled.
- **`simplefin.rs`**: Claims SimpleFIN setup token -> stores access URL in `SecretStore` -> fetches `/accounts` with `start-date` window and maps accounts, balances, and transactions.
- **`teller.rs`**: Supports user-provided Teller mTLS certificate + private key + enrollment access token (stored in `SecretStore`), fetches `/accounts`, `/accounts/:id/balances`, and `/accounts/:id/transactions`.
- **`plaid.rs`**: Supports user-provided Plaid `client_id`, `secret`, environment (`sandbox`/`development`/`production`), Link token creation, public-token exchange, and cursor-based `/transactions/sync`.
- **`import.rs`**: Streaming parsers for **CSV** (with preset column profiles for Chase, Amex, BofA, Capital One, Generic), **OFX/QFX** (SGML & XML v1/v2), and **QIF**.
- **`monarch.rs`**: Dedicated **Monarch Money Migration Importer** handling Monarch's `transactions.csv` (Date, Merchant, Category, Account, Original Statement, Notes, Amount, Tags) and `balance-history.csv`, automatically creating missing categories/tags/accounts without duplicating existing data.
- **`reconcile.rs`**: Multi-stage deduplication & reconciliation:
  1. Exact `(account_id, external_id)` match (updates pending -> posted in place).
  2. Pending-to-posted fuzzy match (same account, `is_pending = true`, date within ±5 days, amount exact or within tip tolerance, normalized merchant similarity -> promotes pending row to posted while preserving user category, notes, tags, and splits).
  3. Cross-connector / CSV-overlap fingerprint match (`(account_id, posted_date, amount_cents, normalized_merchant)`) so switching from Plaid to SimpleFIN or importing historical CSVs creates zero duplicates.

---

### Rules, Spend Pulse Analytics, Recurring & Anomaly Crate (`crates/rules`)

#### [NEW] `crates/rules/src/{lib.rs, engine.rs, spend_pulse.rs, recurring.rs, transfers.rs}`
- **`engine.rs`**: Ordered deterministic rule evaluator (`merchant_contains`, `merchant_regex`, `raw_name_contains`, `amount_min_cents`, `amount_max_cents`, `account_ids`, `direction`) -> actions (`set_category`, `rename_merchant`, `add_tags`, `set_hidden`, `mark_reviewed`, `split_percentages`). Includes `dry_run()` returning exact matched transaction count and before/after diffs before applying.
- **`spend_pulse.rs`**: Data-centric consumption & variance analytics (replacing traditional planned budgets):
  - Computes per-category rolling baselines (`last_month`, `avg_3m`, `avg_6m`, `same_month_last_year`) and 6-month sparkline series purely from categorized actuals.
  - **Pace Adjustment**: Compares MTD spend through day $D$ against historical spend through day $D$ of baseline months, plus projected month-end total.
  - **Variance Drivers**: Identifies top merchant-level contributors explaining why a category is up or down (e.g., visit count delta `14 visits vs 9 avg` or subscription price increase).
- **`transfers.rs`**: Detects internal transfer pairs across accounts (opposite `amount_cents`, date within ±3 days, checking/credit/savings heuristics) and links `transfer_pair_id` so transfers never inflate income/expense charts.
- **`recurring.rs`**: Clusters transactions by normalized merchant + cadence (weekly, biweekly, monthly, quarterly, annual), predicts `next_expected_date`, and flags price increases (`price_change_pct > 0`).

---

### AI Decision & Insights Crates (`crates/classify` & `crates/insights`)

#### [NEW] `crates/classify/src/{lib.rs, types.rs, jev.rs, logprob.rs, router.rs, tasks.rs}`
Directly aligned with Hearth Mail's `crates/classify`:
- **`DecisionProvider` trait** with `DecisionRequest` (`choice`, `score`, `yes_no`) and `DecisionResponse` (`label`, `confidence`, `scores`, `latency_ms`, `leaves_device`).
- **Providers**: `JevProvider` (`jev` / `jev_compatible` for Clef, Ollama, llama.cpp), `LogprobProvider` (OpenAI-compatible logprobs), `OffProvider`, plus `FallbackRouter` and `CompareRouter` (runs primary + shadow model and logs agreement metrics).
- **Finance Decision Tasks (`tasks.rs`)**:
  - `categorize_transaction`: Runs only when no deterministic rule matched and `user_locked_category == false`. Auto-applies when `confidence >= threshold`, else populates `ai_suggested_category_id` for Triage Inbox review.
  - `confirm_duplicate_or_transfer`: `yes_no` check on borderline fuzzy matches.
  - `score_anomaly`: `score` / `yes_no` check flagging unusual spend or potential double-charges.
- Enforces `local_only_mode` (blocks any `external_host` endpoint) and logs every call to `network_log`.

#### [NEW] `crates/insights/src/{lib.rs, provider.rs, qa.rs, rule_drafter.rs}`
- **`InsightsProvider`**: OpenAI-compatible client (supports local Ollama `http://localhost:11434/v1`, llama.cpp, vLLM, or BYO cloud API key from `SecretStore`).
- **`qa.rs`**: Grounded financial Q&A — translates natural-language questions into a constrained, read-only structured query plan (`QuerySpec` executed safely by Rust against SQLCipher), then summarizes the exact returned numbers with citations to matching transactions/categories.
- **`rule_drafter.rs`**: Converts plain-English rule descriptions into validated `Rule` JSON + dry-run match preview; never auto-saves without explicit user confirmation.

---

### Backend Server (`crates/server`)

#### [NEW] `crates/server/src/{main.rs, state.rs, auth.rs, routes/*}`
- Axum HTTP server serving `/api/v1/*`, `/api/v1/events` (SSE live sync & triage updates), and embedded/static frontend assets from `dist/`.
- **Security middleware**: `HttpOnly`, `SameSite=Strict`, `Secure` (when HTTPS/proxy) session cookies, CSRF origin check, strict `Content-Security-Policy` (no external scripts/fonts), Argon2id password verification, and household visibility filtering (`visibility = 'shared' OR owner_user_id = current_user`).
- **API Modules**:
  - `auth.rs`: Setup wizard (first household admin + master vault unlock), login/logout, household member invite/management.
  - `accounts.rs`: Accounts CRUD, visibility toggle, manual balance update, net worth time-series, connection health & sync trigger.
  - `transactions.rs`: Fast paginated + FTS5/structured search (`amount:>50 category:groceries is:unreviewed`), triage actions (review, categorize, rename, tag, split, bulk edit), `POST /undo` via `op_log`.
  - `connectors.rs`: Configure SimpleFIN/Teller/Plaid (saving secrets straight into `SecretStore`), trigger sync, upload CSV/OFX/QFX/Monarch files with preview & commit.
  - `rules.rs`: Rules CRUD, reorder, dry-run preview, retroactive apply.
  - `analytics.rs`: **Spend Pulse** (`GET /spend-pulse?month=...&baseline=avg_6m&pace_adjusted=true`), Cash Flow & Sankey aggregation, custom reports CRUD & execution, recurring calendar.
  - `ai.rs`: Decision & Insights provider config, health check, test classification, financial Q&A, plain-English rule drafting.
  - `privacy.rs`: `network_log` query/filter ("What Left My Server"), `local_only_mode` toggle, full encrypted backup/JSON/CSV export.

---

### Frontend SPA (`src/`)

#### [NEW] `package.json`, `vite.config.ts`, `tsconfig.json`, `vitest.config.ts`, `index.html`
React 19 + TypeScript + Vite (`pnpm`), zero external font/CDN dependencies, Vitest + jsdom test suite.

#### [NEW] `src/styles/tokens.css` & `src/styles/components.css`
Direct implementation of [DESIGN_SYSTEM.md](./DESIGN_SYSTEM.md): smoked-graphite dark & crisp alabaster light palettes, specular 1px hairlines, frosted glass overlays, 44px topbar rhythm, `tabular-nums`, `PrivacyBadge` & Spend Pulse variance pill classes, `.privacy-blur` mask for balances/amounts, and responsive mobile navigation drawer.

#### [NEW] `src/contracts/{types.ts, api.ts}`
1:1 TypeScript mirror of Rust wire types and typed `fetch` API client + SSE event listener.

#### [NEW] `src/ui/` Modules
- `layout/AppShell.tsx`: 44px unified topbar, collapsible sidebar (mobile drawer on small screens), global `⌘K` Command Palette, `?` Keyboard Shortcuts HUD, `P` Privacy Blur toggle, `L` theme switch, household user switcher/logout.
- `dashboard/DashboardPage.tsx`: Net worth hero & sparkline, Connection Health card (SimpleFIN / Teller / Plaid), interactive SVG Sankey Cash Flow diagram, inline Ask Hearth AI bar (with `PrivacyBadge`), and Upcoming Bills price-hike alerts.
- `transactions/TransactionsPage.tsx`: Keyboard-first **Triage Inbox** & full ledger (`J/K` move, `V` mark reviewed, `C` inline category picker, `T` tags, `S` split modal, `X` multi-select, `Z` undo), instant structured search bar, AI confidence chip + one-key accept/override, and right-hand Inspector drawer.
- `spend-pulse/SpendPulsePage.tsx`: Data-centric **Spend Pulse** view — selectable rolling baseline (`vs Last Month`, `vs 3-Mo Avg`, `vs 6-Mo Avg`, `vs Last Year`), **Pace Adjusted** toggle, MTD & projected month-end cards, Category Consumption & Variance table with inline 6-month SVG sparklines & variance pills, and **Variance Drivers** merchant-spike sidebar.
- `accounts/AccountsPage.tsx`: Grouped assets & liabilities, shared vs private visibility badges, **Connection Health Dashboard**, and add-account / connector setup modal.
- `rules/RulesPage.tsx`: Ordered rules list, rule builder with live **dry-run preview**, and plain-English AI rule drafter (with `PrivacyBadge`).
- `reports/ReportsPage.tsx`: Interactive local SVG charts — Sankey Cash Flow, Net Worth history, Spending by Category & Merchant trends, saved custom reports, and natural-language filter/report generator.
- `recurring/RecurringPage.tsx`: Upcoming bills calendar & subscription list with price-hike alerts.
- `import/ImportPage.tsx`: Drag-and-drop **Monarch Money Migration Wizard** (transactions + balance history) and CSV/OFX/QFX importer with column mapper & duplicate preview.
- `ai/InsightsDrawer.tsx`: Natural-language Financial Q&A grounded in local ledger data, showing exact query citations and `PrivacyBadge`.
- `settings/SettingsPage.tsx`: Household members, AI Decision & Insights provider config (with test & `PrivacyBadge` preview), **What Left My Server** (`network_log` inspector), `local_only_mode`, and full data export.

---

### Docker & Deployment

#### [NEW] `Dockerfile` & `docker-compose.yml` & `.env.example`
- Multi-stage `Dockerfile`: Stage 1 builds React SPA (`node:22-slim` + `pnpm`), Stage 2 compiles Rust release binary (`rust:1.85-bookworm`), Stage 3 runs minimal `debian:bookworm-slim` non-root `hearth` user serving on port `8080` with `/data` persistent volume for encrypted SQLCipher DB and `config.toml`.
- `docker-compose.yml`: Ready-to-run compose file supporting `HEARTH_MASTER_KEY_FILE` (Docker secret), `HEARTH_DEMO_MODE`, and optional `host.docker.internal` / LAN access to Ollama/Clef/Jev.

---

## Verification Plan

### Automated Tests
1. **Rust workspace unit & integration tests**:
   ```bash
   cargo test --workspace
   cargo clippy --workspace --all-targets -- -D warnings
   ```
   - Vault & SQLCipher encryption round-trip tests (verifying DB file is unreadable without key, secrets are ciphertext at rest, `config.toml` rejects unknown/secret fields).
   - Connector parser & reconciliation tests (SimpleFIN JSON, Teller JSON, Plaid `/transactions/sync` mock, CSV/OFX/QFX, Monarch migration CSV, pending-to-posted merge without losing user edits, zero duplicates on re-import).
   - Rules engine dry-run & priority tests, transfer pairing, recurring cadence & price-hike detection.
   - `DecisionProvider` router tests (`jev`, `jev_compatible`, `logprob`, `off`, `fallback`, `compare`, `local_only_mode` blocking external hosts) and `network_log` recording tests.
   - Axum API integration tests (multi-user auth, shared vs private account isolation, transaction triage, splits, undo, budgets, reports).
2. **Frontend typecheck, unit tests & production build**:
   ```bash
   pnpm typecheck
   pnpm test
   pnpm build
   ```
   - Component tests for Triage Inbox keyboard navigation (`J/K`, `V`, `C`, `Z`), privacy blur, Monarch import preview, and `PrivacyBadge` rendering.
3. **Docker build check** (if Docker daemon is available in the VM, otherwise verified via `cargo build --release` + static asset serving).

### Manual Verification
1. Start the server in synthetic demo mode (`HEARTH_DEMO_MODE=1 cargo run -p hearth-server`) and verify the live app in the browser:
   - Household login, Dashboard & Net Worth chart, Transactions keyboard triage (`J/K`, `V`, `C`, `⌘K`, `P` privacy blur), Splits & Undo (`Z`).
   - Monarch CSV import wizard with duplicate detection preview.
   - Rules dry-run preview & AI Decision/Insights settings with `PrivacyBadge` and **"What Left My Server"** `network_log`.
   - Responsive mobile viewport check (390px width) to verify phone-browser usability over Tailscale.
