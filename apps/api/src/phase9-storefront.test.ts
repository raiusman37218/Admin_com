import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { PATH_METADATA } from "@nestjs/common/constants";
import {
  calculateCouponDiscount,
  StorefrontController,
} from "./modules/storefront/storefront.controller";
import {
  IS_PUBLIC_ROUTE_KEY,
  PERMISSIONS_METADATA_KEY,
} from "./common/decorators/permissions.decorator";

test("Phase 9 / Coupon Engine calculates percentage, capped, fixed & rejects expired/exhausted/below-min coupons", () => {
  const baseCoupon = {
    code: "SAVE20",
    discountType: "percentage",
    discountValue: 20,
    minOrderMinor: 5000,
    maxDiscountMinor: 3000,
    usageLimit: 10,
    usedCount: 2,
    isActive: true,
    startsAt: null,
    expiresAt: null,
  };

  // Valid percentage with cap
  const ok1 = calculateCouponDiscount(baseCoupon, 20000);
  assert.equal(ok1.valid, true);
  if (ok1.valid) assert.equal(ok1.discountMinor, 3000); // 20% of 20000 = 4000, capped at 3000

  // Below min order
  const belowMin = calculateCouponDiscount(baseCoupon, 4000);
  assert.equal(belowMin.valid, false);

  // Exhausted usage limit
  const exhausted = calculateCouponDiscount({ ...baseCoupon, usedCount: 10 }, 10000);
  assert.equal(exhausted.valid, false);

  // Expired
  const expired = calculateCouponDiscount(
    { ...baseCoupon, expiresAt: new Date(Date.now() - 60_000) },
    10000,
  );
  assert.equal(expired.valid, false);

  // Inactive
  const inactive = calculateCouponDiscount({ ...baseCoupon, isActive: false }, 10000);
  assert.equal(inactive.valid, false);

  // Fixed discount never exceeds subtotal
  const fixed = calculateCouponDiscount(
    { ...baseCoupon, code: "FLAT500", discountType: "fixed", discountValue: 50000, minOrderMinor: 0, maxDiscountMinor: null },
    12000,
  );
  assert.equal(fixed.valid, true);
  if (fixed.valid) assert.equal(fixed.discountMinor, 12000);
});

test("Phase 9 / StorefrontController mounts under /api/v1 with PublicRoute on storefront/pay/track and RBAC on mutations", () => {
  assert.equal(Reflect.getMetadata(PATH_METADATA, StorefrontController), "api/v1");
  assert.equal(
    Reflect.getMetadata(IS_PUBLIC_ROUTE_KEY, StorefrontController.prototype.getPublicStoreCatalog),
    true,
  );
  assert.equal(
    Reflect.getMetadata(IS_PUBLIC_ROUTE_KEY, StorefrontController.prototype.publicStoreCheckout),
    true,
  );
  assert.equal(
    Reflect.getMetadata(IS_PUBLIC_ROUTE_KEY, StorefrontController.prototype.getPublicCheckoutLink),
    true,
  );
  assert.equal(
    Reflect.getMetadata(IS_PUBLIC_ROUTE_KEY, StorefrontController.prototype.completePublicCheckoutLink),
    true,
  );
  assert.equal(
    Reflect.getMetadata(IS_PUBLIC_ROUTE_KEY, StorefrontController.prototype.trackPublicOrder),
    true,
  );
  assert.deepEqual(
    Reflect.getMetadata(PERMISSIONS_METADATA_KEY, StorefrontController.prototype.createCoupon),
    ["orders:write"],
  );
  assert.deepEqual(
    Reflect.getMetadata(PERMISSIONS_METADATA_KEY, StorefrontController.prototype.createCheckoutLink),
    ["orders:write"],
  );
});
