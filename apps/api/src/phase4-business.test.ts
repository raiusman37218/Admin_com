import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { PERMISSIONS_METADATA_KEY } from "./common/decorators/permissions.decorator";
import {
  isRefundCompletedStatus,
  isReturnRestockedStatus,
  OrdersController,
  RETURN_TRANSITIONS,
} from "./modules/orders/orders.controller";
import { computeCustomerMetrics } from "./modules/orders/crm-ops.controller";
import { Phase3AnalyticsAndFinanceController } from "./modules/analytics/phase3-analytics.controller";
import { customers, orders } from "./db/schema";

test("Return state machine unifies legacy Order operations and dedicated RMA statuses", () => {
  // RMA statuses created by CrmAndOpsController must transition cleanly when edited via OrdersController
  assert.equal(RETURN_TRANSITIONS["Requested"]?.includes("Inspected"), true);
  assert.equal(RETURN_TRANSITIONS["Requested"]?.includes("Restocked & Inspected"), true);
  assert.equal(RETURN_TRANSITIONS["Restocked & Inspected"]?.includes("Refunded"), true);
  assert.equal(RETURN_TRANSITIONS["Restocked & Inspected"]?.includes("Refund processed"), true);
  assert.equal(RETURN_TRANSITIONS["Inspected"]?.includes("Exchange Created"), true);
  assert.equal(RETURN_TRANSITIONS["Refunded"]?.includes("Closed"), true);

  assert.equal(isRefundCompletedStatus("Refund processed"), true);
  assert.equal(isRefundCompletedStatus("Refunded"), true);
  assert.equal(isRefundCompletedStatus("Requested"), false);

  assert.equal(isReturnRestockedStatus("Return received"), true);
  assert.equal(isReturnRestockedStatus("Restocked & Inspected"), true);
  assert.equal(isReturnRestockedStatus("Inspected"), false);
});

test("computeCustomerMetrics recognizes courier-normalized delivery/return statuses and supports configurable VIP thresholds", () => {
  const mockCustomer = {
    id: "cust-1",
    workspaceId: "ws-1",
    storeId: "st-1",
    fullName: "Amina Khan",
    email: "amina@example.com",
    phone: "03001234567",
    city: "Lahore",
    countryCode: "PK",
    marketingOptIn: false,
    tags: [],
    notes: "",
    ordersCount: 0,
    lifetimeValueMinor: 0,
    storeCreditBalanceMinor: 0,
    loyaltyPointsBalance: 0,
    currencyCode: "PKR",
    externalCustomerId: null,
    riskScore: 0,
    isBlocked: false,
    segmentOverride: null,
    lastContactedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as typeof customers.$inferSelect;

  const mockOrders = [
    {
      id: "ord-1",
      orderStatus: "shipped",
      courierNormalizedStatus: "delivered",
      paymentMethod: "COD",
      codDueMinor: 1500000,
      totalMinor: 1500000, // 15,000 PKR
      createdAt: new Date(),
    },
    {
      id: "ord-2",
      orderStatus: "shipped",
      courierNormalizedStatus: "returned",
      paymentMethod: "COD",
      codDueMinor: 500000,
      totalMinor: 500000, // 5,000 PKR
      createdAt: new Date(),
    },
  ] as (typeof orders.$inferSelect)[];

  // Default PKR threshold (25,000 PKR or 3 orders) -> 20,000 PKR with 2 orders is Returning, not VIP
  const defaultMetrics = computeCustomerMetrics(mockCustomer, mockOrders, "PKR");
  assert.equal(defaultMetrics.ordersCount, 2);
  assert.equal(defaultMetrics.deliveredCount, 1);
  assert.equal(defaultMetrics.rtoOrReturnedCount, 1);
  assert.equal(defaultMetrics.codReliabilityPct, 50);
  assert.equal(defaultMetrics.computedSegments.includes("VIP"), false);
  assert.equal(defaultMetrics.computedSegments.includes("Returning"), true);
  assert.equal(defaultMetrics.computedSegments.includes("At-Risk COD"), true);

  // Custom lower VIP threshold (15,000 PKR) -> customer qualifies as VIP
  const customMetrics = computeCustomerMetrics(mockCustomer, mockOrders, "PKR", {
    vipLtvMinor: 1500000,
  });
  assert.equal(customMetrics.computedSegments.includes("VIP"), true);
});

test("reconcileSettlementBatch requires finance:reconcile permission", () => {
  const perms = Reflect.getMetadata(
    PERMISSIONS_METADATA_KEY,
    Phase3AnalyticsAndFinanceController.prototype.reconcileSettlementBatch,
  );
  assert.deepEqual(perms, ["finance:reconcile"]);
});

test("OrdersController.deleteSavedView enforces creator ownership or settings:manage permission", async () => {
  let deletedCount = 0;
  const fakeDb = {
    withTenant: async (_wsId: string, fn: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => [{ id: "view-1", workspaceId: "ws-1", userId: "owner-user-1" }],
            }),
          }),
        }),
        delete: () => ({
          where: async () => {
            deletedCount += 1;
          },
        }),
      };
      return fn(tx);
    },
  };

  const controller = new OrdersController(fakeDb as never, {} as never, {} as never, {} as never);

  // Another staff user without settings:manage cannot delete owner-user-1's view
  await assert.rejects(
    () =>
      controller.deleteSavedView(
        {
          workspaceId: "ws-1",
          userId: "staff-user-2",
          roleSlug: "staff",
          permissions: ["orders:read", "orders:write"],
          isPlatformSuperAdmin: false,
        } as never,
        "view-1",
      ),
    /only delete your own saved views/i,
  );
  assert.equal(deletedCount, 0);

  // The creator can delete their own saved view
  const res = await controller.deleteSavedView(
    {
      workspaceId: "ws-1",
      userId: "owner-user-1",
      roleSlug: "staff",
      permissions: ["orders:read"],
      isPlatformSuperAdmin: false,
    } as never,
    "view-1",
  );
  assert.equal(res.deleted, true);
  assert.equal(deletedCount, 1);
});
