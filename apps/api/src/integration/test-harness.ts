import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import postgres from "postgres";
import fastifyCookie from "@fastify/cookie";
import fastifyMultipart from "@fastify/multipart";
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter, NestFastifyApplication } from "@nestjs/platform-fastify";

// Ensure test mode is active before AppModule / env / RedisService instantiate
process.env.NODE_ENV = "test";

import { AppModule } from "../app.module";
import { getEnv } from "../config/env";
import { CryptoService } from "../common/crypto.service";
import { RedisService } from "../common/redis.service";
import { DatabaseService } from "../db";
import { normalizePgConnection } from "../db/pg-url";
import { users, workspaces } from "../db/schema";

export interface TestAppContext {
  app: NestFastifyApplication;
  db: DatabaseService;
  crypto: CryptoService;
  redis: RedisService;
  origin: string;
  trackedWorkspaceIds: string[];
  trackedUserIds: string[];
  cleanup: () => Promise<void>;
}

export interface RegisteredTenant {
  cookie: string;
  email: string;
  password: string;
  userId: string;
  workspaceId: string;
  storeId: string;
  body: Record<string, any>;
}

export function extractSessionCookie(res: {
  headers: Record<string, string | string[] | number | undefined>;
}): string {
  const raw = res.headers["set-cookie"];
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  for (const item of list) {
    const match = String(item).match(/(commerce_os_session=[^;]+)/);
    if (match) return match[1];
  }
  return "";
}

export function authHeaders(
  cookie: string,
  origin: string,
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    cookie,
    origin,
    "content-type": "application/json",
    ...extra,
  };
}

export function parseJsonBody<T = Record<string, any>>(res: { body: string }): T {
  return JSON.parse(res.body) as T;
}

export async function createTestApp(): Promise<TestAppContext> {
  const env = getEnv();
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({ bodyLimit: 10 * 1024 * 1024 }),
    { rawBody: true, logger: false },
  );

  await app.register(fastifyCookie, { secret: env.AUTH_SECRET });
  await app.register(fastifyMultipart, {
    limits: { files: 8, fileSize: env.MAX_UPLOAD_MB * 1024 * 1024 },
  });

  await app.init();
  await app.getHttpAdapter().getInstance().ready();

  const db = app.get(DatabaseService);
  const crypto = app.get(CryptoService);
  const redis = app.get(RedisService);
  const origin = env.APP_BASE_URL.replace(/\/$/, "");
  const trackedWorkspaceIds: string[] = [];
  const trackedUserIds: string[] = [];

  if (redis.client.status === "ready") {
    const rlKeys = await redis.client.keys("rl:auth:*").catch(() => []);
    if (rlKeys.length > 0) {
      await redis.client.del(...rlKeys).catch(() => {});
    }
  }

  return {
    app,
    db,
    crypto,
    redis,
    origin,
    trackedWorkspaceIds,
    trackedUserIds,
    async cleanup() {
      const wsIds = [...new Set(trackedWorkspaceIds)];
      const userIds = [...new Set(trackedUserIds)];
      try {
        await db.withPlatformScope(async (tx) => {
          if (wsIds.length > 0) {
            await tx.delete(workspaces).where(inArray(workspaces.id, wsIds));
          }
          if (userIds.length > 0) {
            await tx.delete(users).where(inArray(users.id, userIds));
          }
        });
      } finally {
        await app.close();
      }
    },
  };
}

export async function registerTenant(
  ctx: TestAppContext,
  label: string,
  currencyCode = "PKR",
  countryCode = "PK",
): Promise<RegisteredTenant> {
  const email = `qa-p6-${label}-${randomUUID().slice(0, 8)}@test.commerceos.local`;
  const password = "StrongPass!2026";
  const res = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/auth/register",
    headers: { origin: ctx.origin, "content-type": "application/json" },
    payload: JSON.stringify({
      name: `QA User ${label}`,
      email,
      password,
      workspaceName: `QA Workspace ${label} ${randomUUID().slice(0, 4)}`,
      storeName: `QA Store ${label}`,
      currencyCode,
      countryCode,
    }),
  });
  assert.equal(res.statusCode, 201, `registerTenant(${label}) failed (${res.statusCode}): ${res.body}`);
  const cookie = extractSessionCookie(res);
  assert.ok(cookie, `registerTenant(${label}) did not set commerce_os_session cookie`);
  const body = parseJsonBody<Record<string, any>>(res);
  const workspaceId = String(body.workspace.id);
  const userId = String(body.user.id);
  const storeId = String(body.store.id);
  ctx.trackedWorkspaceIds.push(workspaceId);
  ctx.trackedUserIds.push(userId);
  return { cookie, email, password, userId, workspaceId, storeId, body };
}

export async function ensureRlsVerifyRole(db: DatabaseService): Promise<void> {
  const env = getEnv();
  const [roleRow] = await db.client`SELECT current_user AS role_name`;
  const runtimeRole = String(roleRow?.role_name || "").trim();

  const applyWithClient = async (client: postgres.Sql) => {
    await client`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'commerce_rls_verify') THEN
          CREATE ROLE commerce_rls_verify NOLOGIN NOBYPASSRLS;
        END IF;
      END
      $$;
    `;
    await client`GRANT USAGE ON SCHEMA public TO commerce_rls_verify`;
    await client`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO commerce_rls_verify`;
    if (runtimeRole) {
      await client.unsafe(
        `GRANT commerce_rls_verify TO "${runtimeRole.replace(/"/g, '""')}"`,
      );
    }
  };

  if (env.DATABASE_ADMIN_URL && env.DATABASE_ADMIN_URL !== env.DATABASE_URL) {
    const conn = normalizePgConnection(env.DATABASE_ADMIN_URL, { direct: true, max: 1 });
    const adminSql = postgres(conn.url, conn.options);
    try {
      await applyWithClient(adminSql);
      return;
    } finally {
      await adminSql.end({ timeout: 3 });
    }
  }

  await db.withPlatformScope(async () => {
    await applyWithClient(db.client);
  });
}
