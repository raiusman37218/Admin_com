import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import { PATH_METADATA } from "@nestjs/common/constants";
import {
  IS_PUBLIC_ROUTE_KEY,
  PERMISSIONS_METADATA_KEY,
} from "./common/decorators/permissions.decorator";
import { computeOnboardingProgress } from "./modules/workspaces/onboarding-progress";
import { WorkspacesController } from "./modules/workspaces/workspaces.controller";
import { RetentionBrandController } from "./modules/retention/retention-brand.controller";

test("Phase 13: Brand Launchpad computeOnboardingProgress tracks all 6 commercial SaaS milestones accurately", () => {
  const empty = computeOnboardingProgress({
    productsCount: 0,
    couriersCount: 0,
    messagingReady: false,
    brandingConfigured: false,
    loyaltyConfigured: false,
    ordersCount: 0,
    storeSlug: "new-brand",
  });
  assert.equal(empty.completedCount, 0);
  assert.equal(empty.totalCount, 6);
  assert.equal(empty.percentComplete, 0);
  assert.equal(empty.isComplete, false);
  assert.equal(empty.storefrontPath, "/store/new-brand");

  const partial = computeOnboardingProgress({
    productsCount: 4,
    couriersCount: 2,
    messagingReady: true,
    brandingConfigured: false,
    loyaltyConfigured: false,
    ordersCount: 0,
    storeSlug: "growth-brand",
  });
  assert.equal(partial.completedCount, 3);
  assert.equal(partial.percentComplete, 50);
  assert.equal(partial.isComplete, false);

  const complete = computeOnboardingProgress({
    productsCount: 10,
    couriersCount: 3,
    messagingReady: true,
    brandingConfigured: true,
    loyaltyConfigured: true,
    ordersCount: 25,
    storeSlug: "live-brand",
  });
  assert.equal(complete.completedCount, 6);
  assert.equal(complete.percentComplete, 100);
  assert.equal(complete.isComplete, true);
});

test("Phase 13: Onboarding progress & Custom Domain Host Resolver mount under /api/v1 with strict access metadata", () => {
  assert.equal(Reflect.getMetadata(PATH_METADATA, WorkspacesController), "api/v1");
  assert.deepEqual(
    Reflect.getMetadata(PERMISSIONS_METADATA_KEY, WorkspacesController.prototype.getOnboardingProgress),
    ["dashboard:read"],
  );

  assert.equal(Reflect.getMetadata(PATH_METADATA, RetentionBrandController), "api/v1");
  assert.equal(
    Reflect.getMetadata(IS_PUBLIC_ROUTE_KEY, RetentionBrandController.prototype.resolveCustomDomainHost),
    true,
  );
});
