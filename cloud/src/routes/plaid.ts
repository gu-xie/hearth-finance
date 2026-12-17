import { Hono } from "hono";
import type { Env, HouseholdRecord } from "../types";
import type { AppEnv } from "./auth";
import { requireSession } from "./auth";

export type PlaidFetch = (input: string, init: RequestInit) => Promise<Response>;

function plaidBaseUrl(env?: Env): { environment: "sandbox" | "production"; baseUrl: string } {
  const raw = env?.PLAID_ENV?.trim().toLowerCase();
  if (raw === "production") {
    return { environment: "production", baseUrl: "https://production.plaid.com" };
  }
  return { environment: "sandbox", baseUrl: "https://sandbox.plaid.com" };
}

/**
 * Managed Plaid carries per-connection recurring COGS, so it is strictly gated
 * to active `pro_managed_sync` subscribers or explicitly `comped` households.
 */
export function hasManagedPlaidEntitlement(
  household: Pick<HouseholdRecord, "subscription_status" | "plan_code">,
): boolean {
  if (household.subscription_status === "comped") return true;
  return (
    household.subscription_status === "active" && household.plan_code === "pro_managed_sync"
  );
}

export function createPlaidRouter(plaidFetch: PlaidFetch = fetch) {
  const router = new Hono<AppEnv>();
  router.use("*", requireSession);

  router.get("/status", (c) => {
    const session = c.get("session")!;
    const env = c.env ?? {};
    const configured = Boolean(env.PLAID_CLIENT_ID?.trim() && env.PLAID_SECRET?.trim());
    const { environment } = plaidBaseUrl(env);
    const eligible = hasManagedPlaidEntitlement(session.household);
    return c.json({
      configured,
      environment,
      eligible,
      reason: eligible
        ? null
        : "Managed Plaid Link requires the Pro Managed Sync plan (BYO SimpleFIN & imports remain available on all plans).",
    });
  });

  router.post("/link-token", async (c) => {
    const session = c.get("session")!;
    if (!hasManagedPlaidEntitlement(session.household)) {
      return c.json(
        {
          error: "Managed Plaid Link requires the Pro Managed Sync plan.",
          code: "plan_upgrade_required",
          required_plan: "pro_managed_sync",
        },
        403,
      );
    }
    const env = c.env ?? {};
    const clientId = env.PLAID_CLIENT_ID?.trim();
    const secret = env.PLAID_SECRET?.trim();
    if (!clientId || !secret) {
      return c.json({ error: "Managed Plaid is not configured", code: "plaid_unconfigured" }, 503);
    }
    const { baseUrl } = plaidBaseUrl(env);
    const publicUrl = (env.PUBLIC_URL?.trim() || "https://hearthmoney.app").replace(/\/+$/, "");

    const resp = await plaidFetch(`${baseUrl}/link/token/create`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: clientId,
        secret,
        client_name: "Hearth Money",
        language: "en",
        country_codes: ["US"],
        products: ["transactions"],
        user: { client_user_id: session.user.id },
        webhook: `${publicUrl}/api/v1/webhooks/plaid`,
      }),
    });
    if (!resp.ok) {
      return c.json({ error: `Plaid link token creation failed (HTTP ${resp.status})` }, 502);
    }
    const data = (await resp.json()) as { link_token?: string; expiration?: string };
    return c.json({ link_token: data.link_token, expiration: data.expiration });
  });

  router.post("/exchange", async (c) => {
    const session = c.get("session")!;
    if (!hasManagedPlaidEntitlement(session.household)) {
      return c.json(
        {
          error: "Managed Plaid Link requires the Pro Managed Sync plan.",
          code: "plan_upgrade_required",
          required_plan: "pro_managed_sync",
        },
        403,
      );
    }
    const env = c.env ?? {};
    const clientId = env.PLAID_CLIENT_ID?.trim();
    const secret = env.PLAID_SECRET?.trim();
    if (!clientId || !secret) {
      return c.json({ error: "Managed Plaid is not configured", code: "plaid_unconfigured" }, 503);
    }

    let body: { public_token?: unknown; institution_name?: unknown };
    try {
      body = (await c.req.json()) as { public_token?: unknown; institution_name?: unknown };
    } catch {
      return c.json({ error: "invalid JSON body" }, 400);
    }
    const publicToken = typeof body.public_token === "string" ? body.public_token.trim() : "";
    if (!publicToken) {
      return c.json({ error: "public_token is required" }, 400);
    }
    const displayName =
      typeof body.institution_name === "string" && body.institution_name.trim()
        ? body.institution_name.trim().slice(0, 80)
        : "Plaid Bank Connection";

    const { environment, baseUrl } = plaidBaseUrl(env);
    const exchangeResp = await plaidFetch(`${baseUrl}/item/public_token/exchange`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: clientId,
        secret,
        public_token: publicToken,
      }),
    });
    if (!exchangeResp.ok) {
      return c.json({ error: `Plaid token exchange failed (HTTP ${exchangeResp.status})` }, 502);
    }
    const exchanged = (await exchangeResp.json()) as { access_token?: string; item_id?: string };
    if (!exchanged.access_token || !exchanged.item_id) {
      return c.json({ error: "Plaid exchange response missing credentials" }, 502);
    }

    // Never return raw `access_token` to the browser; provision the connection directly inside the vault.
    const connectionPayload = JSON.stringify({
      connector_kind: "plaid",
      display_name: displayName,
      credentials: {
        client_id: clientId,
        secret,
        access_token: exchanged.access_token,
      },
      config: {
        environment,
        item_id: exchanged.item_id,
        managed: true,
      },
    });

    const headers = new Headers({
      "Content-Type": "application/json",
      "x-hearth-target-path": "/api/v1/connections",
      "x-hearth-target-query": "",
      "x-hearth-target-method": "POST",
      "x-hearth-household-id": session.household.id,
      "x-hearth-user-id": session.user.id,
      "x-hearth-user-email": session.user.email,
      "x-hearth-user-name": session.user.display_name,
      "x-hearth-user-role": session.household_role,
    });

    if (session.household.storage_mode === "cloud_vault" && env.CLOUD_VAULT_ORIGIN?.trim()) {
      if (env.CLOUD_VAULT_SHARED_SECRET?.trim()) {
        headers.set("x-hearth-tunnel-secret", env.CLOUD_VAULT_SHARED_SECRET.trim());
      }
      const res = await plaidFetch(
        `${env.CLOUD_VAULT_ORIGIN.trim().replace(/\/+$/, "")}/api/v1/connections`,
        { method: "POST", headers, body: connectionPayload },
      );
      if (!res.ok) {
        return c.json({ error: "failed to save Plaid connection in Cloud Vault" }, 502);
      }
      return c.json({ ok: true, item_id: exchanged.item_id, display_name: displayName });
    }

    if (!env.VAULT_RELAY) {
      return c.json({ error: "Privacy Vault relay is unavailable", code: "vault_offline" }, 503);
    }
    const stub = env.VAULT_RELAY.get(env.VAULT_RELAY.idFromName(session.household.id));
    const saveRes = await stub.fetch(
      new Request("https://vault-relay.internal/proxy", {
        method: "POST",
        headers,
        body: connectionPayload,
      }),
    );
    if (!saveRes.ok) {
      return c.json(
        {
          error: "Your Privacy Vault must be online to store the newly linked Plaid connection.",
          code: "vault_offline",
        },
        503,
      );
    }

    return c.json({ ok: true, item_id: exchanged.item_id, display_name: displayName });
  });

  return router;
}

export function createPlaidWebhookRouter() {
  const router = new Hono<AppEnv>();

  router.post("/", async (c) => {
    const env = c.env ?? {};
    const { environment } = plaidBaseUrl(env);
    if (environment === "production" && !c.req.header("plaid-verification")) {
      return c.json({ error: "missing Plaid-Verification header" }, 401);
    }
    let body: { webhook_type?: unknown; webhook_code?: unknown; item_id?: unknown };
    try {
      body = (await c.req.json()) as {
        webhook_type?: unknown;
        webhook_code?: unknown;
        item_id?: unknown;
      };
    } catch {
      return c.json({ error: "invalid JSON body" }, 400);
    }
    return c.json({
      received: true,
      webhook_type: typeof body.webhook_type === "string" ? body.webhook_type : "unknown",
      webhook_code: typeof body.webhook_code === "string" ? body.webhook_code : "unknown",
    });
  });

  return router;
}
