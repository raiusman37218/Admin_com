import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { PERMISSIONS_METADATA_KEY } from "./common/decorators/permissions.decorator";
import {
  computeCustomerMetrics,
  CrmAndOpsController,
  isCodOrderRow,
  normalizeEmailKey,
  normalizePhoneKey,
  orderBelongsToCustomer,
} from "./modules/orders/crm-ops.controller";
import { OrdersController } from "./modules/orders/orders.controller";
import { CouriersController } from "./modules/couriers/couriers.controller";

function collectRoutes(ctrl: Function) {
  const prefix = String(Reflect.getMetadata(PATH_METADATA, ctrl) || "").replace(/^\/+|\/+$/g, "");
  const proto = ctrl.prototype;
  const routes: Array<{ method: string; path: string; handler: string; perms: string[] }> = [];

  for (const prop of Object.getOwnPropertyNames(proto)) {
    if (prop === "constructor") continue;
    const fn = proto[prop];
    if (typeof fn !== "function") continue;
    const methodNum = Reflect.getMetadata(METHOD_METADATA, fn);
    const subPath = Reflect.getMetadata(PATH_METADATA, fn);
    if (methodNum === undefined || subPath === undefined) continue;
    const methodName = RequestMethod[methodNum] || String(methodNum);
    const fullPath = `/${[prefix, String(subPath).replace(/^\/+/, "")].filter(Boolean).join("/")}`;
    const perms = Reflect.getMetadata(PERMISSIONS_METADATA_KEY, fn) || [];
    routes.push({ method: methodName, path: fullPath, handler: prop, perms });
  }
  return routes;
}

test("Phase 2 routes registered with exact RBAC permissions", () => {
  const crmRoutes = collectRoutes(CrmAndOpsController);
  const courierRoutes = collectRoutes(CouriersController);
  const all = [...crmRoutes, ...courierRoutes];
  const findRoute = (method: string, path: string) => all.find((r) => r.method === method && r.path === path);

  // Customer CRM
  assert.deepEqual(findRoute("GET", "/api/v1/customers/directory")?.perms, ["customers:read"]);
  assert.deepEqual(findRoute("GET", "/api/v1/customers/segments")?.perms, ["customers:read"]);
  assert.deepEqual(findRoute("POST", "/api/v1/customers/segments")?.perms, ["customers:write"]);
  assert.deepEqual(findRoute("DELETE", "/api/v1/customers/segments/:segId")?.perms, ["customers:write"]);
  assert.deepEqual(findRoute("GET", "/api/v1/customers/duplicates")?.perms, ["customers:read"]);
  assert.deepEqual(findRoute("POST", "/api/v1/customers/merge")?.perms, ["customers:write"]);
  assert.deepEqual(findRoute("GET", "/api/v1/customers/360/:id")?.perms, ["customers:read"]);
  assert.deepEqual(findRoute("DELETE", "/api/v1/customers/:id")?.perms, ["customers:write"]);
  assert.deepEqual(findRoute("POST", "/api/v1/customers/:id/addresses")?.perms, ["customers:write"]);
  assert.deepEqual(findRoute("PATCH", "/api/v1/customers/:id/addresses/:addrId")?.perms, ["customers:write"]);
  assert.deepEqual(findRoute("DELETE", "/api/v1/customers/:id/addresses/:addrId")?.perms, ["customers:write"]);
  assert.deepEqual(findRoute("POST", "/api/v1/customers/:id/communications")?.perms, ["customers:write"]);

  // COD Confirmation & Messaging Channels
  assert.deepEqual(findRoute("GET", "/api/v1/cod/queue")?.perms, ["orders:read"]);
  assert.deepEqual(findRoute("POST", "/api/v1/cod/:orderId/action")?.perms, ["orders:write"]);
  assert.deepEqual(findRoute("GET", "/api/v1/cod/messaging-accounts")?.perms, ["orders:read"]);
  assert.deepEqual(findRoute("POST", "/api/v1/cod/messaging-accounts")?.perms, ["settings:manage"]);
  assert.deepEqual(findRoute("DELETE", "/api/v1/cod/messaging-accounts/:id")?.perms, ["settings:manage"]);

  // Returns / RMA / Inspection / Refunds / Exchanges
  assert.deepEqual(findRoute("GET", "/api/v1/returns")?.perms, ["orders:read"]);
  assert.deepEqual(findRoute("POST", "/api/v1/returns")?.perms, ["orders:write"]);
  assert.deepEqual(findRoute("POST", "/api/v1/returns/:id/inspect")?.perms, ["inventory:adjust"]);
  assert.deepEqual(findRoute("POST", "/api/v1/returns/:id/refund")?.perms, ["orders:refund"]);
  assert.deepEqual(findRoute("POST", "/api/v1/returns/:id/exchange")?.perms, ["orders:write"]);

  // Shipping Hub Exception Resolution
  assert.deepEqual(findRoute("POST", "/api/v1/couriers/shipments/:orderId/resolve")?.perms, ["couriers:book"]);
});

test("Phase 2 controllers have clean constructor DI metadata", () => {
  for (const Ctrl of [CrmAndOpsController, OrdersController, CouriersController]) {
    const paramTypes: unknown[] = Reflect.getMetadata("design:paramtypes", Ctrl) || [];
    assert.ok(paramTypes.length > 0, `${Ctrl.name} missing design:paramtypes`);
    for (const dep of paramTypes) {
      assert.notEqual(dep, undefined, `${Ctrl.name} has undefined constructor dependency`);
    }
  }
});

test("Phase 2 phone/email normalization and Customer CRM scoring logic", () => {
  assert.equal(normalizePhoneKey("+92 300-1234567"), "3001234567");
  assert.equal(normalizePhoneKey("03001234567"), "3001234567");
  assert.equal(normalizeEmailKey("  User@Example.COM "), "user@example.com");

  assert.equal(isCodOrderRow({ paymentMethod: "COD", codDueMinor: 0 }), true);
  assert.equal(isCodOrderRow({ paymentMethod: "Card", codDueMinor: 0 }), false);

  const mockCust = {
    id: "cust-1",
    workspaceId: "ws-1",
    storeId: "st-1",
    externalCustomerId: null,
    fullName: "Ayesha Khan",
    email: "ayesha@example.com",
    phone: "03001234567",
    city: "Lahore",
    countryCode: "PK",
    marketingOptIn: false,
    ordersCount: 0,
    lifetimeValueMinor: 0,
    storeCreditBalanceMinor: 0,
    loyaltyPointsBalance: 0,
    currencyCode: "PKR",
    tags: [],
    notes: "",
    riskScore: 0,
    isBlocked: false,
    segmentOverride: null,
    lastContactedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const unlinkedMatchingOrder: any = {
    id: "ord-1",
    customerId: null,
    orderStatus: "delivered",
    paymentMethod: "COD",
    codDueMinor: 500000,
    totalMinor: 500000,
    shippingSnapshot: { fullName: "Ayesha", phone: "+92-300-1234567", line1: "DHA", city: "Lahore" },
    createdAt: new Date(),
  };
  const rtoOrder: any = {
    id: "ord-2",
    customerId: "cust-1",
    orderStatus: "rto",
    paymentMethod: "COD",
    codDueMinor: 400000,
    totalMinor: 400000,
    shippingSnapshot: { fullName: "Ayesha", phone: "03001234567", line1: "DHA", city: "Lahore" },
    createdAt: new Date(),
  };

  assert.equal(orderBelongsToCustomer(unlinkedMatchingOrder, mockCust), true);
  assert.equal(orderBelongsToCustomer({ ...unlinkedMatchingOrder, customerId: "other-cust" }, mockCust), false);

  const metrics = computeCustomerMetrics(mockCust, [unlinkedMatchingOrder, rtoOrder], "PKR");
  assert.equal(metrics.ordersCount, 2);
  assert.equal(metrics.codOrdersCount, 2);
  assert.equal(metrics.codDeliveredCount, 1);
  assert.equal(metrics.codFailedCount, 1);
  assert.equal(metrics.codReliabilityPct, 50);
  assert.ok(metrics.computedSegments.includes("Returning"));
  assert.ok(metrics.computedSegments.includes("At-Risk COD"));
});
