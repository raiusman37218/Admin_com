import "reflect-metadata";
import { EventEmitter } from "node:events";
import test from "node:test";
import assert from "node:assert/strict";
import { FastifyReply } from "fastify";
import { RealtimeController } from "./modules/realtime/realtime.controller";
import { RedisService } from "./common/redis.service";
import { TenantContext } from "./common/decorators/current-tenant.decorator";

function createFakeReply() {
  const emitter = new EventEmitter();
  const chunks: string[] = [];
  const raw = Object.assign(emitter, {
    destroyed: false,
    writableEnded: false,
    writeHead: () => {},
    write: (chunk: string) => {
      chunks.push(String(chunk));
      return true;
    },
  });
  return { reply: { raw } as unknown as FastifyReply, raw, chunks };
}

test("RealtimeController isolates userId-targeted notifications and tolerates abrupt stream disconnects", async () => {
  const redis = new RedisService();
  const controller = new RealtimeController(redis);

  try {
    const streamUserA = createFakeReply();
    const streamUserB = createFakeReply();

    const tenantA = {
      workspaceId: "ws-sse",
      storeId: "st-1",
      userId: "user-a",
      allowedStoreIds: ["st-1"],
    } as unknown as TenantContext;
    const tenantB = {
      workspaceId: "ws-sse",
      storeId: "st-1",
      userId: "user-b",
      allowedStoreIds: ["st-1"],
    } as unknown as TenantContext;

    const pA = controller.streamTenantEvents(tenantA, streamUserA.reply);
    const pB = controller.streamTenantEvents(tenantB, streamUserB.reply);

    await new Promise((r) => setTimeout(r, 20));

    // Personal alert for User A -> User B must NOT receive it
    await redis.publishTenantEvent({
      id: "evt-personal",
      workspaceId: "ws-sse",
      storeId: "st-1",
      userId: "user-a",
      type: "notification.created",
      payload: { notification: { title: "Personal Security Alert" } },
      occurredAt: new Date().toISOString(),
    });

    // Team alert (userId: null) -> both User A & User B receive it
    await redis.publishTenantEvent({
      id: "evt-team",
      workspaceId: "ws-sse",
      storeId: "st-1",
      userId: null,
      type: "notification.created",
      payload: { notification: { title: "Team Dispatch Update" } },
      occurredAt: new Date().toISOString(),
    });

    const outA = streamUserA.chunks.join("");
    const outB = streamUserB.chunks.join("");

    assert.match(outA, /Personal Security Alert/);
    assert.doesNotMatch(outB, /Personal Security Alert/);
    assert.match(outA, /Team Dispatch Update/);
    assert.match(outB, /Team Dispatch Update/);

    // Simulate destroyed stream before event arrival -> no throw
    streamUserA.raw.destroyed = true;
    await redis.publishTenantEvent({
      id: "evt-after-destroy",
      workspaceId: "ws-sse",
      storeId: "st-1",
      type: "courier.synced",
      payload: { orderId: "ord-1" },
      occurredAt: new Date().toISOString(),
    });

    streamUserA.raw.emit("close");
    streamUserB.raw.emit("close");
    await Promise.all([pA, pB]);
  } finally {
    await redis.onModuleDestroy();
  }
});
