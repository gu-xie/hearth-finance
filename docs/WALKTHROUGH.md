# Hearth Finance — End-to-End Verification & Walkthrough

This document records the Wave 4 end-to-end verification of **Hearth Finance** (`crates/core`, `crates/rules`, `crates/connectors`, `crates/classify`, `crates/insights`, `crates/server`, React 19 + TypeScript SPA, and multi-stage Docker deployment).

---

## 1. End-to-End Architecture & Verified Security Invariants

Hearth Finance compiles into a single self-hosted Rust (`axum`) server binary (`hearth-server`) serving `/api/v1/*`, `/healthz`, `/api/v1/events` (SSE), and the static Vite/React SPA (`dist/`).

### Crate & Frontend Architecture

- **`crates/core` (`hearth-core`)**: Encrypted `SQLCipher` AES-256 database layer (`rusqlite` with `bundled-sqlcipher-vendored-openssl`, `PRAGMA foreign_keys = ON`, `PRAGMA journal_mode = WAL`, FTS5 triggers on `transactions`), `Argon2id` key derivation, envelope-encrypted `EncryptedSqlVault` (`XChaCha20-Poly1305` + `HKDF-SHA256` per-key subkey with AAD binding and `zeroize`), strict `#[serde(deny_unknown_fields)]` `HearthConfig`, `PrivacyScope` URL classifier + `NetworkLogger`, and deterministic `HEARTH_DEMO_MODE=1` generator.
- **`crates/connectors` (`hearth-connectors`)**: Strictly read-only `FinanceConnector` trait (`SimpleFIN Bridge`, `Teller BYO` mTLS, `Plaid BYO` `/transactions/sync`), `CSV` / `OFX` / `QFX` / `QIF` parsers, Monarch Money migration importer (`transactions.csv` & `balance-history.csv`), multi-stage pending-to-posted deduplication (`reconcile.rs`), and `AuditedHttpClient` (redirects disabled, `local_only_mode` enforcement).
- **`crates/rules` (`hearth-rules`)**: Ordered deterministic rule engine with live dry-run preview, **Spend Pulse** rolling consumption baselines (`last_month`, `avg_3m`, `avg_6m`, `same_month_last_year`) with pace adjustment and merchant variance drivers, cross-account transfer detection, and recurring bill/price-hike detection.
- **`crates/classify` (`hearth-classify`)**: `DecisionProvider` router (`off`, `jev`, `jev_compatible`, `logprob`, `fallback`, `compare`) with deterministic-rules-first and `user_locked_category` guards.
- **`crates/insights` (`hearth-insights`)**: `InsightsProvider` translating natural-language queries into constrained read-only `QuerySpec` plans executed against SQLCipher (`qa.rs`) and plain-English rule drafts (`rule_drafter.rs`) with explicit user confirmation.
- **`crates/server` (`hearth-server`)**: Axum HTTP/SSE server providing `Argon2id` password auth + `HttpOnly; SameSite=Strict` session cookies, household `shared` vs `private` scoping, `op_log` undo (`POST /api/v1/undo`), same-origin CSRF middleware (`Origin` vs `Host` / `HEARTH_PUBLIC_URL`), strict security headers, `/healthz` SQLCipher readiness probe, `HEARTH_MASTER_KEY_FILE` support, and graceful `SIGINT`/`SIGTERM` shutdown.
- **Frontend (`src/`)**: React 19 + TypeScript SPA with smoked-graphite dark / crisp alabaster light themes, 100% offline native system typography, inline SVGs, `tabular-nums`, `.privacy-blur` (`P`), keyboard-first triage (`J/K`, `V`, `C`, `T`, `S`, `X`, `Z`, `⌘K`), `PrivacyBadge` indicators, and responsive mobile drawer (`<= 1023px` / `390px` viewport).

### Security Invariants Verified

| Invariant | Verification Evidence |
|---|---|
| **Read-Only Financial Architecture** | Zero payment/transfer/write-back endpoints exist across `crates/connectors` and `crates/server`. |
| **SQLCipher At-Rest Encryption** | Raw `/data/hearth.db` verified on disk: first 16 bytes do not match `"SQLite format 3\0"`, wrong key fails with `DbError::UnlockFailed`, and plaintext account names/emails are absent from database bytes. |
| **Zero Plaintext Secrets** | `EncryptedSqlVault` encrypts credentials (`XChaCha20-Poly1305`), `config.toml` rejects secret/unknown fields (`#[serde(deny_unknown_fields)]`), and Settings UI AI API key inputs are password-masked and cleared after save. |
| **Zero External Assets / Telemetry** | Hygiene check confirmed zero `http://` / `https://` URLs in `index.html` and `src/styles/`; live Chrome CDP `Network.requestWillBeSent` verified zero requests outside the test server origin (`data:`/`blob:` only). |
| **Security Headers & CSRF** | HTTP checks confirmed `Content-Security-Policy` (`default-src 'self'`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and `Referrer-Policy: no-referrer`; integration tests verified cross-origin mutating requests are rejected (`403`). |
| **Household Visibility Isolation** | Switching Demo user `Alex` -> `Sam` -> `Alex` hid and restored `Alex Personal Card`; backend integration tests confirmed private accounts/transactions are isolated by `visibility = 'shared' OR owner_user_id = ?`. |

---

## 2. Automated Test, Lint & Build Results

All checks below were executed cleanly after final edits with `CARGO_TARGET_DIR` unset:

### Rust Workspace (`cargo test --workspace --locked` & `cargo clippy`)

- **Command**: `cargo test --workspace --locked` -> **64 passed, 0 failed, 0 ignored**
  - `hearth-classify` (unit): **8 passed** (`jev`, `logprob`, `mock`, `router`, `tasks`)
  - `hearth-connectors` (unit): **17 passed** (`import`, `mock`, `monarch`, `plaid`, `reconcile`, `simplefin`, `teller`, HTTP/date/cents)
  - `hearth-core` (unit): **13 passed** (`config`, `db`, `demo`, `privacy`, `vault`)
  - `hearth-insights` (unit): **5 passed** (`provider`, `qa`, `rule_drafter`)
  - `hearth-rules` (unit): **10 passed** (`engine`, `recurring`, `spend_pulse`, `transfers`)
  - `hearth-server` (`main.rs` unit): **4 passed** (`HEARTH_MASTER_KEY_FILE`, existing DB key guard, config overrides)
  - `hearth-server` (`tests/api_integration.rs`): **7 passed** (`auth`, household isolation, triage/splits/undo/search, Spend Pulse/rules/import/AI/privacy, CSRF origin check, `/healthz`, fail-fast & `SIGTERM` shutdown)
- **Command**: `cargo clippy --workspace --all-targets -- -D warnings` -> **0 warnings, exit code 0**

### Frontend (`pnpm typecheck && pnpm test && pnpm build`)

- **Typecheck**: `pnpm typecheck` (`tsc --noEmit`) -> **0 errors, exit code 0**
- **Unit / Component Tests**: `pnpm test` (`vitest run`) -> **5 test files, 13 tests passed**
  - `src/__tests__/auth.test.tsx` (6 tests: Setup Wizard, Login + 401 handling, `ApiError`, SSE `/api/v1/events`, connector vault fields, Settings admin forms & export links)
  - `src/__tests__/import.test.tsx` (1 test: Monarch sample import preview, duplicate detection, new-row commit)
  - `src/__tests__/primitives.test.tsx` (3 tests: `PrivacyBadge` scopes, `VariancePill` thresholds, `MoneyCell` formatting & `.privacy-blur`)
  - `src/__tests__/spendPulse.test.tsx` (1 test: baseline switching & Pace Adjusted toggle)
  - `src/__tests__/triage.test.tsx` (2 tests: `J/K`/`V`/`Z` triage navigation & undo, `P` privacy blur toggle)
- **Production Bundle**: `pnpm build` (`vite build`) -> built `dist/index.html`, `dist/assets/index-*.css`, `dist/assets/index-*.js` with zero errors.

---

## 3. Docker Image & Compose Verification

- **Compose validation**:
  - `docker compose config >/dev/null` -> **exit code 0**
  - `docker compose --env-file .env.example config >/dev/null` -> **exit code 0**
- **Multi-stage Docker build** (`Dockerfile`: `node:22-slim` frontend builder -> `rust:1-bookworm` server builder -> `debian:bookworm-slim` runtime):
  - `docker build -t hearth-finance:e2e .` -> **exit code 0** (~191 MB image)
  - Non-root runtime identity verified via `docker run --rm --entrypoint id hearth-finance:e2e`: `uid=10001(hearth) gid=10001(hearth) groups=10001(hearth)`.
- **Hygiene check**:
  - `grep -rnE 'https?://' index.html src/styles/` -> **no matches** (zero external webfont or CDN references).

---

## 4. Live Full-Stack E2E Browser Audit (`scripts/e2e-verify.mjs`)

Automated via `node scripts/e2e-verify.mjs` using Node's built-in `WebSocket` and headless Google Chrome over CDP (`--headless=new --remote-debugging-port=0`) against freshly started `hearth-finance:e2e` Docker containers (cleaned up in `finally` / signal handlers):

### Phase A: Demo Mode (`HEARTH_DEMO_MODE=1` on `http://127.0.0.1:18080`)

- **HTTP & Headers**: `/healthz` returned `{"demo_mode":true,"status":"ok"}`; `GET /` verified strict CSP (`default-src 'self'`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and `Referrer-Policy: no-referrer`.
- **Desktop (`1440x900`)**:
  - Demo Bar visible; Dashboard rendered Net Worth hero figure (`-$176,890.00`), Cash Flow Sankey SVG (`7` ribbons), Connection Health cards (`SimpleFIN Bridge`, `Teller BYO`, `Plaid BYO`), and Upcoming Bills price-hike alert (`StreamFlix +44% ↑`).
  - **Household User Switch (`Alex` -> `Sam` -> `Alex`)**: `Alex Personal Card` visible as Alex, hidden as Sam while shared accounts remained visible, and restored when switching back to Alex.
  - **Triage Inbox**: Verified `12` unreviewed rows, `J`/`K` focus movement, `V` mark reviewed (12 -> 11) + `Z` undo (11 -> 12), `C` inline category picker assignment + `Z` undo, `S` Split Transaction modal open/close (`Escape`), Command Palette (`Control+K` and `Meta+K`) open/close, and `P` Privacy Blur toggling `.privacy-blur` across `[data-testid="money-cell"]`.
  - **Spend Pulse**: Verified all 4 rolling baseline tabs (`vs Last Month`, `vs 3-Mo Avg`, `vs 6-Mo Avg`, `vs Last Year`) and `Pace Adjusted` toggle updating KPI and baseline labels cleanly.
  - **Import & Monarch**: Verified `Load Sample Monarch Export` preview (`REI Co-op`, etc.) and commit, followed by mixed duplicate/new Monarch CSV preview (`1 New`, `1 Duplicates Detected`, `Duplicate (Skipped)`) and committing only the new row (`Imported 1 new transactions and skipped 1 duplicates`).
  - **Rules & AI / What Left My Server**: Verified live Rules Dry-Run preview updating on `Osteria` (`Osteria Bella` matches), Dashboard `Ask Hearth` (`How much did we spend on dining?`) grounded response with `PrivacyBadge`, and Settings `What Left My Server` table displaying `network_log` rows with `PrivacyBadge` scopes.
- **Mobile (`390x844`)**:
  - Verified mobile navigation drawer button opens (`aside.sidebar.open` + `.drawer-backdrop.open`) and closes cleanly.
  - Verified **zero horizontal overflow** (`document.documentElement.scrollWidth <= 390`) across all 9 routes (`Dashboard`, `Triage & Ledger`, `Spend Pulse`, `Accounts`, `Rules & AI`, `Recurring`, `Reports`, `Import & Monarch`, `Privacy & Settings`).
- **Browser Telemetry**: **0** `console.error` messages, **0** uncaught exceptions, **0** external network requests.

### Phase B: Production Mode (`HEARTH_DEMO_MODE=0` on `http://127.0.0.1:18081` with `HEARTH_MASTER_KEY_FILE` + persistent `/data`)

- **First-Run Setup**: `/api/v1/auth/status` returned `setup_required: true, demo_mode: false, current_user: null`; Setup Wizard rendered with zero Demo Bar.
- **Setup, Account Creation & Auth Cycle**: Created admin user via Setup Wizard, verified authenticated Dashboard and `Sign Out` button, created manual account `Emergency Cash Reserve` (`$12,500.00`), verified visibility in `Accounts`, signed out to `Sign In` screen, and logged back in cleanly.
- **Restart Persistence**: Signed out, stopped and removed container `prod-1`, started container `prod-2` mounted to the same `/data` directory and `HEARTH_MASTER_KEY_FILE`, confirmed `/api/v1/auth/status` reported `setup_required: false`, reloaded browser, logged back in, and verified `Emergency Cash Reserve` (`$12,500.00`) persisted.
- **SQLCipher Ciphertext Check**: Inspected raw `hearth.db` on host disk (`>= 4096` bytes): confirmed header bytes `0..16` != `"SQLite format 3\0"` and verified neither the created account name nor admin email appear anywhere in plaintext on disk.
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

Open `http://127.0.0.1:8080` (or your Mac Mini LAN IP) to initialize the first household admin user in the Setup Wizard.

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
