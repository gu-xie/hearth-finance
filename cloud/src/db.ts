import { Client } from "pg";
import type { DbExecutor, DbProbeResult, Env } from "./types";

/**
 * Resolves the active PostgreSQL connection string from Hyperdrive (preferred in
 * Cloudflare Workers) or direct `DATABASE_URL` (local dev / CLI).
 */
export function resolveConnectionString(env: Env): string | null {
  const hyperdriveUrl = env.HYPERDRIVE?.connectionString?.trim();
  if (hyperdriveUrl) {
    return hyperdriveUrl;
  }
  const directUrl = env.DATABASE_URL?.trim();
  if (directUrl) {
    return directUrl;
  }
  return null;
}

/**
 * Runs an operation with a short-lived PostgreSQL client (backed by Hyperdrive's
 * edge connection pool in production) and ensures the client is always closed.
 */
export async function withDbClient<T>(
  env: Env,
  fn: (db: DbExecutor) => Promise<T>,
): Promise<T> {
  const connectionString = resolveConnectionString(env);
  if (!connectionString) {
    throw new Error("Database is not configured (set HYPERDRIVE or DATABASE_URL)");
  }
  const client = new Client({ connectionString });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {
      // Ignore socket close errors after response completion.
    });
  }
}

export async function probeDatabase(
  env: Env,
  customExecutor?: DbExecutor | null,
): Promise<DbProbeResult> {
  if (customExecutor === null) {
    return { status: "unconfigured" };
  }
  if (customExecutor) {
    try {
      await customExecutor.query("SELECT 1 AS ok");
      return { status: "ok" };
    } catch (err) {
      return {
        status: "error",
        error: err instanceof Error ? err.message : "database probe failed",
      };
    }
  }

  const connectionString = resolveConnectionString(env);
  if (!connectionString) {
    return { status: "unconfigured" };
  }

  try {
    await withDbClient(env, async (db) => {
      await db.query("SELECT 1 AS ok");
    });
    return { status: "ok" };
  } catch (err) {
    return {
      status: "error",
      error: err instanceof Error ? err.message : "database probe failed",
    };
  }
}
