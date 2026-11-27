import { createHash } from "node:crypto";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { getEnv } from "../config/env";
import { normalizePgConnection } from "./pg-url";

const MIGRATION_ADVISORY_LOCK_ID = 72839104;
const PG_ROLE_RX = /^[a-z_][a-z0-9_]{0,62}$/;

async function grantAppRolePrivileges(sql: postgres.Sql, appRole: string): Promise<void> {
  if (!appRole || !PG_ROLE_RX.test(appRole)) {
    return;
  }
  const [roleRow] = await sql`
    SELECT rolname
    FROM pg_roles
    WHERE rolname = ${appRole}
    LIMIT 1
  `;
  if (!roleRow) {
    return;
  }
  const qRole = `"${appRole}"`;
  await sql.unsafe(`GRANT USAGE ON SCHEMA public TO ${qRole}`);
  await sql.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${qRole}`);
  await sql.unsafe(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${qRole}`);
  await sql.unsafe(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ${qRole}`);
  console.log(`[ok] Verified DML grants for runtime role '${appRole}'`);
}

async function run(): Promise<number> {
  const args = new Set(process.argv.slice(2));
  const statusOnly = args.has("--status");
  const strictCheck = args.has("--check");

  const env = getEnv();
  const dbUrl = env.DATABASE_ADMIN_URL || env.DATABASE_URL;
  const conn = normalizePgConnection(dbUrl, { direct: true, max: 1 });
  const sql = postgres(conn.url, conn.options);

  let lockAcquired = false;
  try {
    const drizzleDir = path.resolve(__dirname, "../../drizzle");
    if (!existsSync(drizzleDir)) {
      console.log("No drizzle migrations directory found.");
      return 0;
    }

    const files = readdirSync(drizzleDir)
      .filter((f) => f.endsWith(".sql"))
      .sort();

    if (statusOnly) {
      const [regRow] = await sql`
        SELECT to_regclass('public._commerce_os_migrations') AS table_name
      `;
      const appliedMap = new Map<string, { checksum: string | null; appliedAt: string }>();
      if (regRow?.table_name) {
        const rows = await sql`
          SELECT filename, checksum, applied_at
          FROM _commerce_os_migrations
          ORDER BY id ASC
        `;
        for (const r of rows) {
          appliedMap.set(String(r.filename), {
            checksum: r.checksum ? String(r.checksum) : null,
            appliedAt: r.applied_at ? new Date(String(r.applied_at)).toISOString() : "",
          });
        }
      }

      let pendingCount = 0;
      let driftCount = 0;
      for (const file of files) {
        const content = readFileSync(path.join(drizzleDir, file), "utf8");
        const checksum = createHash("sha256").update(content).digest("hex");
        const row = appliedMap.get(file);
        if (!row) {
          pendingCount += 1;
          console.log(`[pending] ${file} (sha256=${checksum.slice(0, 12)})`);
        } else if (row.checksum && row.checksum !== checksum) {
          driftCount += 1;
          console.log(
            `[drift] ${file} (stored=${row.checksum.slice(0, 12)}, current=${checksum.slice(0, 12)}, applied=${row.appliedAt})`,
          );
        } else {
          console.log(`[applied] ${file} (sha256=${checksum.slice(0, 12)}, applied=${row.appliedAt})`);
        }
      }
      console.log(
        `Migration status: ${files.length} total, ${files.length - pendingCount} applied, ${pendingCount} pending, ${driftCount} checksum drift.`,
      );
      if (strictCheck && (pendingCount > 0 || driftCount > 0)) {
        return 2;
      }
      return 0;
    }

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

    await grantAppRolePrivileges(sql, env.DATABASE_APP_ROLE || "commerce_app");
    return 0;
  } finally {
    if (lockAcquired) {
      await sql`SELECT pg_advisory_unlock(${MIGRATION_ADVISORY_LOCK_ID})`.catch(() => {});
    }
    await sql.end({ timeout: 5 });
  }
}

run()
  .then((code) => {
    if (code !== 0) process.exit(code);
  })
  .catch((err) => {
    console.error("Migration failed:", err);
    process.exit(1);
  });
