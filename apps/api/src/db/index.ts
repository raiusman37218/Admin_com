import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { drizzle, PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { getEnv } from "../config/env";
import { normalizePgConnection } from "./pg-url";
import * as schema from "./schema";

export type AppDb = PostgresJsDatabase<typeof schema>;

@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DatabaseService.name);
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
   * Idempotently ensures Phase 0 schema columns exist so live dev instances
   * never fail with missing-column errors before manual `npm run db:migrate`.
   * Wrapped in try/catch for restricted production DB roles without DDL rights.
   */
  async onModuleInit(): Promise<void> {
    try {
      await this.client`
        ALTER TABLE inventory_levels
          ADD COLUMN IF NOT EXISTS incoming integer NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS damaged integer NOT NULL DEFAULT 0
      `;
      await this.client`
        ALTER TABLE orders
          ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1,
          ADD COLUMN IF NOT EXISTS idempotency_key text,
          ADD COLUMN IF NOT EXISTS cod_confirmation_status text NOT NULL DEFAULT 'not_required',
          ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
          ADD COLUMN IF NOT EXISTS cancel_reason text,
          ADD COLUMN IF NOT EXISTS archived_at timestamptz
      `;
      await this.client`
        CREATE UNIQUE INDEX IF NOT EXISTS orders_store_idempotency_uniq
          ON orders (store_id, idempotency_key)
          WHERE idempotency_key IS NOT NULL
      `;
      await this.client`
        ALTER TABLE order_items
          ADD COLUMN IF NOT EXISTS qty_reserved integer NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS qty_fulfilled integer NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS qty_returned integer NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS qty_cancelled integer NOT NULL DEFAULT 0
      `;
      await this.client`
        ALTER TABLE order_returns
          ADD COLUMN IF NOT EXISTS restocked_at timestamptz
      `;
    } catch (err: unknown) {
      this.logger.warn(
        `Skipped auto-DDL check (run 'npm run db:migrate' with owner credentials if columns are missing): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * Executes a callback inside a PostgreSQL transaction where `app.workspace_id`
   * (and optional `app.store_id`) are bound via `SET LOCAL`. PostgreSQL Row-Level
   * Security (RLS) policies read these session variables so tenant isolation is
   * enforced at the database engine level even if an application query omits a WHERE clause.
   */
  async withTenant<T>(
    workspaceId: string,
    fn: (tx: AppDb) => Promise<T>,
    storeId?: string | null,
  ): Promise<T> {
    if (!workspaceId) {
      throw new Error("Tenant context requires a valid workspaceId.");
    }
    return this.db.transaction(async (tx) => {
      await tx.execute(
        sql`select set_config('app.workspace_id', ${workspaceId}, true), set_config('app.store_id', ${storeId || ""}, true)`,
      );
      return fn(tx as unknown as AppDb);
    });
  }

  /**
   * Executes platform-level operations (auth login, workspace registration,
   * cross-tenant scheduled worker sweeps) with explicit platform bypass flag.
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

  async onModuleDestroy(): Promise<void> {
    await this.client.end({ timeout: 5 });
  }
}
