#!/usr/bin/env node
/**
 * Hearth Money Cloud — PostgreSQL Control-Plane Migration Runner
 *
 * Usage:
 *   DATABASE_URL=postgres://... node scripts/migrate.mjs
 *   node scripts/migrate.mjs --check   # Validates migration files offline without a DB
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, "..", "migrations");

export function loadMigrations(dir = migrationsDir) {
  if (!fs.existsSync(dir)) {
    throw new Error(`Migrations directory not found: ${dir}`);
  }
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b));

  if (files.length === 0) {
    throw new Error(`No .sql migrations found in ${dir}`);
  }

  return files.map((filename) => {
    const version = filename.replace(/\.sql$/, "");
    const sql = fs.readFileSync(path.join(dir, filename), "utf8").trim();
    if (!sql) {
      throw new Error(`Migration file is empty: ${filename}`);
    }
    return { filename, version, sql };
  });
}

async function run() {
  const checkOnly = process.argv.includes("--check");
  const migrations = loadMigrations();

  if (checkOnly) {
    console.log(`Validated ${migrations.length} migration file(s):`);
    for (const m of migrations) {
      console.log(`  - ${m.filename} (${m.sql.length} bytes)`);
    }
    return;
  }

  const databaseUrl = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("ERROR: Set DATABASE_URL (or MIGRATION_DATABASE_URL) before running migrations.");
    process.exit(1);
  }

  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const applied = await client.query("SELECT version FROM schema_migrations");
    const appliedSet = new Set(applied.rows.map((r) => r.version));

    for (const migration of migrations) {
      if (appliedSet.has(migration.version)) {
        console.log(`Skipping already-applied migration: ${migration.filename}`);
        continue;
      }
      console.log(`Applying migration: ${migration.filename}`);
      await client.query("BEGIN");
      try {
        await client.query(migration.sql);
        await client.query("INSERT INTO schema_migrations (version) VALUES ($1)", [
          migration.version,
        ]);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }
    console.log("All control-plane migrations are up to date.");
  } finally {
    await client.end();
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  run().catch((err) => {
    console.error("Migration failed:", err);
    process.exit(1);
  });
}
