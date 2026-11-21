import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { Queue } from "bullmq";
import { QUEUE_NAMES } from "@commerce-os/shared";
import { getEnv } from "../config/env";

@Injectable()
export class QueuesService implements OnModuleDestroy {
  private readonly logger = new Logger(QueuesService.name);
  private lastErrorLogAt = 0;
  public readonly courierSync: Queue;
  public readonly commerceSync: Queue;
  public readonly outboundWebhooks: Queue;
  public readonly notifications: Queue;
  public readonly maintenance: Queue;

  constructor() {
    const env = getEnv();
    const isTest = env.NODE_ENV === "test";
    const connection = {
      url: env.REDIS_URL,
      maxRetriesPerRequest: null,
      connectTimeout: 1500,
      enableOfflineQueue: false,
      retryStrategy(times: number) {
        if (isTest && times > 2) return null;
        return Math.min(times * 1000, 15_000);
      },
    };
    const defaultJobOptions = {
      attempts: 5,
      backoff: { type: "exponential" as const, delay: 3000 },
      removeOnComplete: { count: 500 },
      removeOnFail: { count: 1000 },
    };

    this.courierSync = new Queue(QUEUE_NAMES.COURIER_SYNC, { connection, defaultJobOptions });
    this.commerceSync = new Queue(QUEUE_NAMES.COMMERCE_SYNC, { connection, defaultJobOptions });
    this.outboundWebhooks = new Queue(QUEUE_NAMES.OUTBOUND_WEBHOOKS, { connection, defaultJobOptions });
    this.notifications = new Queue(QUEUE_NAMES.NOTIFICATIONS, { connection, defaultJobOptions });
    this.maintenance = new Queue(QUEUE_NAMES.MAINTENANCE, { connection, defaultJobOptions });

    for (const q of [
      this.courierSync,
      this.commerceSync,
      this.outboundWebhooks,
      this.notifications,
      this.maintenance,
    ]) {
      q.on("error", (err) => {
        const now = Date.now();
        if (now - this.lastErrorLogAt > 60_000) {
          this.lastErrorLogAt = now;
          this.logger.warn(`BullMQ queue (${q.name}) broker warning: ${err.message}`);
        }
      });
    }
  }

  async safeEnqueue(queue: Queue, name: string, data: Record<string, unknown>, opts?: { jobId?: string }) {
    try {
      return await Promise.race([
        queue.add(name, data, opts),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
      ]);
    } catch {
      return null;
    }
  }

  async getStats(
    redisConnected = true,
  ): Promise<{
    enabled: boolean;
    queues: Record<string, { waiting: number; active: number; failed: number }>;
  }> {
    const list = [
      [QUEUE_NAMES.COURIER_SYNC, this.courierSync],
      [QUEUE_NAMES.COMMERCE_SYNC, this.commerceSync],
      [QUEUE_NAMES.OUTBOUND_WEBHOOKS, this.outboundWebhooks],
      [QUEUE_NAMES.NOTIFICATIONS, this.notifications],
      [QUEUE_NAMES.MAINTENANCE, this.maintenance],
    ] as const;

    const out: Record<string, { waiting: number; active: number; failed: number }> = {};
    if (!redisConnected) {
      for (const [name] of list) {
        out[name] = { waiting: 0, active: 0, failed: 0 };
      }
      return { enabled: false, queues: out };
    }

    let anyReachable = false;
    await Promise.all(
      list.map(async ([name, q]) => {
        try {
          const counts = await Promise.race([
            q.getJobCounts("waiting", "active", "failed"),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 1000)),
          ]);
          if (counts) {
            anyReachable = true;
            out[name] = {
              waiting: counts.waiting || 0,
              active: counts.active || 0,
              failed: counts.failed || 0,
            };
          } else {
            out[name] = { waiting: 0, active: 0, failed: 0 };
          }
        } catch {
          out[name] = { waiting: 0, active: 0, failed: 0 };
        }
      }),
    );
    return { enabled: anyReachable, queues: out };
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.allSettled([
      this.courierSync.close(),
      this.commerceSync.close(),
      this.outboundWebhooks.close(),
      this.notifications.close(),
      this.maintenance.close(),
    ]);
  }
}
