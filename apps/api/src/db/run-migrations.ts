import { createHash } from "node:crypto";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { getEnv } from "../config/env";
import { normalizePgConnection } from "./pg-url";

const MIGRATION_ADVISORY_LOCK_ID = 72839104;

async function run() {
  const env = getEnv();
  const dbUrl = env.DATABASE_ADMIN_URL || env.DATABASE_URL;
  const conn = normalizePgConnection(dbUrl, { direct: true, max: 1 });
  const sql = postgres(conn.url, conn.options);

  let lockAcquired = false;
  try {
    await sql`SELECT pg_advisory_lock(${MIGRATION_ADVISORY_LOCK_ID})`;
    lockAcquired = true;

    await sql`
      CREATE TABLE IF NOT EXISTS _commerce_os_migrations (
        id serial PRIMARY KEY,
        filename text NOT NULL UNIQUE,
        checksum text,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `;
    await sql`ALTER TABLE _commerce_os_migrations ADD COLUMN IF NOT EXISTS checksum text`;

    const drizzleDir = path.resolve(__dirname, "../../drizzle");
    if (!existsSync(drizzleDir)) {
      console.log("No drizzle migrations directory found.");
      return;
    }

    const files = readdirSync(drizzleDir)
      .filter((f) => f.endsWith(".sql"))
      .sort();

    for (const file of files) {
      const content = readFileSync(path.join(drizzleDir, file), "utf8");
      const checksum = createHash("sha256").update(content).digest("hex");

      const existing = await sql`
        SELECT filename, checksum
        FROM _commerce_os_migrations
        WHERE filename = ${file}
        LIMIT 1
      `;
      if (existing.length > 0) {
        const storedChecksum = existing[0].checksum ? String(existing[0].checksum) : null;
        if (storedChecksum && storedChecksum !== checksum) {
          console.warn(
            `[warn] ${file} already applied but file checksum changed (stored=${storedChecksum.slice(0, 12)}, current=${checksum.slice(0, 12)})`,
          );
        } else if (!storedChecksum) {
          await sql`
            UPDATE _commerce_os_migrations
            SET checksum = ${checksum}
            WHERE filename = ${file}
          `;
        }
        console.log(`[skip] ${file} already applied`);
        continue;
      }

      console.log(`[apply] ${file}...`);
      await sql.begin(async (tx) => {
        await tx.unsafe(content);
        await tx`
          INSERT INTO _commerce_os_migrations (filename, checksum)
          VALUES (${file}, ${checksum})
        `;
      });
      console.log(`[ok] ${file}`);
    }
  } finally {
    if (lockAcquired) {
      await sql`SELECT pg_advisory_unlock(${MIGRATION_ADVISORY_LOCK_ID})`.catch(() => {});
    }
    await sql.end({ timeout: 5 });
  }
}

run().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
