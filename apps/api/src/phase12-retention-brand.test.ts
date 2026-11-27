import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { PATH_METADATA } from "@nestjs/common/constants";
import {
  IS_PUBLIC_ROUTE_KEY,
  PERMISSIONS_METADATA_KEY,
} from "./common/decorators/permissions.decorator";
import {
  computeEarnedLoyaltyPoints,
  computePointsRedemptionValueMinor,
  DEFAULT_LOYALTY_PROGRAM,
  evaluateReturnEligibility,
  generateDomainVerificationToken,
  verifyOrderContactOwnership,
} from "./modules/retention/loyalty-engine";
import { RetentionBrandController } from "./modules/retention/retention-brand.controller";

test("Phase 12: Loyalty Points & Store Credit Engine computes earn, redemption, and rejects invalid requests", () => {
  const pts = computeEarnedLoyaltyPoints(450000, DEFAULT_LOYALTY_PROGRAM); // 4500.00 / 100.00 = 45 pts
  assert.equal(pts, 45);
  assert.equal(
    computeEarnedLoyaltyPoints(450000, { ...DEFAULT_LOYALTY_PROGRAM, enabled: false }),
    0,
  );

  const okRedeem = computePointsRedemptionValueMinor(100, 150, DEFAULT_LOYALTY_PROGRAM);
  assert.equal(okRedeem.valid, true);
  if (okRedeem.valid) {
    assert.equal(okRedeem.creditMinor, 10000); // 100 pts * 100 minor = 100.00 credit
    assert.equal(okRedeem.remainingPoints, 50);
  }

  const belowMin = computePointsRedemptionValueMinor(20, 150, DEFAULT_LOYALTY_PROGRAM);
  assert.equal(belowMin.valid, false);

  const overBalance = computePointsRedemptionValueMinor(200, 150, DEFAULT_LOYALTY_PROGRAM);
  assert.equal(overBalance.valid, false);
});

test("Phase 12: Self-Service RMA ownership verification, return window eligibility & white-label DNS tokens", () => {
  assert.equal(
    verifyOrderContactOwnership("0300-1234567", { phone: "+92 300 1234567", email: "a@b.com" }),
    true,
  );
  assert.equal(
    verifyOrderContactOwnership("A@B.COM", { phone: "+92 300 1234567", email: "a@b.com" }),
    true,
  );
  assert.equal(
    verifyOrderContactOwnership("0311-9999999", { phone: "+92 300 1234567", email: "a@b.com" }),
    false,
  );

  const now = new Date("2026-11-26T12:00:00Z");
  const eligible = evaluateReturnEligibility(
    { orderStatus: "delivered", deliveredAt: "2026-11-20T12:00:00Z" },
    14,
    now,
  );
  assert.equal(eligible.eligible, true);
  assert.equal(eligible.daysRemaining, 8);

  const expired = evaluateReturnEligibility(
    { orderStatus: "delivered", deliveredAt: "2026-10-01T12:00:00Z" },
    14,
    now,
  );
  assert.equal(expired.eligible, false);

  const cancelled = evaluateReturnEligibility(
    { orderStatus: "cancelled", placedAt: "2026-11-25T12:00:00Z" },
    14,
    now,
  );
  assert.equal(cancelled.eligible, false);

  const token1 = generateDomainVerificationToken("store-123", "Shop.MyBrand.com");
  const token2 = generateDomainVerificationToken("store-123", "https://shop.mybrand.com/");
  assert.ok(token1.startsWith("commerceos-verify="));
  assert.equal(token1, token2);
});

test("Phase 12: RetentionBrandController mounts under /api/v1 with PublicRoute on returns and RBAC on admin endpoints", () => {
  assert.equal(Reflect.getMetadata(PATH_METADATA, RetentionBrandController), "api/v1");

  const proto = RetentionBrandController.prototype;
  assert.equal(Reflect.getMetadata(IS_PUBLIC_ROUTE_KEY, proto.lookupPublicOrderForReturn), true);
  assert.equal(Reflect.getMetadata(IS_PUBLIC_ROUTE_KEY, proto.submitPublicReturnRequest), true);

  assert.deepEqual(Reflect.getMetadata(PERMISSIONS_METADATA_KEY, proto.getLoyaltyProgram), ["customers:read"]);
  assert.deepEqual(Reflect.getMetadata(PERMISSIONS_METADATA_KEY, proto.updateLoyaltyProgram), ["settings:manage"]);
  assert.deepEqual(Reflect.getMetadata(PERMISSIONS_METADATA_KEY, proto.listWalletsAndLedger), ["customers:read"]);
  assert.deepEqual(Reflect.getMetadata(PERMISSIONS_METADATA_KEY, proto.adjustCustomerWallet), ["customers:write"]);
  assert.deepEqual(Reflect.getMetadata(PERMISSIONS_METADATA_KEY, proto.convertPointsToStoreCredit), ["customers:write"]);
  assert.deepEqual(Reflect.getMetadata(PERMISSIONS_METADATA_KEY, proto.getBrandingSettings), ["settings:read"]);
  assert.deepEqual(Reflect.getMetadata(PERMISSIONS_METADATA_KEY, proto.updateBrandingSettings), ["settings:manage"]);
  assert.deepEqual(Reflect.getMetadata(PERMISSIONS_METADATA_KEY, proto.verifyCustomDomain), ["settings:manage"]);
});
