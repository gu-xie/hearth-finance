import type { GoogleOAuthClient, VerifiedGoogleIdentity } from "./types";

const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);

interface CachedJwks {
  keys: JsonWebKeyWithKid[];
  expiresAtMs: number;
}

interface JsonWebKeyWithKid extends JsonWebKey {
  kid?: string;
  alg?: string;
}

let cachedJwks: CachedJwks | null = null;

export function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64UrlDecode(input: string): Uint8Array {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((input.length + 3) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function randomBase64Url(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

export async function sha256Bytes(input: string): Promise<Uint8Array> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return new Uint8Array(digest);
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = await sha256Bytes(input);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function pkceS256Challenge(verifier: string): Promise<string> {
  const digest = await sha256Bytes(verifier);
  return base64UrlEncode(digest);
}

export function timingSafeEqual(a: string, b: string): boolean {
  const aBytes = new TextEncoder().encode(a);
  const bBytes = new TextEncoder().encode(b);
  if (aBytes.length !== bBytes.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < aBytes.length; i++) {
    diff |= aBytes[i] ^ bBytes[i];
  }
  return diff === 0;
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidEmail(raw: string): boolean {
  const email = normalizeEmail(raw);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
}

export function parseSuperadminEmails(raw?: string): Set<string> {
  if (!raw) return new Set();
  return new Set(
    raw
      .split(/[,\s]+/)
      .map((item) => normalizeEmail(item))
      .filter((item) => isValidEmail(item)),
  );
}

async function fetchGoogleJwks(forceRefresh = false): Promise<JsonWebKeyWithKid[]> {
  const now = Date.now();
  if (!forceRefresh && cachedJwks && cachedJwks.expiresAtMs > now) {
    return cachedJwks.keys;
  }

  const resp = await fetch(GOOGLE_JWKS_URL);
  if (!resp.ok) {
    throw new Error(`Failed to fetch Google JWKS (HTTP ${resp.status})`);
  }
  const cacheControl = resp.headers.get("cache-control") ?? "";
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const ttlSec = maxAgeMatch ? Math.min(Number(maxAgeMatch[1]), 3600) : 300;
  const body = (await resp.json()) as { keys?: JsonWebKeyWithKid[] };
  if (!Array.isArray(body.keys) || body.keys.length === 0) {
    throw new Error("Google JWKS response contained no keys");
  }
  cachedJwks = {
    keys: body.keys,
    expiresAtMs: now + Math.max(ttlSec, 60) * 1000,
  };
  return body.keys;
}

interface JwtHeader {
  alg?: string;
  kid?: string;
}

interface GoogleIdTokenClaims {
  iss?: string;
  aud?: string;
  sub?: string;
  email?: string;
  email_verified?: boolean | string;
  name?: string;
  picture?: string;
  nonce?: string;
  exp?: number;
}

export async function verifyGoogleIdToken(
  idToken: string,
  expectedClientId: string,
  expectedNonce: string,
): Promise<VerifiedGoogleIdentity> {
  const parts = idToken.split(".");
  if (parts.length !== 3) {
    throw new Error("Invalid Google ID token format");
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(new TextDecoder().decode(base64UrlDecode(headerB64))) as JwtHeader;
  if (header.alg !== "RS256" || !header.kid) {
    throw new Error("Unsupported Google ID token algorithm or missing kid");
  }

  let keys = await fetchGoogleJwks(false);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    keys = await fetchGoogleJwks(true);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) {
    throw new Error("Matching Google signing key not found");
  }

  const cryptoKey = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const signature = base64UrlDecode(sigB64);
  const validSig = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    cryptoKey,
    signature,
    signingInput,
  );
  if (!validSig) {
    throw new Error("Google ID token signature verification failed");
  }

  const claims = JSON.parse(
    new TextDecoder().decode(base64UrlDecode(payloadB64)),
  ) as GoogleIdTokenClaims;

  if (!claims.iss || !GOOGLE_ISSUERS.has(claims.iss)) {
    throw new Error("Invalid Google ID token issuer");
  }
  if (claims.aud !== expectedClientId) {
    throw new Error("Google ID token audience mismatch");
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof claims.exp !== "number" || claims.exp <= nowSec - 60) {
    throw new Error("Google ID token is expired");
  }
  if (!claims.nonce || !timingSafeEqual(claims.nonce, expectedNonce)) {
    throw new Error("Google ID token nonce mismatch");
  }
  const emailVerified = claims.email_verified === true || claims.email_verified === "true";
  if (!emailVerified) {
    throw new Error("Google account email is not verified");
  }
  if (!claims.sub || !claims.email || !isValidEmail(claims.email)) {
    throw new Error("Google ID token missing required sub or email claims");
  }

  const normalizedEmail = normalizeEmail(claims.email);
  return {
    sub: claims.sub,
    email: normalizedEmail,
    email_verified: true,
    name: claims.name?.trim() || normalizedEmail.split("@")[0] || "Member",
    picture: claims.picture ?? null,
  };
}

export const defaultGoogleOAuthClient: GoogleOAuthClient = {
  async exchangeAndVerify({
    code,
    codeVerifier,
    redirectUri,
    expectedNonce,
    clientId,
    clientSecret,
  }): Promise<VerifiedGoogleIdentity> {
    const form = new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
      code_verifier: codeVerifier,
    });

    const resp = await fetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    if (!resp.ok) {
      throw new Error(`Google token exchange failed (HTTP ${resp.status})`);
    }
    const tokenPayload = (await resp.json()) as { id_token?: string };
    if (!tokenPayload.id_token) {
      throw new Error("Google token response omitted id_token");
    }
    return verifyGoogleIdToken(tokenPayload.id_token, clientId, expectedNonce);
  },
};
