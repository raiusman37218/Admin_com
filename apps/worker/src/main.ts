import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { Queue, Worker } from "bullmq";
import Redis from "ioredis";
import pino from "pino";
import postgres from "postgres";
import { normalizePgUrl, QUEUE_NAMES } from "@commerce-os/shared";
import {
  processCommerceSync,
  processCourierSync,
  processMaintenance,
  processNotificationEmail,
  processOutboundWebhook,
} from "./processors/worker-handlers";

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

  const logger = pino({
    level: process.env.NODE_ENV === "production" ? "info" : "debug",
    redact: ["apiToken", "apiSecret", "password", "secretHeader", "smtpPass"],
  });

  if (
    process.env.NODE_ENV === "production" &&
    (!process.env.ENCRYPTION_MASTER_KEY ||
      process.env.ENCRYPTION_MASTER_KEY.startsWith("0123456789abcdef"))
  ) {
    throw new Error("Production worker requires a strong ENCRYPTION_MASTER_KEY.");
  }

  const redisUrl = process.env.REDIS_URL || "redis://localhost:6379";
  const dbUrl =
    process.env.DATABASE_ADMIN_URL ||
    process.env.DATABASE_URL ||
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
  const connection = { url: redisUrl, maxRetriesPerRequest: null };
  const deps = { sql, redis, logger };

  // Register repeatable scheduled jobs (replaces /api/internal/courier-sync cron & pixel cleanup)
  const courierQueue = new Queue(QUEUE_NAMES.COURIER_SYNC, { connection });
  await courierQueue.upsertJobScheduler(
    "scheduled-courier-tracking-sweep",
    { pattern: process.env.COURIER_SYNC_CRON || "*/15 * * * *" },
    { name: "scheduled-sweep", data: { workspaceId: null, orderId: null } },
  );

  const maintenanceQueue = new Queue(QUEUE_NAMES.MAINTENANCE, { connection });
  await maintenanceQueue.upsertJobScheduler(
    "nightly-maintenance-sweep",
    { pattern: "0 3 * * *" },
    { name: "nightly-cleanup", data: {} },
  );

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
    w.on("failed", (job, err) => {
      logger.error({ queue: w.name, jobId: job?.id, err: err.message }, "Background job failed");
    });
  }

  logger.info({ queues: Object.values(QUEUE_NAMES), concurrency }, "CommerceOS BullMQ Worker online");

  const shutdown = async () => {
    logger.info("Shutting down worker gracefully...");
    await Promise.allSettled([
      ...workers.map((w) => w.close()),
      courierQueue.close(),
      maintenanceQueue.close(),
      redis.quit(),
      sql.end({ timeout: 5 }),
    ]);
    process.exit(0);
  };

  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

bootstrapWorker().catch((err) => {
  console.error("Worker startup failed:", err);
  process.exit(1);
});
