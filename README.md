# Hearth Finance

**Zero-subscription, self-hosted, privacy-first personal & household finance.**

Hearth Finance is a single-server Rust + React web application designed to run on your own hardware (such as a Mac Mini over LAN or Tailscale) with all financial data encrypted at rest (`SQLCipher` AES-256 + `XChaCha20-Poly1305` envelope-encrypted credential vault) and zero external telemetry or webfonts.

---

## Key Capabilities

- **Zero Subscription & Zero Cloud Lock-In**: Self-hosted Rust (`axum`, `rusqlite`/SQLCipher) backend + React 19 SPA with multi-user household support (`Shared` and `Private` account visibility), keyboard-first triage (`J/K`, `V`, `C`, `T`, `S`, `X`, `Z`, `⌘K`, `P` Privacy Blur), and full `op_log` undo.
- **Spend Pulse — Consumption & Variance**: Replaces static guilt-driven budget targets with selectable rolling consumption baselines (`vs Last Month`, `vs 3-Mo Avg`, `vs 6-Mo Avg`, `vs Last Year`), day-of-month pace adjustment, inline 6-month SVG sparklines, and merchant-level variance drivers.
- **Resilient Bank Sync & Monarch Migration**: Unified read-only `FinanceConnector` trait supporting **SimpleFIN Bridge**, **Teller BYO (mTLS)**, **Plaid BYO**, **CSV / OFX / QFX / QIF**, and a dedicated **Monarch Money Migration Importer** — backed by multi-stage pending-to-posted deduplication and a Connection Health dashboard.
- **Deterministic Rules + Own AI (Decision Models & Insights)**:
  - Ordered deterministic rules engine with live dry-run preview runs first.
  - `DecisionProvider` router (`jev`, `jev_compatible` for Clef/Ollama/llama.cpp, `logprob`, `off`, `fallback`, `compare`) handles auto-categorization, duplicate/transfer confirmation, and anomaly scoring.
  - `InsightsProvider` powers grounded natural-language Financial Q&A and plain-English rule drafting against your local ledger.
- **What Left My Server**: Full outbound `network_log` audit inspector recording every external request with strict `PrivacyScope` badges (`on_this_host`, `on_your_network`, `external_host`) and a hard `local_only_mode` kill switch.

---

## Quick Start on Mac Mini

### Prerequisites

- **Rust** toolchain (`rustup` / `cargo`, stable 1.85+)
- **Node.js** 22+ and **pnpm** (`corepack enable` or `brew install pnpm`)
- **C compiler / OpenSSL build tools** (Xcode Command Line Tools on macOS: `xcode-select --install`)

### 1. One-Command Full-Stack Demo

Launches the real Rust + Axum + SQLCipher server with an ephemeral encrypted database and deterministic 12-month household dataset (`Alex & Sam`, 6 accounts, ~600 transactions, triage items, recurring bills with a price hike, and mock connectors/AI):

```bash
./scripts/demo.sh
```

Then open **http://127.0.0.1:8080** in your browser. Pass `--rebuild` to force a fresh frontend build:

```bash
./scripts/demo.sh --rebuild
```

### 2. Standalone Frontend Dev Server

For fast UI iteration with the built-in stateful in-browser demo adapter (no `cargo` build required):

```bash
pnpm install --frozen-lockfile
VITE_DEMO_MODE=1 pnpm dev
```

### 3. Verification & Test Commands

```bash
# Rust workspace tests & strict clippy
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings

# Frontend typecheck, unit tests & production build
pnpm typecheck && pnpm test && pnpm build
```

---

## Architecture & Design Documentation

- [CONTRACTS.md](./CONTRACTS.md) — Security invariants, SQLCipher schema, Rust/TypeScript wire types, `DecisionRequest`/`DecisionResponse` JSON contract, and HTTP/SSE API specification.
- [docs/IMPLEMENTATION_PLAN.md](./docs/IMPLEMENTATION_PLAN.md) — End-to-end architecture, crate breakdown, mock/demo strategy, and milestone plan.
- [docs/DESIGN_SYSTEM.md](./docs/DESIGN_SYSTEM.md) — Visual direction, embedded high-resolution mockups, color/typography tokens, `PrivacyBadge` & Spend Pulse variance contracts, and keyboard shortcuts.
- [design/DESIGN_TOKENS.md](./design/DESIGN_TOKENS.md) — Implementation-ready CSS token reference (`tokens.css`).
- [design/mockups/](./design/mockups/) — High-resolution UI mockups:
  - [`dashboard-dark.jpg`](./design/mockups/dashboard-dark.jpg)
  - [`triage-inbox-dark.jpg`](./design/mockups/triage-inbox-dark.jpg)
  - [`spend-pulse-light.jpg`](./design/mockups/spend-pulse-light.jpg)
  - [`privacy-ai-dark.jpg`](./design/mockups/privacy-ai-dark.jpg)

---

## Current Milestone Status

| Issue / Phase | Scope | Status |
|---|---|---|
| **#1** (Phase 0) | Cargo workspace, `CONTRACTS.md`, `design/DESIGN_TOKENS.md`, SQLCipher schema & vault, `network_log`, demo generator | Complete |
| **#2** (Phase 1) | Axum server, household auth & RBAC, accounts/net-worth, transactions CRUD + FTS5 + splits + `op_log` undo | Complete |
| **#3** (Phase 2) | `FinanceConnector` trait, SimpleFIN, Teller BYO, Plaid BYO, CSV/OFX/QFX/QIF, Monarch importer, deduplication | Complete |
| **#4** (Phase 3) | Rules engine, Spend Pulse variance analytics, recurring/transfers, `crates/classify` Decision Models, `crates/insights` Q&A | Complete |
| **#5** (Phase 4) | React 19 + TypeScript SPA implementing the Hearth Design System (Dashboard, Triage, Spend Pulse, Accounts, Rules, Reports, Recurring, Import, Privacy/AI Settings) | Complete |
| **#6** (Phase 5) | Multi-stage `Dockerfile`, `docker-compose.yml`, GitHub Actions CI, and full end-to-end browser verification | **Ready to pick up next on Mac Mini** |

---

## License

Licensed under **AGPL-3.0-only**. See [LICENSE](./LICENSE) for details.