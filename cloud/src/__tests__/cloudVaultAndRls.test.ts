import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createApp } from "../app";
import { sha256Hex } from "../crypto";
import { SESSION_COOKIE_NAME } from "../routes/auth";
import { InMemoryControlPlaneStore } from "../store";
import type { Env } from "../types";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cloudRoot = path.resolve(__dirname, "..", "..");

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    PUBLIC_URL: "https://hearthmoney.app",
    EDITION: "saas",
    CLOUD_VAULT_ORIGIN: "https://vault-engine.internal",
    CLOUD_VAULT_SHARED_SECRET: "shared-engine-secret",
    ...overrides,
  };
}

describe("Phase 2: Cloud Vault RLS schema & routing", () => {
  it("enforces FORCE ROW LEVEL SECURITY and tsvector search in 0002_cloud_vault_rls.sql", () => {
    const sql = fs.readFileSync(
      path.join(cloudRoot, "migrations", "0002_cloud_vault_rls.sql"),
      "utf8",
    );
    const tenantTables = [
      "tenant_secrets",
      "connections",
      "accounts",
      "account_balances",
      "categories",
      "tags",
      "transactions",
      "transaction_tags",
      "rules",
      "category_baselines",
      "recurring_series",
      "saved_reports",
      "op_log",
      "network_log",
    ];
    for (const tbl of tenantTables) {
      expect(sql).toContain(`CREATE TABLE IF NOT EXISTS ${tbl}`);
      expect(sql).toContain(`'${tbl}'`);
    }
    expect(sql).toContain("ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("FORCE ROW LEVEL SECURITY");
    expect(sql).toContain("current_setting(''app.current_household_id'', true)");
    expect(sql).toContain("to_tsvector");
    expect(sql).toContain("USING GIN(search_vector)");
  });

  it("advertises cloud_vault when configured, switches storage_mode, and forwards with tenant headers", async () => {
    const store = new InMemoryControlPlaneStore();
    const { user, household } = await store.createUserWithNewHousehold({
      googleSub: "sub-cv",
      email: "cv@example.com",
      displayName: "Cloud User",
      avatarUrl: null,
      platformRole: "user",
      householdName: "Cloud Household",
      maxMembers: 4,
      trialDays: 14,
      comped: false,
    });
    await store.createSession({
      userId: user.id,
      activeHouseholdId: household.id,
      tokenHash: await sha256Hex("sess-cv"),
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });

    const seen: Array<{ url: string; hh: string | null; user: string | null; secret: string | null }> = [];
    const app = createApp({
      store,
      cloudVaultFetch: async (req) => {
        seen.push({
          url: req.url,
          hh: req.headers.get("x-hearth-household-id"),
          user: req.headers.get("x-hearth-user-id"),
          secret: req.headers.get("x-hearth-tunnel-secret"),
        });
        return Response.json([{ id: "acct-cloud-1" }]);
      },
    });
    const env = makeEnv();
    const headers = {
      host: "hearthmoney.app",
      origin: "https://hearthmoney.app",
      cookie: `${SESSION_COOKIE_NAME}=sess-cv`,
      "content-type": "application/json",
    };

    const metaRes = await app.request("https://hearthmoney.app/api/v1/meta", {}, env);
    expect(await metaRes.json()).toMatchObject({
      storage_modes: ["privacy_vault", "cloud_vault"],
    });

    // Switch household storage mode to cloud_vault
    const switchRes = await app.request(
      "https://hearthmoney.app/api/v1/household/storage-mode",
      { method: "PATCH", headers, body: JSON.stringify({ storage_mode: "cloud_vault" }) },
      env,
    );
    expect(switchRes.status).toBe(200);
    expect(await switchRes.json()).toEqual({ ok: true, storage_mode: "cloud_vault" });

    // Requests now route straight to CLOUD_VAULT_ORIGIN with tenant + secret headers
    const acctRes = await app.request("https://hearthmoney.app/api/v1/accounts", { headers }, env);
    expect(acctRes.status).toBe(200);
    expect(await acctRes.json()).toEqual([{ id: "acct-cloud-1" }]);
    expect(seen[0]).toEqual({
      url: "https://vault-engine.internal/api/v1/accounts",
      hh: household.id,
      user: user.id,
      secret: "shared-engine-secret",
    });
  });
});
