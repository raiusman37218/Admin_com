import { Controller, Get, Query } from "@nestjs/common";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import {
  fromMinorUnits,
  hasPermission,
  isCancelledOrderStatus,
  isDeliveredOrderStatus,
  isReturnedOrderStatus,
  normalizeOrderStatus,
} from "@commerce-os/shared";
import { DatabaseService } from "../../db";
import {
  customers,
  financeAccounts,
  financeTransactions,
  inventoryLevels,
  orderItems,
  orderReturns,
  orders,
  pixelEvents,
  products,
  productVariants,
  stores,
} from "../../db/schema";
import { CurrentTenant, TenantContext } from "../../common/decorators/current-tenant.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { buildStoreScopeCondition } from "../../common/tenant-scope";
import { isRefundCompletedStatus } from "../orders/orders.controller";

interface PeriodWindow {
  label: string;
  from: Date | null;
  to: Date;
  priorFrom: Date | null;
  priorTo: Date | null;
}

function resolvePeriodWindow(periodRaw?: string, fromQ?: string, toQ?: string): PeriodWindow {
  const now = new Date();
  const endOfToday = new Date(now);
  endOfToday.setHours(23, 59, 59, 999);

  const period = String(periodRaw || "30").trim().toLowerCase();
  if (period === "custom" && fromQ && toQ) {
    const from = new Date(`${fromQ.slice(0, 10)}T00:00:00.000Z`);
    const to = new Date(`${toQ.slice(0, 10)}T23:59:59.999Z`);
    const spanMs = Math.max(86_400_000, to.getTime() - from.getTime());
    return {
      label: `${fromQ.slice(0, 10)} to ${toQ.slice(0, 10)}`,
      from,
      to,
      priorFrom: new Date(from.getTime() - spanMs),
      priorTo: new Date(from.getTime() - 1),
    };
  }
  if (period === "today" || period === "1") {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    const priorStart = new Date(start.getTime() - 86_400_000);
    const priorEnd = new Date(start.getTime() - 1);
    return { label: "Today", from: start, to: endOfToday, priorFrom: priorStart, priorTo: priorEnd };
  }
  if (period === "7" || period === "7d") {
    const start = new Date(now.getTime() - 6 * 86_400_000);
    start.setHours(0, 0, 0, 0);
    return {
      label: "Last 7 days",
      from: start,
      to: endOfToday,
      priorFrom: new Date(start.getTime() - 7 * 86_400_000),
      priorTo: new Date(start.getTime() - 1),
    };
  }
  if (period === "90" || period === "90d") {
    const start = new Date(now.getTime() - 89 * 86_400_000);
    start.setHours(0, 0, 0, 0);
    return {
      label: "Last 90 days",
      from: start,
      to: endOfToday,
      priorFrom: new Date(start.getTime() - 90 * 86_400_000),
      priorTo: new Date(start.getTime() - 1),
    };
  }
  if (period === "all") {
    return { label: "All time", from: null, to: endOfToday, priorFrom: null, priorTo: null };
  }

  // Default: Last 30 days
  const start = new Date(now.getTime() - 29 * 86_400_000);
  start.setHours(0, 0, 0, 0);
  return {
    label: "Last 30 days",
    from: start,
    to: endOfToday,
    priorFrom: new Date(start.getTime() - 30 * 86_400_000),
    priorTo: new Date(start.getTime() - 1),
  };
}

function pctChange(current: number, prior: number): number | null {
  if (prior === 0) return current > 0 ? 100 : 0;
  return Math.round(((current - prior) / Math.abs(prior)) * 1000) / 10;
}

@Controller("api/v1")
export class AnalyticsController {
  constructor(private readonly dbService: DatabaseService) {}

  /**
   * Authoritative server-side overview analytics across ALL store-scoped orders
   * (eliminates 20-order client truncation, fake 6348 AOV, fake 8.8 EMQ, and
   * permission-gates cash/finance summary on `finance:read`).
   */
  @Get("analytics/overview")
  @RequirePermissions("dashboard:read")
  async getOverview(
    @CurrentTenant() tenant: TenantContext,
    @Query("period") periodQ?: string,
    @Query("from") fromQ?: string,
    @Query("to") toQ?: string,
  ) {
    const window = resolvePeriodWindow(periodQ, fromQ, toQ);
    const cur = tenant.storeCurrency;
    const canSeeFinance = hasPermission(
      tenant.roleSlug,
      tenant.permissions,
      "finance:read",
      tenant.isPlatformSuperAdmin,
    );

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const orderScope = buildStoreScopeCondition(orders.workspaceId, orders.storeId, tenant);
      const prodScope = buildStoreScopeCondition(products.workspaceId, products.storeId, tenant);
      const levelScope = buildStoreScopeCondition(inventoryLevels.workspaceId, inventoryLevels.storeId, tenant);
      const custScope = buildStoreScopeCondition(customers.workspaceId, customers.storeId, tenant);
      const pixelScope = buildStoreScopeCondition(pixelEvents.workspaceId, pixelEvents.storeId, tenant);
      const returnScope = buildStoreScopeCondition(orderReturns.workspaceId, orderReturns.storeId, tenant);

      const [allOrders, prodRows, variantRows, levelRows, custRows, eventRows, storeRows, returnRows] =
        await Promise.all([
          tx
            .select()
            .from(orders)
            .where(and(orderScope, isNull(orders.archivedAt)))
            .orderBy(desc(orders.createdAt)),
          tx.select().from(products).where(prodScope),
          tx
            .select()
            .from(productVariants)
            .where(buildStoreScopeCondition(productVariants.workspaceId, productVariants.storeId, tenant)),
          tx.select().from(inventoryLevels).where(levelScope),
          tx.select({ id: customers.id, createdAt: customers.createdAt }).from(customers).where(custScope),
          tx
            .select()
            .from(pixelEvents)
            .where(pixelScope)
            .orderBy(desc(pixelEvents.createdAt))
            .limit(1000),
          tx.select().from(stores).where(eq(stores.workspaceId, tenant.workspaceId)),
          tx
            .select()
            .from(orderReturns)
            .where(returnScope),
        ]);

      const inWindow = (d: Date) =>
        (!window.from || d >= window.from) && d <= window.to;
      const inPriorWindow = (d: Date) =>
        Boolean(window.priorFrom && window.priorTo && d >= window.priorFrom && d <= window.priorTo);

      const periodOrders = allOrders.filter((o) => inWindow(o.placedAt || o.createdAt));
      const priorOrders = allOrders.filter((o) => inPriorWindow(o.placedAt || o.createdAt));

      const deliveredPeriod = periodOrders.filter((o) =>
        isDeliveredOrderStatus(o.orderStatus, o.courierNormalizedStatus),
      );
      const deliveredPrior = priorOrders.filter((o) =>
        isDeliveredOrderStatus(o.orderStatus, o.courierNormalizedStatus),
      );

      const grossPlacedMinor = periodOrders
        .filter((o) => !isCancelledOrderStatus(o.orderStatus))
        .reduce((s, o) => s + o.totalMinor, 0);
      const deliveredSalesMinor = deliveredPeriod.reduce((s, o) => s + o.totalMinor, 0);
      const priorDeliveredSalesMinor = deliveredPrior.reduce((s, o) => s + o.totalMinor, 0);

      const returnedPeriod = periodOrders.filter((o) =>
        isReturnedOrderStatus(o.orderStatus, o.courierNormalizedStatus),
      );
      const cancelledPeriod = periodOrders.filter((o) => isCancelledOrderStatus(o.orderStatus));

      const refundTotalMinor = returnRows
        .filter((r) => isRefundCompletedStatus(r.returnStatus) && inWindow(r.updatedAt))
        .reduce((s, r) => s + r.refundAmountMinor, 0);

      const netRevenueMinor = Math.max(0, deliveredSalesMinor - refundTotalMinor);

      // Exact AOV (never hardcoded fallback!)
      const activePeriodOrders = periodOrders.filter((o) => !isCancelledOrderStatus(o.orderStatus));
      const aovMinor =
        deliveredPeriod.length > 0
          ? Math.round(deliveredSalesMinor / deliveredPeriod.length)
          : activePeriodOrders.length > 0
            ? Math.round(grossPlacedMinor / activePeriodOrders.length)
            : 0;

      // Status breakdown counts
      const statusCounts: Record<string, number> = {
        draft: 0,
        pending: 0,
        awaiting_confirmation: 0,
        confirmed: 0,
        processing: 0,
        ready_to_ship: 0,
        shipped: 0,
        out_for_delivery: 0,
        delivered: 0,
        delivery_failed: 0,
        return_requested: 0,
        return_in_transit: 0,
        returned: 0,
        cancelled: 0,
      };
      for (const o of periodOrders) {
        const norm = isDeliveredOrderStatus(o.orderStatus, o.courierNormalizedStatus)
          ? "delivered"
          : isReturnedOrderStatus(o.orderStatus, o.courierNormalizedStatus)
            ? "returned"
            : normalizeOrderStatus(o.orderStatus);
        statusCounts[norm] = (statusCounts[norm] || 0) + 1;
      }

      // Sales by day chart series
      const dayBuckets = new Map<string, { date: string; orders: number; grossMinor: number; deliveredMinor: number }>();
      for (const o of periodOrders) {
        const key = (o.placedAt || o.createdAt).toISOString().slice(0, 10);
        const curBucket = dayBuckets.get(key) || { date: key, orders: 0, grossMinor: 0, deliveredMinor: 0 };
        curBucket.orders += 1;
        if (!isCancelledOrderStatus(o.orderStatus)) curBucket.grossMinor += o.totalMinor;
        if (isDeliveredOrderStatus(o.orderStatus, o.courierNormalizedStatus)) {
          curBucket.deliveredMinor += o.totalMinor;
        }
        dayBuckets.set(key, curBucket);
      }
      const salesByDay = [...dayBuckets.values()]
        .sort((a, b) => a.date.localeCompare(b.date))
        .map((b) => ({
          date: b.date,
          orders: b.orders,
          grossSales: fromMinorUnits(b.grossMinor, cur),
          deliveredSales: fromMinorUnits(b.deliveredMinor, cur),
        }));

      // Top products from real order_items across periodOrders
      const periodOrderIds = periodOrders.filter((o) => !isCancelledOrderStatus(o.orderStatus)).map((o) => o.id);
      const periodItems = periodOrderIds.length
        ? await tx.select().from(orderItems).where(inArray(orderItems.orderId, periodOrderIds))
        : [];

      const productSalesMap = new Map<
        string,
        { productId: string | null; title: string; sku: string; units: number; revenueMinor: number }
      >();
      for (const it of periodItems) {
        const key = it.productId || it.title;
        const entry = productSalesMap.get(key) || {
          productId: it.productId,
          title: it.title,
          sku: it.sku,
          units: 0,
          revenueMinor: 0,
        };
        entry.units += it.quantity;
        entry.revenueMinor += it.lineTotalMinor;
        productSalesMap.set(key, entry);
      }

      const topProducts = [...productSalesMap.values()]
        .sort((a, b) => b.revenueMinor - a.revenueMinor)
        .slice(0, 8)
        .map((p) => ({
          ...p,
          revenue: fromMinorUnits(p.revenueMinor, cur),
        }));

      // Top cities
      const cityMap = new Map<string, { city: string; orders: number; revenueMinor: number }>();
      for (const o of activePeriodOrders) {
        const city = String(o.shippingSnapshot?.city || "Unspecified").trim() || "Unspecified";
        const entry = cityMap.get(city) || { city, orders: 0, revenueMinor: 0 };
        entry.orders += 1;
        entry.revenueMinor += o.totalMinor;
        cityMap.set(city, entry);
      }
      const topCities = [...cityMap.values()]
        .sort((a, b) => b.orders - a.orders)
        .slice(0, 8)
        .map((c) => ({ ...c, revenue: fromMinorUnits(c.revenueMinor, cur) }));

      // Inventory health (real available = onHand - reserved)
      const levelByVariant = new Map<string, { onHand: number; reserved: number; threshold: number }>();
      for (const lv of levelRows) {
        const curLv = levelByVariant.get(lv.variantId) || {
          onHand: 0,
          reserved: 0,
          threshold: lv.lowStockThreshold,
        };
        curLv.onHand += lv.onHand;
        curLv.reserved += lv.reserved;
        curLv.threshold = Math.min(curLv.threshold, lv.lowStockThreshold);
        levelByVariant.set(lv.variantId, curLv);
      }
      const variantByProd = new Map<string, typeof variantRows>();
      for (const v of variantRows) {
        variantByProd.set(v.productId, [...(variantByProd.get(v.productId) || []), v]);
      }

      let lowStockCount = 0;
      let outOfStockCount = 0;
      let missingCostCount = 0;
      const lowStockProducts: Array<{ id: string; title: string; available: number; threshold: number }> = [];

      for (const p of prodRows) {
        if (p.status === "archived") continue;
        if (!p.costTotalMinor || p.costTotalMinor <= 0) missingCostCount += 1;
        const vars = variantByProd.get(p.id) || [];
        const available = vars.reduce((s, v) => {
          const lv = levelByVariant.get(v.id);
          return s + Math.max(0, (lv?.onHand || 0) - (lv?.reserved || 0));
        }, 0);
        const threshold = vars[0] ? levelByVariant.get(vars[0].id)?.threshold ?? 5 : 5;
        if (available <= 0) {
          outOfStockCount += 1;
          lowStockProducts.push({ id: p.id, title: p.title, available: 0, threshold });
        } else if (available <= threshold) {
          lowStockCount += 1;
          lowStockProducts.push({ id: p.id, title: p.title, available, threshold });
        }
      }

      // Real pixel/CAPI telemetry summary (zero fabricated EMQ!)
      const periodEvents = eventRows.filter((e) => inWindow(e.createdAt));
      const eventCounts: Record<string, number> = {};
      let capiSent = 0;
      let capiAttempted = 0;
      for (const e of periodEvents) {
        eventCounts[e.eventName] = (eventCounts[e.eventName] || 0) + 1;
        capiAttempted += 1;
        if (e.success) capiSent += 1;
      }
      const activeStoreObj = tenant.storeId
        ? storeRows.find((s) => s.id === tenant.storeId)
        : storeRows[0];
      const domainSettings = ((activeStoreObj?.settings || {}) as Record<string, unknown>).domainSettings as
        | Record<string, unknown>
        | undefined;
      const hasPixelId = Boolean(domainSettings?.metaPixelId);
      const hasCapiToken = Boolean(
        domainSettings?.metaCapiAccessTokenEncrypted ||
          domainSettings?.metaCapiTokenEncrypted ||
          domainSettings?.metaCapiAccessToken ||
          domainSettings?.metaCapiToken,
      );

      // Permission-gated cash summary
      let cashSummary: { availableCash: number; cashIn: number; cashOut: number } | null = null;
      if (canSeeFinance) {
        const [accRows, txRows] = await Promise.all([
          tx
            .select()
            .from(financeAccounts)
            .where(and(eq(financeAccounts.workspaceId, tenant.workspaceId), eq(financeAccounts.isActive, true))),
          tx
            .select()
            .from(financeTransactions)
            .where(and(eq(financeTransactions.workspaceId, tenant.workspaceId), eq(financeTransactions.voided, false))),
        ]);
        const openingMinor = accRows.reduce((s, a) => s + a.openingBalanceMinor, 0);
        let allInMinor = 0;
        let allOutMinor = 0;
        let periodInMinor = 0;
        let periodOutMinor = 0;
        for (const t of txRows) {
          const dt = new Date(`${t.occurredOn}T12:00:00Z`);
          if (t.cashDirection === "in") {
            allInMinor += t.amountMinor;
            if (inWindow(dt)) periodInMinor += t.amountMinor;
          } else {
            allOutMinor += t.amountMinor;
            if (inWindow(dt)) periodOutMinor += t.amountMinor;
          }
        }
        cashSummary = {
          availableCash: fromMinorUnits(openingMinor + allInMinor - allOutMinor, cur),
          cashIn: fromMinorUnits(periodInMinor, cur),
          cashOut: fromMinorUnits(periodOutMinor, cur),
        };
      }

      // COD & Shipping metrics
      const codOrders = periodOrders.filter(
        (o) => o.codDueMinor > 0 || String(o.paymentMethod || "").toLowerCase().includes("cod"),
      );
      const codConfirmed = codOrders.filter((o) => o.codConfirmationStatus === "confirmed").length;
      const closedShipments = deliveredPeriod.length + returnedPeriod.length;
      const deliverySuccessRate =
        closedShipments > 0 ? Math.round((deliveredPeriod.length / closedShipments) * 1000) / 10 : null;

      return {
        success: true,
        currencyCode: cur,
        period: {
          label: window.label,
          from: window.from ? window.from.toISOString().slice(0, 10) : null,
          to: window.to.toISOString().slice(0, 10),
        },
        kpis: {
          grossSales: fromMinorUnits(grossPlacedMinor, cur),
          deliveredSales: fromMinorUnits(deliveredSalesMinor, cur),
          netRevenue: fromMinorUnits(netRevenueMinor, cur),
          refunds: fromMinorUnits(refundTotalMinor, cur),
          priorDeliveredSales: fromMinorUnits(priorDeliveredSalesMinor, cur),
          salesChangePct: window.priorFrom ? pctChange(deliveredSalesMinor, priorDeliveredSalesMinor) : null,
          totalOrders: periodOrders.length,
          priorTotalOrders: priorOrders.length,
          ordersChangePct: window.priorFrom ? pctChange(periodOrders.length, priorOrders.length) : null,
          deliveredOrders: deliveredPeriod.length,
          returnedOrders: returnedPeriod.length,
          cancelledOrders: cancelledPeriod.length,
          pendingOrders:
            statusCounts.pending + statusCounts.awaiting_confirmation + statusCounts.confirmed + statusCounts.processing,
          averageOrderValue: fromMinorUnits(aovMinor, cur),
          totalCustomers: custRows.length,
          newCustomersInPeriod: custRows.filter((c) => inWindow(c.createdAt)).length,
          totalProducts: prodRows.filter((p) => p.status !== "archived").length,
          lowStockCount,
          outOfStockCount,
          missingCostCount,
          codOrdersCount: codOrders.length,
          codConfirmedCount: codConfirmed,
          deliverySuccessRate,
        },
        statusCounts,
        salesByDay,
        topProducts,
        topCities,
        lowStockProducts: lowStockProducts.slice(0, 10),
        recentOrders: allOrders.slice(0, 12).map((o) => ({
          id: o.id,
          orderNumber: o.orderNumber,
          customer: o.shippingSnapshot?.fullName || "Guest",
          city: o.shippingSnapshot?.city || "",
          status: o.orderStatus,
          paymentStatus: o.paymentStatus,
          total: fromMinorUnits(o.totalMinor, o.currencyCode),
          currencyCode: o.currencyCode,
          createdAt: o.createdAt,
        })),
        pixelSummary: {
          configured: hasPixelId && hasCapiToken,
          hasPixelId,
          hasCapiToken,
          totalEvents: periodEvents.length,
          counts: eventCounts,
          capiDeliveryRate: capiAttempted > 0 ? Math.round((capiSent / capiAttempted) * 1000) / 10 : null,
        },
        cashSummary,
      };
    });
  }
}
