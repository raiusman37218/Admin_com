import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { ServiceUnavailableException } from "@nestjs/common";
import { getEnv, resetEnvCacheForTests } from "./config/env";
import { HealthController } from "./modules/health/health.controller";
import type { DatabaseService } from "./db";
import type { RedisService } from "./common/redis.service";
import type { R2StorageService } from "./common/r2-storage.service";
import type { QueuesService } from "./common/queues.service";
import type { TenantContext } from "./common/decorators/current-tenant.decorator";

function buildHealthController(opts: { dbOk: boolean; redisOk?: boolean }) {
  const dbStub = {
    ping: async () => ({
      ok: opts.dbOk,
      latencyMs: 3,
      ...(opts.dbOk ? {} : { error: "connection refused" }),
    }),
    getRlsDiagnostics: async () => ({
      ok: true,
      currentRole: "commerce_app",
      isSuperuser: false,
      bypassRls: false,
      enforcedTables: 60,
      unprotectedTenantTables: [],
    }),
  } as unknown as DatabaseService;

  const redisStub = {
    ping: async () => ({
      ok: opts.redisOk ?? true,
      latencyMs: 1,
      mode: (opts.redisOk ?? true) ? "redis" : "memory_fallback",
    }),
  } as unknown as RedisService;

  const r2Stub = {
    healthCheck: async () => ({ configured: false, ok: false, error: "not configured" }),
  } as unknown as R2StorageService;

  const queuesStub = {
    getStats: async (connected: boolean) => ({ enabled: connected, queues: {} }),
  } as unknown as QueuesService;

  return new HealthController(dbStub, redisStub, r2Stub, queuesStub);
}

test("HealthController live, health, and readiness probes return 200 on healthy DB and 503 on degraded DB", async () => {
  const healthy = buildHealthController({ dbOk: true, redisOk: true });
  const live = healthy.live();
  assert.equal(live.status, "ok");
  assert.equal(live.service, "commerce-os-api");
  assert.equal(typeof live.uptimeSeconds, "number");

  const liveness = await healthy.liveness();
  assert.equal(liveness.status, "ok");

  const ready = await healthy.readiness();
  assert.equal(ready.status, "ready");
  assert.deepEqual(ready.checks, { database: "ok", redis: "ok" });

  // Healthy controller when Redis is in fallback mode should still report ready
  const fallbackRedis = buildHealthController({ dbOk: true, redisOk: false });
  const fallbackReady = await fallbackRedis.readiness();
  assert.equal(fallbackReady.status, "ready");
  assert.deepEqual(fallbackReady.checks, { database: "ok", redis: "fallback" });

  // Degraded PostgreSQL must fail readiness & /health with 503 without leaking role/credentials
  const degraded = buildHealthController({ dbOk: false, redisOk: true });
  assert.equal(degraded.live().status, "ok");
  await assert.rejects(
    () => degraded.liveness(),
    (err: unknown) => err instanceof ServiceUnavailableException,
  );
  await assert.rejects(
    () => degraded.readiness(),
    (err: unknown) => err instanceof ServiceUnavailableException,
  );

  const tenant = { workspaceId: "00000000-0000-0000-0000-000000000001" } as TenantContext;
  const sys = await healthy.systemHealth(tenant);
  assert.equal(sys.success, true);
  assert.equal(
    sys.checks.some((c) => c.id === "smtp"),
    true,
  );
  assert.equal(typeof sys.observability.sentryConfigured, "boolean");
  assert.equal(typeof sys.observability.alertWebhookConfigured, "boolean");
});

test("getEnv enforces strong non-placeholder AUTH_SECRET and ENCRYPTION_MASTER_KEY in production", () => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevAuth = process.env.AUTH_SECRET;
  const prevKey = process.env.ENCRYPTION_MASTER_KEY;

  try {
    resetEnvCacheForTests();
    process.env.NODE_ENV = "production";
    process.env.AUTH_SECRET = "replace_with_64_hex_char_random_secret_for_session_signing";
    process.env.ENCRYPTION_MASTER_KEY =
      "9f3e7b1c4d2a8056f1c9e3a4b7d2081f6e4c9a2b5d8013f7e2a6c4d9b1085f23";

    assert.throws(() => getEnv(), /Production requires strong non-placeholder/);

    resetEnvCacheForTests();
    process.env.AUTH_SECRET =
      "9f3e7b1c4d2a8056f1c9e3a4b7d2081f6e4c9a2b5d8013f7e2a6c4d9b1085f23";
    process.env.ENCRYPTION_MASTER_KEY =
      "c7e1a9d4f2803b659e2d4a7c1f8b306e5d2a9c7b4f1083e6d5a2b8c9f4017e3a";
    const valid = getEnv();
    assert.equal(valid.NODE_ENV, "production");
    assert.equal(valid.DATABASE_APP_ROLE, "commerce_app");
  } finally {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevAuth === undefined) delete process.env.AUTH_SECRET;
    else process.env.AUTH_SECRET = prevAuth;
    if (prevKey === undefined) delete process.env.ENCRYPTION_MASTER_KEY;
    else process.env.ENCRYPTION_MASTER_KEY = prevKey;
    resetEnvCacheForTests();
  }
});
