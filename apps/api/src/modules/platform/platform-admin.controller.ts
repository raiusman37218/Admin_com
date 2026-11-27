import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { z } from "zod";
import { computeNextPeriodEnd, getPlanPriceMinor, getSaasPlan } from "@commerce-os/shared";
import { AuditService } from "../../common/audit.service";
import { CurrentTenant, TenantContext } from "../../common/decorators/current-tenant.decorator";
import { DatabaseService } from "../../db";
import {
  billingInvoices,
  notifications,
  orders,
  platformBillingSettings,
  stores,
  subscriptions,
  users,
  workspaceMembers,
  workspaces,
} from "../../db/schema";

const UpdatePlatformWorkspaceSchema = z.object({
  status: z.enum(["active", "suspended"]).optional(),
  planCode: z.enum(["starter", "growth", "scale", "enterprise"]).optional(),
  subscriptionStatus: z.enum(["trialing", "active", "past_due", "cancelled"]).optional(),
  billingCycle: z.enum(["monthly", "yearly"]).optional(),
  maxStores: z.coerce.number().int().min(1).max(10000).optional(),
  maxMembers: z.coerce.number().int().min(1).max(10000).optional(),
  maxMonthlyOrders: z.coerce.number().int().min(50).max(100000000).optional(),
  extendDays: z.coerce.number().int().min(1).max(3650).optional(),
});

const ReviewInvoiceSchema = z.object({
  action: z.enum(["approve", "reject"]),
  rejectionReason: z.string().trim().max(400).optional(),
});

const UpdatePlatformBillingSettingsSchema = z.object({
  bankAccountTitle: z.string().trim().min(2).max(140).optional(),
  bankName: z.string().trim().min(2).max(140).optional(),
  accountNumber: z.string().trim().max(80).optional(),
  iban: z.string().trim().max(80).optional(),
  swiftBic: z.string().trim().max(40).optional(),
  instructions: z.string().trim().max(1000).optional(),
  cardGatewayEnabled: z.boolean().optional(),
  bankTransferEnabled: z.boolean().optional(),
});

function assertPlatformSuperAdmin(tenant: TenantContext): void {
  if (!tenant?.isPlatformSuperAdmin) {
    throw new ForbiddenException("Platform Super-Admin access is required.");
  }
}

@Controller("api/v1/platform")
export class PlatformAdminController {
  constructor(
    private readonly dbService: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  @Get("overview")
  async getPlatformOverview(@CurrentTenant() tenant: TenantContext) {
    assertPlatformSuperAdmin(tenant);

    return this.dbService.withPlatformScope(async (tx) => {
      const monthStart = new Date();
      monthStart.setUTCDate(1);
      monthStart.setUTCHours(0, 0, 0, 0);

      const [
        allWorkspaces,
        allSubs,
        [storeCountRow],
        [userCountRow],
        [monthlyOrdersRow],
        allInvoices,
      ] = await Promise.all([
        tx.select({ id: workspaces.id, status: workspaces.status, planTier: workspaces.planTier }).from(workspaces),
        tx.select().from(subscriptions),
        tx.select({ count: sql<number>`count(*)::int` }).from(stores),
        tx.select({ count: sql<number>`count(*)::int` }).from(users),
        tx
          .select({ count: sql<number>`count(*)::int` })
          .from(orders)
          .where(gte(orders.createdAt, monthStart)),
        tx.select().from(billingInvoices),
      ]);

      const subByWs = new Map(allSubs.map((s) => [s.workspaceId, s]));
      let activePaidSubs = 0;
      let trialingSubs = 0;
      let suspendedWorkspaces = 0;
      let estimatedMrrUsdMinor = 0;

      for (const ws of allWorkspaces) {
        if (ws.status === "suspended") suspendedWorkspaces += 1;
        const sub = subByWs.get(ws.id);
        if (!sub) continue;
        if (sub.status === "trialing") {
          trialingSubs += 1;
        } else if (sub.status === "active" && ws.status === "active") {
          activePaidSubs += 1;
          const monthlyUsd = getPlanPriceMinor(sub.planCode, "monthly", "USD").amountMinor;
          estimatedMrrUsdMinor += monthlyUsd;
        }
      }

      let pendingBankTransfers = 0;
      let paidRevenueUsdMinor = 0;
      let paidRevenuePkrMinor = 0;
      for (const inv of allInvoices) {
        if (inv.status === "under_review") pendingBankTransfers += 1;
        if (inv.status === "paid") {
          if (inv.currencyCode === "PKR") paidRevenuePkrMinor += Number(inv.amountMinor || 0);
          else paidRevenueUsdMinor += Number(inv.amountMinor || 0);
        }
      }

      return {
        success: true,
        metrics: {
          totalWorkspaces: allWorkspaces.length,
          activePaidSubscriptions: activePaidSubs,
          trialingSubscriptions: trialingSubs,
          suspendedWorkspaces,
          totalStores: Number(storeCountRow?.count || 0),
          totalUsers: Number(userCountRow?.count || 0),
          monthlyPlatformOrders: Number(monthlyOrdersRow?.count || 0),
          pendingBankTransfers,
          estimatedMrrUsdMinor,
          paidRevenueUsdMinor,
          paidRevenuePkrMinor,
        },
      };
    });
  }

  @Get("workspaces")
  async listAllWorkspaces(
    @CurrentTenant() tenant: TenantContext,
    @Query("search") search = "",
    @Query("status") statusFilter = "all",
  ) {
    assertPlatformSuperAdmin(tenant);

    return this.dbService.withPlatformScope(async (tx) => {
      const monthStart = new Date();
      monthStart.setUTCDate(1);
      monthStart.setUTCHours(0, 0, 0, 0);

      const [wsRows, subRows, storeCounts, memberCounts, orderCounts] = await Promise.all([
        tx.select().from(workspaces).orderBy(desc(workspaces.createdAt)),
        tx.select().from(subscriptions),
        tx
          .select({ workspaceId: stores.workspaceId, count: sql<number>`count(*)::int` })
          .from(stores)
          .groupBy(stores.workspaceId),
        tx
          .select({ workspaceId: workspaceMembers.workspaceId, count: sql<number>`count(*)::int` })
          .from(workspaceMembers)
          .where(eq(workspaceMembers.status, "active"))
          .groupBy(workspaceMembers.workspaceId),
        tx
          .select({ workspaceId: orders.workspaceId, count: sql<number>`count(*)::int` })
          .from(orders)
          .where(gte(orders.createdAt, monthStart))
          .groupBy(orders.workspaceId),
      ]);

      const subMap = new Map(subRows.map((s) => [s.workspaceId, s]));
      const storeMap = new Map(storeCounts.map((r) => [r.workspaceId, Number(r.count || 0)]));
      const memberMap = new Map(memberCounts.map((r) => [r.workspaceId, Number(r.count || 0)]));
      const orderMap = new Map(orderCounts.map((r) => [r.workspaceId, Number(r.count || 0)]));

      const q = String(search || "").trim().toLowerCase();
      const filtered = wsRows
        .map((ws) => {
          const sub = subMap.get(ws.id) || null;
          return {
            id: ws.id,
            name: ws.name,
            slug: ws.slug,
            defaultCurrency: ws.defaultCurrency,
            planTier: ws.planTier,
            status: ws.status,
            createdAt: ws.createdAt,
            storesCount: storeMap.get(ws.id) || 0,
            membersCount: memberMap.get(ws.id) || 0,
            monthlyOrdersCount: orderMap.get(ws.id) || 0,
            subscription: sub,
          };
        })
        .filter((item) => {
          if (statusFilter !== "all" && item.status !== statusFilter && item.subscription?.status !== statusFilter) {
            return false;
          }
          if (q && !`${item.name} ${item.slug} ${item.planTier}`.toLowerCase().includes(q)) {
            return false;
          }
          return true;
        });

      return { success: true, workspaces: filtered };
    });
  }

  @Patch("workspaces/:workspaceId")
  async updateWorkspaceGovernance(
    @CurrentTenant() tenant: TenantContext,
    @Param("workspaceId") workspaceId: string,
    @Body() rawBody: unknown,
  ) {
    assertPlatformSuperAdmin(tenant);
    const input = UpdatePlatformWorkspaceSchema.parse(rawBody);

    return this.dbService.withPlatformScope(async (tx) => {
      const [ws] = await tx
        .select()
        .from(workspaces)
        .where(eq(workspaces.id, workspaceId))
        .limit(1);
      if (!ws) throw new BadRequestException("Workspace not found.");

      const now = new Date();
      const nextPlan = input.planCode ? getSaasPlan(input.planCode) : null;

      const [updatedWs] = await tx
        .update(workspaces)
        .set({
          ...(input.status ? { status: input.status } : {}),
          ...(nextPlan ? { planTier: nextPlan.code } : {}),
          updatedAt: now,
        })
        .where(eq(workspaces.id, workspaceId))
        .returning();

      const [existingSub] = await tx
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.workspaceId, workspaceId))
        .limit(1);

      const extendedPeriodEnd = input.extendDays
        ? new Date(
            Math.max(now.getTime(), existingSub?.currentPeriodEnd?.getTime() || now.getTime()) +
              input.extendDays * 86400 * 1000,
          )
        : undefined;

      let updatedSub = existingSub;
      if (existingSub) {
        [updatedSub] = await tx
          .update(subscriptions)
          .set({
            ...(nextPlan
              ? {
                  planCode: nextPlan.code,
                  maxStores: input.maxStores ?? nextPlan.limits.maxStores,
                  maxMembers: input.maxMembers ?? nextPlan.limits.maxMembers,
                  maxMonthlyOrders: input.maxMonthlyOrders ?? nextPlan.limits.maxMonthlyOrders,
                }
              : {
                  ...(input.maxStores !== undefined ? { maxStores: input.maxStores } : {}),
                  ...(input.maxMembers !== undefined ? { maxMembers: input.maxMembers } : {}),
                  ...(input.maxMonthlyOrders !== undefined
                    ? { maxMonthlyOrders: input.maxMonthlyOrders }
                    : {}),
                }),
            ...(input.subscriptionStatus ? { status: input.subscriptionStatus } : {}),
            ...(input.billingCycle ? { billingCycle: input.billingCycle } : {}),
            ...(extendedPeriodEnd ? { currentPeriodEnd: extendedPeriodEnd } : {}),
            updatedAt: now,
          })
          .where(eq(subscriptions.id, existingSub.id))
          .returning();
      } else {
        const plan = nextPlan || getSaasPlan(ws.planTier);
        [updatedSub] = await tx
          .insert(subscriptions)
          .values({
            workspaceId,
            planCode: plan.code,
            billingCycle: input.billingCycle || "monthly",
            paymentMethod: "manual",
            provider: "manual",
            status: input.subscriptionStatus || "active",
            maxStores: input.maxStores ?? plan.limits.maxStores,
            maxMembers: input.maxMembers ?? plan.limits.maxMembers,
            maxMonthlyOrders: input.maxMonthlyOrders ?? plan.limits.maxMonthlyOrders,
            currentPeriodEnd: extendedPeriodEnd || computeNextPeriodEnd(now, input.billingCycle || "monthly"),
          })
          .returning();
      }

      await this.audit.log(
        {
          workspaceId,
          actorId: tenant.userId,
          actorRole: "super_admin",
          action: "platform.workspace_updated",
          entityType: "workspace",
          entityId: workspaceId,
          previousValue: { status: ws.status, planTier: ws.planTier },
          newValue: input,
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return { success: true, workspace: updatedWs, subscription: updatedSub };
    });
  }

  @Get("invoices")
  async listPlatformInvoices(
    @CurrentTenant() tenant: TenantContext,
    @Query("status") statusFilter = "all",
  ) {
    assertPlatformSuperAdmin(tenant);

    return this.dbService.withPlatformScope(async (tx) => {
      const rows = await tx
        .select({
          invoice: billingInvoices,
          workspaceName: workspaces.name,
          workspaceSlug: workspaces.slug,
        })
        .from(billingInvoices)
        .innerJoin(workspaces, eq(billingInvoices.workspaceId, workspaces.id))
        .where(
          statusFilter && statusFilter !== "all"
            ? eq(billingInvoices.status, statusFilter)
            : undefined,
        )
        .orderBy(desc(billingInvoices.createdAt))
        .limit(200);

      return {
        success: true,
        invoices: rows.map((r) => ({
          ...r.invoice,
          workspaceName: r.workspaceName,
          workspaceSlug: r.workspaceSlug,
        })),
      };
    });
  }

  @Post("invoices/:invoiceId/review")
  async reviewBankTransferInvoice(
    @CurrentTenant() tenant: TenantContext,
    @Param("invoiceId") invoiceId: string,
    @Body() rawBody: unknown,
  ) {
    assertPlatformSuperAdmin(tenant);
    const input = ReviewInvoiceSchema.parse(rawBody);

    return this.dbService.withPlatformScope(async (tx) => {
      const [invoice] = await tx
        .select()
        .from(billingInvoices)
        .where(eq(billingInvoices.id, invoiceId))
        .limit(1);

      if (!invoice) throw new BadRequestException("Invoice not found.");
      if (invoice.status !== "under_review" && invoice.status !== "pending") {
        throw new BadRequestException(`Invoice is already ${invoice.status} and cannot be reviewed again.`);
      }

      const now = new Date();
      if (input.action === "reject") {
        const reason = input.rejectionReason || "Bank transfer reference could not be verified.";
        const [rejected] = await tx
          .update(billingInvoices)
          .set({
            status: "rejected",
            rejectionReason: reason,
            reviewedBy: tenant.userId,
            reviewedAt: now,
            updatedAt: now,
          })
          .where(eq(billingInvoices.id, invoice.id))
          .returning();

        await tx.insert(notifications).values({
          workspaceId: invoice.workspaceId,
          category: "finance",
          severity: "warning",
          title: `Bank transfer rejected (${invoice.invoiceNumber})`,
          body: reason,
          actionUrl: "/settings",
        });

        await this.audit.log(
          {
            workspaceId: invoice.workspaceId,
            actorId: tenant.userId,
            actorRole: "super_admin",
            action: "platform.bank_transfer_rejected",
            entityType: "billing_invoice",
            entityId: invoice.id,
            newValue: { invoiceNumber: invoice.invoiceNumber, rejectionReason: reason },
            requestId: tenant.requestId,
            ipAddress: tenant.ipAddress,
          },
          tx,
        );

        return { success: true, invoice: rejected };
      }

      // Approve bank transfer & activate plan atomically
      const plan = getSaasPlan(invoice.planCode);
      const cycle = invoice.billingCycle === "yearly" ? "yearly" : "monthly";
      const periodEnd = computeNextPeriodEnd(now, cycle);

      const [existingSub] = await tx
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.workspaceId, invoice.workspaceId))
        .limit(1);

      let subRow;
      if (existingSub) {
        [subRow] = await tx
          .update(subscriptions)
          .set({
            planCode: plan.code,
            billingCycle: cycle,
            paymentMethod: invoice.paymentMethod,
            provider: invoice.provider,
            status: "active",
            maxStores: plan.limits.maxStores,
            maxMembers: plan.limits.maxMembers,
            maxMonthlyOrders: plan.limits.maxMonthlyOrders,
            cancelAtPeriodEnd: false,
            lastPaymentAt: now,
            currentPeriodEnd: periodEnd,
            gracePeriodEndsAt: null,
            updatedAt: now,
          })
          .where(eq(subscriptions.id, existingSub.id))
          .returning();
      } else {
        [subRow] = await tx
          .insert(subscriptions)
          .values({
            workspaceId: invoice.workspaceId,
            planCode: plan.code,
            billingCycle: cycle,
            paymentMethod: invoice.paymentMethod,
            provider: invoice.provider,
            status: "active",
            maxStores: plan.limits.maxStores,
            maxMembers: plan.limits.maxMembers,
            maxMonthlyOrders: plan.limits.maxMonthlyOrders,
            cancelAtPeriodEnd: false,
            lastPaymentAt: now,
            currentPeriodEnd: periodEnd,
          })
          .returning();
      }

      const [ws] = await tx
        .select()
        .from(workspaces)
        .where(eq(workspaces.id, invoice.workspaceId))
        .limit(1);

      if (ws) {
        await tx
          .update(workspaces)
          .set({
            planTier: plan.code,
            status: "active",
            featureFlags: {
              ...(ws.featureFlags || {}),
              ...(plan.featureFlags.manufacturingEnabled ? { manufacturingEnabled: true } : {}),
            },
            updatedAt: now,
          })
          .where(eq(workspaces.id, invoice.workspaceId));
      }

      const [approved] = await tx
        .update(billingInvoices)
        .set({
          status: "paid",
          subscriptionId: subRow.id,
          periodStart: now,
          periodEnd,
          paidAt: now,
          reviewedBy: tenant.userId,
          reviewedAt: now,
          rejectionReason: null,
          updatedAt: now,
        })
        .where(eq(billingInvoices.id, invoice.id))
        .returning();

      await tx.insert(notifications).values({
        workspaceId: invoice.workspaceId,
        category: "finance",
        severity: "success",
        title: `Bank transfer approved — ${plan.name} Plan Active`,
        body: `Invoice ${invoice.invoiceNumber} verified. Your new plan limits are now active through ${periodEnd.toLocaleDateString("en-US")}.`,
        actionUrl: "/settings",
      });

      await this.audit.log(
        {
          workspaceId: invoice.workspaceId,
          actorId: tenant.userId,
          actorRole: "super_admin",
          action: "platform.bank_transfer_approved",
          entityType: "billing_invoice",
          entityId: invoice.id,
          newValue: {
            invoiceNumber: invoice.invoiceNumber,
            planCode: plan.code,
            billingCycle: cycle,
            periodEnd: periodEnd.toISOString(),
          },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return { success: true, invoice: approved, subscription: subRow };
    });
  }

  @Get("billing-settings")
  async getPlatformBillingSettings(@CurrentTenant() tenant: TenantContext) {
    assertPlatformSuperAdmin(tenant);
    return this.dbService.withPlatformScope(async (tx) => {
      const [row] = await tx
        .select()
        .from(platformBillingSettings)
        .where(eq(platformBillingSettings.id, "default"))
        .limit(1);
      return { success: true, settings: row || null };
    });
  }

  @Patch("billing-settings")
  async updatePlatformBillingSettings(
    @CurrentTenant() tenant: TenantContext,
    @Body() rawBody: unknown,
  ) {
    assertPlatformSuperAdmin(tenant);
    const input = UpdatePlatformBillingSettingsSchema.parse(rawBody);

    return this.dbService.withPlatformScope(async (tx) => {
      const [existing] = await tx
        .select()
        .from(platformBillingSettings)
        .where(eq(platformBillingSettings.id, "default"))
        .limit(1);

      const now = new Date();
      let saved;
      if (existing) {
        [saved] = await tx
          .update(platformBillingSettings)
          .set({
            ...input,
            updatedBy: tenant.userId,
            updatedAt: now,
          })
          .where(eq(platformBillingSettings.id, "default"))
          .returning();
      } else {
        [saved] = await tx
          .insert(platformBillingSettings)
          .values({
            id: "default",
            ...input,
            updatedBy: tenant.userId,
            updatedAt: now,
          })
          .returning();
      }

      return { success: true, settings: saved };
    });
  }
}
