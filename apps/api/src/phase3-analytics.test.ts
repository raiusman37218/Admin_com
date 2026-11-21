import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { PERMISSIONS_METADATA_KEY } from "./common/decorators/permissions.decorator";
import {
  buildFxRateMap,
  computeTotpCode,
  convertCurrencyMajor,
  generateBase32Secret,
  Phase3AnalyticsAndFinanceController,
  verifyTotpCode,
} from "./modules/analytics/phase3-analytics.controller";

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

test("Phase 3 routes registered for 11-Report Analytics, Financial Completeness, Notifications, and Security/2FA", () => {
  const routes = collectRoutes(Phase3AnalyticsAndFinanceController);
  const findRoute = (method: string, path: string) => routes.find((r) => r.method === method && r.path === path);

  // 11-Report Analytics Suite
  assert.deepEqual(findRoute("GET", "/api/v1/analytics/reports")?.perms, ["dashboard:read"]);

  // Financial Completeness: Payments, Tax Rates, FX Rates, Batch Reconciliation
  assert.deepEqual(findRoute("GET", "/api/v1/finance/completeness")?.perms, ["finance:read"]);
  assert.deepEqual(findRoute("POST", "/api/v1/finance/payments")?.perms, ["finance:write"]);
  assert.deepEqual(findRoute("POST", "/api/v1/finance/tax-rates")?.perms, ["finance:write"]);
  assert.deepEqual(findRoute("DELETE", "/api/v1/finance/tax-rates/:id")?.perms, ["finance:write"]);
  assert.deepEqual(findRoute("POST", "/api/v1/finance/fx-rates")?.perms, ["finance:write"]);
  assert.deepEqual(findRoute("POST", "/api/v1/finance/reconcile-batch/:batchId")?.perms, ["finance:reconcile"]);

  // Real-Time Notifications Center
  assert.deepEqual(findRoute("GET", "/api/v1/notifications")?.perms, ["dashboard:read"]);
  assert.deepEqual(findRoute("POST", "/api/v1/notifications")?.perms, ["dashboard:read"]);
  assert.deepEqual(findRoute("POST", "/api/v1/notifications/read")?.perms, ["dashboard:read"]);

  // Security (Password Change, 2FA/TOTP) & Guided Onboarding Checklist
  assert.deepEqual(findRoute("GET", "/api/v1/security/onboarding")?.perms, ["dashboard:read"]);
  assert.deepEqual(findRoute("POST", "/api/v1/security/change-password")?.perms, ["dashboard:read"]);
  assert.deepEqual(findRoute("POST", "/api/v1/security/2fa/setup")?.perms, ["dashboard:read"]);
  assert.deepEqual(findRoute("POST", "/api/v1/security/2fa/enable")?.perms, ["dashboard:read"]);
  assert.deepEqual(findRoute("POST", "/api/v1/security/2fa/disable")?.perms, ["dashboard:read"]);
});

test("Phase3AnalyticsAndFinanceController constructor DI metadata integrity", () => {
  const paramTypes: unknown[] = Reflect.getMetadata("design:paramtypes", Phase3AnalyticsAndFinanceController) || [];
  assert.equal(paramTypes.length, 4);
  for (const dep of paramTypes) {
    assert.notEqual(dep, undefined, "Phase3AnalyticsAndFinanceController has undefined DI dependency");
  }
});

test("Phase 3 multi-currency FX conversion and RFC 6238 TOTP 2FA verification", () => {
  const fxMap = buildFxRateMap([{ baseCurrency: "USD", quoteCurrency: "PKR", rateMicros: 280_000_000 }]);
  assert.equal(convertCurrencyMajor(100, "USD", "PKR", fxMap), 28000);
  assert.equal(convertCurrencyMajor(28000, "PKR", "USD", fxMap), 100);
  assert.equal(convertCurrencyMajor(50, "USD", "USD", fxMap), 50);

  const secret = generateBase32Secret(15);
  assert.ok(/^[A-Z2-7]+$/.test(secret));
  const nowSec = 1_700_000_000;
  const code = computeTotpCode(secret, nowSec);
  assert.equal(code.length, 6);
  assert.equal(verifyTotpCode(secret, code, nowSec), true);
  assert.equal(verifyTotpCode(secret, code, nowSec + 25), true); // within +1 window
  assert.equal(verifyTotpCode(secret, "000000", nowSec) && code !== "000000", false);
});
