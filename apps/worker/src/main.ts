import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { Queue, Worker } from "bullmq";
import Redis from "ioredis";
import pino from "pino";
import postgres from "postgres";
import {
  createErrorReporter,
  isPlaceholderSecret,
  normalizePgUrl,
  QUEUE_NAMES,
} from "@commerce-os/shared";
import {
  closeMailTransporter,
  processCommerceSync,
  processCourierSync,
  processMaintenance,
  processNotificationEmail,
  processOutboundWebhook,
} from "./processors/worker-handlers";
import { startWorkerHealthServer } from "./health-server";

function loadWorkerDotEnv(): void {
  const candidates = [
    path.resolve(process.cwd(), ".env"),
    path.resolve(process.cwd(), "../../.env"),
    path.resolve(__dirname, "../../../.env"),
  ];
  const seen = new Set<string>();
  for (const filePath of candidates) {
    if (seen.has(filePath) || !existsSync(filePath)) continue;
    seen.add(filePath);
    try {
      const content = readFileSync(filePath, "utf8");
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;
        const eq = line.indexOf("=");
        if (eq <= 0) continue;
        const key = line.slice(0, eq).trim();
        let val = line.slice(eq + 1).trim();
        if (
          (val.startsWith('"') && val.endsWith('"')) ||
          (val.startsWith("'") && val.endsWith("'"))
        ) {
          val = val.slice(1, -1);
        }
        if (key && (process.env[key] === undefined || process.env[key] === "")) {
          process.env[key] = val;
        }
      }
    } catch {
      // Ignore unreadable env file
    }
  }
}

async function bootstrapWorker() {
  loadWorkerDotEnv();

  const nodeEnv = process.env.NODE_ENV || "development";
  const release = process.env.APP_RELEASE || "";
  const logger = pino({
    base: {
      service: "commerce-os-worker",
      env: nodeEnv,
      ...(release ? { release } : {}),
    },
    level: process.env.LOG_LEVEL || (nodeEnv === "production" ? "info" : "debug"),
    redact: [
      "apiToken",
      "apiSecret",
      "password",
      "secretHeader",
      "smtpPass",
      "resetUrl",
      "inviteUrl",
      "token",
    ],
  });

  if (
    nodeEnv === "production" &&
    isPlaceholderSecret(process.env.ENCRYPTION_MASTER_KEY || "")
  ) {
    throw new Error("Production worker requires a strong non-placeholder ENCRYPTION_MASTER_KEY.");
  }

  const errorReporter = createErrorReporter({
    service: "commerce-os-worker",
    environment: process.env.SENTRY_ENVIRONMENT || nodeEnv,
    release: release || undefined,
    sentryDsn: process.env.SENTRY_DSN || undefined,
    alertWebhookUrl: process.env.ERROR_ALERT_WEBHOOK_URL || undefined,
  });

  const redisUrl = process.env.REDIS_URL || "redis://localhost:6379";
  const dbUrl =
    process.env.DATABASE_URL ||
    process.env.DATABASE_ADMIN_URL ||
    "postgresql://commerce_app:change_me@localhost:5432/commerce_os";
  const concurrency = Math.max(1, Number(process.env.WORKER_CONCURRENCY || 5));

  const pgConn = normalizePgUrl(dbUrl);
  const sql = postgres(pgConn.url, {
    max: 10,
    idle_timeout: 20,
    connect_timeout: 30,
    prepare: pgConn.prepare,
    ...(pgConn.needsSsl ? { ssl: "require" as const } : {}),
  });
  const redis = new Redis(redisUrl, { maxRetriesPerRequest: null });
  redis.on("error", (err) => {
    logger.warn({ err: err.message }, "Worker Redis client connection warning");
  });

  const connection = { url: redisUrl, maxRetriesPerRequest: null };
  const defaultJobOptions = {
    attempts: 5,
    backoff: { type: "exponential" as const, delay: 3000 },
    removeOnComplete: { count: 500 },
    removeOnFail: { count: 1000 },
  };

  // Register repeatable scheduled jobs & outbound webhook queue for fan-out/follow-up webhooks
  const courierQueue = new Queue(QUEUE_NAMES.COURIER_SYNC, { connection, defaultJobOptions });
  const outboundWebhooksQueue = new Queue(QUEUE_NAMES.OUTBOUND_WEBHOOKS, { connection, defaultJobOptions });
  const maintenanceQueue = new Queue(QUEUE_NAMES.MAINTENANCE, { connection, defaultJobOptions });

  for (const q of [courierQueue, outboundWebhooksQueue, maintenanceQueue]) {
    q.on("error", (err) => {
      logger.warn({ queue: q.name, err: err.message }, "Worker BullMQ queue warning");
    });
  }

  await courierQueue.upsertJobScheduler(
    "scheduled-courier-tracking-sweep",
    { pattern: process.env.COURIER_SYNC_CRON || "*/15 * * * *" },
    { name: "scheduled-sweep", data: { workspaceId: null, orderId: null }, opts: defaultJobOptions },
  );

  await maintenanceQueue.upsertJobScheduler(
    "nightly-maintenance-sweep",
    { pattern: process.env.MAINTENANCE_CRON || "0 3 * * *" },
    { name: "nightly-cleanup", data: {}, opts: defaultJobOptions },
  );

  const deps = { sql, redis, logger, outboundWebhooksQueue };

  const workers = [
    new Worker(QUEUE_NAMES.COURIER_SYNC, (job) => processCourierSync(job, deps), {
      connection,
      concurrency,
      limiter: { max: 10, duration: 1000 },
    }),
    new Worker(QUEUE_NAMES.COMMERCE_SYNC, (job) => processCommerceSync(job, deps), {
      connection,
      concurrency,
    }),
    new Worker(QUEUE_NAMES.OUTBOUND_WEBHOOKS, (job) => processOutboundWebhook(job, deps), {
      connection,
      concurrency,
    }),
    new Worker(QUEUE_NAMES.NOTIFICATIONS, (job) => processNotificationEmail(job, deps), {
      connection,
      concurrency,
    }),
    new Worker(QUEUE_NAMES.MAINTENANCE, (job) => processMaintenance(job, deps), {
      connection,
      concurrency: 1,
    }),
  ];

  for (const w of workers) {
    w.on("completed", (job, result) => {
      logger.info(
        { queue: w.name, jobId: job.id, jobName: job.name, result },
        "Background job completed",
      );
    });
    w.on("failed", (job, err) => {
      const maxAttempts = Number(job?.opts?.attempts ?? 1);
      const attemptsMade = job?.attemptsMade ?? 0;
      logger.error(
        { queue: w.name, jobId: job?.id, jobName: job?.name, attemptsMade, maxAttempts, err: err.message },
        "Background job failed",
      );
      if (attemptsMade >= maxAttempts) {
        void errorReporter.captureException(err, {
          queue: w.name,
          jobId: job?.id,
          jobName: job?.name,
          attemptsMade,
          maxAttempts,
        });
      }
    });
    w.on("stalled", (jobId) => {
      logger.warn({ queue: w.name, jobId }, "Background job stalled");
    });
    w.on("error", (err) => {
      logger.error({ queue: w.name, err: err.message }, "Worker instance error");
      void errorReporter.captureException(err, { queue: w.name, kind: "workerError" });
    });
  }

  let isShuttingDown = false;
  const rawHealthPort = process.env.WORKER_HEALTH_PORT;
  const parsedHealthPort = rawHealthPort === undefined ? 4001 : Number(rawHealthPort);
  const healthServer = await startWorkerHealthServer({
    port: Number.isFinite(parsedHealthPort) ? parsedHealthPort : 4001,
    enabled: Number.isFinite(parsedHealthPort) && parsedHealthPort > 0,
    host: "127.0.0.1",
    logger,
    getStats: () => ({
      concurrency,
      queues: Object.values(QUEUE_NAMES),
      errorMonitoring: errorReporter.isEnabled(),
    }),
    checkReady: async () => {
      if (isShuttingDown) {
        return { ok: false, details: { shuttingDown: true } };
      }
      const [dbOk, redisOk] = await Promise.all([
        sql`SELECT 1`.then(() => true).catch(() => false),
        redis.ping().then((res) => res === "PONG").catch(() => false),
      ]);
      return {
        ok: dbOk && redisOk,
        details: {
          database: dbOk ? "ok" : "error",
          redis: redisOk ? "ok" : "error",
        },
      };
    },
  });

  logger.info(
    {
      queues: Object.values(QUEUE_NAMES),
      concurrency,
      healthPort: healthServer.port || null,
      errorMonitoring: errorReporter.isEnabled(),
    },
    "CommerceOS BullMQ Worker online",
  );

  const shutdown = async (signal: string, exitCode = 0) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    logger.info({ signal }, "Shutting down worker gracefully...");

    const forceTimer = setTimeout(() => {
      logger.error({ signal }, "Worker forced shutdown after 15s timeout");
      process.exit(1);
    }, 15_000);
    forceTimer.unref?.();

    await Promise.allSettled([
      healthServer.close(),
      ...workers.map((w) => w.close()),
      courierQueue.close(),
      outboundWebhooksQueue.close(),
      maintenanceQueue.close(),
    ]);
    closeMailTransporter();
    await Promise.allSettled([redis.quit(), sql.end({ timeout: 5 })]);
    clearTimeout(forceTimer);
    process.exit(exitCode);
  };

  process.on("unhandledRejection", (reason) => {
    logger.error(
      { err: reason instanceof Error ? { name: reason.name, message: reason.message, stack: reason.stack } : reason },
      "Unhandled promise rejection in worker process",
    );
    void errorReporter.captureException(reason, { kind: "unhandledRejection" });
  });

  process.on("uncaughtException", (err) => {
    logger.fatal(
      { err: { name: err.name, message: err.message, stack: err.stack } },
      "Uncaught exception in worker process",
    );
    void errorReporter.captureException(err, { kind: "uncaughtException" });
    void shutdown("uncaughtException", 1);
  });

  process.on("SIGTERM", () => void shutdown("SIGTERM", 0));
  process.on("SIGINT", () => void shutdown("SIGINT", 0));
}

bootstrapWorker().catch((err) => {
  console.error("Worker startup failed:", err);
  process.exit(1);
});
