# Hearth Finance — Brand Identity & Logo Design System

This design artifact defines the visual identity, sibling brand architecture, geometric construction, colorways, and production asset manifest for **Hearth Finance**. It pairs directly with [`docs/DESIGN_SYSTEM.md`](./DESIGN_SYSTEM.md) and establishes a unified product family alongside **Hearth Mail**.

---

## 1. Primary Mark & Vector Twin

| Master App Icon (`1024×1024` Transparent Squircle) | Master Vector Mark (`64×64` Scalable SVG) |
| :---: | :---: |
| <img src="../design/brand/hearth-finance-icon.png" alt="Hearth Finance Primary App Icon — Faceted smoked-graphite treasury chalice cradling an emerald-jade and champagne-gold twisting 3D S-ribbon flame inside an obsidian squircle" width="240" /> | <img src="../design/brand/hearth-finance-mark.svg" alt="Hearth Finance Master Vector Mark — Geometric SVG twin of the primary emblem" width="200" /> |
| [`design/brand/hearth-finance-icon.png`](../design/brand/hearth-finance-icon.png) | [`design/brand/hearth-finance-mark.svg`](../design/brand/hearth-finance-mark.svg) |

> **Selected Primary Mark — Concept C (Treasury Prism):** A protective faceted smoked-graphite origami treasury chalice cradling Hearth's signature sculpted 3D twisting S-curve ribbon flame, rendered in luminous **emerald-jade** edged with a subtle **champagne-gold** specular highlight.

---

## 2. Hearth Brand Family Architecture (Hearth Mail ↔ Hearth Finance)

Hearth is a family of local-first, zero-subscription, privacy-sovereign household applications. Both products must read immediately as siblings in a macOS Dock, browser tab strip, or Tailscale home dashboard while remaining unmistakable at `16px`.

| Dimension | Shared Hearth Family DNA | Hearth Mail (Sibling) | Hearth Finance (This Product) |
|---|---|---|---|
| **Container** | Continuous obsidian squircle (`818×818` centered inside `1024×1024`, top specular bevel) | Deep obsidian `#0b0d12` radial ground | Deep obsidian `#080a0f` → `#142126` subtle emerald-tinted radial ground |
| **Origami Architecture** | Faceted smoked-graphite & anodized slate planes converging to a sharp lower apex | Wide, open origami **envelope wings** flaring outward (correspondence & arrival) | Upright, inward-folding **treasury chalice / vault shield** spires (stewardship & protection) |
| **Core Flame Motif** | Sculpted 3D twisting S-curve ribbon rising from the lower apex through the origami cradle | Warm **amber-copper** flame (hearth warmth, human messages) | Luminous **emerald-jade** ribbon with a whisper of **champagne-gold** rim light (calm financial clarity & wealth preservation) |
| **Inline UI Emblem** | Borderless `24×24` geometric SVG (`HearthEmblem.tsx`) paired with `SF Pro Display` wordmark | Brushed-platinum ribbon on smoked-graphite wings | Faceted smoked-graphite chalice + emerald-jade & champagne-gold S-ribbon, scoped via `React.useId()` |

### Why Emerald-Jade + Whisper Champagne-Gold?
- **Direct Token Continuity:** Hearth Finance's UI uses calm monochrome graphite surfaces and reserves emerald (`--green: #4ade9a`, `--confirm-bg: #157556`) strictly for positive financial signal, local privacy trust (`Stays on this server`), and explicit confirmation actions.
- **Anti-Fintech Cliché:** Saturated neon greens and gold coins feel loud and promotional. Pairing cool, mineral emerald-jade with a razor-thin `#f3d89b` champagne-gold edge highlight delivers quiet precision — closer to an anodized mechanical instrument than a consumer banking ad.

---

## 3. Concept Explorations & Selection Rationale

Three disciplined sibling explorations were generated directly from Hearth Mail's geometric grammar and evaluated across dark mode (`#111318`), light mode (`#fbfcfd`), and `16px`–`32px` favicon scales.

| Concept A — Vault Diamond Wings | Concept B — Ascending Origami Peaks | Concept C — Treasury Prism *(Selected)* |
| :---: | :---: | :---: |
| <img src="../design/brand/concepts/concept-a-vault-flame.jpg" alt="Concept A: Faceted Vault Diamond Wings with pure emerald S-ribbon flame" width="220" /> | <img src="../design/brand/concepts/concept-b-ascending-facets.jpg" alt="Concept B: Asymmetric Ascending Origami Peaks with emerald S-ribbon flame" width="220" /> | <img src="../design/brand/concepts/concept-c-treasury-prism.jpg" alt="Concept C: Faceted Treasury Chalice with emerald-jade and champagne-gold S-ribbon flame" width="220" /> |
| [`concept-a-vault-flame.jpg`](../design/brand/concepts/concept-a-vault-flame.jpg) | [`concept-b-ascending-facets.jpg`](../design/brand/concepts/concept-b-ascending-facets.jpg) | [`concept-c-treasury-prism.jpg`](../design/brand/concepts/concept-c-treasury-prism.jpg) |

### Evaluation Summary
- **Concept A (Vault Diamond Wings):** Strongest immediate silhouette match to Hearth Mail, with jewel-faceted diamond wings and a crisp emerald ribbon. *Trade-off:* At `16px–20px` favicon/topbar sizes, the outward-flaring wings read very close to Hearth Mail's open envelope shape, reducing instant product differentiation when both apps sit side-by-side in tabs or a dock.
- **Concept B (Ascending Origami Peaks):** Evokes net-worth growth and Spend Pulse charts through rising asymmetric facets. *Trade-off:* The asymmetric base breaks Hearth's architectural symmetry and shifts visual weight to the lower-right corner, causing the emblem to feel off-balance beside the `Hearth Finance` wordmark.
- **Concept C (Treasury Prism — Selected):** Hits the exact balance of **sibling unity and functional differentiation**:
  1. Preserves Hearth's exact symmetrical centerline, lower apex, and twisting 3D S-curve ribbon.
  2. Transforms the open envelope wings into upright, faceted **treasury chalice spires** that visually *enclose and guard* the flame — symbolizing SQLCipher encryption, read-only bank sync, and household stewardship.
  3. Introduces a refined **champagne-gold specular rim** (`#f3d89b`) along the sunlit edges of the emerald-jade ribbon, giving effortless contrast on both dark `#0e1014` and crisp alabaster `#fbfcfd` surfaces even down to `16px`.

---

## 4. Construction Grid, Clear Space & Scaling Matrix

### Geometric Grid
- **Master App Tile (`1024×1024`):** Follows the Apple/macOS icon grid (`818×818` active squircle centered at `(511.5, 511.5)`, superellipse exponent `n ≈ 4.72`, `103px` transparent outer safe margin on every side).
- **Favicon & Touch Icons (`32×32`, `180×180`):** Tightly cropped around the obsidian squircle (`824×824` source region) so browser tabs and iOS home screen bookmarks maximize visual presence without wasted dead margins.
- **Inline UI Emblem (`24×24` viewBox):** Removes the outer obsidian squircle container so the faceted chalice + twisting flame sits organically inside the `44px` topbar/sidebar lockup and AuthPage header without creating a nested box-in-box effect.

### Clear Space & Lockup Proportions
- Maintain a minimum clear space equal to **25% of the mark height** on all four sides (for example, `5px` around the `20px` sidebar emblem and `6px` around the `24px` AuthPage emblem).
- **Sidebar / Topbar Lockup:** `20px` `<HearthEmblem size={20} />` + `8px` gap + `Hearth Finance` (`SF Pro Display`, `14px`, `font-weight: 600`, `letter-spacing: -0.02em`).
- **Auth & Vault Setup Header:** `24px` `<HearthEmblem size={24} />` + `8px` gap + `Hearth Finance`.

### Scaling Matrix (`16px` – `1024px`)

| Size | Asset / Component | Container | Primary Surface | Notes |
|---|---|---|---|---|
| `16×16` | `public/favicon.svg` | Obsidian squircle | Browser tab strip (1×) | High-contrast emerald ribbon & gold specular edge remain legible |
| `20×20` | `<HearthEmblem size={20} />` | Borderless geometric SVG | AppShell 44px sidebar header | Crisp on dark `#111318` and light `#fbfcfd`; zero box clutter |
| `24×24` | `<HearthEmblem size={24} />` | Borderless geometric SVG | AuthPage / Vault Setup header | Pairs with `Read-Only · SQLCipher` local badge |
| `32×32` | `public/favicon-32.png` | Tight-cropped RGBA squircle | Browser tab fallback / bookmarks | Premultiplied-alpha Lanczos downscale; zero haloing |
| `64×64` | `design/brand/hearth-finance-mark.svg` | Obsidian squircle vector | Docs, vector scaling, SVG favicon | Resolution-independent master vector mark |
| `180×180` | `public/apple-touch-icon.png` | Tight-cropped RGBA squircle | iOS / iPadOS Safari Home Screen | Crisp touch-icon tile for Tailscale mobile bookmarks |
| `512×512` | `public/hearth-finance-icon.png` | Transparent RGBA squircle | PWA / web manifest / README hero | Clean anti-aliased edge on dark & light canvases |
| `1024×1024` | `design/brand/hearth-finance-icon.png` | macOS-grid RGBA squircle | Master archive, macOS / Tauri packaging | Exact `103..920` squircle alignment with Hearth Mail |

---

## 5. Brand Palette & Theme Adaptation

All brand colors map cleanly to Hearth Finance's design tokens in [`design/DESIGN_TOKENS.md`](../design/DESIGN_TOKENS.md) and [`src/styles/tokens.css`](../src/styles/tokens.css).

| Role | Name | Hex / Value | Usage in Mark & UI |
|---|---|---|---|
| **Tile Ground** | Obsidian Core | `#080a0f` → `#0e1218` → `#142126` | Radial squircle tile backdrop with subtle emerald core depth |
| **Chalice Highlight** | Smoked Graphite | `#7c879a` → `#5d6678` | Upper sunlit origami spire ridges & front left bevels |
| **Chalice Shadow** | Anodized Slate | `#2a303b` → `#141820` | Recessed chalice walls, right shadow facets, and lower apex |
| **Flame Core** | Emerald-Jade Bright | `#6ef2be` / `#4ade9a` (`--green`) | Sunlit forward sweep of the twisting 3D S-ribbon flame |
| **Flame Body** | Deep Emerald | `#157556` (`--confirm-bg`) → `#0b4635` | Lower ribbon anchor and recessed inner S-curve turn |
| **Specular Edge** | Champagne Gold | `#fce9b8` → `#f3d89b` → `#d4aa5a` | Razor-thin highlight edge tracing the forward ribbon curves |
| **Light Theme Surface** | Crisp Alabaster | `#fbfcfd` (`--bg-sidebar`) / `#ffffff` | High-contrast backdrop for borderless `HearthEmblem` and dark squircle |

### Light, Dark & Monochrome Adaptation
- **Dark Mode (`#0e1014` / `#111318`):** The anodized graphite chalice receives subtle top/ridge specular strokes (`rgba(255,255,255,0.16–0.22)` and jade bounce `rgba(164,235,204,0.18–0.22)`) so the dark facets never sink into `#111318`.
- **Light Mode (`#fbfcfd` / `#ffffff`):** All chalice facets are watertight with deep slate interiors (`#181d26`–`#38404e`), ensuring strong silhouette contrast against bright alabaster headers with zero transparency leaks.
- **Monochrome / Single-Ink Contexts (Invoices, Terminal Banners, Stamps):** Use the faceted chalice + twisting S-ribbon silhouette in single-tone `#16191e` (on light) or `#f0f2f5` (on dark) with negative-space facet hairlines.

---

## 6. Usage Guidelines (Do / Don't)

### Do
- **Use the provided assets verbatim** — `HearthEmblem` in React UI, `favicon.svg` / `favicon-32.png` / `apple-touch-icon.png` in HTML, and `hearth-finance-icon.png` for app tiles and documentation.
- **Keep gradient IDs instance-scoped** — `HearthEmblem` scopes every `<linearGradient>` via `React.useId()` so rendering multiple emblems (sidebar + mobile drawer + modal) never causes broken gradient URLs.
- **Keep 100% of brand assets local** — serve all SVGs and PNGs directly from `public/` inside the container bundle (`dist/`). Never hotlink external image CDNs.

### Don't
- **Don't recolor the flame to amber-copper** — warm amber-copper belongs to Hearth Mail; Hearth Finance is strictly emerald-jade with champagne-gold rim highlights.
- **Don't wrap `HearthEmblem` inside a second rounded square border** inside the 44px topbar or AuthPage header; use the borderless geometric mark directly beside the wordmark.
- **Don't stretch, rotate, add drop-shadows over the transparent squircle corners, or place busy gradients behind the mark.**
- **Don't push the emerald into neon lime (`#00ff66`) or flood the flame with yellow** — the gold is a subtle edge highlight, never the body fill.

---

## 7. Production Asset Manifest

| Asset Path | Dimensions | Format | Wired In | Purpose |
|---|---|---|---|---|
| [`design/brand/hearth-finance-icon.png`](../design/brand/hearth-finance-icon.png) | `1024×1024` | RGBA PNG | `docs/BRAND_IDENTITY.md`, `README.md` | Master transparent-corner macOS squircle icon |
| [`design/brand/hearth-finance-mark.svg`](../design/brand/hearth-finance-mark.svg) | `64×64` (scalable) | SVG | `docs/BRAND_IDENTITY.md` | Master vector mark (squircle + chalice + S-ribbon) |
| [`design/brand/concepts/concept-a-vault-flame.jpg`](../design/brand/concepts/concept-a-vault-flame.jpg) | `1024×1024` | JPEG | `docs/BRAND_IDENTITY.md` | Exploration A archive (Vault Diamond Wings) |
| [`design/brand/concepts/concept-b-ascending-facets.jpg`](../design/brand/concepts/concept-b-ascending-facets.jpg) | `1024×1024` | JPEG | `docs/BRAND_IDENTITY.md` | Exploration B archive (Ascending Origami Peaks) |
| [`design/brand/concepts/concept-c-treasury-prism.jpg`](../design/brand/concepts/concept-c-treasury-prism.jpg) | `1024×1024` | JPEG | `docs/BRAND_IDENTITY.md` | Exploration C source concept (Selected Primary) |
| [`public/favicon.svg`](../public/favicon.svg) | `64×64` (scalable) | SVG | `index.html`, `Dockerfile` (`dist/favicon.svg`) | Primary crisp browser tab vector favicon |
| [`public/favicon-32.png`](../public/favicon-32.png) | `32×32` | RGBA PNG | `index.html`, `Dockerfile` (`dist/favicon-32.png`) | Raster browser favicon fallback |
| [`public/apple-touch-icon.png`](../public/apple-touch-icon.png) | `180×180` | RGBA PNG | `index.html`, `Dockerfile` (`dist/apple-touch-icon.png`) | iOS / iPadOS home-screen & Safari bookmark icon |
| [`public/hearth-finance-icon.png`](../public/hearth-finance-icon.png) | `512×512` | RGBA PNG | `Dockerfile` (`dist/hearth-finance-icon.png`) | Production web-served app icon |
| [`src/ui/shared/HearthEmblem.tsx`](../src/ui/shared/HearthEmblem.tsx) | `24×24` viewBox | React TSX | `AppShell.tsx` (`20px`), `AuthPage.tsx` (`24px`) | Multi-instance-safe inline geometric UI emblem |
