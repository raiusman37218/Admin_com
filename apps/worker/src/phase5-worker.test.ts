import test from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { Job, UnrecoverableError } from "bullmq";
import Redis from "ioredis";
import pino from "pino";
import postgres from "postgres";
import {
  assertSafeExternalUrlAsync,
  decryptCreds,
  processCourierSync,
  processMaintenance,
  processNotificationEmail,
  processOutboundWebhook,
  WorkerDeps,
} from "./processors/worker-handlers";
import { startWorkerHealthServer } from "./health-server";

function encryptForWorker(payload: Record<string, unknown>): string {
  const raw =
    process.env.ENCRYPTION_MASTER_KEY ||
    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const key = /^[0-9a-fA-F]{64}$/.test(raw)
    ? Buffer.from(raw, "hex")
    : createHash("sha256").update(raw).digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  const encrypted = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(payload), "utf8")), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64url")}:${tag.toString("base64url")}:${encrypted.toString("base64url")}`;
}

interface RecordedQuery {
  text: string;
  params: unknown[];
}

function createMockSql(resolver: (text: string, params: unknown[]) => unknown[] & { count?: number }) {
  const queries: RecordedQuery[] = [];
  const exec = (strings: TemplateStringsArray, ...params: unknown[]) => {
    const text = strings.join(" ? ").replace(/\s+/g, " ").trim();
    queries.push({ text, params });
    const rows = resolver(text, params);
    return Promise.resolve(rows);
  };
  const sql = Object.assign(
    (strings: TemplateStringsArray, ...params: unknown[]) => exec(strings, ...params),
    {
      begin: async (fn: (tx: unknown) => Promise<unknown>) => fn(exec),
    },
  ) as unknown as postgres.Sql;
  return { sql, queries };
}

function createMockLogger() {
  const infos: unknown[] = [];
  const warns: unknown[] = [];
  const logger = {
    info: (...args: unknown[]) => infos.push(args),
    warn: (...args: unknown[]) => warns.push(args),
    error: (...args: unknown[]) => warns.push(args),
  } as unknown as pino.Logger;
  return { logger, infos, warns };
}

test("Worker DNS-resolving SSRF guard blocks localhost, single-label, CGNAT, IPv6-mapped IPv4, credentials, and private DNS resolutions", async () => {
  const publicDns = async () => [{ address: "93.184.216.34" }];
  const parsed = await assertSafeExternalUrlAsync("https://hooks.example.com/webhook", publicDns);
  assert.equal(parsed.hostname, "hooks.example.com");

  const blockedInputs = [
    "http://localhost:4000/hook",
    "http://127.0.0.1/hook",
    "http://postgres:5432/hook",
    "http://valkey/hook",
    "http://100.64.0.5/hook",
    "http://[::ffff:127.0.0.1]/hook",
    "http://user:pass@hooks.example.com/hook",
    "ftp://hooks.example.com/file",
  ];
  for (const url of blockedInputs) {
    await assert.rejects(() => assertSafeExternalUrlAsync(url, publicDns));
  }

  await assert.rejects(
    () =>
      assertSafeExternalUrlAsync("https://rebind.example.com/hook", async () => [
        { address: "10.0.0.12" },
      ]),
    /private or loopback/i,
  );
});

test("processCourierSync updates order/fulfillment, inserts shipment_events on change only, deducts unfulfilled delivery stock, emits SSE & enqueues onOrderDelivered", async () => {
  const published: Array<{ channel: string; event: Record<string, unknown> }> = [];
  const enqueuedWebhooks: Array<{ name: string; data: Record<string, unknown>; opts?: { jobId?: string } }> = [];
  const creds = encryptForWorker({ apiToken: "postex-test-token" });

  let currentOrder = {
    id: "ord-1",
    workspace_id: "ws-1",
    store_id: "st-1",
    order_number: "ORD-1001",
    order_status: "ready_to_ship",
    fulfillment_status: "booked",
    version: 2,
    courier_tracking_number: "PEX-TRACK-1",
    courier_account_id: "acc-1",
    courier_raw_status: "Booked",
    courier_normalized_status: "booked",
    delivered_at: null as Date | null,
    returned_at: null as Date | null,
    cogs_snapshot_minor: null as number | null,
    cogs_snapshot_at: null as Date | null,
    shipping_snapshot: { city: "Lahore" },
    provider: "postex",
    api_base_url: null,
    credentials_encrypted: creds,
  };

  let inventory = { id: "inv-1", on_hand: 10, reserved: 2 };
  let item = {
    id: "item-1",
    product_id: "prod-1",
    variant_id: "var-1",
    quantity: 2,
    qty_reserved: 2,
    qty_fulfilled: 0,
    unit_cost_minor: 500,
  };
  let shipmentEventCount = 0;

  const { sql, queries } = createMockSql((text) => {
    if (text.startsWith("SELECT set_config")) return [];
    if (text.includes("FROM orders o JOIN courier_accounts")) return [currentOrder];
    if (text.includes("FROM order_items")) return [item];
    if (text.includes("FROM inventory_locations")) return [{ id: "loc-1" }];
    if (text.includes("FROM inventory_levels")) return [inventory];
    if (text.includes("UPDATE inventory_levels")) {
      inventory = { ...inventory, on_hand: 8, reserved: 0 };
      return [];
    }
    if (text.includes("UPDATE order_items")) {
      item = { ...item, qty_fulfilled: 2, qty_reserved: 0 };
      return [];
    }
    if (text.includes("UPDATE order_fulfillments")) return [{ id: "ful-1" }];
    if (text.includes("INSERT INTO shipment_events")) {
      shipmentEventCount += 1;
      return [];
    }
    if (text.includes("UPDATE orders SET courier_raw_status")) {
      currentOrder = {
        ...currentOrder,
        courier_raw_status: "Delivered",
        courier_normalized_status: "delivered",
        order_status: "delivered",
        fulfillment_status: "fulfilled",
      };
    }
    return [];
  });

  const redis = {
    publish: async (channel: string, msg: string) => {
      published.push({ channel, event: JSON.parse(msg) });
      return 1;
    },
  } as unknown as Redis;

  const { logger } = createMockLogger();
  const deps: WorkerDeps = {
    sql,
    redis,
    logger,
    outboundWebhooksQueue: {
      add: async (name, data, opts) => {
        enqueuedWebhooks.push({ name, data, opts });
        return {};
      },
    },
    fetchFn: (async () =>
      new Response(JSON.stringify({ dist: { transactionStatus: "Delivered" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch,
  };

  const res1 = await processCourierSync({ id: "job-1", data: { workspaceId: "ws-1" } } as unknown as Job, deps);
  assert.equal(res1.updatedCount, 1);
  assert.equal(res1.eventsInserted, 1);
  assert.equal(shipmentEventCount, 1);
  assert.equal(inventory.on_hand, 8);
  assert.equal(inventory.reserved, 0);
  assert.equal(item.qty_fulfilled, 2);
  assert.ok(queries.some((q) => q.text.includes("INSERT INTO inventory_movements")));
  assert.ok(published.some((p) => p.event.type === "courier.synced"));
  assert.ok(published.some((p) => p.event.type === "inventory.updated"));
  assert.equal(enqueuedWebhooks.length, 1);
  assert.equal(enqueuedWebhooks[0].opts?.jobId, "ord-delivered-ord-1");

  // Re-syncing identical Delivered status must NOT insert duplicate shipment_events
  const res2 = await processCourierSync(
    { id: "job-2", data: { orderId: "ord-1" } } as unknown as Job,
    deps,
  );
  assert.equal(res2.updatedCount, 1);
  assert.equal(res2.eventsInserted, 0);
  assert.equal(shipmentEventCount, 1);
});

test("processOutboundWebhook fans out multiple plugins, signs headers with X-CommerceOS-Secret + HMAC-SHA256, and prevents duplicate retry delivery", async () => {
  const { sql, queries } = createMockSql((text) => {
    if (text.startsWith("SELECT set_config")) return [];
    if (text.includes("FROM installed_plugins")) {
      return [
        {
          plugin_key: "zapier-hook",
          hooks: ["onOrderCreated"],
          webhook_url: "https://hooks.example.com/a",
          secret_encrypted: encryptForWorker({ secretHeader: "sec-alpha" }),
        },
        {
          plugin_key: "slack-hook",
          hooks: ["onOrderCreated"],
          webhook_url: "https://hooks.example.com/b",
          secret_encrypted: encryptForWorker({ secretHeader: "sec-beta" }),
        },
      ];
    }
    return [];
  });

  const { logger } = createMockLogger();
  const fannedOut: Array<{ name: string; data: Record<string, unknown>; opts?: { jobId?: string } }> = [];
  const fanOutDeps: WorkerDeps = {
    sql,
    redis: { publish: async () => 1 } as unknown as Redis,
    logger,
    dnsLookup: async () => [{ address: "93.184.216.34" }],
    outboundWebhooksQueue: {
      add: async (name, data, opts) => {
        fannedOut.push({ name, data, opts });
        return {};
      },
    },
  };

  // Multi-plugin job without pluginKey fans out 1 job per plugin
  const fanOutRes = await processOutboundWebhook(
    {
      id: "wh-parent",
      name: "order.created",
      data: { workspaceId: "ws-1", hookName: "onOrderCreated", eventId: "evt-100", payload: { total: 50 } },
    } as unknown as Job,
    fanOutDeps,
  );
  assert.deepEqual(fanOutRes, { fannedOut: 2, eventId: "evt-100" });
  assert.equal(fannedOut[0].opts?.jobId, "wh-evt-100-zapier-hook");
  assert.equal(fannedOut[1].opts?.jobId, "wh-evt-100-slack-hook");

  // Inline delivery (or retry with completedPluginKeys): skips plugin #1 and verifies signed headers on plugin #2
  const deliveredCalls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  const jobData: Record<string, unknown> = {
    workspaceId: "ws-1",
    hookName: "onOrderCreated",
    eventId: "evt-100",
    payload: { total: 50 },
    completedPluginKeys: ["zapier-hook"],
  };
  await processOutboundWebhook(
    {
      id: "wh-inline",
      name: "order.created",
      attemptsMade: 1,
      data: jobData,
      updateData: async (next: Record<string, unknown>) => {
        Object.assign(jobData, next);
      },
    } as unknown as Job,
    {
      sql,
      redis: { publish: async () => 1 } as unknown as Redis,
      logger,
      dnsLookup: async () => [{ address: "93.184.216.34" }],
      fetchFn: (async (url, init) => {
        deliveredCalls.push({
          url: String(url),
          headers: (init?.headers || {}) as Record<string, string>,
          body: String(init?.body || ""),
        });
        return new Response("ok", { status: 200 });
      }) as typeof fetch,
    },
  );

  assert.equal(deliveredCalls.length, 1);
  assert.equal(deliveredCalls[0].url, "https://hooks.example.com/b");
  assert.equal(deliveredCalls[0].headers["X-CommerceOS-Event"], "onOrderCreated");
  assert.equal(deliveredCalls[0].headers["X-CommerceOS-Delivery-Id"], "evt-100:slack-hook");
  assert.equal(deliveredCalls[0].headers["X-CommerceOS-Secret"], "sec-beta");
  const expectedSig = `sha256=${createHmac("sha256", "sec-beta").update(deliveredCalls[0].body).digest("hex")}`;
  assert.equal(deliveredCalls[0].headers["X-CommerceOS-Signature"], expectedSig);
  assert.ok(queries.some((q) => q.text.includes("INSERT INTO webhook_deliveries")));
});

test("processOutboundWebhook throws UnrecoverableError on 3xx redirects and retryable Error on 503", async () => {
  const { sql } = createMockSql((text) => {
    if (text.startsWith("SELECT set_config")) return [];
    if (text.includes("FROM installed_plugins")) {
      return [
        {
          plugin_key: "hook-1",
          hooks: ["onOrderCreated"],
          webhook_url: "https://hooks.example.com/test",
          secret_encrypted: null,
        },
      ];
    }
    return [];
  });
  const { logger } = createMockLogger();

  const baseDeps: WorkerDeps = {
    sql,
    redis: { publish: async () => 1 } as unknown as Redis,
    logger,
    dnsLookup: async () => [{ address: "93.184.216.34" }],
  };

  await assert.rejects(
    () =>
      processOutboundWebhook(
        {
          id: "wh-redir",
          name: "order.created",
          attemptsMade: 0,
          data: { workspaceId: "ws-1", hookName: "onOrderCreated", pluginKey: "hook-1", payload: {} },
        } as unknown as Job,
        {
          ...baseDeps,
          fetchFn: (async () => new Response(null, { status: 302 })) as typeof fetch,
        },
      ),
    (err: unknown) => err instanceof UnrecoverableError,
  );

  await assert.rejects(
    () =>
      processOutboundWebhook(
        {
          id: "wh-503",
          name: "order.created",
          attemptsMade: 0,
          data: { workspaceId: "ws-1", hookName: "onOrderCreated", pluginKey: "hook-1", payload: {} },
        } as unknown as Job,
        {
          ...baseDeps,
          fetchFn: (async () => new Response("unavailable", { status: 503 })) as typeof fetch,
        },
      ),
    (err: unknown) => !(err instanceof UnrecoverableError) && /HTTP 503/.test(String(err)),
  );
});

test("processNotificationEmail supports order confirmation, team invitation, password reset & unconfigured SMTP skip", async () => {
  const { logger } = createMockLogger();
  const { sql } = createMockSql(() => []);
  const sent: Array<Record<string, unknown>> = [];

  const deps: WorkerDeps = {
    sql,
    redis: { publish: async () => 1 } as unknown as Redis,
    logger,
    mailTransporter: {
      sendMail: async (opts) => {
        sent.push(opts as unknown as Record<string, unknown>);
        return { messageId: "m-1" };
      },
    },
  };

  const resetRes = await processNotificationEmail(
    {
      id: "mail-1",
      name: "password-reset-email",
      data: {
        template: "password_reset",
        to: "alice@example.com",
        name: "Alice",
        resetUrl: "https://app.commerceos.test/?resetToken=abc",
      },
    } as unknown as Job,
    deps,
  );
  assert.deepEqual(resetRes, { sent: true, template: "password_reset" });

  const inviteRes = await processNotificationEmail(
    {
      id: "mail-2",
      name: "team-invitation-email",
      data: {
        template: "team_invitation",
        to: "bob@example.com",
        workspaceName: "Acme Store",
        roleName: "Manager",
        inviteUrl: "https://app.commerceos.test/invite/tok",
      },
    } as unknown as Job,
    deps,
  );
  assert.deepEqual(inviteRes, { sent: true, template: "team_invitation" });

  const orderRes = await processNotificationEmail(
    {
      id: "mail-3",
      name: "order.confirmation",
      data: {
        to: "buyer@example.com",
        workspaceName: "Acme Store",
        orderNumber: "ORD-900",
        customerName: "Charlie",
        totalFormatted: "PKR 2,500",
      },
    } as unknown as Job,
    deps,
  );
  assert.deepEqual(orderRes, { sent: true, template: "order_confirmation" });
  assert.equal(sent.length, 3);
  assert.match(String(sent[0].html), /resetToken=abc/);
  assert.match(String(sent[1].subject), /Acme Store/);
  assert.match(String(sent[2].text), /ORD-900/);

  // Skips cleanly when transporter/SMTP is unconfigured
  const skipRes = await processNotificationEmail(
    {
      id: "mail-4",
      name: "order.confirmation",
      data: { to: "buyer@example.com", workspaceName: "Acme", orderNumber: "1", customerName: "X", totalFormatted: "$1" },
    } as unknown as Job,
    { sql, redis: { publish: async () => 1 } as unknown as Redis, logger, mailTransporter: null },
  );
  assert.deepEqual(skipRes, { skipped: true, template: "order_confirmation" });
});

test("processMaintenance runs parameterized cleanup across all 7 targets and returns structured counts", async () => {
  const withCount = (count: number) => Object.assign([] as unknown[], { count });
  const { sql, queries } = createMockSql((text) => {
    if (text.startsWith("SELECT set_config")) return [];
    if (text.includes("DELETE FROM pixel_events")) return withCount(12);
    if (text.includes("DELETE FROM sessions")) return withCount(5);
    if (text.includes("DELETE FROM auth_challenges")) return withCount(3);
    if (text.includes("UPDATE workspace_invitations")) return withCount(2);
    if (text.includes("DELETE FROM workspace_invitations")) return withCount(1);
    if (text.includes("DELETE FROM webhook_deliveries")) return withCount(9);
    if (text.includes("DELETE FROM notifications")) return withCount(7);
    return [];
  });
  const { logger } = createMockLogger();

  const res = await processMaintenance({ id: "maint-1", data: {} } as unknown as Job, {
    sql,
    redis: { publish: async () => 1 } as unknown as Redis,
    logger,
  });

  assert.deepEqual(res, {
    pixelEventsDeleted: 12,
    sessionsDeleted: 5,
    authChallengesDeleted: 3,
    invitationsExpired: 2,
    invitationsDeleted: 1,
    webhookDeliveriesDeleted: 9,
    notificationsDeleted: 7,
  });
  assert.ok(queries.some((q) => /make_interval\(days =>\s*\?\s*::int\)/.test(q.text)));
  assert.ok(queries.some((q) => q.text.includes("DELETE FROM pixel_events") && q.params[0] === 90));
  assert.ok(queries.some((q) => q.text.includes("DELETE FROM webhook_deliveries") && q.params[0] === 30));
  assert.ok(queries.some((q) => q.text.includes("DELETE FROM notifications") && q.params[0] === 90));
});

test("decryptCreds rejects tampered ciphertext, invalid format parts, and truncated AES-GCM auth tags", () => {
  const valid = encryptForWorker({ apiToken: "secret-123" });
  assert.deepEqual(decryptCreds(valid), { apiToken: "secret-123" });
  assert.deepEqual(decryptCreds(null), {});

  const parts = valid.split(":");
  // Tampered auth tag (too short -> <16 bytes)
  const shortTag = `${parts[0]}:${parts[1]}:${Buffer.from("short").toString("base64url")}:${parts[3]}`;
  assert.throws(() => decryptCreds(shortTag), /tag length/i);

  // Unsupported format
  assert.throws(() => decryptCreds("v1:onlythree"), /format/i);

  // Tampered ciphertext fails GCM authentication
  const tampered = `${parts[0]}:${parts[1]}:${parts[2]}:${parts[3].slice(0, -2)}AA`;
  assert.throws(() => decryptCreds(tampered));
});

test("startWorkerHealthServer serves /health, /ready (200/503), and /unknown (404)", async () => {
  const disabled = await startWorkerHealthServer({
    port: -1,
    checkReady: async () => ({ ok: true }),
    getStats: () => ({}),
  });
  assert.equal(disabled.port, 0);
  await disabled.close();

  let ready = true;
  const server = await startWorkerHealthServer({
    port: 0,
    host: "127.0.0.1",
    checkReady: async () => ({
      ok: ready,
      details: { database: ready ? "ok" : "error", redis: "ok" },
    }),
    getStats: () => ({ concurrency: 5 }),
  });
  assert.ok(server.port > 0);

  try {
    const healthRes = await fetch(`http://127.0.0.1:${server.port}/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as Record<string, unknown>;
    assert.equal(healthJson.status, "ok");
    assert.equal(healthJson.service, "commerce-os-worker");
    assert.equal(healthJson.concurrency, 5);

    const readyRes = await fetch(`http://127.0.0.1:${server.port}/ready`);
    assert.equal(readyRes.status, 200);
    const readyJson = (await readyRes.json()) as Record<string, unknown>;
    assert.equal(readyJson.status, "ready");

    ready = false;
    const degradedRes = await fetch(`http://127.0.0.1:${server.port}/ready`);
    assert.equal(degradedRes.status, 503);
    const degradedJson = (await degradedRes.json()) as Record<string, unknown>;
    assert.equal(degradedJson.status, "not_ready");

    const notFoundRes = await fetch(`http://127.0.0.1:${server.port}/unknown`);
    assert.equal(notFoundRes.status, 404);
  } finally {
    await server.close();
  }
});
