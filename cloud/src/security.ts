import type { MiddlewareHandler } from "hono";
import type { Env } from "./types";

export const STRICT_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: https://lh3.googleusercontent.com; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'";

export const PLAID_ENABLED_CSP =
  "default-src 'self'; script-src 'self' https://cdn.plaid.com; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: https://lh3.googleusercontent.com; connect-src 'self' https://cdn.plaid.com https://sandbox.plaid.com https://development.plaid.com https://production.plaid.com; frame-src 'self' https://cdn.plaid.com; object-src 'none'; frame-ancestors 'none'; base-uri 'self'";

export function buildContentSecurityPolicy(env?: Env): string {
  const raw = env?.MANAGED_PLAID_ENABLED?.trim().toLowerCase();
  if (raw === "true" || raw === "1") {
    return PLAID_ENABLED_CSP;
  }
  return STRICT_CSP;
}

interface OriginTriple {
  scheme: string;
  host: string;
  port: number;
}

function defaultPort(scheme: string): number | null {
  if (scheme === "https") return 443;
  if (scheme === "http") return 80;
  return null;
}

export function urlToOriginTriple(raw: string, allowPath: boolean): OriginTriple | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === "null") {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  const scheme = parsed.protocol.replace(/:$/, "").toLowerCase();
  if (scheme !== "http" && scheme !== "https") {
    return null;
  }
  if (parsed.username || parsed.password) {
    return null;
  }
  if (!allowPath && (parsed.pathname !== "/" || parsed.search || parsed.hash)) {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (!host) {
    return null;
  }
  const port = parsed.port ? Number(parsed.port) : defaultPort(scheme);
  if (!port || !Number.isInteger(port) || port <= 0 || port > 65535) {
    return null;
  }
  return { scheme, host, port };
}

function sameOrigin(a: OriginTriple | null, b: OriginTriple | null): boolean {
  if (!a || !b) return false;
  return a.scheme === b.scheme && a.host === b.host && a.port === b.port;
}

function inferRequestScheme(req: Request): "http" | "https" {
  try {
    const u = new URL(req.url);
    if (u.protocol === "https:") return "https";
    if (u.protocol === "http:") return "http";
  } catch {
    // Fall through to header inspection.
  }
  const forwarded = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (forwarded === "https") return "https";
  return "http";
}

function parseHostOrigin(req: Request, scheme: "http" | "https"): OriginTriple | null {
  const hostHeader = req.headers.get("host")?.trim();
  if (!hostHeader) {
    return urlToOriginTriple(req.url, true);
  }
  if (/[@/\\?#\s,]/.test(hostHeader)) {
    return null;
  }
  return urlToOriginTriple(`${scheme}://${hostHeader}`, false);
}

const MUTATING_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);

export const securityHeadersMiddleware: MiddlewareHandler<{ Bindings: Env }> = async (
  c,
  next,
) => {
  await next();
  c.header("Content-Security-Policy", buildContentSecurityPolicy(c.env));
  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Frame-Options", "DENY");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");
};

/**
 * Same-origin CSRF protection for mutating `/api/v1/*` requests.
 * Matches the browser `Origin` header against the request's `Host` or configured `PUBLIC_URL`.
 */
export const csrfOriginMiddleware: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  if (!MUTATING_METHODS.has(c.req.method.toUpperCase())) {
    return next();
  }

  const originHeader = c.req.header("origin");
  if (originHeader === undefined) {
    return next();
  }
  // Reject multiple comma-joined origins or malformed origin strings.
  if (originHeader.includes(",")) {
    return c.json(
      { error: "cross-origin request rejected: multiple Origin headers" },
      403,
    );
  }

  const origin = urlToOriginTriple(originHeader, false);
  if (!origin) {
    return c.json({ error: "cross-origin request rejected: disallowed Origin" }, 403);
  }

  const scheme = inferRequestScheme(c.req.raw);
  const hostOrigin = parseHostOrigin(c.req.raw, scheme);
  const publicOrigin = c.env?.PUBLIC_URL ? urlToOriginTriple(c.env.PUBLIC_URL, true) : null;

  if (sameOrigin(origin, hostOrigin) || sameOrigin(origin, publicOrigin)) {
    return next();
  }

  return c.json({ error: "cross-origin request rejected by CSRF protection" }, 403);
};
