import { Hono } from "hono";
import { randomHex, sha256Hex } from "../crypto";
import { generatePairingCode, normalizePairingCode } from "../tunnelProtocol";
import type { VaultAuthContext, VaultOs } from "../types";
import type { AppEnv } from "./auth";
import { requireSession } from "./auth";

const PAIRING_TTL_MS = 10 * 60 * 1000; // 10 minutes

export function extractBearerToken(req: Request): string | null {
  const auth = req.headers.get("authorization");
  if (!auth) return null;
  const match = auth.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();
  return token || null;
}

export async function authenticateVaultBearer(
  c: { req: { raw: Request }; get: (k: "store") => AppEnv["Variables"]["store"] },
): Promise<VaultAuthContext | null> {
  const token = extractBearerToken(c.req.raw);
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  return c.get("store").findActiveVaultByTokenHash(tokenHash);
}

function parseVaultOs(raw: unknown): VaultOs {
  if (raw === "windows") return "windows";
  if (raw === "linux") return "linux";
  return "macos";
}

export function createVaultsRouter() {
  const router = new Hono<AppEnv>();

  // Called by the unauthenticated Mac/Windows `hearth-vault` app to start browser pairing.
  router.post("/pair/init", async (c) => {
    let body: { device_name?: unknown; os?: unknown; app_version?: unknown };
    try {
      body = (await c.req.json()) as {
        device_name?: unknown;
        os?: unknown;
        app_version?: unknown;
      };
    } catch {
      return c.json({ error: "invalid JSON body" }, 400);
    }

    const deviceName =
      typeof body.device_name === "string" && body.device_name.trim()
        ? body.device_name.trim().slice(0, 80)
        : "Hearth Vault";
    const os = parseVaultOs(body.os);
    const appVersion =
      typeof body.app_version === "string" ? body.app_version.trim().slice(0, 32) : "";

    const code = generatePairingCode();
    const pollToken = randomHex(32);
    const [codeHash, tempSecretHash] = await Promise.all([
      sha256Hex(code),
      sha256Hex(pollToken),
    ]);
    const expiresAt = new Date(Date.now() + PAIRING_TTL_MS).toISOString();

    await c.get("store").createPairingCode({
      codeHash,
      tempSecretHash,
      deviceName,
      os,
      appVersion,
      expiresAt,
    });

    const publicUrl = (c.env?.PUBLIC_URL?.trim() || "https://hearthmoney.app").replace(/\/+$/, "");
    return c.json(
      {
        code,
        poll_token: pollToken,
        verification_url: `${publicUrl}/#/vault/pair?code=${encodeURIComponent(code)}`,
        expires_at: expiresAt,
        poll_interval_seconds: 1,
      },
      201,
    );
  });

  // Called by `hearth-vault` until the user confirms pairing in their browser.
  // Mints the raw vault device token ONCE when claimed; never persisted in plaintext.
  router.post("/pair/poll", async (c) => {
    let body: { poll_token?: unknown };
    try {
      body = (await c.req.json()) as { poll_token?: unknown };
    } catch {
      return c.json({ error: "invalid JSON body" }, 400);
    }

    const pollToken = typeof body.poll_token === "string" ? body.poll_token.trim() : "";
    if (!pollToken) {
      return c.json({ error: "poll_token is required" }, 400);
    }

    const tempSecretHash = await sha256Hex(pollToken);
    const rawVaultToken = randomHex(32);
    const newTokenHash = await sha256Hex(rawVaultToken);
    const result = await c.get("store").pollAndConsumePairingCode({
      tempSecretHash,
      newTokenHash,
      nowIso: new Date().toISOString(),
    });

    if (result.status === "not_found") {
      return c.json({ error: "pairing code expired or not found" }, 404);
    }
    if (result.status === "pending") {
      return c.json({ status: "pending" }, 200);
    }

    const publicUrl = (c.env?.PUBLIC_URL?.trim() || "https://hearthmoney.app").replace(/\/+$/, "");
    const wsUrl = publicUrl.replace(/^http/, "ws") + "/api/v1/vault-tunnel";
    return c.json({
      status: "paired",
      vault_token: rawVaultToken,
      tunnel_url: wsUrl,
      vault: result.vault,
    });
  });

  // Called by the logged-in household admin in the browser to approve pairing.
  router.post("/pair/confirm", requireSession, async (c) => {
    const session = c.get("session")!;
    if (session.household_role !== "admin") {
      return c.json({ error: "household admin privileges required to pair a vault" }, 403);
    }

    let body: { code?: unknown; device_name?: unknown };
    try {
      body = (await c.req.json()) as { code?: unknown; device_name?: unknown };
    } catch {
      return c.json({ error: "invalid JSON body" }, 400);
    }

    const normalized = typeof body.code === "string" ? normalizePairingCode(body.code) : "";
    if (!normalized) {
      return c.json({ error: "valid pairing code (XXXX-XXXX) is required" }, 400);
    }
    const deviceNameOverride =
      typeof body.device_name === "string" && body.device_name.trim()
        ? body.device_name.trim().slice(0, 80)
        : undefined;

    const codeHash = await sha256Hex(normalized);
    const vault = await c.get("store").confirmPairingCode({
      codeHash,
      householdId: session.household.id,
      userId: session.user.id,
      deviceNameOverride,
      nowIso: new Date().toISOString(),
    });

    if (!vault) {
      return c.json({ error: "pairing code is invalid, expired, or already claimed" }, 404);
    }

    // Disconnect any previous primary vault tunnel cleanly.
    if (c.env?.VAULT_RELAY) {
      const stub = c.env.VAULT_RELAY.get(c.env.VAULT_RELAY.idFromName(session.household.id));
      await stub.fetch("https://vault-relay.internal/disconnect").catch(() => {});
    }

    return c.json({ ok: true, vault });
  });

  router.get("/", requireSession, async (c) => {
    const session = c.get("session")!;
    const vaults = await c.get("store").listHouseholdVaults(session.household.id);
    let connected = false;
    if (c.env?.VAULT_RELAY) {
      try {
        const stub = c.env.VAULT_RELAY.get(c.env.VAULT_RELAY.idFromName(session.household.id));
        const resp = await stub.fetch("https://vault-relay.internal/status");
        if (resp.ok) {
          const data = (await resp.json()) as { connected?: boolean };
          connected = Boolean(data.connected);
        }
      } catch {
        connected = false;
      }
    }
    return c.json({
      connected,
      vaults: vaults.map((v) => ({
        ...v,
        connected: v.is_primary && !v.revoked_at ? connected : false,
      })),
    });
  });

  // Called by a paired `hearth-vault` agent using its own bearer token during Reset/Unpair.
  router.post("/self/revoke", async (c) => {
    const auth = await authenticateVaultBearer(c);
    if (!auth) {
      return c.json({ error: "invalid or revoked vault token" }, 401);
    }
    await c.get("store").revokeVault(auth.household.id, auth.vault.id);
    if (c.env?.VAULT_RELAY) {
      const stub = c.env.VAULT_RELAY.get(c.env.VAULT_RELAY.idFromName(auth.household.id));
      await stub.fetch("https://vault-relay.internal/disconnect").catch(() => {});
    }
    return c.json({ ok: true });
  });

  router.delete("/:id", requireSession, async (c) => {
    const session = c.get("session")!;
    if (session.household_role !== "admin") {
      return c.json({ error: "household admin privileges required" }, 403);
    }
    const vaultId = c.req.param("id");
    const revoked = await c.get("store").revokeVault(session.household.id, vaultId);
    if (!revoked) {
      return c.json({ error: "active vault not found" }, 404);
    }
    if (c.env?.VAULT_RELAY) {
      const stub = c.env.VAULT_RELAY.get(c.env.VAULT_RELAY.idFromName(session.household.id));
      await stub.fetch("https://vault-relay.internal/disconnect").catch(() => {});
    }
    return c.json({ ok: true });
  });

  return router;
}

export function createVaultTunnelRouter() {
  const router = new Hono<AppEnv>();

  router.get("/", async (c) => {
    const auth = await authenticateVaultBearer(c);
    if (!auth) {
      return c.json({ error: "invalid or revoked vault token" }, 401);
    }
    if (!c.env?.VAULT_RELAY) {
      return c.json({ error: "VAULT_RELAY Durable Object is not bound" }, 503);
    }
    await c.get("store").touchVaultLastSeen(auth.vault.id);
    const stub = c.env.VAULT_RELAY.get(c.env.VAULT_RELAY.idFromName(auth.household.id));
    return stub.fetch(
      new Request("https://vault-relay.internal/tunnel/connect", {
        method: "GET",
        headers: c.req.raw.headers,
      }),
    );
  });

  return router;
}
