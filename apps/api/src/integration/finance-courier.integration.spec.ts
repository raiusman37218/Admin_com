import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  courierSettlements,
  financeTransactions,
  orderFulfillments,
  orders,
  settlementBatches,
  settlementBatchItems,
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
  tenant = await registerTenant(ctx, "fin-cour");
});

after(async () => {
  await ctx?.cleanup();
});

test("P6-04A: Double-entry paired transfers synchronize edits and voiding across transfer_group_id", async () => {
  const ovRes = await ctx.app.inject({
    method: "GET",
    url: "/api/v1/finance/overview",
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId }),
  });
  assert.equal(ovRes.statusCode, 200);
  const accounts = parseJsonBody(ovRes).accounts as Array<{ id: string }>;
  assert.ok(accounts.length >= 2);

  const trRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/finance/actions",
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId }),
    payload: JSON.stringify({
      action: "transfer",
      fromAccountId: accounts[0].id,
      toAccountId: accounts[1].id,
      amount: 1000,
      title: "Treasury Sweep",
    }),
  });
  assert.equal(trRes.statusCode, 201, trRes.body);
  const trBody = parseJsonBody(trRes);
  const transferGroupId = String(trBody.transferGroupId);
  const outTxId = String(trBody.transactions[0].id);

  // Edit one leg to 1250 -> both transfer_out and transfer_in legs update to 125000 minor
  const editRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/finance/actions",
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId }),
    payload: JSON.stringify({
      action: "edit_transaction",
      transactionId: outTxId,
      patch: { amount: 1250, note: "Adjusted fee" },
    }),
  });
  assert.equal(editRes.statusCode, 201, editRes.body);

  let legs = await ctx.db.withTenant(tenant.workspaceId, (tx) =>
    tx.select().from(financeTransactions).where(eq(financeTransactions.transferGroupId, transferGroupId)),
  );
  assert.equal(legs.length, 2);
  assert.ok(legs.every((l) => l.amountMinor === 125000), "Both transfer legs must stay balanced at 125000 minor");

  // Void one leg -> both legs voided together
  const voidRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/finance/actions",
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId }),
    payload: JSON.stringify({ action: "void_transaction", transactionId: outTxId }),
  });
  assert.equal(voidRes.statusCode, 201);

  legs = await ctx.db.withTenant(tenant.workspaceId, (tx) =>
    tx.select().from(financeTransactions).where(eq(financeTransactions.transferGroupId, transferGroupId)),
  );
  assert.ok(legs.every((l) => l.voided === true), "Voiding one leg must void its paired counterpart");
});

test("P6-04B: Cumulative order payments transition Partially Paid -> Paid and settlement batch prevents double-reconciliation + supports void_batch", async () => {
  const prodRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/catalog",
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId, "x-store-id": tenant.storeId }),
    payload: JSON.stringify({ product: { title: "Fin Item", price: 2000, costTotal: 700 }, stock: 5, storeId: tenant.storeId }),
  });
  const prod = parseJsonBody(prodRes).result;

  const ordRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/orders",
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId, "x-store-id": tenant.storeId }),
    payload: JSON.stringify({
      storeId: tenant.storeId,
      customer: { name: "Pay Buyer", phone: "03007778888", address: "Clifton", city: "Karachi" },
      items: [{ productId: prod.id, name: prod.title, price: 2000, quantity: 1 }],
    }),
  });
  const order = parseJsonBody(ordRes).order;

  // Cumulative payments: 800 -> Partially Paid, +1200 -> Paid
  const p1 = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/finance/payments",
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId, "x-store-id": tenant.storeId }),
    payload: JSON.stringify({ orderId: order.id, amount: 800, method: "bank_transfer" }),
  });
  assert.equal(p1.statusCode, 201);
  const [ordAfterP1] = await ctx.db.withTenant(tenant.workspaceId, (tx) =>
    tx.select().from(orders).where(eq(orders.id, order.id)).limit(1),
  );
  assert.equal(ordAfterP1.paymentStatus, "Partially Paid");

  const p2 = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/finance/payments",
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId, "x-store-id": tenant.storeId }),
    payload: JSON.stringify({ orderId: order.id, amount: 1200, method: "bank_transfer" }),
  });
  assert.equal(p2.statusCode, 201);
  const [ordAfterP2] = await ctx.db.withTenant(tenant.workspaceId, (tx) =>
    tx.select().from(orders).where(eq(orders.id, order.id)).limit(1),
  );
  assert.equal(ordAfterP2.paymentStatus, "Paid");

  // Seed courier_settlements row referencing CPR-QA-1 and reconcile batch
  const batchNumber = `CPR-QA-${randomUUID().slice(0, 6)}`;
  const [settRow] = await ctx.db.withTenant(tenant.workspaceId, (tx) =>
    tx
      .insert(courierSettlements)
      .values({
        workspaceId: tenant.workspaceId,
        orderId: order.id,
        courierProvider: "postex",
        orderNumber: order.orderNumber,
        trackingNumber: `TRK-${randomUUID().slice(0, 6)}`,
        courierStatus: "Settled",
        currencyCode: "PKR",
        invoicePaymentMinor: 200000,
        transactionFeeMinor: 15000,
        expectedNetMinor: 185000,
        courierSettled: true,
        cprNumber1: batchNumber,
        paymentStatus: "settled",
      })
      .returning(),
  );

  const rec1 = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/finance/settlements/reconcile",
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId, "x-store-id": tenant.storeId }),
    payload: JSON.stringify({ batchNumber, courierProvider: "postex", bankReceived: 1850 }),
  });
  assert.equal(rec1.statusCode, 201, rec1.body);
  const batchId = String(parseJsonBody(rec1).batch.id);
  assert.equal(parseJsonBody(rec1).batch.status, "reconciled");

  // Double-reconciliation of same batchNumber must return 409 Conflict
  const recDup = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/finance/settlements/reconcile",
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId, "x-store-id": tenant.storeId }),
    payload: JSON.stringify({ batchNumber, courierProvider: "postex", bankReceived: 1850 }),
  });
  assert.equal(recDup.statusCode, 409);

  // Voiding batch resets settlement & voids linked cashbook receipt
  const voidBatch = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/finance/settlements/reconcile",
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId, "x-store-id": tenant.storeId }),
    payload: JSON.stringify({ action: "void_batch", batchId }),
  });
  assert.equal(voidBatch.statusCode, 201);
  assert.equal(parseJsonBody(voidBatch).batch.status, "voided");

  const [updatedSett] = await ctx.db.withTenant(tenant.workspaceId, (tx) =>
    tx.select().from(courierSettlements).where(eq(courierSettlements.id, settRow.id)).limit(1),
  );
  assert.equal(updatedSett.paymentStatus, "settled");

  const remainingItems = await ctx.db.withTenant(tenant.workspaceId, (tx) =>
    tx.select().from(settlementBatchItems).where(eq(settlementBatchItems.batchId, batchId)),
  );
  assert.equal(remainingItems.length, 0);

  const [linkedCashTx] = await ctx.db.withTenant(tenant.workspaceId, (tx) =>
    tx.select().from(financeTransactions).where(eq(financeTransactions.reference, batchNumber)).limit(1),
  );
  assert.equal(linkedCashTx.voided, true);
});

test("P6-04C: Courier webhook rejects forged HMAC (401) and persists delivery + shipment_events on valid HMAC", async () => {
  const webhookSecret = "wh-sec-qa-postex-123";
  const cRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/couriers",
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId }),
    payload: JSON.stringify({
      name: "PostEx QA Webhook",
      provider: "postex",
      credentials: { webhookSecret },
    }),
  });
  assert.equal(cRes.statusCode, 201, cRes.body);
  const courierId = String(parseJsonBody(cRes).courier.id);

  // Create order and book manually first, then assign tracking number PEX-WH-QA-1
  const pRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/catalog",
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId, "x-store-id": tenant.storeId }),
    payload: JSON.stringify({ product: { title: "Webhook Item", price: 1000, costTotal: 400 }, stock: 5, storeId: tenant.storeId }),
  });
  const prod = parseJsonBody(pRes).result;

  const ordRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/orders",
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId, "x-store-id": tenant.storeId }),
    payload: JSON.stringify({
      storeId: tenant.storeId,
      customer: { name: "WH Buyer", phone: "03003334444", address: "F-7", city: "Islamabad" },
      items: [{ productId: prod.id, name: prod.title, price: 1000, quantity: 1 }],
    }),
  });
  const orderId = String(parseJsonBody(ordRes).order.id);
  const tracking = `PEX-WH-${randomUUID().slice(0, 6)}`;

  await ctx.app.inject({
    method: "POST",
    url: `/api/v1/couriers/book/${orderId}`,
    headers: authHeaders(tenant.cookie, ctx.origin, { "x-workspace-id": tenant.workspaceId, "x-store-id": tenant.storeId }),
    payload: JSON.stringify({ deliveryMethod: "manual" }),
  });

  // Update tracking number to PEX-WH-... so webhook matches order + fulfillment
  await ctx.db.withTenant(tenant.workspaceId, async (tx) => {
    await tx.update(orders).set({ courierTrackingNumber: tracking }).where(eq(orders.id, orderId));
    await tx.update(orderFulfillments).set({ trackingNumber: tracking }).where(eq(orderFulfillments.orderId, orderId));
  });

  const payloadText = JSON.stringify({ trackingNumber: tracking, status: "Delivered", city: "Islamabad" });

  // Invalid HMAC -> 401
  const badSigRes = await ctx.app.inject({
    method: "POST",
    url: `/api/v1/webhooks/courier/postex/${courierId}`,
    headers: { "content-type": "application/json", "x-courier-signature": "0000bad" },
    payload: payloadText,
  });
  assert.equal(badSigRes.statusCode, 401);

  // Valid HMAC -> 201 & updates order + fulfillment + inserts shipment_events
  const validSig = createHmac("sha256", webhookSecret).update(payloadText).digest("hex");
  const okSigRes = await ctx.app.inject({
    method: "POST",
    url: `/api/v1/webhooks/courier/postex/${courierId}`,
    headers: { "content-type": "application/json", "x-courier-signature": validSig },
    payload: payloadText,
  });
  assert.equal(okSigRes.statusCode, 201, okSigRes.body);
  assert.equal(parseJsonBody(okSigRes).accepted, true);

  const [updatedOrder] = await ctx.db.withTenant(tenant.workspaceId, (tx) =>
    tx.select().from(orders).where(eq(orders.id, orderId)).limit(1),
  );
  assert.equal(updatedOrder.orderStatus, "delivered");
  assert.equal(updatedOrder.courierNormalizedStatus, "delivered");

  const [updatedFul] = await ctx.db.withTenant(tenant.workspaceId, (tx) =>
    tx.select().from(orderFulfillments).where(eq(orderFulfillments.orderId, orderId)).limit(1),
  );
  assert.equal(updatedFul.normalizedStatus, "delivered");

  const events = await ctx.db.withTenant(tenant.workspaceId, (tx) =>
    tx.select().from(shipmentEvents).where(eq(shipmentEvents.orderId, orderId)),
  );
  assert.ok(events.some((e) => e.status === "delivered" && e.rawStatus === "Delivered"));
});
