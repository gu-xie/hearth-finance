# Changelog

All notable changes to Hearth Money are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.1]

### What’s new

- Hearth Vault now opens the browser pairing screen automatically on first launch when unpaired (macOS and Windows).
- Pairing confirmation polls every second and retries transient errors, cutting connection time to ~1–2 seconds.
- Pairing now finishes cleanly in the background even if you navigate away from the Privacy Vault page before the tunnel connects.
- Incoming pairing codes are preserved across Google sign-in so new households land straight on confirmation.

## [0.3.0]

### What’s new

- The new dashboard gives net worth, upcoming bills, and cash flow more space. Bank connections move to the top when they need attention.
- Explore a sample household on the beta site and switch between three months, six months, and a year.
- Hearth Vault now checks for signed updates and shows release notes on Apple Silicon and Windows x64. Install this release manually once to enable future updates.
- On macOS, choose **Check for Updates…** from the menu bar. On Windows, run `hearth-vault check-update` to read the notes or `hearth-vault run --auto-update` to enable unattended updates.

## [0.1.0] - 2026-12-17

Initial self-hosted release of **Hearth Money** — zero-subscription, privacy-first personal & household finance built with Rust (`axum`, `rusqlite`/SQLCipher) and React 19.

### Added

- **Encrypted SQLCipher Core & Credential Vault (`hearth-core`, `hearth-server`)**:
  - AES-256 SQLCipher database encryption at rest with Argon2id password hashing and `XChaCha20-Poly1305` envelope-encrypted connector/AI credential storage.
  - Multi-user household authentication and role-based access control (`admin` / `member`) with `Shared` and `Private` account visibility isolation.
  - Full accounts & transactions CRUD, FTS5 full-text search, transaction splits, `op_log` undo history, and JSON/CSV ledger exports.
  - Strict `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, same-origin CSRF validation (`HEARTH_PUBLIC_URL`), master key file loading (`HEARTH_MASTER_KEY_FILE`), and versioned SQLCipher readiness probe at `GET /healthz`.
- **Read-Only Bank Sync & Monarch Migration (`hearth-connectors`)**:
  - Unified read-only `FinanceConnector` trait supporting **SimpleFIN Bridge**, **Teller BYO (mTLS)**, **Plaid BYO**, and local **CSV / OFX / QFX / QIF** imports.
  - Dedicated **Monarch Money Migration Importer** with multi-stage pending-to-posted deduplication and Connection Health diagnostics.
- **Deterministic Rules & Spend Pulse (`hearth-rules`)**:
  - Ordered deterministic rules engine with live dry-run preview, priority reordering, and retroactive application.
  - **Spend Pulse** consumption and variance analytics with selectable rolling baselines (`vs Last Month`, `vs 3-Mo Avg`, `vs 6-Mo Avg`, `vs Last Year`), day-of-month pace adjustment, 6-month SVG sparklines, and merchant-level variance drivers.
  - Automatic recurring bill detection with price-hike alerts and internal transfer matching.
- **Decision Models, Insights AI & "What Left My Server" (`hearth-classify`, `hearth-insights`)**:
  - Pluggable `DecisionProvider` router (`jev`, `jev_compatible` for Clef/Ollama/llama.cpp, `logprob`, `off`, `fallback`, `compare`) with transparent AI probability score breakdowns in Triage.
  - Grounded `InsightsProvider` supporting natural-language Financial Q&A and plain-English rule drafting against your local ledger.
  - Full outbound `network_log` audit inspector ("What Left My Server") tagging every request with `PrivacyScope` badges (`on_this_host`, `on_your_network`, `external_host`) and a hard `local_only_mode` kill switch.
- **React 19 SPA & Keyboard-First UX**:
  - Complete Hearth Design System with Dark/Light themes, zero external webfonts/CDNs, responsive 390px mobile drawer, Command Palette (`⌘K`), Privacy Blur (`P`), and live SSE updates.
  - Interactive Dashboard (Net Worth 3M/6M/1Y chart, interactive Sankey cash-flow drilldowns, Ask Hearth AI, Upcoming Bills), keyboard-driven Triage Inbox (`J/K`, `A`, `V`, `C`, `T`, `S`, `X`, `Z`, `N`), Spend Pulse, Accounts, Rules, Reports (with saved reports), Recurring, Import, and Settings views.
- **Reversible 12-Month Sample Sandbox**:
  - One-click Load/Clear 12-month sample household data (`Alex & Sam`) in production mode without disturbing real accounts or credentials, plus `--seed-sample-data` CLI flag and `./scripts/demo.sh` ephemeral demo launcher.
- **Brand Identity & Web Assets**:
  - Warm ember Hearth Money emblem (`HearthEmblem` SVG component, `docs/BRAND_IDENTITY.md`, SVG/PNG favicons, Apple Touch icon, and 1024px mark).
- **Multi-Arch Container Packaging, CI & On-Demand Releases**:
  - Multi-stage non-root `Dockerfile` (`debian:bookworm-slim`, UID/GID `10001`) and `docker-compose.yml` with `HEARTH_IMAGE` override.
  - GitHub Actions CI (`Hygiene`, `Rust`, `Frontend`, `Docker`), full-stack headless Chrome CDP E2E suite (`scripts/e2e-verify.mjs`), and on-demand `workflow_dispatch` multi-arch (`linux/amd64`, `linux/arm64`) GHCR + GitHub Release automation (`scripts/release-version.mjs`, `.github/workflows/release.yml`).
