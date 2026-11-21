import type postgres from "postgres";

export interface NormalizedPgConnection {
  url: string;
  options: postgres.Options<Record<string, postgres.PostgresType>>;
}

/**
 * Normalizes PostgreSQL connection strings for postgres.js compatibility with
 * managed providers (Neon, Supabase, RDS, Railway):
 * - Strips `channel_binding=require` (causes TLS ECONNRESET in postgres.js on Neon).
 * - Automatically enables TLS (`ssl: "require"`) when required by host or query string.
 * - Uses `prepare: false` for PgBouncer transaction poolers (`-pooler`).
 * - Optionally switches Neon `-pooler` hosts to direct endpoints for DDL migrations/seeding.
 */
export function normalizePgConnection(
  rawUrl: string,
  opts?: { direct?: boolean; max?: number; idleTimeout?: number; connectTimeout?: number },
): NormalizedPgConnection {
  let url = rawUrl.trim();
  let needsSsl =
    url.includes("neon.tech") ||
    url.includes("sslmode=require") ||
    url.includes("supabase.co");
  let isPooler = url.includes("-pooler.");

  try {
    const parsed = new URL(url);
    if (parsed.searchParams.has("channel_binding")) {
      parsed.searchParams.delete("channel_binding");
    }
    const sslMode = parsed.searchParams.get("sslmode");
    if (sslMode && sslMode !== "disable") {
      needsSsl = true;
    }
    if (opts?.direct && parsed.hostname.includes("-pooler.") && parsed.hostname.endsWith(".neon.tech")) {
      parsed.hostname = parsed.hostname.replace("-pooler.", ".");
      isPooler = false;
    }
    url = parsed.toString();
  } catch {
    // Fall back to raw URL if URL parser rejects custom format
  }

  const options: postgres.Options<Record<string, postgres.PostgresType>> = {
    max: opts?.max ?? 10,
    idle_timeout: opts?.idleTimeout ?? 20,
    connect_timeout: opts?.connectTimeout ?? 30,
    prepare: isPooler ? false : false,
    ...(needsSsl ? { ssl: "require" as const } : {}),
  };

  return { url, options };
}
