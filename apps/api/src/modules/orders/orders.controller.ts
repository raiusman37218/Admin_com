import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from "@nestjs/common";
import { and, desc, eq, gte, ilike, inArray, isNull, lte, sql } from "drizzle-orm";
import { FastifyReply } from "fastify";
import { z } from "zod";
import {
  buildCsv,
  canEditOrderItems,
  canHardDeleteOrder,
  canTransitionOrderStatus,
  fromMinorUnits,
  hasPermission,
  isCancelledOrderStatus,
  isDeliveredOrderStatus,
  isReturnedOrderStatus,
  isShippedOrBeyond,
  normalizeCourierStatusText,
  normalizeOrderStatus,
  parseCsv,
  toMinorUnits,
} from "@commerce-os/shared";
import { DatabaseService } from "../../db";
import {
  auditLogs,
  customers,
  financeAccounts,
  financeTransactions,
  inventoryLevels,
  inventoryLocations,
  inventoryMovements,
  newsletterSubscribers,
  orderFulfillments,
  orderItems,
  orderReturns,
  orders,
  products,
  productVariants,
  savedViews,
  stores,
  users,
} from "../../db/schema";
import { AuditService } from "../../common/audit.service";
import { QueuesService } from "../../common/queues.service";
import { RedisService } from "../../common/redis.service";
import { CurrentTenant, TenantContext } from "../../common/decorators/current-tenant.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { assertStoreAllowed, buildStoreScopeCondition } from "../../common/tenant-scope";
import { computeCustomerMetrics, orderBelongsToCustomer } from "./crm-ops.controller";
import { CodRiskShieldService } from "./cod-risk-shield.service";

export const RETURN_TRANSITIONS: Record<string, string[]> = {
  "No return": ["No return", "Return requested", "Requested", "Exchange requested", "Refund requested"],
  "Return requested": ["Return requested", "Requested", "Return approved", "Return received", "Inspected", "Restocked & Inspected", "Refunded", "Exchange Created", "Closed"],
  Requested: ["Requested", "Return requested", "Return approved", "Return received", "Inspected", "Restocked & Inspected", "Refund requested", "Refund approved", "Refund processed", "Refunded", "Exchange requested", "Exchange approved", "Exchange Created", "Closed"],
  "Return approved": ["Return approved", "Return received", "Inspected", "Restocked & Inspected", "Closed"],
  "Return received": ["Return received", "Inspected", "Restocked & Inspected", "Exchange requested", "Exchange Created", "Refund requested", "Refund processed", "Refunded", "Closed"],
  Inspected: ["Inspected", "Restocked & Inspected", "Refund requested", "Refund approved", "Refund processed", "Refunded", "Exchange requested", "Exchange approved", "Exchange Created", "Closed"],
  "Restocked & Inspected": ["Restocked & Inspected", "Inspected", "Refund requested", "Refund approved", "Refund processed", "Refunded", "Exchange requested", "Exchange approved", "Exchange Created", "Closed"],
  "Exchange requested": ["Exchange requested", "Exchange approved", "Exchange Created", "Closed"],
  "Exchange approved": ["Exchange approved", "Exchange Created", "Closed"],
  "Exchange Created": ["Exchange Created", "Exchange approved", "Closed"],
  "Refund requested": ["Refund requested", "Refund approved", "Refund processed", "Refunded", "Closed"],
  "Refund approved": ["Refund approved", "Refund processed", "Refunded", "Closed"],
  "Refund processed": ["Refund processed", "Refunded", "Closed"],
  Refunded: ["Refunded", "Refund processed", "Closed"],
  Closed: ["Closed"],
};

export function isRefundCompletedStatus(status?: string | null): boolean {
  const s = String(status || "").trim().toLowerCase();
  return s === "refund processed" || s === "refunded";
}

export function isReturnRestockedStatus(status?: string | null): boolean {
  const s = String(status || "").trim().toLowerCase();
  return s === "return received" || s === "restocked & inspected";
}

const OrderItemInputSchema = z.object({
  productId: z.string().uuid().optional().nullable(),
  product_id: z.string().uuid().optional().nullable(),
  variantId: z.string().uuid().optional().nullable(),
  variant_id: z.string().uuid().optional().nullable(),
  name: z.string().trim().max(200).optional(),
  title: z.string().trim().max(200).optional(),
  sku: z.string().max(100).optional().default(""),
  variantLabel: z.string().max(120).optional().default(""),
  variant: z.string().max(120).optional().default(""),
  size: z.string().max(60).optional().default(""),
  color: z.string().max(60).optional().default(""),
  quantity: z.coerce.number().int().min(1).max(1000).optional(),
  qty: z.coerce.number().int().min(1).max(1000).optional(),
  price: z.coerce.number().min(0).optional(),
  unitPrice: z.coerce.number().min(0).optional(),
});

const CreateOrderSchema = z.object({
  storeId: z.string().uuid().optional(),
  orderRef: z.string().trim().max(80).optional(),
  idempotencyKey: z.string().trim().max(120).optional(),
  sourcePlatform: z.enum(["native", "manual", "custom_headless", "shopify", "woocommerce"]).optional(),
  source: z.string().max(60).optional(),
  status: z.string().max(60).optional(),
  orderStatus: z.string().max(60).optional(),
  customer: z
    .object({
      name: z.string().trim().min(1).max(150),
      email: z.string().trim().email().optional().or(z.literal("")),
      phone: z.string().trim().max(40).optional().default(""),
      address: z.string().trim().min(1).max(500),
      city: z.string().trim().min(1).max(120),
      countryCode: z.string().trim().min(2).max(3).optional().default("US"),
    })
    .optional(),
  items: z.array(OrderItemInputSchema).min(1),
  shippingFee: z.coerce.number().min(0).optional(),
  deliveryCharges: z.coerce.number().min(0).optional(),
  discount: z.coerce.number().min(0).optional().default(0),
  advancePaid: z.coerce.number().min(0).optional(),
  amountPayableInAdvance: z.coerce.number().min(0).optional(),
  paymentMethod: z.string().max(60).optional(),
  paymentOption: z.string().max(60).optional(),
  paymentStatus: z.string().max(60).optional(),
  paymentReference: z.string().max(120).optional(),
  paymentAccountId: z.string().uuid().optional().nullable(),
  deliveryMethod: z.string().max(60).optional(),
  pickupAddressCode: z.string().max(80).optional(),
  pickupCity: z.string().max(100).optional(),
  pickupAddress: z.string().max(300).optional(),
  returnAddressCode: z.string().max(80).optional(),
  returnCity: z.string().max(100).optional(),
  returnAddress: z.string().max(300).optional(),
  allowOverselling: z.boolean().optional().default(false),
  notes: z.string().max(2000).optional().default(""),
  tags: z.array(z.string().max(40)).optional().default([]),
});

const CustomerCreateSchema = z.object({
  storeId: z.string().uuid().optional(),
  fullName: z.string().trim().min(1).max(150),
  email: z.string().trim().email().optional().or(z.literal("")),
  phone: z.string().trim().max(40).optional().default(""),
  city: z.string().trim().max(120).optional().default(""),
  countryCode: z.string().trim().min(2).max(3).optional().default("US"),
  marketingOptIn: z.boolean().optional().default(false),
  tags: z.array(z.string().max(40)).optional().default([]),
  notes: z.string().max(2000).optional().default(""),
  riskScore: z.number().int().min(0).max(100).optional(),
  isBlocked: z.boolean().optional(),
  segmentOverride: z.string().trim().max(80).nullable().optional(),
});

const CustomerUpdateSchema = CustomerCreateSchema.partial();

type TxDb = Parameters<Parameters<DatabaseService["withTenant"]>[1]>[0];

function isVerifiedPaymentStatus(status?: string | null): boolean {
  const s = String(status || "").trim().toLowerCase();
  return s === "paid" || s === "payment verified" || s === "verified";
}

function isCodPaymentMethod(method?: string | null, codDueMinor = 0): boolean {
  const m = String(method || "cod").toLowerCase();
  return codDueMinor > 0 || m.includes("cod");
}

@Controller("api/v1")
export class OrdersController {
  constructor(
    private readonly dbService: DatabaseService,
    private readonly audit: AuditService,
    private readonly redis: RedisService,
    private readonly queues: QueuesService,
    @Optional() private readonly codShield?: CodRiskShieldService,
  ) {}

  private async resolveStore(tx: TxDb, tenant: TenantContext, requestedStoreId?: string) {
    const candidateId = requestedStoreId || tenant.storeId;
    if (candidateId) {
      assertStoreAllowed(tenant, candidateId);
      const [store] = await tx
        .select()
        .from(stores)
        .where(and(eq(stores.id, candidateId), eq(stores.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!store) throw new BadRequestException("Requested store not found in workspace.");
      return store;
    }

    if (tenant.allowedStoreIds !== null) {
      if (!tenant.allowedStoreIds.length) {
        throw new ForbiddenException("You do not have access to any active store.");
      }
      const [store] = await tx
        .select()
        .from(stores)
        .where(and(eq(stores.workspaceId, tenant.workspaceId), inArray(stores.id, tenant.allowedStoreIds)))
        .limit(1);
      if (!store) throw new BadRequestException("No accessible active store found in workspace.");
      return store;
    }

    const [store] = await tx
      .select()
      .from(stores)
      .where(eq(stores.workspaceId, tenant.workspaceId))
      .limit(1);
    if (!store) throw new BadRequestException("Active store required.");
    return store;
  }

  private async resolveDefaultLocation(tx: TxDb, workspaceId: string, storeId: string) {
    let [loc] = await tx
      .select()
      .from(inventoryLocations)
      .where(and(eq(inventoryLocations.storeId, storeId), eq(inventoryLocations.isDefault, true)))
      .limit(1);
    if (!loc) {
      [loc] = await tx
        .insert(inventoryLocations)
        .values({ workspaceId, storeId, name: "Default Warehouse", code: "MAIN", isDefault: true })
        .returning();
    }
    return loc;
  }

  private serializeOrder(
    o: typeof orders.$inferSelect,
    items: (typeof orderItems.$inferSelect)[],
    ret?: typeof orderReturns.$inferSelect | null,
  ) {
    const cur = o.currencyCode;
    const snap = o.shippingSnapshot || {};
    const paySnap = (o.paymentSnapshot || {}) as Record<string, unknown>;
    const lineItems = items.map((i) => ({
      id: i.id,
      product_id: i.productId,
      productId: i.productId,
      variant_id: i.variantId,
      variantId: i.variantId,
      name: i.title,
      title: i.title,
      sku: i.sku,
      variant: i.variantLabel,
      variantLabel: i.variantLabel,
      quantity: i.quantity,
      qty_reserved: i.qtyReserved,
      qty_fulfilled: i.qtyFulfilled,
      qty_returned: i.qtyReturned,
      qty_cancelled: i.qtyCancelled,
      price: fromMinorUnits(i.unitPriceMinor, cur),
      cost: fromMinorUnits(i.unitCostMinor, cur),
      total: fromMinorUnits(i.lineTotalMinor, cur),
    }));

    return {
      id: o.id,
      storeId: o.storeId,
      version: o.version,
      order_number: o.orderNumber,
      sourcePlatform: o.sourcePlatform,
      currencyCode: cur,
      status: o.orderStatus,
      cod_confirmation_status: o.codConfirmationStatus,
      courier_status: o.courierRawStatus || o.orderStatus,
      courier_normalized_status: o.courierNormalizedStatus,
      courier_tracking_number: o.courierTrackingNumber,
      tracking_number: o.courierTrackingNumber,
      courier: o.courierProvider || String(paySnap.deliveryMethod || "Manual"),
      delivery_method: String(paySnap.deliveryMethod || o.courierProvider || "Manual"),
      pickup_address_code: String(paySnap.pickupAddressCode || ""),
      pickup_city: String(paySnap.pickupCity || ""),
      pickup_address: String(paySnap.pickupAddress || ""),
      return_address_code: String(paySnap.returnAddressCode || ""),
      return_city: String(paySnap.returnCity || ""),
      return_address: String(paySnap.returnAddress || ""),
      payment_method: o.paymentMethod,
      payment_status: o.paymentStatus,
      payment_proof_status: o.paymentProofStatus,
      payment_reference: o.paymentReference || "",
      payment_account_id: String(paySnap.paymentAccountId || ""),
      fulfillment_status: o.fulfillmentStatus,
      subtotal_pkr: fromMinorUnits(o.subtotalMinor, cur),
      delivery_charges_pkr: fromMinorUnits(o.shippingMinor, cur),
      discount_pkr: fromMinorUnits(o.discountMinor, cur),
      total_pkr: fromMinorUnits(o.totalMinor, cur),
      total_order_value_pkr: fromMinorUnits(o.totalMinor, cur),
      amount_payable_in_advance_pkr: fromMinorUnits(o.advancePaidMinor, cur),
      amount_payable_on_delivery_pkr: fromMinorUnits(o.codDueMinor, cur),
      shipping_full_name: snap.fullName || "",
      shipping_phone: snap.phone || "",
      customer_email: snap.email || "",
      shipping_address: snap.line1 || "",
      shipping_city: snap.city || "",
      tags: o.tags,
      notes: o.internalNotes,
      internal_notes: o.internalNotes,
      delivered_at: o.deliveredAt,
      returned_at: o.returnedAt,
      cancelled_at: o.cancelledAt,
      cancel_reason: o.cancelReason,
      archived_at: o.archivedAt,
      created_at: o.createdAt,
      items: lineItems,
      order_items: lineItems,
      jevCodShield: (paySnap.jevCodShield as Record<string, unknown> | undefined) || null,
      operation: ret
        ? {
            returnStatus: ret.returnStatus,
            returnReason: ret.returnReason,
            returnResolution: ret.returnResolution,
            refundAmount: fromMinorUnits(ret.refundAmountMinor, cur),
            refundMethod: ret.refundMethod || "",
            restockedAt: ret.restockedAt,
            updatedAt: ret.updatedAt,
          }
        : null,
    };
  }

  /**
   * Releases any active stock reservations on an order (used on cancellation or pre-edit rebalance),
   * restores unreturned fulfilled stock if cancelling an undelivered booked order, and voids unrefunded advances.
   */
  private async releaseOrderReservations(
    tx: TxDb,
    tenant: TenantContext,
    order: typeof orders.$inferSelect,
    items: (typeof orderItems.$inferSelect)[],
    reason: string,
    markCancelled = false,
  ) {
    const loc = await this.resolveDefaultLocation(tx, tenant.workspaceId, order.storeId);
    const affectedItems = items
      .filter((it) => it.variantId && (it.qtyReserved > 0 || (markCancelled && it.qtyFulfilled > it.qtyReturned)))
      .sort((a, b) => String(a.variantId).localeCompare(String(b.variantId)));

    let releasedCount = 0;
    for (const it of affectedItems) {
      const locked = await tx.execute(
        sql`SELECT id, on_hand, reserved FROM inventory_levels WHERE variant_id = ${it.variantId} AND location_id = ${loc.id} FOR UPDATE`,
      );
      const lv = locked[0] as { id: string; on_hand: number; reserved: number } | undefined;
      if (lv) {
        const beforeOnHand = Number(lv.on_hand);
        const beforeReserved = Number(lv.reserved);
        const releaseQty = Math.min(beforeReserved, it.qtyReserved);
        const nextReserved = Math.max(0, beforeReserved - releaseQty);
        const restoreOnHand = markCancelled ? Math.max(0, it.qtyFulfilled - it.qtyReturned) : 0;
        const nextOnHand = beforeOnHand + restoreOnHand;

        await tx
          .update(inventoryLevels)
          .set({ onHand: nextOnHand, reserved: nextReserved, updatedAt: new Date() })
          .where(eq(inventoryLevels.id, lv.id));

        const totalRestored = releaseQty + restoreOnHand;
        if (totalRestored > 0) {
          releasedCount += totalRestored;
          await tx.insert(inventoryMovements).values({
            workspaceId: tenant.workspaceId,
            storeId: order.storeId,
            productId: it.productId,
            variantId: it.variantId,
            locationId: loc.id,
            quantityChange: totalRestored,
            stockBefore: Math.max(0, beforeOnHand - beforeReserved),
            stockAfter: Math.max(0, nextOnHand - nextReserved),
            reason,
            referenceType: "order_release",
            referenceId: order.id,
            actorId: tenant.userId,
          });
        }
      }
      await tx
        .update(orderItems)
        .set({
          qtyReserved: 0,
          ...(markCancelled ? { qtyFulfilled: it.qtyReturned, qtyCancelled: it.quantity } : {}),
        })
        .where(eq(orderItems.id, it.id));
    }

    if (markCancelled) {
      const now = new Date();
      await tx
        .update(financeTransactions)
        .set({ voided: true, voidedAt: now, voidedBy: tenant.userId, updatedAt: now })
        .where(
          and(
            eq(financeTransactions.workspaceId, tenant.workspaceId),
            eq(financeTransactions.orderId, order.id),
            eq(financeTransactions.entryType, "customer_advance"),
            eq(financeTransactions.voided, false),
          ),
        );
    }

    return releasedCount;
  }

  /**
   * Atomically reserves stock for any unreserved order line items (used when promoting draft orders
   * via PATCH /orders/:id, POST /orders/bulk, or CSV import).
   */
  private async reserveUnreservedOrderItems(
    tx: TxDb,
    tenant: TenantContext,
    order: typeof orders.$inferSelect,
    items: (typeof orderItems.$inferSelect)[],
    allowOverselling = false,
  ) {
    const defaultLoc = await this.resolveDefaultLocation(tx, tenant.workspaceId, order.storeId);
    const unreserved = items
      .filter((it) => it.variantId && it.qtyReserved + it.qtyFulfilled < it.quantity)
      .sort((a, b) => String(a.variantId).localeCompare(String(b.variantId)));

    for (const it of unreserved) {
      const needed = it.quantity - it.qtyReserved - it.qtyFulfilled;
      if (needed <= 0) continue;
      const locked = await tx.execute(
        sql`SELECT id, on_hand, reserved FROM inventory_levels WHERE variant_id = ${it.variantId} AND location_id = ${defaultLoc.id} FOR UPDATE`,
      );
      const lv = locked[0] as { id: string; on_hand: number; reserved: number } | undefined;
      if (lv) {
        const onHand = Number(lv.on_hand);
        const currentReserved = Number(lv.reserved);
        const avail = onHand - currentReserved;
        if (avail < needed && !allowOverselling) {
          throw new ConflictException(
            `Insufficient stock for "${it.title}": requested ${needed}, available ${Math.max(0, avail)}.`,
          );
        }
        const nextReserved = currentReserved + needed;
        await tx
          .update(inventoryLevels)
          .set({ reserved: nextReserved, updatedAt: new Date() })
          .where(eq(inventoryLevels.id, lv.id));
        await tx.insert(inventoryMovements).values({
          workspaceId: tenant.workspaceId,
          storeId: order.storeId,
          productId: it.productId,
          variantId: it.variantId,
          locationId: defaultLoc.id,
          quantityChange: -needed,
          stockBefore: Math.max(0, avail),
          stockAfter: Math.max(0, onHand - nextReserved),
          reason: `Reserved for Order ${order.orderNumber}`,
          referenceType: "order_reservation",
          referenceId: order.id,
          actorId: tenant.userId,
        });
        await tx
          .update(orderItems)
          .set({ qtyReserved: it.qtyReserved + needed })
          .where(eq(orderItems.id, it.id));
      }
    }
  }

  /**
   * Idempotently fulfills order items when transitioning to shipped/delivered:
   * decrements `on_hand` and clears `reserved` without double-deduction.
   */
  private async fulfillOrderStock(
    tx: TxDb,
    tenant: TenantContext,
    order: typeof orders.$inferSelect,
    items: (typeof orderItems.$inferSelect)[],
  ) {
    const loc = await this.resolveDefaultLocation(tx, tenant.workspaceId, order.storeId);
    const pendingItems = items
      .filter((it) => it.variantId && it.qtyFulfilled < it.quantity)
      .sort((a, b) => String(a.variantId).localeCompare(String(b.variantId)));

    for (const it of pendingItems) {
      const toFulfill = it.quantity - it.qtyFulfilled;
      const locked = await tx.execute(
        sql`SELECT id, on_hand, reserved FROM inventory_levels WHERE variant_id = ${it.variantId} AND location_id = ${loc.id} FOR UPDATE`,
      );
      const lv = locked[0] as { id: string; on_hand: number; reserved: number } | undefined;
      if (lv) {
        const beforeOnHand = Number(lv.on_hand);
        const afterOnHand = Math.max(0, beforeOnHand - toFulfill);
        const releaseReserved = Math.min(Number(lv.reserved), it.qtyReserved);
        const afterReserved = Math.max(0, Number(lv.reserved) - releaseReserved);

        await tx
          .update(inventoryLevels)
          .set({ onHand: afterOnHand, reserved: afterReserved, updatedAt: new Date() })
          .where(eq(inventoryLevels.id, lv.id));

        await tx.insert(inventoryMovements).values({
          workspaceId: tenant.workspaceId,
          storeId: order.storeId,
          productId: it.productId,
          variantId: it.variantId,
          locationId: loc.id,
          quantityChange: -toFulfill,
          stockBefore: beforeOnHand,
          stockAfter: afterOnHand,
          reason: `Fulfilled Order ${order.orderNumber}`,
          referenceType: "order_fulfillment",
          referenceId: order.id,
          actorId: tenant.userId,
        });
      }

      await tx
        .update(orderItems)
        .set({ qtyFulfilled: it.quantity, qtyReserved: 0 })
        .where(eq(orderItems.id, it.id));
    }
  }

  // --- DASHBOARD METRICS (Fixes BUG-01 stacked decorator & BUG-05 store scope) ---

  @Get("dashboard/metrics")
  @RequirePermissions("dashboard:read")
  async dashboardMetricsGet(@CurrentTenant() tenant: TenantContext) {
    return this.computeDashboardMetrics(tenant);
  }

  @Post("dashboard/metrics")
  @RequirePermissions("dashboard:read")
  async dashboardMetricsPost(@CurrentTenant() tenant: TenantContext) {
    return this.computeDashboardMetrics(tenant);
  }

  private async computeDashboardMetrics(tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const orderScope = buildStoreScopeCondition(orders.workspaceId, orders.storeId, tenant);
      const prodScope = buildStoreScopeCondition(products.workspaceId, products.storeId, tenant);
      const levelScope = buildStoreScopeCondition(inventoryLevels.workspaceId, inventoryLevels.storeId, tenant);
      const custScope = buildStoreScopeCondition(customers.workspaceId, customers.storeId, tenant);

      const [orderRows, prodRows, levelRows, custRows] = await Promise.all([
        tx.select().from(orders).where(and(orderScope, isNull(orders.archivedAt))),
        tx.select({ id: products.id }).from(products).where(prodScope),
        tx.select().from(inventoryLevels).where(levelScope),
        tx.select({ id: customers.id }).from(customers).where(custScope),
      ]);

      const deliveredOrders = orderRows.filter((o) =>
        isDeliveredOrderStatus(o.orderStatus, o.courierNormalizedStatus),
      );
      const totalSalesMinor = deliveredOrders.reduce((s, o) => s + o.totalMinor, 0);
      const lowStock = levelRows.filter((lv) => Math.max(0, lv.onHand - lv.reserved) <= lv.lowStockThreshold).length;

      return {
        success: true,
        currencyCode: tenant.storeCurrency,
        metrics: {
          totalSales: fromMinorUnits(totalSalesMinor, tenant.storeCurrency),
          totalSalesMinor,
          orders: orderRows.length,
          deliveredOrders: deliveredOrders.length,
          customers: custRows.length,
          products: prodRows.length,
          lowStock,
        },
      };
    });
  }

  // --- AUTHENTICATED ORDERS LIST & DETAIL ---

  @Get("orders")
  @RequirePermissions("orders:read")
  async listOrders(
    @CurrentTenant() tenant: TenantContext,
    @Query("page") pageQ?: string,
    @Query("pageSize") pageSizeQ?: string,
    @Query("search") searchQ?: string,
    @Query("status") statusQ?: string,
    @Query("paymentStatus") paymentStatusQ?: string,
    @Query("source") sourceQ?: string,
    @Query("from") fromQ?: string,
    @Query("to") toQ?: string,
    @Query("includeArchived") includeArchivedQ?: string,
  ) {
    const page = Math.max(1, Number.parseInt(pageQ || "1", 10) || 1);
    const pageSize = Math.min(250, Math.max(1, Number.parseInt(pageSizeQ || "25", 10) || 25));
    const offset = (page - 1) * pageSize;
    const search = String(searchQ || "").trim().toLowerCase();
    const statusFilter = String(statusQ || "").trim().toLowerCase();
    const paymentFilter = String(paymentStatusQ || "").trim().toLowerCase();
    const sourceFilter = String(sourceQ || "").trim().toLowerCase();
    const includeArchived = includeArchivedQ === "true" || includeArchivedQ === "1";

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const storeScope = buildStoreScopeCondition(orders.workspaceId, orders.storeId, tenant);
      const fromDate = fromQ ? new Date(fromQ) : null;
      const toDate = toQ ? new Date(`${toQ.slice(0, 10)}T23:59:59.999Z`) : null;
      const searchPattern = search ? `%${search}%` : "";

      const sqlConditions = [
        storeScope,
        ...(!includeArchived ? [isNull(orders.archivedAt)] : []),
        ...(paymentFilter && paymentFilter !== "all" ? [ilike(orders.paymentStatus, `%${paymentFilter}%`)] : []),
        ...(sourceFilter && sourceFilter !== "all" ? [ilike(orders.sourcePlatform, sourceFilter)] : []),
        ...(fromDate && !Number.isNaN(fromDate.getTime()) ? [gte(orders.createdAt, fromDate)] : []),
        ...(toDate && !Number.isNaN(toDate.getTime()) ? [lte(orders.createdAt, toDate)] : []),
        ...(search
          ? [
              sql`(
                ${orders.orderNumber} ILIKE ${searchPattern}
                OR COALESCE(${orders.courierTrackingNumber}, '') ILIKE ${searchPattern}
                OR COALESCE(${orders.shippingSnapshot}->>'fullName', '') ILIKE ${searchPattern}
                OR COALESCE(${orders.shippingSnapshot}->>'phone', '') ILIKE ${searchPattern}
                OR COALESCE(${orders.shippingSnapshot}->>'email', '') ILIKE ${searchPattern}
                OR COALESCE(${orders.shippingSnapshot}->>'city', '') ILIKE ${searchPattern}
              )`,
            ]
          : []),
      ];

      const allRows = await tx
        .select()
        .from(orders)
        .where(and(...sqlConditions))
        .orderBy(desc(orders.createdAt));

      const filtered =
        statusFilter && statusFilter !== "all"
          ? allRows.filter((o) => {
              const norm = normalizeOrderStatus(o.orderStatus);
              return norm === normalizeOrderStatus(statusFilter) || o.orderStatus.toLowerCase() === statusFilter;
            })
          : allRows;

      const total = filtered.length;
      const pageRows = filtered.slice(offset, offset + pageSize);
      const ids = pageRows.map((o) => o.id);

      const [itemsRows, returnRows] = ids.length
        ? await Promise.all([
            tx.select().from(orderItems).where(inArray(orderItems.orderId, ids)),
            tx.select().from(orderReturns).where(inArray(orderReturns.orderId, ids)),
          ])
        : [[], []];

      const itemsByOrder = new Map<string, typeof itemsRows>();
      for (const it of itemsRows) {
        itemsByOrder.set(it.orderId, [...(itemsByOrder.get(it.orderId) || []), it]);
      }
      const retByOrder = new Map(returnRows.map((r) => [r.orderId, r]));

      return {
        success: true,
        data: pageRows.map((o) => this.serializeOrder(o, itemsByOrder.get(o.id) || [], retByOrder.get(o.id))),
        pagination: {
          page,
          pageSize,
          total,
          totalPages: total ? Math.ceil(total / pageSize) : 0,
        },
      };
    });
  }

  @Get("orders/:id")
  @RequirePermissions("orders:read")
  async getOrder(@CurrentTenant() tenant: TenantContext, @Param("id") orderId: string) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [order] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!order) throw new BadRequestException("Order not found.");
      assertStoreAllowed(tenant, order.storeId);

      const [items, [ret], fulfillments, timelineRows] = await Promise.all([
        tx.select().from(orderItems).where(eq(orderItems.orderId, order.id)),
        tx.select().from(orderReturns).where(eq(orderReturns.orderId, order.id)).limit(1),
        tx
          .select()
          .from(orderFulfillments)
          .where(eq(orderFulfillments.orderId, order.id))
          .orderBy(desc(orderFulfillments.bookedAt)),
        tx
          .select({
            id: auditLogs.id,
            action: auditLogs.action,
            actorRole: auditLogs.actorRole,
            previousValue: auditLogs.previousValue,
            newValue: auditLogs.newValue,
            note: auditLogs.note,
            createdAt: auditLogs.createdAt,
            actorName: users.name,
          })
          .from(auditLogs)
          .leftJoin(users, eq(auditLogs.actorId, users.id))
          .where(
            and(
              eq(auditLogs.workspaceId, tenant.workspaceId),
              eq(auditLogs.entityType, "order"),
              eq(auditLogs.entityId, order.id),
            ),
          )
          .orderBy(desc(auditLogs.createdAt))
          .limit(50),
      ]);

      return {
        success: true,
        order: this.serializeOrder(order, items, ret),
        fulfillments,
        auditTimeline: timelineRows,
      };
    });
  }

  /**
   * Separate routes for `POST /api/v1/orders` and `POST /api/v1/storefront/orders` (fixes BUG-01).
   */
  @Post("orders")
  @RequirePermissions("orders:write")
  async createOrderPost(@CurrentTenant() tenant: TenantContext, @Body() rawBody: unknown) {
    return this.handleCreateOrder(tenant, rawBody);
  }

  @Post("storefront/orders")
  @RequirePermissions("orders:write")
  async createStorefrontOrderPost(@CurrentTenant() tenant: TenantContext, @Body() rawBody: unknown) {
    return this.handleCreateOrder(tenant, rawBody);
  }

  private async handleCreateOrder(tenant: TenantContext, rawBody: unknown) {
    const input = CreateOrderSchema.parse(rawBody);
    const customerInput = input.customer;
    if (!customerInput) {
      throw new BadRequestException("Customer name, address, and city are required.");
    }

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const store = await this.resolveStore(tx, tenant, input.storeId);

      // Idempotency key check: return existing order instead of duplicating on retry
      if (input.idempotencyKey) {
        const [dup] = await tx
          .select()
          .from(orders)
          .where(and(eq(orders.storeId, store.id), eq(orders.idempotencyKey, input.idempotencyKey)))
          .limit(1);
        if (dup) {
          const dupItems = await tx.select().from(orderItems).where(eq(orderItems.orderId, dup.id));
          const formatted = this.serializeOrder(dup, dupItems, null);
          return { success: true, deduplicated: true, orderRef: dup.orderNumber, order: dup, orderRecord: formatted };
        }
      }

      const cur = store.currencyCode;
      const normalizedItems = input.items.map((it) => ({
        productId: it.productId || it.product_id || null,
        variantId: it.variantId || it.variant_id || null,
        name: String(it.name || it.title || "Item").trim(),
        sku: it.sku || "",
        variantLabel:
          it.variantLabel || it.variant || [it.color, it.size].filter(Boolean).join(" / ") || "",
        quantity: Number(it.quantity ?? it.qty ?? 1),
        price: Number(it.price ?? it.unitPrice ?? 0),
      }));

      const subtotalMinor = normalizedItems.reduce(
        (s, item) => s + toMinorUnits(item.price, cur) * item.quantity,
        0,
      );
      const shippingMinor = toMinorUnits(Number(input.shippingFee ?? input.deliveryCharges ?? 0), cur);
      const discountMinor = toMinorUnits(Number(input.discount || 0), cur);
      const totalMinor = Math.max(0, subtotalMinor + shippingMinor - discountMinor);
      const advancePaidMinor = Math.min(
        totalMinor,
        toMinorUnits(Number(input.advancePaid ?? input.amountPayableInAdvance ?? 0), cur),
      );
      const codDueMinor = Math.max(0, totalMinor - advancePaidMinor);

      const initialStatus = normalizeOrderStatus(input.orderStatus || input.status || "confirmed");
      const paymentMethod = input.paymentMethod || input.paymentOption || (codDueMinor > 0 ? "cod" : "prepaid");
      const paymentStatus =
        input.paymentStatus ||
        (advancePaidMinor >= totalMinor && totalMinor > 0
          ? "Paid"
          : advancePaidMinor > 0
            ? "Advance Pending Verification"
            : "COD pending");

      // Upsert first-class customer
      let customerId: string | null = null;
      const cleanEmail = customerInput.email ? customerInput.email.toLowerCase() : null;
      const cleanPhone = customerInput.phone || null;

      const existingCustomers = cleanEmail
        ? await tx
            .select()
            .from(customers)
            .where(and(eq(customers.storeId, store.id), eq(customers.email, cleanEmail)))
            .limit(1)
        : cleanPhone
          ? await tx
              .select()
              .from(customers)
              .where(and(eq(customers.storeId, store.id), eq(customers.phone, cleanPhone)))
              .limit(1)
          : [];

      if (existingCustomers[0]) {
        customerId = existingCustomers[0].id;
        await tx
          .update(customers)
          .set({
            fullName: customerInput.name || existingCustomers[0].fullName,
            city: customerInput.city || existingCustomers[0].city,
            ordersCount: existingCustomers[0].ordersCount + 1,
            lifetimeValueMinor: existingCustomers[0].lifetimeValueMinor + totalMinor,
            updatedAt: new Date(),
          })
          .where(eq(customers.id, customerId));
      } else {
        const [createdCust] = await tx
          .insert(customers)
          .values({
            workspaceId: tenant.workspaceId,
            storeId: store.id,
            fullName: customerInput.name,
            email: cleanEmail,
            phone: cleanPhone,
            city: customerInput.city,
            countryCode: customerInput.countryCode.slice(0, 2).toUpperCase(),
            ordersCount: 1,
            lifetimeValueMinor: totalMinor,
            currencyCode: cur,
          })
          .returning();
        customerId = createdCust.id;
      }

      const cleanRef = String(input.orderRef || "").replace(/^#/, "").trim();
      const orderNumber =
        cleanRef && cleanRef.length >= 3
          ? `${cleanRef}-${Math.floor(100 + Math.random() * 900)}`
          : `ORD-${Date.now().toString(36).toUpperCase().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;

      const isCod = isCodPaymentMethod(paymentMethod, codDueMinor);
      const codConfirmationStatus = isCod
        ? initialStatus === "confirmed" || initialStatus === "processing"
          ? "confirmed"
          : "pending"
        : "not_required";

      const [order] = await tx
        .insert(orders)
        .values({
          workspaceId: tenant.workspaceId,
          storeId: store.id,
          customerId,
          orderNumber,
          idempotencyKey: input.idempotencyKey || null,
          sourcePlatform: input.sourcePlatform || "manual",
          currencyCode: cur,
          subtotalMinor,
          shippingMinor,
          discountMinor,
          totalMinor,
          advancePaidMinor,
          codDueMinor,
          version: 1,
          orderStatus: initialStatus,
          codConfirmationStatus,
          paymentMethod,
          paymentStatus,
          paymentProofStatus: advancePaidMinor > 0 && isVerifiedPaymentStatus(paymentStatus) ? "Payment Verified" : paymentStatus,
          paymentReference: input.paymentReference || null,
          fulfillmentStatus: "unfulfilled",
          advanceVerifiedAt: advancePaidMinor > 0 && isVerifiedPaymentStatus(paymentStatus) ? new Date() : null,
          shippingSnapshot: {
            fullName: customerInput.name,
            email: cleanEmail || undefined,
            phone: cleanPhone || undefined,
            line1: customerInput.address,
            city: customerInput.city,
            countryCode: customerInput.countryCode.slice(0, 2).toUpperCase(),
          },
          paymentSnapshot: {
            ...(input.deliveryMethod ? { deliveryMethod: input.deliveryMethod } : {}),
            ...(input.pickupAddressCode ? { pickupAddressCode: input.pickupAddressCode } : {}),
            ...(input.pickupCity ? { pickupCity: input.pickupCity } : {}),
            ...(input.pickupAddress ? { pickupAddress: input.pickupAddress } : {}),
            ...(input.returnAddressCode ? { returnAddressCode: input.returnAddressCode } : {}),
            ...(input.returnCity ? { returnCity: input.returnCity } : {}),
            ...(input.returnAddress ? { returnAddress: input.returnAddress } : {}),
            ...(input.paymentAccountId ? { paymentAccountId: input.paymentAccountId } : {}),
            ...(input.source ? { channelSource: input.source } : {}),
          },
          tags: input.tags,
          internalNotes: input.notes,
        })
        .returning();

      // Resolve variants & costs first so we can lock inventory rows in deterministic ascending variantId order
      const resolvedItems: Array<
        (typeof normalizedItems)[number] & { resolvedVariantId: string | null; unitCostMinor: number }
      > = [];

      for (const item of normalizedItems) {
        let unitCostMinor = 0;
        let variantId = item.variantId;

        if (item.productId) {
          const [prod] = await tx
            .select()
            .from(products)
            .where(and(eq(products.id, item.productId), eq(products.workspaceId, tenant.workspaceId)))
            .limit(1);
          if (prod) unitCostMinor = prod.costTotalMinor;

          if (!variantId) {
            const [v] = await tx
              .select()
              .from(productVariants)
              .where(eq(productVariants.productId, item.productId))
              .limit(1);
            variantId = v?.id || null;
          }
        }
        if (variantId && unitCostMinor === 0) {
          const [v] = await tx.select().from(productVariants).where(eq(productVariants.id, variantId)).limit(1);
          if (v && v.costMinor > 0) unitCostMinor = v.costMinor;
        }

        resolvedItems.push({ ...item, resolvedVariantId: variantId, unitCostMinor });
      }

      const defaultLoc = await this.resolveDefaultLocation(tx, tenant.workspaceId, store.id);
      const shouldReserve = initialStatus !== "draft" && initialStatus !== "cancelled";

      // Lock & reserve stock in ascending variantId order to prevent deadlocks and overselling (BUG-08)
      const itemsWithVariant = resolvedItems
        .filter((it) => Boolean(it.resolvedVariantId))
        .sort((a, b) => String(a.resolvedVariantId).localeCompare(String(b.resolvedVariantId)));

      const reservedMap = new Map<string, number>();
      if (shouldReserve) {
        for (const item of itemsWithVariant) {
          const variantId = item.resolvedVariantId!;
          const locked = await tx.execute(
            sql`SELECT id, on_hand, reserved FROM inventory_levels WHERE variant_id = ${variantId} AND location_id = ${defaultLoc.id} FOR UPDATE`,
          );
          const lv = locked[0] as { id: string; on_hand: number; reserved: number } | undefined;
          if (lv) {
            const onHand = Number(lv.on_hand);
            const currentReserved = Number(lv.reserved);
            const available = onHand - currentReserved;
            if (available < item.quantity && !input.allowOverselling) {
              throw new ConflictException(
                `Insufficient stock for "${item.name}": requested ${item.quantity}, available ${Math.max(0, available)}.`,
              );
            }
            const nextReserved = currentReserved + item.quantity;
            await tx
              .update(inventoryLevels)
              .set({ reserved: nextReserved, updatedAt: new Date() })
              .where(eq(inventoryLevels.id, lv.id));

            await tx.insert(inventoryMovements).values({
              workspaceId: tenant.workspaceId,
              storeId: store.id,
              productId: item.productId,
              variantId,
              locationId: defaultLoc.id,
              quantityChange: -item.quantity,
              stockBefore: Math.max(0, available),
              stockAfter: Math.max(0, onHand - nextReserved),
              reason: `Reserved for Order ${orderNumber}`,
              referenceType: "order_reservation",
              referenceId: order.id,
              actorId: tenant.userId,
            });
            reservedMap.set(variantId, (reservedMap.get(variantId) || 0) + item.quantity);
          }
        }
      }

      const insertedItems: (typeof orderItems.$inferSelect)[] = [];
      for (const item of resolvedItems) {
        const unitPriceMinor = toMinorUnits(item.price, cur);
        const [inserted] = await tx
          .insert(orderItems)
          .values({
            workspaceId: tenant.workspaceId,
            orderId: order.id,
            productId: item.productId,
            variantId: item.resolvedVariantId,
            title: item.name,
            sku: item.sku,
            variantLabel: item.variantLabel,
            quantity: item.quantity,
            qtyReserved: shouldReserve && item.resolvedVariantId && reservedMap.has(item.resolvedVariantId) ? item.quantity : 0,
            qtyFulfilled: 0,
            qtyReturned: 0,
            qtyCancelled: 0,
            unitPriceMinor,
            unitCostMinor: item.unitCostMinor,
            lineTotalMinor: unitPriceMinor * item.quantity,
          })
          .returning();
        insertedItems.push(inserted);
      }

      // Idempotent advance payment entry into cashbook when verified
      if (advancePaidMinor > 0 && isVerifiedPaymentStatus(paymentStatus)) {
        const [targetAcc] = input.paymentAccountId
          ? await tx
              .select()
              .from(financeAccounts)
              .where(and(eq(financeAccounts.id, input.paymentAccountId), eq(financeAccounts.workspaceId, tenant.workspaceId)))
              .limit(1)
          : await tx
              .select()
              .from(financeAccounts)
              .where(and(eq(financeAccounts.workspaceId, tenant.workspaceId), eq(financeAccounts.isActive, true)))
              .limit(1);

        if (targetAcc) {
          await tx
            .insert(financeTransactions)
            .values({
              workspaceId: tenant.workspaceId,
              storeId: store.id,
              accountId: targetAcc.id,
              entryType: "customer_advance",
              cashDirection: "in",
              title: `Advance received — ${orderNumber}`,
              category: "Customer advance",
              currencyCode: cur,
              amountMinor: advancePaidMinor,
              source: "order_advance",
              orderId: order.id,
              reference: input.paymentReference || "",
              counterparty: customerInput.name,
              createdBy: tenant.userId,
            })
            .onConflictDoNothing();
        }
      }

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: store.id,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "order.created",
          entityType: "order",
          entityId: order.id,
          newValue: { orderNumber, totalMinor, currencyCode: cur, status: initialStatus },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      await this.queues.safeEnqueue(
        this.queues.outboundWebhooks,
        "order.created",
        {
          workspaceId: tenant.workspaceId,
          hookName: "onOrderCreated",
          eventId: `ord-created-${order.id}`,
          payload: { orderId: order.id, orderNumber, total: fromMinorUnits(totalMinor, cur), currency: cur },
        },
        { jobId: `ord-created-${order.id}` },
      );

      if (cleanEmail) {
        await this.queues.safeEnqueue(
          this.queues.notifications,
          "order.confirmation",
          {
            workspaceId: tenant.workspaceId,
            workspaceName: tenant.workspaceName,
            to: cleanEmail,
            orderNumber,
            customerName: customerInput.name,
            totalFormatted: `${cur} ${fromMinorUnits(totalMinor, cur).toLocaleString()}`,
          },
          { jobId: `ord-confirm-${order.id}` },
        );
      }

      await this.redis.publishTenantEvent({
        id: tenant.requestId,
        workspaceId: tenant.workspaceId,
        storeId: store.id,
        type: "order.created",
        payload: { orderId: order.id, orderNumber },
        occurredAt: new Date().toISOString(),
      });

      const formatted = this.serializeOrder(order, insertedItems, null);
      if (isCod && this.codShield) {
        void this.codShield.scanAndPersistOrder(tenant.workspaceId, order.id).catch(() => {});
      }
      return { success: true, orderRef: orderNumber, order, orderRecord: formatted };
    });
  }

  /**
   * Full Order Update (fixes BUG-04 silent discard of items/payment/shipping edits,
   * adds optimistic locking, atomic reservation updates, idempotent fulfillment
   * stock deduction, return restocking, and refund ledger postings).
   */
  @Patch("orders/:id")
  @RequirePermissions("orders:write")
  async updateOrder(
    @CurrentTenant() tenant: TenantContext,
    @Param("id") orderId: string,
    @Body()
    body: {
      expectedVersion?: number;
      status?: string;
      orderStage?: string;
      codConfirmationStatus?: string;
      paymentStatus?: string;
      paymentMethod?: string;
      paymentOption?: string;
      paymentReference?: string;
      paymentAccountId?: string | null;
      amountPayableInAdvance?: number;
      advancePaid?: number;
      deliveryCharges?: number;
      shippingFee?: number;
      discount?: number;
      deliveryMethod?: string;
      pickupAddressCode?: string;
      pickupCity?: string;
      pickupAddress?: string;
      returnAddressCode?: string;
      returnCity?: string;
      returnAddress?: string;
      fulfillmentStatus?: string;
      tracking?: string;
      notes?: string;
      tags?: string[];
      customer?: {
        name?: string;
        phone?: string;
        email?: string;
        address?: string;
        city?: string;
      };
      items?: Array<z.infer<typeof OrderItemInputSchema>>;
      operation?: {
        returnStatus?: string;
        returnReason?: string;
        returnResolution?: string;
        refundAmount?: number;
        refundMethod?: string;
      };
    },
  ) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [existing] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!existing) throw new BadRequestException("Order not found.");
      assertStoreAllowed(tenant, existing.storeId);

      // Optimistic concurrency guard
      if (body.expectedVersion !== undefined && Number(body.expectedVersion) !== existing.version) {
        throw new ConflictException(
          "This order was modified by another user. Please refresh the order before saving.",
        );
      }

      const cur = existing.currencyCode;
      let currentItems = await tx.select().from(orderItems).where(eq(orderItems.orderId, existing.id));

      // 1. Handle line-item edits (only allowed before shipment)
      let subtotalMinor = existing.subtotalMinor;
      if (Array.isArray(body.items) && body.items.length > 0) {
        if (!canEditOrderItems(existing.orderStatus)) {
          throw new BadRequestException(
            `Cannot edit line items once order is in status "${existing.orderStatus}". Use Returns/Exchanges instead.`,
          );
        }

        // Release old reservations first, then validate & re-reserve new quantities atomically
        await this.releaseOrderReservations(
          tx,
          tenant,
          existing,
          currentItems,
          `Order ${existing.orderNumber} item edit rebalance`,
        );

        await tx.delete(orderItems).where(eq(orderItems.orderId, existing.id));
        const defaultLoc = await this.resolveDefaultLocation(tx, tenant.workspaceId, existing.storeId);
        const shouldReserve = !isCancelledOrderStatus(body.orderStage || body.status || existing.orderStatus);

        const nextLineItems: (typeof orderItems.$inferSelect)[] = [];
        subtotalMinor = 0;

        for (const rawItem of body.items) {
          const parsed = OrderItemInputSchema.parse(rawItem);
          const qty = Number(parsed.quantity ?? parsed.qty ?? 1);
          const unitPriceMinor = toMinorUnits(Number(parsed.price ?? parsed.unitPrice ?? 0), cur);
          const productId = parsed.productId || parsed.product_id || null;
          let variantId = parsed.variantId || parsed.variant_id || null;
          let unitCostMinor = 0;

          if (productId) {
            const [prod] = await tx
              .select()
              .from(products)
              .where(and(eq(products.id, productId), eq(products.workspaceId, tenant.workspaceId)))
              .limit(1);
            if (prod) unitCostMinor = prod.costTotalMinor;
            if (!variantId) {
              const [v] = await tx.select().from(productVariants).where(eq(productVariants.productId, productId)).limit(1);
              variantId = v?.id || null;
            }
          }

          let reservedQty = 0;
          if (shouldReserve && variantId) {
            const locked = await tx.execute(
              sql`SELECT id, on_hand, reserved FROM inventory_levels WHERE variant_id = ${variantId} AND location_id = ${defaultLoc.id} FOR UPDATE`,
            );
            const lv = locked[0] as { id: string; on_hand: number; reserved: number } | undefined;
            if (lv) {
              const available = Number(lv.on_hand) - Number(lv.reserved);
              if (available < qty) {
                throw new ConflictException(
                  `Insufficient stock for "${parsed.name || parsed.title || "Item"}": requested ${qty}, available ${Math.max(0, available)}.`,
                );
              }
              await tx
                .update(inventoryLevels)
                .set({ reserved: Number(lv.reserved) + qty, updatedAt: new Date() })
                .where(eq(inventoryLevels.id, lv.id));
              reservedQty = qty;
            }
          }

          const lineTotalMinor = unitPriceMinor * qty;
          subtotalMinor += lineTotalMinor;
          const [createdItem] = await tx
            .insert(orderItems)
            .values({
              workspaceId: tenant.workspaceId,
              orderId: existing.id,
              productId,
              variantId,
              title: String(parsed.name || parsed.title || "Item").trim(),
              sku: parsed.sku || "",
              variantLabel:
                parsed.variantLabel || parsed.variant || [parsed.color, parsed.size].filter(Boolean).join(" / ") || "",
              quantity: qty,
              qtyReserved: reservedQty,
              qtyFulfilled: 0,
              qtyReturned: 0,
              qtyCancelled: 0,
              unitPriceMinor,
              unitCostMinor,
              lineTotalMinor,
            })
            .returning();
          nextLineItems.push(createdItem);
        }
        currentItems = nextLineItems;
      }

      // 2. Monetary recalculation
      const shippingMinor =
        body.deliveryCharges !== undefined || body.shippingFee !== undefined
          ? toMinorUnits(Math.max(0, Number(body.deliveryCharges ?? body.shippingFee ?? 0)), cur)
          : existing.shippingMinor;
      const discountMinor =
        body.discount !== undefined
          ? toMinorUnits(Math.max(0, Number(body.discount)), cur)
          : existing.discountMinor;
      const totalMinor = Math.max(0, subtotalMinor + shippingMinor - discountMinor);
      const advancePaidMinor =
        body.amountPayableInAdvance !== undefined || body.advancePaid !== undefined
          ? Math.min(totalMinor, toMinorUnits(Math.max(0, Number(body.amountPayableInAdvance ?? body.advancePaid ?? 0)), cur))
          : Math.min(totalMinor, existing.advancePaidMinor);
      const codDueMinor = Math.max(0, totalMinor - advancePaidMinor);

      // 3. Status & metadata patch + Canonical Order State Machine validation
      const statusExplicitlyRequested = body.orderStage !== undefined || body.status !== undefined;
      const nextStatusRaw = body.orderStage || body.status || existing.orderStatus;
      const prevCanonical = normalizeOrderStatus(existing.orderStatus);
      const canonicalStatus = normalizeOrderStatus(nextStatusRaw);

      if (statusExplicitlyRequested && !canTransitionOrderStatus(prevCanonical, canonicalStatus)) {
        throw new BadRequestException(
          `Invalid order status transition from "${prevCanonical}" to "${canonicalStatus}".`,
        );
      }

      // If promoting a draft order to an active placed status (and items weren't just replaced above), reserve stock atomically
      if (
        prevCanonical === "draft" &&
        canonicalStatus !== "draft" &&
        canonicalStatus !== "cancelled" &&
        (!Array.isArray(body.items) || !body.items.length)
      ) {
        await this.reserveUnreservedOrderItems(tx, tenant, existing, currentItems);
        currentItems = await tx.select().from(orderItems).where(eq(orderItems.orderId, existing.id));
      }

      const normalizedCourier = normalizeCourierStatusText(
        nextStatusRaw,
        Boolean(body.tracking || existing.courierTrackingNumber),
      );

      const nextPaymentStatus = body.paymentStatus ?? existing.paymentStatus;
      const nextPaySnap: Record<string, unknown> = {
        ...((existing.paymentSnapshot || {}) as Record<string, unknown>),
        ...(body.deliveryMethod !== undefined ? { deliveryMethod: body.deliveryMethod } : {}),
        ...(body.pickupAddressCode !== undefined ? { pickupAddressCode: body.pickupAddressCode } : {}),
        ...(body.pickupCity !== undefined ? { pickupCity: body.pickupCity } : {}),
        ...(body.pickupAddress !== undefined ? { pickupAddress: body.pickupAddress } : {}),
        ...(body.returnAddressCode !== undefined ? { returnAddressCode: body.returnAddressCode } : {}),
        ...(body.returnCity !== undefined ? { returnCity: body.returnCity } : {}),
        ...(body.returnAddress !== undefined ? { returnAddress: body.returnAddress } : {}),
        ...(body.paymentAccountId !== undefined ? { paymentAccountId: body.paymentAccountId } : {}),
      };

      const nextShippingSnap = body.customer
        ? {
            ...(existing.shippingSnapshot || {}),
            ...(body.customer.name !== undefined ? { fullName: body.customer.name } : {}),
            ...(body.customer.phone !== undefined ? { phone: body.customer.phone } : {}),
            ...(body.customer.email !== undefined ? { email: body.customer.email } : {}),
            ...(body.customer.address !== undefined ? { line1: body.customer.address } : {}),
            ...(body.customer.city !== undefined ? { city: body.customer.city } : {}),
          }
        : existing.shippingSnapshot;

      const patch: Partial<typeof orders.$inferInsert> = {
        version: existing.version + 1,
        subtotalMinor,
        shippingMinor,
        discountMinor,
        totalMinor,
        advancePaidMinor,
        codDueMinor,
        orderStatus: statusExplicitlyRequested ? canonicalStatus : existing.orderStatus,
        courierRawStatus: nextStatusRaw,
        courierNormalizedStatus: normalizedCourier,
        paymentSnapshot: nextPaySnap,
        shippingSnapshot: nextShippingSnap,
        ...(body.codConfirmationStatus ? { codConfirmationStatus: body.codConfirmationStatus } : {}),
        ...(body.paymentMethod || body.paymentOption
          ? { paymentMethod: body.paymentMethod || body.paymentOption }
          : {}),
        ...(body.paymentStatus ? { paymentStatus: body.paymentStatus, paymentProofStatus: body.paymentStatus } : {}),
        ...(body.paymentReference !== undefined ? { paymentReference: body.paymentReference || null } : {}),
        ...(body.fulfillmentStatus ? { fulfillmentStatus: body.fulfillmentStatus } : {}),
        ...(body.tracking !== undefined ? { courierTrackingNumber: body.tracking || null } : {}),
        ...(body.notes !== undefined ? { internalNotes: body.notes.slice(0, 2000) } : {}),
        ...(Array.isArray(body.tags) ? { tags: body.tags.slice(0, 20) } : {}),
        updatedAt: new Date(),
      };

      if (advancePaidMinor > 0 && isVerifiedPaymentStatus(nextPaymentStatus) && !existing.advanceVerifiedAt) {
        patch.advanceVerifiedAt = new Date();
      }

      // Handle cancellation stock release
      if (canonicalStatus === "cancelled" && !isCancelledOrderStatus(existing.orderStatus)) {
        if (isDeliveredOrderStatus(existing.orderStatus, existing.courierNormalizedStatus)) {
          throw new BadRequestException("Delivered orders cannot be cancelled. Process a return or refund instead.");
        }
        await this.releaseOrderReservations(
          tx,
          tenant,
          existing,
          currentItems,
          `Order ${existing.orderNumber} cancelled`,
          true,
        );
        patch.cancelledAt = new Date();
      }

      // Handle idempotent fulfillment stock deduction when transitioning to shipped/delivered
      if (isShippedOrBeyond(canonicalStatus) || normalizedCourier === "delivered" || normalizedCourier === "in_transit" || normalizedCourier === "out_for_delivery") {
        await this.fulfillOrderStock(tx, tenant, existing, currentItems);
        if (!body.fulfillmentStatus && existing.fulfillmentStatus === "unfulfilled") {
          patch.fulfillmentStatus = "fulfilled";
        }
      }

      // Freeze COGS snapshot & recognize revenue on delivery
      if (isDeliveredOrderStatus(canonicalStatus, normalizedCourier) && !existing.deliveredAt) {
        patch.deliveredAt = new Date();
        const cogsMinor = currentItems.reduce((s, li) => s + li.unitCostMinor * li.quantity, 0);
        patch.cogsSnapshotMinor = cogsMinor;
        patch.cogsSnapshotAt = new Date();
      }
      if (isReturnedOrderStatus(canonicalStatus, normalizedCourier) && !existing.returnedAt) {
        patch.returnedAt = new Date();
      }

      const [updated] = await tx
        .update(orders)
        .set(patch)
        .where(eq(orders.id, existing.id))
        .returning();

      // Post idempotent advance cash receipt if verified
      if (advancePaidMinor > 0 && isVerifiedPaymentStatus(nextPaymentStatus)) {
        const [existingAdvTx] = await tx
          .select({ id: financeTransactions.id })
          .from(financeTransactions)
          .where(
            and(
              eq(financeTransactions.workspaceId, tenant.workspaceId),
              eq(financeTransactions.orderId, existing.id),
              eq(financeTransactions.entryType, "customer_advance"),
              eq(financeTransactions.voided, false),
            ),
          )
          .limit(1);

        if (!existingAdvTx) {
          const targetAccId = body.paymentAccountId || (nextPaySnap.paymentAccountId as string | undefined);
          const [acc] = targetAccId
            ? await tx
                .select()
                .from(financeAccounts)
                .where(and(eq(financeAccounts.id, targetAccId), eq(financeAccounts.workspaceId, tenant.workspaceId)))
                .limit(1)
            : await tx
                .select()
                .from(financeAccounts)
                .where(and(eq(financeAccounts.workspaceId, tenant.workspaceId), eq(financeAccounts.isActive, true)))
                .limit(1);

          if (acc) {
            await tx.insert(financeTransactions).values({
              workspaceId: tenant.workspaceId,
              storeId: existing.storeId,
              accountId: acc.id,
              entryType: "customer_advance",
              cashDirection: "in",
              title: `Advance received — ${existing.orderNumber}`,
              category: "Customer advance",
              currencyCode: cur,
              amountMinor: advancePaidMinor,
              source: "order_advance",
              orderId: existing.id,
              reference: body.paymentReference || existing.paymentReference || "",
              counterparty: existing.shippingSnapshot?.fullName || "",
              createdBy: tenant.userId,
            });
          }
        }
      }

      // 4. Returns / Exchanges / Refunds state machine + idempotent restocking + refund cash outflow
      let inventoryRestore: { restored: boolean; restoredItems: number } | undefined;
      if (body.operation) {
        const [prevRet] = await tx
          .select()
          .from(orderReturns)
          .where(eq(orderReturns.orderId, existing.id))
          .limit(1);
        const prevStatus = prevRet?.returnStatus || "No return";
        const nextRetStatus = body.operation.returnStatus || prevStatus;

        if (!RETURN_TRANSITIONS[prevStatus]?.includes(nextRetStatus)) {
          throw new BadRequestException(`Return transition ${prevStatus} -> ${nextRetStatus} is not allowed.`);
        }

        const isRefund =
          nextRetStatus.startsWith("Refund") ||
          Number(body.operation.refundAmount || 0) > 0 ||
          Boolean(body.operation.refundMethod);

        if (
          isRefund &&
          !hasPermission(tenant.roleSlug, tenant.permissions, "orders:refund", tenant.isPlatformSuperAdmin)
        ) {
          throw new ForbiddenException("Missing orders:refund permission to approve or record refunds.");
        }

        const refundMinor = toMinorUnits(Number(body.operation.refundAmount || 0), cur);
        if (refundMinor > updated.totalMinor) {
          throw new BadRequestException("Refund amount cannot exceed order total.");
        }

        let restockedAt = prevRet?.restockedAt || null;

        // Idempotent restock when physical return is received
        if (isReturnRestockedStatus(nextRetStatus) && !restockedAt && !existing.returnedRestockedAt) {
          const loc = await this.resolveDefaultLocation(tx, tenant.workspaceId, existing.storeId);
          let restoredUnits = 0;
          const itemsToRestock = currentItems
            .filter((it) => it.variantId && it.qtyReturned < it.quantity)
            .sort((a, b) => String(a.variantId).localeCompare(String(b.variantId)));

          for (const it of itemsToRestock) {
            const qtyBack = Math.max(0, (it.qtyFulfilled || it.quantity) - it.qtyReturned);
            if (!qtyBack) continue;
            const locked = await tx.execute(
              sql`SELECT id, on_hand FROM inventory_levels WHERE variant_id = ${it.variantId} AND location_id = ${loc.id} FOR UPDATE`,
            );
            const lv = locked[0] as { id: string; on_hand: number } | undefined;
            if (lv) {
              const before = Number(lv.on_hand);
              const after = before + qtyBack;
              await tx
                .update(inventoryLevels)
                .set({ onHand: after, updatedAt: new Date() })
                .where(eq(inventoryLevels.id, lv.id));
              await tx.insert(inventoryMovements).values({
                workspaceId: tenant.workspaceId,
                storeId: existing.storeId,
                productId: it.productId,
                variantId: it.variantId,
                locationId: loc.id,
                quantityChange: qtyBack,
                stockBefore: before,
                stockAfter: after,
                reason: `Return restocked — Order ${existing.orderNumber}`,
                referenceType: "return",
                referenceId: existing.id,
                actorId: tenant.userId,
              });
              await tx
                .update(orderItems)
                .set({ qtyReturned: it.qtyReturned + qtyBack })
                .where(eq(orderItems.id, it.id));
              restoredUnits += qtyBack;
            }
          }

          restockedAt = new Date();
          await tx
            .update(orders)
            .set({ returnedRestockedAt: restockedAt, returnedAt: existing.returnedAt || restockedAt })
            .where(eq(orders.id, existing.id));
          inventoryRestore = { restored: restoredUnits > 0, restoredItems: restoredUnits };
        }

        // Idempotent refund ledger posting when refund is marked processed
        if (isRefundCompletedStatus(nextRetStatus) && refundMinor > 0) {
          const [existingRefundTx] = await tx
            .select({ id: financeTransactions.id })
            .from(financeTransactions)
            .where(
              and(
                eq(financeTransactions.workspaceId, tenant.workspaceId),
                eq(financeTransactions.orderId, existing.id),
                eq(financeTransactions.entryType, "customer_refund"),
                eq(financeTransactions.voided, false),
              ),
            )
            .limit(1);

          if (!existingRefundTx) {
            const [acc] = await tx
              .select()
              .from(financeAccounts)
              .where(and(eq(financeAccounts.workspaceId, tenant.workspaceId), eq(financeAccounts.isActive, true)))
              .limit(1);
            if (acc) {
              await tx.insert(financeTransactions).values({
                workspaceId: tenant.workspaceId,
                storeId: existing.storeId,
                accountId: acc.id,
                entryType: "customer_refund",
                cashDirection: "out",
                title: `Refund processed — ${existing.orderNumber}`,
                category: "Customer refund",
                currencyCode: cur,
                amountMinor: refundMinor,
                source: "order_refund",
                orderId: existing.id,
                counterparty: existing.shippingSnapshot?.fullName || "",
                note: body.operation.returnReason || "",
                createdBy: tenant.userId,
              });
            }
          }
        }

        if (prevRet) {
          await tx
            .update(orderReturns)
            .set({
              returnStatus: nextRetStatus,
              returnReason: body.operation.returnReason ?? prevRet.returnReason,
              returnResolution: body.operation.returnResolution ?? prevRet.returnResolution,
              refundAmountMinor: refundMinor,
              refundMethod: body.operation.refundMethod ?? prevRet.refundMethod,
              restockedAt,
              updatedBy: tenant.userId,
              updatedAt: new Date(),
            })
            .where(eq(orderReturns.id, prevRet.id));
        } else {
          await tx.insert(orderReturns).values({
            workspaceId: tenant.workspaceId,
            orderId: existing.id,
            returnStatus: nextRetStatus,
            returnReason: body.operation.returnReason || "",
            returnResolution: body.operation.returnResolution || "",
            refundAmountMinor: refundMinor,
            refundMethod: body.operation.refundMethod || null,
            restockedAt,
            updatedBy: tenant.userId,
          });
        }
      }

      const [latestRet] = await tx
        .select()
        .from(orderReturns)
        .where(eq(orderReturns.orderId, existing.id))
        .limit(1);
      const refreshedItems = await tx.select().from(orderItems).where(eq(orderItems.orderId, existing.id));

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: existing.storeId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "order.updated",
          entityType: "order",
          entityId: existing.id,
          previousValue: { status: existing.orderStatus, paymentStatus: existing.paymentStatus, totalMinor: existing.totalMinor },
          newValue: { status: updated.orderStatus, paymentStatus: updated.paymentStatus, totalMinor: updated.totalMinor },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      await this.redis.publishTenantEvent({
        id: tenant.requestId,
        workspaceId: tenant.workspaceId,
        storeId: existing.storeId,
        type: "order.updated",
        payload: { orderId: existing.id, status: updated.orderStatus },
        occurredAt: new Date().toISOString(),
      });

      const wasDelivered = isDeliveredOrderStatus(existing.orderStatus, existing.courierNormalizedStatus);
      const isNowDelivered = isDeliveredOrderStatus(updated.orderStatus, updated.courierNormalizedStatus);
      if (isNowDelivered && !wasDelivered) {
        await this.queues.safeEnqueue(
          this.queues.outboundWebhooks,
          "order.delivered",
          {
            workspaceId: tenant.workspaceId,
            hookName: "onOrderDelivered",
            eventId: `ord-delivered-${existing.id}`,
            payload: {
              orderId: existing.id,
              orderNumber: existing.orderNumber,
              status: updated.orderStatus,
              total: fromMinorUnits(updated.totalMinor, cur),
              currency: cur,
            },
          },
          { jobId: `ord-delivered-${existing.id}` },
        );
      } else if (updated.orderStatus === "cancelled" && !isCancelledOrderStatus(existing.orderStatus)) {
        await this.queues.safeEnqueue(
          this.queues.outboundWebhooks,
          "order.cancelled",
          {
            workspaceId: tenant.workspaceId,
            hookName: "onOrderCancelled",
            eventId: `ord-cancelled-${existing.id}`,
            payload: {
              orderId: existing.id,
              orderNumber: existing.orderNumber,
              status: "cancelled",
              reason: updated.cancelReason || "",
            },
          },
          { jobId: `ord-cancelled-${existing.id}` },
        );
      }

      const serialized = this.serializeOrder(updated, refreshedItems, latestRet);
      return {
        success: true,
        order: serialized,
        items: serialized.items,
        ...(inventoryRestore ? { inventoryRestore } : {}),
      };
    });
  }

  /**
   * Decision #3: Cancel placed order (releases stock reservation / restores unshipped stock + audit trail).
   */
  @Post("orders/:id/cancel")
  @RequirePermissions("orders:write")
  async cancelOrder(
    @CurrentTenant() tenant: TenantContext,
    @Param("id") orderId: string,
    @Body() body?: { reason?: string; archive?: boolean },
  ) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [existing] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!existing) throw new BadRequestException("Order not found.");
      assertStoreAllowed(tenant, existing.storeId);

      if (isDeliveredOrderStatus(existing.orderStatus, existing.courierNormalizedStatus)) {
        throw new BadRequestException("Delivered orders cannot be cancelled. Create a return or refund instead.");
      }

      const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, existing.id));
      const releasedUnits = await this.releaseOrderReservations(
        tx,
        tenant,
        existing,
        items,
        `Order ${existing.orderNumber} cancelled: ${body?.reason || "Cancelled by admin"}`,
        true,
      );

      const now = new Date();
      const [updated] = await tx
        .update(orders)
        .set({
          version: existing.version + 1,
          orderStatus: "cancelled",
          courierRawStatus: "Cancelled",
          courierNormalizedStatus: "cancelled",
          cancelledAt: existing.cancelledAt || now,
          cancelReason: String(body?.reason || "Cancelled by operator").slice(0, 500),
          ...(body?.archive ? { archivedAt: now } : {}),
          updatedAt: now,
        })
        .where(eq(orders.id, existing.id))
        .returning();

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: existing.storeId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "order.cancelled",
          entityType: "order",
          entityId: existing.id,
          previousValue: { status: existing.orderStatus },
          newValue: { status: "cancelled", reason: updated.cancelReason, releasedUnits },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      await this.redis.publishTenantEvent({
        id: tenant.requestId,
        workspaceId: tenant.workspaceId,
        storeId: existing.storeId,
        type: "order.updated",
        payload: { orderId: existing.id, status: "cancelled" },
        occurredAt: now.toISOString(),
      });

      await this.queues.safeEnqueue(
        this.queues.outboundWebhooks,
        "order.cancelled",
        {
          workspaceId: tenant.workspaceId,
          hookName: "onOrderCancelled",
          eventId: `ord-cancelled-${existing.id}`,
          payload: {
            orderId: existing.id,
            orderNumber: existing.orderNumber,
            status: "cancelled",
            reason: updated.cancelReason || "",
          },
        },
        { jobId: `ord-cancelled-${existing.id}` },
      );

      return { success: true, cancelled: true, releasedUnits, order: this.serializeOrder(updated, items, null) };
    });
  }

  @Post("orders/:id/archive")
  @RequirePermissions("orders:write")
  async archiveOrder(@CurrentTenant() tenant: TenantContext, @Param("id") orderId: string) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [existing] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!existing) throw new BadRequestException("Order not found.");
      assertStoreAllowed(tenant, existing.storeId);

      const [updated] = await tx
        .update(orders)
        .set({ archivedAt: new Date(), version: existing.version + 1, updatedAt: new Date() })
        .where(eq(orders.id, existing.id))
        .returning();

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: existing.storeId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "order.archived",
          entityType: "order",
          entityId: existing.id,
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return { success: true, archived: true, orderId: updated.id };
    });
  }

  /**
   * Decision #3: Hard DELETE is strictly limited to `draft` orders.
   * Placed orders must use POST /api/v1/orders/:id/cancel and /archive.
   */
  @Delete("orders/:id")
  @RequirePermissions("orders:delete")
  async deleteOrder(@CurrentTenant() tenant: TenantContext, @Param("id") orderId: string) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [existing] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!existing) throw new BadRequestException("Order not found.");
      assertStoreAllowed(tenant, existing.storeId);

      if (!canHardDeleteOrder(existing.orderStatus)) {
        throw new BadRequestException(
          "Placed orders cannot be permanently deleted. Cancel and archive the order instead to preserve inventory and financial audit trails.",
        );
      }

      const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, existing.id));
      await this.releaseOrderReservations(tx, tenant, existing, items, `Draft order ${existing.orderNumber} deleted`);

      await tx
        .delete(orders)
        .where(and(eq(orders.id, orderId), eq(orders.workspaceId, tenant.workspaceId)));

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: existing.storeId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "order.draft_deleted",
          entityType: "order",
          entityId: orderId,
          previousValue: { orderNumber: existing.orderNumber, status: existing.orderStatus },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return { success: true, deleted: true };
    });
  }

  @Post("orders/export")
  @RequirePermissions("orders:export")
  async exportOrdersCsv(@CurrentTenant() tenant: TenantContext, @Res() reply: FastifyReply) {
    const rows = await this.dbService.withTenant(tenant.workspaceId, async (tx) =>
      tx
        .select()
        .from(orders)
        .where(buildStoreScopeCondition(orders.workspaceId, orders.storeId, tenant))
        .orderBy(desc(orders.createdAt))
        .limit(5000),
    );

    const headers = [
      "OrderNumber",
      "Platform",
      "Status",
      "PaymentStatus",
      "Currency",
      "Total",
      "Customer",
      "Phone",
      "City",
      "Tracking",
      "CreatedAt",
    ];
    const data = rows.map((o) => [
      o.orderNumber,
      o.sourcePlatform,
      o.orderStatus,
      o.paymentStatus,
      o.currencyCode,
      fromMinorUnits(o.totalMinor, o.currencyCode),
      o.shippingSnapshot?.fullName || "",
      o.shippingSnapshot?.phone || "",
      o.shippingSnapshot?.city || "",
      o.courierTrackingNumber || "",
      o.createdAt.toISOString(),
    ]);

    reply
      .header("Content-Type", "text/csv; charset=utf-8")
      .header("Content-Disposition", `attachment; filename="orders-${Date.now()}.csv"`)
      .send(buildCsv(headers, data));
  }

  /**
   * Duplicate an existing order into a fresh `draft` order (no payment/tracking copied; no reservation until placed).
   */
  @Post("orders/:id/duplicate")
  @RequirePermissions("orders:write")
  async duplicateOrder(@CurrentTenant() tenant: TenantContext, @Param("id") orderId: string) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [existing] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!existing) throw new BadRequestException("Order not found.");
      assertStoreAllowed(tenant, existing.storeId);

      const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, existing.id));
      const suffix = Date.now().toString(36).slice(-4).toUpperCase();
      const newOrderNumber = `${existing.orderNumber}-COPY-${suffix}`;

      const [cloned] = await tx
        .insert(orders)
        .values({
          workspaceId: tenant.workspaceId,
          storeId: existing.storeId,
          customerId: existing.customerId,
          orderNumber: newOrderNumber,
          sourcePlatform: "manual",
          currencyCode: existing.currencyCode,
          subtotalMinor: existing.subtotalMinor,
          shippingMinor: existing.shippingMinor,
          discountMinor: existing.discountMinor,
          taxMinor: existing.taxMinor,
          totalMinor: existing.totalMinor,
          advancePaidMinor: 0,
          codDueMinor: existing.paymentMethod.toLowerCase().includes("cod") ? existing.totalMinor : 0,
          orderStatus: "draft",
          codConfirmationStatus: "not_required",
          paymentMethod: existing.paymentMethod,
          paymentStatus: "awaiting_payment",
          paymentProofStatus: "awaiting_payment",
          fulfillmentStatus: "unfulfilled",
          shippingSnapshot: existing.shippingSnapshot,
          tags: Array.from(new Set([...(existing.tags || []), "Duplicated"])),
          internalNotes: existing.internalNotes ? `[Duplicated from ${existing.orderNumber}] ${existing.internalNotes}` : `Duplicated from ${existing.orderNumber}`,
        })
        .returning();

      const clonedItems: (typeof orderItems.$inferSelect)[] = [];
      for (const it of items) {
        const [ci] = await tx
          .insert(orderItems)
          .values({
            workspaceId: tenant.workspaceId,
            orderId: cloned.id,
            productId: it.productId,
            variantId: it.variantId,
            title: it.title,
            sku: it.sku,
            variantLabel: it.variantLabel,
            quantity: it.quantity,
            qtyReserved: 0,
            qtyFulfilled: 0,
            qtyReturned: 0,
            qtyCancelled: 0,
            unitPriceMinor: it.unitPriceMinor,
            unitCostMinor: it.unitCostMinor,
            lineTotalMinor: it.lineTotalMinor,
          })
          .returning();
        clonedItems.push(ci);
      }

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: existing.storeId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "order.duplicated",
          entityType: "order",
          entityId: cloned.id,
          newValue: { sourceOrderId: existing.id, orderNumber: newOrderNumber },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return { success: true, order: this.serializeOrder(cloned, clonedItems, null) };
    });
  }

  /**
   * Bulk order actions: confirm, mark_processing, mark_ready_to_ship, cancel, archive.
   */
  @Post("orders/bulk")
  @RequirePermissions("orders:write")
  async bulkOrderAction(
    @CurrentTenant() tenant: TenantContext,
    @Body()
    body: {
      orderIds?: string[];
      action?: "confirm" | "mark_processing" | "mark_ready_to_ship" | "cancel" | "archive";
      reason?: string;
    },
  ) {
    const ids = Array.isArray(body.orderIds) ? body.orderIds.filter(Boolean) : [];
    if (!ids.length) throw new BadRequestException("Select at least one order.");
    const action = body.action;
    if (!action) throw new BadRequestException("Bulk action is required.");

    const targetMap: Record<string, string> = {
      confirm: "confirmed",
      mark_processing: "processing",
      mark_ready_to_ship: "ready_to_ship",
      cancel: "cancelled",
    };

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const targetOrders = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.workspaceId, tenant.workspaceId), inArray(orders.id, ids)));
      if (!targetOrders.length) throw new BadRequestException("No matching orders found.");

      let updatedCount = 0;
      const skipped: Array<{ orderNumber: string; reason: string }> = [];

      for (const ord of targetOrders) {
        assertStoreAllowed(tenant, ord.storeId);
        if (action === "archive") {
          await tx
            .update(orders)
            .set({ archivedAt: new Date(), version: ord.version + 1, updatedAt: new Date() })
            .where(eq(orders.id, ord.id));
          await this.audit.log(
            {
              workspaceId: tenant.workspaceId,
              storeId: ord.storeId,
              actorId: tenant.userId,
              actorRole: tenant.roleSlug,
              action: "order.archived",
              entityType: "order",
              entityId: ord.id,
              requestId: tenant.requestId,
              ipAddress: tenant.ipAddress,
            },
            tx,
          );
          updatedCount++;
          continue;
        }

        const nextStatus = targetMap[action];
        const fromNorm = normalizeOrderStatus(ord.orderStatus);
        if (!nextStatus || !canTransitionOrderStatus(fromNorm, nextStatus)) {
          skipped.push({
            orderNumber: ord.orderNumber,
            reason: `Cannot move from "${fromNorm}" to "${nextStatus || action}"`,
          });
          continue;
        }

        if (nextStatus === "cancelled") {
          if (isDeliveredOrderStatus(ord.orderStatus, ord.courierNormalizedStatus)) {
            skipped.push({
              orderNumber: ord.orderNumber,
              reason: "Delivered orders cannot be cancelled",
            });
            continue;
          }
          const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, ord.id));
          await this.releaseOrderReservations(
            tx,
            tenant,
            ord,
            items,
            `Bulk cancelled: ${body.reason || "Cancelled by operator"}`,
            true,
          );
        } else if (fromNorm === "draft" && nextStatus !== "draft") {
          const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, ord.id));
          try {
            await this.reserveUnreservedOrderItems(tx, tenant, ord, items);
          } catch (err: unknown) {
            skipped.push({
              orderNumber: ord.orderNumber,
              reason: err instanceof Error ? err.message : "Insufficient stock to reserve draft order",
            });
            continue;
          }
        }

        await tx
          .update(orders)
          .set({
            orderStatus: nextStatus,
            version: ord.version + 1,
            ...(nextStatus === "cancelled"
              ? { cancelledAt: new Date(), cancelReason: body.reason || "Bulk cancelled" }
              : {}),
            updatedAt: new Date(),
          })
          .where(eq(orders.id, ord.id));

        await this.audit.log(
          {
            workspaceId: tenant.workspaceId,
            storeId: ord.storeId,
            actorId: tenant.userId,
            actorRole: tenant.roleSlug,
            action: `order.bulk_${action}`,
            entityType: "order",
            entityId: ord.id,
            previousValue: { status: ord.orderStatus },
            newValue: { status: nextStatus },
            requestId: tenant.requestId,
            ipAddress: tenant.ipAddress,
          },
          tx,
        );
        updatedCount++;
      }

      return { success: true, updatedCount, skipped };
    });
  }

  /**
   * Working CSV Order Import.
   * Expected columns: CustomerName, Phone, Email, Address, City, ItemTitle, SKU, Quantity, UnitPrice, PaymentMethod, Status
   */
  @Post("orders/import")
  @RequirePermissions("orders:write")
  async importOrdersCsv(
    @CurrentTenant() tenant: TenantContext,
    @Body() body: { csvText?: string; storeId?: string },
  ) {
    const csvText = String(body.csvText || "").trim();
    if (!csvText) throw new BadRequestException("CSV content is required.");

    const parsed = parseCsv(csvText);
    if (!parsed.rows.length) throw new BadRequestException("CSV contains no data rows.");

    const getCol = (row: Record<string, string>, keys: string[]) => {
      for (const k of Object.keys(row)) {
        if (keys.includes(k.toLowerCase().trim())) return row[k];
      }
      return "";
    };

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const store = await this.resolveStore(tx, tenant, body.storeId);
      const cur = store.currencyCode;
      const storeVars = await tx.select().from(productVariants).where(eq(productVariants.storeId, store.id));
      const varBySku = new Map(storeVars.map((v) => [v.sku.toLowerCase(), v]));

      let createdCount = 0;
      const errors: Array<{ row: number; message: string }> = [];

      for (let i = 0; i < parsed.rows.length; i++) {
        const r = parsed.rows[i];
        const rowNum = i + 2;
        const customerName = getCol(r, ["customername", "customer name", "customer", "name"]);
        const phone = getCol(r, ["phone", "mobile"]).trim();
        const email = getCol(r, ["email"]).trim().toLowerCase();
        const address = getCol(r, ["address", "shipping address", "line1"]) || "Standard Delivery Address";
        const city = getCol(r, ["city", "destination city"]) || "Unknown";
        const itemTitle = getCol(r, ["itemtitle", "item", "product", "product title"]);
        const sku = getCol(r, ["sku", "item sku"]);
        const rawQty = getCol(r, ["quantity", "qty"]);
        const rawUnitPrice = getCol(r, ["unitprice", "unit price", "price"]);
        const parsedQty = Number(rawQty || 1);
        const parsedPrice = Number(rawUnitPrice || 0);

        if (!customerName || (!itemTitle && !sku)) {
          errors.push({ row: rowNum, message: "Missing CustomerName or Item/SKU." });
          continue;
        }
        if (!Number.isFinite(parsedQty) || parsedQty < 1 || !Number.isFinite(parsedPrice) || parsedPrice < 0) {
          errors.push({ row: rowNum, message: `Invalid Quantity or UnitPrice for ${customerName}.` });
          continue;
        }
        const qty = Math.max(1, Math.round(parsedQty));
        const unitPrice = parsedPrice;

        const matchedVar = sku ? varBySku.get(sku.toLowerCase()) : undefined;
        const unitPriceMinor = toMinorUnits(unitPrice > 0 ? unitPrice : matchedVar ? fromMinorUnits(matchedVar.priceMinor, cur) : 0, cur);
        const subtotalMinor = unitPriceMinor * qty;
        const statusRaw = normalizeOrderStatus(getCol(r, ["status"]) || "pending");
        const orderNumber = getCol(r, ["ordernumber", "order_number", "ref"]) || `IMP-${Date.now().toString(36).toUpperCase()}-${i + 1}`;
        const paymentMethod = getCol(r, ["paymentmethod", "payment"]) || "COD";

        // Link or create customer profile
        let customerId: string | null = null;
        if (email || phone) {
          const existingCust = email
            ? (
                await tx
                  .select()
                  .from(customers)
                  .where(and(eq(customers.storeId, store.id), eq(customers.email, email)))
                  .limit(1)
              )[0]
            : phone
              ? (
                  await tx
                    .select()
                    .from(customers)
                    .where(and(eq(customers.storeId, store.id), eq(customers.phone, phone)))
                    .limit(1)
                )[0]
              : undefined;

          if (existingCust) {
            customerId = existingCust.id;
            await tx
              .update(customers)
              .set({
                ordersCount: existingCust.ordersCount + 1,
                lifetimeValueMinor: existingCust.lifetimeValueMinor + subtotalMinor,
                updatedAt: new Date(),
              })
              .where(eq(customers.id, existingCust.id));
          } else {
            const [newCust] = await tx
              .insert(customers)
              .values({
                workspaceId: tenant.workspaceId,
                storeId: store.id,
                fullName: customerName,
                email: email || null,
                phone: phone || null,
                city,
                countryCode: store.countryCode,
                ordersCount: 1,
                lifetimeValueMinor: subtotalMinor,
                currencyCode: cur,
              })
              .returning();
            customerId = newCust.id;
          }
        }

        const [createdOrder] = await tx
          .insert(orders)
          .values({
            workspaceId: tenant.workspaceId,
            storeId: store.id,
            customerId,
            orderNumber,
            sourcePlatform: "manual",
            currencyCode: cur,
            subtotalMinor,
            totalMinor: subtotalMinor,
            codDueMinor: paymentMethod.toLowerCase().includes("cod") ? subtotalMinor : 0,
            orderStatus: statusRaw,
            paymentMethod,
            paymentStatus: "awaiting_payment",
            shippingSnapshot: {
              fullName: customerName,
              phone: phone || undefined,
              email: email || undefined,
              line1: address,
              city,
              countryCode: store.countryCode,
            },
            tags: ["CSV Import"],
          })
          .returning();

        const [createdItem] = await tx
          .insert(orderItems)
          .values({
            workspaceId: tenant.workspaceId,
            orderId: createdOrder.id,
            productId: matchedVar?.productId || null,
            variantId: matchedVar?.id || null,
            title: itemTitle || matchedVar?.title || sku,
            sku: sku || matchedVar?.sku || "",
            quantity: qty,
            unitPriceMinor,
            unitCostMinor: matchedVar?.costMinor || 0,
            lineTotalMinor: subtotalMinor,
          })
          .returning();

        if (statusRaw !== "draft" && statusRaw !== "cancelled" && createdItem.variantId) {
          await this.reserveUnreservedOrderItems(tx, tenant, createdOrder, [createdItem], true);
        }

        createdCount++;
      }

      if (createdCount > 0) {
        await this.audit.log(
          {
            workspaceId: tenant.workspaceId,
            storeId: store.id,
            actorId: tenant.userId,
            actorRole: tenant.roleSlug,
            action: "order.csv_imported",
            entityType: "order",
            entityId: store.id,
            newValue: { createdCount, errorCount: errors.length },
            requestId: tenant.requestId,
            ipAddress: tenant.ipAddress,
          },
          tx,
        );

        await this.redis.publishTenantEvent({
          id: tenant.requestId,
          workspaceId: tenant.workspaceId,
          storeId: store.id,
          type: "order.created",
          payload: { importedCount: createdCount },
          occurredAt: new Date().toISOString(),
        });
      }

      return { success: true, createdCount, errors };
    });
  }

  // --- SAVED FILTER VIEWS ---

  @Get("saved-views")
  async listSavedViews(@CurrentTenant() tenant: TenantContext, @Query("module") moduleQ?: string) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const mod = String(moduleQ || "orders").trim().toLowerCase();
      const views = await tx
        .select()
        .from(savedViews)
        .where(and(eq(savedViews.workspaceId, tenant.workspaceId), eq(savedViews.module, mod)))
        .orderBy(desc(savedViews.createdAt));
      return { success: true, views };
    });
  }

  @Post("saved-views")
  async createSavedView(
    @CurrentTenant() tenant: TenantContext,
    @Body() body: { module?: string; name?: string; filters?: Record<string, unknown>; isDefault?: boolean },
  ) {
    const name = String(body.name || "").trim();
    if (!name) throw new BadRequestException("View name is required.");
    const mod = String(body.module || "orders").trim().toLowerCase();
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [view] = await tx
        .insert(savedViews)
        .values({
          workspaceId: tenant.workspaceId,
          userId: tenant.userId,
          module: mod,
          name: name.slice(0, 80),
          filters: body.filters || {},
          isDefault: Boolean(body.isDefault),
        })
        .returning();
      return { success: true, view };
    });
  }

  @Delete("saved-views/:id")
  async deleteSavedView(@CurrentTenant() tenant: TenantContext, @Param("id") id: string) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [existing] = await tx
        .select()
        .from(savedViews)
        .where(and(eq(savedViews.id, id), eq(savedViews.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!existing) return { success: true, deleted: false };

      const canManageSettings = hasPermission(
        tenant.roleSlug,
        tenant.permissions,
        "settings:manage",
        tenant.isPlatformSuperAdmin,
      );
      if (existing.userId && existing.userId !== tenant.userId && !canManageSettings) {
        throw new ForbiddenException("You can only delete your own saved views.");
      }

      await tx
        .delete(savedViews)
        .where(and(eq(savedViews.id, id), eq(savedViews.workspaceId, tenant.workspaceId)));
      return { success: true, deleted: true };
    });
  }

  // --- FIRST-CLASS CUSTOMERS & SUBSCRIBERS ---

  @Get("customers")
  @RequirePermissions("customers:read")
  async listCustomers(@CurrentTenant() tenant: TenantContext, @Query("search") searchQ?: string) {
    const search = String(searchQ || "").trim().toLowerCase();
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const custScope = buildStoreScopeCondition(customers.workspaceId, customers.storeId, tenant);
      const orderScope = buildStoreScopeCondition(orders.workspaceId, orders.storeId, tenant);

      const [list, allOrders] = await Promise.all([
        tx.select().from(customers).where(custScope).orderBy(desc(customers.lifetimeValueMinor)).limit(500),
        tx.select().from(orders).where(and(orderScope, isNull(orders.archivedAt))),
      ]);

      const filtered = search
        ? list.filter((c) =>
            `${c.fullName} ${c.email || ""} ${c.phone || ""} ${c.city} ${(c.tags || []).join(" ")}`
              .toLowerCase()
              .includes(search),
          )
        : list;

      const defaultCur = tenant.storeCurrency || tenant.defaultCurrency || "USD";
      return {
        success: true,
        customers: filtered.map((c) => {
          const cur = c.currencyCode || defaultCur;
          const matched = allOrders.filter((o) => orderBelongsToCustomer(o, c));
          const metrics = computeCustomerMetrics(c, matched, cur);

          return {
            ...c,
            name: c.fullName,
            ...metrics,
            returnedCount: metrics.rtoOrReturnedCount,
            averageOrderValue: metrics.avgOrderValue,
          };
        }),
      };
    });
  }

  @Post("customers")
  @RequirePermissions("customers:write")
  async createCustomer(@CurrentTenant() tenant: TenantContext, @Body() rawBody: unknown) {
    const input = CustomerCreateSchema.parse(rawBody);
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const store = await this.resolveStore(tx, tenant, input.storeId);
      const [created] = await tx
        .insert(customers)
        .values({
          workspaceId: tenant.workspaceId,
          storeId: store.id,
          fullName: input.fullName,
          email: input.email ? input.email.toLowerCase() : null,
          phone: input.phone || null,
          city: input.city,
          countryCode: input.countryCode.slice(0, 2).toUpperCase(),
          marketingOptIn: input.marketingOptIn,
          tags: input.tags,
          notes: input.notes,
          currencyCode: store.currencyCode,
        })
        .returning();

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: store.id,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "customer.created",
          entityType: "customer",
          entityId: created.id,
          newValue: { fullName: created.fullName, phone: created.phone, email: created.email },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return {
        success: true,
        customer: {
          ...created,
          name: created.fullName,
          lifetimeValue: fromMinorUnits(created.lifetimeValueMinor, created.currencyCode),
        },
      };
    });
  }

  @Patch("customers/:id")
  @RequirePermissions("customers:write")
  async updateCustomer(
    @CurrentTenant() tenant: TenantContext,
    @Param("id") customerId: string,
    @Body() rawBody: unknown,
  ) {
    const input = CustomerUpdateSchema.parse(rawBody);
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [existing] = await tx
        .select()
        .from(customers)
        .where(and(eq(customers.id, customerId), eq(customers.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!existing) throw new BadRequestException("Customer not found.");
      assertStoreAllowed(tenant, existing.storeId);

      const [updated] = await tx
        .update(customers)
        .set({
          ...(input.fullName !== undefined ? { fullName: input.fullName } : {}),
          ...(input.email !== undefined ? { email: input.email ? input.email.toLowerCase() : null } : {}),
          ...(input.phone !== undefined ? { phone: input.phone || null } : {}),
          ...(input.city !== undefined ? { city: input.city } : {}),
          ...(input.marketingOptIn !== undefined ? { marketingOptIn: input.marketingOptIn } : {}),
          ...(input.tags !== undefined ? { tags: input.tags } : {}),
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
          ...(input.riskScore !== undefined ? { riskScore: input.riskScore } : {}),
          ...(input.isBlocked !== undefined ? { isBlocked: input.isBlocked } : {}),
          ...(input.segmentOverride !== undefined ? { segmentOverride: input.segmentOverride || null } : {}),
          updatedAt: new Date(),
        })
        .where(eq(customers.id, existing.id))
        .returning();

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: existing.storeId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "customer.updated",
          entityType: "customer",
          entityId: existing.id,
          newValue: { fullName: updated.fullName, tags: updated.tags },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return {
        success: true,
        customer: {
          ...updated,
          name: updated.fullName,
          lifetimeValue: fromMinorUnits(updated.lifetimeValueMinor, updated.currencyCode),
        },
      };
    });
  }

  @Get("subscribers")
  @RequirePermissions("customers:read")
  async listSubscribers(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const subScope = buildStoreScopeCondition(
        newsletterSubscribers.workspaceId,
        newsletterSubscribers.storeId,
        tenant,
      );
      const subscribers = await tx
        .select()
        .from(newsletterSubscribers)
        .where(subScope)
        .orderBy(desc(newsletterSubscribers.createdAt));
      return { success: true, subscribers };
    });
  }

  @Delete("subscribers/:id")
  @RequirePermissions("customers:write")
  async deleteSubscriber(@CurrentTenant() tenant: TenantContext, @Param("id") id: string) {
    await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [sub] = await tx
        .select()
        .from(newsletterSubscribers)
        .where(and(eq(newsletterSubscribers.id, id), eq(newsletterSubscribers.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!sub) return;
      assertStoreAllowed(tenant, sub.storeId);
      await tx
        .delete(newsletterSubscribers)
        .where(and(eq(newsletterSubscribers.id, id), eq(newsletterSubscribers.workspaceId, tenant.workspaceId)));
    });
    return { success: true, deleted: true };
  }
}
