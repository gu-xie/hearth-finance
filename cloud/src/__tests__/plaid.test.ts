import { describe, expect, it } from "vitest";
import { createApp } from "../app";
import { sha256Hex } from "../crypto";
import { SESSION_COOKIE_NAME } from "../routes/auth";
import { InMemoryControlPlaneStore } from "../store";
import type { Env } from "../types";

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    PUBLIC_URL: "https://hearthmoney.app",
    EDITION: "saas",
    PLAID_CLIENT_ID: "plaid-client-test",
    PLAID_SECRET: "plaid-secret-test",
    PLAID_ENV: "sandbox",
    ...overrides,
  };
}

describe("Phase 2: Managed Plaid Link & Tier Gating", () => {
  it("blocks beta_trial and founding_member households with 403 plan_upgrade_required", async () => {
    const store = new InMemoryControlPlaneStore();
    const { user, household } = await store.createUserWithNewHousehold({
      googleSub: "sub-trial",
      email: "trial@example.com",
      displayName: "Trial User",
      avatarUrl: null,
      platformRole: "user",
      householdName: "Trial HH",
      maxMembers: 4,
      trialDays: 14,
      comped: false,
    });
    await store.createSession({
      userId: user.id,
      activeHouseholdId: household.id,
      tokenHash: await sha256Hex("sess-trial"),
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });

    const app = createApp({ store });
    const env = makeEnv();
    const headers = {
      host: "hearthmoney.app",
      origin: "https://hearthmoney.app",
      cookie: `${SESSION_COOKIE_NAME}=sess-trial`,
    };

    const status = (await (
      await app.request("https://hearthmoney.app/api/v1/plaid/status", { headers }, env)
    ).json()) as { eligible: boolean };
    expect(status.eligible).toBe(false);

    const linkRes = await app.request(
      "https://hearthmoney.app/api/v1/plaid/link-token",
      { method: "POST", headers },
      env,
    );
    expect(linkRes.status).toBe(403);
    expect(await linkRes.json()).toMatchObject({ code: "plan_upgrade_required" });
  });

  it("allows comped/pro_managed_sync households and forwards access_token to vault without exposing it", async () => {
    const store = new InMemoryControlPlaneStore();
    const { user, household } = await store.createUserWithNewHousehold({
      googleSub: "sub-pro",
      email: "pro@example.com",
      displayName: "Pro User",
      avatarUrl: null,
      platformRole: "user",
      householdName: "Pro HH",
      maxMembers: 4,
      trialDays: null,
      comped: true,
    });
    await store.createSession({
      userId: user.id,
      activeHouseholdId: household.id,
      tokenHash: await sha256Hex("sess-pro"),
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });

    let forwardedBody = "";
    const fakeRelay = {
      idFromName: (id: string) => id as unknown as DurableObjectId,
      get: () =>
        ({
          fetch: async (req: Request) => {
            forwardedBody = await req.text();
            return Response.json({ id: "conn-1" });
          },
        }) as unknown as DurableObjectStub,
    } as unknown as DurableObjectNamespace;

    const app = createApp({
      store,
      plaidFetch: async (url) => {
        if (url.endsWith("/link/token/create")) {
          return Response.json({ link_token: "link-sandbox-abc", expiration: "2026-12-18T00:00:00Z" });
        }
        return Response.json({ access_token: "access-sandbox-TOPSECRET", item_id: "item-123" });
      },
    });
    const env = makeEnv({ VAULT_RELAY: fakeRelay });
    const headers = {
      host: "hearthmoney.app",
      origin: "https://hearthmoney.app",
      cookie: `${SESSION_COOKIE_NAME}=sess-pro`,
      "content-type": "application/json",
    };

    const linkRes = await app.request(
      "https://hearthmoney.app/api/v1/plaid/link-token",
      { method: "POST", headers },
      env,
    );
    expect(linkRes.status).toBe(200);
    expect(await linkRes.json()).toMatchObject({ link_token: "link-sandbox-abc" });

    const exRes = await app.request(
      "https://hearthmoney.app/api/v1/plaid/exchange",
      {
        method: "POST",
        headers,
        body: JSON.stringify({ public_token: "public-sandbox-xyz", institution_name: "Chase" }),
      },
      env,
    );
    expect(exRes.status).toBe(200);
    const exText = await exRes.text();
    expect(exText).toContain("item-123");
    expect(exText).not.toContain("TOPSECRET");
    expect(forwardedBody).toContain("access-sandbox-TOPSECRET");
  });
});
