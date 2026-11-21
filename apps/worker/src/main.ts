import { Queue, Worker } from "bullmq";
import Redis from "ioredis";
import pino from "pino";
import postgres from "postgres";
import { QUEUE_NAMES } from "@commerce-os/shared";
import {
  processCommerceSync,
  processCourierSync,
  processMaintenance,
  processNotificationEmail,
  processOutboundWebhook,
} from "./processors/worker-handlers";

async function bootstrapWorker() {
  const logger = pino({ level: process.env.NODE_ENV === "production" ? "info" : "debug" });
  const redisUrl = process.env.REDIS_URL || "redis://localhost:6379";
  const dbUrl = process.env.DATABASE_ADMIN_URL || process.env.DATABASE_URL || "postgresql://commerce_app:change_me@localhost:5432/commerce_os";
  const concurrency = Math.max(1, Number(process.env.WORKER_CONCURRENCY || 5));

  const sql = postgres(dbUrl, { max: 10, idle_timeout: 20 });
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
