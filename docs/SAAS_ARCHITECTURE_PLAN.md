# Hearth Money (`hearthmoney.app`) — Privacy Vault & Micro-SaaS Architecture Spec

This document captures the architectural, security, product, and hosting specification for evolving **Hearth Money** (`gu-xie/hearth-money`, domain `https://hearthmoney.app`) into an invite-only, Google-authenticated micro-SaaS offering **two storage modes**—launching **Phase 1 with Privacy Vault (Mac/Windows BYOV) hosted on Cloudflare Workers + Durable Objects + Neon Postgres**, followed by **Phase 2 Managed Cloud Storage (Rust + Postgres RLS), Stripe Billing, Resend Email & Managed Plaid**—while preserving the standalone open-source self-hosted SQLCipher Docker edition in the same codebase.

---

## 1. Design Decisions

| Area | Decision |
|---|---|
| **Rollout Strategy** | **Phase 1:** Privacy Vault (Mac/Windows BYOV) + Cloudflare Edge Control Plane & WebSocket Relay. **Phase 2:** Managed Cloud Vault (Rust + Postgres RLS), Stripe Billing, Resend Email & Managed Plaid. Existing self-hosted SQLCipher Docker edition stays intact. |
| **Hosting & Edge Stack** | **Cloudflare Workers (TypeScript/Hono) + Durable Objects (Hibernatable WebSockets) + Workers Static Assets + Neon PostgreSQL (via Hyperdrive)** — 99.99% uptime, global low-latency relay, ~$5/mo flat base cost. |
| **Tenant Unit** | **Household workspaces** — each invited founder gets an isolated household and can invite up to 4 household members (spouse/partner), preserving `Shared` vs `Private` account visibility. |
| **Phase 1 Storage (Privacy Vault)** | User's financial ledger & bank credentials stay 100% on their own **Mac or Windows** machine inside Hearth's existing Rust **SQLCipher** engine (`hearth-vault`), paired with the website over an **outbound persistent WebSocket relay** to their household's Cloudflare Durable Object (zero port-forwarding). |
| **Phase 2 Storage (Cloud Vault)** | **Dual-backend Rust storage boundary** (`TenantContext`, `TenantStorageBackend`, `TenantVaultKey`) + `0002_cloud_vault_rls.sql` (Neon PostgreSQL + `FORCE ROW LEVEL SECURITY` + `NOBYPASSRLS` role + `tsvector` + per-household HKDF `XChaCha20-Poly1305` vault), routed from the Worker when `CLOUD_VAULT_ORIGIN` is configured. |
| **Vault Packaging (Mac & Windows)** | Lightweight Rust binary (`crates/vault-agent` / `hearth-vault`) with headless CLI/daemon mode (`pair`, `run --headless`, `status`, `export-recovery-key`) and optional `--features keychain` for macOS Keychain & Windows Credential Manager. Cross-platform release builds via [`.github/workflows/vault-release.yml`](../.github/workflows/vault-release.yml). |
| **Vault Keys & Pairing** | **OS Keychain / Windows Credential Manager** (or mode-0600 file fallback on headless Linux) stores the auto-generated 256-bit SQLCipher master key (with `export-recovery-key`) and revocable device token. One-click **Browser Device Pairing** (`https://hearthmoney.app/#/vault/pair?code=XXXX-XXXX`). Raw 32-byte device token is minted once on poll consumption and never stored in plaintext in Postgres. **1 Primary Vault per household** (shared by spouses; clean `vault_offline` / `vault_not_paired` status when host sleeps). |
| **Authentication (SaaS)** | **Google OAuth 2.0 (OIDC + PKCE)** only in SaaS mode (password auth & `/auth/setup` disabled with `403`). Verifies `email_verified === true`, caches Google RS256 JWKS, anchors identity to Google's immutable `sub`, bootstraps superadmin via `SUPERADMIN_EMAILS`. |
| **Whitelist & Invites** | **Email allowlist + waitlist form + self-serve household partner invites** (max 4 members/household). Uninvited Google sign-ins are blocked cleanly and redirected to `/?auth_error=not_invited&email=...`. |
| **Bank Sync** | **Phase 1:** Runs locally inside the Mac/Windows Privacy Vault — BYO SimpleFIN Bridge + CSV/OFX/QFX/QIF + Monarch Migration (+ optional BYO Teller/Plaid) with $0 COGS and zero aggregator delay. **Phase 2:** Managed Plaid Link gated to active `pro_managed_sync` / `comped` tiers. |
| **AI (Categorization & Q&A)** | Privacy Vault runs **Local AI** (Ollama/Clef/Jev on host/LAN; `local_only_mode` works) or **BYO Cloud AI key** directly, **AND** can opt into the **SaaS Managed AI Proxy** on the Worker (metered by per-household monthly `ai_usage_monthly` quota). Phase 2 Cloud Vault enforces strict **SSRF protection** (`crates/core/src/ssrf.rs`) on BYO AI endpoints. |
| **Trial & Entitlements** | **14-day no-card free trial** → **read-only soft lock** on expiry (`402 trial_expired`; viewing ledger, JSON/CSV export, billing checkout, and `DELETE /api/v1/household` stay unlocked). Superadmin can `comp` (lifetime free) or extend trials. |
| **Billing & Plans** | **Invite-Only Beta / Founding Member** framing on the landing page (no fixed public tiers yet). **Stripe (Checkout + Billing Portal + HMAC-SHA256 signed webhooks)** supports `founding_member` and `pro_managed_sync` while preserving `comped` households. |
| **Notifications** | **Zero-email by default** — in-app trial banners + one-click copyable invite links/messages via `noopEmailSender`, automatically upgrading to **Resend** when `RESEND_API_KEY` is configured. |
| **Public Surface & Legal** | **Full marketing landing page at `/`** (features, Founding Member beta preview, waitlist form, Continue with Google) + built-in `/privacy` & `/terms` pages (satisfies Google OAuth External/Production consent with `openid email profile` scopes and zero CASA audit). |

---

## 2. Two-Phase Architecture Overview

```mermaid
flowchart LR
    subgraph Client["User Devices (Anywhere)"]
        Browser["Browser (SPA + Landing)"]
    end

    subgraph CF["Cloudflare Edge (~$5/mo)"]
        Assets["Workers Static Assets (React SPA + Landing)"]
        Worker["cloud/ Worker (TypeScript/Hono): Auth, Allowlist, Trial Gate, Admin, AI Proxy, Billing, Plaid"]
        DO["VaultRelayDO (1 Durable Object / household, Hibernatable WebSocket + SSE)"]
        HD["Hyperdrive Connection Pool"]
        CFCont["Phase 2: Rust Cloud Vault Container (CF Containers / Fly.io)"]
    end

    subgraph DB["Neon PostgreSQL 17"]
        CtrlPG["Phase 1: Control Plane Tables (0001)"]
        TenantPG["Phase 2: Financial Tables with FORCE RLS (0002)"]
    end

    subgraph UserHost["User's Mac / Windows (Phase 1 Privacy Vault)"]
        Vault["hearth-vault (Rust CLI / Daemon)"]
        SQLC["SQLCipher DB + OS Keychain"]
        Sync["Local Bank Sync (SimpleFIN / Imports)"]
        LocalAI["Optional Local / BYO AI"]
    end

    Browser -->|HTTPS| Assets
    Browser -->|/api/v1/*| Worker
    Worker --> HD --> CtrlPG
    Worker -->|storage_mode = privacy_vault| DO
    Worker -.->|Phase 2: storage_mode = cloud_vault| CFCont -.-> TenantPG
    Vault <-->|Outbound TLS WebSocket Tunnel| DO
    Vault --> SQLC
    Vault --> Sync
    Vault --> LocalAI
    Vault -.->|Optional Opt-in| Worker
```

### Monorepo Layout
- `cloud/` *(TypeScript + Hono + Wrangler)*: Self-contained SaaS Control Plane Worker (`cloud/pnpm-lock.yaml`, excluded from self-hosted `.dockerignore`), `VaultRelayDO` Durable Object, Neon Postgres migrations (`0001_control_plane.sql`, `0002_cloud_vault_rls.sql`), migration runner, Google OAuth, Superadmin API, Managed AI Proxy, Stripe billing, Resend email, Managed Plaid Link, and Static Assets serving for `../dist`.
- `crates/vault-agent/` *(Rust)*: Native Mac/Windows/Linux `hearth-vault` binary embedding `hearth-core` and `hearth-server`'s Axum router for in-process tunnel dispatch.
- `crates/*` & `src/`: Shared Rust finance engine + React 19 SPA. Self-hosted Docker mode ([`docker-compose.yml`](../docker-compose.yml)) remains untouched.

---

## 3. Security & Isolation Invariants

1. **Zero Financial Rows in Phase 1 Control Plane:** `0001_control_plane.sql` stores only identity, household memberships, invites, waitlist entries, sessions (SHA-256 hashed), vault metadata (SHA-256 hashed device tokens), pairing codes (hashed, deleted on single-use consumption), and monthly AI quota counters.
2. **PostgreSQL `FORCE ROW LEVEL SECURITY` (Phase 2):** `0002_cloud_vault_rls.sql` applies `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` to all 14 tenant financial tables using `current_setting('app.current_household_id', true)`. Runtime connections must use a `NOSUPERUSER NOBYPASSRLS` role (`hearth_app`).
3. **Per-Household HKDF Vault Keys:** `crates/core/src/tenant.rs` derives a distinct 256-bit subkey per `household_id` (`HKDF-SHA256`, salt `"hearth-cloud-vault-v1"`) and encrypts secrets with `XChaCha20-Poly1305` bound to AAD `"{household_id}:{key_name}"`.
4. **Opt-In Tunnel Auth:** `hearth-server` only honors `X-Hearth-User-*` headers when constructed via `AppState::new_for_vault_tunnel` with a matching per-process `X-Hearth-Tunnel-Secret` (always `None` in standalone HTTP mode).
5. **SSRF Protection:** `crates/core/src/ssrf.rs` restricts SaaS BYO outbound URLs to `https://` without credentials and rejects loopback, RFC1918 private, link-local (`169.254.169.254`), CGNAT (`100.64.0.0/10`), ULA (`fc00::/7`), IPv4-mapped IPv6, `localhost`, `host.docker.internal`, `*.local`, `*.internal`, and `*.ts.net`.
6. **Legacy Vault Compatibility:** `crates/core/src/vault.rs` encrypts new secrets with `hearth-money-vault-v1` while retaining a read-only decryption fallback for legacy `v0.1.0` `hearth-finance-vault-v1` rows.

---

## 4. Delivered Implementation Status

| Slice | Issue | PR | Scope | Status |
|---|---|---|---|---|
| Rename | #35 | #36 | Rename Hearth Finance → **Hearth Money** (`hearthmoney.app`), brand assets, legacy HKDF fallback | Merged |
| Phase 1.1 | #37 | #38 | `cloud/` Worker scaffold, `wrangler.jsonc`, `0001_control_plane.sql`, migration runner, CI job | Merged |
| Phase 1.2 | #39 | #40 | Google OAuth (OIDC + PKCE + JWKS), superadmin bootstrap, allowlist, waitlist, household invites | Merged |
| Phase 1.3 | #41 | #42 | 14-day trial read-only soft lock, `DELETE /api/v1/household`, Superadmin Console API & React UI | Merged |
| Phase 1.4 | #43 | #44 | `VaultRelayDO` Hibernatable WebSocket relay, device pairing, financial proxy, Managed AI Proxy | Merged |
| Phase 1.5 | #45 | #46 | `crates/vault-agent` (`hearth-vault`), tunnel auth/dispatch, `--features keychain`, release workflow | Merged |
| Phase 1.6 | #47 | #48 | Marketing landing page (`/`), `/privacy`, `/terms`, Vault Pairing UX, [`CLOUDFLARE_DEPLOY.md`](./CLOUDFLARE_DEPLOY.md) | Merged |
| Phase 2.1 | #49 | #50 | `TenantContext`, HKDF `TenantVaultKey`, SSRF guard, `0002_cloud_vault_rls.sql`, `cloud_vault` routing | Merged |
| Phase 2.2 | #51 | #52 | Stripe Checkout, Billing Portal, signed webhooks, and Resend email sender | Merged |
| Phase 2.3 | #53 | #54 | Managed Plaid Link (`/link-token`, `/exchange`, `/webhooks/plaid`) with `pro_managed_sync` tier gating | Merged |

### Deferred Optional Follow-Ups
- **Native System Tray / Menu Bar GUI & Login Auto-Launch** wrapper around `hearth-vault` (`tray-icon` / `muda` / `auto-launch` + macOS `.dmg` / Windows `.msi` installers).
- **Full `PostgresStore` Rust Runtime** implementing all domain queries behind `TenantStorageBackend` for the `CLOUD_VAULT_ORIGIN` container (schema, RLS, HKDF vault, SSRF guard, and Worker routing are already merged).
- **End-to-End Encrypted (E2EE) Relay** (optional WebCrypto X25519 + XChaCha20-Poly1305 between browser and `hearth-vault` over `VaultRelayDO`).
