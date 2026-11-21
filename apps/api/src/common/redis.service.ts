import { EventEmitter } from "node:events";
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import Redis from "ioredis";
import { RealtimeTenantEvent } from "@commerce-os/shared";
import { getEnv } from "../config/env";

interface MemoryRateBucket {
  count: number;
  expiresAt: number;
}

const MAX_MEMORY_RATE_BUCKETS = 50_000;
const RATE_LIMIT_LUA = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1]))
end
local ttl = redis.call('TTL', KEYS[1])
if ttl < 0 then
  redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1]))
  ttl = tonumber(ARGV[1])
end
return { current, ttl }
`;

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  public readonly client: Redis;
  private readonly subClient: Redis;
  private readonly localEvents = new EventEmitter();
  private readonly memoryRateBuckets = new Map<string, MemoryRateBucket>();
  private readonly channelSubscribers = new Map<string, number>();
  private cleanupInterval: NodeJS.Timeout | null = null;
  private lastErrorLogAt = 0;

  constructor() {
    const env = getEnv();
    const url = env.REDIS_URL;
    const isTest = env.NODE_ENV === "test";
    const opts = {
      maxRetriesPerRequest: null,
      enableReadyCheck: true,
      lazyConnect: true,
      connectTimeout: 2000,
      retryStrategy(times: number) {
        if (isTest && times > 2) return null;
        return Math.min(times * 1000, 15_000);
      },
    };
    this.client = new Redis(url, opts);
    this.subClient = new Redis(url, opts);
    const logErr = (label: string, err: Error) => {
      const now = Date.now();
      if (now - this.lastErrorLogAt > 60_000) {
        this.lastErrorLogAt = now;
        this.logger.warn(`Redis (${label}) connection issue: ${err.message}`);
      }
    };
    this.client.on("error", (err) => logErr("cmd", err));
    this.subClient.on("error", (err) => logErr("sub", err));
    this.localEvents.setMaxListeners(500);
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
        "Redis/Valkey unavailable — running with in-process rate limiting and local EventEmitter SSE fallback (will auto-reconnect).",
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

  /** Distributed atomic fixed-window rate limiter using Redis Lua script, with bounded in-memory fallback. */
  async checkRateLimit(
    bucket: string,
    key: string,
    maxRequests: number,
    windowSeconds: number,
  ): Promise<{ allowed: boolean; remaining: number; retryAfterSeconds: number }> {
    const redisKey = `rl:${bucket}:${key}`;
    if (this.client.status === "ready") {
      try {
        const res = (await this.client.eval(
          RATE_LIMIT_LUA,
          1,
          redisKey,
          String(windowSeconds),
        )) as [number, number];
        const count = Number(res?.[0] ?? 1);
        const ttl = Number(res?.[1] ?? windowSeconds);
        return {
          allowed: count <= maxRequests,
          remaining: Math.max(0, maxRequests - count),
          retryAfterSeconds: ttl > 0 ? ttl : windowSeconds,
        };
      } catch {
        // Fall through to bounded in-memory limiter so rate limiting is never silently disabled
      }
    }

    const now = Date.now();
    const existing = this.memoryRateBuckets.get(redisKey);
    if (!existing || existing.expiresAt <= now) {
      if (this.memoryRateBuckets.size >= MAX_MEMORY_RATE_BUCKETS) {
        // Evict expired first, then oldest entry to bound memory under IP-flooding
        for (const [k, v] of this.memoryRateBuckets.entries()) {
          if (v.expiresAt <= now || this.memoryRateBuckets.size >= MAX_MEMORY_RATE_BUCKETS) {
            this.memoryRateBuckets.delete(k);
            if (this.memoryRateBuckets.size < MAX_MEMORY_RATE_BUCKETS) break;
          }
        }
      }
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

  /**
   * Subscribe to a workspace's SSE channel with reference counting so disconnecting
   * one browser tab never unsubscribes sibling users in the same workspace.
   */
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
        const prevCount = this.channelSubscribers.get(channel) || 0;
        if (prevCount === 0) {
          await this.subClient.subscribe(channel);
        }
        this.channelSubscribers.set(channel, prevCount + 1);
        this.subClient.on("message", redisListener);
      } catch {
        redisListener = null;
      }
    }

    let cleanedUp = false;
    return async () => {
      if (cleanedUp) return;
      cleanedUp = true;
      this.localEvents.off(channel, localListener);
      if (redisListener) {
        this.subClient.off("message", redisListener);
        const remaining = (this.channelSubscribers.get(channel) || 1) - 1;
        if (remaining <= 0) {
          this.channelSubscribers.delete(channel);
          await this.subClient.unsubscribe(channel).catch(() => {});
        } else {
          this.channelSubscribers.set(channel, remaining);
        }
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
