import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { orders } from "../db/schema";
import {
  authHeaders,
  createTestApp,
  parseJsonBody,
  registerTenant,
  RegisteredTenant,
  TestAppContext,
} from "./test-harness";

let ctx: TestAppContext;
let tenant: RegisteredTenant;

before(async () => {
  ctx = await createTestApp();
  tenant = await registerTenant(ctx, "perf");
});

after(async () => {
  await ctx?.cleanup();
});

test("P6-06: Migration 0007 indexes exist, SQL pagination EXPLAIN ANALYZE completes cleanly, and P&L aggregates ALL 250 orders without 120-row truncation", async () => {
  // 1. Seed 250 delivered orders in a single batch insert (> 120 slice threshold)
  const batch = Array.from({ length: 250 }, (_, idx) => ({
    workspaceId: tenant.workspaceId,
    storeId: tenant.storeId,
    orderNumber: `PERF-${String(idx + 1).padStart(4, "0")}`,
    sourcePlatform: "native",
    currencyCode: "PKR",
    subtotalMinor: 10500,
    shippingMinor: 0,
    discountMinor: 500,
    taxMinor: 0,
    totalMinor: 10000, // PKR 100 each -> 250 * 100 = 25,000 PKR
    advancePaidMinor: 0,
    codDueMinor: 10000,
    cogsSnapshotMinor: 4000, // PKR 40 each -> 250 * 40 = 10,000 PKR
    cogsSnapshotAt: new Date(),
    orderStatus: "delivered",
    paymentMethod: "COD",
    paymentStatus: "Paid",
    fulfillmentStatus: "fulfilled",
    deliveredAt: new Date(),
  }));

  await ctx.db.withTenant(tenant.workspaceId, async (tx) => {
    await tx.insert(orders).values(batch);
  });

  // 2. Verify key Phase 4 indexes from 0007 exist in pg_indexes
  const idxRows = await ctx.db.client`
    SELECT indexname
    FROM pg_indexes
    WHERE schemaname = 'public'
      AND indexname IN (
        'inventory_locations_one_default_per_store_uniq',
        'courier_accounts_one_default_per_ws_uniq',
        'users_email_lower_idx',
        'orders_ws_status_idx',
        'finance_txn_transfer_group_idx'
      )
  `;
  const idxNames = new Set(idxRows.map((r) => String(r.indexname)));
  assert.equal(idxNames.size, 5, `Missing indexes from migration 0007: ${JSON.stringify([...idxNames])}`);

  // 3. Measure SQL execution plan time via EXPLAIN ANALYZE inside platform scope
  const planResult = await ctx.db.client.begin(async (tx) => {
    await tx`SELECT set_config('app.platform_bypass', 'true', true)`;
    return tx`
      EXPLAIN (ANALYZE, FORMAT JSON)
      SELECT id, order_number, total_minor
      FROM orders
      WHERE workspace_id = ${tenant.workspaceId} AND order_status = 'delivered'
      ORDER BY created_at DESC
      LIMIT 50
    `;
  });
  const execTimeMs = Number((planResult[0] as any)?.["QUERY PLAN"]?.[0]?.["Execution Time"] || 0);
  assert.ok(execTimeMs < 500, `Orders filtered query EXPLAIN ANALYZE took too long: ${execTimeMs}ms`);

  // 4. Verify paginated GET /api/v1/orders returns total=250 with pageSize=50
  const t0 = Date.now();
  const ordersRes = await ctx.app.inject({
    method: "GET",
    url: "/api/v1/orders?page=1&pageSize=50",
    headers: authHeaders(tenant.cookie, ctx.origin, {
      "x-workspace-id": tenant.workspaceId,
      "x-store-id": tenant.storeId,
    }),
  });
  const ordersLatencyMs = Date.now() - t0;
  assert.equal(ordersRes.statusCode, 200);
  const ordersBody = parseJsonBody(ordersRes);
  assert.equal(ordersBody.data.length, 50);
  assert.equal(ordersBody.pagination.total, 250);

  // 5. Verify analytics/reports aggregates P&L across ALL 250 orders (not capped at 120)
  const t1 = Date.now();
  const reportsRes = await ctx.app.inject({
    method: "GET",
    url: "/api/v1/analytics/reports?period=30",
    headers: authHeaders(tenant.cookie, ctx.origin, {
      "x-workspace-id": tenant.workspaceId,
      "x-store-id": tenant.storeId,
    }),
  });
  const reportsLatencyMs = Date.now() - t1;
  assert.equal(reportsRes.statusCode, 200, reportsRes.body);
  const pnl = parseJsonBody(reportsRes).reports.pnlAndTaxSummary;

  // 250 orders * 100 PKR total = 25,000; 250 * 40 PKR cogs = 10,000; 250 * 5 PKR discount = 1,250
  assert.equal(pnl.deliveredRevenue, 25000, `Expected full 25000 deliveredRevenue, got ${pnl.deliveredRevenue}`);
  assert.equal(pnl.cogs, 10000, `Expected full 10000 COGS across 250 orders, got ${pnl.cogs}`);
  assert.equal(pnl.discounts, 1250, `Expected full 1250 discounts across 250 orders, got ${pnl.discounts}`);
  assert.equal(pnl.orderProfitability.length, 120, "UI detail rows stay capped at 120 while totals reflect all 250 orders");

  console.info(
    JSON.stringify({
      performanceSmoke: {
        ordersExplainMs: execTimeMs,
        ordersPage50HttpMs: ordersLatencyMs,
        analyticsReports250HttpMs: reportsLatencyMs,
      },
    }),
  );
});
