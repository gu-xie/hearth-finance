import type { Context, MiddlewareHandler } from "hono";
import { Hono } from "hono";
import {
  base64UrlDecode,
  base64UrlEncode,
  normalizeEmail,
  parseSuperadminEmails,
  pkceS256Challenge,
  randomBase64Url,
  randomHex,
  sha256Hex,
  timingSafeEqual,
} from "../crypto";
import { computeEntitlement } from "../entitlements";
import type { ControlPlaneStore } from "../store";
import type { Env, GoogleOAuthClient, SessionContext } from "../types";

export const SESSION_COOKIE_NAME = "hearth_session";
export const OAUTH_STATE_COOKIE_NAME = "hearth_oauth_state";
const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const SESSION_TTL_SECONDS = 14 * 24 * 60 * 60; // 14 days
const OAUTH_STATE_TTL_SECONDS = 10 * 60; // 10 minutes

export interface AppVariables {
  session?: SessionContext;
  store: ControlPlaneStore;
}

export type AppEnv = {
  Bindings: Env;
  Variables: AppVariables;
};

interface OAuthStatePayload {
  state: string;
  nonce: string;
  code_verifier: string;
  next: string;
}

function getCookie(req: Request, name: string): string | null {
  const raw = req.headers.get("cookie");
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const trimmed = part.trim();
    const prefix = `${name}=`;
    if (trimmed.startsWith(prefix)) {
      const val = trimmed.slice(prefix.length).trim();
      return val || null;
    }
  }
  return null;
}

function isSecureCookie(env: Env, req: Request): boolean {
  const pub = env.PUBLIC_URL?.trim();
  if (pub) return pub.startsWith("https://");
  return req.url.startsWith("https://");
}

function formatCookie(
  name: string,
  value: string,
  maxAgeSeconds: number,
  secure: boolean,
  sameSite: "Lax" | "Strict" = "Lax",
): string {
  const parts = [
    `${name}=${value}`,
    "HttpOnly",
    `SameSite=${sameSite}`,
    "Path=/",
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

function sanitizeNextPath(raw: string | undefined): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) {
    return "/";
  }
  return raw;
}

function publicBaseUrl(env: Env): string {
  return (env.PUBLIC_URL?.trim() || "https://hearthmoney.app").replace(/\/+$/, "");
}

export async function resolveSessionFromRequest(c: Context<AppEnv>): Promise<SessionContext | null> {
  const rawToken = getCookie(c.req.raw, SESSION_COOKIE_NAME);
  if (!rawToken) return null;
  const tokenHash = await sha256Hex(rawToken);
  const store = c.get("store");
  return store.findSessionByTokenHash(tokenHash, new Date().toISOString());
}

export const requireSession: MiddlewareHandler<AppEnv> = async (c, next) => {
  const session = await resolveSessionFromRequest(c);
  if (!session) {
    return c.json({ error: "authentication required" }, 401);
  }
  c.set("session", session);
  return next();
};

export function createAuthRouter(oauthClient: GoogleOAuthClient) {
  const router = new Hono<AppEnv>();

  router.get("/status", async (c) => {
    const session = await resolveSessionFromRequest(c);
    const publicUrl = publicBaseUrl(c.env ?? {});
    const googleConfigured = Boolean(
      c.env?.GOOGLE_OAUTH_CLIENT_ID?.trim() && c.env?.GOOGLE_OAUTH_CLIENT_SECRET?.trim(),
    );
    return c.json({
      edition: "saas",
      auth_mode: "google_oauth",
      invite_only: true,
      setup_required: false,
      vault_locked: false,
      demo_mode: false,
      google_configured: googleConfigured,
      public_url: publicUrl,
      current_user: session
        ? {
            id: session.user.id,
            email: session.user.email,
            display_name: session.user.display_name,
            avatar_url: session.user.avatar_url,
            role: session.household_role,
            platform_role: session.user.platform_role,
            created_at: session.user.created_at,
            updated_at: session.user.updated_at,
          }
        : null,
      household: session
        ? {
            id: session.household.id,
            name: session.household.name,
            storage_mode: session.household.storage_mode,
            plan_code: session.household.plan_code,
            subscription_status: session.household.subscription_status,
            trial_ends_at: session.household.trial_ends_at,
            max_members: session.household.max_members,
          }
        : null,
      entitlement: session ? computeEntitlement(session.household) : null,
    });
  });

  router.get("/me", requireSession, (c) => {
    const session = c.get("session")!;
    return c.json({
      id: session.user.id,
      email: session.user.email,
      display_name: session.user.display_name,
      avatar_url: session.user.avatar_url,
      role: session.household_role,
      platform_role: session.user.platform_role,
      household_id: session.household.id,
      created_at: session.user.created_at,
      updated_at: session.user.updated_at,
    });
  });

  router.post("/logout", async (c) => {
    const rawToken = getCookie(c.req.raw, SESSION_COOKIE_NAME);
    if (rawToken) {
      const tokenHash = await sha256Hex(rawToken);
      await c.get("store").deleteSessionByTokenHash(tokenHash);
    }
    const secure = isSecureCookie(c.env ?? {}, c.req.raw);
    c.header("Set-Cookie", formatCookie(SESSION_COOKIE_NAME, "", 0, secure, "Lax"));
    return c.json({ ok: true });
  });

  router.get("/google/start", async (c) => {
    const clientId = c.env?.GOOGLE_OAUTH_CLIENT_ID?.trim();
    const clientSecret = c.env?.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) {
      return c.json({ error: "Google OAuth is not configured on this server" }, 503);
    }

    const state = randomBase64Url(24);
    const nonce = randomBase64Url(24);
    const codeVerifier = randomBase64Url(32);
    const codeChallenge = await pkceS256Challenge(codeVerifier);
    const nextPath = sanitizeNextPath(c.req.query("next"));
    const redirectUri = `${publicBaseUrl(c.env ?? {})}/api/v1/auth/google/callback`;

    const cookiePayload: OAuthStatePayload = {
      state,
      nonce,
      code_verifier: codeVerifier,
      next: nextPath,
    };
    const encodedCookie = base64UrlEncode(new TextEncoder().encode(JSON.stringify(cookiePayload)));

    const authUrl = new URL(GOOGLE_AUTH_URL);
    authUrl.searchParams.set("client_id", clientId);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("scope", "openid email profile");
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("nonce", nonce);
    authUrl.searchParams.set("code_challenge", codeChallenge);
    authUrl.searchParams.set("code_challenge_method", "S256");
    authUrl.searchParams.set("prompt", "select_account");

    const secure = isSecureCookie(c.env ?? {}, c.req.raw);
    c.header(
      "Set-Cookie",
      formatCookie(OAUTH_STATE_COOKIE_NAME, encodedCookie, OAUTH_STATE_TTL_SECONDS, secure, "Lax"),
    );
    return c.redirect(authUrl.toString(), 302);
  });

  router.get("/google/callback", async (c) => {
    const base = publicBaseUrl(c.env ?? {});
    const secure = isSecureCookie(c.env ?? {}, c.req.raw);
    const clearStateCookie = () => {
      c.header(
        "Set-Cookie",
        formatCookie(OAUTH_STATE_COOKIE_NAME, "", 0, secure, "Lax"),
        { append: true },
      );
    };

    const oauthError = c.req.query("error");
    if (oauthError) {
      clearStateCookie();
      return c.redirect(`${base}/?auth_error=${encodeURIComponent(oauthError)}`, 302);
    }

    const code = c.req.query("code")?.trim();
    const state = c.req.query("state")?.trim();
    const rawStateCookie = getCookie(c.req.raw, OAUTH_STATE_COOKIE_NAME);
    clearStateCookie();

    if (!code || !state || !rawStateCookie) {
      return c.redirect(`${base}/?auth_error=invalid_state`, 302);
    }

    let parsedState: OAuthStatePayload;
    try {
      parsedState = JSON.parse(
        new TextDecoder().decode(base64UrlDecode(rawStateCookie)),
      ) as OAuthStatePayload;
    } catch {
      return c.redirect(`${base}/?auth_error=invalid_state`, 302);
    }

    if (!parsedState.state || !timingSafeEqual(state, parsedState.state)) {
      return c.redirect(`${base}/?auth_error=invalid_state`, 302);
    }

    const clientId = c.env?.GOOGLE_OAUTH_CLIENT_ID?.trim();
    const clientSecret = c.env?.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) {
      return c.redirect(`${base}/?auth_error=oauth_unconfigured`, 302);
    }

    const redirectUri = `${base}/api/v1/auth/google/callback`;
    let identity;
    try {
      identity = await oauthClient.exchangeAndVerify({
        code,
        codeVerifier: parsedState.code_verifier,
        redirectUri,
        expectedNonce: parsedState.nonce,
        clientId,
        clientSecret,
      });
    } catch {
      return c.redirect(`${base}/?auth_error=oauth_failed`, 302);
    }

    if (!identity.email_verified) {
      return c.redirect(`${base}/?auth_error=email_unverified`, 302);
    }

    const email = normalizeEmail(identity.email);
    const store = c.get("store");
    const nowIso = new Date().toISOString();
    const superadmins = parseSuperadminEmails(c.env?.SUPERADMIN_EMAILS);
    const defaultTrialDays = Number(c.env?.DEFAULT_TRIAL_DAYS ?? "14") || 14;
    const maxMembers = Number(c.env?.MAX_HOUSEHOLD_MEMBERS ?? "4") || 4;

    let userId: string;
    let householdId: string;

    // 1. Existing user anchored by Google `sub`.
    const existingUser = await store.findUserByGoogleSub(identity.sub);
    if (existingUser) {
      await store.updateUserLogin(existingUser.id, identity.name, identity.picture);
      const membership = await store.findPrimaryMembershipForUser(existingUser.id);
      if (!membership) {
        return c.redirect(
          `${base}/?auth_error=no_household&email=${encodeURIComponent(email)}`,
          302,
        );
      }
      userId = existingUser.id;
      householdId = membership.household.id;
    } else if (superadmins.has(email)) {
      // 2. Bootstrapped platform superadmin.
      const created = await store.createUserWithNewHousehold({
        googleSub: identity.sub,
        email,
        displayName: identity.name,
        avatarUrl: identity.picture,
        platformRole: "superadmin",
        householdName: `${identity.name}'s Household`,
        maxMembers,
        trialDays: null,
        comped: true,
      });
      userId = created.user.id;
      householdId = created.household.id;
    } else {
      // 3. Pending household partner invite.
      const hhInvite = await store.findPendingHouseholdInviteByEmail(email, nowIso);
      if (hhInvite) {
        const created = await store.createUserInExistingHousehold({
          googleSub: identity.sub,
          email,
          displayName: identity.name,
          avatarUrl: identity.picture,
          householdId: hhInvite.household_id,
          role: hhInvite.role,
        });
        await store.markHouseholdInviteAccepted(hhInvite.id);
        await store.markWaitlistApprovedByEmail(email);
        userId = created.user.id;
        householdId = created.household.id;
      } else {
        // 4. Pending platform allowlist invite.
        const platformInvite = await store.findPendingPlatformInviteByEmail(email);
        if (!platformInvite) {
          // 5. Reject uninvited account cleanly without creating a user row.
          return c.redirect(
            `${base}/?auth_error=not_invited&email=${encodeURIComponent(email)}`,
            302,
          );
        }
        const created = await store.createUserWithNewHousehold({
          googleSub: identity.sub,
          email,
          displayName: identity.name,
          avatarUrl: identity.picture,
          platformRole: "user",
          householdName: `${identity.name}'s Household`,
          maxMembers,
          trialDays: platformInvite.comped ? null : platformInvite.trial_days || defaultTrialDays,
          comped: platformInvite.comped,
        });
        await store.markPlatformInviteAccepted(platformInvite.id);
        await store.markWaitlistApprovedByEmail(email);
        userId = created.user.id;
        householdId = created.household.id;
      }
    }

    const rawSessionToken = randomHex(32);
    const sessionTokenHash = await sha256Hex(rawSessionToken);
    const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
    await store.createSession({
      userId,
      activeHouseholdId: householdId,
      tokenHash: sessionTokenHash,
      expiresAt,
    });

    c.header(
      "Set-Cookie",
      formatCookie(SESSION_COOKIE_NAME, rawSessionToken, SESSION_TTL_SECONDS, secure, "Lax"),
      { append: true },
    );
    const destination = sanitizeNextPath(parsedState.next);
    return c.redirect(`${base}${destination}`, 302);
  });

  return router;
}
