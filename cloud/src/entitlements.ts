import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "./routes/auth";
import type { EntitlementSummary, HouseholdRecord } from "./types";

const MS_PER_DAY = 86_400_000;
const READ_ONLY_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function computeEntitlement(
  household: Pick<HouseholdRecord, "subscription_status" | "plan_code" | "trial_ends_at">,
  nowMs: number = Date.now(),
): EntitlementSummary {
  const status = household.subscription_status;
  const planCode = household.plan_code;
  const trialEndsAt = household.trial_ends_at;

  if (status === "comped" || status === "active") {
    return {
      status,
      plan_code: planCode,
      is_writable: true,
      is_trial_expired: false,
      trial_ends_at: trialEndsAt,
      days_remaining: null,
      read_only_reason: null,
    };
  }

  if (status === "trialing") {
    const endsMs = trialEndsAt ? Date.parse(trialEndsAt) : Number.NaN;
    if (Number.isFinite(endsMs) && endsMs > nowMs) {
      const daysRemaining = Math.max(1, Math.ceil((endsMs - nowMs) / MS_PER_DAY));
      return {
        status,
        plan_code: planCode,
        is_writable: true,
        is_trial_expired: false,
        trial_ends_at: trialEndsAt,
        days_remaining: daysRemaining,
        read_only_reason: null,
      };
    }
    return {
      status,
      plan_code: planCode,
      is_writable: false,
      is_trial_expired: true,
      trial_ends_at: trialEndsAt,
      days_remaining: 0,
      read_only_reason:
        "Your 14-day free trial has ended. Viewing and exporting your data remain unlocked; upgrade to resume syncing and edits.",
    };
  }

  return {
    status,
    plan_code: planCode,
    is_writable: false,
    is_trial_expired: false,
    trial_ends_at: trialEndsAt,
    days_remaining: 0,
    read_only_reason:
      "Your household subscription is inactive. Viewing and exporting your data remain unlocked; renew to resume syncing and edits.",
  };
}

function isExemptFromReadOnlyLock(method: string, pathname: string): boolean {
  const upper = method.toUpperCase();
  if (READ_ONLY_METHODS.has(upper)) {
    return true;
  }
  if (pathname === "/api/v1/auth/logout") {
    return true;
  }
  if (pathname.startsWith("/api/v1/export/")) {
    return true;
  }
  if (pathname.startsWith("/api/v1/billing/")) {
    return true;
  }
  if (upper === "DELETE" && pathname === "/api/v1/household") {
    return true;
  }
  return false;
}

/**
 * Enforces the read-only soft lock for expired trials and inactive subscriptions.
 * Reads, JSON/CSV exports, logout, billing, and permanent household deletion remain allowed.
 */
export const enforceWritableEntitlement: MiddlewareHandler<AppEnv> = async (c, next) => {
  const session = c.get("session");
  if (!session) {
    return next();
  }
  const pathname = new URL(c.req.url).pathname;
  if (isExemptFromReadOnlyLock(c.req.method, pathname)) {
    return next();
  }
  const entitlement = computeEntitlement(session.household);
  if (entitlement.is_writable) {
    return next();
  }
  return c.json(
    {
      error: entitlement.read_only_reason ?? "Subscription required to perform this action",
      code: entitlement.is_trial_expired ? "trial_expired" : "subscription_inactive",
      entitlement,
    },
    402,
  );
};
