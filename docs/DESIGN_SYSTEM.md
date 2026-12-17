# Hearth Finance — Visual Mockups & Design System

This document packages the approved visual direction, high-resolution screen mockups, and implementation-ready design token specification for **Hearth Finance**. It aligns directly with `hearth-mail`'s smoked-graphite / frosted-glass aesthetic while introducing finance-specific semantics (**Spend Pulse variance**, **Connection Health**, **Household visibility**, and **Privacy Blur**). For the Hearth Finance logo, sibling brand architecture, favicons, and `HearthEmblem` construction specification, see [`docs/BRAND_IDENTITY.md`](./BRAND_IDENTITY.md).

---

## 1. Visual Mockups (Core Surfaces)

### Dashboard & Cash Flow (Dark — Smoked Graphite)
![Dashboard & Cash Flow (Dark — Smoked Graphite): Net Worth hero & sparkline, Connection Health (SimpleFIN / Teller BYO / Plaid BYO), Sankey Cash Flow, inline Ask Hearth AI with LAN PrivacyBadge, and Upcoming Bills price-hike alerts](../design/mockups/dashboard-dark.jpg)

### Triage Inbox (Dark — Smoked Graphite)
![Triage Inbox (Dark — Smoked Graphite): 3-pane keyboard-first ledger (J/K, V, C, S, Z, ⌘K), structured search, Shared/Private account badges, AI confidence chips, deterministic rule suggestion, and local Decision Breakdown inspector](../design/mockups/triage-inbox-dark.jpg)

### Spend Pulse — Consumption & Variance (Light — Crisp Alabaster)
![Spend Pulse — Consumption & Variance (Light — Crisp Alabaster): Zero manual budget targets; selectable rolling baselines (Last Month / 3-Mo / 6-Mo / Last Year), Pace Adjusted toggle, inline 6-month category sparklines, MoM Delta, Variance % pills, and Variance Drivers](../design/mockups/spend-pulse-light.jpg)

### AI & Privacy Settings — What Left My Server (Dark — Smoked Graphite)
![AI & Privacy Settings — What Left My Server (Dark — Smoked Graphite): Local-Only Mode toggle, Decision Router profile cards with strict PrivacyBadges (On this server / On your network / Blocked), and filterable Network Audit Log](../design/mockups/privacy-ai-dark.jpg)

---

## 2. Design Principles

1. **Calm, Monochrome Chrome — Color Reserved for Meaning**: Surfaces and controls stay smoked graphite (dark) or crisp alabaster (light). Color appears strictly for **financial direction / variance**, **connection health**, and **privacy scope**.
2. **Zero External Assets**: 100% offline native system font stack (`SF Pro`, `-apple-system`, `Segoe UI`, `Inter` fallback only if local) and inline SVGs. No Google Fonts, no external CDNs, no tracking pixels.
3. **Tabular Precision**: Every dollar amount, percentage, delta, timestamp, byte count, and latency (`ms`) uses `font-variant-numeric: tabular-nums` and right alignment in tables.
4. **Observation Over Guilt (Spend Pulse)**: Instead of static planned budgets, surface rolling consumption baselines (`vs Last Month`, `vs 3-Mo Avg`, `vs 6-Mo Avg`, `vs Last Year`), day-of-month pace adjustment, inline 6-month sparklines, and merchant-level variance drivers.
5. **Privacy Visible at Moments of Action**: `PrivacyBadge` appears next to AI classification breakdowns, Ask Hearth AI inputs, AI provider profiles, and in **What Left My Server** — never cluttering idle tables.
6. **Zero-Mouse Triage + Thumb-Friendly Mobile**: Full keyboard triage on desktop (`J/K`, `V`, `C`, `T`, `S`, `X`, `Z`, `⌘K`, `P`, `?`) with a responsive single-column mobile layout and collapsible navigation drawer for phone browsers over Tailscale.

---

## 3. Color & Surface Tokens (`src/styles/tokens.css`)

```css
:root,
[data-theme="dark"] {
  /* Surfaces */
  --bg-canvas: #0e1014;
  --bg-sidebar: #111318;
  --bg-surface: #16191f;
  --bg-surface-hover: rgba(39, 43, 50, 0.82);
  --bg-surface-active: rgba(216, 224, 236, 0.14);
  --bg-elevated: #1f2228;
  --bg-input: rgba(13, 15, 18, 0.86);
  --bg-glass: rgba(22, 24, 29, 0.76);
  --glass-backdrop: blur(18px) saturate(140%);

  /* Specular Hairlines & Borders */
  --specular-top: inset 0 1px 0 rgba(255, 255, 255, 0.085);
  --border-specular: rgba(255, 255, 255, 0.14);
  --border-hairline: rgba(235, 240, 248, 0.085);
  --border-strong: rgba(235, 240, 248, 0.16);
  --focus-ring: 0 0 0 2px rgba(216, 224, 236, 0.45);

  /* Ink & Neutral Focal Accent */
  --text-primary: #f0f2f5;
  --text-secondary: #b7bec9;
  --text-muted: #9aa2b0;
  --text-faint: #6e7684;
  --fg-disabled: #9ba3b0;
  --bg-disabled: #272b33;

  --accent: #6a7280;
  --accent-hover: #5b6370;
  --accent-text: #dde3ed;
  --accent-soft: rgba(216, 224, 236, 0.11);
  --text-on-accent: #ffffff;

  /* Explicit Confirm / Primary Action CTA (Emerald) */
  --confirm-bg: #157556;
  --confirm-hover: #116348;
  --confirm-fg: #f7fffb;

  /* Semantic Finance, Privacy & Status Tokens */
  --green: #4ade9a;
  --green-soft: rgba(74, 222, 154, 0.14);
  --blue: #6cc0f5;
  --blue-soft: rgba(108, 192, 245, 0.14);
  --amber: #f0b44c;
  --amber-soft: rgba(240, 180, 76, 0.15);
  --red: #f98a98;
  --red-soft: rgba(249, 138, 152, 0.15);

  /* Chart Series (Muted, Non-Neon) */
  --chart-income: #4ade9a;
  --chart-savings: #34d399;
  --chart-expense-1: #7b889e;
  --chart-expense-2: #6cc0f5;
  --chart-expense-3: #9aa2b0;
  --chart-expense-4: #f0b44c;
  --chart-grid: rgba(235, 240, 248, 0.06);
}

[data-theme="light"] {
  --bg-canvas: #f5f6f8;
  --bg-sidebar: #fbfcfd;
  --bg-surface: #ffffff;
  --bg-surface-hover: rgba(232, 236, 242, 0.85);
  --bg-surface-active: rgba(45, 51, 61, 0.09);
  --bg-elevated: #ffffff;
  --bg-input: rgba(255, 255, 255, 0.96);
  --bg-glass: rgba(248, 249, 251, 0.80);
  --glass-backdrop: blur(16px) saturate(130%);

  --specular-top: inset 0 1px 0 rgba(255, 255, 255, 0.88);
  --border-specular: rgba(255, 255, 255, 0.92);
  --border-hairline: rgba(22, 26, 34, 0.085);
  --border-strong: rgba(22, 26, 34, 0.16);
  --focus-ring: 0 0 0 2px rgba(45, 51, 61, 0.35);

  --text-primary: #16191e;
  --text-secondary: #404652;
  --text-muted: #515864;
  --text-faint: #7e8694;
  --fg-disabled: #535a66;
  --bg-disabled: #dfe3e9;

  --accent: #2d333d;
  --accent-hover: #1f242c;
  --accent-text: #2d333d;
  --accent-soft: rgba(45, 51, 61, 0.08);
  --text-on-accent: #ffffff;

  --confirm-bg: #0e6b4b;
  --confirm-hover: #0a583d;
  --confirm-fg: #ffffff;

  --green: #0d6949;
  --green-soft: rgba(13, 105, 73, 0.11);
  --blue: #125c8c;
  --blue-soft: rgba(18, 92, 140, 0.11);
  --amber: #854803;
  --amber-soft: rgba(133, 72, 3, 0.12);
  --red: #b01c37;
  --red-soft: rgba(176, 28, 55, 0.11);

  --chart-income: #0d6949;
  --chart-savings: #157556;
  --chart-expense-1: #5a6475;
  --chart-expense-2: #125c8c;
  --chart-expense-3: #8a93a3;
  --chart-expense-4: #b5650d;
  --chart-grid: rgba(22, 26, 34, 0.07);
}
```

---

## 4. Strict Semantic Badge Contracts

### A. `PrivacyBadge` (Mirrors Hearth Mail)
| `PrivacyScope` | CSS Class | Color | Copy |
|---|---|---|---|
| `on_this_host` | `.badge-local` | `--green` on `--green-soft` | `Stays on this server` |
| `on_your_network` | `.badge-lan` | `--blue` on `--blue-soft` | `Stays on your network` |
| `external_host` | `.badge-cloud` | `--amber` on `--amber-soft` | `Sends summary to <host>` |
| `blocked` | `.badge-blocked` | `--amber` on `--amber-soft` | `Blocked by Local-Only Mode` |

### B. Spend Pulse Variance Pills
| Condition | CSS Class | Color | Example |
|---|---|---|---|
| Spending down vs baseline (`<= -5%`) | `.variance-down` | `--green` on `--green-soft` | `-11% ↓` |
| Within normal band (`-5%` to `+5%`) | `.variance-flat` | `--text-secondary` on `--accent-soft` | `+2%` |
| Spending up moderately (`+5%` to `+25%`) | `.variance-up` | `--amber` on `--amber-soft` | `+19% ↑` |
| Significant spike (`> +25%` or price hike) | `.variance-spike` | `--red` on `--red-soft` | `+34% ↑` |

### C. Connection Health & Household Visibility
- **Connection Health**: `Healthy` (`--green` dot), `Needs Reauth` (`--amber` dot + inline Reconnect CTA), `Rate Limited` (`--amber`), `Error` (`--red`).
- **Household Visibility**: `Shared` (subtle `--accent-soft` chip) vs `Private` (subtle `--blue-soft` lock chip; only visible to `owner_user_id`).

---

## 5. Typography, Spacing & Spatial Rhythm

- **Font Stack (Zero Webfonts)**:
  - `--font-display`: `"SF Pro Display", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`
  - `--font-sans`: `"SF Pro Text", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`
  - `--font-mono`: `"SF Mono", ui-monospace, Menlo, Consolas, monospace`
- **Type Scale**: `10px` (`--text-xs` uppercase section headers, `0.06em` tracking), `11px` (`--text-sm` badges/metadata), `12px` (`--text-md` table secondary), `13px` (`--text-base` default body/rows), `14px` (`--text-lg` card titles), `16px` (`--text-xl`), `20px–26px` (hero net worth / KPI figures with `-0.025em` tracking).
- **Layout Rhythm**:
  - Unified **44px** topbar (`--topbar-height: 44px`) aligning sidebar header, main view header, and right inspector header edge-to-edge.
  - Desktop sidebar: `224px` fixed (`#111318` / `#fbfcfd`); collapsible below `1024px` into a frosted-glass slide-over drawer.
  - Triage right inspector: `340px` docked on `>= 1280px`, slide-over sheet on `768px–1279px`, bottom sheet on `< 768px`.
  - Radii: `--radius-xs: 4px`, `--radius-sm: 6px`, `--radius-md: 8px`, `--radius-lg: 12px`, `--radius-pill: 999px`.
- **Motion**: GPU-only (`transform`, `opacity`), fast snappy curves (`90ms` hover/focus, `140ms` selection/panel travel, `180ms` enter), fully respecting `@media (prefers-reduced-motion: reduce)`.

---

## 6. Global Keyboard Shortcuts & Privacy Blur

| Action | Shortcut | Notes |
|---|---|---|
| Command Palette | `⌘K` / `Ctrl+K` | Jump to views, accounts, search, run sync, toggle theme/privacy |
| Focus Search | `/` | Supports structured syntax (`amount:>50 category:dining is:unreviewed`) |
| Toggle Privacy Blur | `P` | Blurs all dollar amounts & balances via `.privacy-blur` (`filter: blur(7px)`) |
| Next / Previous Row | `J` / `K` or `↑` / `↓` | Works in Triage Inbox, Transactions, Spend Pulse, and Rules |
| Mark Reviewed | `V` | Optimistic review with instant `Z` undo toast |
| Categorize | `C` | Opens inline fuzzy category picker |
| Tag / Split / Select | `T` / `S` / `X` | Add tags, open split modal, toggle multi-select |
| Undo Last Action | `Z` | Reverts last `op_log` mutation (review, category, split, bulk edit) |
| Toggle Light / Dark | `L` | Switches `data-theme` immediately |
| Shortcuts HUD | `?` | Frosted-glass overlay listing all shortcuts |

---

## 7. Core Reusable Primitives (`src/ui/shared/`)

- `HearthEmblem` (sibling faceted smoked-graphite treasury chalice + emerald-jade & champagne-gold twisting S-ribbon SVG with `React.useId()`-scoped gradients; see [`docs/BRAND_IDENTITY.md`](./BRAND_IDENTITY.md))
- `AppShell` (unified 44px topbar + responsive sidebar + mobile drawer + command palette + toast stack)
- `MoneyCell` (integer cents -> formatted currency with `.tabular-nums`, optional sign coloring, and automatic `.privacy-blur` support)
- `PrivacyBadge` (`on_this_host` | `on_your_network` | `external_host` | `blocked`)
- `VariancePill` (computes directional arrow + semantic color class from `%` delta)
- `SparklineBars` (pure inline SVG 6-month mini-bar chart for Spend Pulse rows)
- `SankeyChart` (pure inline SVG cash-flow Sankey diagram — zero heavy charting library)
- `KeyboardHint` (`<kbd className="kbd">` keycap chips)
- `Icon` (strict inline SVG icon registry, 14/16/20px)
