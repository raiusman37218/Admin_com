export interface NormalizedPgUrl {
  url: string;
  needsSsl: boolean;
  isPooler: boolean;
  prepare: boolean;
}

/**
 * Normalizes PostgreSQL connection strings for postgres.js compatibility with
 * managed providers (Neon, RDS, Railway, etc.):
 * - Strips `channel_binding` (causes TLS ECONNRESET in postgres.js on Neon).
 * - Automatically enables TLS when required by host or query string.
 * - Disables prepared statements ONLY for PgBouncer transaction poolers (`-pooler.`).
 * - Optionally rewrites Neon `-pooler.` hostnames to direct endpoints for DDL/migrations.
 */
export function normalizePgUrl(
  rawUrl: string,
  opts?: { direct?: boolean },
): NormalizedPgUrl {
  let url = String(rawUrl || "").trim();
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
    if (sslMode === "disable") {
      needsSsl = false;
    }
    if (
      opts?.direct &&
      parsed.hostname.includes("-pooler.") &&
      parsed.hostname.endsWith(".neon.tech")
    ) {
      parsed.hostname = parsed.hostname.replace("-pooler.", ".");
      isPooler = false;
    }
    url = parsed.toString();
  } catch {
    // Keep raw URL if URL parser rejects custom format
  }

  return {
    url,
    needsSsl,
    isPooler,
    prepare: !isPooler,
  };
}
