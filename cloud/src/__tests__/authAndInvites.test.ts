import { describe, expect, it } from "vitest";
import { createApp } from "../app";
import { pkceS256Challenge } from "../crypto";
import { OAUTH_STATE_COOKIE_NAME, SESSION_COOKIE_NAME } from "../routes/auth";
import { InMemoryControlPlaneStore } from "../store";
import type { Env, GoogleOAuthClient, VerifiedGoogleIdentity } from "../types";

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    PUBLIC_URL: "https://hearthmoney.app",
    EDITION: "saas",
    DEFAULT_TRIAL_DAYS: "14",
    MAX_HOUSEHOLD_MEMBERS: "4",
    SUPERADMIN_EMAILS: "owner@hearthmoney.app",
    GOOGLE_OAUTH_CLIENT_ID: "test-google-client-id",
    GOOGLE_OAUTH_CLIENT_SECRET: "test-google-client-secret",
    ...overrides,
  };
}

function extractSetCookies(res: Response): string[] {
  const h = res.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof h.getSetCookie === "function") {
    return h.getSetCookie();
  }
  const single = res.headers.get("set-cookie");
  return single ? [single] : [];
}

function findCookieValue(setCookies: string[], name: string): string | null {
  for (const header of setCookies) {
    const firstPart = header.split(";")[0]?.trim() ?? "";
    if (firstPart.startsWith(`${name}=`)) {
      return firstPart.slice(name.length + 1);
    }
  }
  return null;
}

async function runGoogleLogin(
  app: ReturnType<typeof createApp>,
  env: Env,
  nextPath = "/",
): Promise<{ callbackRes: Response; sessionCookie: string | null }> {
  const startRes = await app.request(
    `https://hearthmoney.app/api/v1/auth/google/start?next=${encodeURIComponent(nextPath)}`,
    {},
    env,
  );
  expect(startRes.status).toBe(302);
  const loc = new URL(startRes.headers.get("location")!);
  expect(loc.origin).toBe("https://accounts.google.com");
  expect(loc.searchParams.get("scope")).toBe("openid email profile");
  expect(loc.searchParams.get("code_challenge_method")).toBe("S256");
  expect(loc.searchParams.get("redirect_uri")).toBe(
    "https://hearthmoney.app/api/v1/auth/google/callback",
  );

  const stateCookie = findCookieValue(extractSetCookies(startRes), OAUTH_STATE_COOKIE_NAME);
  expect(stateCookie).toBeTruthy();

  const state = loc.searchParams.get("state")!;
  const callbackRes = await app.request(
    `https://hearthmoney.app/api/v1/auth/google/callback?code=mock-auth-code&state=${encodeURIComponent(state)}`,
    {
      headers: {
        cookie: `${OAUTH_STATE_COOKIE_NAME}=${stateCookie}`,
      },
    },
    env,
  );
  const sessionCookie = findCookieValue(extractSetCookies(callbackRes), SESSION_COOKIE_NAME);
  return { callbackRes, sessionCookie };
}

describe("Google OAuth, Invite-Only Whitelist, Waitlist & Household Invites", () => {
  it("computes deterministic RFC 7636 PKCE S256 challenge", async () => {
    const challenge = await pkceS256Challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk");
    expect(challenge).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });

  it("disables legacy password setup and login endpoints in SaaS mode", async () => {
    const store = new InMemoryControlPlaneStore();
    const app = createApp({ store });
    const env = makeEnv();

    const setupRes = await app.request(
      "https://hearthmoney.app/api/v1/auth/setup",
      {
        method: "POST",
        headers: { host: "hearthmoney.app", origin: "https://hearthmoney.app" },
        body: JSON.stringify({ email: "a@b.com", display_name: "A", password: "password123" }),
      },
      env,
    );
    expect(setupRes.status).toBe(403);

    const loginRes = await app.request(
      "https://hearthmoney.app/api/v1/auth/login",
      {
        method: "POST",
        headers: { host: "hearthmoney.app", origin: "https://hearthmoney.app" },
        body: JSON.stringify({ email: "a@b.com", password: "password123" }),
      },
      env,
    );
    expect(loginRes.status).toBe(403);
  });

  it("bootstraps superadmin from SUPERADMIN_EMAILS with a comped household", async () => {
    const store = new InMemoryControlPlaneStore();
    const identity: VerifiedGoogleIdentity = {
      sub: "google-sub-owner",
      email: "owner@hearthmoney.app",
      email_verified: true,
      name: "Owner Admin",
      picture: "https://lh3.googleusercontent.com/avatar.png",
    };
    const oauthClient: GoogleOAuthClient = {
      async exchangeAndVerify() {
        return identity;
      },
    };

    const app = createApp({ store, oauthClient });
    const env = makeEnv();
    const { callbackRes, sessionCookie } = await runGoogleLogin(app, env, "/admin");
    expect(callbackRes.status).toBe(302);
    expect(callbackRes.headers.get("location")).toBe("https://hearthmoney.app/admin");
    expect(sessionCookie).toBeTruthy();

    const statusRes = await app.request(
      "https://hearthmoney.app/api/v1/auth/status",
      { headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionCookie}` } },
      env,
    );
    expect(statusRes.status).toBe(200);
    const status = (await statusRes.json()) as {
      current_user: { email: string; platform_role: string; role: string };
      household: { subscription_status: string; plan_code: string };
    };
    expect(status.current_user).toMatchObject({
      email: "owner@hearthmoney.app",
      platform_role: "superadmin",
      role: "admin",
    });
    expect(status.household).toMatchObject({
      subscription_status: "comped",
      plan_code: "comped",
    });

    // Logout revokes the session cookie.
    const logoutRes = await app.request(
      "https://hearthmoney.app/api/v1/auth/logout",
      {
        method: "POST",
        headers: {
          host: "hearthmoney.app",
          origin: "https://hearthmoney.app",
          cookie: `${SESSION_COOKIE_NAME}=${sessionCookie}`,
        },
      },
      env,
    );
    expect(logoutRes.status).toBe(200);

    const meAfterLogout = await app.request(
      "https://hearthmoney.app/api/v1/auth/me",
      { headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionCookie}` } },
      env,
    );
    expect(meAfterLogout.status).toBe(401);
  });

  it("blocks uninvited Google logins without creating a user and routes to waitlist", async () => {
    const store = new InMemoryControlPlaneStore();
    const oauthClient: GoogleOAuthClient = {
      async exchangeAndVerify() {
        return {
          sub: "google-sub-stranger",
          email: "stranger@example.com",
          email_verified: true,
          name: "Stranger",
          picture: null,
        };
      },
    };
    const app = createApp({ store, oauthClient });
    const env = makeEnv();

    const { callbackRes, sessionCookie } = await runGoogleLogin(app, env);
    expect(callbackRes.status).toBe(302);
    expect(callbackRes.headers.get("location")).toBe(
      "https://hearthmoney.app/?auth_error=not_invited&email=stranger%40example.com",
    );
    expect(sessionCookie).toBeNull();
    expect(store.users.size).toBe(0);
    expect(store.households.size).toBe(0);

    // Stranger can request access on the public waitlist.
    const wlRes = await app.request(
      "https://hearthmoney.app/api/v1/waitlist",
      {
        method: "POST",
        headers: {
          host: "hearthmoney.app",
          origin: "https://hearthmoney.app",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          email: "  STRANGER@Example.com ",
          name: "Stranger",
          note: "Migrating from Monarch",
        }),
      },
      env,
    );
    expect(wlRes.status).toBe(201);
    expect(await wlRes.json()).toMatchObject({
      ok: true,
      already_requested: false,
      email: "stranger@example.com",
      status: "pending",
    });

    // Duplicate submission is idempotent (200).
    const wlDup = await app.request(
      "https://hearthmoney.app/api/v1/waitlist",
      {
        method: "POST",
        headers: {
          host: "hearthmoney.app",
          origin: "https://hearthmoney.app",
          "content-type": "application/json",
        },
        body: JSON.stringify({ email: "stranger@example.com" }),
      },
      env,
    );
    expect(wlDup.status).toBe(200);
    expect(await wlDup.json()).toMatchObject({ already_requested: true });
  });

  it("provisions invited founder with a 14-day trial and lets them invite a spouse up to max_members", async () => {
    const store = new InMemoryControlPlaneStore();
    await store.createPlatformInvite({
      email: "alex@example.com",
      invitedByUserId: null,
      trialDays: 14,
      comped: false,
      note: "Beta cohort 1",
    });

    let activeIdentity: VerifiedGoogleIdentity = {
      sub: "google-sub-alex",
      email: "alex@example.com",
      email_verified: true,
      name: "Alex",
      picture: null,
    };
    const oauthClient: GoogleOAuthClient = {
      async exchangeAndVerify() {
        return activeIdentity;
      },
    };

    const app = createApp({ store, oauthClient });
    const env = makeEnv({ MAX_HOUSEHOLD_MEMBERS: "2" });

    // Alex signs in via platform invite -> gets a new trialing household.
    const alexLogin = await runGoogleLogin(app, env);
    expect(alexLogin.sessionCookie).toBeTruthy();
    const alexHeaders = {
      host: "hearthmoney.app",
      origin: "https://hearthmoney.app",
      cookie: `${SESSION_COOKIE_NAME}=${alexLogin.sessionCookie}`,
      "content-type": "application/json",
    };

    // Alex invites spouse Sam.
    const inviteRes = await app.request(
      "https://hearthmoney.app/api/v1/household/invites",
      {
        method: "POST",
        headers: alexHeaders,
        body: JSON.stringify({ email: "sam@example.com", role: "member" }),
      },
      env,
    );
    expect(inviteRes.status).toBe(201);
    const inviteBody = (await inviteRes.json()) as {
      invite: { id: string; email: string };
      invite_message: string;
    };
    expect(inviteBody.invite.email).toBe("sam@example.com");
    expect(inviteBody.invite_message).toContain("https://hearthmoney.app");

    // Seat limit (2) blocks a 3rd invite while Sam's invite is pending.
    const thirdRes = await app.request(
      "https://hearthmoney.app/api/v1/household/invites",
      {
        method: "POST",
        headers: alexHeaders,
        body: JSON.stringify({ email: "third@example.com" }),
      },
      env,
    );
    expect(thirdRes.status).toBe(409);

    // Sam signs in with Google -> automatically joins Alex's household without needing superadmin allowlist!
    activeIdentity = {
      sub: "google-sub-sam",
      email: "sam@example.com",
      email_verified: true,
      name: "Sam",
      picture: null,
    };
    const samLogin = await runGoogleLogin(app, env);
    expect(samLogin.sessionCookie).toBeTruthy();

    // Both Alex and Sam appear in GET /api/v1/household/users.
    const usersRes = await app.request(
      "https://hearthmoney.app/api/v1/household/users",
      { headers: { cookie: `${SESSION_COOKIE_NAME}=${samLogin.sessionCookie}` } },
      env,
    );
    expect(usersRes.status).toBe(200);
    const members = (await usersRes.json()) as Array<{ email: string; role: string }>;
    expect(members.map((m) => `${m.email}:${m.role}`)).toEqual([
      "alex@example.com:admin",
      "sam@example.com:member",
    ]);

    // Member (non-admin) Sam cannot invite others.
    const samInviteAttempt = await app.request(
      "https://hearthmoney.app/api/v1/household/invites",
      {
        method: "POST",
        headers: {
          host: "hearthmoney.app",
          origin: "https://hearthmoney.app",
          cookie: `${SESSION_COOKIE_NAME}=${samLogin.sessionCookie}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ email: "fourth@example.com" }),
      },
      env,
    );
    expect(samInviteAttempt.status).toBe(403);
  });

  it("rejects OAuth callback with mismatched state or unverified email", async () => {
    const store = new InMemoryControlPlaneStore();
    const oauthClient: GoogleOAuthClient = {
      async exchangeAndVerify() {
        return {
          sub: "sub-unverified",
          email: "owner@hearthmoney.app",
          email_verified: false,
          name: "Unverified",
          picture: null,
        };
      },
    };
    const app = createApp({ store, oauthClient });
    const env = makeEnv();

    // Missing cookie -> invalid_state
    const badState = await app.request(
      "https://hearthmoney.app/api/v1/auth/google/callback?code=abc&state=tampered",
      {},
      env,
    );
    expect(badState.status).toBe(302);
    expect(badState.headers.get("location")).toBe(
      "https://hearthmoney.app/?auth_error=invalid_state",
    );

    // Unverified Google email -> email_unverified even if on SUPERADMIN_EMAILS
    const { callbackRes } = await runGoogleLogin(app, env);
    expect(callbackRes.status).toBe(302);
    expect(callbackRes.headers.get("location")).toBe(
      "https://hearthmoney.app/?auth_error=email_unverified",
    );
    expect(store.users.size).toBe(0);
  });
});
