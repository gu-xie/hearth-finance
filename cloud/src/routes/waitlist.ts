import { Hono } from "hono";
import { isValidEmail, normalizeEmail } from "../crypto";
import type { AppEnv } from "./auth";

export function createWaitlistRouter() {
  const router = new Hono<AppEnv>();

  router.post("/", async (c) => {
    let body: { email?: unknown; name?: unknown; note?: unknown };
    try {
      body = (await c.req.json()) as { email?: unknown; name?: unknown; note?: unknown };
    } catch {
      return c.json({ error: "invalid JSON body" }, 400);
    }

    const rawEmail = typeof body.email === "string" ? body.email : "";
    if (!isValidEmail(rawEmail)) {
      return c.json({ error: "a valid email address is required" }, 400);
    }
    const name = typeof body.name === "string" ? body.name.slice(0, 120) : "";
    const note = typeof body.note === "string" ? body.note.slice(0, 500) : "";

    const { record, created } = await c.get("store").upsertWaitlistRequest({
      email: normalizeEmail(rawEmail),
      name,
      note,
    });

    return c.json(
      {
        ok: true,
        already_requested: !created,
        email: record.email,
        status: record.status,
      },
      created ? 201 : 200,
    );
  });

  return router;
}
