# Deploying Hearth Money Cloud (`hearthmoney.app`)

This runbook deploys the **Phase 1 Cloudflare Edge Control Plane & Privacy Vault Relay** in `cloud/` (TypeScript + Hono + Durable Objects + Workers Static Assets + Neon PostgreSQL via Hyperdrive).

## Prerequisites

- Cloudflare account with the **Workers Paid** plan ($5/mo, required for Durable Objects & Hyperdrive)
- `hearthmoney.app` active zone on Cloudflare
- [Neon](https://neon.tech) PostgreSQL 17 project (free tier works for Phase 1)
- Google Cloud Console project for OAuth 2.0
- `cf` CLI (`brew install cloudflare/tap/cf`) or `wrangler` (`cd cloud && pnpm install`)

## 1. Provision Neon PostgreSQL & Run Migrations

1. Create a Neon project (e.g. `hearth-money`) and copy both the direct connection string (for migrations) and pooled connection string (for Hyperdrive).
2. Apply the Phase 1 control-plane migration:
   ```bash
   cd cloud
   pnpm install --frozen-lockfile
   MIGRATION_DATABASE_URL="postgres://<user>:<pass>@<neon-direct-host>/neondb?sslmode=require" pnpm db:migrate
   ```

## 2. Create Cloudflare Hyperdrive Binding

1. Create a Hyperdrive config pointing at your Neon pooled URL:
   ```bash
   cd cloud
   npx wrangler hyperdrive create hearth-money-control \
     --connection-string="postgres://<user>:<pass>@<neon-pooled-host>/neondb?sslmode=require"
   ```
2. Uncomment the `hyperdrive` block under `env.production` in `cloud/wrangler.jsonc` and paste the returned Hyperdrive `id`.

## 3. Configure Google Cloud Console OAuth

1. Open **APIs & Services → OAuth consent screen**:
   - User Type: **External**
   - App name: **Hearth Money**
   - Scopes: **`openid`**, **`email`**, **`profile`** only (non-sensitive — **no CASA security audit required**)
   - Authorized domain: `hearthmoney.app`
   - Privacy policy URL: `https://hearthmoney.app/privacy`
   - Terms of service URL: `https://hearthmoney.app/terms`
   - Publish to **In Production** (so Hearth Money's own PostgreSQL allowlist enforces invite-only access rather than Google's 100-user Testing cap).
2. Create an **OAuth 2.0 Client ID** (Web application):
   - Authorized redirect URI: `https://hearthmoney.app/api/v1/auth/google/callback`

## 4. Set Worker Secrets & Deploy

```bash
# 1. Build the React SPA into dist/
pnpm install --frozen-lockfile
pnpm build

# 2. Set production secrets on the Cloudflare Worker
cd cloud
npx wrangler secret put GOOGLE_OAUTH_CLIENT_ID --env production
npx wrangler secret put GOOGLE_OAUTH_CLIENT_SECRET --env production
npx wrangler secret put SUPERADMIN_EMAILS --env production
npx wrangler secret put SESSION_SIGNING_SECRET --env production

# Optional: Managed AI proxy secrets
# npx wrangler secret put PLATFORM_AI_API_KEY --env production

# 3. Deploy to https://hearthmoney.app
npx wrangler deploy --env production
```

Verify:
```bash
curl -sf https://hearthmoney.app/healthz
curl -sf https://hearthmoney.app/api/v1/meta
```

## 5. Pair Your First Privacy Vault

On your Mac or Windows machine:
```bash
cargo build --release -p hearth-vault --features keychain
./target/release/hearth-vault pair --server https://hearthmoney.app --name "Home Mac"
# Open the printed https://hearthmoney.app/#/vault/pair?code=XXXX-XXXX URL and click Confirm
./target/release/hearth-vault run --headless
```

Back up your recovery key once paired:
```bash
./target/release/hearth-vault export-recovery-key
```

## 6. Phase 2 Optional Secrets (Cloud Vault, Stripe, Resend, Plaid)

Set these via `npx wrangler secret put <NAME> --env production` when enabling Phase 2 features:

- **Managed Cloud Vault (Postgres RLS):** Apply `0002_cloud_vault_rls.sql` (included in `pnpm db:migrate`), connect your Rust container using a `NOSUPERUSER NOBYPASSRLS` Postgres role (`hearth_app`), and set `CLOUD_VAULT_ORIGIN` + `CLOUD_VAULT_SHARED_SECRET`.
- **Stripe Billing:** `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (pointing at `https://hearthmoney.app/api/v1/webhooks/stripe`), `STRIPE_PRICE_FOUNDING_MEMBER`, and `STRIPE_PRICE_PRO_MANAGED_SYNC`.
- **Transactional Email (Resend):** `RESEND_API_KEY` and optional `EMAIL_FROM` (defaults to `Hearth Money <invites@hearthmoney.app>`).
- **Managed Plaid Link (`pro_managed_sync` tier only, disabled by default for Phase 1):** Controlled by the server-side `MANAGED_PLAID_ENABLED` variable (defaults to `false` / unset; while off, all `/api/v1/plaid/*` routes and `/api/v1/webhooks/plaid` return `403` with `managed_plaid_disabled` and make no Plaid API calls). When enabling in Phase 2, set `MANAGED_PLAID_ENABLED=true` along with `PLAID_CLIENT_ID`, `PLAID_SECRET`, and `PLAID_ENV` (`sandbox` or `production`).
