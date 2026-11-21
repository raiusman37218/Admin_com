import { EventEmitter } from "node:events";
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import Redis from "ioredis";
import { RealtimeTenantEvent } from "@commerce-os/shared";
import { getEnv } from "../config/env";

interface MemoryRateBucket {
  count: number;
  expiresAt: number;
}

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  public readonly client: Redis;
  private readonly subClient: Redis;
  private readonly localEvents = new EventEmitter();
  private readonly memoryRateBuckets = new Map<string, MemoryRateBucket>();
  private cleanupInterval: NodeJS.Timeout | null = null;

  constructor() {
    const url = getEnv().REDIS_URL;
    const opts = {
      maxRetriesPerRequest: null,
      enableReadyCheck: true,
      lazyConnect: true,
      connectTimeout: 2000,
      retryStrategy(times: number) {
        if (times > 3) return null; // Stop retries cleanly when local Redis is intentionally absent
        return Math.min(times * 300, 1000);
      },
    };
    this.client = new Redis(url, opts);
    this.subClient = new Redis(url, opts);
    this.client.on("error", () => {});
    this.subClient.on("error", () => {});
    this.localEvents.setMaxListeners(200);
  }

  async onModuleInit(): Promise<void> {
    // Non-blocking bounded attempt (max 1.5s) so API startup never stalls when Redis is offline locally
    const connectAttempt = Promise.allSettled([
      this.client.connect(),
      this.subClient.connect(),
    ]);
    const outcome = await Promise.race([
      connectAttempt.then((results) => ({ timedOut: false, results })),
      new Promise<{ timedOut: true; results: null }>((resolve) =>
        setTimeout(() => resolve({ timedOut: true, results: null }), 1500),
      ),
    ]);
    const connected =
      !outcome.timedOut &&
      Boolean(outcome.results?.every((r) => r.status === "fulfilled"));
    if (connected) {
      this.logger.log("Connected to Redis/Valkey for distributed rate limiting and SSE Pub/Sub.");
    } else {
      this.logger.warn(
        "Redis/Valkey unavailable — running with in-process rate limiting and local EventEmitter SSE fallback.",
      );
    }

    this.cleanupInterval = setInterval(() => {
      const now = Date.now();
      for (const [k, v] of this.memoryRateBuckets.entries()) {
        if (v.expiresAt <= now) this.memoryRateBuckets.delete(k);
      }
    }, 60_000);
    this.cleanupInterval.unref?.();
  }

  /** Distributed fixed-window rate limiter using Redis INCR + EXPIRE, with in-memory fallback. */
  async checkRateLimit(
    bucket: string,
    key: string,
    maxRequests: number,
    windowSeconds: number,
  ): Promise<{ allowed: boolean; remaining: number; retryAfterSeconds: number }> {
    const redisKey = `rl:${bucket}:${key}`;
    if (this.client.status === "ready") {
      try {
        const count = await this.client.incr(redisKey);
        if (count === 1) {
          await this.client.expire(redisKey, windowSeconds);
        }
        const ttl = await this.client.ttl(redisKey);
        return {
          allowed: count <= maxRequests,
          remaining: Math.max(0, maxRequests - count),
          retryAfterSeconds: ttl > 0 ? ttl : windowSeconds,
        };
      } catch {
        // Fall through to in-memory limiter so rate limiting is never silently disabled
      }
    }

    const now = Date.now();
    const existing = this.memoryRateBuckets.get(redisKey);
    if (!existing || existing.expiresAt <= now) {
      this.memoryRateBuckets.set(redisKey, {
        count: 1,
        expiresAt: now + windowSeconds * 1000,
      });
      return {
        allowed: 1 <= maxRequests,
        remaining: Math.max(0, maxRequests - 1),
        retryAfterSeconds: windowSeconds,
      };
    }

    existing.count += 1;
    const retryAfterSeconds = Math.max(1, Math.ceil((existing.expiresAt - now) / 1000));
    return {
      allowed: existing.count <= maxRequests,
      remaining: Math.max(0, maxRequests - existing.count),
      retryAfterSeconds,
    };
  }

  /** Publish a realtime event to a workspace's SSE channel (Redis Pub/Sub or local EventEmitter). */
  async publishTenantEvent(event: RealtimeTenantEvent): Promise<void> {
    const channel = `tenant:${event.workspaceId}:events`;
    if (this.client.status === "ready") {
      try {
        await this.client.publish(channel, JSON.stringify(event));
        return;
      } catch {
        // Fallback to local emitter
      }
    }
    this.localEvents.emit(channel, event);
  }

  /** Subscribe to a workspace's SSE channel. Returns an unsubscribe cleanup callback. */
  async subscribeTenantEvents(
    workspaceId: string,
    handler: (event: RealtimeTenantEvent) => void,
  ): Promise<() => Promise<void>> {
    const channel = `tenant:${workspaceId}:events`;
    const localListener = (ev: RealtimeTenantEvent) => handler(ev);
    this.localEvents.on(channel, localListener);

    let redisListener: ((incomingChannel: string, message: string) => void) | null = null;
    if (this.subClient.status === "ready") {
      redisListener = (incomingChannel: string, message: string) => {
        if (incomingChannel !== channel) return;
        try {
          handler(JSON.parse(message) as RealtimeTenantEvent);
        } catch {
          // ignore malformed message
        }
      };
      try {
        await this.subClient.subscribe(channel);
        this.subClient.on("message", redisListener);
      } catch {
        redisListener = null;
      }
    }

    return async () => {
      this.localEvents.off(channel, localListener);
      if (redisListener) {
        this.subClient.off("message", redisListener);
        await this.subClient.unsubscribe(channel).catch(() => {});
      }
    };
  }

  async ping(): Promise<{ ok: boolean; latencyMs: number; mode: "redis" | "memory_fallback"; error?: string }> {
    if (this.client.status !== "ready") {
      return {
        ok: false,
        latencyMs: 0,
        mode: "memory_fallback",
        error: "Redis/Valkey not connected (using in-process rate limiter & local SSE fallback)",
      };
    }
    const start = Date.now();
    try {
      const pong = await this.client.ping();
      return { ok: pong === "PONG", latencyMs: Date.now() - start, mode: "redis" };
    } catch (err: unknown) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        mode: "memory_fallback",
        error: err instanceof Error ? err.message : "Redis unreachable",
      };
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
    }
    await Promise.allSettled([this.client.quit(), this.subClient.quit()]);
  }
}
