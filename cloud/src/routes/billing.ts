import { Hono } from "hono";
import { timingSafeEqual } from "../crypto";
import { computeEntitlement } from "../entitlements";
import type { PlanCode, SubscriptionStatus } from "../types";
import type { AppEnv } from "./auth";
import { requireSession } from "./auth";

const STRIPE_API_BASE = "https://api.stripe.com/v1";
const WEBHOOK_TOLERANCE_SECONDS = 300;

export type StripeFetch = (input: string, init: RequestInit) => Promise<Response>;

export async function computeStripeSignature(
  timestamp: string,
  payload: string,
  secret: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${timestamp}.${payload}`),
  );
  return Array.from(new Uint8Array(sigBuf), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function verifyStripeWebhookSignature(
  header: string | undefined,
  payload: string,
  secret: string,
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!header || !secret) return false;
  let timestamp = "";
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const [k, v] = part.split("=", 2).map((s) => s.trim());
    if (k === "t" && v) timestamp = v;
    if (k === "v1" && v) signatures.push(v);
  }
  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum) || signatures.length === 0) return false;
  if (Math.abs(nowSec - tsNum) > WEBHOOK_TOLERANCE_SECONDS) return false;

  const expected = await computeStripeSignature(timestamp, payload, secret);
  return signatures.some((sig) => timingSafeEqual(sig, expected));
}

function mapStripeStatus(raw: unknown): SubscriptionStatus {
  switch (raw) {
    case "active":
      return "active";
    case "trialing":
      return "trialing";
    case "past_due":
    case "unpaid":
    case "incomplete":
      return "past_due";
    default:
      return "canceled";
  }
}

export function createBillingRouter(stripeFetch: StripeFetch = fetch) {
  const router = new Hono<AppEnv>();
  router.use("*", requireSession);

  router.get("/status", (c) => {
    const session = c.get("session")!;
    const env = c.env ?? {};
    const stripeConfigured = Boolean(
      env.STRIPE_SECRET_KEY?.trim() && env.STRIPE_PRICE_FOUNDING_MEMBER?.trim(),
    );
    return c.json({
      stripe_configured: stripeConfigured,
      has_customer: Boolean(session.household.stripe_customer_id),
      plan_code: session.household.plan_code,
      subscription_status: session.household.subscription_status,
      entitlement: computeEntitlement(session.household),
      available_plans: [
        env.STRIPE_PRICE_FOUNDING_MEMBER?.trim() ? "founding_member" : null,
        env.STRIPE_PRICE_PRO_MANAGED_SYNC?.trim() ? "pro_managed_sync" : null,
      ].filter(Boolean),
    });
  });

  // Allowed even when trial is expired so users can subscribe and unlock writes.
  router.post("/checkout", async (c) => {
    const session = c.get("session")!;
    if (session.household_role !== "admin") {
      return c.json({ error: "household admin privileges required for billing" }, 403);
    }
    const env = c.env ?? {};
    const secretKey = env.STRIPE_SECRET_KEY?.trim();
    if (!secretKey) {
      return c.json({ error: "Stripe billing is not configured", code: "stripe_unconfigured" }, 503);
    }

    let body: { plan?: unknown } = {};
    try {
      const text = await c.req.text();
      if (text.trim()) body = JSON.parse(text) as { plan?: unknown };
    } catch {
      return c.json({ error: "invalid JSON body" }, 400);
    }

    const requestedPlan: PlanCode =
      body.plan === "pro_managed_sync" ? "pro_managed_sync" : "founding_member";
    const priceId =
      requestedPlan === "pro_managed_sync"
        ? env.STRIPE_PRICE_PRO_MANAGED_SYNC?.trim()
        : env.STRIPE_PRICE_FOUNDING_MEMBER?.trim();
    if (!priceId) {
      return c.json({ error: `Stripe price for '${requestedPlan}' is not configured` }, 503);
    }

    const publicUrl = (env.PUBLIC_URL?.trim() || "https://hearthmoney.app").replace(/\/+$/, "");
    const form = new URLSearchParams({
      mode: "subscription",
      "line_items[0][price]": priceId,
      "line_items[0][quantity]": "1",
      client_reference_id: session.household.id,
      "metadata[household_id]": session.household.id,
      "metadata[plan_code]": requestedPlan,
      "subscription_data[metadata][household_id]": session.household.id,
      "subscription_data[metadata][plan_code]": requestedPlan,
      success_url: `${publicUrl}/#/settings?billing=success`,
      cancel_url: `${publicUrl}/#/settings?billing=canceled`,
    });
    if (session.household.stripe_customer_id) {
      form.set("customer", session.household.stripe_customer_id);
    } else {
      form.set("customer_email", session.user.email);
    }

    const resp = await stripeFetch(`${STRIPE_API_BASE}/checkout/sessions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secretKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
    });
    if (!resp.ok) {
      return c.json({ error: `Stripe Checkout creation failed (HTTP ${resp.status})` }, 502);
    }
    const data = (await resp.json()) as { id?: string; url?: string };
    return c.json({ id: data.id, url: data.url });
  });

  router.post("/portal", async (c) => {
    const session = c.get("session")!;
    if (session.household_role !== "admin") {
      return c.json({ error: "household admin privileges required for billing" }, 403);
    }
    const env = c.env ?? {};
    const secretKey = env.STRIPE_SECRET_KEY?.trim();
    if (!secretKey) {
      return c.json({ error: "Stripe billing is not configured", code: "stripe_unconfigured" }, 503);
    }
    if (!session.household.stripe_customer_id) {
      return c.json({ error: "no Stripe customer linked to this household yet" }, 400);
    }

    const publicUrl = (env.PUBLIC_URL?.trim() || "https://hearthmoney.app").replace(/\/+$/, "");
    const form = new URLSearchParams({
      customer: session.household.stripe_customer_id,
      return_url: `${publicUrl}/#/settings`,
    });
    const resp = await stripeFetch(`${STRIPE_API_BASE}/billing_portal/sessions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secretKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
    });
    if (!resp.ok) {
      return c.json({ error: `Stripe Billing Portal failed (HTTP ${resp.status})` }, 502);
    }
    const data = (await resp.json()) as { url?: string };
    return c.json({ url: data.url });
  });

  return router;
}

export function createStripeWebhookRouter() {
  const router = new Hono<AppEnv>();

  router.post("/", async (c) => {
    const webhookSecret = c.env?.STRIPE_WEBHOOK_SECRET?.trim();
    if (!webhookSecret) {
      return c.json({ error: "Stripe webhook secret is not configured" }, 503);
    }
    const rawBody = await c.req.text();
    const sigHeader = c.req.header("stripe-signature");
    const valid = await verifyStripeWebhookSignature(sigHeader, rawBody, webhookSecret);
    if (!valid) {
      return c.json({ error: "invalid Stripe webhook signature" }, 400);
    }

    let event: { type?: string; data?: { object?: Record<string, unknown> } };
    try {
      event = JSON.parse(rawBody) as { type?: string; data?: { object?: Record<string, unknown> } };
    } catch {
      return c.json({ error: "invalid webhook JSON" }, 400);
    }

    const obj = event.data?.object ?? {};
    const metadata = (obj.metadata as Record<string, unknown> | undefined) ?? {};
    const store = c.get("store");

    if (event.type === "checkout.session.completed") {
      const customerId = typeof obj.customer === "string" ? obj.customer : "";
      const subId = typeof obj.subscription === "string" ? obj.subscription : null;
      const householdId =
        (typeof obj.client_reference_id === "string" ? obj.client_reference_id : null) ??
        (typeof metadata.household_id === "string" ? metadata.household_id : null);
      const planCode: PlanCode =
        metadata.plan_code === "pro_managed_sync" ? "pro_managed_sync" : "founding_member";
      if (customerId) {
        await store.syncStripeSubscription({
          householdId,
          stripeCustomerId: customerId,
          stripeSubscriptionId: subId,
          status: "active",
          planCode,
        });
      }
    } else if (
      event.type === "customer.subscription.updated" ||
      event.type === "customer.subscription.deleted"
    ) {
      const customerId = typeof obj.customer === "string" ? obj.customer : "";
      const subId = typeof obj.id === "string" ? obj.id : null;
      const householdId = typeof metadata.household_id === "string" ? metadata.household_id : null;
      const status: SubscriptionStatus =
        event.type === "customer.subscription.deleted" ? "canceled" : mapStripeStatus(obj.status);
      const planCode: PlanCode | undefined =
        metadata.plan_code === "pro_managed_sync"
          ? "pro_managed_sync"
          : metadata.plan_code === "founding_member"
            ? "founding_member"
            : undefined;
      if (customerId) {
        await store.syncStripeSubscription({
          householdId,
          stripeCustomerId: customerId,
          stripeSubscriptionId: subId,
          status,
          planCode,
        });
      }
    }

    return c.json({ received: true });
  });

  return router;
}
