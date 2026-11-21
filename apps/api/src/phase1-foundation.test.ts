import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { IS_PUBLIC_ROUTE_KEY, PERMISSIONS_METADATA_KEY } from "./common/decorators/permissions.decorator";
import { AuthController } from "./modules/auth/auth.controller";
import { WorkspacesController } from "./modules/workspaces/workspaces.controller";
import { CatalogController } from "./modules/catalog/catalog.controller";
import { OrdersController } from "./modules/orders/orders.controller";
import { InventoryController } from "./modules/inventory/inventory.controller";

function collectRoutes(ctrl: Function) {
  const prefix = String(Reflect.getMetadata(PATH_METADATA, ctrl) || "").replace(/^\/+|\/+$/g, "");
  const proto = ctrl.prototype;
  const routes: Array<{ method: string; path: string; handler: string; perms: string[]; isPublic: boolean }> = [];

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
    const isPublic = Boolean(Reflect.getMetadata(IS_PUBLIC_ROUTE_KEY, fn));
    routes.push({ method: methodName, path: fullPath, handler: prop, perms, isPublic });
  }
  return routes;
}

test("Phase 1 routes registered for Auth invites, Workspaces, Catalog, Orders, Inventory", () => {
  const all = [
    ...collectRoutes(AuthController),
    ...collectRoutes(WorkspacesController),
    ...collectRoutes(CatalogController),
    ...collectRoutes(OrdersController),
    ...collectRoutes(InventoryController),
  ];
  const findRoute = (method: string, path: string) => all.find((r) => r.method === method && r.path === path);

  // Public invite routes
  const inspectInvite = findRoute("GET", "/api/v1/auth/invitations/:token");
  const acceptInvite = findRoute("POST", "/api/v1/auth/accept-invite");
  assert.ok(inspectInvite, "GET /api/v1/auth/invitations/:token missing");
  assert.ok(acceptInvite, "POST /api/v1/auth/accept-invite missing");
  assert.equal(inspectInvite.isPublic, true);
  assert.equal(acceptInvite.isPublic, true);

  // Settings / Team / Roles / Audit / Search
  assert.ok(findRoute("PATCH", "/api/v1/stores/:storeId"));
  assert.ok(findRoute("PATCH", "/api/v1/team/roles/:roleId"));
  assert.ok(findRoute("DELETE", "/api/v1/team/roles/:roleId"));
  assert.ok(findRoute("GET", "/api/v1/team/invitations"));
  assert.ok(findRoute("POST", "/api/v1/team/invitations"));
  assert.ok(findRoute("DELETE", "/api/v1/team/invitations/:id"));
  assert.ok(findRoute("GET", "/api/v1/audit-logs"));
  assert.ok(findRoute("GET", "/api/v1/search"));

  // Catalog multi-industry & bulk & CSV
  assert.ok(findRoute("POST", "/api/v1/catalog/:id/duplicate"));
  assert.ok(findRoute("POST", "/api/v1/catalog/bulk"));
  assert.ok(findRoute("POST", "/api/v1/catalog/import"));

  // Orders duplicate / bulk / import / saved views
  assert.ok(findRoute("POST", "/api/v1/orders/:id/duplicate"));
  assert.ok(findRoute("POST", "/api/v1/orders/bulk"));
  assert.ok(findRoute("POST", "/api/v1/orders/import"));
  assert.ok(findRoute("GET", "/api/v1/saved-views"));
  assert.ok(findRoute("POST", "/api/v1/saved-views"));
  assert.ok(findRoute("DELETE", "/api/v1/saved-views/:id"));

  // Multi-warehouse inventory, transfers & POs
  assert.ok(findRoute("GET", "/api/v1/inventory/locations"));
  assert.ok(findRoute("POST", "/api/v1/inventory/locations"));
  assert.ok(findRoute("PATCH", "/api/v1/inventory/locations/:id"));
  assert.ok(findRoute("DELETE", "/api/v1/inventory/locations/:id"));
  assert.ok(findRoute("GET", "/api/v1/inventory/movements"));
  assert.ok(findRoute("GET", "/api/v1/inventory/transfers"));
  assert.ok(findRoute("POST", "/api/v1/inventory/transfers"));
  assert.ok(findRoute("POST", "/api/v1/inventory/transfers/:id/action"));
  assert.ok(findRoute("GET", "/api/v1/inventory/purchase-orders"));
  assert.ok(findRoute("POST", "/api/v1/inventory/purchase-orders"));
  assert.ok(findRoute("POST", "/api/v1/inventory/purchase-orders/:id/receive"));
  assert.ok(findRoute("POST", "/api/v1/inventory/purchase-orders/:id/cancel"));
});

test("Phase 1 RBAC permissions and constructor DI metadata integrity", () => {
  const wsRoutes = collectRoutes(WorkspacesController);
  assert.deepEqual(wsRoutes.find((r) => r.path === "/api/v1/audit-logs")?.perms, ["audit:read"]);
  assert.deepEqual(wsRoutes.find((r) => r.method === "POST" && r.path === "/api/v1/team/invitations")?.perms, ["team:manage"]);
  assert.deepEqual(wsRoutes.find((r) => r.method === "PATCH" && r.path === "/api/v1/team/roles/:roleId")?.perms, ["team:manage"]);

  const invRoutes = collectRoutes(InventoryController);
  assert.deepEqual(invRoutes.find((r) => r.method === "POST" && r.path === "/api/v1/inventory/transfers")?.perms, ["inventory:adjust"]);
  assert.deepEqual(invRoutes.find((r) => r.method === "POST" && r.path === "/api/v1/inventory/purchase-orders")?.perms, ["inventory:adjust"]);

  // Verify emitDecoratorMetadata constructor injection array contains zero undefined deps
  for (const Ctrl of [AuthController, WorkspacesController, CatalogController, OrdersController, InventoryController]) {
    const paramTypes: unknown[] = Reflect.getMetadata("design:paramtypes", Ctrl) || [];
    assert.ok(paramTypes.length > 0, `${Ctrl.name} missing design:paramtypes metadata`);
    for (const dep of paramTypes) {
      assert.notEqual(dep, undefined, `${Ctrl.name} has unresolvable DI dependency`);
    }
  }
});
