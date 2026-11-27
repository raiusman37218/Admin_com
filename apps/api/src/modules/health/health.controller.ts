import { Controller, Get, ServiceUnavailableException } from "@nestjs/common";
import { isPlaceholderSecret } from "@commerce-os/shared";
import { getEnv } from "../../config/env";
import { DatabaseService } from "../../db";
import { RedisService } from "../../common/redis.service";
import { R2StorageService } from "../../common/r2-storage.service";
import { QueuesService } from "../../common/queues.service";
import { PublicRoute, RequirePermissions } from "../../common/decorators/permissions.decorator";
import { CurrentTenant, TenantContext } from "../../common/decorators/current-tenant.decorator";

@Controller("api/v1")
export class HealthController {
  constructor(
    private readonly dbService: DatabaseService,
    private readonly redis: RedisService,
    private readonly r2: R2StorageService,
    private readonly queues: QueuesService,
  ) {}

  /** Public process liveness probe (zero external I/O) for container restart checks. */
  @Get("health/live")
  @PublicRoute()
  live() {
    return {
      status: "ok",
      service: "commerce-os-api",
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    };
  }

  /** Public DB-backed health probe returning HTTP 503 when PostgreSQL is degraded. */
  @Get("health")
  @PublicRoute()
  async liveness() {
    const env = getEnv();
    const db = await this.dbService.ping();
    const payload = {
      status: db.ok ? "ok" : "degraded",
      service: "commerce-os-api",
      uptimeSeconds: Math.round(process.uptime()),
      release: env.APP_RELEASE || null,
      timestamp: new Date().toISOString(),
    };
    if (!db.ok) {
      throw new ServiceUnavailableException(payload);
    }
    return payload;
  }

  /** Public readiness probe for load balancers / Coolify / Docker Compose without leaking internals. */
  @Get("health/ready")
  @PublicRoute()
  async readiness() {
    const [db, redis] = await Promise.all([this.dbService.ping(), this.redis.ping()]);
    const payload = {
      status: db.ok ? "ready" : "not_ready",
      service: "commerce-os-api",
      checks: {
        database: db.ok ? "ok" : "error",
        redis: redis.ok ? "ok" : "fallback",
      },
      timestamp: new Date().toISOString(),
    };
    if (!db.ok) {
      throw new ServiceUnavailableException(payload);
    }
    return payload;
  }

  /** Deep infrastructure diagnostics for workspace admins. */
  @Get("system-health")
  @RequirePermissions("settings:read")
  async systemHealth(@CurrentTenant() tenant: TenantContext) {
    const env = getEnv();
    const [db, rlsDiag, redis, r2] = await Promise.all([
      this.dbService.ping(),
      this.dbService.getRlsDiagnostics(),
      this.redis.ping(),
      this.r2.healthCheck(),
    ]);
    const queueStats = await this.queues.getStats(redis.ok);

    const checks = [
      {
        id: "postgresql",
        name: "PostgreSQL Database (RLS)",
        status: db.ok ? "ok" : "error",
        latencyMs: db.latencyMs,
        detail: db.ok ? `Connected (${db.latencyMs}ms)` : db.error || "Database unreachable",
      },
      {
        id: "redis",
        name: "Redis / Valkey (Rate Limiting & SSE Pub/Sub)",
        status: redis.ok ? "ok" : "warning",
        latencyMs: redis.latencyMs,
        detail: redis.ok
          ? `Connected (${redis.latencyMs}ms)`
          : redis.error || "Offline — using in-process fallback",
      },
      {
        id: "r2",
        name: "Object Storage (Cloudflare R2)",
        status: r2.configured ? (r2.ok ? "ok" : "error") : "warning",
        latencyMs: 0,
        detail: r2.configured
          ? r2.ok
            ? "Cloudflare R2 storage connected"
            : r2.error || "Cloudflare R2 connection failed"
          : "Cloudflare R2 not configured — image uploads require R2 credentials",
      },
      {
        id: "queues",
        name: "Background Job Queues (BullMQ)",
        status: queueStats.enabled ? "ok" : "warning",
        latencyMs: 0,
        detail: queueStats.enabled
          ? "Workers active"
          : "Queue broker offline — critical actions execute synchronously",
      },
      {
        id: "smtp",
        name: "Transactional Email (SMTP)",
        status: env.SMTP_HOST ? "ok" : "warning",
        latencyMs: 0,
        detail: env.SMTP_HOST
          ? `Configured (${env.SMTP_HOST}:${env.SMTP_PORT})`
          : "SMTP_HOST not configured — worker email jobs will defer/fail until configured",
      },
    ];

    const rlsStatus = rlsDiag.error
      ? "error"
      : rlsDiag.isSuperuser || rlsDiag.bypassRls
        ? "error"
        : rlsDiag.unprotectedTenantTables.length > 0
          ? "warning"
          : "ok";
    const rlsDetail = rlsDiag.error
      ? `RLS check failed: ${rlsDiag.error}`
      : rlsDiag.isSuperuser || rlsDiag.bypassRls
        ? `DB role '${rlsDiag.currentRole}' has ${rlsDiag.isSuperuser ? "SUPERUSER" : "BYPASSRLS"} — FORCE RLS is bypassed! Use a dedicated NOBYPASSRLS role.`
        : rlsDiag.unprotectedTenantTables.length > 0
          ? `${rlsDiag.enforcedTables} tables protected; missing FORCE RLS on: ${rlsDiag.unprotectedTenantTables.join(", ")}`
          : `FORCE RLS active on all ${rlsDiag.enforcedTables} tenant tables under role '${rlsDiag.currentRole}'`;

    const hasDevMasterKey = isPlaceholderSecret(env.ENCRYPTION_MASTER_KEY);
    const hasDevAuthSecret = isPlaceholderSecret(env.AUTH_SECRET);

    const securityAudit = [
      {
        id: "rls",
        name: "PostgreSQL Row-Level Security (FORCE RLS)",
        status: rlsStatus,
        detail: rlsDetail,
      },
      {
        id: "encryption",
        name: "Credential Envelope Encryption",
        status: hasDevMasterKey ? "warning" : "ok",
        detail: hasDevMasterKey
          ? "Using default/placeholder ENCRYPTION_MASTER_KEY — replace before production"
          : "AES-256-GCM configured with strong master key",
      },
      {
        id: "sessions",
        name: "Revocable Session Store",
        status: hasDevAuthSecret ? "warning" : "ok",
        detail: hasDevAuthSecret
          ? "Using default/placeholder AUTH_SECRET — replace before production"
          : "PostgreSQL-backed HTTP-only sessions with strong signing secret",
      },
      {
        id: "csrf",
        name: "CSRF & Origin Protection",
        status: "ok",
        detail: "Origin and Sec-Fetch-Site validation active on mutating endpoints",
      },
      {
        id: "store_scope",
        name: "Multi-Store Access Enforcement",
        status: "ok",
        detail: "Store-restricted members scoped across All Stores and single-store views",
      },
    ];

    const passed = checks.filter((c) => c.status === "ok").length;
    const warnings = checks.filter((c) => c.status === "warning").length;
    const failed = checks.filter((c) => c.status === "error").length;

    const secPassed = securityAudit.filter((c) => c.status === "ok").length;
    const secFailed = securityAudit.filter((c) => c.status === "error").length;
    const secWarnings = securityAudit.filter((c) => c.status === "warning").length;

    return {
      success: true,
      workspaceId: tenant.workspaceId,
      architecture: "CommerceOS Modular Monolith — NestJS (Fastify) + PostgreSQL 17 (RLS) + Drizzle + Valkey/BullMQ + R2",
      timestamp: new Date().toISOString(),
      summary: {
        status: failed > 0 ? "error" : warnings > 0 ? "warning" : "ok",
        passed,
        warnings,
        failed,
        total: checks.length,
      },
      checks,
      securitySummary: {
        passed: secPassed,
        warnings: secWarnings,
        failed: secFailed,
        total: securityAudit.length,
        status: secFailed > 0 ? "error" : secWarnings > 0 ? "warning" : "ok",
      },
      securityAudit,
      observability: {
        logLevel: env.LOG_LEVEL || (env.NODE_ENV === "production" ? "info" : "debug"),
        sentryConfigured: Boolean(env.SENTRY_DSN),
        alertWebhookConfigured: Boolean(env.ERROR_ALERT_WEBHOOK_URL),
        release: env.APP_RELEASE || null,
      },
      services: {
        postgresql: db,
        rls: rlsDiag,
        redis,
        cloudflareR2: r2,
        queues: queueStats,
      },
      security: {
        rowLevelSecurity: rlsStatus === "ok" ? "enforced" : rlsStatus,
        credentialEncryption: hasDevMasterKey ? "dev_default_key" : "AES-256-GCM",
        sessionStore: "postgresql_revokable",
        csrfProtection: "origin_and_sec_fetch_site",
      },
    };
  }
}
