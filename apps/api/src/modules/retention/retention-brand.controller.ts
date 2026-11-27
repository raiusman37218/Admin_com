import { randomBytes, randomUUID } from "node:crypto";
import { resolveCname, resolveTxt } from "node:dns/promises";
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Patch,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { FastifyRequest } from "fastify";
import { z } from "zod";
import { DatabaseService } from "../../db";
import {
  customers,
  loyaltyPrograms,
  orderItems,
  orderReturnItems,
  orderReturns,
  orders,
  storeCreditTransactions,
  stores,
  workspaces,
} from "../../db/schema";
import { AuditService } from "../../common/audit.service";
import { RedisService } from "../../common/redis.service";
import { CurrentTenant, TenantContext } from "../../common/decorators/current-tenant.decorator";
import { PublicRoute, RequirePermissions } from "../../common/decorators/permissions.decorator";
import { assertStoreAllowed, buildStoreScopeCondition } from "../../common/tenant-scope";
import {
  computePointsRedemptionValueMinor,
  DEFAULT_LOYALTY_PROGRAM,
  evaluateReturnEligibility,
  generateDomainVerificationToken,
  verifyOrderContactOwnership,
} from "./loyalty-engine";

const PublicReturnLookupSchema = z.object({
  orderNumber: z.string().trim().min(2).max(80),
  contact: z.string().trim().min(5).max(160),
});

const PublicReturnRequestSchema = z.object({
  orderNumber: z.string().trim().min(2).max(80),
  contact: z.string().trim().min(5).max(160),
  resolutionType: z.enum(["refund", "exchange", "store_credit"]).default("store_credit"),
  reason: z.string().trim().min(3).max(500),
  items: z
    .array(
      z.object({
        orderItemId: z.string().uuid(),
        quantity: z.coerce.number().int().min(1).max(100),
      }),
    )
    .min(1)
    .max(50),
});

const UpdateLoyaltyProgramSchema = z.object({
  enabled: z.boolean().optional(),
  pointsPerUnit: z.coerce.number().int().min(0).max(1000).optional(),
  spendUnitMinor: z.coerce.number().int().min(100).max(100_000_000).optional(),
  pointValueMinor: z.coerce.number().int().min(1).max(10_000_000).optional(),
  minRedeemPoints: z.coerce.number().int().min(1).max(1_000_000).optional(),
  returnWindowDays: z.coerce.number().int().min(1).max(365).optional(),
  allowSelfServiceReturns: z.boolean().optional(),
});

const AdjustWalletSchema = z.object({
  customerId: z.string().uuid(),
  kind: z
    .enum([
      "credit_issued",
      "credit_redeemed",
      "rma_credit",
      "points_earned",
      "points_redeemed",
      "adjustment",
    ])
    .default("credit_issued"),
  amountMinor: z.coerce.number().int().optional().default(0),
  pointsDelta: z.coerce.number().int().optional().default(0),
  reason: z.string().trim().min(2).max(400),
});

const ConvertPointsSchema = z.object({
  customerId: z.string().uuid(),
  pointsToRedeem: z.coerce.number().int().min(1),
  reason: z.string().trim().max(300).optional().default("Converted loyalty points to store credit"),
});

const UpdateBrandingSchema = z.object({
  brandName: z.string().trim().min(2).max(120).optional(),
  tagline: z.string().trim().max(240).optional(),
  logoUrl: z.string().trim().max(500).optional().nullable(),
  faviconUrl: z.string().trim().max(500).optional().nullable(),
  accentColor: z
    .string()
    .trim()
    .regex(/^#[0-9a-fA-F]{6}$/, "Accent color must be a 6-digit hex code like #2447C5.")
    .optional(),
  customDomain: z.string().trim().max(180).optional().nullable(),
  emailSenderName: z.string().trim().max(120).optional(),
  replyToEmail: z
    .preprocess(
      (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
      z.string().trim().email("Reply-to must be a valid email address.").max(160).optional(),
    ),
  invoiceFooter: z.string().trim().max(400).optional(),
  hidePoweredBy: z.boolean().optional(),
});

function maskFirstName(fullName?: string | null): string {
  const first = String(fullName || "Customer").trim().split(/\s+/)[0] || "Customer";
  return first.length <= 2 ? first : `${first.slice(0, 2)}${"•".repeat(Math.min(6, first.length - 2))}`;
}

function generateRmaNumber(): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const rand = randomBytes(2).toString("hex").toUpperCase();
  return `RMA-${datePart}-${rand}`;
}

function sanitizeCustomDomain(raw?: string | null): string {
  if (!raw) return "";
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/:\d+$/, "");
  if (!cleaned) return "";
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(cleaned)) {
    throw new BadRequestException("Custom domain must be a valid domain name (e.g. shop.yourbrand.com).");
  }
  return cleaned;
}

@Controller("api/v1")
export class RetentionBrandController {
  constructor(
    private readonly dbService: DatabaseService,
    private readonly audit: AuditService,
    private readonly redis: RedisService,
  ) {}

  private async resolveActiveStore(tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      if (tenant.storeId) {
        assertStoreAllowed(tenant, tenant.storeId);
        const [store] = await tx
          .select()
          .from(stores)
          .where(and(eq(stores.workspaceId, tenant.workspaceId), eq(stores.id, tenant.storeId)))
          .limit(1);
        if (store) return store;
      }
      const wsStores = await tx
        .select()
        .from(stores)
        .where(eq(stores.workspaceId, tenant.workspaceId))
        .orderBy(asc(stores.createdAt));
      const allowed = tenant.allowedStoreIds
        ? wsStores.find((s) => tenant.allowedStoreIds!.includes(s.id))
        : wsStores[0];
      if (!allowed) {
        throw new BadRequestException("No active store found in this workspace.");
      }
      return allowed;
    });
  }

  private async findVerifiedPublicOrder(orderNumber: string, contact: string) {
    const cleanNum = orderNumber.trim().replace(/^#/, "");
    return this.dbService.withPlatformScope(async (tx) => {
      const candidates = await tx
        .select({
          order: orders,
          store: stores,
          workspace: workspaces,
        })
        .from(orders)
        .innerJoin(stores, eq(orders.storeId, stores.id))
        .innerJoin(workspaces, eq(orders.workspaceId, workspaces.id))
        .where(sql`lower(${orders.orderNumber}) = lower(${cleanNum})`)
        .limit(10);

      for (const candidate of candidates) {
        const snap = candidate.order.shippingSnapshot || {};
        if (verifyOrderContactOwnership(contact, { phone: snap.phone, email: snap.email })) {
          return candidate;
        }
        if (candidate.order.customerId) {
          const [cust] = await tx
            .select({ phone: customers.phone, email: customers.email })
            .from(customers)
            .where(eq(customers.id, candidate.order.customerId))
            .limit(1);
          if (cust && verifyOrderContactOwnership(contact, { phone: cust.phone, email: cust.email })) {
            return candidate;
          }
        }
      }
      return null;
    });
  }

  // =========================================================================
  // 1. PUBLIC SELF-SERVICE RETURN & EXCHANGE (RMA) PORTAL
  // =========================================================================

  @Post("public/returns/lookup")
  @PublicRoute()
  async lookupPublicOrderForReturn(@Body() body: unknown) {
    const input = PublicReturnLookupSchema.parse(body);
    const matched = await this.findVerifiedPublicOrder(input.orderNumber, input.contact);
    if (!matched) {
      throw new NotFoundException(
        "We could not verify an order with that order number and phone/email. Please double-check your details.",
      );
    }

    const { order, store, workspace } = matched;

    return this.dbService.withTenant(workspace.id, async (tx) => {
      const [items, existingReturns, programRows] = await Promise.all([
        tx.select().from(orderItems).where(eq(orderItems.orderId, order.id)),
        tx
          .select()
          .from(orderReturns)
          .where(eq(orderReturns.orderId, order.id))
          .orderBy(desc(orderReturns.createdAt)),
        tx
          .select()
          .from(loyaltyPrograms)
          .where(eq(loyaltyPrograms.workspaceId, workspace.id))
          .limit(1),
      ]);

      const program = programRows[0] || DEFAULT_LOYALTY_PROGRAM;
      const eligibility = program.allowSelfServiceReturns
        ? evaluateReturnEligibility(order, program.returnWindowDays)
        : {
            eligible: false,
            reason: "Self-service returns are currently disabled for this brand. Please contact the store directly.",
            daysRemaining: 0,
          };

      const branding = ((store.settings || {}).branding as Record<string, unknown>) || {};

      return {
        success: true,
        store: {
          name: String(branding.brandName || store.name),
          logoUrl: store.logoUrl || workspace.logoUrl || "/brand-mark.svg",
          accentColor: String(branding.accentColor || "#2447C5"),
          tagline: String(branding.tagline || ""),
          currencyCode: order.currencyCode || store.currencyCode,
        },
        order: {
          orderNumber: order.orderNumber,
          orderStatus: order.orderStatus,
          placedAt: order.placedAt,
          deliveredAt: order.deliveredAt,
          totalMinor: order.totalMinor,
          currencyCode: order.currencyCode,
          customerMaskedName: maskFirstName(order.shippingSnapshot?.fullName),
          city: order.shippingSnapshot?.city || "",
        },
        eligibility,
        items: items.map((it) => ({
          id: it.id,
          title: it.title,
          sku: it.sku,
          variantLabel: it.variantLabel,
          quantity: it.quantity,
          unitPriceMinor: it.unitPriceMinor,
          lineTotalMinor: it.lineTotalMinor,
        })),
        existingReturns: existingReturns.map((r) => ({
          id: r.id,
          rmaNumber: r.rmaNumber,
          resolutionType: r.resolutionType,
          returnStatus: r.returnStatus,
          returnReason: r.returnReason,
          returnResolution: r.returnResolution,
          createdAt: r.createdAt,
        })),
      };
    });
  }

  @Post("public/returns/request")
  @PublicRoute()
  async submitPublicReturnRequest(@Body() body: unknown, @Req() req: FastifyRequest) {
    const input = PublicReturnRequestSchema.parse(body);
    const matched = await this.findVerifiedPublicOrder(input.orderNumber, input.contact);
    if (!matched) {
      throw new NotFoundException(
        "Unable to verify your order details. Please check the order number and phone/email.",
      );
    }

    const { order, store, workspace } = matched;

    const created = await this.dbService.withTenant(workspace.id, async (tx) => {
      const [programRow] = await tx
        .select()
        .from(loyaltyPrograms)
        .where(eq(loyaltyPrograms.workspaceId, workspace.id))
        .limit(1);
      const program = programRow || DEFAULT_LOYALTY_PROGRAM;

      if (!program.allowSelfServiceReturns) {
        throw new ForbiddenException("Self-service returns are disabled for this store.");
      }

      const eligibility = evaluateReturnEligibility(order, program.returnWindowDays);
      if (!eligibility.eligible) {
        throw new BadRequestException(eligibility.reason);
      }

      const openReturns = await tx
        .select({ id: orderReturns.id, rmaNumber: orderReturns.rmaNumber, returnStatus: orderReturns.returnStatus })
        .from(orderReturns)
        .where(eq(orderReturns.orderId, order.id));

      const activeOpen = openReturns.find(
        (r) => !["rejected", "cancelled", "closed"].includes(String(r.returnStatus || "").toLowerCase()),
      );
      if (activeOpen) {
        throw new ConflictException(
          `A return request (${activeOpen.rmaNumber}) is already active for order #${order.orderNumber}.`,
        );
      }

      const dbItems = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id));
      const itemById = new Map(dbItems.map((it) => [it.id, it]));

      const validatedItems = input.items.map((reqItem) => {
        const found = itemById.get(reqItem.orderItemId);
        if (!found) {
          throw new BadRequestException("One or more selected items do not belong to this order.");
        }
        if (reqItem.quantity > found.quantity) {
          throw new BadRequestException(
            `Requested return quantity for "${found.title}" exceeds ordered quantity (${found.quantity}).`,
          );
        }
        return { found, quantity: reqItem.quantity };
      });

      const rmaNumber = generateRmaNumber();
      const [rmaRow] = await tx
        .insert(orderReturns)
        .values({
          workspaceId: workspace.id,
          storeId: store.id,
          orderId: order.id,
          customerId: order.customerId,
          rmaNumber,
          resolutionType: input.resolutionType,
          qcStatus: "pending",
          returnStatus: "Requested",
          returnReason: input.reason,
          returnResolution: `Customer self-service request (${input.resolutionType})`,
        })
        .returning();

      await tx.insert(orderReturnItems).values(
        validatedItems.map(({ found, quantity }) => ({
          workspaceId: workspace.id,
          returnId: rmaRow.id,
          orderItemId: found.id,
          productId: found.productId,
          variantId: found.variantId,
          title: found.title,
          sku: found.sku,
          quantity,
          unitPriceMinor: found.unitPriceMinor,
          qcOutcome: "pending",
          processed: false,
        })),
      );

      await tx
        .update(orders)
        .set({ orderStatus: "return_requested", updatedAt: new Date() })
        .where(eq(orders.id, order.id));

      await this.audit.log(
        {
          workspaceId: workspace.id,
          storeId: store.id,
          actorRole: "customer_self_service",
          action: "return.self_service_requested",
          entityType: "order_return",
          entityId: rmaRow.id,
          newValue: {
            rmaNumber,
            orderNumber: order.orderNumber,
            resolutionType: input.resolutionType,
            itemsCount: validatedItems.length,
          },
          requestId: String(req.id || randomUUID()),
          ipAddress: req.ip,
        },
        tx,
      );

      return rmaRow;
    });

    await this.redis.publishTenantEvent({
      id: randomUUID(),
      type: "order.updated",
      workspaceId: workspace.id,
      storeId: store.id,
      payload: {
        orderId: order.id,
        orderNumber: order.orderNumber,
        rmaNumber: created.rmaNumber,
        orderStatus: "return_requested",
      },
      occurredAt: new Date().toISOString(),
    });

    return {
      success: true,
      rma: {
        id: created.id,
        rmaNumber: created.rmaNumber,
        resolutionType: created.resolutionType,
        returnStatus: created.returnStatus,
        returnReason: created.returnReason,
        createdAt: created.createdAt,
      },
    };
  }

  // =========================================================================
  // 2. STORE CREDIT WALLET & LOYALTY POINTS ENGINE
  // =========================================================================

  @Get("loyalty/program")
  @RequirePermissions("customers:read")
  async getLoyaltyProgram(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [row] = await tx
        .select()
        .from(loyaltyPrograms)
        .where(eq(loyaltyPrograms.workspaceId, tenant.workspaceId))
        .limit(1);

      return {
        success: true,
        program: row || { workspaceId: tenant.workspaceId, ...DEFAULT_LOYALTY_PROGRAM },
      };
    });
  }

  @Patch("loyalty/program")
  @RequirePermissions("settings:manage")
  async updateLoyaltyProgram(
    @CurrentTenant() tenant: TenantContext,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const input = UpdateLoyaltyProgramSchema.parse(body);

    const saved = await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [existing] = await tx
        .select()
        .from(loyaltyPrograms)
        .where(eq(loyaltyPrograms.workspaceId, tenant.workspaceId))
        .limit(1);

      let row;
      if (existing) {
        [row] = await tx
          .update(loyaltyPrograms)
          .set({
            enabled: input.enabled ?? existing.enabled,
            pointsPerUnit: input.pointsPerUnit ?? existing.pointsPerUnit,
            spendUnitMinor: input.spendUnitMinor ?? existing.spendUnitMinor,
            pointValueMinor: input.pointValueMinor ?? existing.pointValueMinor,
            minRedeemPoints: input.minRedeemPoints ?? existing.minRedeemPoints,
            returnWindowDays: input.returnWindowDays ?? existing.returnWindowDays,
            allowSelfServiceReturns: input.allowSelfServiceReturns ?? existing.allowSelfServiceReturns,
            updatedAt: new Date(),
          })
          .where(eq(loyaltyPrograms.id, existing.id))
          .returning();
      } else {
        [row] = await tx
          .insert(loyaltyPrograms)
          .values({
            workspaceId: tenant.workspaceId,
            enabled: input.enabled ?? DEFAULT_LOYALTY_PROGRAM.enabled,
            pointsPerUnit: input.pointsPerUnit ?? DEFAULT_LOYALTY_PROGRAM.pointsPerUnit,
            spendUnitMinor: input.spendUnitMinor ?? DEFAULT_LOYALTY_PROGRAM.spendUnitMinor,
            pointValueMinor: input.pointValueMinor ?? DEFAULT_LOYALTY_PROGRAM.pointValueMinor,
            minRedeemPoints: input.minRedeemPoints ?? DEFAULT_LOYALTY_PROGRAM.minRedeemPoints,
            returnWindowDays: input.returnWindowDays ?? DEFAULT_LOYALTY_PROGRAM.returnWindowDays,
            allowSelfServiceReturns:
              input.allowSelfServiceReturns ?? DEFAULT_LOYALTY_PROGRAM.allowSelfServiceReturns,
          })
          .returning();
      }

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "loyalty.program.updated",
          entityType: "loyalty_program",
          entityId: row.id,
          newValue: {
            enabled: row.enabled,
            pointsPerUnit: row.pointsPerUnit,
            spendUnitMinor: row.spendUnitMinor,
            pointValueMinor: row.pointValueMinor,
            returnWindowDays: row.returnWindowDays,
          },
          requestId: String(req.id || randomUUID()),
          ipAddress: req.ip,
        },
        tx,
      );

      return row;
    });

    return { success: true, program: saved };
  }

  @Get("loyalty/wallets")
  @RequirePermissions("customers:read")
  async listWalletsAndLedger(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const scopeCond = buildStoreScopeCondition(customers.workspaceId, customers.storeId, tenant);
      const [custRows, txRows, programRows] = await Promise.all([
        tx
          .select({
            id: customers.id,
            storeId: customers.storeId,
            fullName: customers.fullName,
            email: customers.email,
            phone: customers.phone,
            ordersCount: customers.ordersCount,
            lifetimeValueMinor: customers.lifetimeValueMinor,
            storeCreditBalanceMinor: customers.storeCreditBalanceMinor,
            loyaltyPointsBalance: customers.loyaltyPointsBalance,
            currencyCode: customers.currencyCode,
          })
          .from(customers)
          .where(scopeCond)
          .orderBy(desc(customers.storeCreditBalanceMinor), desc(customers.loyaltyPointsBalance), asc(customers.fullName))
          .limit(100),
        tx
          .select()
          .from(storeCreditTransactions)
          .where(eq(storeCreditTransactions.workspaceId, tenant.workspaceId))
          .orderBy(desc(storeCreditTransactions.createdAt))
          .limit(60),
        tx
          .select()
          .from(loyaltyPrograms)
          .where(eq(loyaltyPrograms.workspaceId, tenant.workspaceId))
          .limit(1),
      ]);

      const custMap = new Map(custRows.map((c) => [c.id, c]));
      const totalCreditOutstandingMinor = custRows.reduce(
        (sum, c) => sum + Number(c.storeCreditBalanceMinor || 0),
        0,
      );
      const totalPointsOutstanding = custRows.reduce(
        (sum, c) => sum + Number(c.loyaltyPointsBalance || 0),
        0,
      );
      const activeWalletsCount = custRows.filter(
        (c) => Number(c.storeCreditBalanceMinor || 0) > 0 || Number(c.loyaltyPointsBalance || 0) > 0,
      ).length;

      return {
        success: true,
        program: programRows[0] || { workspaceId: tenant.workspaceId, ...DEFAULT_LOYALTY_PROGRAM },
        summary: {
          totalCreditOutstandingMinor,
          totalPointsOutstanding,
          activeWalletsCount,
          currencyCode: custRows[0]?.currencyCode || "USD",
        },
        wallets: custRows,
        transactions: txRows.map((t) => {
          const cust = custMap.get(t.customerId);
          return {
            ...t,
            customerName: cust?.fullName || "Customer",
            customerPhone: cust?.phone || "",
          };
        }),
      };
    });
  }

  @Post("loyalty/adjust")
  @RequirePermissions("customers:write")
  async adjustCustomerWallet(
    @CurrentTenant() tenant: TenantContext,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const input = AdjustWalletSchema.parse(body);
    if (input.amountMinor === 0 && input.pointsDelta === 0) {
      throw new BadRequestException("Provide a non-zero store credit amount or loyalty points delta.");
    }

    const result = await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const locked = await tx.execute(
        sql`SELECT id, store_id, full_name, currency_code, store_credit_balance_minor, loyalty_points_balance
            FROM customers
            WHERE id = ${input.customerId} AND workspace_id = ${tenant.workspaceId}
            FOR UPDATE`,
      );
      const cust = locked[0] as
        | {
            id: string;
            store_id: string;
            full_name: string;
            currency_code: string;
            store_credit_balance_minor: number | string;
            loyalty_points_balance: number | string;
          }
        | undefined;

      if (!cust) {
        throw new NotFoundException("Customer not found in this workspace.");
      }
      assertStoreAllowed(tenant, cust.store_id);

      const curCredit = Number(cust.store_credit_balance_minor || 0);
      const curPoints = Number(cust.loyalty_points_balance || 0);
      const nextCredit = curCredit + input.amountMinor;
      const nextPoints = curPoints + input.pointsDelta;

      if (nextCredit < 0) {
        throw new BadRequestException("Store credit balance cannot go below zero.");
      }
      if (nextPoints < 0) {
        throw new BadRequestException("Loyalty points balance cannot go below zero.");
      }

      await tx
        .update(customers)
        .set({
          storeCreditBalanceMinor: nextCredit,
          loyaltyPointsBalance: nextPoints,
          updatedAt: new Date(),
        })
        .where(eq(customers.id, cust.id));

      const [ledgerRow] = await tx
        .insert(storeCreditTransactions)
        .values({
          workspaceId: tenant.workspaceId,
          storeId: cust.store_id,
          customerId: cust.id,
          kind: input.kind,
          amountMinor: input.amountMinor,
          pointsDelta: input.pointsDelta,
          balanceAfterMinor: nextCredit,
          pointsAfter: nextPoints,
          currencyCode: cust.currency_code || "USD",
          reason: input.reason,
          actorId: tenant.userId,
        })
        .returning();

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: cust.store_id,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "loyalty.wallet.adjusted",
          entityType: "customer",
          entityId: cust.id,
          previousValue: { storeCreditBalanceMinor: curCredit, loyaltyPointsBalance: curPoints },
          newValue: {
            storeCreditBalanceMinor: nextCredit,
            loyaltyPointsBalance: nextPoints,
            kind: input.kind,
            reason: input.reason,
          },
          requestId: String(req.id || randomUUID()),
          ipAddress: req.ip,
        },
        tx,
      );

      return {
        customerId: cust.id,
        customerName: cust.full_name,
        storeCreditBalanceMinor: nextCredit,
        loyaltyPointsBalance: nextPoints,
        transaction: ledgerRow,
      };
    });

    return { success: true, ...result };
  }

  @Post("loyalty/convert-points")
  @RequirePermissions("customers:write")
  async convertPointsToStoreCredit(
    @CurrentTenant() tenant: TenantContext,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const input = ConvertPointsSchema.parse(body);

    const result = await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [programRow] = await tx
        .select()
        .from(loyaltyPrograms)
        .where(eq(loyaltyPrograms.workspaceId, tenant.workspaceId))
        .limit(1);
      const program = programRow || DEFAULT_LOYALTY_PROGRAM;

      const locked = await tx.execute(
        sql`SELECT id, store_id, full_name, currency_code, store_credit_balance_minor, loyalty_points_balance
            FROM customers
            WHERE id = ${input.customerId} AND workspace_id = ${tenant.workspaceId}
            FOR UPDATE`,
      );
      const cust = locked[0] as
        | {
            id: string;
            store_id: string;
            full_name: string;
            currency_code: string;
            store_credit_balance_minor: number | string;
            loyalty_points_balance: number | string;
          }
        | undefined;

      if (!cust) {
        throw new NotFoundException("Customer not found in this workspace.");
      }
      assertStoreAllowed(tenant, cust.store_id);

      const curCredit = Number(cust.store_credit_balance_minor || 0);
      const curPoints = Number(cust.loyalty_points_balance || 0);
      const evalRes = computePointsRedemptionValueMinor(input.pointsToRedeem, curPoints, program);
      if (!evalRes.valid) {
        throw new BadRequestException(evalRes.reason);
      }

      const nextCredit = curCredit + evalRes.creditMinor;
      const nextPoints = evalRes.remainingPoints;

      await tx
        .update(customers)
        .set({
          storeCreditBalanceMinor: nextCredit,
          loyaltyPointsBalance: nextPoints,
          updatedAt: new Date(),
        })
        .where(eq(customers.id, cust.id));

      const [ledgerRow] = await tx
        .insert(storeCreditTransactions)
        .values({
          workspaceId: tenant.workspaceId,
          storeId: cust.store_id,
          customerId: cust.id,
          kind: "points_converted",
          amountMinor: evalRes.creditMinor,
          pointsDelta: -input.pointsToRedeem,
          balanceAfterMinor: nextCredit,
          pointsAfter: nextPoints,
          currencyCode: cust.currency_code || "USD",
          reason: input.reason,
          actorId: tenant.userId,
        })
        .returning();

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: cust.store_id,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "loyalty.points.converted",
          entityType: "customer",
          entityId: cust.id,
          previousValue: { storeCreditBalanceMinor: curCredit, loyaltyPointsBalance: curPoints },
          newValue: {
            pointsRedeemed: input.pointsToRedeem,
            creditIssuedMinor: evalRes.creditMinor,
            storeCreditBalanceMinor: nextCredit,
            loyaltyPointsBalance: nextPoints,
          },
          requestId: String(req.id || randomUUID()),
          ipAddress: req.ip,
        },
        tx,
      );

      return {
        customerId: cust.id,
        creditIssuedMinor: evalRes.creditMinor,
        storeCreditBalanceMinor: nextCredit,
        loyaltyPointsBalance: nextPoints,
        transaction: ledgerRow,
      };
    });

    return { success: true, ...result };
  }

  // =========================================================================
  // 3. WHITE-LABEL BRANDING & CUSTOM DOMAIN SETTINGS
  // =========================================================================

  @Get("branding")
  @RequirePermissions("settings:read")
  async getBrandingSettings(@CurrentTenant() tenant: TenantContext) {
    const store = await this.resolveActiveStore(tenant);
    const settings = (store.settings || {}) as Record<string, any>;
    const branding = (settings.branding || {}) as Record<string, any>;
    const customDomain = String(store.domain || "");
    const verificationToken = customDomain
      ? generateDomainVerificationToken(store.id, customDomain)
      : "";

    return {
      success: true,
      storeId: store.id,
      storeSlug: store.slug,
      branding: {
        brandName: String(branding.brandName || store.name),
        tagline: String(branding.tagline || ""),
        logoUrl: store.logoUrl || "",
        faviconUrl: String(branding.faviconUrl || ""),
        accentColor: String(branding.accentColor || "#2447C5"),
        customDomain,
        domainVerificationToken: verificationToken,
        domainVerified: Boolean(branding.domainVerified && customDomain),
        domainVerifiedAt: branding.domainVerifiedAt || null,
        cnameTarget: process.env.PLATFORM_CNAME_TARGET || "shops.commerceos.app",
        emailSenderName: String(branding.emailSenderName || store.name),
        replyToEmail: String(branding.replyToEmail || settings.supportEmail || ""),
        invoiceFooter: String(branding.invoiceFooter || "Thank you for shopping with us."),
        hidePoweredBy: Boolean(branding.hidePoweredBy),
      },
      portalLinks: {
        storefrontPath: `/store/${store.slug}`,
        returnsPath: "/returns",
        trackingPath: "/track",
      },
    };
  }

  @Patch("branding")
  @RequirePermissions("settings:manage")
  async updateBrandingSettings(
    @CurrentTenant() tenant: TenantContext,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const input = UpdateBrandingSchema.parse(body);
    const store = await this.resolveActiveStore(tenant);

    const nextDomain =
      input.customDomain !== undefined ? sanitizeCustomDomain(input.customDomain) : String(store.domain || "");

    const updated = await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const prevSettings = (store.settings || {}) as Record<string, any>;
      const prevBranding = (prevSettings.branding || {}) as Record<string, any>;
      const domainChanged = nextDomain !== String(store.domain || "");

      const nextBranding = {
        ...prevBranding,
        brandName: input.brandName ?? prevBranding.brandName ?? store.name,
        tagline: input.tagline ?? prevBranding.tagline ?? "",
        faviconUrl: input.faviconUrl !== undefined ? (input.faviconUrl || "") : (prevBranding.faviconUrl || ""),
        accentColor: input.accentColor ?? prevBranding.accentColor ?? "#2447C5",
        emailSenderName: input.emailSenderName ?? prevBranding.emailSenderName ?? store.name,
        replyToEmail: input.replyToEmail ?? prevBranding.replyToEmail ?? "",
        invoiceFooter: input.invoiceFooter ?? prevBranding.invoiceFooter ?? "",
        hidePoweredBy: input.hidePoweredBy ?? Boolean(prevBranding.hidePoweredBy),
        domainVerified: domainChanged ? false : Boolean(prevBranding.domainVerified),
        domainVerifiedAt: domainChanged ? null : (prevBranding.domainVerifiedAt || null),
      };

      const [savedStore] = await tx
        .update(stores)
        .set({
          domain: nextDomain || null,
          logoUrl: input.logoUrl !== undefined ? (input.logoUrl || null) : store.logoUrl,
          settings: { ...prevSettings, branding: nextBranding },
          updatedAt: new Date(),
        })
        .where(eq(stores.id, store.id))
        .returning();

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: store.id,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "branding.updated",
          entityType: "store",
          entityId: store.id,
          previousValue: { domain: store.domain, accentColor: prevBranding.accentColor },
          newValue: { domain: savedStore.domain, accentColor: nextBranding.accentColor },
          requestId: String(req.id || randomUUID()),
          ipAddress: req.ip,
        },
        tx,
      );

      return { savedStore, nextBranding };
    });

    const verificationToken = nextDomain
      ? generateDomainVerificationToken(store.id, nextDomain)
      : "";

    return {
      success: true,
      storeId: store.id,
      branding: {
        ...updated.nextBranding,
        logoUrl: updated.savedStore.logoUrl || "",
        customDomain: nextDomain,
        domainVerificationToken: verificationToken,
        cnameTarget: process.env.PLATFORM_CNAME_TARGET || "shops.commerceos.app",
      },
    };
  }

  @Post("branding/verify-domain")
  @RequirePermissions("settings:manage")
  async verifyCustomDomain(@CurrentTenant() tenant: TenantContext) {
    const store = await this.resolveActiveStore(tenant);
    const customDomain = String(store.domain || "").trim();
    if (!customDomain) {
      throw new BadRequestException("Configure and save a custom domain first before verifying DNS.");
    }

    const expectedToken = generateDomainVerificationToken(store.id, customDomain);
    const cnameTarget = process.env.PLATFORM_CNAME_TARGET || "shops.commerceos.app";
    let txtMatched = false;
    let cnameMatched = false;

    try {
      const txtRecords = await resolveTxt(`_commerceos.${customDomain}`).catch(() =>
        resolveTxt(customDomain).catch(() => [] as string[][]),
      );
      txtMatched = txtRecords.some((chunks) => chunks.join("").includes(expectedToken));
    } catch {
      txtMatched = false;
    }

    try {
      const cnames = await resolveCname(customDomain).catch(() => [] as string[]);
      cnameMatched = cnames.some((c) => c.toLowerCase().replace(/\.$/, "") === cnameTarget.toLowerCase());
    } catch {
      cnameMatched = false;
    }

    const verified = txtMatched || cnameMatched;
    if (verified) {
      await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
        const prevSettings = (store.settings || {}) as Record<string, any>;
        const prevBranding = (prevSettings.branding || {}) as Record<string, any>;
        await tx
          .update(stores)
          .set({
            settings: {
              ...prevSettings,
              branding: {
                ...prevBranding,
                domainVerified: true,
                domainVerifiedAt: new Date().toISOString(),
              },
            },
            updatedAt: new Date(),
          })
          .where(eq(stores.id, store.id));
      });
    }

    return {
      success: true,
      customDomain,
      verified,
      txtMatched,
      cnameMatched,
      expectedTxtHost: `_commerceos.${customDomain}`,
      expectedTxtValue: expectedToken,
      expectedCnameTarget: cnameTarget,
      message: verified
        ? `DNS verified for ${customDomain}! White-label custom domain is active.`
        : `DNS records not detected yet for ${customDomain}. Add the TXT or CNAME record and re-check after propagation.`,
    };
  }

  /**
   * Public hostname resolver used by Next.js middleware for white-label custom domains.
   * Only resolves active stores whose custom domain is configured on `stores.domain`.
   */
  @Get("public/resolve-host")
  @PublicRoute()
  async resolveCustomDomainHost(@Query("host") rawHost?: string) {
    const cleanHost = String(rawHost || "")
      .trim()
      .toLowerCase()
      .replace(/:\d+$/, "");
    if (!cleanHost || cleanHost === "localhost" || cleanHost === "127.0.0.1") {
      return { resolved: false, storeSlug: null };
    }
    if (!/^[a-z0-9.-]+$/.test(cleanHost)) {
      return { resolved: false, storeSlug: null };
    }

    return this.dbService.withPlatformScope(async (tx) => {
      const [match] = await tx
        .select({
          storeSlug: stores.slug,
          storeName: stores.name,
          status: stores.status,
          wsStatus: workspaces.status,
        })
        .from(stores)
        .innerJoin(workspaces, eq(stores.workspaceId, workspaces.id))
        .where(sql`lower(coalesce(${stores.domain}, '')) = ${cleanHost}`)
        .limit(1);

      if (!match || match.status !== "active" || match.wsStatus !== "active") {
        return { resolved: false, storeSlug: null };
      }
      return {
        resolved: true,
        storeSlug: match.storeSlug,
        storeName: match.storeName,
      };
    });
  }
}
