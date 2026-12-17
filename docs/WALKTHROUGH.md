# Hearth Finance — End-to-End Verification & Walkthrough

This document records the comprehensive full-stack & interactive UX end-to-end verification of **Hearth Finance** (`crates/core`, `crates/rules`, `crates/connectors`, `crates/classify`, `crates/insights`, `crates/server`, React 19 + TypeScript SPA, and multi-stage Docker deployment).

---

## 1. End-to-End Architecture & Verified Security Invariants

Hearth Finance compiles into a single self-hosted Rust (`axum`) server binary (`hearth-server`) serving `/api/v1/*`, `/healthz`, `/api/v1/events` (SSE), and the static Vite/React SPA (`dist/`).

### Crate & Frontend Architecture

- **`crates/core` (`hearth-core`)**: Encrypted `SQLCipher` AES-256 database layer (`rusqlite` with `bundled-sqlcipher-vendored-openssl`, `PRAGMA foreign_keys = ON`, `PRAGMA journal_mode = WAL`, FTS5 triggers on `transactions`, idempotent schema migrations `0001_initial` -> `0002_ai_scores`), `Argon2id` key derivation, envelope-encrypted `EncryptedSqlVault` (`XChaCha20-Poly1305` + `HKDF-SHA256` per-key subkey with AAD binding and `zeroize`), strict `#[serde(deny_unknown_fields)]` `HearthConfig`, `PrivacyScope` URL classifier + `NetworkLogger`, deterministic `HEARTH_DEMO_MODE=1` generator, and reversible 12-month production sandbox seeder (`seed_sample_data_for_user` / `clear_sample_data` with AI score distributions).
- **`crates/connectors` (`hearth-connectors`)**: Strictly read-only `FinanceConnector` trait (`SimpleFIN Bridge`, `Teller BYO` mTLS, `Plaid BYO` `/transactions/sync`), `CSV` / `OFX` / `QFX` / `QIF` parsers, Monarch Money migration importer (`transactions.csv` & `balance-history.csv`), multi-stage pending-to-posted deduplication (`reconcile.rs`), and `AuditedHttpClient` (redirects disabled, `local_only_mode` enforcement).
- **`crates/rules` (`hearth-rules`)**: Ordered deterministic rule engine with live dry-run preview and retroactive execution, **Spend Pulse** rolling consumption baselines (`last_month`, `avg_3m`, `avg_6m`, `same_month_last_year`) with pace adjustment and merchant variance drivers, cross-account transfer detection, and recurring bill/price-hike detection.
- **`crates/classify` (`hearth-classify`)**: `DecisionProvider` router (`off`, `jev`, `jev_compatible`, `logprob`, `fallback`, `compare`) with deterministic-rules-first and `user_locked_category` guards.
- **`crates/insights` (`hearth-insights`)**: `InsightsProvider` translating natural-language queries into constrained read-only `QuerySpec` plans executed against SQLCipher (`qa.rs`) and plain-English rule drafts (`rule_drafter.rs`) with explicit user confirmation.
- **`crates/server` (`hearth-server`)**: Axum HTTP/SSE server providing `Argon2id` password auth + `HttpOnly; SameSite=Strict` session cookies, household `shared` vs `private` scoping, `op_log` undo (`POST /api/v1/undo`), reversible sandbox endpoints (`/api/v1/sandbox/{status,seed,clear}`) and CLI flags (`--seed-sample-data`, `--clear-sample-data`), same-origin CSRF middleware (`Origin` vs `Host` / `HEARTH_PUBLIC_URL`), strict security headers, `/healthz` SQLCipher readiness probe, `HEARTH_MASTER_KEY_FILE` support, and graceful `SIGINT`/`SIGTERM` shutdown.
- **Frontend (`src/`)**: React 19 + TypeScript SPA with smoked-graphite dark & crisp alabaster light themes (persisted via `localStorage`), URL hash routing (`#/<route>`), 100% offline native system typography, interactive inline SVG charts (`NetWorthChart`, `SankeyChart`, 12-month Income vs Expense & Net Worth bars), `tabular-nums`, `.privacy-blur` (`P`), keyboard-first triage (`J/K`, `V`, `A`, `C`, `T`, `S`, `X`, `Z`, `N`, `L`, `⌘K`), `PrivacyBadge` indicators, and responsive mobile drawer + bottom-sheet inspector (`<= 1023px` / `390px` viewport).

### Security Invariants Verified

| Invariant | Verification Evidence |
|---|---|
| **Read-Only Financial Architecture** | Zero payment/transfer/write-back endpoints exist across `crates/connectors` and `crates/server`. |
| **SQLCipher At-Rest Encryption** | Raw `/data/hearth.db` verified on disk: first 16 bytes do not match `"SQLite format 3\0"`, wrong key fails with `DbError::UnlockFailed`, and plaintext account names/emails are absent from database bytes. |
| **Zero Plaintext Secrets** | `EncryptedSqlVault` encrypts credentials (`XChaCha20-Poly1305`), `config.toml` rejects secret/unknown fields (`#[serde(deny_unknown_fields)]`), and Settings UI AI API key inputs are password-masked and cleared after save. |
| **Zero External Assets / Telemetry** | Hygiene check confirmed zero `http://` / `https://` URLs in `index.html` and `src/styles/`; live Chrome CDP `Network.requestWillBeSent` verified zero requests outside the test server origin (`data:`/`blob:` only). |
| **Security Headers & CSRF** | HTTP checks confirmed `Content-Security-Policy` (`default-src 'self'`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and `Referrer-Policy: no-referrer`; integration tests verified cross-origin mutating requests are rejected (`403`). |
| **Household Visibility Isolation** | Switching Demo user `Alex` -> `Sam` -> `Alex` hid and restored `Alex Personal Card`; backend integration tests confirmed private accounts/transactions are isolated by `visibility = 'shared' OR owner_user_id = ?`. |
| **Reversible Sandbox Isolation** | Production sandbox `seed` and `clear` (both UI/API and CLI `--seed-sample-data`) isolate sample records with dedicated prefixes, leaving real manual accounts and admin credentials untouched. |

---

## 2. Automated Test, Lint & Build Results

All checks below were executed cleanly with `CARGO_TARGET_DIR` unset:

### Rust Workspace (`cargo test --workspace --locked` & `cargo clippy`)

- **Command**: `cargo test --workspace --locked` -> **70 passed, 0 failed, 0 ignored**
  - `hearth-classify` (unit): **8 passed** (`jev`, `logprob`, `mock`, `router`, `tasks`)
  - `hearth-connectors` (unit): **17 passed** (`import`, `mock`, `monarch`, `plaid`, `reconcile`, `simplefin`, `teller`, HTTP/date/cents)
  - `hearth-core` (unit): **16 passed** (`config`, `db` incl. `0001` -> `0002` SQLCipher migration, `demo` + idempotent reversible 12-month sample seeder & clear, `privacy`, `vault`)
  - `hearth-insights` (unit): **5 passed** (`provider`, `qa`, `rule_drafter`)
  - `hearth-rules` (unit): **10 passed** (`engine`, `recurring`, `spend_pulse`, `transfers`)
  - `hearth-server` (`main.rs` unit): **4 passed** (`HEARTH_MASTER_KEY_FILE`, existing DB key guard, config overrides)
  - `hearth-server` (`tests/api_integration.rs`): **10 passed** (`auth`, household isolation, triage/splits/undo/search, category-group search filter, Spend Pulse/rules/import/AI/privacy, sandbox seed/status/clear/AI scores/RBAC, CLI `--seed-sample-data`/`--clear-sample-data`, CSRF origin check, `/healthz`, fail-fast & `SIGTERM` shutdown)
- **Command**: `cargo clippy --workspace --all-targets -- -D warnings` -> **0 warnings, exit code 0**

### Frontend (`pnpm typecheck && pnpm test && pnpm build`)

- **Typecheck**: `pnpm typecheck` (`tsc --noEmit`) -> **0 errors, exit code 0**
- **Unit / Component Tests**: `pnpm test` (`vitest run`) -> **7 test files, 24 tests passed**
  - `src/__tests__/auth.test.tsx` (6 tests: Setup Wizard, Login + 401 handling, `ApiError`, SSE `/api/v1/events`, connector vault fields, Settings admin forms & export links)
  - `src/__tests__/import.test.tsx` (1 test: Monarch sample import preview, duplicate detection, new-row commit)
  - `src/__tests__/primitives.test.tsx` (3 tests: `PrivacyBadge` scopes, `VariancePill` thresholds, `MoneyCell` formatting & `.privacy-blur`)
  - `src/__tests__/spendPulse.test.tsx` (1 test: baseline switching & Pace Adjusted toggle)
  - `src/__tests__/triage.test.tsx` (2 tests: `J/K`/`V`/`Z` triage navigation & undo, `P` privacy blur toggle)
  - `src/__tests__/uxShellAccounts.test.tsx` (6 tests: `⌘K` keyboard navigation & URL hash updates, initial route hash restore, empty-vault onboarding + 1-click sample seed, manual account create/inline balance edit/delete, `N` NewTransactionModal + `Z` undo, `NetWorthChart` timeframes & `SankeyChart` click drilldown)
  - `src/__tests__/uxViewsErgonomics.test.tsx` (5 tests: Triage AI breakdown/`A` accept/quick filter chips/inline edit/delete+`Z`, Spend Pulse month nav & Variance Driver drilldown, Rules clean builder/example chips/priority reorder/retroactive apply, Recurring Re-detect & Reports Income vs Expense + Saved Report delete, Import dropzone & Settings Local-Only pill switch/3-card AI grid/Sandbox card)
- **Production Bundle**: `pnpm build` (`vite build`) -> built `dist/index.html`, `dist/assets/index-*.css`, `dist/assets/index-*.js` with zero errors.

---

## 3. Docker Image & Compose Verification

- **Compose validation**:
  - `docker compose config >/dev/null` -> **exit code 0**
  - `docker compose --env-file .env.example config >/dev/null` -> **exit code 0**
- **Multi-stage Docker build** (`Dockerfile`: `node:22-slim` frontend builder -> `rust:1-bookworm` server builder -> `debian:bookworm-slim` runtime):
  - `docker build -t hearth-finance:e2e .` -> **exit code 0**
  - Non-root runtime identity verified (`uid=10001(hearth) gid=10001(hearth)`).
- **Hygiene check**:
  - `grep -rnE 'https?://' index.html src/styles/` -> **no matches** (zero external webfont or CDN references).

---

## 4. Live Full-Stack Interactive UX E2E Audit (`scripts/e2e-verify.mjs`)

Automated via `node scripts/e2e-verify.mjs` using Node's built-in `WebSocket` and headless Google Chrome over CDP (`--headless=new --remote-debugging-port=0`) against freshly built `hearth-finance:e2e` Docker containers (cleaned up in `finally` / signal handlers with zero leftover containers or temporary directories):

### Phase A: Demo Mode (`HEARTH_DEMO_MODE=1` on `http://127.0.0.1:18080`)

- **HTTP & Headers**: `/healthz` returned `{"demo_mode":true,"status":"ok"}`; `GET /` verified strict CSP (`default-src 'self'`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and `Referrer-Policy: no-referrer`.
- **Desktop (`1440x900`, Dark + Light themes)**:
  - **P0-1 Regression Check**: Verified all `.mobile-menu-btn` triggers have `display: none` and are non-visible on `1440px` desktop.
  - **Dashboard**: Verified Demo Bar, formatted Net Worth hero figure, full-width responsive `NetWorthChart` SVG (`806px` wide) switching across `3M` (3 points), `6M` (6 points), and `1Y` (12 points), Connection Health cards (`SimpleFIN Bridge`), Upcoming Bills price-hike alerts (`StreamFlix +44% ↑`), grounded `Ask Hearth` AI Q&A with `PrivacyBadge`, and interactive `SankeyChart` click drilldown (`Housing` -> `#/transactions` with `category:Housing` returning `36` live rows).
  - **Household User Switch (`Alex` -> `Sam` -> `Alex`)**: `Alex Personal Card` visible as Alex, hidden as Sam while shared accounts remained visible, and restored when switching back to Alex.
  - **Theme Toggle & Persistence**: Verified `L` switches `data-theme="light"` and writes `localStorage.hearth_theme="light"`, full page reload preserves `"light"`, Light-mode segmented active tab achieves `17.6:1` WCAG contrast (`#ffffff` on `#16191e`) distinct from inactive tabs, and `L` switches cleanly back to `"dark"`.
  - **URL Hash Persistence**: Navigated to `#/spend-pulse` and confirmed full page reload preserves `#/spend-pulse` and Spend Pulse view state.
  - **`⌘K` Command Palette**: Verified both `Control+K` and `Meta+K` open the palette, `ArrowDown`/`ArrowUp` move active selection across commands, and `Enter` executes the selected view command (`#/transactions`).
  - **Triage Inbox**: Verified `12` unreviewed rows, live backend `AI Decision Breakdown` (`3` probability bars) in Inspector, `A` accept AI suggestion + `Z` undo, inline Merchant Name edit + `Z` undo, inline Notes edit + `Z` undo, `J`/`K` navigation, `V` mark reviewed + `Z` undo, `C` inline category picker + `Z` undo, `S` Split Transaction modal open/close, `P` Privacy Blur toggling `.privacy-blur`, quick filter chips (`is:pending`, `amount:>100`, `Clear`), `Delete Transaction` + `Z` undo, and `N` opening `NewTransactionModal` to create a manual transaction (`E2E Artisan Bakery`, `-$18.75`) verified in `All Transactions`.
  - **Spend Pulse**: Verified `< Month >` navigation (`Previous month` / `Next month`), all 4 rolling baseline tabs (`vs Last Month`, `vs 3-Mo Avg`, `vs 6-Mo Avg`, `vs Last Year`), `Pace Adjusted` toggle, clickable category row drilldown (`category:...`), and clickable Variance Driver card drilldown to live Transactions.
  - **Rules & AI**: Verified live Dry-Run preview (`Osteria` -> `Osteria Bella`), creating a new rule (`E2E Osteria Rule`), priority `↑`/`↓` reordering, and **Apply Rules Retroactively**.
  - **Recurring**: Verified price-hike alert badges and **Re-detect Recurring Bills**.
  - **Reports**: Verified 12-Month Net Worth & Income vs Expense SVG charts, creating + clicking + deleting a Saved Report (`Q4 E2E Review`), and Top Merchants drilldown to Transactions.
  - **Import & Monarch**: Verified `Load Sample Monarch Export` preview (`REI Co-op`) and commit, followed by mixed duplicate/new Monarch CSV preview (`1 New`, `1 Duplicates Detected`, `Duplicate (Skipped)`) and committing only the new row (`Imported 1 new transactions and skipped 1 duplicates`).
  - **Privacy & Settings**: Verified `Local-Only Mode` pill switch (`role="switch"`, toggling ON/OFF), `Test Decision Provider`, `What Left My Server` table displaying `network_log` rows with `PrivacyBadge` scopes, and live `/api/v1/export/json` & `/api/v1/export/csv` endpoints returning HTTP `200` with complete data.
- **Mobile (`390x844`)**:
  - Verified mobile navigation drawer button opens (`aside.sidebar.open` + `.drawer-backdrop.open`) and closes cleanly.
  - Verified Triage Inspector starts **closed** (`display: none`, `.closed-mobile`) on mobile, opens as a bottom sheet when tapping a transaction row, and closes cleanly via the Close (`×`) button.
  - Verified **zero horizontal overflow** (`document.documentElement.scrollWidth <= 390`) across all 9 routes (`Dashboard`, `Triage & Ledger`, `Spend Pulse`, `Accounts`, `Rules & AI`, `Recurring`, `Reports`, `Import & Monarch`, `Privacy & Settings`).
- **Browser Telemetry**: **0** `console.error` messages, **0** uncaught exceptions, **0** external network requests.

### Phase B: Production Mode (`HEARTH_DEMO_MODE=0` on `http://127.0.0.1:18081` with `HEARTH_MASTER_KEY_FILE` + persistent `/data`)

- **First-Run Setup & Empty Onboarding**: `/api/v1/auth/status` returned `setup_required: true, demo_mode: false, current_user: null`; Setup Wizard rendered with zero Demo Bar; completing setup rendered the authenticated empty Dashboard **Welcome to Hearth Finance — Get Started** onboarding card with zero Demo Bar and clean empty Sankey (`[data-testid="sankey-empty"]`).
- **Manual Account Creation**: Created real manual account `Emergency Cash Reserve` (`$12,500.00`) via the `+ Add Manual Account` UI modal and verified it in `Accounts`.
- **1-Click Reversible Sample Data Lifecycle**:
  - Clicked **Load 12-Month Sample Data** -> verified sidebar `Sample Data` status pill appeared, Net Worth jumped positive (`$400,230.00`), `8` accounts (`Emergency Cash Reserve` + 7 sample accounts) and `620` transactions populated, and Spend Pulse & Triage AI probability bars rendered live.
  - Clicked **Clear Sample Data** -> verified `Sample Data` pill disappeared and all sample accounts/transactions were cleanly removed (`0` transactions remaining) while `Emergency Cash Reserve` (`$12,500.00`) and the admin user remained completely intact.
- **Sign Out & Restart Persistence**: Signed out, stopped and removed container `prod-1`, started container `prod-2` mounted to the same `/data` directory and `HEARTH_MASTER_KEY_FILE`, confirmed `/api/v1/auth/status` reported `setup_required: false`, reloaded browser, logged back in, and verified `Emergency Cash Reserve` (`$12,500.00`) persisted.
- **SQLCipher Ciphertext Check**: Inspected raw `hearth.db` on host disk (`>= 4096` bytes): confirmed header bytes `0..16` != `"SQLite format 3\0"` and verified neither the created account name nor admin email appear anywhere in plaintext on disk.
- **CLI Sandbox Seeder**: Ran `docker run --rm ... hearth-finance:e2e --seed-sample-data` against the same encrypted `/data` volume + `HEARTH_MASTER_KEY_FILE`; verified exit code `0`, restarted container `prod-3`, confirmed admin user remained untouched (`setup_required: false`), signed in, and verified `Sample Data` banner + `8` accounts (preserving `Emergency Cash Reserve`) + `620` transactions.
- **Browser Telemetry**: **0** `console.error` messages, **0** uncaught exceptions, **0** external network requests.

---

## 5. Mac Mini / LAN / Tailscale Deployment Runbook

### 1. Prepare Secrets & Configuration

```bash
cp .env.example .env
mkdir -p secrets
openssl rand -hex 32 > secrets/master.key
chmod 600 secrets/master.key
```

> On Linux hosts, ensure UID/GID `10001` (container user `hearth`) can read `secrets/master.key` (for example: `chown -R 10001:10001 secrets && chmod 700 secrets && chmod 600 secrets/master.key`).

Set the following in `.env`:

```dotenv
HEARTH_PORT=8080
HEARTH_DEMO_MODE=0
HEARTH_SECRETS_DIR=./secrets
HEARTH_MASTER_KEY_FILE=/run/secrets/master.key
```

Leave `HEARTH_MASTER_KEY` empty when using `HEARTH_MASTER_KEY_FILE`.

### 2. Optional `config.toml` & Local AI (Ollama / Clef / Jev)

Copy `config.toml.example` into your persistent `/data` directory (or mount it read-only at `/data/config.toml`) and set `HEARTH_CONFIG=/data/config.toml` in `.env`. Because `docker-compose.yml` includes `host.docker.internal:host-gateway`, endpoints such as `http://host.docker.internal:11434/v1` reach local models on the Mac Mini host while logging `on_this_host` in `What Left My Server`.

### 3. Start & Verify Health

```bash
docker compose up -d --build
curl -sf http://127.0.0.1:8080/healthz
```

Open `http://127.0.0.1:8080` (or your Mac Mini LAN IP) to initialize the first household admin user in the Setup Wizard. From the empty Dashboard (or Settings -> **Sample / Sandbox Dataset**), you can optionally click **Load 12-Month Sample Data** (or run `docker compose run --rm hearth --seed-sample-data`) to explore all 9 views with a reversible dataset, and clear it at any time without affecting real accounts.

### 4. HTTPS Over Tailscale Serve (or Reverse Proxy)

When exposing Hearth Finance over HTTPS (e.g., `tailscale serve` or Caddy/Nginx):

1. Update `.env`:
   ```dotenv
   HEARTH_COOKIE_SECURE=true
   HEARTH_PUBLIC_URL=https://hearth.your-tailnet.ts.net
   ```
   `HEARTH_PUBLIC_URL` must match the exact browser origin so mutating API requests pass same-origin CSRF checks, and `HEARTH_COOKIE_SECURE=true` marks `hearth_session` cookies `Secure`.
2. Recreate the container and enable Tailscale Serve:
   ```bash
   docker compose up -d
   tailscale serve --bg 8080
   ```

### 5. Encrypted Backups

Back up **both** the `hearth_data` Docker volume (`/data/hearth.db`) and `secrets/master.key` (stored separately from the DB volume). Restoring requires both the ciphertext database and the 256-bit master key.
