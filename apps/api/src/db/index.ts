import { Injectable, OnModuleDestroy } from "@nestjs/common";
import { drizzle, PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { getEnv } from "../config/env";
import { normalizePgConnection } from "./pg-url";
import * as schema from "./schema";

export type AppDb = PostgresJsDatabase<typeof schema>;

const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface RlsDiagnostics {
  ok: boolean;
  currentRole: string;
  isSuperuser: boolean;
  bypassRls: boolean;
  enforcedTables: number;
  unprotectedTenantTables: string[];
  error?: string;
}

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  public readonly client: postgres.Sql;
  public readonly db: AppDb;

  constructor() {
    const env = getEnv();
    const conn = normalizePgConnection(env.DATABASE_URL, {
      max: env.DATABASE_POOL_MAX,
      idleTimeout: 20,
      connectTimeout: 30,
    });
    this.client = postgres(conn.url, conn.options);
    this.db = drizzle(this.client, { schema });
  }

  /**
   * Executes a callback inside a PostgreSQL transaction where `app.workspace_id`
   * (and optional `app.store_id`) are bound via `SET LOCAL`, with `app.platform_bypass`
   * explicitly forced to `false` for defense-in-depth. PostgreSQL Row-Level Security
   * (RLS) policies read these session variables so tenant isolation is enforced at
   * the database engine level even if an application query omits a WHERE clause.
   */
  async withTenant<T>(
    workspaceId: string,
    fn: (tx: AppDb) => Promise<T>,
    storeId?: string | null,
  ): Promise<T> {
    if (!workspaceId || !UUID_RX.test(workspaceId)) {
      throw new Error("Tenant context requires a valid UUID workspaceId.");
    }
    const cleanStoreId = storeId && UUID_RX.test(storeId) ? storeId : "";
    return this.db.transaction(async (tx) => {
      await tx.execute(
        sql`select
          set_config('app.platform_bypass', 'false', true),
          set_config('app.workspace_id', ${workspaceId}, true),
          set_config('app.store_id', ${cleanStoreId}, true)`,
      );
      return fn(tx as unknown as AppDb);
    });
  }

  /**
   * Executes platform-level operations (auth login, workspace registration,
   * cross-tenant scheduled worker sweeps) with explicit transaction-local platform bypass flag.
   */
  async withPlatformScope<T>(fn: (tx: AppDb) => Promise<T>): Promise<T> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.platform_bypass', 'true', true)`);
      return fn(tx as unknown as AppDb);
    });
  }

  async ping(): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
    const start = Date.now();
    try {
      await this.client`select 1 as ok`;
      return { ok: true, latencyMs: Date.now() - start };
    } catch (err: unknown) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message : "Database ping failed",
      };
    }
  }

  /**
   * Live PostgreSQL Row-Level Security verification for `/api/v1/system-health`.
   * Checks whether the connected DB role has SUPERUSER or BYPASSRLS (which would
   * nullify FORCE RLS) and verifies every workspace-scoped table has FORCE RLS + policy.
   */
  async getRlsDiagnostics(): Promise<RlsDiagnostics> {
    try {
      const [roleRow] = await this.client`
        SELECT
          current_user AS role_name,
          r.rolsuper AS is_super,
          r.rolbypassrls AS bypass_rls
        FROM pg_roles r
        WHERE r.rolname = current_user
        LIMIT 1
      `;

      const tenantTables = await this.client`
        SELECT
          c.relname AS table_name,
          c.relrowsecurity AS rls_enabled,
          c.relforcerowsecurity AS force_rls,
          (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policy_count
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind = 'r'
          AND (
            c.relname = 'workspaces'
            OR EXISTS (
              SELECT 1
              FROM information_schema.columns col
              WHERE col.table_schema = 'public'
                AND col.table_name = c.relname
                AND col.column_name = 'workspace_id'
            )
          )
        ORDER BY c.relname
      `;

      const unprotected: string[] = [];
      let enforced = 0;
      for (const row of tenantTables) {
        const protectedRow =
          Boolean(row.rls_enabled) &&
          Boolean(row.force_rls) &&
          Number(row.policy_count || 0) > 0;
        if (protectedRow) {
          enforced += 1;
        } else {
          unprotected.push(String(row.table_name));
        }
      }

      const isSuperuser = Boolean(roleRow?.is_super);
      const bypassRls = Boolean(roleRow?.bypass_rls);
      return {
        ok: !isSuperuser && !bypassRls && unprotected.length === 0,
        currentRole: String(roleRow?.role_name || "unknown"),
        isSuperuser,
        bypassRls,
        enforcedTables: enforced,
        unprotectedTenantTables: unprotected,
      };
    } catch (err: unknown) {
      return {
        ok: false,
        currentRole: "unknown",
        isSuperuser: false,
        bypassRls: false,
        enforcedTables: 0,
        unprotectedTenantTables: [],
        error: err instanceof Error ? err.message : "Failed to inspect RLS state",
      };
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.end({ timeout: 5 });
  }
}
