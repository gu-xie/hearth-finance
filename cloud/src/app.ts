import { Hono } from "hono";
import { probeDatabase } from "./db";
import { csrfOriginMiddleware, securityHeadersMiddleware } from "./security";
import type { DbExecutor, Env } from "./types";

export const CLOUD_VERSION = "0.1.0";

export interface CreateAppOptions {
  /** Optional DB executor override for unit tests (`null` simulates unconfigured DB). */
  db?: DbExecutor | null;
}

export function createApp(options: CreateAppOptions = {}) {
  const app = new Hono<{ Bindings: Env }>();

  app.use("*", securityHeadersMiddleware);
  app.use("/api/v1/*", csrfOriginMiddleware);

  app.get("/healthz", async (c) => {
    const dbProbe = await probeDatabase(c.env ?? {}, options.db);
    const edition = c.env?.EDITION?.trim() || "saas";
    const publicUrl = c.env?.PUBLIC_URL?.trim() || "https://hearthmoney.app";

    if (dbProbe.status === "error") {
      return c.json(
        {
          status: "error",
          service: "hearth-money-cloud",
          edition,
          version: CLOUD_VERSION,
          public_url: publicUrl,
          db: dbProbe.status,
          error: dbProbe.error,
        },
        503,
      );
    }

    return c.json({
      status: "ok",
      service: "hearth-money-cloud",
      edition,
      version: CLOUD_VERSION,
      public_url: publicUrl,
      db: dbProbe.status,
    });
  });

  app.get("/api/v1/meta", (c) => {
    const edition = c.env?.EDITION?.trim() || "saas";
    const publicUrl = c.env?.PUBLIC_URL?.trim() || "https://hearthmoney.app";
    const defaultTrialDays = Number(c.env?.DEFAULT_TRIAL_DAYS ?? "14") || 14;
    const maxHouseholdMembers = Number(c.env?.MAX_HOUSEHOLD_MEMBERS ?? "4") || 4;

    return c.json({
      name: "Hearth Money",
      edition,
      version: CLOUD_VERSION,
      public_url: publicUrl,
      auth_mode: "google_oauth",
      invite_only: true,
      storage_modes: ["privacy_vault"],
      default_trial_days: defaultTrialDays,
      max_household_members: maxHouseholdMembers,
    });
  });

  app.all("/api/v1/*", (c) => {
    return c.json({ error: "API endpoint not found" }, 404);
  });

  app.all("*", async (c) => {
    if (c.env?.ASSETS) {
      return c.env.ASSETS.fetch(c.req.raw);
    }
    return c.text("Not Found", 404);
  });

  return app;
}
