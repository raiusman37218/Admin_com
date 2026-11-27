import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const postgres = require("postgres");

const PG_ROLE_RX = /^[a-z_][a-z0-9_]{0,62}$/;
const REPO_ROOT = path.resolve(__dirname_fallback(), "../..");

function __dirname_fallback() {
  return path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")));
}

function loadDotEnv() {
  for (const name of [".env", ".env.local"]) {
    const filePath = path.join(REPO_ROOT, name);
    if (!existsSync(filePath)) continue;
    const content = readFileSync(filePath, "utf8");
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key && (process.env[key] === undefined || process.env[key] === "")) {
        process.env[key] = val;
      }
    }
  }
}

async function loadNormalizePgUrl() {
  const sharedDist = path.join(REPO_ROOT, "packages/shared/dist/pg-connection.js");
  if (!existsSync(sharedDist)) {
    throw new Error("packages/shared is not built. Run `npm run build:shared` first.");
  }
  const mod = await import(pathToFileURL(sharedDist).href);
  return mod.normalizePgUrl;
}

async function main() {
  loadDotEnv();
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const roleArg = args.find((a) => a.startsWith("--role="));
  const appRole = (roleArg ? roleArg.slice(7) : process.env.POSTGRES_APP_USER || process.env.DATABASE_APP_ROLE || "commerce_app").trim();

  if (!PG_ROLE_RX.test(appRole)) {
    throw new Error(`Invalid PostgreSQL role identifier '${appRole}'. Use lowercase letters, digits, underscores.`);
  }

  const adminUrl = process.env.DATABASE_ADMIN_URL || process.env.DATABASE_URL;
  if (!adminUrl) {
    throw new Error("DATABASE_ADMIN_URL (or fallback DATABASE_URL) is required.");
  }

  const appPassword = process.env.POSTGRES_APP_PASSWORD || "";
  if (!dryRun && !appPassword) {
    throw new Error("POSTGRES_APP_PASSWORD is required when applying role provisioning (or pass --dry-run).");
  }

  const normalizePgUrl = await loadNormalizePgUrl();
  const conn = normalizePgUrl(adminUrl, { direct: true });
  const sql = postgres(conn.url, {
    max: 1,
    prepare: conn.prepare,
    ...(conn.needsSsl ? { ssl: "require" } : {}),
  });

  try {
    const [existing] = await sql`
      SELECT rolname, rolsuper, rolbypassrls, rolcanlogin
      FROM pg_roles
      WHERE rolname = ${appRole}
      LIMIT 1
    `;
    const [dbRow] = await sql`SELECT current_database() AS db_name, current_user AS admin_role`;
    const dbName = String(dbRow.db_name);
    const adminRole = String(dbRow.admin_role);

    if (dryRun) {
      console.log(
        JSON.stringify(
          {
            dryRun: true,
            database: dbName,
            adminRole,
            targetRole: appRole,
            exists: Boolean(existing),
            currentRoleFlags: existing || null,
            plannedActions: [
              existing
                ? `ALTER ROLE "${appRole}" WITH LOGIN PASSWORD <redacted> NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`
                : `CREATE ROLE "${appRole}" LOGIN PASSWORD <redacted> NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`,
              `GRANT CONNECT ON DATABASE "${dbName}" TO "${appRole}"`,
              `GRANT USAGE ON SCHEMA public TO "${appRole}"`,
              `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${appRole}"`,
              `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "${appRole}"`,
              `GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO "${appRole}"`,
              `ALTER DEFAULT PRIVILEGES FOR ROLE "${adminRole}" IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "${appRole}"`,
              `ALTER DEFAULT PRIVILEGES FOR ROLE "${adminRole}" IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO "${appRole}"`,
              `ALTER DEFAULT PRIVILEGES FOR ROLE "${adminRole}" IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO "${appRole}"`,
            ],
          },
          null,
          2,
        ),
      );
      return;
    }

    const qRole = `"${appRole}"`;
    const qDb = `"${dbName.replace(/"/g, '""')}"`;
    const qAdmin = `"${adminRole.replace(/"/g, '""')}"`;
    const escapedPass = appPassword.replace(/'/g, "''");

    if (!existing) {
      await sql.unsafe(
        `CREATE ROLE ${qRole} LOGIN PASSWORD '${escapedPass}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`,
      );
    } else {
      await sql.unsafe(
        `ALTER ROLE ${qRole} WITH LOGIN PASSWORD '${escapedPass}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`,
      );
    }

    await sql.unsafe(`GRANT CONNECT ON DATABASE ${qDb} TO ${qRole}`);
    await sql.unsafe(`GRANT USAGE ON SCHEMA public TO ${qRole}`);
    await sql.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${qRole}`);
    await sql.unsafe(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${qRole}`);
    await sql.unsafe(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ${qRole}`);
    await sql.unsafe(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${qAdmin} IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${qRole}`,
    );
    await sql.unsafe(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${qAdmin} IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${qRole}`,
    );
    await sql.unsafe(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${qAdmin} IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO ${qRole}`,
    );

    const [verified] = await sql`
      SELECT rolname, rolsuper, rolbypassrls, rolcanlogin
      FROM pg_roles
      WHERE rolname = ${appRole}
      LIMIT 1
    `;
    if (!verified || verified.rolsuper || verified.rolbypassrls || !verified.rolcanlogin) {
      throw new Error(`Provisioned role verification failed for '${appRole}'`);
    }
    console.log(
      `[ok] Role '${verified.rolname}' provisioned & verified (login=${verified.rolcanlogin}, superuser=${verified.rolsuper}, bypassrls=${verified.rolbypassrls}).`,
    );
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((err) => {
  console.error("Failed to provision PostgreSQL app role:", err.message || err);
  process.exit(1);
});
