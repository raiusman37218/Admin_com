import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { BadRequestException, ServiceUnavailableException } from "@nestjs/common";
import { R2StorageService } from "./common/r2-storage.service";
import { RedisService } from "./common/redis.service";

test("R2StorageService validates AVIF brands strictly and throws NestJS HTTP exceptions", async () => {
  const r2 = new R2StorageService();

  // Valid AVIF header: size(4) + 'ftyp' + 'avif' + minor(4)
  const validAvif = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x1c]),
    Buffer.from("ftypavif", "ascii"),
    Buffer.from([0x00, 0x00, 0x00, 0x00]),
  ]);
  assert.equal(r2.validateImageBuffer(validAvif, "image/avif"), ".avif");

  // Spoofed MP4 claiming image/avif must be rejected with BadRequestException
  const spoofedMp4 = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x1c]),
    Buffer.from("ftypisom", "ascii"),
    Buffer.from([0x00, 0x00, 0x00, 0x00]),
  ]);
  assert.throws(
    () => r2.validateImageBuffer(spoofedMp4, "image/avif"),
    (err: unknown) => err instanceof BadRequestException,
  );

  // Unsupported MIME throws BadRequestException
  assert.throws(
    () => r2.validateImageBuffer(Buffer.from("<html>"), "text/html"),
    (err: unknown) => err instanceof BadRequestException,
  );

  // When R2 is unconfigured, uploadImage/createPresignedPutUrl throw ServiceUnavailableException
  if (!r2.isConfigured()) {
    await assert.rejects(
      () =>
        r2.createPresignedPutUrl({
          workspaceId: "ws-1",
          storeId: "st-1",
          folder: "products",
          mimeType: "image/png",
        }),
      (err: unknown) => err instanceof ServiceUnavailableException,
    );
  }
});

test("RedisService refcounts SSE channel subscriptions so one disconnect does not drop sibling tabs", async () => {
  const redis = new RedisService();
  try {
    const receivedA: string[] = [];
    const receivedB: string[] = [];

    const unsubA = await redis.subscribeTenantEvents("ws-refcount", (evt) => {
      receivedA.push(evt.id);
    });
    const unsubB = await redis.subscribeTenantEvents("ws-refcount", (evt) => {
      receivedB.push(evt.id);
    });

    await redis.publishTenantEvent({
      id: "evt-1",
      workspaceId: "ws-refcount",
      storeId: "st-1",
      type: "notification.created",
      payload: { title: "Alert 1" },
      occurredAt: new Date().toISOString(),
    });
    assert.deepEqual(receivedA, ["evt-1"]);
    assert.deepEqual(receivedB, ["evt-1"]);

    // Unsubscribe A (calling twice should be idempotent)
    await unsubA();
    await unsubA();

    // B must still receive subsequent events
    await redis.publishTenantEvent({
      id: "evt-2",
      workspaceId: "ws-refcount",
      storeId: "st-1",
      type: "notification.created",
      payload: { title: "Alert 2" },
      occurredAt: new Date().toISOString(),
    });
    assert.deepEqual(receivedA, ["evt-1"]);
    assert.deepEqual(receivedB, ["evt-1", "evt-2"]);

    await unsubB();
  } finally {
    await redis.onModuleDestroy();
  }
});
