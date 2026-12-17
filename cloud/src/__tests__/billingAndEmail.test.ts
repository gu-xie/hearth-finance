import { describe, expect, it } from "vitest";
import { createApp } from "../app";
import { sha256Hex } from "../crypto";
import { createResendEmailSender } from "../email";
import { SESSION_COOKIE_NAME } from "../routes/auth";
import { computeStripeSignature, verifyStripeWebhookSignature } from "../routes/billing";
import { InMemoryControlPlaneStore } from "../store";
import type { Env } from "../types";

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    PUBLIC_URL: "https://hearthmoney.app",
    EDITION: "saas",
    STRIPE_SECRET_KEY: "sk_test_123",
    STRIPE_WEBHOOK_SECRET: "whsec_test_secret",
    STRIPE_PRICE_FOUNDING_MEMBER: "price_founding_monthly",
    STRIPE_PRICE_PRO_MANAGED_SYNC: "price_pro_sync_monthly",
    ...overrides,
  };
}

describe("Phase 2: Stripe Billing & Resend Email", () => {
  it("verifies Stripe HMAC-SHA256 webhook signatures and rejects tampered/stale payloads", async () => {
    const now = 1_765_990_000;
    const payload = JSON.stringify({ id: "evt_1", type: "checkout.session.completed" });
    const sig = await computeStripeSignature(String(now), payload, "whsec_test");

    expect(await verifyStripeWebhookSignature(`t=${now},v1=${sig}`, payload, "whsec_test", now)).toBe(true);
    expect(await verifyStripeWebhookSignature(`t=${now},v1=${sig}`, `${payload} `, "whsec_test", now)).toBe(false);
    expect(await verifyStripeWebhookSignature(`t=${now - 400},v1=${sig}`, payload, "whsec_test", now)).toBe(false);
    expect(await verifyStripeWebhookSignature(undefined, payload, "whsec_test", now)).toBe(false);
  });

  it("allows expired-trial household admin to create checkout and activates/cancels via signed webhooks", async () => {
    const store = new InMemoryControlPlaneStore();
    const { user, household } = await store.createUserWithNewHousehold({
      googleSub: "sub-bill",
      email: "bill@example.com",
      displayName: "Bill",
      avatarUrl: null,
      platformRole: "user",
      householdName: "Bill Household",
      maxMembers: 4,
      trialDays: -3, // expired
      comped: false,
    });
    await store.createSession({
      userId: user.id,
      activeHouseholdId: household.id,
      tokenHash: await sha256Hex("sess-bill"),
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });

    const app = createApp({
      store,
      stripeFetch: async () =>
        Response.json({ id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" }),
    });
    const env = makeEnv();
    const headers = {
      host: "hearthmoney.app",
      origin: "https://hearthmoney.app",
      cookie: `${SESSION_COOKIE_NAME}=sess-bill`,
      "content-type": "application/json",
    };

    const checkoutRes = await app.request(
      "https://hearthmoney.app/api/v1/billing/checkout",
      { method: "POST", headers, body: JSON.stringify({ plan: "founding_member" }) },
      env,
    );
    expect(checkoutRes.status).toBe(200);
    expect(await checkoutRes.json()).toMatchObject({
      url: "https://checkout.stripe.com/c/pay/cs_test_1",
    });

    // Unsigned webhook is rejected with 400
    const badWh = await app.request(
      "https://hearthmoney.app/api/v1/webhooks/stripe",
      { method: "POST", body: "{}" },
      env,
    );
    expect(badWh.status).toBe(400);

    // Signed checkout.session.completed activates the household
    const ts = String(Math.floor(Date.now() / 1000));
    const completedPayload = JSON.stringify({
      type: "checkout.session.completed",
      data: {
        object: {
          customer: "cus_123",
          subscription: "sub_123",
          client_reference_id: household.id,
          metadata: { plan_code: "founding_member" },
        },
      },
    });
    const completedSig = await computeStripeSignature(ts, completedPayload, "whsec_test_secret");
    const okWh = await app.request(
      "https://hearthmoney.app/api/v1/webhooks/stripe",
      {
        method: "POST",
        headers: { "stripe-signature": `t=${ts},v1=${completedSig}` },
        body: completedPayload,
      },
      env,
    );
    expect(okWh.status).toBe(200);

    const statusActive = (await (
      await app.request("https://hearthmoney.app/api/v1/billing/status", { headers }, env)
    ).json()) as { subscription_status: string; plan_code: string; entitlement: { is_writable: boolean } };
    expect(statusActive).toMatchObject({
      subscription_status: "active",
      plan_code: "founding_member",
      entitlement: { is_writable: true },
    });

    // Signed customer.subscription.deleted locks household back to read-only
    const deletedPayload = JSON.stringify({
      type: "customer.subscription.deleted",
      data: { object: { id: "sub_123", customer: "cus_123", status: "canceled" } },
    });
    const deletedSig = await computeStripeSignature(ts, deletedPayload, "whsec_test_secret");
    expect(
      (
        await app.request(
          "https://hearthmoney.app/api/v1/webhooks/stripe",
          {
            method: "POST",
            headers: { "stripe-signature": `t=${ts},v1=${deletedSig}` },
            body: deletedPayload,
          },
          env,
        )
      ).status,
    ).toBe(200);

    const statusCanceled = (await (
      await app.request("https://hearthmoney.app/api/v1/billing/status", { headers }, env)
    ).json()) as { subscription_status: string; entitlement: { is_writable: boolean } };
    expect(statusCanceled).toMatchObject({
      subscription_status: "canceled",
      entitlement: { is_writable: false },
    });
  });

  it("sends platform invite emails via Resend HTTP API", async () => {
    const sent: Array<{ url: string; auth: string; body: Record<string, unknown> }> = [];
    const sender = createResendEmailSender("re_test_key", "Hearth Money <invites@hearthmoney.app>", async (url, init) => {
      sent.push({
        url,
        auth: (init.headers as Record<string, string>).Authorization,
        body: JSON.parse(String(init.body)) as Record<string, unknown>,
      });
      return Response.json({ id: "email_1" });
    });

    await sender.sendPlatformInvite({
      to: "alex@example.com",
      publicUrl: "https://hearthmoney.app",
      trialDays: 14,
      comped: false,
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      url: "https://api.resend.com/emails",
      auth: "Bearer re_test_key",
      body: {
        from: "Hearth Money <invites@hearthmoney.app>",
        to: ["alex@example.com"],
        subject: "You're invited to Hearth Money",
      },
    });
  });
});
