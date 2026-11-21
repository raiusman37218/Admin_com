import type postgres from "postgres";
import { normalizePgUrl } from "@commerce-os/shared";

export interface NormalizedPgConnection {
  url: string;
  options: postgres.Options<Record<string, postgres.PostgresType>>;
}

/**
 * Normalizes PostgreSQL connection strings for postgres.js compatibility with
 * managed providers (Neon, RDS, Railway):
 * - Strips `channel_binding=require` (causes TLS ECONNRESET in postgres.js on Neon).
 * - Automatically enables TLS (`ssl: "require"`) when required by host or query string.
 * - Disables prepared statements ONLY for PgBouncer transaction poolers (`-pooler.`).
 * - Optionally switches Neon `-pooler` hosts to direct endpoints for DDL migrations/seeding.
 */
export function normalizePgConnection(
  rawUrl: string,
  opts?: { direct?: boolean; max?: number; idleTimeout?: number; connectTimeout?: number },
): NormalizedPgConnection {
  const normalized = normalizePgUrl(rawUrl, { direct: opts?.direct });

  const options: postgres.Options<Record<string, postgres.PostgresType>> = {
    max: opts?.max ?? 10,
    idle_timeout: opts?.idleTimeout ?? 20,
    connect_timeout: opts?.connectTimeout ?? 30,
    prepare: normalized.prepare,
    ...(normalized.needsSsl ? { ssl: "require" as const } : {}),
  };

  return { url: normalized.url, options };
}
