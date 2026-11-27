import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { orders } from "../db/schema";
import {
  authHeaders,
  createTestApp,
  ensureRlsVerifyRole,
  extractSessionCookie,
  parseJsonBody,
  registerTenant,
  RegisteredTenant,
  TestAppContext,
} from "./test-harness";

let ctx: TestAppContext;
let wsA: RegisteredTenant;
let wsB: RegisteredTenant;

before(async () => {
  ctx = await createTestApp();
  await ensureRlsVerifyRole(ctx.db);
  wsA = await registerTenant(ctx, "iso-a");
  wsB = await registerTenant(ctx, "iso-b");
});

after(async () => {
  await ctx?.cleanup();
});

async function createSampleProductAndOrder(tenant: RegisteredTenant, tag: string) {
  const prodRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/catalog",
    headers: authHeaders(tenant.cookie, ctx.origin, {
      "x-workspace-id": tenant.workspaceId,
      "x-store-id": tenant.storeId,
    }),
    payload: JSON.stringify({
      product: {
        title: `Product ${tag}`,
        price: 1200,
        costTotal: 500,
        sku: `SKU-${tag}-${randomUUID().slice(0, 6)}`,
      },
      stock: 10,
      storeId: tenant.storeId,
    }),
  });
  assert.equal(prodRes.statusCode, 201, `Create product failed: ${prodRes.body}`);
  const prod = parseJsonBody(prodRes).result;

  const ordRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/orders",
    headers: authHeaders(tenant.cookie, ctx.origin, {
      "x-workspace-id": tenant.workspaceId,
      "x-store-id": tenant.storeId,
    }),
    payload: JSON.stringify({
      storeId: tenant.storeId,
      customer: { name: `Buyer ${tag}`, email: `buyer-${tag}@example.com`, phone: "03001234567", address: "1 Main St", city: "Lahore" },
      items: [{ productId: prod.id, name: prod.title, price: 1200, quantity: 1 }],
    }),
  });
  assert.equal(ordRes.statusCode, 201, `Create order failed: ${ordRes.body}`);
  const ord = parseJsonBody(ordRes).order;

  const noteRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/notifications",
    headers: authHeaders(tenant.cookie, ctx.origin, {
      "x-workspace-id": tenant.workspaceId,
      "x-store-id": tenant.storeId,
    }),
    payload: JSON.stringify({
      category: "order",
      severity: "info",
      title: `Note ${tag}`,
      body: `Isolation body ${tag}`,
    }),
  });
  assert.equal(noteRes.statusCode, 201, `Create notification failed: ${noteRes.body}`);
  return { prodId: String(prod.id), orderId: String(ord.id) };
}

test("P6-01A: Engine-level PostgreSQL FORCE RLS blocks cross-workspace reads, writes, deletes & global auth leaks under NOBYPASSRLS role", async () => {
  const dataA = await createSampleProductAndOrder(wsA, "rlsA");
  const dataB = await createSampleProductAndOrder(wsB, "rlsB");

  await ctx.db.client.begin(async (tx) => {
    await tx`SET LOCAL ROLE commerce_rls_verify`;
    await tx`SELECT set_config('app.platform_bypass', 'false', true), set_config('app.workspace_id', ${wsA.workspaceId}, true)`;

    const visibleOrders = await tx`SELECT id, workspace_id FROM orders`;
    assert.ok(visibleOrders.some((r) => r.id === dataA.orderId), "Workspace A order must be visible");
    assert.equal(visibleOrders.some((r) => r.id === dataB.orderId), false, "Workspace B order must be invisible via RLS");

    const visibleProducts = await tx`SELECT id, workspace_id FROM products`;
    assert.ok(visibleProducts.some((r) => r.id === dataA.prodId));
    assert.equal(visibleProducts.some((r) => r.id === dataB.prodId), false);

    const visibleCustomers = await tx`SELECT id, workspace_id FROM customers`;
    assert.equal(visibleCustomers.some((r) => r.workspace_id === wsB.workspaceId), false);

    const visibleTx = await tx`SELECT id, workspace_id FROM finance_transactions`;
    assert.equal(visibleTx.some((r) => r.workspace_id === wsB.workspaceId), false);

    const visibleLevels = await tx`SELECT id, workspace_id FROM inventory_levels`;
    assert.equal(visibleLevels.some((r) => r.workspace_id === wsB.workspaceId), false);

    const visibleNotes = await tx`SELECT id, workspace_id FROM notifications`;
    assert.equal(visibleNotes.some((r) => r.workspace_id === wsB.workspaceId), false);

    const visibleWorkspaces = await tx`SELECT id FROM workspaces`;
    assert.deepEqual(
      visibleWorkspaces.map((w) => w.id),
      [wsA.workspaceId],
      "Only active workspace row may be visible under FORCE RLS",
    );

    const upd = await tx`UPDATE orders SET internal_notes = 'rls-tamper' WHERE id = ${dataB.orderId} RETURNING id`;
    assert.equal(upd.length, 0, "Cross-tenant UPDATE must affect 0 rows");

    const del = await tx`DELETE FROM orders WHERE id = ${dataB.orderId} RETURNING id`;
    assert.equal(del.length, 0, "Cross-tenant DELETE must affect 0 rows");

    await assert.rejects(
      () =>
        tx.savepoint((sp) =>
          sp`INSERT INTO notifications (workspace_id, title) VALUES (${wsB.workspaceId}, 'cross-tenant-inject')`,
        ),
      /row-level security policy/i,
    );

    const leakedSessions = await tx`SELECT id FROM sessions`;
    const leakedChallenges = await tx`SELECT id FROM auth_challenges`;
    assert.equal(leakedSessions.length, 0, "sessions must be unreadable when platform_bypass=false");
    assert.equal(leakedChallenges.length, 0, "auth_challenges must be unreadable when platform_bypass=false");
  });

  // Verify Workspace B's order note is still intact under platform scope
  const [untouched] = await ctx.db.withPlatformScope((tx) =>
    tx.select().from(orders).where(eq(orders.id, dataB.orderId)).limit(1),
  );
  assert.notEqual(untouched?.internalNotes, "rls-tamper");
});

test("P6-01B: HTTP API blocks cross-workspace access when spoofing X-Workspace-Id", async () => {
  for (const url of ["/api/v1/orders", "/api/v1/catalog", "/api/v1/finance/overview", "/api/v1/customers"]) {
    const res = await ctx.app.inject({
      method: "GET",
      url,
      headers: authHeaders(wsA.cookie, ctx.origin, {
        "x-workspace-id": wsB.workspaceId,
      }),
    });
    assert.equal(res.statusCode, 403, `Expected 403 on ${url} with foreign workspaceId, got ${res.statusCode}`);
  }
});

test("P6-01C: HTTP API enforces Store-Level Isolation for store-restricted members (including All Stores mode & context switch)", async () => {
  // 1. Owner of wsA creates Store 2
  const s2Res = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/stores",
    headers: authHeaders(wsA.cookie, ctx.origin, { "x-workspace-id": wsA.workspaceId }),
    payload: JSON.stringify({ name: "Store Two Isolated", currencyCode: "PKR", countryCode: "PK" }),
  });
  assert.equal(s2Res.statusCode, 201, `Create Store 2 failed: ${s2Res.body}`);
  const store2Id = String(parseJsonBody(s2Res).store.id);

  // 2. Owner creates Store 1 order & Store 2 product + order
  const s1ProdRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/catalog",
    headers: authHeaders(wsA.cookie, ctx.origin, { "x-workspace-id": wsA.workspaceId, "x-store-id": wsA.storeId }),
    payload: JSON.stringify({ product: { title: "Store1 Exclusive Item", price: 1000, costTotal: 400 }, stock: 10, storeId: wsA.storeId }),
  });
  const s1Prod = parseJsonBody(s1ProdRes).result;

  const s2ProdRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/catalog",
    headers: authHeaders(wsA.cookie, ctx.origin, { "x-workspace-id": wsA.workspaceId, "x-store-id": store2Id }),
    payload: JSON.stringify({ product: { title: "Store2 Secret Item", price: 2000, costTotal: 800 }, stock: 10, storeId: store2Id }),
  });
  assert.equal(s2ProdRes.statusCode, 201, s2ProdRes.body);
  const s2Prod = parseJsonBody(s2ProdRes).result;

  const s1OrdRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/orders",
    headers: authHeaders(wsA.cookie, ctx.origin, { "x-workspace-id": wsA.workspaceId, "x-store-id": wsA.storeId }),
    payload: JSON.stringify({
      storeId: wsA.storeId,
      customer: { name: "S1 Buyer", phone: "03001111111", address: "Addr 1", city: "Lahore" },
      items: [{ productId: s1Prod.id, name: s1Prod.title, price: 1000, quantity: 1 }],
    }),
  });
  const s1OrderId = String(parseJsonBody(s1OrdRes).order.id);

  const s2OrdRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/orders",
    headers: authHeaders(wsA.cookie, ctx.origin, { "x-workspace-id": wsA.workspaceId, "x-store-id": store2Id }),
    payload: JSON.stringify({
      storeId: store2Id,
      customer: { name: "S2 Secret Buyer", phone: "03002222222", address: "Addr 2", city: "Karachi" },
      items: [{ productId: s2Prod.id, name: s2Prod.title, price: 2000, quantity: 1 }],
    }),
  });
  assert.equal(s2OrdRes.statusCode, 201, s2OrdRes.body);
  const s2OrderId = String(parseJsonBody(s2OrdRes).order.id);

  // 3. Invite a staff/manager user restricted strictly to Store 1
  const restrictedEmail = `qa-store1-only-${randomUUID().slice(0, 8)}@test.commerceos.local`;
  const inviteRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/team/invitations",
    headers: authHeaders(wsA.cookie, ctx.origin, { "x-workspace-id": wsA.workspaceId }),
    payload: JSON.stringify({
      email: restrictedEmail,
      name: "Store1 Manager",
      roleSlug: "manager",
      storeIds: [wsA.storeId],
    }),
  });
  assert.equal(inviteRes.statusCode, 201, inviteRes.body);
  const inviteUrl = String(parseJsonBody(inviteRes).invitation.inviteUrl);
  const rawToken = inviteUrl.split("/").pop()!;

  const acceptRes = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/auth/accept-invite",
    headers: { origin: ctx.origin, "content-type": "application/json" },
    payload: JSON.stringify({
      token: rawToken,
      name: "Store1 Manager",
      password: "RestrictedUser!2026",
    }),
  });
  assert.equal(acceptRes.statusCode, 201, `accept-invite failed: ${acceptRes.body}`);
  const restrictedCookie = extractSessionCookie(acceptRes);
  const acceptedUserId = String(parseJsonBody(acceptRes).user.id);
  ctx.trackedUserIds.push(acceptedUserId);

  // 4. Restricted user in X-Store-Id: all must only see Store 1 rows, never Store 2
  const allOrdersRes = await ctx.app.inject({
    method: "GET",
    url: "/api/v1/orders",
    headers: authHeaders(restrictedCookie, ctx.origin, {
      "x-workspace-id": wsA.workspaceId,
      "x-store-id": "all",
    }),
  });
  assert.equal(allOrdersRes.statusCode, 200);
  const orderIds = (parseJsonBody(allOrdersRes).data || []).map((o: any) => o.id);
  assert.ok(orderIds.includes(s1OrderId), "Restricted member must see Store 1 order");
  assert.equal(orderIds.includes(s2OrderId), false, "Restricted member must NOT see Store 2 order");

  const allCatalogRes = await ctx.app.inject({
    method: "GET",
    url: "/api/v1/catalog",
    headers: authHeaders(restrictedCookie, ctx.origin, {
      "x-workspace-id": wsA.workspaceId,
      "x-store-id": "all",
    }),
  });
  assert.equal(allCatalogRes.statusCode, 200);
  const prodIds = (parseJsonBody(allCatalogRes).products || []).map((p: any) => p.id);
  assert.equal(prodIds.includes(s2Prod.id), false, "Restricted member must NOT see Store 2 product");

  // Direct X-Store-Id: store2Id, switch-context to store2Id, and direct mutation of store2Order must return 403
  const forbiddenStoreOrders = await ctx.app.inject({
    method: "GET",
    url: "/api/v1/orders",
    headers: authHeaders(restrictedCookie, ctx.origin, {
      "x-workspace-id": wsA.workspaceId,
      "x-store-id": store2Id,
    }),
  });
  assert.equal(forbiddenStoreOrders.statusCode, 403);

  const forbiddenSwitch = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/auth/switch-context",
    headers: authHeaders(restrictedCookie, ctx.origin, { "x-workspace-id": wsA.workspaceId }),
    payload: JSON.stringify({ workspaceId: wsA.workspaceId, storeId: store2Id }),
  });
  assert.equal(forbiddenSwitch.statusCode, 403);

  const forbiddenPatch = await ctx.app.inject({
    method: "PATCH",
    url: `/api/v1/orders/${s2OrderId}`,
    headers: authHeaders(restrictedCookie, ctx.origin, { "x-workspace-id": wsA.workspaceId }),
    payload: JSON.stringify({ notes: "unauthorized cross-store edit" }),
  });
  assert.equal(forbiddenPatch.statusCode, 403);
});
