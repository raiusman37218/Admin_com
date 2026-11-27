import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { PATH_METADATA } from "@nestjs/common/constants";
import { PERMISSIONS_METADATA_KEY } from "./common/decorators/permissions.decorator";
import { CourierAdapterRegistry } from "./modules/couriers/courier-adapter.registry";
import { PostExCourierAdapter } from "./modules/couriers/adapters/postex.adapter";
import { TcsCourierAdapter } from "./modules/couriers/adapters/tcs.adapter";
import { LeopardsCourierAdapter } from "./modules/couriers/adapters/leopards.adapter";
import { TraxCourierAdapter } from "./modules/couriers/adapters/trax.adapter";
import { ManualCourierAdapter } from "./modules/couriers/adapters/manual.adapter";
import {
  evaluateCourierRoutingRule,
  selectBestCourierForOrder,
} from "./modules/couriers/smart-routing";
import { DispatchRoutingController } from "./modules/couriers/dispatch-routing.controller";

test("Phase 11: CourierAdapterRegistry registers PostEx, TCS, Leopards, Trax, and Manual adapters with sandbox booking", async () => {
  const registry = new CourierAdapterRegistry(
    new PostExCourierAdapter(),
    new TcsCourierAdapter(),
    new LeopardsCourierAdapter(),
    new TraxCourierAdapter(),
    new ManualCourierAdapter(),
  );

  const providers = registry.listAvailable().map((a) => a.provider);
  assert.deepEqual(providers, ["postex", "tcs", "leopards", "trax", "manual"]);

  const sampleReq = {
    orderNumber: "ORD-P11-001",
    recipientName: "Ayesha Khan",
    recipientPhone: "+923001234567",
    deliveryAddress: "14-B Gulberg III",
    destinationCity: "Lahore",
    invoiceAmountMinor: 450000,
    currencyCode: "PKR",
    serviceType: "COD" as const,
    itemCount: 2,
    itemSummary: "Cotton Kurta x2",
  };

  for (const [provider, prefix] of [
    ["tcs", "TCS-"],
    ["leopards", "LEO-"],
    ["trax", "TRX-"],
  ] as const) {
    const adapter = registry.get(provider);
    const ctx = {
      workspaceId: "ws-1",
      courierAccountId: `acc-${provider}`,
      provider,
      credentials: { sandbox: "true" },
      settings: { sandbox: true },
    };
    const booked = await adapter.bookShipment(ctx, sampleReq);
    assert.ok(
      booked.trackingNumber.startsWith(prefix),
      `Expected ${provider} tracking number to start with ${prefix}, got ${booked.trackingNumber}`,
    );
    assert.equal(booked.normalizedStatus, "booked");

    const tracked = await adapter.trackShipment(ctx, booked.trackingNumber);
    assert.equal(tracked.trackingNumber, booked.trackingNumber);
    assert.equal(tracked.normalizedStatus, "in_transit");

    const cities = await adapter.listCities?.(ctx);
    assert.ok(Array.isArray(cities) && cities.includes("Lahore"));
  }
});

test("Phase 11: Smart Courier Routing Engine evaluates priority, cities, COD bounds, and fallbacks accurately", () => {
  const accounts = [
    { id: "acc-tcs", code: "tcs", name: "TCS Express", provider: "tcs", status: "active", isDefault: false },
    { id: "acc-leo", code: "leo", name: "Leopards Courier", provider: "leopards", status: "active", isDefault: true },
    { id: "acc-trax", code: "trax", name: "Trax Logistics", provider: "trax", status: "paused", isDefault: false },
  ];

  const rules = [
    {
      id: "rule-low-prio",
      name: "All Lahore Orders",
      priority: 20,
      isActive: true,
      targetCourierAccountId: "acc-leo",
      conditions: { cities: ["Lahore"], paymentMethod: "any" as const },
    },
    {
      id: "rule-high-cod",
      name: "High-Value Lahore COD -> TCS",
      priority: 5,
      isActive: true,
      targetCourierAccountId: "acc-tcs",
      conditions: { cities: ["lahore", "islamabad"], paymentMethod: "cod" as const, minCodMinor: 300000 },
    },
    {
      id: "rule-paused-carrier",
      name: "Paused Trax Rule",
      priority: 1,
      isActive: true,
      targetCourierAccountId: "acc-trax",
      conditions: { cities: ["Lahore"] },
    },
  ];

  assert.equal(
    evaluateCourierRoutingRule(rules[1], {
      city: "  Lahore ",
      paymentMethod: "cod",
      codAmountMinor: 450000,
      itemCount: 1,
    }),
    true,
  );
  assert.equal(
    evaluateCourierRoutingRule(rules[1], {
      city: "Lahore",
      paymentMethod: "card",
      codAmountMinor: 450000,
      itemCount: 1,
    }),
    false,
  );

  // Priority #5 TCS wins over #20 Leopards and skips paused #1 Trax
  const recHighCod = selectBestCourierForOrder(rules, accounts, {
    city: "Lahore",
    paymentMethod: "cod",
    codAmountMinor: 450000,
    itemCount: 2,
  });
  assert.equal(recHighCod.recommendedCourier?.id, "acc-tcs");
  assert.equal(recHighCod.matchedRule?.id, "rule-high-cod");

  // Unmatched city falls back cleanly to workspace default carrier (Leopards)
  const recFallback = selectBestCourierForOrder(rules, accounts, {
    city: "Karachi",
    paymentMethod: "cod",
    codAmountMinor: 250000,
    itemCount: 1,
  });
  assert.equal(recFallback.recommendedCourier?.id, "acc-leo");
  assert.equal(recFallback.matchedRule, null);
});

test("Phase 11: DispatchRoutingController mounts under /api/v1 and enforces RBAC permissions", () => {
  const controllerPath = Reflect.getMetadata(PATH_METADATA, DispatchRoutingController);
  assert.equal(controllerPath, "api/v1");

  const proto = DispatchRoutingController.prototype;
  assert.deepEqual(Reflect.getMetadata(PERMISSIONS_METADATA_KEY, proto.listRoutingRules), ["couriers:read"]);
  assert.deepEqual(Reflect.getMetadata(PERMISSIONS_METADATA_KEY, proto.createRoutingRule), ["couriers:write"]);
  assert.deepEqual(Reflect.getMetadata(PERMISSIONS_METADATA_KEY, proto.updateRoutingRule), ["couriers:write"]);
  assert.deepEqual(Reflect.getMetadata(PERMISSIONS_METADATA_KEY, proto.deleteRoutingRule), ["couriers:write"]);
  assert.deepEqual(Reflect.getMetadata(PERMISSIONS_METADATA_KEY, proto.recommendCourier), ["couriers:read"]);
  assert.deepEqual(Reflect.getMetadata(PERMISSIONS_METADATA_KEY, proto.scanToPack), ["orders:write"]);
  assert.deepEqual(Reflect.getMetadata(PERMISSIONS_METADATA_KEY, proto.listManifests), ["couriers:read"]);
  assert.deepEqual(Reflect.getMetadata(PERMISSIONS_METADATA_KEY, proto.createManifest), ["couriers:book"]);
});
