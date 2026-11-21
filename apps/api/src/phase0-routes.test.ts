import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { PERMISSIONS_METADATA_KEY } from "./common/decorators/permissions.decorator";
import { CatalogController } from "./modules/catalog/catalog.controller";
import { OrdersController } from "./modules/orders/orders.controller";
import { AnalyticsController } from "./modules/analytics/analytics.controller";
import { FinanceController } from "./modules/finance/finance.controller";
import { CouriersController } from "./modules/couriers/couriers.controller";
import { WorkspacesController } from "./modules/workspaces/workspaces.controller";
import { InventoryController } from "./modules/inventory/inventory.controller";
import { PluginsAndEventsController } from "./modules/plugins/plugins-events.controller";
import { HealthController } from "./modules/health/health.controller";
import { RedisService } from "./common/redis.service";

function collectRoutes(ctrl: Function): Array<{ method: string; path: string; handler: string; perms: string[] }> {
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

test("BUG-01: No stacked NestJS decorators — every HTTP verb+path is registered distinctly", () => {
  const allRoutes = [
    ...collectRoutes(CatalogController),
    ...collectRoutes(OrdersController),
    ...collectRoutes(AnalyticsController),
    ...collectRoutes(FinanceController),
    ...collectRoutes(CouriersController),
    ...collectRoutes(WorkspacesController),
    ...collectRoutes(InventoryController),
    ...collectRoutes(PluginsAndEventsController),
    ...collectRoutes(HealthController),
  ];

  const hasRoute = (method: string, path: string) =>
    allRoutes.some((r) => r.method === method && r.path === path);

  // Formerly broken by stacked decorators (BUG-01)
  assert.equal(hasRoute("POST", "/api/v1/catalog"), true, "POST /api/v1/catalog missing");
  assert.equal(hasRoute("PUT", "/api/v1/catalog"), true, "PUT /api/v1/catalog missing");
  assert.equal(hasRoute("POST", "/api/v1/categories"), true, "POST /api/v1/categories missing");
  assert.equal(hasRoute("PUT", "/api/v1/categories"), true, "PUT /api/v1/categories missing");
  assert.equal(hasRoute("PATCH", "/api/v1/categories"), true, "PATCH /api/v1/categories missing");
  assert.equal(hasRoute("DELETE", "/api/v1/categories"), true, "DELETE /api/v1/categories missing");
  assert.equal(hasRoute("DELETE", "/api/v1/categories/:id"), true, "DELETE /api/v1/categories/:id missing");
  assert.equal(hasRoute("GET", "/api/v1/dashboard/metrics"), true, "GET /api/v1/dashboard/metrics missing");
  assert.equal(hasRoute("POST", "/api/v1/dashboard/metrics"), true, "POST /api/v1/dashboard/metrics missing");
  assert.equal(hasRoute("POST", "/api/v1/orders"), true, "POST /api/v1/orders missing");
  assert.equal(hasRoute("POST", "/api/v1/storefront/orders"), true, "POST /api/v1/storefront/orders missing");

  // New Phase 0 routes (Decision #3, BUG-07, BUG-10)
  assert.equal(hasRoute("GET", "/api/v1/analytics/overview"), true, "GET /api/v1/analytics/overview missing");
  assert.equal(hasRoute("POST", "/api/v1/orders/:id/cancel"), true, "POST /api/v1/orders/:id/cancel missing");
  assert.equal(hasRoute("POST", "/api/v1/orders/:id/archive"), true, "POST /api/v1/orders/:id/archive missing");
  assert.equal(hasRoute("POST", "/api/v1/customers"), true, "POST /api/v1/customers missing");
  assert.equal(hasRoute("PATCH", "/api/v1/customers/:id"), true, "PATCH /api/v1/customers/:id missing");
  assert.equal(hasRoute("PATCH", "/api/v1/couriers"), true, "PATCH /api/v1/couriers missing");
  assert.equal(hasRoute("POST", "/api/v1/couriers/operations"), true, "POST /api/v1/couriers/operations missing");
  assert.equal(hasRoute("POST", "/api/v1/couriers/book/:orderId"), true, "POST /api/v1/couriers/book/:orderId missing");
});

test("RBAC permissions are properly declared on sensitive Phase 0 endpoints", () => {
  const analytics = collectRoutes(AnalyticsController);
  const overview = analytics.find((r) => r.path === "/api/v1/analytics/overview");
  assert.deepEqual(overview?.perms, ["dashboard:read"]);

  const ordersRoutes = collectRoutes(OrdersController);
  const cancelRoute = ordersRoutes.find((r) => r.path === "/api/v1/orders/:id/cancel");
  assert.deepEqual(cancelRoute?.perms, ["orders:write"]);
  const deleteRoute = ordersRoutes.find((r) => r.method === "DELETE" && r.path === "/api/v1/orders/:id");
  assert.deepEqual(deleteRoute?.perms, ["orders:delete"]);

  const financeRoutes = collectRoutes(FinanceController);
  const finOverview = financeRoutes.find((r) => r.path === "/api/v1/finance/overview");
  assert.deepEqual(finOverview?.perms, ["finance:read"]);
  const finActions = financeRoutes.find((r) => r.path === "/api/v1/finance/actions");
  assert.deepEqual(finActions?.perms, ["finance:write"]);

  // Catalog PATCH checks inventory:adjust vs products:write dynamically inside handler (BUG-08 fix)
  const catalogPatch = collectRoutes(CatalogController).find((r) => r.method === "PATCH" && r.path === "/api/v1/catalog");
  assert.deepEqual(catalogPatch?.perms, []);
});

test("BUG-06: RedisService enforces in-memory rate limits and local SSE EventEmitter fallback when Redis is offline", async () => {
  const redis = new RedisService();
  try {
    // Without calling connect(), status is offline — verify rate limiter still actively blocks!
    const r1 = await redis.checkRateLimit("test_bucket", "user-1", 2, 60);
    const r2 = await redis.checkRateLimit("test_bucket", "user-1", 2, 60);
    const r3 = await redis.checkRateLimit("test_bucket", "user-1", 2, 60);
    assert.equal(r1.allowed, true);
    assert.equal(r2.allowed, true);
    assert.equal(r3.allowed, false, "Rate limit must block 3rd request even when Redis is offline");
    assert.equal(r3.remaining, 0);

    // Verify local EventEmitter SSE Pub/Sub delivers tenant events
    const received: string[] = [];
    const unsubscribe = await redis.subscribeTenantEvents("ws-test-1", (ev) => {
      received.push(ev.type);
    });
    await redis.publishTenantEvent({
      id: "ev-1",
      workspaceId: "ws-test-1",
      storeId: "st-1",
      type: "order.created",
      payload: { orderNumber: "ORD-1" },
      occurredAt: new Date().toISOString(),
    });
    await unsubscribe();
    assert.deepEqual(received, ["order.created"]);
  } finally {
    await redis.onModuleDestroy();
  }
});
