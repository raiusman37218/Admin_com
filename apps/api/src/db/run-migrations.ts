import { readFileSync, existsSync, readdirSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { getEnv } from "../config/env";
import { normalizePgConnection } from "./pg-url";

async function run() {
  const env = getEnv();
  const dbUrl = env.DATABASE_ADMIN_URL || env.DATABASE_URL;
  const conn = normalizePgConnection(dbUrl, { direct: true, max: 1 });
  const sql = postgres(conn.url, conn.options);

  try {
    await sql`
      CREATE TABLE IF NOT EXISTS _commerce_os_migrations (
        id serial PRIMARY KEY,
        filename text NOT NULL UNIQUE,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `;

    const drizzleDir = path.resolve(__dirname, "../../drizzle");
    if (!existsSync(drizzleDir)) {
      console.log("No drizzle migrations directory found.");
      return;
    }

    const files = readdirSync(drizzleDir)
      .filter((f) => f.endsWith(".sql"))
      .sort();

    for (const file of files) {
      const existing = await sql`SELECT 1 FROM _commerce_os_migrations WHERE filename = ${file}`;
      if (existing.length > 0) {
        console.log(`[skip] ${file} already applied`);
        continue;
      }
      const content = readFileSync(path.join(drizzleDir, file), "utf8");
      console.log(`[apply] ${file}...`);
      await sql.unsafe(content);
      await sql`INSERT INTO _commerce_os_migrations (filename) VALUES (${file})`;
      console.log(`[ok] ${file}`);
    }
  } finally {
    await sql.end();
  }
}

run().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
