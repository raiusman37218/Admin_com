import { randomUUID } from "node:crypto";
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpException,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Query,
} from "@nestjs/common";
import { and, asc, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  fromMinorUnits,
  hasPermission,
  isCancelledOrderStatus,
  isDeliveredOrderStatus,
  isReturnedOrderStatus,
  toMinorUnits,
} from "@commerce-os/shared";
import { AuditService } from "../../common/audit.service";
import { CryptoService } from "../../common/crypto.service";
import { CurrentTenant, TenantContext } from "../../common/decorators/current-tenant.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { RedisService } from "../../common/redis.service";
import { assertStoreAllowed, buildStoreScopeCondition } from "../../common/tenant-scope";
import {
  computeTotpCode,
  consumeRecoveryCode,
  decodeBase32,
  generateBase32Secret,
  generateRecoveryCodes,
  verifyTotpCode,
  verifyTotpCodeWithStep,
} from "../../common/totp";
import { DatabaseService } from "../../db";
import {
  categories,
  courierAccounts,
  courierSettlements,
  customers,
  financeAccounts,
  financeSettings,
  financeTransactions,
  fxRates,
  inventoryLevels,
  inventoryLocations,
  marketingCampaigns,
  notifications,
  orderItems,
  orderReturnItems,
  orderReturns,
  orders,
  payments,
  pixelEvents,
  products,
  productVariants,
  refunds,
  sessions,
  settlementBatches,
  settlementBatchItems,
  stores,
  supplierBills,
  taxRates,
  users,
} from "../../db/schema";
import { computeCustomerMetrics, isCodOrderRow, orderBelongsToCustomer } from "../orders/crm-ops.controller";

export { generateBase32Secret, decodeBase32, computeTotpCode, verifyTotpCode };

// Default USD->Currency reference rates when a custom workspace fx_rates override isn't set
const DEFAULT_USD_FX: Record<string, number> = {
  USD: 1,
  PKR: 278.5,
  EUR: 0.92,
  GBP: 0.79,
  AED: 3.6725,
  SAR: 3.75,
  CAD: 1.36,
  AUD: 1.52,
  INR: 83.5,
};

export function buildFxRateMap(
  rows: Array<{ baseCurrency: string; quoteCurrency: string; rateMicros: number }>,
): Map<string, number> {
  const map = new Map<string, number>();
  for (const r of rows) {
    const base = String(r.baseCurrency || "USD").toUpperCase();
    const quote = String(r.quoteCurrency || "USD").toUpperCase();
    const rate = Number(r.rateMicros || 1_000_000) / 1_000_000;
    if (rate > 0) {
      map.set(`${base}->${quote}`, rate);
      map.set(`${quote}->${base}`, 1 / rate);
    }
  }
  return map;
}

export function convertCurrencyMajor(
  amountMajor: number,
  fromCurrency: string,
  toCurrency: string,
  fxMap?: Map<string, number>,
): number {
  const from = String(fromCurrency || "USD").toUpperCase();
  const to = String(toCurrency || "USD").toUpperCase();
  if (!Number.isFinite(amountMajor) || amountMajor === 0 || from === to) {
    return Math.round((Number(amountMajor) || 0) * 100) / 100;
  }

  const direct = fxMap?.get(`${from}->${to}`);
  if (direct && direct > 0) {
    return Math.round(amountMajor * direct * 100) / 100;
  }

  // Convert via USD bridge
  const fromToUsd = fxMap?.get(`${from}->USD`) ?? (DEFAULT_USD_FX[from] ? 1 / DEFAULT_USD_FX[from] : 1);
  const usdToTarget = fxMap?.get(`USD->${to}`) ?? (DEFAULT_USD_FX[to] || 1);
  return Math.round(amountMajor * fromToUsd * usdToTarget * 100) / 100;
}

const RecordPaymentSchema = z.object({
  orderId: z.string().uuid(),
  amount: z.number().positive(),
  method: z.enum(["cod", "bank_transfer", "card", "wallet", "cash"]).optional().default("bank_transfer"),
  provider: z.string().trim().max(80).optional().default("manual"),
  reference: z.string().trim().max(160).optional().default(""),
  accountId: z.string().uuid().optional().nullable(),
  notes: z.string().trim().max(500).optional().default(""),
});

const SaveTaxRateSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(120),
  code: z.string().trim().min(1).max(30).optional().default("GST"),
  countryCode: z.string().trim().min(2).max(3).optional().default("PK"),
  region: z.string().trim().max(100).optional().default(""),
  ratePct: z.number().min(0).max(100),
  isInclusive: z.boolean().optional().default(true),
  isActive: z.boolean().optional().default(true),
});

const SaveFxRateSchema = z.object({
  baseCurrency: z.string().trim().length(3),
  quoteCurrency: z.string().trim().length(3),
  rate: z.number().positive(),
});

const ReconcileBatchSchema = z.object({
  accountId: z.string().uuid().optional().nullable(),
  receivedAmount: z.number().min(0).optional(),
  notes: z.string().trim().max(500).optional().default(""),
});

const CreateNotificationSchema = z.object({
  category: z.enum(["order", "cod", "inventory", "shipping", "finance", "security"]).optional().default("order"),
  severity: z.enum(["info", "warning", "critical", "success"]).optional().default("info"),
  scope: z.enum(["team", "personal"]).optional().default("team"),
  title: z.string().trim().min(1).max(180),
  body: z.string().trim().max(1000).optional().default(""),
  actionUrl: z.string().trim().max(240).optional().default("/"),
});

const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(10).max(128),
});

function resolvePeriodDates(periodRaw?: string, fromQ?: string, toQ?: string) {
  const now = new Date();
  const end = new Date(now);
  end.setHours(23, 59, 59, 999);
  const p = String(periodRaw || "30").trim().toLowerCase();

  if (p === "custom" && fromQ && toQ) {
    const from = new Date(`${fromQ.slice(0, 10)}T00:00:00.000Z`);
    const to = new Date(`${toQ.slice(0, 10)}T23:59:59.999Z`);
    const span = Math.max(86_400_000, to.getTime() - from.getTime());
    return {
      label: `${fromQ.slice(0, 10)} to ${toQ.slice(0, 10)}`,
      from,
      to,
      priorFrom: new Date(from.getTime() - span),
      priorTo: new Date(from.getTime() - 1),
    };
  }
  if (p === "today" || p === "1") {
    const from = new Date(now);
    from.setHours(0, 0, 0, 0);
    return {
      label: "Today",
      from,
      to: end,
      priorFrom: new Date(from.getTime() - 86_400_000),
      priorTo: new Date(from.getTime() - 1),
    };
  }
  if (p === "7" || p === "7d") {
    const from = new Date(now.getTime() - 6 * 86_400_000);
    from.setHours(0, 0, 0, 0);
    return {
      label: "Last 7 Days",
      from,
      to: end,
      priorFrom: new Date(from.getTime() - 7 * 86_400_000),
      priorTo: new Date(from.getTime() - 1),
    };
  }
  if (p === "90" || p === "90d") {
    const from = new Date(now.getTime() - 89 * 86_400_000);
    from.setHours(0, 0, 0, 0);
    return {
      label: "Last 90 Days",
      from,
      to: end,
      priorFrom: new Date(from.getTime() - 90 * 86_400_000),
      priorTo: new Date(from.getTime() - 1),
    };
  }
  if (p === "all") {
    return { label: "All Time", from: null, to: end, priorFrom: null, priorTo: null };
  }
  const from = new Date(now.getTime() - 29 * 86_400_000);
  from.setHours(0, 0, 0, 0);
  return {
    label: "Last 30 Days",
    from,
    to: end,
    priorFrom: new Date(from.getTime() - 30 * 86_400_000),
    priorTo: new Date(from.getTime() - 1),
  };
}

function pctDelta(curr: number, prev: number): number {
  if (prev === 0) return curr > 0 ? 100 : 0;
  return Math.round(((curr - prev) / Math.abs(prev)) * 1000) / 10;
}

@Controller("api/v1")
export class Phase3AnalyticsAndFinanceController {
  constructor(
    private readonly dbService: DatabaseService,
    private readonly audit: AuditService,
    private readonly crypto: CryptoService,
    private readonly redis: RedisService,
  ) {}

  // =========================================================================
  // 1. 11-REPORT ANALYTICS SUITE + MULTI-CURRENCY CONSOLIDATION
  // =========================================================================

  @Get("analytics/reports")
  @RequirePermissions("dashboard:read")
  async getAnalyticsSuite(
    @CurrentTenant() tenant: TenantContext,
    @Query("period") periodQ?: string,
    @Query("from") fromQ?: string,
    @Query("to") toQ?: string,
    @Query("currency") targetCurrencyQ?: string,
  ) {
    const window = resolvePeriodDates(periodQ, fromQ, toQ);
    const baseCur = (targetCurrencyQ || tenant.storeCurrency || tenant.defaultCurrency || "USD").toUpperCase();
    const canReadFinance = hasPermission(
      tenant.roleSlug,
      tenant.permissions,
      "finance:read",
      tenant.isPlatformSuperAdmin,
    );

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const orderScope = buildStoreScopeCondition(orders.workspaceId, orders.storeId, tenant);
      const prodScope = buildStoreScopeCondition(products.workspaceId, products.storeId, tenant);
      const varScope = buildStoreScopeCondition(productVariants.workspaceId, productVariants.storeId, tenant);
      const levelScope = buildStoreScopeCondition(inventoryLevels.workspaceId, inventoryLevels.storeId, tenant);
      const custScope = buildStoreScopeCondition(customers.workspaceId, customers.storeId, tenant);
      const catScope = buildStoreScopeCondition(categories.workspaceId, categories.storeId, tenant);
      const returnScope = buildStoreScopeCondition(orderReturns.workspaceId, orderReturns.storeId, tenant);
      const refundScope = buildStoreScopeCondition(refunds.workspaceId, refunds.storeId, tenant);
      const campaignScope = buildStoreScopeCondition(marketingCampaigns.workspaceId, marketingCampaigns.storeId, tenant);
      const txScope = buildStoreScopeCondition(financeTransactions.workspaceId, financeTransactions.storeId, tenant);
      const pixelScope = buildStoreScopeCondition(pixelEvents.workspaceId, pixelEvents.storeId, tenant);

      const [
        allOrders,
        prodRows,
        variantRows,
        levelRows,
        custRows,
        catRows,
        returnRows,
        returnItemRows,
        refundRows,
        campaignRows,
        txRows,
        fxRows,
        taxRows,
        settlementRows,
        courierAccRows,
        pixelRows,
        [finSettings],
      ] = await Promise.all([
        tx
          .select()
          .from(orders)
          .where(and(orderScope, isNull(orders.archivedAt)))
          .orderBy(desc(orders.createdAt)),
        tx.select().from(products).where(prodScope),
        tx.select().from(productVariants).where(varScope),
        tx.select().from(inventoryLevels).where(levelScope),
        tx.select().from(customers).where(custScope),
        tx.select().from(categories).where(catScope),
        tx.select().from(orderReturns).where(returnScope),
        tx.select().from(orderReturnItems).where(eq(orderReturnItems.workspaceId, tenant.workspaceId)),
        tx.select().from(refunds).where(refundScope),
        tx.select().from(marketingCampaigns).where(campaignScope),
        canReadFinance
          ? tx
              .select()
              .from(financeTransactions)
              .where(and(txScope, eq(financeTransactions.voided, false)))
          : Promise.resolve([]),
        tx.select().from(fxRates).where(eq(fxRates.workspaceId, tenant.workspaceId)),
        tx
          .select()
          .from(taxRates)
          .where(and(eq(taxRates.workspaceId, tenant.workspaceId), eq(taxRates.isActive, true))),
        canReadFinance
          ? tx.select().from(courierSettlements).where(eq(courierSettlements.workspaceId, tenant.workspaceId))
          : Promise.resolve([]),
        tx.select().from(courierAccounts).where(eq(courierAccounts.workspaceId, tenant.workspaceId)),
        tx.select().from(pixelEvents).where(pixelScope).limit(1000),
        tx.select().from(financeSettings).where(eq(financeSettings.workspaceId, tenant.workspaceId)).limit(1),
      ]);

      const fxMap = buildFxRateMap(fxRows);
      const toBase = (minorAmount: number, rowCur?: string | null) => {
        const c = (rowCur || baseCur).toUpperCase();
        const major = fromMinorUnits(minorAmount, c);
        return convertCurrencyMajor(major, c, baseCur, fxMap);
      };

      const inWin = (d: Date) => (!window.from || d >= window.from) && d <= window.to;
      const inPrior = (d: Date) =>
        Boolean(window.priorFrom && window.priorTo && d >= window.priorFrom && d <= window.priorTo);

      const periodOrders = allOrders.filter((o) => inWin(o.placedAt || o.createdAt));
      const priorOrders = allOrders.filter((o) => inPrior(o.placedAt || o.createdAt));

      const orderIds = periodOrders.map((o) => o.id);
      const orderItemRows =
        orderIds.length > 0 ? await tx.select().from(orderItems).where(inArray(orderItems.orderId, orderIds)) : [];
      const itemsByOrder = new Map<string, typeof orderItemRows>();
      for (const it of orderItemRows) {
        if (!itemsByOrder.has(it.orderId)) itemsByOrder.set(it.orderId, []);
        itemsByOrder.get(it.orderId)!.push(it);
      }

      // --- REPORT 1: SALES & NET REVENUE OVER TIME ---
      const dayMap = new Map<
        string,
        { date: string; orders: number; grossSales: number; deliveredRevenue: number; refunds: number; netRevenue: number }
      >();
      for (const o of periodOrders) {
        const dt = (o.placedAt || o.createdAt).toISOString().slice(0, 10);
        const bucket = dayMap.get(dt) || {
          date: dt,
          orders: 0,
          grossSales: 0,
          deliveredRevenue: 0,
          refunds: 0,
          netRevenue: 0,
        };
        bucket.orders += 1;
        const val = toBase(o.totalMinor, o.currencyCode);
        if (!isCancelledOrderStatus(o.orderStatus)) bucket.grossSales = Math.round((bucket.grossSales + val) * 100) / 100;
        if (isDeliveredOrderStatus(o.orderStatus, o.courierNormalizedStatus)) {
          bucket.deliveredRevenue = Math.round((bucket.deliveredRevenue + val) * 100) / 100;
        }
        dayMap.set(dt, bucket);
      }

      const periodRefunds = refundRows.filter((r) => inWin(r.createdAt));
      for (const rf of periodRefunds) {
        const dt = rf.createdAt.toISOString().slice(0, 10);
        const bucket = dayMap.get(dt) || {
          date: dt,
          orders: 0,
          grossSales: 0,
          deliveredRevenue: 0,
          refunds: 0,
          netRevenue: 0,
        };
        bucket.refunds = Math.round((bucket.refunds + toBase(rf.amountMinor, rf.currencyCode)) * 100) / 100;
        dayMap.set(dt, bucket);
      }

      const salesSeries = [...dayMap.values()]
        .sort((a, b) => a.date.localeCompare(b.date))
        .map((d) => ({
          ...d,
          netRevenue: Math.round(Math.max(0, d.deliveredRevenue - d.refunds) * 100) / 100,
        }));

      const currGross = periodOrders
        .filter((o) => !isCancelledOrderStatus(o.orderStatus))
        .reduce((s, o) => s + toBase(o.totalMinor, o.currencyCode), 0);
      const prevGross = priorOrders
        .filter((o) => !isCancelledOrderStatus(o.orderStatus))
        .reduce((s, o) => s + toBase(o.totalMinor, o.currencyCode), 0);

      const currDelivered = periodOrders
        .filter((o) => isDeliveredOrderStatus(o.orderStatus, o.courierNormalizedStatus))
        .reduce((s, o) => s + toBase(o.totalMinor, o.currencyCode), 0);
      const prevDelivered = priorOrders
        .filter((o) => isDeliveredOrderStatus(o.orderStatus, o.courierNormalizedStatus))
        .reduce((s, o) => s + toBase(o.totalMinor, o.currencyCode), 0);

      const totalRefundedBase = periodRefunds.reduce((s, r) => s + toBase(r.amountMinor, r.currencyCode), 0);

      const salesOverTime = {
        grossSales: Math.round(currGross * 100) / 100,
        priorGrossSales: Math.round(prevGross * 100) / 100,
        grossSalesChangePct: pctDelta(currGross, prevGross),
        deliveredRevenue: Math.round(currDelivered * 100) / 100,
        priorDeliveredRevenue: Math.round(prevDelivered * 100) / 100,
        deliveredChangePct: pctDelta(currDelivered, prevDelivered),
        refunds: Math.round(totalRefundedBase * 100) / 100,
        netRevenue: Math.round(Math.max(0, currDelivered - totalRefundedBase) * 100) / 100,
        totalOrders: periodOrders.length,
        priorOrders: priorOrders.length,
        ordersChangePct: pctDelta(periodOrders.length, priorOrders.length),
        series: salesSeries,
      };

      // --- REPORT 2: ORDER FUNNEL & FULFILLMENT CONVERSION ---
      const placedCount = periodOrders.length;
      const confirmedCount = periodOrders.filter(
        (o) => !isCancelledOrderStatus(o.orderStatus) && o.orderStatus !== "draft" && o.orderStatus !== "pending_confirmation",
      ).length;
      const shippedCount = periodOrders.filter(
        (o) =>
          Boolean(o.courierTrackingNumber) ||
          ["shipped", "in_transit", "out_for_delivery", "delivered", "rto", "returned"].includes(o.orderStatus),
      ).length;
      const deliveredCount = periodOrders.filter((o) =>
        isDeliveredOrderStatus(o.orderStatus, o.courierNormalizedStatus),
      ).length;
      const rtoCount = periodOrders.filter((o) => isReturnedOrderStatus(o.orderStatus, o.courierNormalizedStatus)).length;
      const cancelledCount = periodOrders.filter((o) => isCancelledOrderStatus(o.orderStatus)).length;

      const pctOfPlaced = (n: number) => (placedCount > 0 ? Math.round((n / placedCount) * 1000) / 10 : 0);
      const orderFunnel = {
        stages: [
          { stage: "Placed Orders", count: placedCount, conversionPct: 100 },
          { stage: "Confirmed / Verified", count: confirmedCount, conversionPct: pctOfPlaced(confirmedCount) },
          { stage: "Dispatched / Booked", count: shippedCount, conversionPct: pctOfPlaced(shippedCount) },
          { stage: "Delivered", count: deliveredCount, conversionPct: pctOfPlaced(deliveredCount) },
          { stage: "Returned / RTO", count: rtoCount, conversionPct: pctOfPlaced(rtoCount) },
          { stage: "Cancelled", count: cancelledCount, conversionPct: pctOfPlaced(cancelledCount) },
        ],
      };

      // --- REPORT 3: COD VS PREPAID & RTO BY CITY ---
      const cityStats = new Map<
        string,
        {
          city: string;
          totalOrders: number;
          codOrders: number;
          prepaidOrders: number;
          delivered: number;
          rtoCount: number;
          revenue: number;
        }
      >();
      for (const o of periodOrders) {
        if (isCancelledOrderStatus(o.orderStatus)) continue;
        const city = String(o.shippingSnapshot?.city || "Unspecified").trim() || "Unspecified";
        const row = cityStats.get(city) || {
          city,
          totalOrders: 0,
          codOrders: 0,
          prepaidOrders: 0,
          delivered: 0,
          rtoCount: 0,
          revenue: 0,
        };
        row.totalOrders += 1;
        if (isCodOrderRow(o)) row.codOrders += 1;
        else row.prepaidOrders += 1;
        if (isDeliveredOrderStatus(o.orderStatus, o.courierNormalizedStatus)) row.delivered += 1;
        if (isReturnedOrderStatus(o.orderStatus, o.courierNormalizedStatus)) row.rtoCount += 1;
        row.revenue = Math.round((row.revenue + toBase(o.totalMinor, o.currencyCode)) * 100) / 100;
        cityStats.set(city, row);
      }
      const codAndRtoByCity = [...cityStats.values()]
        .sort((a, b) => b.totalOrders - a.totalOrders)
        .map((c) => {
          const closed = c.delivered + c.rtoCount;
          return {
            ...c,
            rtoRatePct: closed > 0 ? Math.round((c.rtoCount / closed) * 1000) / 10 : 0,
          };
        });

      // --- REPORT 4: PRODUCT & SKU PERFORMANCE ---
      const prodMap = new Map(prodRows.map((p) => [p.id, p]));
      const catMap = new Map(catRows.map((c) => [c.id, c.name]));
      const skuPerf = new Map<
        string,
        {
          key: string;
          productId: string | null;
          title: string;
          sku: string;
          category: string;
          unitsSold: number;
          returnedUnits: number;
          revenue: number;
          cogs: number;
        }
      >();

      for (const o of periodOrders) {
        if (isCancelledOrderStatus(o.orderStatus)) continue;
        const items = itemsByOrder.get(o.id) || [];
        for (const it of items) {
          const prod = it.productId ? prodMap.get(it.productId) : undefined;
          const catName =
            (prod?.primaryCategoryId ? catMap.get(prod.primaryCategoryId) : undefined) ||
            String((prod?.attributes as Record<string, unknown> | undefined)?.category || "General");
          const key = it.sku || it.productId || it.title;
          const entry = skuPerf.get(key) || {
            key,
            productId: it.productId,
            title: it.title,
            sku: it.sku || prod?.skuPrefix || "—",
            category: catName,
            unitsSold: 0,
            returnedUnits: 0,
            revenue: 0,
            cogs: 0,
          };
          entry.unitsSold += it.quantity;
          entry.returnedUnits += it.qtyReturned;
          entry.revenue += toBase(it.lineTotalMinor, o.currencyCode);
          const unitCostMinor = it.unitCostMinor > 0 ? it.unitCostMinor : prod?.costTotalMinor || 0;
          entry.cogs += toBase(unitCostMinor * it.quantity, o.currencyCode);
          skuPerf.set(key, entry);
        }
      }

      const productPerformance = [...skuPerf.values()]
        .map((p) => {
          const grossProfit = Math.round((p.revenue - p.cogs) * 100) / 100;
          const marginPct = p.revenue > 0 ? Math.round((grossProfit / p.revenue) * 1000) / 10 : 0;
          const returnRatePct = p.unitsSold > 0 ? Math.round((p.returnedUnits / p.unitsSold) * 1000) / 10 : 0;
          return {
            ...p,
            revenue: Math.round(p.revenue * 100) / 100,
            cogs: Math.round(p.cogs * 100) / 100,
            grossProfit,
            marginPct,
            returnRatePct,
          };
        })
        .sort((a, b) => b.revenue - a.revenue);

      // --- REPORT 5: CATEGORY & COLLECTION BREAKDOWN ---
      const catAgg = new Map<
        string,
        { category: string; unitsSold: number; revenue: number; cogs: number; grossProfit: number }
      >();
      const totalProdRev = productPerformance.reduce((s, p) => s + p.revenue, 0);
      for (const p of productPerformance) {
        const row = catAgg.get(p.category) || {
          category: p.category,
          unitsSold: 0,
          revenue: 0,
          cogs: 0,
          grossProfit: 0,
        };
        row.unitsSold += p.unitsSold;
        row.revenue = Math.round((row.revenue + p.revenue) * 100) / 100;
        row.cogs = Math.round((row.cogs + p.cogs) * 100) / 100;
        row.grossProfit = Math.round((row.grossProfit + p.grossProfit) * 100) / 100;
        catAgg.set(p.category, row);
      }
      const categoryBreakdown = [...catAgg.values()]
        .sort((a, b) => b.revenue - a.revenue)
        .map((c) => ({
          ...c,
          sharePct: totalProdRev > 0 ? Math.round((c.revenue / totalProdRev) * 1000) / 10 : 0,
        }));

      // --- REPORT 6: INVENTORY VALUATION & DEAD-STOCK AGING ---
      const levelByVar = new Map<string, { onHand: number; reserved: number; damaged: number; threshold: number }>();
      for (const lv of levelRows) {
        const cur = levelByVar.get(lv.variantId) || {
          onHand: 0,
          reserved: 0,
          damaged: 0,
          threshold: lv.lowStockThreshold,
        };
        cur.onHand += lv.onHand;
        cur.reserved += lv.reserved;
        cur.damaged += lv.damaged;
        levelByVar.set(lv.variantId, cur);
      }

      let totalOnHand = 0;
      let totalReserved = 0;
      let totalDamaged = 0;
      let totalCostVal = 0;
      let totalRetailVal = 0;

      const soldSkuSet = new Set(productPerformance.filter((p) => p.unitsSold > 0).map((p) => p.sku));
      const inventoryItems = variantRows.map((v) => {
        const prod = prodMap.get(v.productId);
        const lv = levelByVar.get(v.id) || { onHand: 0, reserved: 0, damaged: 0, threshold: 5 };
        const available = Math.max(0, lv.onHand - lv.reserved);
        const cur = prod?.currencyCode || baseCur;
        const unitCost = toBase(v.costMinor > 0 ? v.costMinor : prod?.costTotalMinor || 0, cur);
        const unitPrice = toBase(v.priceMinor > 0 ? v.priceMinor : prod?.basePriceMinor || 0, cur);
        const costVal = Math.round(lv.onHand * unitCost * 100) / 100;
        const retailVal = Math.round(lv.onHand * unitPrice * 100) / 100;

        totalOnHand += lv.onHand;
        totalReserved += lv.reserved;
        totalDamaged += lv.damaged;
        totalCostVal += costVal;
        totalRetailVal += retailVal;

        const isDeadStock = lv.onHand > 0 && !soldSkuSet.has(v.sku);
        return {
          variantId: v.id,
          sku: v.sku,
          title: `${prod?.title || "Product"} — ${v.title}`,
          onHand: lv.onHand,
          reserved: lv.reserved,
          available,
          damaged: lv.damaged,
          unitCost,
          unitPrice,
          costValuation: costVal,
          retailValuation: retailVal,
          status: available <= 0 ? "Out of Stock" : available <= lv.threshold ? "Low Stock" : isDeadStock ? "Dead Stock (0 sales)" : "Healthy",
        };
      });

      const inventoryValuation = {
        totalSkus: variantRows.length,
        onHandUnits: totalOnHand,
        reservedUnits: totalReserved,
        availableUnits: Math.max(0, totalOnHand - totalReserved),
        damagedUnits: totalDamaged,
        costValuation: Math.round(totalCostVal * 100) / 100,
        retailValuation: Math.round(totalRetailVal * 100) / 100,
        projectedProfit: Math.round(Math.max(0, totalRetailVal - totalCostVal) * 100) / 100,
        items: inventoryItems.sort((a, b) => b.retailValuation - a.retailValuation).slice(0, 60),
      };

      // --- REPORT 7: CUSTOMER COHORTS, REPEAT RATE & LTV ---
      const enrichedCustomers = custRows.map((c) => {
        const matched = allOrders.filter((o) => orderBelongsToCustomer(o, c));
        const m = computeCustomerMetrics(c, matched, baseCur);
        return {
          id: c.id,
          fullName: c.fullName,
          phone: c.phone || "",
          city: c.city || "",
          ordersCount: m.ordersCount,
          lifetimeValue: convertCurrencyMajor(m.lifetimeValue, c.currencyCode || baseCur, baseCur, fxMap),
          codReliabilityPct: m.codReliabilityPct,
          segments: m.computedSegments,
        };
      });
      const repeatCount = enrichedCustomers.filter((c) => c.ordersCount >= 2).length;
      const oneTimeCount = enrichedCustomers.filter((c) => c.ordersCount === 1).length;
      const vipCount = enrichedCustomers.filter((c) => c.segments.includes("VIP")).length;
      const atRiskCount = enrichedCustomers.filter((c) => c.segments.includes("At-Risk COD")).length;

      const customerCohorts = {
        totalCustomers: enrichedCustomers.length,
        repeatCustomers: repeatCount,
        oneTimeCustomers: oneTimeCount,
        repeatRatePct:
          enrichedCustomers.length > 0 ? Math.round((repeatCount / enrichedCustomers.length) * 1000) / 10 : 0,
        vipCount,
        atRiskCount,
        topCustomers: [...enrichedCustomers].sort((a, b) => b.lifetimeValue - a.lifetimeValue).slice(0, 15),
      };

      // --- REPORT 8: COURIER SLA & PERFORMANCE ---
      const accById = new Map(courierAccRows.map((a) => [a.id, a]));
      const carrierAgg = new Map<
        string,
        {
          carrier: string;
          shipments: number;
          delivered: number;
          inTransit: number;
          rtoOrFailed: number;
          delayedCount: number;
          codVolume: number;
        }
      >();
      const nowMs = Date.now();
      for (const o of periodOrders) {
        if (!o.courierTrackingNumber && !o.courierAccountId) continue;
        const acc = o.courierAccountId ? accById.get(o.courierAccountId) : undefined;
        const carrierName = acc?.name || o.courierProvider || "Manual";
        const row = carrierAgg.get(carrierName) || {
          carrier: carrierName,
          shipments: 0,
          delivered: 0,
          inTransit: 0,
          rtoOrFailed: 0,
          delayedCount: 0,
          codVolume: 0,
        };
        row.shipments += 1;
        if (isDeliveredOrderStatus(o.orderStatus, o.courierNormalizedStatus)) row.delivered += 1;
        else if (isReturnedOrderStatus(o.orderStatus, o.courierNormalizedStatus) || o.courierNormalizedStatus === "failed")
          row.rtoOrFailed += 1;
        else row.inTransit += 1;

        const refMs = (o.courierLastSyncedAt || o.createdAt).getTime();
        if (
          !isDeliveredOrderStatus(o.orderStatus, o.courierNormalizedStatus) &&
          !isReturnedOrderStatus(o.orderStatus, o.courierNormalizedStatus) &&
          nowMs - refMs > 5 * 86_400_000
        ) {
          row.delayedCount += 1;
        }
        row.codVolume = Math.round((row.codVolume + toBase(o.codDueMinor, o.currencyCode)) * 100) / 100;
        carrierAgg.set(carrierName, row);
      }

      const courierSla = [...carrierAgg.values()].map((c) => {
        const closed = c.delivered + c.rtoOrFailed;
        return {
          ...c,
          deliverySuccessPct: closed > 0 ? Math.round((c.delivered / closed) * 1000) / 10 : 100,
        };
      });

      // --- REPORT 9: MARKETING SPEND, ROAS & PIXEL ATTRIBUTION ---
      const periodCampaigns = campaignRows.filter((c) => inWin(new Date(`${c.occurredOn}T12:00:00Z`)));
      const campaignsList = periodCampaigns.map((c) => {
        const spend = toBase(c.spendMinor, c.currencyCode);
        const rev = toBase(c.attributedSalesMinor, c.currencyCode);
        const roas = spend > 0 ? Math.round((rev / spend) * 100) / 100 : 0;
        const cpa = c.newCustomers > 0 ? Math.round((spend / c.newCustomers) * 100) / 100 : 0;
        return {
          id: c.id,
          name: c.name,
          platform: c.platform,
          occurredOn: c.occurredOn,
          spend,
          attributedRevenue: rev,
          newCustomers: c.newCustomers,
          roas,
          cpa,
        };
      });
      const totalAdSpend = campaignsList.reduce((s, c) => s + c.spend, 0);
      const totalAttrRev = campaignsList.reduce((s, c) => s + c.attributedRevenue, 0);
      const blendedRoas = totalAdSpend > 0 ? Math.round((salesOverTime.deliveredRevenue / totalAdSpend) * 100) / 100 : 0;

      const marketingRoas = {
        totalSpend: Math.round(totalAdSpend * 100) / 100,
        attributedRevenue: Math.round(totalAttrRev * 100) / 100,
        campaignRoas: totalAdSpend > 0 ? Math.round((totalAttrRev / totalAdSpend) * 100) / 100 : 0,
        blendedRoas,
        pixelEventsCount: pixelRows.length,
        campaigns: campaignsList,
      };

      // --- REPORT 10: RETURNS & REFUND REASON BREAKDOWN ---
      const periodReturns = returnRows.filter((r) => inWin(r.createdAt));
      const reasonCounts = new Map<string, number>();
      const resolutionCounts: Record<string, number> = { refund: 0, exchange: 0, store_credit: 0 };
      for (const r of periodReturns) {
        const reason = (r.returnReason || "Unspecified").trim();
        reasonCounts.set(reason, (reasonCounts.get(reason) || 0) + 1);
        const resType = r.resolutionType || "refund";
        resolutionCounts[resType] = (resolutionCounts[resType] || 0) + 1;
      }
      const restockedUnits = returnItemRows
        .filter((i) => i.qcOutcome === "restock" && i.processed)
        .reduce((s, i) => s + i.quantity, 0);
      const damagedReturnUnits = returnItemRows
        .filter((i) => i.qcOutcome === "damaged" && i.processed)
        .reduce((s, i) => s + i.quantity, 0);

      const returnsBreakdown = {
        totalReturns: periodReturns.length,
        returnRatePct:
          periodOrders.length > 0 ? Math.round((periodReturns.length / periodOrders.length) * 1000) / 10 : 0,
        totalRefunded: salesOverTime.refunds,
        restockedUnits,
        damagedUnits: damagedReturnUnits,
        byResolution: resolutionCounts,
        topReasons: [...reasonCounts.entries()]
          .map(([reason, count]) => ({ reason, count }))
          .sort((a, b) => b.count - a.count),
      };

      // --- REPORT 11: ACCRUAL P&L, TAX SUMMARY & ORDER-LEVEL PROFITABILITY ---
      const activeTaxRateBps = taxRows[0]?.rateBps ?? 0;
      const taxInclusive = taxRows[0]?.isInclusive ?? true;
      const defaultDeliveryCost = finSettings ? toBase(finSettings.deliveryExpenseMinor, baseCur) : 0;
      const defaultPackagingCost = finSettings ? toBase(finSettings.packagingExpenseMinor, baseCur) : 0;
      const settlementByOrder = new Map(settlementRows.map((s) => [s.orderId, s]));

      let totalDiscounts = 0;
      let totalCogsDelivered = 0;
      let totalCourierFees = 0;
      let totalTaxEstimated = 0;

      const allOrderProfitability = periodOrders
        .filter((o) => !isCancelledOrderStatus(o.orderStatus))
        .map((o) => {
          const rev = toBase(o.totalMinor, o.currencyCode);
          const disc = toBase(o.discountMinor, o.currencyCode);
          totalDiscounts += disc;

          const items = itemsByOrder.get(o.id) || [];
          const itemComputedCogs = items.reduce((s, it) => {
            const p = it.productId ? prodMap.get(it.productId) : undefined;
            const unitCost = it.unitCostMinor > 0 ? it.unitCostMinor : p?.costTotalMinor || 0;
            return s + toBase(unitCost * it.quantity, o.currencyCode);
          }, 0);
          const orderCogs =
            o.cogsSnapshotMinor !== null &&
            o.cogsSnapshotMinor !== undefined &&
            (o.cogsSnapshotMinor > 0 || itemComputedCogs === 0)
              ? toBase(o.cogsSnapshotMinor, o.currencyCode)
              : itemComputedCogs;

          const stl = settlementByOrder.get(o.id);
          const courierFee = stl
            ? toBase(stl.transactionFeeMinor + stl.transactionTaxMinor + stl.reversalFeeMinor, stl.currencyCode)
            : defaultDeliveryCost + defaultPackagingCost;

          const taxAmt =
            activeTaxRateBps > 0
              ? taxInclusive
                ? rev - rev / (1 + activeTaxRateBps / 10000)
                : (rev * activeTaxRateBps) / 10000
              : 0;

          const delivered = isDeliveredOrderStatus(o.orderStatus, o.courierNormalizedStatus);
          if (delivered) {
            totalCogsDelivered += orderCogs;
            totalCourierFees += courierFee;
            totalTaxEstimated += taxAmt;
          }

          const netProfit = Math.round((rev - orderCogs - courierFee - (taxInclusive ? taxAmt : 0)) * 100) / 100;
          const marginPct = rev > 0 ? Math.round((netProfit / rev) * 1000) / 10 : 0;

          return {
            orderId: o.id,
            orderNumber: o.orderNumber,
            date: (o.placedAt || o.createdAt).toISOString().slice(0, 10),
            customer: o.shippingSnapshot?.fullName || "Customer",
            status: o.orderStatus,
            revenue: Math.round(rev * 100) / 100,
            cogs: Math.round(orderCogs * 100) / 100,
            courierFee: Math.round(courierFee * 100) / 100,
            estimatedTax: Math.round(taxAmt * 100) / 100,
            netProfit,
            marginPct,
          };
        });

      const orderProfitability = allOrderProfitability.slice(0, 120);

      const periodOpEx = txRows
        .filter(
          (t) =>
            t.cashDirection === "out" &&
            t.entryType !== "internal_transfer" &&
            t.entryType !== "transfer_out" &&
            t.entryType !== "transfer_in" &&
            t.entryType !== "customer_refund" &&
            inWin(new Date(`${t.occurredOn}T12:00:00Z`)),
        )
        .reduce((s, t) => s + toBase(t.amountMinor, t.currencyCode), 0);

      const netRev = salesOverTime.netRevenue;
      const grossProfit = Math.round((netRev - totalCogsDelivered) * 100) / 100;
      const grossMarginPct = netRev > 0 ? Math.round((grossProfit / netRev) * 1000) / 10 : 0;
      const netOperatingProfit =
        Math.round((grossProfit - totalCourierFees - totalAdSpend - periodOpEx - (taxInclusive ? totalTaxEstimated : 0)) * 100) /
        100;
      const netMarginPct = netRev > 0 ? Math.round((netOperatingProfit / netRev) * 1000) / 10 : 0;

      const pnlAndTaxSummary = {
        currencyCode: baseCur,
        grossSales: salesOverTime.grossSales,
        discounts: Math.round(totalDiscounts * 100) / 100,
        deliveredRevenue: salesOverTime.deliveredRevenue,
        refunds: salesOverTime.refunds,
        netRevenue: netRev,
        cogs: Math.round(totalCogsDelivered * 100) / 100,
        grossProfit,
        grossMarginPct,
        courierFees: Math.round(totalCourierFees * 100) / 100,
        marketingSpend: Math.round(totalAdSpend * 100) / 100,
        operatingExpenses: Math.round(periodOpEx * 100) / 100,
        estimatedTax: Math.round(totalTaxEstimated * 100) / 100,
        activeTaxLabel: taxRows[0] ? `${taxRows[0].name} (${taxRows[0].rateBps / 100}%)` : "No active tax rule (0%)",
        netOperatingProfit,
        netMarginPct,
        orderProfitability,
      };

      return {
        success: true,
        currencyCode: baseCur,
        canReadFinance,
        period: {
          label: window.label,
          from: window.from ? window.from.toISOString().slice(0, 10) : null,
          to: window.to.toISOString().slice(0, 10),
        },
        reports: {
          salesOverTime,
          orderFunnel,
          codAndRtoByCity,
          productPerformance,
          categoryBreakdown,
          inventoryValuation,
          customerCohorts,
          courierSla,
          marketingRoas,
          returnsBreakdown,
          pnlAndTaxSummary: canReadFinance
            ? pnlAndTaxSummary
            : {
                restricted: true,
                grossSales: salesOverTime.grossSales,
                discounts: Math.round(totalDiscounts * 100) / 100,
                deliveredRevenue: salesOverTime.deliveredRevenue,
                refunds: salesOverTime.refunds,
                netRevenue: netRev,
                cogs: null,
                grossProfit: null,
                grossMarginPct: null,
                courierFees: null,
                marketingSpend: null,
                operatingExpenses: null,
                estimatedTax: null,
                activeTaxLabel: "Restricted (requires finance:read)",
                netOperatingProfit: null,
                netMarginPct: null,
                orderProfitability: [],
              },
        },
      };
    });
  }

  // =========================================================================
  // 2. FINANCIAL COMPLETENESS: PAYMENTS, TAX RATES, FX & SETTLEMENT RECON
  // =========================================================================

  @Get("finance/completeness")
  @RequirePermissions("finance:read")
  async getFinanceCompleteness(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const orderScope = buildStoreScopeCondition(orders.workspaceId, orders.storeId, tenant);
      const paymentScope = buildStoreScopeCondition(payments.workspaceId, payments.storeId, tenant);
      const [paymentRows, taxRows, fxRows, batchRows, settlementRows, accRows, orderRows] = await Promise.all([
        tx
          .select()
          .from(payments)
          .where(paymentScope)
          .orderBy(desc(payments.paidAt))
          .limit(100),
        tx
          .select()
          .from(taxRates)
          .where(
            and(
              eq(taxRates.workspaceId, tenant.workspaceId),
              tenant.storeId
                ? or(eq(taxRates.storeId, tenant.storeId), isNull(taxRates.storeId))
                : tenant.allowedStoreIds
                  ? or(inArray(taxRates.storeId, tenant.allowedStoreIds), isNull(taxRates.storeId))
                  : undefined,
            ),
          )
          .orderBy(asc(taxRates.createdAt)),
        tx.select().from(fxRates).where(eq(fxRates.workspaceId, tenant.workspaceId)).orderBy(asc(fxRates.baseCurrency)),
        tx
          .select()
          .from(settlementBatches)
          .where(eq(settlementBatches.workspaceId, tenant.workspaceId))
          .orderBy(desc(settlementBatches.createdAt))
          .limit(50),
        tx
          .select()
          .from(courierSettlements)
          .where(eq(courierSettlements.workspaceId, tenant.workspaceId))
          .orderBy(desc(courierSettlements.updatedAt))
          .limit(100),
        tx
          .select()
          .from(financeAccounts)
          .where(and(eq(financeAccounts.workspaceId, tenant.workspaceId), eq(financeAccounts.isActive, true)))
          .orderBy(asc(financeAccounts.sortOrder)),
        tx.select().from(orders).where(orderScope).orderBy(desc(orders.createdAt)).limit(100),
      ]);

      const orderMap = new Map(orderRows.map((o) => [o.id, o]));
      const cur = tenant.storeCurrency || tenant.defaultCurrency || "USD";

      return {
        currencyCode: cur,
        accounts: accRows.map((a) => ({ id: a.id, name: a.name, kind: a.kind, currencyCode: a.currencyCode })),
        recentOrders: orderRows.slice(0, 50).map((o) => ({
          id: o.id,
          orderNumber: o.orderNumber,
          customer: o.shippingSnapshot?.fullName || "Customer",
          total: fromMinorUnits(o.totalMinor, o.currencyCode || cur),
          currencyCode: o.currencyCode || cur,
          paymentStatus: o.paymentStatus,
        })),
        payments: paymentRows.map((p) => ({
          ...p,
          orderNumber: orderMap.get(p.orderId)?.orderNumber || p.reference || "—",
          amount: fromMinorUnits(p.amountMinor, p.currencyCode),
        })),
        taxRates: taxRows.map((t) => ({
          ...t,
          ratePct: t.rateBps / 100,
        })),
        fxRates: fxRows.map((f) => ({
          ...f,
          rate: Number(f.rateMicros) / 1_000_000,
        })),
        defaultFxReference: DEFAULT_USD_FX,
        settlementBatches: batchRows.map((b) => ({
          ...b,
          expectedGross: fromMinorUnits(b.expectedGrossMinor, b.currencyCode || cur),
          expectedBank: fromMinorUnits(b.expectedBankMinor, b.currencyCode || cur),
          bankReceived: fromMinorUnits(b.bankReceivedMinor, b.currencyCode || cur),
          discrepancy: fromMinorUnits(b.expectedBankMinor - b.bankReceivedMinor, b.currencyCode || cur),
        })),
        unsettledCodCount: settlementRows.filter((s) => !s.courierSettled).length,
      };
    });
  }

  @Post("finance/payments")
  @RequirePermissions("finance:write")
  async recordOrderPayment(@CurrentTenant() tenant: TenantContext, @Body() rawBody: unknown) {
    const parsed = RecordPaymentSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || "Invalid payment payload.");
    }
    const input = parsed.data;

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [order] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, input.orderId), eq(orders.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!order) throw new NotFoundException("Order not found.");
      assertStoreAllowed(tenant, order.storeId);

      const cur = order.currencyCode || tenant.storeCurrency || "USD";
      const amountMinor = toMinorUnits(input.amount, cur);

      const [targetAcc] = input.accountId
        ? await tx
            .select()
            .from(financeAccounts)
            .where(and(eq(financeAccounts.id, input.accountId), eq(financeAccounts.workspaceId, tenant.workspaceId)))
            .limit(1)
        : await tx
            .select()
            .from(financeAccounts)
            .where(and(eq(financeAccounts.workspaceId, tenant.workspaceId), eq(financeAccounts.isActive, true)))
            .orderBy(asc(financeAccounts.sortOrder))
            .limit(1);

      let finTxId: string | null = null;
      if (targetAcc) {
        const [finTx] = await tx
          .insert(financeTransactions)
          .values({
            workspaceId: tenant.workspaceId,
            storeId: order.storeId,
            accountId: targetAcc.id,
            entryType: "order_payment",
            cashDirection: "in",
            title: `Order payment — ${order.orderNumber} (${input.method})`,
            category: "Order Payment",
            currencyCode: cur,
            amountMinor,
            occurredOn: new Date().toISOString().slice(0, 10),
            reference: input.reference || order.orderNumber,
            counterparty: order.shippingSnapshot?.fullName || "",
            note: input.notes,
            source: "payments_ledger",
            orderId: order.id,
            createdBy: tenant.userId,
          })
          .returning();
        finTxId = finTx.id;
      }

      const [payment] = await tx
        .insert(payments)
        .values({
          workspaceId: tenant.workspaceId,
          storeId: order.storeId,
          orderId: order.id,
          customerId: order.customerId,
          amountMinor,
          currencyCode: cur,
          method: input.method,
          provider: input.provider,
          reference: input.reference || order.orderNumber,
          accountId: targetAcc?.id || null,
          financeTransactionId: finTxId,
          status: "captured",
          notes: input.notes,
          createdBy: tenant.userId,
        })
        .returning();

      const allPayments = await tx
        .select({ amountMinor: payments.amountMinor })
        .from(payments)
        .where(
          and(
            eq(payments.orderId, order.id),
            eq(payments.workspaceId, tenant.workspaceId),
            eq(payments.status, "captured"),
          ),
        );
      const totalCapturedPaymentsMinor = allPayments.reduce((s, p) => s + Number(p.amountMinor || 0), 0);
      const verifiedAdvanceMinor = order.advanceVerifiedAt ? Number(order.advancePaidMinor || 0) : 0;
      const cumulativePaidMinor = totalCapturedPaymentsMinor + verifiedAdvanceMinor;

      const nextStatus = cumulativePaidMinor >= order.totalMinor ? "Paid" : "Partially Paid";
      await tx
        .update(orders)
        .set({ paymentStatus: nextStatus, updatedAt: new Date() })
        .where(eq(orders.id, order.id));

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: order.storeId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "finance.payment_recorded",
          entityType: "payment",
          entityId: payment.id,
          newValue: { orderNumber: order.orderNumber, amountMinor, method: input.method },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return { success: true, payment };
    });
  }

  @Post("finance/tax-rates")
  @RequirePermissions("finance:write")
  async saveTaxRate(@CurrentTenant() tenant: TenantContext, @Body() rawBody: unknown) {
    const parsed = SaveTaxRateSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || "Invalid tax rate.");
    }
    const input = parsed.data;
    const rateBps = Math.round(input.ratePct * 100);

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      if (input.id) {
        const [updated] = await tx
          .update(taxRates)
          .set({
            name: input.name,
            code: input.code.toUpperCase(),
            countryCode: input.countryCode.toUpperCase(),
            region: input.region,
            rateBps,
            isInclusive: input.isInclusive,
            isActive: input.isActive,
            updatedAt: new Date(),
          })
          .where(and(eq(taxRates.id, input.id), eq(taxRates.workspaceId, tenant.workspaceId)))
          .returning();
        return { success: true, taxRate: updated };
      }

      const [created] = await tx
        .insert(taxRates)
        .values({
          workspaceId: tenant.workspaceId,
          storeId: tenant.storeId,
          name: input.name,
          code: input.code.toUpperCase(),
          countryCode: input.countryCode.toUpperCase(),
          region: input.region,
          rateBps,
          isInclusive: input.isInclusive,
          isActive: input.isActive,
        })
        .returning();

      return { success: true, taxRate: created };
    });
  }

  @Delete("finance/tax-rates/:id")
  @RequirePermissions("finance:write")
  async deleteTaxRate(@CurrentTenant() tenant: TenantContext, @Param("id") id: string) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      await tx.delete(taxRates).where(and(eq(taxRates.id, id), eq(taxRates.workspaceId, tenant.workspaceId)));
      return { success: true };
    });
  }

  @Post("finance/fx-rates")
  @RequirePermissions("finance:write")
  async saveFxRate(@CurrentTenant() tenant: TenantContext, @Body() rawBody: unknown) {
    const parsed = SaveFxRateSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || "Invalid FX rate.");
    }
    const input = parsed.data;
    const base = input.baseCurrency.toUpperCase();
    const quote = input.quoteCurrency.toUpperCase();
    const rateMicros = Math.round(input.rate * 1_000_000);

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [existing] = await tx
        .select()
        .from(fxRates)
        .where(
          and(
            eq(fxRates.workspaceId, tenant.workspaceId),
            eq(fxRates.baseCurrency, base),
            eq(fxRates.quoteCurrency, quote),
          ),
        )
        .limit(1);

      if (existing) {
        const [updated] = await tx
          .update(fxRates)
          .set({ rateMicros, updatedBy: tenant.userId, updatedAt: new Date() })
          .where(eq(fxRates.id, existing.id))
          .returning();
        return { success: true, fxRate: updated };
      }

      const [created] = await tx
        .insert(fxRates)
        .values({
          workspaceId: tenant.workspaceId,
          baseCurrency: base,
          quoteCurrency: quote,
          rateMicros,
          updatedBy: tenant.userId,
        })
        .returning();
      return { success: true, fxRate: created };
    });
  }

  @Post("finance/reconcile-batch/:batchId")
  @RequirePermissions("finance:reconcile")
  async reconcileSettlementBatch(
    @CurrentTenant() tenant: TenantContext,
    @Param("batchId") batchId: string,
    @Body() rawBody: unknown,
  ) {
    const parsed = ReconcileBatchSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException("Invalid reconciliation payload.");
    }
    const input = parsed.data;

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      await tx.execute(
        sql`SELECT id, status FROM settlement_batches WHERE id = ${batchId} AND workspace_id = ${tenant.workspaceId} FOR UPDATE`,
      );
      const [batch] = await tx
        .select()
        .from(settlementBatches)
        .where(and(eq(settlementBatches.id, batchId), eq(settlementBatches.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!batch) throw new NotFoundException("Settlement batch not found.");
      if (batch.status === "reconciled" || batch.status === "voided") {
        throw new ConflictException(`Settlement batch "${batch.batchNumber}" has already been ${batch.status}.`);
      }

      const cur = batch.currencyCode || tenant.storeCurrency || "USD";
      const receivedMinor =
        input.receivedAmount !== undefined ? toMinorUnits(input.receivedAmount, cur) : batch.expectedBankMinor;

      const matchingSettlements = await tx
        .select()
        .from(courierSettlements)
        .where(
          and(
            eq(courierSettlements.workspaceId, tenant.workspaceId),
            or(
              eq(courierSettlements.cprNumber1, batch.batchNumber),
              eq(courierSettlements.cprNumber2, batch.batchNumber),
            ),
          ),
        );
      const expectedGrossMinor =
        matchingSettlements.reduce((s, p) => s + p.invoicePaymentMinor, 0) || batch.expectedGrossMinor;
      const expectedBankMinor =
        matchingSettlements.reduce((s, p) => s + p.expectedNetMinor, 0) || batch.expectedBankMinor;

      const [updated] = await tx
        .update(settlementBatches)
        .set({
          expectedGrossMinor,
          expectedBankMinor,
          bankReceivedMinor: receivedMinor,
          bankReceivedDate: new Date().toISOString().slice(0, 10),
          status: "reconciled",
          notes: input.notes || batch.notes,
          updatedAt: new Date(),
        })
        .where(eq(settlementBatches.id, batch.id))
        .returning();

      if (matchingSettlements.length > 0) {
        await tx
          .delete(settlementBatchItems)
          .where(
            and(
              eq(settlementBatchItems.workspaceId, tenant.workspaceId),
              eq(settlementBatchItems.batchId, batch.id),
            ),
          );
        await tx.insert(settlementBatchItems).values(
          matchingSettlements.map((s) => ({
            workspaceId: tenant.workspaceId,
            batchId: batch.id,
            settlementId: s.id,
            expectedNetMinor: s.expectedNetMinor,
            allocatedReceivedMinor: s.expectedNetMinor,
            carriedForwardMinor: 0,
          })),
        );
        await tx
          .update(courierSettlements)
          .set({ paymentStatus: "reconciled", courierSettled: true, updatedAt: new Date() })
          .where(
            and(
              eq(courierSettlements.workspaceId, tenant.workspaceId),
              inArray(
                courierSettlements.id,
                matchingSettlements.map((s) => s.id),
              ),
            ),
          );
      }

      const [acc] = input.accountId
        ? await tx
            .select()
            .from(financeAccounts)
            .where(and(eq(financeAccounts.id, input.accountId), eq(financeAccounts.workspaceId, tenant.workspaceId)))
            .limit(1)
        : await tx
            .select()
            .from(financeAccounts)
            .where(and(eq(financeAccounts.workspaceId, tenant.workspaceId), eq(financeAccounts.isActive, true)))
            .orderBy(asc(financeAccounts.sortOrder))
            .limit(1);

      if (acc && receivedMinor > 0) {
        await tx.insert(financeTransactions).values({
          workspaceId: tenant.workspaceId,
          storeId: tenant.storeId,
          accountId: acc.id,
          entryType: "courier_bank_receipt",
          cashDirection: "in",
          title: `Reconciled COD settlement — ${batch.batchNumber}`,
          category: "Courier Payout",
          currencyCode: cur,
          amountMinor: receivedMinor,
          occurredOn: new Date().toISOString().slice(0, 10),
          reference: batch.batchNumber,
          counterparty: batch.courierProvider,
          note: input.notes || "Phase 3 bank reconciliation",
          source: "settlement_batch",
          createdBy: tenant.userId,
        });
      }

      return { success: true, batch: updated };
    });
  }

  // =========================================================================
  // 3. REAL-TIME NOTIFICATIONS & OPERATIONAL ALERTS CENTER
  // =========================================================================

  @Get("notifications")
  @RequirePermissions("dashboard:read")
  async listNotifications(@CurrentTenant() tenant: TenantContext) {
    const canReadFinance = hasPermission(
      tenant.roleSlug,
      tenant.permissions,
      "finance:read",
      tenant.isPlatformSuperAdmin,
    );

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const orderScope = buildStoreScopeCondition(orders.workspaceId, orders.storeId, tenant);
      const levelScope = buildStoreScopeCondition(inventoryLevels.workspaceId, inventoryLevels.storeId, tenant);
      const notifStoreFilter = tenant.storeId
        ? or(eq(notifications.storeId, tenant.storeId), isNull(notifications.storeId))
        : tenant.allowedStoreIds
          ? or(inArray(notifications.storeId, tenant.allowedStoreIds), isNull(notifications.storeId))
          : undefined;
      const notifUserFilter = or(eq(notifications.userId, tenant.userId), isNull(notifications.userId));

      const [stored, recentOrders, levels, bills] = await Promise.all([
        tx
          .select()
          .from(notifications)
          .where(and(eq(notifications.workspaceId, tenant.workspaceId), notifUserFilter, notifStoreFilter))
          .orderBy(desc(notifications.createdAt))
          .limit(40),
        tx
          .select()
          .from(orders)
          .where(and(orderScope, isNull(orders.archivedAt)))
          .orderBy(desc(orders.createdAt))
          .limit(100),
        tx.select().from(inventoryLevels).where(levelScope),
        canReadFinance
          ? tx
              .select()
              .from(supplierBills)
              .where(eq(supplierBills.workspaceId, tenant.workspaceId))
          : Promise.resolve([]),
      ]);

      // Live operational alerts synthesized from real workspace state
      const liveAlerts: Array<{
        id: string;
        category: string;
        severity: string;
        title: string;
        body: string;
        actionUrl: string;
        isRead: boolean;
        isLiveAlert: boolean;
        createdAt: Date;
      }> = [];

      const pendingCod = recentOrders.filter(
        (o) => isCodOrderRow(o) && o.codConfirmationStatus === "pending" && o.orderStatus !== "cancelled",
      );
      if (pendingCod.length > 0) {
        liveAlerts.push({
          id: "live-cod-pending",
          category: "cod",
          severity: "warning",
          title: `${pendingCod.length} COD Order(s) Awaiting Buyer Verification`,
          body: `Review high-value or first-time COD orders in the COD Queue before booking shipments.`,
          actionUrl: "/orders/cod",
          isRead: false,
          isLiveAlert: true,
          createdAt: pendingCod[0].createdAt,
        });
      }

      const ndrOrders = recentOrders.filter((o) =>
        ["attempted", "on_hold", "failed"].includes(o.courierNormalizedStatus),
      );
      if (ndrOrders.length > 0) {
        liveAlerts.push({
          id: "live-ndr-exceptions",
          category: "shipping",
          severity: "critical",
          title: `${ndrOrders.length} Shipment Exception(s) / NDR Action Required`,
          body: `Resolve failed delivery attempts or schedule reattempts in the Unified Shipping Hub.`,
          actionUrl: "/shipping",
          isRead: false,
          isLiveAlert: true,
          createdAt: new Date(),
        });
      }

      const lowStockCount = levels.filter((lv) => Math.max(0, lv.onHand - lv.reserved) <= lv.lowStockThreshold).length;
      if (lowStockCount > 0) {
        liveAlerts.push({
          id: "live-low-stock",
          category: "inventory",
          severity: "warning",
          title: `${lowStockCount} SKU Location(s) at or Below Low-Stock Threshold`,
          body: `Replenish stock or create a Purchase Order to prevent stockouts.`,
          actionUrl: "/inventory",
          isRead: false,
          isLiveAlert: true,
          createdAt: new Date(),
        });
      }

      if (canReadFinance) {
        const unpaidBills = bills.filter((b) => b.status !== "paid" && b.status !== "voided");
        if (unpaidBills.length > 0) {
          liveAlerts.push({
            id: "live-supplier-bills",
            category: "finance",
            severity: "info",
            title: `${unpaidBills.length} Open Supplier Payable Bill(s)`,
            body: `Review upcoming vendor bill due dates in Finances.`,
            actionUrl: "/finances",
            isRead: false,
            isLiveAlert: true,
            createdAt: new Date(),
          });
        }
      }

      const unreadStored = stored.filter((n) => !n.isRead).length;
      return {
        unreadCount: unreadStored + liveAlerts.length,
        liveAlerts,
        notifications: stored,
      };
    });
  }

  @Post("notifications")
  @RequirePermissions("dashboard:read")
  async createNotification(@CurrentTenant() tenant: TenantContext, @Body() rawBody: unknown) {
    const parsed = CreateNotificationSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || "Invalid notification.");
    }
    const input = parsed.data;

    const created = await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [row] = await tx
        .insert(notifications)
        .values({
          workspaceId: tenant.workspaceId,
          storeId: tenant.storeId,
          userId: input.scope === "personal" ? tenant.userId : null,
          category: input.category,
          severity: input.severity,
          title: input.title,
          body: input.body,
          actionUrl: input.actionUrl,
        })
        .returning();
      return row;
    });

    await this.redis.publishTenantEvent({
      id: randomUUID(),
      workspaceId: tenant.workspaceId,
      storeId: tenant.storeId,
      userId: created.userId,
      type: "notification.created",
      payload: { notification: created },
      occurredAt: new Date().toISOString(),
    });

    return { success: true, notification: created };
  }

  @Post("notifications/read")
  @RequirePermissions("dashboard:read")
  async markNotificationsRead(
    @CurrentTenant() tenant: TenantContext,
    @Body() body: { id?: string; all?: boolean },
  ) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const userFilter = or(eq(notifications.userId, tenant.userId), isNull(notifications.userId));
      const storeFilter = tenant.storeId
        ? or(eq(notifications.storeId, tenant.storeId), isNull(notifications.storeId))
        : tenant.allowedStoreIds
          ? or(inArray(notifications.storeId, tenant.allowedStoreIds), isNull(notifications.storeId))
          : undefined;

      if (body.all) {
        await tx
          .update(notifications)
          .set({ isRead: true, readAt: new Date() })
          .where(
            and(
              eq(notifications.workspaceId, tenant.workspaceId),
              eq(notifications.isRead, false),
              userFilter,
              storeFilter,
            ),
          );
      } else if (body.id) {
        await tx
          .update(notifications)
          .set({ isRead: true, readAt: new Date() })
          .where(
            and(
              eq(notifications.id, body.id),
              eq(notifications.workspaceId, tenant.workspaceId),
              userFilter,
              storeFilter,
            ),
          );
      }
      return { success: true };
    });
  }

  // =========================================================================
  // 4. ACCOUNT SECURITY (PASSWORD, 2FA/TOTP) & GUIDED ONBOARDING CHECKLIST
  // =========================================================================

  @Get("security/onboarding")
  @RequirePermissions("dashboard:read")
  async getSecurityAndOnboarding(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [userRows, storeRows, locRows, prodRows, courierRows, accRows, orderRows] = await Promise.all([
        tx.select().from(users).where(eq(users.id, tenant.userId)).limit(1),
        tx.select().from(stores).where(eq(stores.workspaceId, tenant.workspaceId)),
        tx.select().from(inventoryLocations).where(eq(inventoryLocations.workspaceId, tenant.workspaceId)),
        tx.select({ id: products.id }).from(products).where(eq(products.workspaceId, tenant.workspaceId)).limit(5),
        tx
          .select({ id: courierAccounts.id })
          .from(courierAccounts)
          .where(eq(courierAccounts.workspaceId, tenant.workspaceId)),
        tx
          .select({ id: financeAccounts.id })
          .from(financeAccounts)
          .where(eq(financeAccounts.workspaceId, tenant.workspaceId)),
        tx.select({ id: orders.id }).from(orders).where(eq(orders.workspaceId, tenant.workspaceId)).limit(5),
      ]);

      const user = userRows[0];
      const checklist = [
        {
          id: "store",
          title: "Configure Store & Base Currency",
          completed: storeRows.length > 0,
          actionUrl: "/settings",
        },
        {
          id: "warehouse",
          title: "Set Up Primary Warehouse Location",
          completed: locRows.length > 0,
          actionUrl: "/inventory",
        },
        {
          id: "products",
          title: "Add Your First Product / SKU",
          completed: prodRows.length > 0,
          actionUrl: "/products",
        },
        {
          id: "finance",
          title: "Configure Cash & Bank Accounts",
          completed: accRows.length > 0,
          actionUrl: "/finances",
        },
        {
          id: "courier",
          title: "Connect Shipping Carrier & Routing",
          completed: courierRows.length > 0,
          actionUrl: "/shipping",
        },
        {
          id: "order",
          title: "Create or Sync Your First Order",
          completed: orderRows.length > 0,
          actionUrl: "/orders",
        },
      ];

      const completedSteps = checklist.filter((c) => c.completed).length;
      return {
        security: {
          userId: user?.id || tenant.userId,
          email: user?.email || tenant.email,
          name: user?.name || tenant.name,
          twoFactorEnabled: Boolean(user?.twoFactorEnabled),
          hasPendingTotp: Boolean(user?.totpSecretEncrypted),
          recoveryCodesRemaining: Array.isArray(user?.twoFactorRecoveryCodesHash)
            ? user.twoFactorRecoveryCodesHash.length
            : 0,
          lastLoginAt: user?.lastLoginAt || null,
        },
        onboarding: {
          completedSteps,
          totalSteps: checklist.length,
          completionPct: Math.round((completedSteps / checklist.length) * 100),
          checklist,
        },
      };
    });
  }

  @Post("security/change-password")
  @RequirePermissions("dashboard:read")
  async changePassword(@CurrentTenant() tenant: TenantContext, @Body() rawBody: unknown) {
    if (!tenant.sessionId) {
      throw new ForbiddenException("Password changes require an interactive browser session.");
    }
    const limit = await this.redis.checkRateLimit("security:password", tenant.userId, 5, 900);
    if (!limit.allowed) {
      throw new HttpException("Too many password change attempts. Try again later.", HttpStatus.TOO_MANY_REQUESTS);
    }

    const parsed = ChangePasswordSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || "Invalid password input.");
    }
    const input = parsed.data;
    const nextHash = await this.crypto.hashPasswordAsync(input.newPassword);

    return this.dbService.withPlatformScope(async (tx) => {
      const [user] = await tx.select().from(users).where(eq(users.id, tenant.userId)).limit(1);
      if (!user) throw new NotFoundException("User account not found.");

      const valid = await this.crypto.verifyPasswordAsync(input.currentPassword, user.passwordHash);
      if (!valid) {
        throw new BadRequestException("Current password is incorrect.");
      }

      await tx
        .update(users)
        .set({
          passwordHash: nextHash,
          updatedAt: new Date(),
        })
        .where(eq(users.id, user.id));

      // Revoke all other active sessions for this user upon password change
      await tx
        .update(sessions)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(sessions.userId, user.id),
            ne(sessions.id, tenant.sessionId!),
            isNull(sessions.revokedAt),
          ),
        );

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "auth.password_changed",
          entityType: "user",
          entityId: user.id,
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return { success: true, revokedOtherSessions: true };
    });
  }

  @Post("security/2fa/setup")
  @RequirePermissions("dashboard:read")
  async setupTwoFactor(
    @CurrentTenant() tenant: TenantContext,
    @Body() body: { currentPassword?: string } = {},
  ) {
    if (!tenant.sessionId) {
      throw new ForbiddenException("2FA setup requires an interactive browser session.");
    }
    const limit = await this.redis.checkRateLimit("security:2fa:setup", tenant.userId, 5, 900);
    if (!limit.allowed) {
      throw new HttpException("Too many 2FA setup attempts. Try again later.", HttpStatus.TOO_MANY_REQUESTS);
    }

    const secret = generateBase32Secret(20); // 160-bit RFC 4226 secret
    const encrypted = this.crypto.encryptJson({ secret });
    const issuer = encodeURIComponent("CommerceOS");
    const label = encodeURIComponent(tenant.email || "admin");
    const otpauthUrl = `otpauth://totp/${issuer}:${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;

    await this.dbService.withPlatformScope(async (tx) => {
      const [user] = await tx.select().from(users).where(eq(users.id, tenant.userId)).limit(1);
      if (!user) throw new NotFoundException("User account not found.");

      // If 2FA is already enabled, require current password before rotating TOTP secret
      if (user.twoFactorEnabled) {
        const pwd = String(body?.currentPassword || "");
        if (!pwd || !(await this.crypto.verifyPasswordAsync(pwd, user.passwordHash))) {
          throw new BadRequestException(
            "Current password is required to reconfigure an active 2FA secret.",
          );
        }
      }

      await tx
        .update(users)
        .set({ totpSecretEncrypted: encrypted, updatedAt: new Date() })
        .where(eq(users.id, tenant.userId));
    });

    return {
      success: true,
      secret,
      otpauthUrl,
    };
  }

  @Post("security/2fa/enable")
  @RequirePermissions("dashboard:read")
  async enableTwoFactor(@CurrentTenant() tenant: TenantContext, @Body() body: { code?: string }) {
    if (!tenant.sessionId) {
      throw new ForbiddenException("2FA activation requires an interactive browser session.");
    }
    const limit = await this.redis.checkRateLimit("security:2fa:enable", tenant.userId, 10, 900);
    if (!limit.allowed) {
      throw new HttpException("Too many 2FA verification attempts. Try again later.", HttpStatus.TOO_MANY_REQUESTS);
    }

    const code = String(body?.code || "").trim();
    return this.dbService.withPlatformScope(async (tx) => {
      const [user] = await tx.select().from(users).where(eq(users.id, tenant.userId)).limit(1);
      if (!user || !user.totpSecretEncrypted) {
        throw new BadRequestException("Run 2FA setup first to generate a TOTP secret.");
      }

      const { secret } = this.crypto.decryptJson<{ secret: string }>(user.totpSecretEncrypted);
      const matchedStep = verifyTotpCodeWithStep(
        secret,
        code,
        Math.floor(Date.now() / 1000),
        user.totpLastUsedStep,
      );
      if (matchedStep === null) {
        throw new BadRequestException("Invalid 6-digit authenticator code. Check your device clock and try again.");
      }

      const recovery = generateRecoveryCodes(8);

      await tx
        .update(users)
        .set({
          twoFactorEnabled: true,
          totpLastUsedStep: matchedStep,
          twoFactorRecoveryCodesHash: recovery.hashes,
          updatedAt: new Date(),
        })
        .where(eq(users.id, user.id));

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "auth.2fa_enabled",
          entityType: "user",
          entityId: user.id,
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return {
        success: true,
        twoFactorEnabled: true,
        recoveryCodes: recovery.plain, // Displayed once — store safely!
      };
    });
  }

  @Post("security/2fa/disable")
  @RequirePermissions("dashboard:read")
  async disableTwoFactor(
    @CurrentTenant() tenant: TenantContext,
    @Body() body: { password?: string; code?: string } = {},
  ) {
    if (!tenant.sessionId) {
      throw new ForbiddenException("Disabling 2FA requires an interactive browser session.");
    }
    const limit = await this.redis.checkRateLimit("security:2fa:disable", tenant.userId, 5, 900);
    if (!limit.allowed) {
      throw new HttpException("Too many 2FA disable attempts. Try again later.", HttpStatus.TOO_MANY_REQUESTS);
    }

    const password = String(body?.password || "");
    const code = String(body?.code || "").trim();
    if (!password) {
      throw new BadRequestException("Current password is required to disable 2FA.");
    }

    return this.dbService.withPlatformScope(async (tx) => {
      const [user] = await tx.select().from(users).where(eq(users.id, tenant.userId)).limit(1);
      if (!user) throw new NotFoundException("User account not found.");

      const passwordValid = await this.crypto.verifyPasswordAsync(password, user.passwordHash);
      if (!passwordValid) {
        throw new BadRequestException("Current password is incorrect.");
      }

      if (user.twoFactorEnabled && user.totpSecretEncrypted) {
        if (!code) {
          throw new BadRequestException("A valid 6-digit authenticator code or recovery code is required to disable 2FA.");
        }
        const { secret } = this.crypto.decryptJson<{ secret: string }>(user.totpSecretEncrypted);
        const matchedStep = verifyTotpCodeWithStep(
          secret,
          code,
          Math.floor(Date.now() / 1000),
          user.totpLastUsedStep,
        );
        if (matchedStep === null) {
          const recovery = consumeRecoveryCode(code, user.twoFactorRecoveryCodesHash);
          if (!recovery.matched) {
            throw new BadRequestException("Invalid 2FA authenticator or recovery code.");
          }
        }
      }

      await tx
        .update(users)
        .set({
          twoFactorEnabled: false,
          totpSecretEncrypted: null,
          twoFactorRecoveryCodesHash: [],
          totpLastUsedStep: null,
          updatedAt: new Date(),
        })
        .where(eq(users.id, tenant.userId));

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "auth.2fa_disabled",
          entityType: "user",
          entityId: tenant.userId,
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return { success: true, twoFactorEnabled: false };
    });
  }
}
