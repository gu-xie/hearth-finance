import { Hono, type MiddlewareHandler } from "hono";
import { base64UrlDecode, timingSafeEqual } from "../crypto";
import type { Env, HouseholdRecord } from "../types";
import type { AppEnv } from "./auth";
import { requireSession } from "./auth";

export type PlaidFetch = (input: string, init: RequestInit) => Promise<Response>;

const PLAID_WEBHOOK_TOLERANCE_SECONDS = 300;
const PLAID_JWK_CACHE_TTL_MS = 15 * 60 * 1000;
const PLAID_JWK_CACHE_MAX_ENTRIES = 64;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

/**
 * Managed Plaid is disabled by default for Phase 1. Set `MANAGED_PLAID_ENABLED`
 * to `"true"` (or `"1"`) to expose managed Plaid routes and webhooks.
 */
export function isManagedPlaidEnabled(env?: Env): boolean {
  const raw = env?.MANAGED_PLAID_ENABLED?.trim().toLowerCase();
  return raw === "true" || raw === "1";
}

export const requireManagedPlaidEnabled: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!isManagedPlaidEnabled(c.env)) {
    return c.json({ error: "Managed Plaid is disabled.", code: "managed_plaid_disabled" }, 403);
  }
  await next();
};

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
  router.use("*", requireManagedPlaidEnabled);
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

    // Never return raw `access_token` to the browser, and never forward platform
    // `PLAID_CLIENT_ID` / `PLAID_SECRET` credentials into household vaults.
    const connectionPayload = JSON.stringify({
      connector_kind: "plaid",
      display_name: displayName,
      credentials: {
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

interface PlaidWebhookJwk extends JsonWebKey {
  alg?: string;
  crv: string;
  kid?: string;
  kty: string;
  use?: string;
  x: string;
  y: string;
  created_at?: number;
  expired_at?: number | null;
}

interface CachedPlaidJwk {
  key: PlaidWebhookJwk;
  expiresAtMs: number;
}

export type PlaidWebhookVerifyResult =
  | { ok: true }
  | { ok: false; status: 401 | 503; error: string; code?: string };

function decodeBase64UrlStrict(segment: string): Uint8Array | null {
  if (!segment || !BASE64URL_RE.test(segment) || segment.length % 4 === 1) {
    return null;
  }
  try {
    return base64UrlDecode(segment);
  } catch {
    return null;
  }
}

function decodeJwtJsonObject(segment: string): Record<string, unknown> | null {
  const bytes = decodeBase64UrlStrict(segment);
  if (!bytes) return null;
  try {
    const parsed: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes),
    );
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function isValidPlaidEs256Jwk(
  candidate: unknown,
  expectedKid: string,
  nowSec: number,
): candidate is PlaidWebhookJwk {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return false;
  }
  const key = candidate as Partial<PlaidWebhookJwk>;
  if (key.kty !== "EC" || key.crv !== "P-256") return false;
  if (typeof key.x !== "string" || typeof key.y !== "string" || !key.x || !key.y) return false;
  if (key.alg !== undefined && key.alg !== "ES256") return false;
  if (key.use !== undefined && key.use !== "sig") return false;
  if (key.kid !== undefined && key.kid !== expectedKid) return false;
  if (typeof key.expired_at === "number" && key.expired_at <= nowSec) return false;
  return true;
}

async function fetchPlaidWebhookJwk(params: {
  baseUrl: string;
  clientId: string;
  secret: string;
  kid: string;
  nowSec: number;
  plaidFetch: PlaidFetch;
  cache: Map<string, CachedPlaidJwk>;
}): Promise<PlaidWebhookJwk | null> {
  const { baseUrl, clientId, secret, kid, nowSec, plaidFetch, cache } = params;
  const nowMs = nowSec * 1000;
  const cacheKey = `${baseUrl}:${kid}`;
  const cached = cache.get(cacheKey);
  if (cached) {
    if (cached.expiresAtMs > nowMs && isValidPlaidEs256Jwk(cached.key, kid, nowSec)) {
      return cached.key;
    }
    cache.delete(cacheKey);
  }

  let resp: Response;
  try {
    resp = await plaidFetch(`${baseUrl}/webhook_verification_key/get`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: clientId,
        secret,
        key_id: kid,
      }),
    });
  } catch {
    return null;
  }
  if (!resp.ok) {
    return null;
  }

  let data: { key?: unknown };
  try {
    data = (await resp.json()) as { key?: unknown };
  } catch {
    return null;
  }
  if (!isValidPlaidEs256Jwk(data.key, kid, nowSec)) {
    return null;
  }

  const defaultExpiryMs = nowMs + PLAID_JWK_CACHE_TTL_MS;
  const keyExpiryMs =
    typeof data.key.expired_at === "number" ? data.key.expired_at * 1000 : defaultExpiryMs;
  const expiresAtMs = Math.min(defaultExpiryMs, keyExpiryMs);
  if (expiresAtMs > nowMs) {
    if (cache.size >= PLAID_JWK_CACHE_MAX_ENTRIES) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) {
        cache.delete(oldestKey);
      }
    }
    cache.set(cacheKey, { key: data.key, expiresAtMs });
  }
  return data.key;
}

export async function verifyPlaidWebhook(params: {
  header: string | undefined;
  rawBodyBytes: Uint8Array;
  env: Env;
  plaidFetch: PlaidFetch;
  keyCache: Map<string, CachedPlaidJwk>;
  nowSec?: number;
}): Promise<PlaidWebhookVerifyResult> {
  const { header, rawBodyBytes, env, plaidFetch, keyCache } = params;
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  const token = header?.trim();
  if (!token) {
    return { ok: false, status: 401, error: "missing Plaid-Verification header" };
  }

  const parts = token.split(".");
  if (parts.length !== 3) {
    return { ok: false, status: 401, error: "malformed Plaid-Verification JWT" };
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const headerObj = decodeJwtJsonObject(headerB64);
  const claimsObj = decodeJwtJsonObject(payloadB64);
  const signature = decodeBase64UrlStrict(sigB64);
  if (!headerObj || !claimsObj || !signature) {
    return { ok: false, status: 401, error: "malformed Plaid-Verification JWT" };
  }

  if (headerObj.alg !== "ES256") {
    return { ok: false, status: 401, error: "unsupported Plaid-Verification algorithm" };
  }
  const kid = typeof headerObj.kid === "string" ? headerObj.kid.trim() : "";
  if (!kid) {
    return { ok: false, status: 401, error: "missing Plaid-Verification key id" };
  }

  if (typeof claimsObj.iat !== "number" || !Number.isFinite(claimsObj.iat)) {
    return { ok: false, status: 401, error: "missing or invalid iat claim" };
  }
  if (Math.abs(nowSec - claimsObj.iat) > PLAID_WEBHOOK_TOLERANCE_SECONDS) {
    return {
      ok: false,
      status: 401,
      error: "Plaid-Verification token is outside the allowed time window",
    };
  }
  if (typeof claimsObj.request_body_sha256 !== "string" || !claimsObj.request_body_sha256) {
    return { ok: false, status: 401, error: "missing request_body_sha256 claim" };
  }
  if (signature.byteLength !== 64) {
    return { ok: false, status: 401, error: "invalid Plaid-Verification signature" };
  }

  const clientId = env.PLAID_CLIENT_ID?.trim();
  const secret = env.PLAID_SECRET?.trim();
  if (!clientId || !secret) {
    return {
      ok: false,
      status: 503,
      error: "Managed Plaid is not configured",
      code: "plaid_unconfigured",
    };
  }

  const { baseUrl } = plaidBaseUrl(env);
  const jwk = await fetchPlaidWebhookJwk({
    baseUrl,
    clientId,
    secret,
    kid,
    nowSec,
    plaidFetch,
    cache: keyCache,
  });
  if (!jwk) {
    return { ok: false, status: 401, error: "unable to verify Plaid webhook key" };
  }

  let validSignature = false;
  try {
    const publicJwk: JsonWebKey = {
      kty: jwk.kty,
      crv: jwk.crv,
      x: jwk.x,
      y: jwk.y,
      ...(jwk.alg ? { alg: jwk.alg } : {}),
      ...(jwk.use ? { use: jwk.use } : {}),
    };
    const cryptoKey = await crypto.subtle.importKey(
      "jwk",
      publicJwk,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    validSignature = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      cryptoKey,
      signature,
      new TextEncoder().encode(`${headerB64}.${payloadB64}`),
    );
  } catch {
    validSignature = false;
  }
  if (!validSignature) {
    return { ok: false, status: 401, error: "invalid Plaid-Verification signature" };
  }

  const expectedHash = await sha256HexBytes(rawBodyBytes);
  if (!timingSafeEqual(claimsObj.request_body_sha256.toLowerCase(), expectedHash)) {
    return { ok: false, status: 401, error: "Plaid-Verification body hash mismatch" };
  }

  return { ok: true };
}

export function createPlaidWebhookRouter(plaidFetch: PlaidFetch = fetch) {
  const router = new Hono<AppEnv>();
  const keyCache = new Map<string, CachedPlaidJwk>();
  router.use("*", requireManagedPlaidEnabled);

  router.post("/", async (c) => {
    const env = c.env ?? {};
    const rawBodyBytes = new Uint8Array(await c.req.arrayBuffer());
    const verification = await verifyPlaidWebhook({
      header: c.req.header("plaid-verification"),
      rawBodyBytes,
      env,
      plaidFetch,
      keyCache,
    });
    if (!verification.ok) {
      return c.json(
        verification.code
          ? { error: verification.error, code: verification.code }
          : { error: verification.error },
        verification.status,
      );
    }

    let body: { webhook_type?: unknown; webhook_code?: unknown; item_id?: unknown };
    try {
      body = JSON.parse(new TextDecoder("utf-8").decode(rawBodyBytes)) as {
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
