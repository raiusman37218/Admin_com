import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Optional,
  Param,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import {
  fromMinorUnits,
  isCancelledOrderStatus,
  isDeliveredOrderStatus,
  isReturnedOrderStatus,
  toMinorUnits,
} from "@commerce-os/shared";
import { AuditService } from "../../common/audit.service";
import { CryptoService } from "../../common/crypto.service";
import { CurrentTenant, TenantContext } from "../../common/decorators/current-tenant.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { assertStoreAllowed, buildStoreScopeCondition } from "../../common/tenant-scope";
import { DatabaseService } from "../../db";
import { CodRiskShieldService, type JevCodAssessment } from "./cod-risk-shield.service";
import {
  codVerifications,
  customerAddresses,
  customerCommunications,
  customers,
  customerSegments,
  financeAccounts,
  financeTransactions,
  inventoryLevels,
  inventoryLocations,
  inventoryMovements,
  messagingAccounts,
  orderItems,
  orderReturnItems,
  orderReturns,
  orders,
  products,
  productVariants,
  refunds,
  storeCreditTransactions,
  stores,
} from "../../db/schema";

const AddressInputSchema = z.object({
  label: z.string().trim().min(1).max(60).optional().default("Shipping"),
  fullName: z.string().trim().min(1).max(150),
  phone: z.string().trim().max(40).optional().default(""),
  line1: z.string().trim().min(1).max(300),
  line2: z.string().trim().max(200).optional().default(""),
  city: z.string().trim().min(1).max(120),
  state: z.string().trim().max(120).optional().default(""),
  postalCode: z.string().trim().max(40).optional().default(""),
  countryCode: z.string().trim().min(2).max(3).optional().default("US"),
  isDefault: z.boolean().optional().default(false),
});

const CommunicationInputSchema = z.object({
  channel: z.enum(["call", "whatsapp", "sms", "email", "note"]).optional().default("note"),
  direction: z.enum(["outbound", "inbound", "internal"]).optional().default("outbound"),
  outcome: z.enum(["confirmed", "no_answer", "callback", "rejected", "info"]).optional().default("info"),
  summary: z.string().trim().min(1).max(2000),
  orderId: z.string().uuid().optional().nullable(),
});

const SegmentInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  slug: z.string().trim().min(1).max(100).optional(),
  description: z.string().trim().max(300).optional().default(""),
  rules: z
    .object({
      minOrders: z.number().int().min(0).optional(),
      minLtv: z.number().min(0).optional(),
      maxCodReliability: z.number().min(0).max(100).optional(),
      minDaysInactive: z.number().int().min(0).optional(),
      requiredTag: z.string().trim().max(60).optional(),
      isBlocked: z.boolean().optional(),
    })
    .optional()
    .default({}),
});

const MergeCustomersSchema = z.object({
  primaryId: z.string().uuid(),
  duplicateIds: z.array(z.string().uuid()).min(1).max(25),
});

const CodActionSchema = z.object({
  action: z.enum(["confirm", "no_answer", "callback_requested", "reject_cancel", "send_prompt"]),
  channel: z.enum(["call", "whatsapp", "sms", "email", "note"]).optional().default("call"),
  note: z.string().trim().max(1000).optional().default(""),
  reason: z.string().trim().max(300).optional().default(""),
});

const MessagingAccountSchema = z.object({
  id: z.string().uuid().optional(),
  provider: z.enum(["whatsapp_cloud", "twilio_sms", "wati", "custom_webhook"]),
  name: z.string().trim().min(1).max(120),
  status: z.enum(["active", "paused"]).optional().default("active"),
  credentials: z.record(z.string(), z.string()).optional().default({}),
  templates: z
    .object({
      codConfirmation: z.string().max(1000).optional(),
      orderShipped: z.string().max(1000).optional(),
      deliveryFailed: z.string().max(1000).optional(),
    })
    .optional()
    .default({}),
});

const CreateReturnSchema = z.object({
  orderId: z.string().uuid(),
  resolutionType: z.enum(["refund", "exchange", "store_credit"]).optional().default("refund"),
  reason: z.string().trim().min(1).max(500),
  items: z
    .array(
      z.object({
        orderItemId: z.string().uuid().optional().nullable(),
        productId: z.string().uuid().optional().nullable(),
        variantId: z.string().uuid().optional().nullable(),
        title: z.string().trim().min(1).max(200),
        sku: z.string().trim().max(80).optional().default(""),
        quantity: z.number().int().min(1).max(1000),
        unitPrice: z.number().min(0).optional().default(0),
      }),
    )
    .optional(),
});

const InspectReturnSchema = z.object({
  items: z
    .array(
      z.object({
        returnItemId: z.string().uuid(),
        qcOutcome: z.enum(["restock", "damaged", "dispose"]),
      }),
    )
    .min(1),
  note: z.string().trim().max(500).optional().default(""),
});

const RefundReturnSchema = z.object({
  amount: z.number().positive(),
  method: z.enum(["bank_transfer", "original_payment", "cash", "store_credit"]).optional().default("bank_transfer"),
  accountId: z.string().uuid().optional().nullable(),
  reason: z.string().trim().max(500).optional().default(""),
});

const ExchangeReturnSchema = z.object({
  items: z
    .array(
      z.object({
        productId: z.string().uuid().optional().nullable(),
        variantId: z.string().uuid().optional().nullable(),
        title: z.string().trim().min(1).max(200),
        sku: z.string().trim().max(80).optional().default(""),
        variantLabel: z.string().trim().max(120).optional().default(""),
        quantity: z.number().int().min(1).max(1000),
        unitPrice: z.number().min(0).optional().default(0),
      }),
    )
    .optional(),
  shippingCharge: z.number().min(0).optional().default(0),
  notes: z.string().trim().max(1000).optional().default(""),
});

type TxDb = Parameters<Parameters<DatabaseService["withTenant"]>[1]>[0];

export function normalizePhoneKey(phone?: string | null): string {
  const digits = String(phone || "").replace(/\D+/g, "");
  if (digits.length < 7) return "";
  return digits.length > 10 ? digits.slice(-10) : digits;
}

export function normalizeEmailKey(email?: string | null): string {
  return String(email || "").trim().toLowerCase();
}

export function isCodOrderRow(o: Pick<typeof orders.$inferSelect, "paymentMethod" | "codDueMinor">): boolean {
  const pm = String(o.paymentMethod || "").toLowerCase();
  return pm.includes("cod") || pm.includes("cash") || Number(o.codDueMinor || 0) > 0;
}

export function orderBelongsToCustomer(
  o: typeof orders.$inferSelect,
  cust: Pick<typeof customers.$inferSelect, "id" | "phone" | "email">,
): boolean {
  if (o.customerId) {
    return o.customerId === cust.id;
  }
  const cPhone = normalizePhoneKey(cust.phone);
  const oPhone = normalizePhoneKey(o.shippingSnapshot?.phone);
  if (cPhone && oPhone && cPhone === oPhone) return true;

  const cEmail = normalizeEmailKey(cust.email);
  const oEmail = normalizeEmailKey(o.shippingSnapshot?.email);
  return Boolean(cEmail && oEmail && cEmail === oEmail);
}

export function computeCustomerMetrics(
  cust: typeof customers.$inferSelect,
  matchedOrders: (typeof orders.$inferSelect)[],
  currencyCode: string,
  thresholds?: { vipOrdersCount?: number; vipLtvMinor?: number; highValueLtvMinor?: number },
) {
  const nonDraftOrders = matchedOrders.filter((o) => o.orderStatus !== "draft");
  const validOrders = nonDraftOrders.filter((o) => !isCancelledOrderStatus(o.orderStatus));
  const deliveredOrders = nonDraftOrders.filter((o) =>
    isDeliveredOrderStatus(o.orderStatus, o.courierNormalizedStatus),
  );
  const rtoOrReturned = nonDraftOrders.filter((o) =>
    isReturnedOrderStatus(o.orderStatus, o.courierNormalizedStatus),
  );
  const cancelledOrders = nonDraftOrders.filter((o) => isCancelledOrderStatus(o.orderStatus));

  const codOrders = nonDraftOrders.filter((o) => isCodOrderRow(o));
  const codDelivered = codOrders.filter((o) =>
    isDeliveredOrderStatus(o.orderStatus, o.courierNormalizedStatus),
  ).length;
  const codFailed = codOrders.filter(
    (o) =>
      isReturnedOrderStatus(o.orderStatus, o.courierNormalizedStatus) ||
      isCancelledOrderStatus(o.orderStatus),
  ).length;
  const codDecided = codDelivered + codFailed;
  const codReliabilityPct = codDecided === 0 ? 100 : Math.round((codDelivered / codDecided) * 100);

  const ltvMinor = validOrders.reduce((acc, o) => acc + Number(o.totalMinor || 0), 0);
  const ltvMajor = fromMinorUnits(ltvMinor, currencyCode);
  const ordersCount = validOrders.length > 0 ? validOrders.length : Number(cust.ordersCount || 0);
  const avgOrderValue = ordersCount > 0 ? Math.round((ltvMajor / ordersCount) * 100) / 100 : 0;

  let lastOrderAt: Date | null = null;
  for (const o of nonDraftOrders) {
    if (!lastOrderAt || o.createdAt > lastOrderAt) lastOrderAt = o.createdAt;
  }
  const daysSinceLastOrder = lastOrderAt
    ? Math.max(0, Math.floor((Date.now() - lastOrderAt.getTime()) / 86400000))
    : null;

  const baseRisk =
    rtoOrReturned.length * 25 +
    cancelledOrders.length * 10 +
    (cust.isBlocked ? 55 : 0) -
    Math.min(20, deliveredOrders.length * 5);
  const computedRiskScore = Math.max(0, Math.min(100, Math.max(Number(cust.riskScore || 0), baseRisk)));

  const vipOrdersThreshold = thresholds?.vipOrdersCount ?? 3;
  const vipMinorThreshold =
    thresholds?.vipLtvMinor ??
    (currencyCode === "PKR" ? toMinorUnits(25000, currencyCode) : toMinorUnits(300, currencyCode));
  const highValueThreshold =
    thresholds?.highValueLtvMinor ??
    (currencyCode === "PKR" ? toMinorUnits(50000, currencyCode) : toMinorUnits(600, currencyCode));

  const segments: string[] = [];
  if (cust.segmentOverride) segments.push(cust.segmentOverride);
  if (cust.isBlocked) segments.push("Blocked");
  if (ordersCount >= vipOrdersThreshold || ltvMinor >= vipMinorThreshold) segments.push("VIP");
  if (ltvMinor >= highValueThreshold) segments.push("High Value");
  if (ordersCount >= 2) segments.push("Returning");
  else segments.push("New");
  if ((rtoOrReturned.length >= 1 && codReliabilityPct < 70) || computedRiskScore >= 55) {
    segments.push("At-Risk COD");
  }
  if (daysSinceLastOrder !== null && daysSinceLastOrder >= 60) {
    segments.push("Inactive 60d+");
  }

  return {
    ordersCount,
    deliveredCount: deliveredOrders.length,
    rtoOrReturnedCount: rtoOrReturned.length,
    cancelledCount: cancelledOrders.length,
    codOrdersCount: codOrders.length,
    codDeliveredCount: codDelivered,
    codFailedCount: codFailed,
    codReliabilityPct,
    lifetimeValueMinor: ltvMinor,
    lifetimeValue: ltvMajor,
    avgOrderValue,
    lastOrderAt,
    daysSinceLastOrder,
    computedRiskScore,
    computedSegments: Array.from(new Set(segments)),
  };
}

@Controller("api/v1")
export class CrmAndOpsController {
  constructor(
    private readonly dbService: DatabaseService,
    private readonly audit: AuditService,
    private readonly crypto: CryptoService,
    @Optional() private readonly codShield?: CodRiskShieldService,
  ) {}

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

  private async findCustomerOrThrow(tx: TxDb, tenant: TenantContext, id: string) {
    const [customer] = await tx
      .select()
      .from(customers)
      .where(and(eq(customers.id, id), eq(customers.workspaceId, tenant.workspaceId)))
      .limit(1);
    if (!customer) throw new NotFoundException("Customer not found.");
    assertStoreAllowed(tenant, customer.storeId);
    return customer;
  }

  // =========================================================================
  // 1. CUSTOMER CRM (DIRECTORY, SEGMENTS, DUPLICATES & MERGE, 360, ADDRESSES, COMMS)
  // =========================================================================

  @Get("customers/directory")
  @RequirePermissions("customers:read")
  async getCustomerDirectory(
    @CurrentTenant() tenant: TenantContext,
    @Query("segment") segmentQ?: string,
    @Query("search") searchQ?: string,
  ) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const custScope = buildStoreScopeCondition(customers.workspaceId, customers.storeId, tenant);
      const orderScope = buildStoreScopeCondition(orders.workspaceId, orders.storeId, tenant);

      const [custRows, orderRows, customSegments] = await Promise.all([
        tx.select().from(customers).where(custScope).orderBy(desc(customers.createdAt)),
        tx.select().from(orders).where(orderScope).orderBy(desc(orders.createdAt)).limit(1000),
        tx.select().from(customerSegments).where(eq(customerSegments.workspaceId, tenant.workspaceId)),
      ]);

      const cur = tenant.storeCurrency || tenant.defaultCurrency || "USD";
      const customSegmentMap = new Map(customSegments.map((s) => [s.slug, s]));

      const enriched = custRows.map((c) => {
        const matched = orderRows.filter((o) => orderBelongsToCustomer(o, c));
        const metrics = computeCustomerMetrics(c, matched, cur);

        const matchedCustomSlugs: string[] = [];
        for (const cs of customSegments) {
          const r = cs.rules || {};
          if (r.minOrders !== undefined && metrics.ordersCount < r.minOrders) continue;
          if (r.minLtv !== undefined && metrics.lifetimeValue < r.minLtv) continue;
          if (r.maxCodReliability !== undefined && metrics.codReliabilityPct > r.maxCodReliability) continue;
          if (r.minDaysInactive !== undefined && (metrics.daysSinceLastOrder ?? 0) < r.minDaysInactive) continue;
          if (r.requiredTag && !(c.tags || []).some((t) => t.toLowerCase() === r.requiredTag!.toLowerCase())) continue;
          if (r.isBlocked !== undefined && c.isBlocked !== r.isBlocked) continue;
          matchedCustomSlugs.push(cs.name);
        }

        return {
          ...c,
          currencyCode: c.currencyCode || cur,
          ...metrics,
          computedSegments: Array.from(new Set([...metrics.computedSegments, ...matchedCustomSlugs])),
        };
      });

      // Duplicate count check (by phone or email)
      const phoneCounts = new Map<string, number>();
      const emailCounts = new Map<string, number>();
      for (const c of custRows) {
        const pk = normalizePhoneKey(c.phone);
        if (pk) phoneCounts.set(pk, (phoneCounts.get(pk) || 0) + 1);
        const ek = normalizeEmailKey(c.email);
        if (ek) emailCounts.set(ek, (emailCounts.get(ek) || 0) + 1);
      }
      const duplicateClusterCount =
        Array.from(phoneCounts.values()).filter((n) => n > 1).length +
        Array.from(emailCounts.values()).filter((n) => n > 1).length;

      const totalLtv = enriched.reduce((s, c) => s + c.lifetimeValue, 0);
      const summary = {
        totalCustomers: enriched.length,
        repeatBuyers: enriched.filter((c) => c.ordersCount >= 2).length,
        vipCount: enriched.filter((c) => c.computedSegments.includes("VIP")).length,
        atRiskCount: enriched.filter((c) => c.computedSegments.includes("At-Risk COD")).length,
        blockedCount: enriched.filter((c) => c.isBlocked).length,
        avgLtv: enriched.length > 0 ? Math.round((totalLtv / enriched.length) * 100) / 100 : 0,
        duplicateClusters: duplicateClusterCount,
        currencyCode: cur,
      };

      const q = String(searchQ || "").trim().toLowerCase();
      const filtered = enriched.filter((c) => {
        if (segmentQ && segmentQ !== "all") {
          const customSeg = customSegmentMap.get(segmentQ);
          const targetName = customSeg?.name || segmentQ;
          if (!c.computedSegments.some((s) => s.toLowerCase() === targetName.toLowerCase())) {
            return false;
          }
        }
        if (q) {
          const hay = `${c.fullName} ${c.email || ""} ${c.phone || ""} ${c.city} ${(c.tags || []).join(" ")}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      return { summary, customers: filtered };
    });
  }

  @Get("customers/segments")
  @RequirePermissions("customers:read")
  async listCustomerSegments(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const custScope = buildStoreScopeCondition(customers.workspaceId, customers.storeId, tenant);
      const orderScope = buildStoreScopeCondition(orders.workspaceId, orders.storeId, tenant);

      const [custRows, orderRows, customSegments] = await Promise.all([
        tx.select().from(customers).where(custScope),
        tx.select().from(orders).where(orderScope),
        tx
          .select()
          .from(customerSegments)
          .where(eq(customerSegments.workspaceId, tenant.workspaceId))
          .orderBy(asc(customerSegments.createdAt)),
      ]);

      const cur = tenant.storeCurrency || tenant.defaultCurrency || "USD";
      const enriched = custRows.map((c) => {
        const matched = orderRows.filter((o) => orderBelongsToCustomer(o, c));
        return { cust: c, metrics: computeCustomerMetrics(c, matched, cur) };
      });

      const systemDefs = [
        { id: "sys-vip", name: "VIP", slug: "vip", description: "3+ orders or high LTV repeat buyers", isSystem: true, rules: {} },
        { id: "sys-returning", name: "Returning", slug: "returning", description: "2 or more placed orders", isSystem: true, rules: {} },
        { id: "sys-new", name: "New", slug: "new", description: "First-time buyers or prospects", isSystem: true, rules: {} },
        { id: "sys-at-risk-cod", name: "At-Risk COD", slug: "at-risk-cod", description: "Prior RTO/returns or elevated COD risk score", isSystem: true, rules: {} },
        { id: "sys-inactive-60", name: "Inactive 60d+", slug: "inactive-60", description: "No orders in the last 60+ days", isSystem: true, rules: {} },
        { id: "sys-blocked", name: "Blocked", slug: "blocked", description: "Manually blocked from COD checkout", isSystem: true, rules: { isBlocked: true } },
      ];

      const systemSegments = systemDefs.map((s) => ({
        ...s,
        customerCount: enriched.filter((e) => e.metrics.computedSegments.includes(s.name)).length,
      }));

      const customWithCounts = customSegments.map((s) => {
        const r = s.rules || {};
        const count = enriched.filter(({ cust, metrics }) => {
          if (r.minOrders !== undefined && metrics.ordersCount < r.minOrders) return false;
          if (r.minLtv !== undefined && metrics.lifetimeValue < r.minLtv) return false;
          if (r.maxCodReliability !== undefined && metrics.codReliabilityPct > r.maxCodReliability) return false;
          if (r.minDaysInactive !== undefined && (metrics.daysSinceLastOrder ?? 0) < r.minDaysInactive) return false;
          if (r.requiredTag && !(cust.tags || []).some((t) => t.toLowerCase() === r.requiredTag!.toLowerCase())) return false;
          if (r.isBlocked !== undefined && cust.isBlocked !== r.isBlocked) return false;
          return true;
        }).length;
        return { ...s, customerCount: count };
      });

      return {
        segments: [...systemSegments, ...customWithCounts],
      };
    });
  }

  @Post("customers/segments")
  @RequirePermissions("customers:write")
  async saveCustomerSegment(@CurrentTenant() tenant: TenantContext, @Body() body: unknown) {
    const parsed = SegmentInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || "Invalid segment definition.");
    }
    const input = parsed.data;
    const slug = (input.slug || input.name)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || `seg-${Date.now()}`;

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [existing] = await tx
        .select()
        .from(customerSegments)
        .where(and(eq(customerSegments.workspaceId, tenant.workspaceId), eq(customerSegments.slug, slug)))
        .limit(1);

      if (existing) {
        const [updated] = await tx
          .update(customerSegments)
          .set({
            name: input.name,
            description: input.description,
            rules: input.rules,
            updatedAt: new Date(),
          })
          .where(eq(customerSegments.id, existing.id))
          .returning();
        return { success: true, segment: updated };
      }

      const [created] = await tx
        .insert(customerSegments)
        .values({
          workspaceId: tenant.workspaceId,
          name: input.name,
          slug,
          description: input.description,
          rules: input.rules,
          isSystem: false,
        })
        .returning();

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "customer_segment.created",
          entityType: "customer_segment",
          entityId: created.id,
          newValue: { name: created.name, slug: created.slug },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return { success: true, segment: created };
    });
  }

  @Delete("customers/segments/:segId")
  @RequirePermissions("customers:write")
  async deleteCustomerSegment(@CurrentTenant() tenant: TenantContext, @Param("segId") segId: string) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [existing] = await tx
        .select()
        .from(customerSegments)
        .where(and(eq(customerSegments.id, segId), eq(customerSegments.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!existing) throw new NotFoundException("Segment not found.");
      if (existing.isSystem) throw new BadRequestException("System segments cannot be deleted.");

      await tx.delete(customerSegments).where(eq(customerSegments.id, existing.id));
      return { success: true };
    });
  }

  @Get("customers/duplicates")
  @RequirePermissions("customers:read")
  async findDuplicateCustomers(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const custScope = buildStoreScopeCondition(customers.workspaceId, customers.storeId, tenant);
      const rows = await tx.select().from(customers).where(custScope).orderBy(desc(customers.ordersCount), asc(customers.createdAt));

      const byPhone = new Map<string, typeof rows>();
      const byEmail = new Map<string, typeof rows>();

      for (const c of rows) {
        const pk = normalizePhoneKey(c.phone);
        if (pk) {
          if (!byPhone.has(pk)) byPhone.set(pk, []);
          byPhone.get(pk)!.push(c);
        }
        const ek = normalizeEmailKey(c.email);
        if (ek) {
          if (!byEmail.has(ek)) byEmail.set(ek, []);
          byEmail.get(ek)!.push(c);
        }
      }

      const seenPairKeys = new Set<string>();
      const groups: Array<{
        matchType: "phone" | "email";
        matchKey: string;
        primary: typeof rows[number];
        duplicates: typeof rows;
      }> = [];

      const pushCluster = (matchType: "phone" | "email", matchKey: string, list: typeof rows) => {
        if (list.length < 2) return;
        const idsKey = list.map((x) => x.id).sort().join(",");
        if (seenPairKeys.has(idsKey)) return;
        seenPairKeys.add(idsKey);
        const [primary, ...duplicates] = list;
        groups.push({ matchType, matchKey, primary, duplicates });
      };

      for (const [k, list] of byPhone.entries()) pushCluster("phone", k, list);
      for (const [k, list] of byEmail.entries()) pushCluster("email", k, list);

      return { groups };
    });
  }

  @Post("customers/merge")
  @RequirePermissions("customers:write")
  async mergeCustomers(@CurrentTenant() tenant: TenantContext, @Body() body: unknown) {
    const parsed = MergeCustomersSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || "Invalid merge request.");
    }
    const { primaryId, duplicateIds } = parsed.data;
    const cleanDupIds = Array.from(new Set(duplicateIds)).filter((id) => id !== primaryId);
    if (cleanDupIds.length === 0) {
      throw new BadRequestException("Select at least one duplicate customer different from the primary profile.");
    }

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const primary = await this.findCustomerOrThrow(tx, tenant, primaryId);
      const dupRows = await tx
        .select()
        .from(customers)
        .where(and(eq(customers.workspaceId, tenant.workspaceId), inArray(customers.id, cleanDupIds)));
      if (dupRows.length !== cleanDupIds.length) {
        throw new BadRequestException("One or more duplicate customer IDs were not found.");
      }
      for (const dup of dupRows) {
        assertStoreAllowed(tenant, dup.storeId);
      }

      await tx
        .update(orders)
        .set({ customerId: primary.id, updatedAt: new Date() })
        .where(and(eq(orders.workspaceId, tenant.workspaceId), inArray(orders.customerId, cleanDupIds)));

      await tx
        .update(customerAddresses)
        .set({ customerId: primary.id, isDefault: false })
        .where(and(eq(customerAddresses.workspaceId, tenant.workspaceId), inArray(customerAddresses.customerId, cleanDupIds)));

      await tx
        .update(customerCommunications)
        .set({ customerId: primary.id })
        .where(
          and(
            eq(customerCommunications.workspaceId, tenant.workspaceId),
            inArray(customerCommunications.customerId, cleanDupIds),
          ),
        );

      await tx
        .update(orderReturns)
        .set({ customerId: primary.id })
        .where(and(eq(orderReturns.workspaceId, tenant.workspaceId), inArray(orderReturns.customerId, cleanDupIds)));

      await tx
        .update(refunds)
        .set({ customerId: primary.id })
        .where(and(eq(refunds.workspaceId, tenant.workspaceId), inArray(refunds.customerId, cleanDupIds)));

      await tx
        .update(codVerifications)
        .set({ customerId: primary.id })
        .where(and(eq(codVerifications.workspaceId, tenant.workspaceId), inArray(codVerifications.customerId, cleanDupIds)));

      const mergedTags = Array.from(
        new Set([...(primary.tags || []), ...dupRows.flatMap((d) => d.tags || [])]),
      );
      const extraNotes = dupRows
        .map((d) => d.notes?.trim())
        .filter(Boolean)
        .join("\n");
      const mergedNotes = [primary.notes?.trim(), extraNotes].filter(Boolean).join("\n---\n");

      const firstWithEmail = dupRows.find((d) => d.email)?.email;
      const firstWithPhone = dupRows.find((d) => d.phone)?.phone;
      const firstWithCity = dupRows.find((d) => d.city)?.city;

      const addedOrders = dupRows.reduce((s, d) => s + Number(d.ordersCount || 0), 0);
      const addedLtv = dupRows.reduce((s, d) => s + Number(d.lifetimeValueMinor || 0), 0);

      const [updatedPrimary] = await tx
        .update(customers)
        .set({
          email: primary.email || firstWithEmail || null,
          phone: primary.phone || firstWithPhone || null,
          city: primary.city || firstWithCity || "",
          tags: mergedTags,
          notes: mergedNotes,
          ordersCount: Number(primary.ordersCount || 0) + addedOrders,
          lifetimeValueMinor: Number(primary.lifetimeValueMinor || 0) + addedLtv,
          isBlocked: primary.isBlocked || dupRows.some((d) => d.isBlocked),
          updatedAt: new Date(),
        })
        .where(eq(customers.id, primary.id))
        .returning();

      await tx
        .delete(customers)
        .where(and(eq(customers.workspaceId, tenant.workspaceId), inArray(customers.id, cleanDupIds)));

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: primary.storeId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "customer.merged",
          entityType: "customer",
          entityId: primary.id,
          newValue: { primaryId: primary.id, mergedDuplicateIds: cleanDupIds },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return { success: true, customer: updatedPrimary, mergedCount: cleanDupIds.length };
    });
  }

  @Get("customers/360/:id")
  @RequirePermissions("customers:read")
  async getCustomer360(@CurrentTenant() tenant: TenantContext, @Param("id") id: string) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const cust = await this.findCustomerOrThrow(tx, tenant, id);
      const cur = cust.currencyCode || tenant.storeCurrency || tenant.defaultCurrency || "USD";
      const orderScope = buildStoreScopeCondition(orders.workspaceId, orders.storeId, tenant);

      const [addresses, allStoreOrders, comms] = await Promise.all([
        tx
          .select()
          .from(customerAddresses)
          .where(and(eq(customerAddresses.workspaceId, tenant.workspaceId), eq(customerAddresses.customerId, cust.id)))
          .orderBy(desc(customerAddresses.isDefault), desc(customerAddresses.createdAt)),
        tx.select().from(orders).where(orderScope).orderBy(desc(orders.createdAt)).limit(500),
        tx
          .select()
          .from(customerCommunications)
          .where(
            and(
              eq(customerCommunications.workspaceId, tenant.workspaceId),
              eq(customerCommunications.customerId, cust.id),
            ),
          )
          .orderBy(desc(customerCommunications.createdAt))
          .limit(100),
      ]);

      const matchedOrders = allStoreOrders.filter((o) => orderBelongsToCustomer(o, cust));
      const orderIds = matchedOrders.map((o) => o.id);

      const [orderItemRows, returnRows, refundRows, codRows] =
        orderIds.length > 0
          ? await Promise.all([
              tx.select().from(orderItems).where(inArray(orderItems.orderId, orderIds)),
              tx
                .select()
                .from(orderReturns)
                .where(inArray(orderReturns.orderId, orderIds))
                .orderBy(desc(orderReturns.createdAt)),
              tx.select().from(refunds).where(inArray(refunds.orderId, orderIds)).orderBy(desc(refunds.createdAt)),
              tx.select().from(codVerifications).where(inArray(codVerifications.orderId, orderIds)),
            ])
          : [[], [], [], []];

      const itemsByOrder = new Map<string, (typeof orderItemRows)>();
      for (const it of orderItemRows) {
        if (!itemsByOrder.has(it.orderId)) itemsByOrder.set(it.orderId, []);
        itemsByOrder.get(it.orderId)!.push(it);
      }

      const metrics = computeCustomerMetrics(cust, matchedOrders, cur);
      const totalRefundedMinor = refundRows.reduce((s, r) => s + Number(r.amountMinor || 0), 0);

      return {
        customer: {
          ...cust,
          ...metrics,
          totalRefunded: fromMinorUnits(totalRefundedMinor, cur),
          netLtv: fromMinorUnits(Math.max(0, metrics.lifetimeValueMinor - totalRefundedMinor), cur),
        },
        addresses,
        orders: matchedOrders.map((o) => ({
          id: o.id,
          orderNumber: o.orderNumber,
          orderStatus: o.orderStatus,
          codConfirmationStatus: o.codConfirmationStatus,
          paymentMethod: o.paymentMethod,
          paymentStatus: o.paymentStatus,
          fulfillmentStatus: o.fulfillmentStatus,
          total: fromMinorUnits(o.totalMinor, o.currencyCode || cur),
          codDue: fromMinorUnits(o.codDueMinor, o.currencyCode || cur),
          currencyCode: o.currencyCode || cur,
          courierTrackingNumber: o.courierTrackingNumber || "",
          courierNormalizedStatus: o.courierNormalizedStatus,
          createdAt: o.createdAt,
          items: (itemsByOrder.get(o.id) || []).map((it) => ({
            id: it.id,
            title: it.title,
            sku: it.sku,
            quantity: it.quantity,
            unitPrice: fromMinorUnits(it.unitPriceMinor, o.currencyCode || cur),
          })),
        })),
        returns: returnRows.map((r) => ({
          ...r,
          refundAmount: fromMinorUnits(r.refundAmountMinor, cur),
        })),
        refunds: refundRows.map((r) => ({
          ...r,
          amount: fromMinorUnits(r.amountMinor, r.currencyCode || cur),
        })),
        communications: comms,
        codVerifications: codRows,
      };
    });
  }

  @Delete("customers/:id")
  @RequirePermissions("customers:write")
  async deleteCustomer(@CurrentTenant() tenant: TenantContext, @Param("id") id: string) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const cust = await this.findCustomerOrThrow(tx, tenant, id);
      await tx
        .update(orders)
        .set({ customerId: null })
        .where(and(eq(orders.workspaceId, tenant.workspaceId), eq(orders.customerId, cust.id)));

      await tx.delete(customers).where(eq(customers.id, cust.id));

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: cust.storeId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "customer.deleted",
          entityType: "customer",
          entityId: cust.id,
          previousValue: { fullName: cust.fullName, email: cust.email, phone: cust.phone },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return { success: true };
    });
  }

  @Post("customers/:id/addresses")
  @RequirePermissions("customers:write")
  async addCustomerAddress(
    @CurrentTenant() tenant: TenantContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const parsed = AddressInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || "Invalid address payload.");
    }
    const input = parsed.data;

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const cust = await this.findCustomerOrThrow(tx, tenant, id);
      if (input.isDefault) {
        await tx
          .update(customerAddresses)
          .set({ isDefault: false })
          .where(and(eq(customerAddresses.workspaceId, tenant.workspaceId), eq(customerAddresses.customerId, cust.id)));
      }

      const [created] = await tx
        .insert(customerAddresses)
        .values({
          workspaceId: tenant.workspaceId,
          customerId: cust.id,
          label: input.label,
          fullName: input.fullName,
          phone: input.phone,
          line1: input.line1,
          line2: input.line2,
          city: input.city,
          state: input.state,
          postalCode: input.postalCode,
          countryCode: input.countryCode.slice(0, 2).toUpperCase(),
          isDefault: input.isDefault,
        })
        .returning();

      return { success: true, address: created };
    });
  }

  @Patch("customers/:id/addresses/:addrId")
  @RequirePermissions("customers:write")
  async updateCustomerAddress(
    @CurrentTenant() tenant: TenantContext,
    @Param("id") id: string,
    @Param("addrId") addrId: string,
    @Body() body: unknown,
  ) {
    const parsed = AddressInputSchema.partial().safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || "Invalid address update.");
    }
    const input = parsed.data;

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const cust = await this.findCustomerOrThrow(tx, tenant, id);
      const [existing] = await tx
        .select()
        .from(customerAddresses)
        .where(
          and(
            eq(customerAddresses.id, addrId),
            eq(customerAddresses.customerId, cust.id),
            eq(customerAddresses.workspaceId, tenant.workspaceId),
          ),
        )
        .limit(1);
      if (!existing) throw new NotFoundException("Address not found.");

      if (input.isDefault) {
        await tx
          .update(customerAddresses)
          .set({ isDefault: false })
          .where(and(eq(customerAddresses.workspaceId, tenant.workspaceId), eq(customerAddresses.customerId, cust.id)));
      }

      const [updated] = await tx
        .update(customerAddresses)
        .set({
          ...(input.label !== undefined ? { label: input.label } : {}),
          ...(input.fullName !== undefined ? { fullName: input.fullName } : {}),
          ...(input.phone !== undefined ? { phone: input.phone } : {}),
          ...(input.line1 !== undefined ? { line1: input.line1 } : {}),
          ...(input.line2 !== undefined ? { line2: input.line2 } : {}),
          ...(input.city !== undefined ? { city: input.city } : {}),
          ...(input.state !== undefined ? { state: input.state } : {}),
          ...(input.postalCode !== undefined ? { postalCode: input.postalCode } : {}),
          ...(input.countryCode !== undefined ? { countryCode: input.countryCode.slice(0, 2).toUpperCase() } : {}),
          ...(input.isDefault !== undefined ? { isDefault: input.isDefault } : {}),
        })
        .where(eq(customerAddresses.id, existing.id))
        .returning();

      return { success: true, address: updated };
    });
  }

  @Delete("customers/:id/addresses/:addrId")
  @RequirePermissions("customers:write")
  async deleteCustomerAddress(
    @CurrentTenant() tenant: TenantContext,
    @Param("id") id: string,
    @Param("addrId") addrId: string,
  ) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      await this.findCustomerOrThrow(tx, tenant, id);
      const deleted = await tx
        .delete(customerAddresses)
        .where(
          and(
            eq(customerAddresses.id, addrId),
            eq(customerAddresses.customerId, id),
            eq(customerAddresses.workspaceId, tenant.workspaceId),
          ),
        )
        .returning({ id: customerAddresses.id });
      if (!deleted[0]) throw new NotFoundException("Address not found.");
      return { success: true };
    });
  }

  @Post("customers/:id/communications")
  @RequirePermissions("customers:write")
  async logCustomerCommunication(
    @CurrentTenant() tenant: TenantContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const parsed = CommunicationInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || "Invalid communication entry.");
    }
    const input = parsed.data;

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const cust = await this.findCustomerOrThrow(tx, tenant, id);
      const [created] = await tx
        .insert(customerCommunications)
        .values({
          workspaceId: tenant.workspaceId,
          storeId: cust.storeId,
          customerId: cust.id,
          orderId: input.orderId || null,
          channel: input.channel,
          direction: input.direction,
          outcome: input.outcome,
          summary: input.summary,
          actorId: tenant.userId,
        })
        .returning();

      await tx
        .update(customers)
        .set({ lastContactedAt: new Date(), updatedAt: new Date() })
        .where(eq(customers.id, cust.id));

      return { success: true, communication: created };
    });
  }

  // =========================================================================
  // 2. COD CONFIRMATION & RISK QUEUE + MESSAGING CHANNELS
  // =========================================================================

  @Get("cod/queue")
  @RequirePermissions("orders:read")
  async getCodQueue(
    @CurrentTenant() tenant: TenantContext,
    @Query("status") statusFilter?: string,
    @Query("search") searchQ?: string,
  ) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const orderScope = buildStoreScopeCondition(orders.workspaceId, orders.storeId, tenant);
      const custScope = buildStoreScopeCondition(customers.workspaceId, customers.storeId, tenant);

      const [allOrders, custRows, verifications] = await Promise.all([
        tx
          .select()
          .from(orders)
          .where(and(orderScope, isNull(orders.archivedAt)))
          .orderBy(desc(orders.createdAt))
          .limit(400),
        tx.select().from(customers).where(custScope),
        tx.select().from(codVerifications).where(eq(codVerifications.workspaceId, tenant.workspaceId)),
      ]);

      const custMap = new Map(custRows.map((c) => [c.id, c]));
      const verMap = new Map(verifications.map((v) => [v.orderId, v]));

      const codOrders = allOrders.filter((o) => isCodOrderRow(o));
      const orderIds = codOrders.map((o) => o.id);
      const itemRows =
        orderIds.length > 0 ? await tx.select().from(orderItems).where(inArray(orderItems.orderId, orderIds)) : [];
      const itemsByOrder = new Map<string, typeof itemRows>();
      for (const it of itemRows) {
        if (!itemsByOrder.has(it.orderId)) itemsByOrder.set(it.orderId, []);
        itemsByOrder.get(it.orderId)!.push(it);
      }

      const activeStatuses = new Set(["confirmed", "pending", "no_answer", "callback_requested", "rejected"]);
      const q = String(searchQ || "").trim().toLowerCase();

      const items = codOrders.map((o) => {
        const cur = o.currencyCode || tenant.storeCurrency || "USD";
        const phone = o.shippingSnapshot?.phone || "";
        const phoneKey = normalizePhoneKey(phone);
        const addr = o.shippingSnapshot?.line1 || "";
        const city = o.shippingSnapshot?.city || "";
        const customer = o.customerId
          ? custMap.get(o.customerId) || null
          : custRows.find((c) => (phoneKey && normalizePhoneKey(c.phone) === phoneKey)) || null;

        const ver = verMap.get(o.id);
        const derivedStatus =
          ver?.status ||
          (o.orderStatus === "cancelled"
            ? "rejected"
            : activeStatuses.has(o.codConfirmationStatus)
              ? o.codConfirmationStatus
              : o.orderStatus === "pending_confirmation" || o.orderStatus === "draft"
                ? "pending"
                : "confirmed");

        const reasons: string[] = [];
        let riskScore = 0;

        const highCodThreshold = cur === "PKR" ? toMinorUnits(15000, cur) : toMinorUnits(250, cur);
        if (Number(o.codDueMinor || o.totalMinor) >= highCodThreshold) {
          riskScore += 20;
          reasons.push("High COD amount");
        }
        if (addr.trim().length < 10) {
          riskScore += 20;
          reasons.push("Incomplete street address");
        }
        if (phoneKey.length < 7) {
          riskScore += 25;
          reasons.push("Missing/invalid phone number");
        }

        // Historical customer signals
        const custOrders = allOrders.filter((cand) =>
          customer ? orderBelongsToCustomer(cand, customer) : Boolean(phoneKey && normalizePhoneKey(cand.shippingSnapshot?.phone) === phoneKey),
        );
        const deliveredPrior = custOrders.filter((c) => c.id !== o.id && c.orderStatus === "delivered").length;
        const rtoPrior = custOrders.filter(
          (c) => c.id !== o.id && (c.orderStatus === "rto" || c.orderStatus === "returned"),
        ).length;

        if (rtoPrior > 0) {
          riskScore += 30;
          reasons.push(`${rtoPrior} prior RTO/returned order(s)`);
        } else if (deliveredPrior === 0) {
          riskScore += 10;
          reasons.push("First-time / unverified COD buyer");
        } else {
          riskScore = Math.max(0, riskScore - Math.min(15, deliveredPrior * 5));
        }

        if (customer?.isBlocked) {
          riskScore += 50;
          reasons.push("Customer is on Blocked list");
        }

        // Duplicate order check within 48h window on same phone
        const duplicateSibling = phoneKey
          ? allOrders.find(
              (other) =>
                other.id !== o.id &&
                other.orderStatus !== "cancelled" &&
                normalizePhoneKey(other.shippingSnapshot?.phone) === phoneKey &&
                Math.abs(other.createdAt.getTime() - o.createdAt.getTime()) <= 48 * 3600000,
            )
          : undefined;

        if (duplicateSibling) {
          riskScore += 25;
          reasons.push(`Possible duplicate of ${duplicateSibling.orderNumber} within 48h`);
        }

        // Merge persisted TypeSafe Jev COD Risk Shield assessment if evaluated
        const paySnap = (o.paymentSnapshot || {}) as Record<string, unknown>;
        const jevShield = (paySnap.jevCodShield || null) as JevCodAssessment | null;
        if (jevShield?.ok && typeof jevShield.riskScore === "number") {
          riskScore = Math.round(riskScore * 0.35 + jevShield.riskScore * 0.65);
          if (jevShield.riskScore >= 55) riskScore = Math.max(riskScore, jevShield.riskScore);
          for (const jr of jevShield.reasons || []) {
            if (!reasons.includes(jr)) reasons.unshift(jr);
          }
        }

        riskScore = Math.max(0, Math.min(100, riskScore));
        const riskLevel = riskScore >= 55 ? "high" : riskScore >= 25 ? "medium" : "low";
        const totalMajor = fromMinorUnits(o.totalMinor, cur);
        const codDueMajor = fromMinorUnits(o.codDueMinor || o.totalMinor, cur);

        const rawPhone = String(phone || "").trim();
        const digits = rawPhone.replace(/\D+/g, "");
        const waPhone = !digits
          ? ""
          : rawPhone.startsWith("+") || digits.startsWith("92")
            ? digits
            : digits.startsWith("0")
              ? `92${digits.slice(1)}`
              : digits.length >= 11
                ? digits
                : `92${digits}`;

        const needsLandmarkPrompt =
          jevShield?.ok &&
          (jevShield.recommendedAction === "ask_landmark_on_whatsapp" || jevShield.isVagueAddress);
        const waMessage = encodeURIComponent(
          needsLandmarkPrompt
            ? `Assalam-o-Alaikum ${o.shippingSnapshot?.fullName || "Customer"}, thank you for ordering #${o.orderNumber} (${cur} ${codDueMajor}). To help our courier rider deliver smoothly in ${city || "your city"}, please share your exact House/Street number or a nearby Landmark.`
            : `Assalam-o-Alaikum ${o.shippingSnapshot?.fullName || "Customer"}, thank you for ordering #${o.orderNumber} (${cur} ${codDueMajor}). Please reply YES to confirm dispatch to ${city || "your address"}.`,
        );

        return {
          orderId: o.id,
          orderNumber: o.orderNumber,
          orderStatus: o.orderStatus,
          codStatus: derivedStatus,
          customerId: customer?.id || null,
          customerName: o.shippingSnapshot?.fullName || customer?.fullName || "Walk-in",
          customerPhone: phone || customer?.phone || "",
          shippingCity: city || customer?.city || "",
          shippingAddress: addr,
          currencyCode: cur,
          total: totalMajor,
          codDue: codDueMajor,
          riskScore,
          riskLevel,
          riskReasons: reasons,
          jevShield,
          isSuspectedDuplicate: Boolean(duplicateSibling),
          duplicateOfOrderNumber: duplicateSibling?.orderNumber || null,
          attemptsCount: ver?.attemptsCount || 0,
          lastAttemptAt: ver?.lastAttemptAt || null,
          lastChannel: ver?.lastChannel || null,
          notes: ver?.notes || "",
          whatsappClickUrl: waPhone ? `https://wa.me/${waPhone}?text=${waMessage}` : "",
          createdAt: o.createdAt,
          items: (itemsByOrder.get(o.id) || []).map((it) => ({
            title: it.title,
            quantity: it.quantity,
            sku: it.sku,
          })),
        };
      });

      const summary = {
        total: items.length,
        pending: items.filter((i) => i.codStatus === "pending").length,
        confirmed: items.filter((i) => i.codStatus === "confirmed").length,
        noAnswer: items.filter((i) => i.codStatus === "no_answer").length,
        callbackRequested: items.filter((i) => i.codStatus === "callback_requested").length,
        rejected: items.filter((i) => i.codStatus === "rejected").length,
        highRisk: items.filter((i) => i.riskLevel === "high" && i.codStatus !== "rejected").length,
        suspectedDuplicates: items.filter((i) => i.isSuspectedDuplicate && i.codStatus !== "rejected").length,
        aiScanned: items.filter((i) => Boolean(i.jevShield?.ok)).length,
      };

      const filtered = items.filter((i) => {
        if (statusFilter && statusFilter !== "all") {
          if (statusFilter === "high_risk") {
            if (i.riskLevel !== "high") return false;
          } else if (statusFilter === "duplicates") {
            if (!i.isSuspectedDuplicate) return false;
          } else if (i.codStatus !== statusFilter) {
            return false;
          }
        }
        if (q) {
          const hay = `${i.orderNumber} ${i.customerName} ${i.customerPhone} ${i.shippingCity}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      return { summary, items: filtered };
    });
  }

  @Post("cod/:orderId/ai-scan")
  @RequirePermissions("orders:write")
  async scanCodOrderWithJev(
    @CurrentTenant() tenant: TenantContext,
    @Param("orderId") orderId: string,
  ) {
    if (!this.codShield) {
      throw new BadRequestException("COD Risk Shield service is not initialized.");
    }
    const assessment = await this.codShield.scanAndPersistOrder(tenant.workspaceId, orderId);
    if (assessment.ok) {
      await this.audit.log({
        workspaceId: tenant.workspaceId,
        storeId: tenant.storeId ?? null,
        actorId: tenant.userId,
        actorRole: tenant.roleSlug,
        action: "cod.jev_risk_scanned",
        entityType: "order",
        entityId: orderId,
        newValue: {
          riskScore: assessment.riskScore,
          riskLevel: assessment.riskLevel,
          recommendedAction: assessment.recommendedAction,
        },
      });
    }
    return assessment;
  }

  @Post("cod/ai-scan-batch")
  @RequirePermissions("orders:write")
  async scanPendingCodBatchWithJev(
    @CurrentTenant() tenant: TenantContext,
    @Body() body?: { orderIds?: string[]; limit?: number },
  ) {
    if (!this.codShield) {
      throw new BadRequestException("COD Risk Shield service is not initialized.");
    }
    const maxScan = Math.max(1, Math.min(12, Number(body?.limit || 8)));
    const requestedIds = Array.isArray(body?.orderIds) ? body!.orderIds.slice(0, maxScan) : [];

    const candidateIds = await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      if (requestedIds.length > 0) return requestedIds;
      const orderScope = buildStoreScopeCondition(orders.workspaceId, orders.storeId, tenant);
      const rows = await tx
        .select()
        .from(orders)
        .where(and(orderScope, isNull(orders.archivedAt)))
        .orderBy(desc(orders.createdAt))
        .limit(80);
      return rows
        .filter((o) => {
          if (!isCodOrderRow(o) || isCancelledOrderStatus(o.orderStatus)) return false;
          const snap = (o.paymentSnapshot || {}) as Record<string, unknown>;
          return !snap.jevCodShield;
        })
        .slice(0, maxScan)
        .map((o) => o.id);
    });

    const results: Array<{ orderId: string; assessment: JevCodAssessment }> = [];
    for (const id of candidateIds) {
      const assessment = await this.codShield.scanAndPersistOrder(tenant.workspaceId, id);
      results.push({ orderId: id, assessment });
      if (!assessment.configured) {
        return {
          ok: false,
          configured: false,
          message: assessment.message,
          scannedCount: 0,
          results: [],
        };
      }
    }

    return {
      ok: true,
      configured: true,
      scannedCount: results.filter((r) => r.assessment.ok).length,
      results,
    };
  }

  @Post("cod/:orderId/action")
  @RequirePermissions("orders:write")
  async recordCodAction(
    @CurrentTenant() tenant: TenantContext,
    @Param("orderId") orderId: string,
    @Body() body: unknown,
  ) {
    const parsed = CodActionSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || "Invalid COD action.");
    }
    const input = parsed.data;

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [order] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!order) throw new NotFoundException("Order not found.");
      assertStoreAllowed(tenant, order.storeId);

      const [existingVer] = await tx
        .select()
        .from(codVerifications)
        .where(eq(codVerifications.orderId, order.id))
        .limit(1);

      const statusMap: Record<typeof input.action, string> = {
        confirm: "confirmed",
        no_answer: "no_answer",
        callback_requested: "callback_requested",
        reject_cancel: "rejected",
        send_prompt: existingVer?.status || "pending",
      };
      const nextCodStatus = statusMap[input.action];

      if (existingVer) {
        await tx
          .update(codVerifications)
          .set({
            status: nextCodStatus,
            attemptsCount: existingVer.attemptsCount + 1,
            lastAttemptAt: new Date(),
            lastChannel: input.channel,
            ...(input.action === "confirm" ? { verifiedBy: tenant.userId, verifiedAt: new Date() } : {}),
            ...(input.note ? { notes: input.note } : {}),
            updatedAt: new Date(),
          })
          .where(eq(codVerifications.id, existingVer.id));
      } else {
        await tx.insert(codVerifications).values({
          workspaceId: tenant.workspaceId,
          storeId: order.storeId,
          orderId: order.id,
          customerId: order.customerId,
          status: nextCodStatus,
          attemptsCount: 1,
          lastAttemptAt: new Date(),
          lastChannel: input.channel,
          verifiedBy: input.action === "confirm" ? tenant.userId : null,
          verifiedAt: input.action === "confirm" ? new Date() : null,
          notes: input.note || "",
        });
      }

      if (input.action === "confirm") {
        const wasDraft = order.orderStatus === "draft";
        const nextOrderStatus =
          wasDraft || order.orderStatus === "pending_confirmation"
            ? "confirmed"
            : order.orderStatus;

        if (wasDraft) {
          const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id));
          const loc = await this.resolveDefaultLocation(tx, tenant.workspaceId, order.storeId);
          const unreserved = items
            .filter((it) => it.variantId && it.qtyReserved + it.qtyFulfilled < it.quantity)
            .sort((a, b) => String(a.variantId).localeCompare(String(b.variantId)));

          for (const it of unreserved) {
            const needed = it.quantity - it.qtyReserved - it.qtyFulfilled;
            if (needed <= 0) continue;
            const locked = await tx.execute(
              sql`SELECT id, on_hand, reserved FROM inventory_levels WHERE variant_id = ${it.variantId} AND location_id = ${loc.id} FOR UPDATE`,
            );
            const lv = locked[0] as { id: string; on_hand: number; reserved: number } | undefined;
            if (lv) {
              const onHand = Number(lv.on_hand);
              const currentReserved = Number(lv.reserved);
              const avail = onHand - currentReserved;
              if (avail < needed) {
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
                locationId: loc.id,
                quantityChange: -needed,
                stockBefore: Math.max(0, avail),
                stockAfter: Math.max(0, onHand - nextReserved),
                reason: `Reserved for COD Confirmed Order ${order.orderNumber}`,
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

        await tx
          .update(orders)
          .set({
            version: order.version + 1,
            codConfirmationStatus: "confirmed",
            orderStatus: nextOrderStatus,
            updatedAt: new Date(),
          })
          .where(eq(orders.id, order.id));
      } else if (input.action === "reject_cancel") {
        if (isDeliveredOrderStatus(order.orderStatus, order.courierNormalizedStatus)) {
          throw new BadRequestException("Delivered orders cannot be cancelled via COD rejection.");
        }
        const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id));
        const loc = await this.resolveDefaultLocation(tx, tenant.workspaceId, order.storeId);
        const sortedItems = [...items].sort((a, b) =>
          String(a.variantId || "").localeCompare(String(b.variantId || "")),
        );
        for (const it of sortedItems) {
          if (it.variantId && (it.qtyReserved > 0 || it.qtyFulfilled > it.qtyReturned)) {
            const locked = await tx.execute(
              sql`SELECT id, on_hand, reserved FROM inventory_levels WHERE variant_id = ${it.variantId} AND location_id = ${loc.id} FOR UPDATE`,
            );
            const lv = locked[0] as { id: string; on_hand: number; reserved: number } | undefined;
            if (lv) {
              const beforeOnHand = Number(lv.on_hand);
              const beforeReserved = Number(lv.reserved);
              const releaseQty = Math.min(beforeReserved, it.qtyReserved);
              const nextReserved = Math.max(0, beforeReserved - releaseQty);
              const restoreOnHand = Math.max(0, it.qtyFulfilled - it.qtyReturned);
              const nextOnHand = beforeOnHand + restoreOnHand;

              await tx
                .update(inventoryLevels)
                .set({ onHand: nextOnHand, reserved: nextReserved, updatedAt: new Date() })
                .where(eq(inventoryLevels.id, lv.id));
              const totalRestored = releaseQty + restoreOnHand;
              if (totalRestored > 0) {
                await tx.insert(inventoryMovements).values({
                  workspaceId: tenant.workspaceId,
                  storeId: order.storeId,
                  productId: it.productId,
                  variantId: it.variantId,
                  locationId: loc.id,
                  quantityChange: totalRestored,
                  stockBefore: Math.max(0, beforeOnHand - beforeReserved),
                  stockAfter: Math.max(0, nextOnHand - nextReserved),
                  reason: `COD Rejected: ${order.orderNumber}`,
                  referenceType: "order_release",
                  referenceId: order.id,
                  actorId: tenant.userId,
                });
              }
            }
          }
          await tx
            .update(orderItems)
            .set({ qtyReserved: 0, qtyFulfilled: it.qtyReturned, qtyCancelled: it.quantity })
            .where(eq(orderItems.id, it.id));
        }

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

        await tx
          .update(orders)
          .set({
            version: order.version + 1,
            codConfirmationStatus: "rejected",
            orderStatus: "cancelled",
            cancelledAt: now,
            cancelReason: input.reason || input.note || "COD confirmation rejected",
            updatedAt: now,
          })
          .where(eq(orders.id, order.id));
      } else {
        await tx
          .update(orders)
          .set({ codConfirmationStatus: nextCodStatus, updatedAt: new Date() })
          .where(eq(orders.id, order.id));
      }

      if (order.customerId) {
        const outcomeMap: Record<typeof input.action, string> = {
          confirm: "confirmed",
          no_answer: "no_answer",
          callback_requested: "callback",
          reject_cancel: "rejected",
          send_prompt: "info",
        };
        await tx.insert(customerCommunications).values({
          workspaceId: tenant.workspaceId,
          storeId: order.storeId,
          customerId: order.customerId,
          orderId: order.id,
          channel: input.channel,
          direction: "outbound",
          outcome: outcomeMap[input.action],
          summary:
            input.note ||
            `COD ${input.action.replace(/_/g, " ")} for ${order.orderNumber}${input.reason ? `: ${input.reason}` : ""}`,
          actorId: tenant.userId,
        });
        await tx
          .update(customers)
          .set({ lastContactedAt: new Date(), updatedAt: new Date() })
          .where(eq(customers.id, order.customerId));
      }

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: order.storeId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "cod.action_recorded",
          entityType: "order",
          entityId: order.id,
          newValue: { action: input.action, codStatus: nextCodStatus, channel: input.channel },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return { success: true, codStatus: nextCodStatus };
    });
  }

  @Get("cod/messaging-accounts")
  @RequirePermissions("orders:read")
  async listMessagingAccounts(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const rows = await tx
        .select()
        .from(messagingAccounts)
        .where(eq(messagingAccounts.workspaceId, tenant.workspaceId))
        .orderBy(desc(messagingAccounts.createdAt));

      return {
        accounts: rows.map((row) => {
          let masked: Record<string, string> = {};
          if (row.credentialsEncrypted) {
            try {
              const raw = this.crypto.decryptJson<Record<string, string>>(row.credentialsEncrypted);
              for (const [k, v] of Object.entries(raw)) {
                masked[k] = this.crypto.maskSecret(v);
              }
            } catch {
              masked = {};
            }
          }
          return {
            id: row.id,
            provider: row.provider,
            name: row.name,
            status: row.status,
            templates: row.templates,
            maskedCredentials: masked,
            hasCredentials: Boolean(row.credentialsEncrypted),
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
          };
        }),
      };
    });
  }

  @Post("cod/messaging-accounts")
  @RequirePermissions("settings:manage")
  async saveMessagingAccount(@CurrentTenant() tenant: TenantContext, @Body() body: unknown) {
    const parsed = MessagingAccountSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || "Invalid messaging account.");
    }
    const input = parsed.data;

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const encrypted =
        Object.keys(input.credentials).length > 0 ? this.crypto.encryptJson(input.credentials) : undefined;

      if (input.id) {
        const [existing] = await tx
          .select()
          .from(messagingAccounts)
          .where(and(eq(messagingAccounts.id, input.id), eq(messagingAccounts.workspaceId, tenant.workspaceId)))
          .limit(1);
        if (!existing) throw new NotFoundException("Messaging channel not found.");

        const [updated] = await tx
          .update(messagingAccounts)
          .set({
            provider: input.provider,
            name: input.name,
            status: input.status,
            templates: input.templates,
            ...(encrypted ? { credentialsEncrypted: encrypted } : {}),
            updatedAt: new Date(),
          })
          .where(eq(messagingAccounts.id, existing.id))
          .returning();
        return { success: true, id: updated.id };
      }

      const [created] = await tx
        .insert(messagingAccounts)
        .values({
          workspaceId: tenant.workspaceId,
          provider: input.provider,
          name: input.name,
          status: input.status,
          credentialsEncrypted: encrypted || "",
          templates: input.templates,
        })
        .returning();

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "messaging_account.saved",
          entityType: "messaging_account",
          entityId: created.id,
          newValue: { provider: created.provider, name: created.name },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return { success: true, id: created.id };
    });
  }

  @Delete("cod/messaging-accounts/:id")
  @RequirePermissions("settings:manage")
  async deleteMessagingAccount(@CurrentTenant() tenant: TenantContext, @Param("id") id: string) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const deleted = await tx
        .delete(messagingAccounts)
        .where(and(eq(messagingAccounts.id, id), eq(messagingAccounts.workspaceId, tenant.workspaceId)))
        .returning({ id: messagingAccounts.id });
      if (!deleted[0]) throw new NotFoundException("Messaging account not found.");
      return { success: true };
    });
  }

  // =========================================================================
  // 3. DEDICATED RETURNS, QC INSPECTION, REFUNDS & EXCHANGES (RMA)
  // =========================================================================

  @Get("returns")
  @RequirePermissions("orders:read")
  async listReturns(@CurrentTenant() tenant: TenantContext, @Query("status") statusQ?: string) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const orderScope = buildStoreScopeCondition(orders.workspaceId, orders.storeId, tenant);
      const orderRows = await tx.select().from(orders).where(orderScope).orderBy(desc(orders.createdAt)).limit(500);
      const orderMap = new Map(orderRows.map((o) => [o.id, o]));
      const orderIds = orderRows.map((o) => o.id);

      const [rmaRows, returnItemsRows, refundRows, financeAccs] =
        orderIds.length > 0
          ? await Promise.all([
              tx
                .select()
                .from(orderReturns)
                .where(and(eq(orderReturns.workspaceId, tenant.workspaceId), inArray(orderReturns.orderId, orderIds)))
                .orderBy(desc(orderReturns.createdAt)),
              tx
                .select()
                .from(orderReturnItems)
                .where(eq(orderReturnItems.workspaceId, tenant.workspaceId)),
              tx
                .select()
                .from(refunds)
                .where(eq(refunds.workspaceId, tenant.workspaceId))
                .orderBy(desc(refunds.createdAt)),
              tx
                .select()
                .from(financeAccounts)
                .where(and(eq(financeAccounts.workspaceId, tenant.workspaceId), eq(financeAccounts.isActive, true)))
                .orderBy(asc(financeAccounts.sortOrder)),
            ])
          : [[], [], [], []];

      const itemsByReturn = new Map<string, typeof returnItemsRows>();
      for (const it of returnItemsRows) {
        if (!itemsByReturn.has(it.returnId)) itemsByReturn.set(it.returnId, []);
        itemsByReturn.get(it.returnId)!.push(it);
      }

      const refundsByReturn = new Map<string, typeof refundRows>();
      for (const rf of refundRows) {
        if (!rf.returnId) continue;
        if (!refundsByReturn.has(rf.returnId)) refundsByReturn.set(rf.returnId, []);
        refundsByReturn.get(rf.returnId)!.push(rf);
      }

      const mapped = rmaRows.map((r) => {
        const ord = orderMap.get(r.orderId);
        const cur = ord?.currencyCode || tenant.storeCurrency || "USD";
        const rItems = itemsByReturn.get(r.id) || [];
        const rRefunds = refundsByReturn.get(r.id) || [];
        const refundedMinor =
          rRefunds.reduce((s, x) => s + Number(x.amountMinor || 0), 0) || Number(r.refundAmountMinor || 0);

        return {
          id: r.id,
          rmaNumber: r.rmaNumber || `RMA-${r.id.slice(0, 6).toUpperCase()}`,
          orderId: r.orderId,
          orderNumber: ord?.orderNumber || "",
          orderTotal: ord ? fromMinorUnits(ord.totalMinor, cur) : 0,
          currencyCode: cur,
          customerId: r.customerId || ord?.customerId || null,
          customerName: ord?.shippingSnapshot?.fullName || "Customer",
          customerPhone: ord?.shippingSnapshot?.phone || "",
          customerCity: ord?.shippingSnapshot?.city || "",
          resolutionType: r.resolutionType,
          qcStatus: r.qcStatus,
          returnStatus: r.returnStatus,
          returnReason: r.returnReason,
          returnResolution: r.returnResolution,
          refundAmount: fromMinorUnits(refundedMinor, cur),
          refundMethod: r.refundMethod || "",
          exchangeOrderId: r.exchangeOrderId,
          restockedAt: r.restockedAt,
          createdAt: r.createdAt,
          items: rItems.map((it) => ({
            ...it,
            unitPrice: fromMinorUnits(it.unitPriceMinor, cur),
          })),
          refunds: rRefunds.map((rf) => ({
            ...rf,
            amount: fromMinorUnits(rf.amountMinor, rf.currencyCode || cur),
          })),
        };
      });

      const defaultCur = tenant.storeCurrency || tenant.defaultCurrency || "USD";
      const totalRefunded = mapped.reduce((s, r) => s + r.refundAmount, 0);
      const restockedUnits = returnItemsRows
        .filter((it) => it.qcOutcome === "restock" && it.processed)
        .reduce((s, it) => s + Number(it.quantity || 0), 0);

      const summary = {
        totalRmas: mapped.length,
        pendingInspection: mapped.filter((r) => r.qcStatus !== "inspected").length,
        awaitingRefund: mapped.filter((r) => r.resolutionType === "refund" && r.refundAmount <= 0).length,
        totalRefunded,
        restockedUnits,
        exchangesCreated: mapped.filter((r) => Boolean(r.exchangeOrderId)).length,
        currencyCode: defaultCur,
      };

      const filtered = statusQ && statusQ !== "all"
        ? mapped.filter((r) => {
            if (statusQ === "pending_qc") return r.qcStatus !== "inspected";
            if (statusQ === "inspected") return r.qcStatus === "inspected";
            if (statusQ === "refunded") return r.refundAmount > 0;
            if (statusQ === "exchange") return r.resolutionType === "exchange" || Boolean(r.exchangeOrderId);
            return r.returnStatus.toLowerCase().includes(statusQ.toLowerCase());
          })
        : mapped;

      return {
        summary,
        returns: filtered,
        accounts: financeAccs.map((a) => ({ id: a.id, name: a.name, kind: a.kind, accountType: a.kind, currencyCode: a.currencyCode })),
      };
    });
  }

  @Post("returns")
  @RequirePermissions("orders:write")
  async createReturnRma(@CurrentTenant() tenant: TenantContext, @Body() body: unknown) {
    const parsed = CreateReturnSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || "Invalid RMA request.");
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

      const origItems = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id));
      const cur = order.currencyCode || tenant.storeCurrency || "USD";
      const rmaNumber = `RMA-${Date.now().toString(36).toUpperCase().slice(-5)}-${Math.floor(100 + Math.random() * 900)}`;

      const [created] = await tx
        .insert(orderReturns)
        .values({
          workspaceId: tenant.workspaceId,
          storeId: order.storeId,
          orderId: order.id,
          customerId: order.customerId,
          rmaNumber,
          resolutionType: input.resolutionType,
          qcStatus: "pending",
          returnStatus: "Requested",
          returnReason: input.reason,
          returnResolution: "",
          updatedBy: tenant.userId,
        })
        .returning();

      const itemsToInsert =
        input.items && input.items.length > 0
          ? input.items.map((it) => {
              const matchedOrig = it.orderItemId
                ? origItems.find((o) => o.id === it.orderItemId)
                : origItems.find((o) => o.sku && o.sku === it.sku);
              return {
                workspaceId: tenant.workspaceId,
                returnId: created.id,
                orderItemId: matchedOrig?.id || it.orderItemId || null,
                productId: matchedOrig?.productId || it.productId || null,
                variantId: matchedOrig?.variantId || it.variantId || null,
                title: it.title,
                sku: it.sku || matchedOrig?.sku || "",
                quantity: it.quantity,
                unitPriceMinor: it.unitPrice > 0 ? toMinorUnits(it.unitPrice, cur) : matchedOrig?.unitPriceMinor || 0,
              };
            })
          : origItems.map((it) => ({
              workspaceId: tenant.workspaceId,
              returnId: created.id,
              orderItemId: it.id,
              productId: it.productId,
              variantId: it.variantId,
              title: it.title,
              sku: it.sku,
              quantity: Math.max(1, it.quantity - it.qtyReturned),
              unitPriceMinor: it.unitPriceMinor,
            }));

      if (itemsToInsert.length > 0) {
        await tx.insert(orderReturnItems).values(itemsToInsert);
      }

      if (order.customerId) {
        await tx.insert(customerCommunications).values({
          workspaceId: tenant.workspaceId,
          storeId: order.storeId,
          customerId: order.customerId,
          orderId: order.id,
          channel: "note",
          direction: "internal",
          outcome: "info",
          summary: `Opened ${rmaNumber} (${input.resolutionType}) for ${order.orderNumber}: ${input.reason}`,
          actorId: tenant.userId,
        });
      }

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: order.storeId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "return.created",
          entityType: "order_return",
          entityId: created.id,
          newValue: { rmaNumber, orderNumber: order.orderNumber, resolutionType: input.resolutionType },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return { success: true, rma: created };
    });
  }

  @Post("returns/:id/inspect")
  @RequirePermissions("inventory:adjust")
  async inspectReturnItems(
    @CurrentTenant() tenant: TenantContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const parsed = InspectReturnSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || "Invalid inspection payload.");
    }
    const input = parsed.data;

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [rma] = await tx
        .select()
        .from(orderReturns)
        .where(and(eq(orderReturns.id, id), eq(orderReturns.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!rma) throw new NotFoundException("Return RMA not found.");

      const [order] = await tx.select().from(orders).where(eq(orders.id, rma.orderId)).limit(1);
      if (!order) throw new NotFoundException("Associated order not found.");
      assertStoreAllowed(tenant, order.storeId);

      const rItems = await tx.select().from(orderReturnItems).where(eq(orderReturnItems.returnId, rma.id));
      const loc = await this.resolveDefaultLocation(tx, tenant.workspaceId, order.storeId);

      const decisionMap = new Map(input.items.map((i) => [i.returnItemId, i.qcOutcome]));
      let restockedAny = false;

      const sortedReturnItems = [...rItems].sort((a, b) =>
        String(a.variantId || "").localeCompare(String(b.variantId || "")),
      );
      for (const rItem of sortedReturnItems) {
        const outcome = decisionMap.get(rItem.id);
        if (!outcome) continue;

        if (!rItem.processed && rItem.variantId && rItem.quantity > 0) {
          const locked = await tx.execute(
            sql`SELECT id, on_hand, damaged FROM inventory_levels WHERE variant_id = ${rItem.variantId} AND location_id = ${loc.id} FOR UPDATE`,
          );
          const lv = locked[0] as { id: string; on_hand: number; damaged: number } | undefined;

          if (lv) {
            const beforeOnHand = Number(lv.on_hand);
            if (outcome === "restock") {
              restockedAny = true;
              const afterOnHand = beforeOnHand + rItem.quantity;
              await tx
                .update(inventoryLevels)
                .set({ onHand: afterOnHand, updatedAt: new Date() })
                .where(eq(inventoryLevels.id, lv.id));
              await tx.insert(inventoryMovements).values({
                workspaceId: tenant.workspaceId,
                storeId: order.storeId,
                productId: rItem.productId,
                variantId: rItem.variantId,
                locationId: loc.id,
                quantityChange: rItem.quantity,
                stockBefore: beforeOnHand,
                stockAfter: afterOnHand,
                reason: `RMA Restock (${rma.rmaNumber || rma.id.slice(0, 6)})`,
                referenceType: "return",
                referenceId: rma.id,
                actorId: tenant.userId,
              });
            } else if (outcome === "damaged") {
              await tx
                .update(inventoryLevels)
                .set({ damaged: Number(lv.damaged) + rItem.quantity, updatedAt: new Date() })
                .where(eq(inventoryLevels.id, lv.id));
              await tx.insert(inventoryMovements).values({
                workspaceId: tenant.workspaceId,
                storeId: order.storeId,
                productId: rItem.productId,
                variantId: rItem.variantId,
                locationId: loc.id,
                quantityChange: 0,
                stockBefore: beforeOnHand,
                stockAfter: beforeOnHand,
                reason: `RMA QC Damaged +${rItem.quantity} (${rma.rmaNumber || rma.id.slice(0, 6)})`,
                referenceType: "return",
                referenceId: rma.id,
                actorId: tenant.userId,
              });
            }
          }
        } else if (outcome === "restock") {
          restockedAny = true;
        }

        if (!rItem.processed && rItem.orderItemId) {
          const [orig] = await tx.select().from(orderItems).where(eq(orderItems.id, rItem.orderItemId)).limit(1);
          if (orig) {
            await tx
              .update(orderItems)
              .set({ qtyReturned: Math.min(orig.quantity, orig.qtyReturned + rItem.quantity) })
              .where(eq(orderItems.id, orig.id));
          }
        }

        await tx
          .update(orderReturnItems)
          .set({ qcOutcome: outcome, processed: true })
          .where(eq(orderReturnItems.id, rItem.id));
      }

      const [updatedRma] = await tx
        .update(orderReturns)
        .set({
          qcStatus: "inspected",
          returnStatus: restockedAny ? "Restocked & Inspected" : "Inspected",
          ...(input.note ? { returnResolution: input.note } : {}),
          ...(restockedAny ? { restockedAt: new Date() } : {}),
          updatedBy: tenant.userId,
          updatedAt: new Date(),
        })
        .where(eq(orderReturns.id, rma.id))
        .returning();

      if (order.orderStatus !== "returned" && order.orderStatus !== "cancelled") {
        await tx
          .update(orders)
          .set({ orderStatus: "returned", returnedAt: order.returnedAt || new Date(), updatedAt: new Date() })
          .where(eq(orders.id, order.id));
      }

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: order.storeId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "return.inspected",
          entityType: "order_return",
          entityId: rma.id,
          newValue: { qcStatus: "inspected", restockedAny },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return { success: true, rma: updatedRma };
    });
  }

  @Post("returns/:id/refund")
  @RequirePermissions("orders:refund")
  async issueReturnRefund(
    @CurrentTenant() tenant: TenantContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const parsed = RefundReturnSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || "Invalid refund payload.");
    }
    const input = parsed.data;

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [rma] = await tx
        .select()
        .from(orderReturns)
        .where(and(eq(orderReturns.id, id), eq(orderReturns.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!rma) throw new NotFoundException("Return RMA not found.");

      // Lock order row to serialize concurrent refund requests and prevent over-refunding
      await tx.execute(sql`SELECT id FROM orders WHERE id = ${rma.orderId} FOR UPDATE`);
      const [order] = await tx.select().from(orders).where(eq(orders.id, rma.orderId)).limit(1);
      if (!order) throw new NotFoundException("Order not found.");
      assertStoreAllowed(tenant, order.storeId);

      const cur = order.currencyCode || tenant.storeCurrency || "USD";
      const amountMinor = toMinorUnits(input.amount, cur);
      if (amountMinor <= 0) throw new BadRequestException("Refund amount must be positive.");

      const existingRefundRows = await tx
        .select({ amountMinor: refunds.amountMinor })
        .from(refunds)
        .where(and(eq(refunds.orderId, order.id), eq(refunds.workspaceId, tenant.workspaceId)));
      const existingOrderRefundsMinor = Math.max(
        existingRefundRows.reduce((s, r) => s + Number(r.amountMinor || 0), 0),
        Number(rma.refundAmountMinor || 0),
      );
      const orderTotalMinor = Number(order.totalMinor || 0);
      if (existingOrderRefundsMinor + amountMinor > orderTotalMinor) {
        throw new BadRequestException(
          `Refund amount exceeds remaining refundable balance (${cur} ${fromMinorUnits(Math.max(0, orderTotalMinor - existingOrderRefundsMinor), cur)} remaining of ${cur} ${fromMinorUnits(orderTotalMinor, cur)} order total).`,
        );
      }

      let targetAcc: typeof financeAccounts.$inferSelect | undefined;
      if (input.method !== "store_credit") {
        [targetAcc] = input.accountId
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
      }

      let finTxId: string | null = null;
      if (targetAcc) {
        const [finTx] = await tx
          .insert(financeTransactions)
          .values({
            workspaceId: tenant.workspaceId,
            storeId: order.storeId,
            accountId: targetAcc.id,
            entryType: "customer_refund",
            cashDirection: "out",
            title: `Customer refund — ${order.orderNumber} (${rma.rmaNumber || "RMA"})`,
            category: "Refunds",
            currencyCode: cur,
            amountMinor,
            occurredOn: new Date().toISOString().slice(0, 10),
            reference: rma.rmaNumber || order.orderNumber,
            counterparty: order.shippingSnapshot?.fullName || "",
            note: input.reason || rma.returnReason || "",
            source: "rma_refund",
            orderId: order.id,
            createdBy: tenant.userId,
          })
          .returning();
        finTxId = finTx.id;
      }

      const [refundRow] = await tx
        .insert(refunds)
        .values({
          workspaceId: tenant.workspaceId,
          storeId: order.storeId,
          orderId: order.id,
          returnId: rma.id,
          customerId: rma.customerId || order.customerId,
          amountMinor,
          currencyCode: cur,
          method: input.method,
          accountId: targetAcc?.id || null,
          financeTransactionId: finTxId,
          reason: input.reason || rma.returnReason || "RMA refund",
          status: "completed",
          processedBy: tenant.userId,
        })
        .returning();

      const totalRefundedMinor = Number(rma.refundAmountMinor || 0) + amountMinor;
      const [updatedRma] = await tx
        .update(orderReturns)
        .set({
          refundAmountMinor: totalRefundedMinor,
          refundMethod: input.method,
          refundTransactionId: finTxId || rma.refundTransactionId,
          returnStatus: "Refunded",
          returnResolution: `Refund issued (${input.method})`,
          updatedBy: tenant.userId,
          updatedAt: new Date(),
        })
        .where(eq(orderReturns.id, rma.id))
        .returning();

      await tx
        .update(orders)
        .set({
          paymentStatus: totalRefundedMinor >= Number(order.totalMinor || 0) ? "Refunded" : "Partially Refunded",
          updatedAt: new Date(),
        })
        .where(eq(orders.id, order.id));

      // Auto-credit customer's Store Credit Wallet when refunding via store_credit
      const creditCustomerId = rma.customerId || order.customerId;
      if (input.method === "store_credit" && creditCustomerId) {
        const lockedCust = await tx.execute(
          sql`SELECT id, store_credit_balance_minor, loyalty_points_balance
              FROM customers
              WHERE id = ${creditCustomerId} AND workspace_id = ${tenant.workspaceId}
              FOR UPDATE`,
        );
        const cRow = lockedCust[0] as
          | { id: string; store_credit_balance_minor: number | string; loyalty_points_balance: number | string }
          | undefined;
        if (cRow) {
          const nextCredit = Number(cRow.store_credit_balance_minor || 0) + amountMinor;
          const curPoints = Number(cRow.loyalty_points_balance || 0);
          await tx
            .update(customers)
            .set({ storeCreditBalanceMinor: nextCredit, updatedAt: new Date() })
            .where(eq(customers.id, cRow.id));
          await tx.insert(storeCreditTransactions).values({
            workspaceId: tenant.workspaceId,
            storeId: order.storeId,
            customerId: cRow.id,
            orderId: order.id,
            returnId: rma.id,
            kind: "rma_credit",
            amountMinor,
            pointsDelta: 0,
            balanceAfterMinor: nextCredit,
            pointsAfter: curPoints,
            currencyCode: cur,
            reason: `RMA ${rma.rmaNumber || rma.id.slice(0, 8)} Store Credit Refund`,
            actorId: tenant.userId,
          });
        }
      }

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: order.storeId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "return.refunded",
          entityType: "refund",
          entityId: refundRow.id,
          newValue: { amountMinor, method: input.method, orderNumber: order.orderNumber },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return { success: true, refund: refundRow, rma: updatedRma };
    });
  }

  @Post("returns/:id/exchange")
  @RequirePermissions("orders:write")
  async createExchangeOrder(
    @CurrentTenant() tenant: TenantContext,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const parsed = ExchangeReturnSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || "Invalid exchange request.");
    }
    const input = parsed.data;

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [rma] = await tx
        .select()
        .from(orderReturns)
        .where(and(eq(orderReturns.id, id), eq(orderReturns.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!rma) throw new NotFoundException("Return RMA not found.");
      if (rma.exchangeOrderId) {
        throw new ConflictException("An exchange order has already been created for this RMA.");
      }

      const [origOrder] = await tx.select().from(orders).where(eq(orders.id, rma.orderId)).limit(1);
      if (!origOrder) throw new NotFoundException("Original order not found.");
      assertStoreAllowed(tenant, origOrder.storeId);

      const cur = origOrder.currencyCode || tenant.storeCurrency || "USD";
      const rmaItems = await tx.select().from(orderReturnItems).where(eq(orderReturnItems.returnId, rma.id));

      const exchangeItems =
        input.items && input.items.length > 0
          ? input.items
          : rmaItems.map((it) => ({
              productId: it.productId,
              variantId: it.variantId,
              title: it.title,
              sku: it.sku,
              variantLabel: "",
              quantity: it.quantity,
              unitPrice: 0,
            }));

      if (exchangeItems.length === 0) {
        throw new BadRequestException("Exchange order requires at least one item.");
      }

      const subtotalMinor = exchangeItems.reduce(
        (s, it) => s + toMinorUnits(it.unitPrice || 0, cur) * it.quantity,
        0,
      );
      const shippingMinor = toMinorUnits(input.shippingCharge || 0, cur);
      const totalMinor = subtotalMinor + shippingMinor;
      const exOrderNumber = `EX-${origOrder.orderNumber.replace(/^#/, "")}-${Math.floor(10 + Math.random() * 89)}`;

      const [exchangeOrder] = await tx
        .insert(orders)
        .values({
          workspaceId: tenant.workspaceId,
          storeId: origOrder.storeId,
          customerId: origOrder.customerId,
          orderNumber: exOrderNumber,
          sourcePlatform: "exchange",
          currencyCode: cur,
          subtotalMinor,
          shippingMinor,
          discountMinor: 0,
          totalMinor,
          advancePaidMinor: 0,
          codDueMinor: totalMinor,
          version: 1,
          orderStatus: "confirmed",
          codConfirmationStatus: totalMinor > 0 ? "confirmed" : "not_required",
          paymentMethod: totalMinor > 0 ? "COD" : "Exchange Replacement",
          paymentStatus: totalMinor > 0 ? "Unpaid" : "Paid",
          fulfillmentStatus: "unfulfilled",
          shippingSnapshot: origOrder.shippingSnapshot,
          tags: ["exchange", rma.rmaNumber || "RMA"],
          internalNotes: input.notes || `Exchange replacement for ${origOrder.orderNumber} (${rma.rmaNumber})`,
        })
        .returning();

      const loc = await this.resolveDefaultLocation(tx, tenant.workspaceId, origOrder.storeId);
      const variantItems = exchangeItems
        .filter((it) => Boolean(it.variantId))
        .sort((a, b) => String(a.variantId).localeCompare(String(b.variantId)));

      const reservedVariants = new Set<string>();
      for (const it of variantItems) {
        const locked = await tx.execute(
          sql`SELECT id, on_hand, reserved FROM inventory_levels WHERE variant_id = ${it.variantId} AND location_id = ${loc.id} FOR UPDATE`,
        );
        const lv = locked[0] as { id: string; on_hand: number; reserved: number } | undefined;
        if (lv) {
          const onHand = Number(lv.on_hand);
          const reserved = Number(lv.reserved);
          const available = onHand - reserved;
          if (available < it.quantity) {
            throw new ConflictException(
              `Insufficient stock for exchange item "${it.title}": requested ${it.quantity}, available ${Math.max(0, available)}.`,
            );
          }
          const nextReserved = reserved + it.quantity;
          await tx
            .update(inventoryLevels)
            .set({ reserved: nextReserved, updatedAt: new Date() })
            .where(eq(inventoryLevels.id, lv.id));
          await tx.insert(inventoryMovements).values({
            workspaceId: tenant.workspaceId,
            storeId: origOrder.storeId,
            productId: it.productId || null,
            variantId: it.variantId || null,
            locationId: loc.id,
            quantityChange: -it.quantity,
            stockBefore: Math.max(0, onHand - reserved),
            stockAfter: Math.max(0, onHand - nextReserved),
            reason: `Reserved for Exchange ${exOrderNumber}`,
            referenceType: "order_reservation",
            referenceId: exchangeOrder.id,
            actorId: tenant.userId,
          });
          reservedVariants.add(String(it.variantId));
        }
      }

      for (const it of exchangeItems) {
        let unitCostMinor = 0;
        let resolvedVariantId = it.variantId || null;
        if (it.productId) {
          const [prod] = await tx
            .select()
            .from(products)
            .where(and(eq(products.id, it.productId), eq(products.workspaceId, tenant.workspaceId)))
            .limit(1);
          if (prod) unitCostMinor = prod.costTotalMinor;
        }
        if (resolvedVariantId) {
          const [v] = await tx
            .select()
            .from(productVariants)
            .where(and(eq(productVariants.id, resolvedVariantId), eq(productVariants.workspaceId, tenant.workspaceId)))
            .limit(1);
          if (v && v.costMinor > 0) unitCostMinor = v.costMinor;
        }

        const unitMinor = toMinorUnits(it.unitPrice || 0, cur);
        await tx.insert(orderItems).values({
          workspaceId: tenant.workspaceId,
          orderId: exchangeOrder.id,
          productId: it.productId || null,
          variantId: resolvedVariantId,
          title: it.title,
          sku: it.sku || "",
          variantLabel: it.variantLabel || "",
          quantity: it.quantity,
          qtyReserved: resolvedVariantId && reservedVariants.has(String(resolvedVariantId)) ? it.quantity : 0,
          qtyFulfilled: 0,
          qtyReturned: 0,
          qtyCancelled: 0,
          unitPriceMinor: unitMinor,
          unitCostMinor,
          lineTotalMinor: unitMinor * it.quantity,
        });
      }

      const [updatedRma] = await tx
        .update(orderReturns)
        .set({
          exchangeOrderId: exchangeOrder.id,
          resolutionType: "exchange",
          returnStatus: "Exchange Created",
          returnResolution: `Exchange Order ${exOrderNumber}`,
          updatedBy: tenant.userId,
          updatedAt: new Date(),
        })
        .where(eq(orderReturns.id, rma.id))
        .returning();

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: origOrder.storeId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "return.exchange_created",
          entityType: "order_return",
          entityId: rma.id,
          newValue: { exchangeOrderId: exchangeOrder.id, exchangeOrderNumber: exOrderNumber },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return { success: true, exchangeOrder, rma: updatedRma };
    });
  }
}
