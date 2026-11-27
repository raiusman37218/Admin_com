import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  financeTransactions,
  inventoryLevels,
  orderFulfillments,
  orderItems,
  orders,
  shipmentEvents,
} from "../db/schema";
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
  tenant = await registerTenant(ctx, "inv-life");
});

after(async () => {
  await ctx?.cleanup();
});

async function createProductWithVariant(title: string, stock: number, price = 1500, costTotal = 600) {
  const createRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/catalog",
    headers: authHeaders(tenant.cookie, ctx.origin, {
      "x-workspace-id": tenant.workspaceId,
      "x-store-id": tenant.storeId,
    }),
    payload: JSON.stringify({
      product: { title, price, costTotal, sku: `SKU-${randomUUID().slice(0, 8)}` },
      stock,
      storeId: tenant.storeId,
    }),
  });
  assert.equal(createRes.statusCode, 201, createRes.body);
  const productId = String(parseJsonBody(createRes).result.id);

  const listRes = await ctx.app.inject({
    method: "GET",
    url: "/api/v1/catalog",
    headers: authHeaders(tenant.cookie, ctx.origin, {
      "x-workspace-id": tenant.workspaceId,
      "x-store-id": tenant.storeId,
    }),
  });
  const product = (parseJsonBody(listRes).products || []).find((p: any) => p.id === productId);
  assert.ok(product?.variants?.[0]?.id, "Created product must have default variant");
  return {
    productId,
    variantId: String(product.variants[0].id),
    title,
    sku: String(product.variants[0].sku),
  };
}

test("P6-03A: Parallel Promise.all checkout racing on last 2 units prevents overselling via FOR UPDATE", async () => {
  const prod = await createProductWithVariant("Race Hoodie", 2, 1500, 600);

  const results = await Promise.all(
    Array.from({ length: 5 }, (_, idx) =>
      ctx.app.inject({
        method: "POST",
        url: "/api/v1/orders",
        headers: authHeaders(tenant.cookie, ctx.origin, {
          "x-workspace-id": tenant.workspaceId,
          "x-store-id": tenant.storeId,
        }),
        payload: JSON.stringify({
          storeId: tenant.storeId,
          customer: {
            name: `Racer ${idx}`,
            phone: `030000000${idx}`,
            address: "Track St",
            city: "Lahore",
          },
          items: [
            {
              productId: prod.productId,
              variantId: prod.variantId,
              name: prod.title,
              price: 1500,
              quantity: 1,
            },
          ],
        }),
      }),
    ),
  );

  const created = results.filter((r) => r.statusCode === 201);
  const conflicted = results.filter((r) => r.statusCode === 409);
  assert.equal(created.length, 2, `Expected exactly 2 succeeded orders, got ${created.length}`);
  assert.equal(conflicted.length, 3, `Expected exactly 3 409 stock conflicts, got ${conflicted.length}`);

  const [level] = await ctx.db.withTenant(tenant.workspaceId, (tx) =>
    tx.select().from(inventoryLevels).where(eq(inventoryLevels.variantId, prod.variantId)).limit(1),
  );
  assert.equal(level.onHand, 2);
  assert.equal(level.reserved, 2);
});

test("P6-03B: Idempotency key deduplicates order retries and optimistic locking rejects stale expectedVersion with 409", async () => {
  const prod = await createProductWithVariant("Idemp Shirt", 5, 1000, 400);
  const idempKey = `idemp-${randomUUID()}`;

  const payload = JSON.stringify({
    storeId: tenant.storeId,
    idempotencyKey: idempKey,
    customer: { name: "Idemp Buyer", phone: "03001234000", address: "Lane 4", city: "Karachi" },
    items: [{ productId: prod.productId, variantId: prod.variantId, name: prod.title, price: 1000, quantity: 1 }],
  });

  const first = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/orders",
    headers: authHeaders(tenant.cookie, ctx.origin, {
      "x-workspace-id": tenant.workspaceId,
      "x-store-id": tenant.storeId,
    }),
    payload,
  });
  const second = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/orders",
    headers: authHeaders(tenant.cookie, ctx.origin, {
      "x-workspace-id": tenant.workspaceId,
      "x-store-id": tenant.storeId,
    }),
    payload,
  });
  assert.equal(first.statusCode, 201);
  assert.equal(second.statusCode, 201);
  assert.equal(parseJsonBody(second).deduplicated, true);
  assert.equal(parseJsonBody(second).order.id, parseJsonBody(first).order.id);

  const [level] = await ctx.db.withTenant(tenant.workspaceId, (tx) =>
    tx.select().from(inventoryLevels).where(eq(inventoryLevels.variantId, prod.variantId)).limit(1),
  );
  assert.equal(level.reserved, 1, "Idempotent retry must not double-reserve stock");

  const orderId = String(parseJsonBody(first).order.id);
  const stalePatch = await ctx.app.inject({
    method: "PATCH",
    url: `/api/v1/orders/${orderId}`,
    headers: authHeaders(tenant.cookie, ctx.origin, {
      "x-workspace-id": tenant.workspaceId,
      "x-store-id": tenant.storeId,
    }),
    payload: JSON.stringify({ expectedVersion: 999, notes: "stale update" }),
  });
  assert.equal(stalePatch.statusCode, 409);

  const freshPatch = await ctx.app.inject({
    method: "PATCH",
    url: `/api/v1/orders/${orderId}`,
    headers: authHeaders(tenant.cookie, ctx.origin, {
      "x-workspace-id": tenant.workspaceId,
      "x-store-id": tenant.storeId,
    }),
    payload: JSON.stringify({ expectedVersion: 1, notes: "fresh update" }),
  });
  assert.equal(freshPatch.statusCode, 200);
  assert.equal(parseJsonBody(freshPatch).order.version, 2);
});

test("P6-03C: End-to-end lifecycle draft -> confirm -> manual book -> deliver -> cancel block -> RMA QC restock -> refund cap -> exchange OOS guard", async () => {
  const prod = await createProductWithVariant("Lifecycle Jacket", 10, 2000, 800);

  // 1. Draft order (stock stays unreserved)
  const draftRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/orders",
    headers: authHeaders(tenant.cookie, ctx.origin, {
      "x-workspace-id": tenant.workspaceId,
      "x-store-id": tenant.storeId,
    }),
    payload: JSON.stringify({
      storeId: tenant.storeId,
      orderStatus: "draft",
      customer: { name: "Lifecycle Customer", phone: "03009998888", address: "Gulberg", city: "Lahore" },
      items: [{ productId: prod.productId, variantId: prod.variantId, name: prod.title, price: 2000, quantity: 2 }],
    }),
  });
  assert.equal(draftRes.statusCode, 201);
  const orderId = String(parseJsonBody(draftRes).order.id);

  let [lv] = await ctx.db.withTenant(tenant.workspaceId, (tx) =>
    tx.select().from(inventoryLevels).where(eq(inventoryLevels.variantId, prod.variantId)).limit(1),
  );
  assert.equal(lv.onHand, 10);
  assert.equal(lv.reserved, 0);

  // 2. Promote draft -> confirmed (reserves 2 units)
  const confirmRes = await ctx.app.inject({
    method: "PATCH",
    url: `/api/v1/orders/${orderId}`,
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId, "x-store-id": tenant.storeId }),
    payload: JSON.stringify({ orderStage: "confirmed" }),
  });
  assert.equal(confirmRes.statusCode, 200);
  [lv] = await ctx.db.withTenant(tenant.workspaceId, (tx) =>
    tx.select().from(inventoryLevels).where(eq(inventoryLevels.variantId, prod.variantId)).limit(1),
  );
  assert.equal(lv.onHand, 10);
  assert.equal(lv.reserved, 2);

  // 3. Book shipment via manual courier -> deducts onHand to 8, releases reserved to 0, sets qty_fulfilled=2, inserts fulfillment + shipment_events
  const bookRes = await ctx.app.inject({
    method: "POST",
    url: `/api/v1/couriers/book/${orderId}`,
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId, "x-store-id": tenant.storeId }),
    payload: JSON.stringify({ deliveryMethod: "manual" }),
  });
  assert.equal(bookRes.statusCode, 201, `bookOrderShipment failed: ${bookRes.body}`);
  [lv] = await ctx.db.withTenant(tenant.workspaceId, (tx) =>
    tx.select().from(inventoryLevels).where(eq(inventoryLevels.variantId, prod.variantId)).limit(1),
  );
  assert.equal(lv.onHand, 8);
  assert.equal(lv.reserved, 0);

  const [fulfillment] = await ctx.db.withTenant(tenant.workspaceId, (tx) =>
    tx.select().from(orderFulfillments).where(eq(orderFulfillments.orderId, orderId)).limit(1),
  );
  assert.ok(fulfillment);
  assert.equal(fulfillment.provider, "manual");

  // 4. Mark delivered -> freezes COGS snapshot (2 * 800 * 100 = 160000 minor) + appends shipment_event
  const deliverRes = await ctx.app.inject({
    method: "POST",
    url: `/api/v1/couriers/shipments/${orderId}/resolve`,
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId, "x-store-id": tenant.storeId }),
    payload: JSON.stringify({ action: "mark_delivered" }),
  });
  assert.equal(deliverRes.statusCode, 201, deliverRes.body);
  const [ordAfterDeliv] = await ctx.db.withTenant(tenant.workspaceId, (tx) =>
    tx.select().from(orders).where(eq(orders.id, orderId)).limit(1),
  );
  assert.equal(ordAfterDeliv.orderStatus, "delivered");
  assert.equal(ordAfterDeliv.cogsSnapshotMinor, 160000);

  const events = await ctx.db.withTenant(tenant.workspaceId, (tx) =>
    tx.select().from(shipmentEvents).where(eq(shipmentEvents.orderId, orderId)),
  );
  assert.ok(events.length >= 2, "Booking and delivery must both record shipment_events");

  // 5. Delivered orders cannot be cancelled
  const cancelDelivered = await ctx.app.inject({
    method: "POST",
    url: `/api/v1/orders/${orderId}/cancel`,
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId, "x-store-id": tenant.storeId }),
    payload: JSON.stringify({ reason: "Late cancel" }),
  });
  assert.equal(cancelDelivered.statusCode, 400);

  // 6. Create RMA for 1 unit & QC inspect as restock -> onHand rises from 8 to 9
  const rmaRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/returns",
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId, "x-store-id": tenant.storeId }),
    payload: JSON.stringify({
      orderId,
      resolutionType: "refund",
      reason: "Wrong size",
      items: [{ productId: prod.productId, variantId: prod.variantId, title: prod.title, sku: prod.sku, quantity: 1, unitPrice: 2000 }],
    }),
  });
  assert.equal(rmaRes.statusCode, 201, rmaRes.body);
  const rmaId = String(parseJsonBody(rmaRes).rma.id);

  const listReturnsRes = await ctx.app.inject({
    method: "GET",
    url: "/api/v1/returns",
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId, "x-store-id": tenant.storeId }),
  });
  const rmaRow = (parseJsonBody(listReturnsRes).returns || []).find((r: any) => r.id === rmaId);
  assert.ok(rmaRow?.items?.[0]?.id);

  const inspectRes = await ctx.app.inject({
    method: "POST",
    url: `/api/v1/returns/${rmaId}/inspect`,
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId, "x-store-id": tenant.storeId }),
    payload: JSON.stringify({
      items: [{ returnItemId: rmaRow.items[0].id, qcOutcome: "restock" }],
      note: "Clean condition",
    }),
  });
  assert.equal(inspectRes.statusCode, 201, inspectRes.body);

  [lv] = await ctx.db.withTenant(tenant.workspaceId, (tx) =>
    tx.select().from(inventoryLevels).where(eq(inventoryLevels.variantId, prod.variantId)).limit(1),
  );
  assert.equal(lv.onHand, 9, "QC restock of 1 unit must restore onHand from 8 to 9");

  // 7. Partial refund succeeds, cumulative over-refund (> 4000 order total) rejected
  const ref1 = await ctx.app.inject({
    method: "POST",
    url: `/api/v1/returns/${rmaId}/refund`,
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId, "x-store-id": tenant.storeId }),
    payload: JSON.stringify({ amount: 1500, method: "bank_transfer", reason: "Partial refund" }),
  });
  assert.equal(ref1.statusCode, 201, ref1.body);

  const overRef = await ctx.app.inject({
    method: "POST",
    url: `/api/v1/returns/${rmaId}/refund`,
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId, "x-store-id": tenant.storeId }),
    payload: JSON.stringify({ amount: 3000, method: "bank_transfer", reason: "Excess refund" }),
  });
  assert.equal(overRef.statusCode, 400, "Cumulative refund exceeding order total must be blocked");

  // 8. Exchange out-of-stock guard + valid exchange with true unitCostMinor
  const oosExchange = await ctx.app.inject({
    method: "POST",
    url: `/api/v1/returns/${rmaId}/exchange`,
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId, "x-store-id": tenant.storeId }),
    payload: JSON.stringify({
      items: [{ productId: prod.productId, variantId: prod.variantId, title: prod.title, quantity: 999, unitPrice: 2000 }],
    }),
  });
  assert.equal(oosExchange.statusCode, 409, "Out-of-stock exchange must fail with 409 Conflict");

  const okExchange = await ctx.app.inject({
    method: "POST",
    url: `/api/v1/returns/${rmaId}/exchange`,
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId, "x-store-id": tenant.storeId }),
    payload: JSON.stringify({
      items: [{ productId: prod.productId, variantId: prod.variantId, title: prod.title, quantity: 1, unitPrice: 0 }],
    }),
  });
  assert.equal(okExchange.statusCode, 201, okExchange.body);
  const exOrderId = String(parseJsonBody(okExchange).exchangeOrder.id);
  const [exItem] = await ctx.db.withTenant(tenant.workspaceId, (tx) =>
    tx.select().from(orderItems).where(eq(orderItems.orderId, exOrderId)).limit(1),
  );
  assert.equal(exItem.unitCostMinor, 80000, "Exchange order must capture true variant/product unitCostMinor");
});

test("P6-03D: Cancelling undelivered booked order restores fulfilled stock and voids advance cash receipt", async () => {
  const prod = await createProductWithVariant("Cancel Booked Item", 5, 1000, 300);

  const ordRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/orders",
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId, "x-store-id": tenant.storeId }),
    payload: JSON.stringify({
      storeId: tenant.storeId,
      advancePaid: 500,
      paymentStatus: "Paid",
      customer: { name: "Advance Cancel Buyer", phone: "03005556666", address: "DHA", city: "Karachi" },
      items: [{ productId: prod.productId, variantId: prod.variantId, name: prod.title, price: 1000, quantity: 2 }],
    }),
  });
  assert.equal(ordRes.statusCode, 201);
  const orderId = String(parseJsonBody(ordRes).order.id);

  // Book via manual courier -> onHand becomes 3
  const bookRes = await ctx.app.inject({
    method: "POST",
    url: `/api/v1/couriers/book/${orderId}`,
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId, "x-store-id": tenant.storeId }),
    payload: JSON.stringify({ deliveryMethod: "manual" }),
  });
  assert.equal(bookRes.statusCode, 201);

  // Cancel before delivery -> must restore onHand back to 5 & void customer_advance transaction
  const cancelRes = await ctx.app.inject({
    method: "POST",
    url: `/api/v1/orders/${orderId}/cancel`,
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId, "x-store-id": tenant.storeId }),
    payload: JSON.stringify({ reason: "Buyer refused pre-dispatch" }),
  });
  assert.equal(cancelRes.statusCode, 201, cancelRes.body);

  const [lv] = await ctx.db.withTenant(tenant.workspaceId, (tx) =>
    tx.select().from(inventoryLevels).where(eq(inventoryLevels.variantId, prod.variantId)).limit(1),
  );
  assert.equal(lv.onHand, 5);
  assert.equal(lv.reserved, 0);

  const advTx = await ctx.db.withTenant(tenant.workspaceId, (tx) =>
    tx
      .select()
      .from(financeTransactions)
      .where(and(eq(financeTransactions.orderId, orderId), eq(financeTransactions.entryType, "customer_advance"))),
  );
  assert.ok(advTx.length > 0 && advTx.every((t) => t.voided === true), "Advance receipt must be voided on cancellation");
});

test("P6-03E: Concurrent double-receive on stock transfer and purchase order executes exactly once via FOR UPDATE", async () => {
  const prod = await createProductWithVariant("Warehouse Transfer SKU", 6, 1000, 400);

  // Create 2nd warehouse & read both locations
  const locCreate = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/inventory/locations",
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId, "x-store-id": tenant.storeId }),
    payload: JSON.stringify({ name: "Branch Warehouse", code: "BR1", city: "Islamabad" }),
  });
  assert.equal(locCreate.statusCode, 201, locCreate.body);
  const toLocationId = String(parseJsonBody(locCreate).location.id);

  const locsRes = await ctx.app.inject({
    method: "GET",
    url: "/api/v1/inventory/locations",
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId, "x-store-id": tenant.storeId }),
  });
  const fromLoc = (parseJsonBody(locsRes).locations || []).find((l: any) => l.id !== toLocationId);
  assert.ok(fromLoc?.id);

  // Create in_transit transfer of 2 units
  const trCreate = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/inventory/transfers",
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId, "x-store-id": tenant.storeId }),
    payload: JSON.stringify({
      fromLocationId: fromLoc.id,
      toLocationId,
      receiveImmediately: false,
      items: [{ variantId: prod.variantId, quantity: 2 }],
    }),
  });
  assert.equal(trCreate.statusCode, 201, trCreate.body);
  const transferId = String(parseJsonBody(trCreate).transfer.id);

  // Fire 2 parallel receive requests -> exactly 1 succeeds, 1 rejects, destination has onHand=2
  const trRaces = await Promise.all([
    ctx.app.inject({
      method: "POST",
      url: `/api/v1/inventory/transfers/${transferId}/action`,
      headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId }),
      payload: JSON.stringify({ action: "receive" }),
    }),
    ctx.app.inject({
      method: "POST",
      url: `/api/v1/inventory/transfers/${transferId}/action`,
      headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId }),
      payload: JSON.stringify({ action: "receive" }),
    }),
  ]);
  assert.equal(trRaces.filter((r) => r.statusCode === 201).length, 1);
  assert.equal(trRaces.filter((r) => r.statusCode >= 400).length, 1);

  const [destLv] = await ctx.db.withTenant(tenant.workspaceId, (tx) =>
    tx
      .select()
      .from(inventoryLevels)
      .where(and(eq(inventoryLevels.variantId, prod.variantId), eq(inventoryLevels.locationId, toLocationId)))
      .limit(1),
  );
  assert.equal(destLv.onHand, 2);

  // Create Purchase Order (+3 units) to destination warehouse & race 2 receives -> only +3 credited (total 5)
  const poCreate = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/inventory/purchase-orders",
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId, "x-store-id": tenant.storeId }),
    payload: JSON.stringify({
      locationId: toLocationId,
      items: [{ variantId: prod.variantId, quantityOrdered: 3, unitCost: 400 }],
    }),
  });
  assert.equal(poCreate.statusCode, 201, poCreate.body);
  const poId = String(parseJsonBody(poCreate).purchaseOrder.id);

  const poRaces = await Promise.all([
    ctx.app.inject({
      method: "POST",
      url: `/api/v1/inventory/purchase-orders/${poId}/receive`,
      headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId }),
      payload: JSON.stringify({}),
    }),
    ctx.app.inject({
      method: "POST",
      url: `/api/v1/inventory/purchase-orders/${poId}/receive`,
      headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId }),
      payload: JSON.stringify({}),
    }),
  ]);
  assert.equal(poRaces.filter((r) => r.statusCode === 201).length, 1);
  assert.equal(poRaces.filter((r) => r.statusCode >= 400).length, 1);

  const [destAfterPo] = await ctx.db.withTenant(tenant.workspaceId, (tx) =>
    tx
      .select()
      .from(inventoryLevels)
      .where(and(eq(inventoryLevels.variantId, prod.variantId), eq(inventoryLevels.locationId, toLocationId)))
      .limit(1),
  );
  assert.equal(destAfterPo.onHand, 5, "Double-receive race on PO must only add 3 units once (2 + 3 = 5)");
});
