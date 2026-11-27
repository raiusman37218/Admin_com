import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const postgres = require("postgres");

function resolveRepoRoot() {
  const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
  return path.resolve(here, "../..");
}

function parseEnvContent(content) {
  const out = {};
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
    out[key] = val;
  }
  return out;
}

async function loadShared(repoRoot) {
  const sharedDist = path.join(repoRoot, "packages/shared/dist/index.js");
  if (!existsSync(sharedDist)) {
    throw new Error("packages/shared is not built. Run `npm run build:shared` first.");
  }
  return import(pathToFileURL(sharedDist).href);
}

function parseUrlSafe(raw) {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

async function main() {
  const repoRoot = resolveRepoRoot();
  const shared = await loadShared(repoRoot);
  const { isPlaceholderSecret, parseSentryDsn, normalizePgUrl } = shared;

  const args = process.argv.slice(2);
  const envFileArg = args.find((a) => a.startsWith("--env-file="));
  const checkDb = args.includes("--check-db");

  let env = {};
  if (envFileArg) {
    const targetPath = path.resolve(process.cwd(), envFileArg.slice("--env-file=".length));
    if (!existsSync(targetPath)) {
      console.error(`[FAIL] Env file not found: ${targetPath}`);
      process.exit(1);
    }
    env = parseEnvContent(readFileSync(targetPath, "utf8"));
  } else {
    const dotEnvPath = path.join(repoRoot, ".env");
    const fromFile = existsSync(dotEnvPath) ? parseEnvContent(readFileSync(dotEnvPath, "utf8")) : {};
    env = { ...fromFile, ...process.env };
  }

  const results = [];
  const pass = (check, detail) => results.push({ level: "PASS", check, detail });
  const warn = (check, detail) => results.push({ level: "WARN", check, detail });
  const fail = (check, detail) => results.push({ level: "FAIL", check, detail });

  if (env.NODE_ENV === "production") {
    pass("NODE_ENV", "Set to production");
  } else {
    fail("NODE_ENV", `Expected 'production', got '${env.NODE_ENV || "(unset)"}'`);
  }

  const authSecret = String(env.AUTH_SECRET || "");
  if (authSecret.length >= 32 && !isPlaceholderSecret(authSecret)) {
    pass("AUTH_SECRET", `Strong secret configured (${authSecret.length} chars)`);
  } else {
    fail("AUTH_SECRET", "Missing, shorter than 32 chars, or uses a placeholder value");
  }

  const encKey = String(env.ENCRYPTION_MASTER_KEY || "");
  if (encKey.length >= 32 && !isPlaceholderSecret(encKey)) {
    if (!/^[0-9a-fA-F]{64}$/.test(encKey)) {
      warn("ENCRYPTION_MASTER_KEY", "Configured cleanly, though 64-char random hex is recommended");
    } else {
      pass("ENCRYPTION_MASTER_KEY", "Strong 64-hex AES-256-GCM master key configured");
    }
  } else {
    fail("ENCRYPTION_MASTER_KEY", "Missing, shorter than 32 chars, or uses a placeholder value");
  }

  const dbUrl = String(env.DATABASE_URL || "");
  const adminUrl = String(env.DATABASE_ADMIN_URL || "");
  const parsedDb = parseUrlSafe(dbUrl);
  const parsedAdmin = parseUrlSafe(adminUrl);

  if (!dbUrl || !parsedDb) {
    fail("DATABASE_URL", "Missing or invalid PostgreSQL URL");
  } else if (isPlaceholderSecret(parsedDb.password || "")) {
    fail("DATABASE_URL", "Database password looks empty or like a template placeholder");
  } else if (adminUrl && dbUrl === adminUrl) {
    fail("DATABASE_URL", "Must NOT be identical to DATABASE_ADMIN_URL (runtime must use NOBYPASSRLS role)");
  } else if (parsedAdmin && parsedAdmin.username && parsedAdmin.username === parsedDb.username) {
    fail(
      "DATABASE_URL",
      `Runtime role '${parsedDb.username}' matches DATABASE_ADMIN_URL role — use a dedicated NOBYPASSRLS role`,
    );
  } else {
    pass("DATABASE_URL", `Runtime role '${parsedDb.username || "unknown"}' distinct from admin role`);
  }

  const redisUrl = String(env.REDIS_URL || "");
  const parsedRedis = parseUrlSafe(redisUrl);
  if (!redisUrl || !parsedRedis) {
    fail("REDIS_URL", "Missing or invalid Redis/Valkey URL");
  } else {
    if (!parsedRedis.password) {
      warn("REDIS_URL", "Redis URL has no password configured (ensure network isolation or enable --requirepass)");
    } else if (isPlaceholderSecret(parsedRedis.password)) {
      fail("REDIS_URL", "Redis password appears to be a placeholder");
    } else {
      pass("REDIS_URL", `Authenticated broker (${parsedRedis.protocol}//${parsedRedis.hostname}:${parsedRedis.port || 6379})`);
    }
  }

  const appBase = String(env.APP_BASE_URL || "");
  const parsedBase = parseUrlSafe(appBase);
  if (!parsedBase) {
    fail("APP_BASE_URL", "Missing or invalid URL");
  } else if (parsedBase.protocol !== "https:") {
    fail("APP_BASE_URL", `Must use https:// in production (got '${appBase}')`);
  } else {
    pass("APP_BASE_URL", appBase);
  }

  const corsOrigins = String(env.CORS_ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (corsOrigins.length === 0) {
    fail("CORS_ALLOWED_ORIGINS", "No allowed origins configured");
  } else if (corsOrigins.some((o) => o === "*" || !o.startsWith("https://"))) {
    fail("CORS_ALLOWED_ORIGINS", `Production origins must all use https:// without '*' (got '${env.CORS_ALLOWED_ORIGINS}')`);
  } else {
    pass("CORS_ALLOWED_ORIGINS", `${corsOrigins.length} HTTPS origin(s) configured`);
  }

  const r2Fields = ["R2_ENDPOINT", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET_NAME", "R2_PUBLIC_BASE_URL"];
  const setR2 = r2Fields.filter((k) => Boolean(String(env[k] || "").trim()));
  if (setR2.length === r2Fields.length) {
    pass("R2 Storage", `Configured bucket '${env.R2_BUCKET_NAME}'`);
  } else if (setR2.length === 0) {
    warn("R2 Storage", "Cloudflare R2 not configured — media uploads will be unavailable");
  } else {
    fail("R2 Storage", `Partially configured (missing: ${r2Fields.filter((k) => !setR2.includes(k)).join(", ")})`);
  }

  const smtpHost = String(env.SMTP_HOST || "").trim();
  const smtpFrom = String(env.SMTP_FROM || "").trim();
  if (smtpHost && smtpFrom) {
    pass("SMTP Email", `Configured (${smtpHost}:${env.SMTP_PORT || 587})`);
  } else if (!smtpHost && !smtpFrom) {
    warn("SMTP Email", "SMTP not configured — password resets & invitation emails will be skipped");
  } else {
    fail("SMTP Email", "Partially configured (both SMTP_HOST and SMTP_FROM are required)");
  }

  const sentryDsn = String(env.SENTRY_DSN || "").trim();
  if (sentryDsn) {
    const parsedSentry = parseSentryDsn(sentryDsn);
    if (parsedSentry) {
      pass("SENTRY_DSN", `Valid Sentry project ${parsedSentry.projectId}`);
    } else {
      fail("SENTRY_DSN", "Invalid Sentry DSN format");
    }
  } else {
    warn("SENTRY_DSN", "SENTRY_DSN unset — external error tracking disabled");
  }

  if (checkDb && parsedDb) {
    const conn = normalizePgUrl(dbUrl);
    const sql = postgres(conn.url, {
      max: 1,
      prepare: conn.prepare,
      ...(conn.needsSsl ? { ssl: "require" } : {}),
    });
    try {
      const [row] = await sql`
        SELECT current_user AS role_name, r.rolsuper, r.rolbypassrls
        FROM pg_roles r
        WHERE r.rolname = current_user
        LIMIT 1
      `;
      if (!row || row.rolsuper || row.rolbypassrls) {
        fail(
          "Live DB Role",
          `Role '${row?.role_name || "unknown"}' has SUPERUSER=${Boolean(row?.rolsuper)}, BYPASSRLS=${Boolean(row?.rolbypassrls)}`,
        );
      } else {
        pass("Live DB Role", `Connected as '${row.role_name}' (NOSUPERUSER, NOBYPASSRLS)`);
      }
    } catch (err) {
      fail("Live DB Role", `Connection failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      await sql.end({ timeout: 3 });
    }
  }

  for (const r of results) {
    console.log(`[${r.level}] ${r.check}: ${r.detail}`);
  }
  const failCount = results.filter((r) => r.level === "FAIL").length;
  const warnCount = results.filter((r) => r.level === "WARN").length;
  const passCount = results.filter((r) => r.level === "PASS").length;
  console.log(`\nSummary: ${passCount} passed, ${warnCount} warnings, ${failCount} failed.`);

  if (failCount > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("Production environment validation errored:", err.message || err);
  process.exit(1);
});
