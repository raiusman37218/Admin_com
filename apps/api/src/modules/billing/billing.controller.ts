import { createHmac, timingSafeEqual } from "node:crypto";
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Post,
  Req,
  UnauthorizedException,
} from "@nestjs/common";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { FastifyRequest } from "fastify";
import { z } from "zod";
import {
  computeNextPeriodEnd,
  evaluateQuotaMetric,
  generateInvoiceNumber,
  getPlanPriceMinor,
  getSaasPlan,
  SAAS_PLAN_LIST,
} from "@commerce-os/shared";
import { AuditService } from "../../common/audit.service";
import { CurrentTenant, TenantContext } from "../../common/decorators/current-tenant.decorator";
import { PublicRoute, RequirePermissions } from "../../common/decorators/permissions.decorator";
import { getEnv } from "../../config/env";
import { DatabaseService } from "../../db";
import {
  billingInvoices,
  notifications,
  orders,
  platformBillingSettings,
  stores,
  subscriptions,
  workspaceMembers,
  workspaces,
} from "../../db/schema";

const CardCheckoutSchema = z.object({
  planCode: z.enum(["starter", "growth", "scale", "enterprise"]),
  billingCycle: z.enum(["monthly", "yearly"]).default("monthly"),
  currencyCode: z.enum(["USD", "PKR"]).default("USD"),
  cardholderName: z.string().trim().min(2).max(120).optional(),
  cardLast4: z
    .string()
    .trim()
    .regex(/^\d{4}$/, "Card last 4 digits must be numeric.")
    .optional(),
  cardBrand: z.string().trim().min(2).max(32).optional(),
});

const BankTransferSchema = z.object({
  planCode: z.enum(["starter", "growth", "scale", "enterprise"]),
  billingCycle: z.enum(["monthly", "yearly"]).default("monthly"),
  currencyCode: z.enum(["USD", "PKR"]).default("USD"),
  bankName: z.string().trim().min(2, "Sending bank name is required.").max(120),
  bankReference: z.string().trim().min(3, "Transfer reference / transaction ID is required.").max(120),
  bankSenderName: z.string().trim().min(2, "Account holder / sender name is required.").max(120),
  receiptUrl: z
    .preprocess(
      (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
      z.string().trim().url("Receipt URL must be a valid URL.").max(500).optional(),
    ),
  notes: z.string().trim().max(500).optional(),
});

const CancelToggleSchema = z.object({
  resume: z.boolean().optional().default(false),
});

export function verifyStripeWebhookSignature(
  rawPayload: string,
  signatureHeader: string,
  webhookSecret: string,
  toleranceSeconds = 300,
): boolean {
  if (!signatureHeader || !webhookSecret) return false;
  const parts = signatureHeader.split(",").map((p) => p.trim());
  let timestamp = "";
  const v1Signatures: string[] = [];

  for (const part of parts) {
    const [k, v] = part.split("=");
    if (k === "t" && v) timestamp = v;
    if (k === "v1" && v) v1Signatures.push(v);
  }
  if (!timestamp || !v1Signatures.length) return false;

  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum)) return false;
  const ageSec = Math.abs(Math.floor(Date.now() / 1000) - tsNum);
  if (ageSec > toleranceSeconds) return false;

  const expectedHex = createHmac("sha256", webhookSecret)
    .update(`${timestamp}.${rawPayload}`)
    .digest("hex");
  const expectedBuf = Buffer.from(expectedHex, "utf8");

  return v1Signatures.some((sig) => {
    const sigBuf = Buffer.from(sig, "utf8");
    return sigBuf.length === expectedBuf.length && timingSafeEqual(sigBuf, expectedBuf);
  });
}

@Controller("api/v1")
export class BillingController {
  constructor(
    private readonly dbService: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  private async getPlatformPaymentConfig(tx: any) {
    const [row] = await tx
      .select()
      .from(platformBillingSettings)
      .where(eq(platformBillingSettings.id, "default"))
      .limit(1);
    const env = getEnv();
    const stripeConfigured = Boolean(env.STRIPE_SECRET_KEY && env.STRIPE_SECRET_KEY.startsWith("sk_"));
    return {
      cardGatewayEnabled: row?.cardGatewayEnabled ?? true,
      stripeConfigured,
      bankTransferEnabled: row?.bankTransferEnabled ?? true,
      bankDetails: {
        bankAccountTitle: row?.bankAccountTitle || "CommerceOS Technologies",
        bankName: row?.bankName || "Meezan Bank / Commercial Bank",
        accountNumber: row?.accountNumber || "",
        iban: row?.iban || "",
        swiftBic: row?.swiftBic || "",
        instructions:
          row?.instructions ||
          "Transfer the exact invoice amount, include your Workspace Name in the payment reference, and submit the transfer reference below for verification.",
      },
    };
  }

  private async activateWorkspacePlan(
    tx: any,
    params: {
      workspaceId: string;
      planCode: string;
      billingCycle: "monthly" | "yearly";
      paymentMethod: "card" | "bank_transfer";
      provider: string;
      externalCustomerId?: string | null;
      externalSubscriptionId?: string | null;
      now?: Date;
    },
  ) {
    const plan = getSaasPlan(params.planCode);
    const now = params.now || new Date();
    const periodEnd = computeNextPeriodEnd(now, params.billingCycle);

    const [existingSub] = await tx
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.workspaceId, params.workspaceId))
      .limit(1);

    let subRow;
    if (existingSub) {
      [subRow] = await tx
        .update(subscriptions)
        .set({
          planCode: plan.code,
          billingCycle: params.billingCycle,
          paymentMethod: params.paymentMethod,
          provider: params.provider,
          status: "active",
          maxStores: plan.limits.maxStores,
          maxMembers: plan.limits.maxMembers,
          maxMonthlyOrders: plan.limits.maxMonthlyOrders,
          cancelAtPeriodEnd: false,
          lastPaymentAt: now,
          currentPeriodEnd: periodEnd,
          gracePeriodEndsAt: null,
          ...(params.externalCustomerId ? { externalCustomerId: params.externalCustomerId } : {}),
          ...(params.externalSubscriptionId ? { externalSubscriptionId: params.externalSubscriptionId } : {}),
          updatedAt: now,
        })
        .where(eq(subscriptions.id, existingSub.id))
        .returning();
    } else {
      [subRow] = await tx
        .insert(subscriptions)
        .values({
          workspaceId: params.workspaceId,
          planCode: plan.code,
          billingCycle: params.billingCycle,
          paymentMethod: params.paymentMethod,
          provider: params.provider,
          status: "active",
          maxStores: plan.limits.maxStores,
          maxMembers: plan.limits.maxMembers,
          maxMonthlyOrders: plan.limits.maxMonthlyOrders,
          cancelAtPeriodEnd: false,
          lastPaymentAt: now,
          currentPeriodEnd: periodEnd,
          ...(params.externalCustomerId ? { externalCustomerId: params.externalCustomerId } : {}),
          ...(params.externalSubscriptionId ? { externalSubscriptionId: params.externalSubscriptionId } : {}),
        })
        .returning();
    }

    const [wsRow] = await tx
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, params.workspaceId))
      .limit(1);

    if (wsRow) {
      await tx
        .update(workspaces)
        .set({
          planTier: plan.code,
          featureFlags: {
            ...(wsRow.featureFlags || {}),
            ...(plan.featureFlags.manufacturingEnabled ? { manufacturingEnabled: true } : {}),
          },
          updatedAt: now,
        })
        .where(eq(workspaces.id, params.workspaceId));
    }

    return { subscription: subRow, periodStart: now, periodEnd };
  }

  @Get("billing/summary")
  async getBillingSummary(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withPlatformScope(async (tx) => {
      let [sub] = await tx
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.workspaceId, tenant.workspaceId))
        .limit(1);

      if (!sub) {
        const starter = getSaasPlan("starter");
        [sub] = await tx
          .insert(subscriptions)
          .values({
            workspaceId: tenant.workspaceId,
            planCode: starter.code,
            billingCycle: "monthly",
            paymentMethod: "card",
            provider: "manual",
            status: "trialing",
            maxStores: starter.limits.maxStores,
            maxMembers: starter.limits.maxMembers,
            maxMonthlyOrders: starter.limits.maxMonthlyOrders,
            trialEndsAt: computeNextPeriodEnd(new Date(), "monthly"),
          })
          .returning();
      }

      const monthStart = new Date();
      monthStart.setUTCDate(1);
      monthStart.setUTCHours(0, 0, 0, 0);

      const [[storeCountRow], [memberCountRow], [orderCountRow], invoices, paymentConfig] =
        await Promise.all([
          tx
            .select({ count: sql<number>`count(*)::int` })
            .from(stores)
            .where(and(eq(stores.workspaceId, tenant.workspaceId), eq(stores.status, "active"))),
          tx
            .select({ count: sql<number>`count(*)::int` })
            .from(workspaceMembers)
            .where(
              and(
                eq(workspaceMembers.workspaceId, tenant.workspaceId),
                eq(workspaceMembers.status, "active"),
              ),
            ),
          tx
            .select({ count: sql<number>`count(*)::int` })
            .from(orders)
            .where(
              and(eq(orders.workspaceId, tenant.workspaceId), gte(orders.createdAt, monthStart)),
            ),
          tx
            .select()
            .from(billingInvoices)
            .where(eq(billingInvoices.workspaceId, tenant.workspaceId))
            .orderBy(desc(billingInvoices.createdAt))
            .limit(50),
          this.getPlatformPaymentConfig(tx),
        ]);

      const storesUsed = Number(storeCountRow?.count || 0);
      const membersUsed = Number(memberCountRow?.count || 0);
      const monthlyOrdersUsed = Number(orderCountRow?.count || 0);

      const quota = {
        stores: evaluateQuotaMetric("Stores", storesUsed, sub.maxStores),
        members: evaluateQuotaMetric("Team members", membersUsed, sub.maxMembers),
        monthlyOrders: evaluateQuotaMetric("Monthly orders", monthlyOrdersUsed, sub.maxMonthlyOrders, {
          softOverage: true,
        }),
      };

      const activePlan = getSaasPlan(sub.planCode);

      return {
        success: true,
        subscription: sub,
        activePlan,
        quota,
        plans: SAAS_PLAN_LIST,
        paymentConfig,
        invoices,
      };
    });
  }

  @Post("billing/checkout/card")
  @RequirePermissions("settings:manage")
  async checkoutWithCard(@CurrentTenant() tenant: TenantContext, @Body() rawBody: unknown) {
    const input = CardCheckoutSchema.parse(rawBody);
    const plan = getSaasPlan(input.planCode);
    const pricing = getPlanPriceMinor(plan.code, input.billingCycle, input.currencyCode);
    const env = getEnv();

    return this.dbService.withPlatformScope(async (tx) => {
      const paymentConfig = await this.getPlatformPaymentConfig(tx);
      if (!paymentConfig.cardGatewayEnabled) {
        throw new BadRequestException("Card payments are currently disabled. Please use Bank Transfer.");
      }

      const [existingSub] = await tx
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.workspaceId, tenant.workspaceId))
        .limit(1);

      const invoiceNumber = generateInvoiceNumber();

      // Mode 1: Real Stripe Checkout Session when STRIPE_SECRET_KEY is configured
      if (paymentConfig.stripeConfigured) {
        const [pendingInvoice] = await tx
          .insert(billingInvoices)
          .values({
            workspaceId: tenant.workspaceId,
            subscriptionId: existingSub?.id || null,
            invoiceNumber,
            planCode: plan.code,
            billingCycle: input.billingCycle,
            paymentMethod: "card",
            provider: "stripe",
            status: "pending",
            currencyCode: pricing.currencyCode,
            amountMinor: pricing.amountMinor,
            createdBy: tenant.userId,
          })
          .returning();

        const form = new URLSearchParams();
        form.set("mode", "payment");
        form.set(
          "success_url",
          `${env.APP_BASE_URL.replace(/\/$/, "")}/settings?tab=billing&payment=success&invoice=${encodeURIComponent(invoiceNumber)}`,
        );
        form.set(
          "cancel_url",
          `${env.APP_BASE_URL.replace(/\/$/, "")}/settings?tab=billing&payment=cancelled`,
        );
        form.set("customer_email", tenant.email);
        form.set("line_items[0][quantity]", "1");
        form.set("line_items[0][price_data][currency]", pricing.currencyCode.toLowerCase());
        form.set("line_items[0][price_data][unit_amount]", String(pricing.amountMinor));
        form.set(
          "line_items[0][price_data][product_data][name]",
          `CommerceOS ${plan.name} Plan (${input.billingCycle})`,
        );
        form.set("metadata[invoiceId]", pendingInvoice.id);
        form.set("metadata[workspaceId]", tenant.workspaceId);
        form.set("metadata[planCode]", plan.code);
        form.set("metadata[billingCycle]", input.billingCycle);

        const stripeRes = await fetch("https://api.stripe.com/v1/checkout/sessions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: form.toString(),
        });
        const stripeJson = (await stripeRes.json().catch(() => ({}))) as {
          id?: string;
          url?: string;
          error?: { message?: string };
        };
        if (!stripeRes.ok || !stripeJson.url) {
          throw new BadRequestException(
            stripeJson?.error?.message || "Unable to initialize Stripe card checkout session.",
          );
        }

        const [updatedInvoice] = await tx
          .update(billingInvoices)
          .set({ externalPaymentId: stripeJson.id || null, updatedAt: new Date() })
          .where(eq(billingInvoices.id, pendingInvoice.id))
          .returning();

        await this.audit.log(
          {
            workspaceId: tenant.workspaceId,
            actorId: tenant.userId,
            actorRole: tenant.roleSlug,
            action: "billing.stripe_checkout_created",
            entityType: "billing_invoice",
            entityId: updatedInvoice.id,
            newValue: {
              invoiceNumber,
              planCode: plan.code,
              billingCycle: input.billingCycle,
              amountMinor: pricing.amountMinor,
              currencyCode: pricing.currencyCode,
            },
            requestId: tenant.requestId,
            ipAddress: tenant.ipAddress,
          },
          tx,
        );

        return {
          success: true,
          mode: "stripe_redirect",
          checkoutUrl: stripeJson.url,
          invoice: updatedInvoice,
        };
      }

      // Mode 2: Direct Card Checkout (Sandbox / Local Gateway — stores masked last4 & brand ONLY)
      if (!input.cardholderName || !input.cardLast4) {
        throw new BadRequestException(
          "Please provide cardholder name and card details to complete card payment.",
        );
      }

      const now = new Date();
      const activated = await this.activateWorkspacePlan(tx, {
        workspaceId: tenant.workspaceId,
        planCode: plan.code,
        billingCycle: input.billingCycle,
        paymentMethod: "card",
        provider: "card_direct",
        now,
      });

      const [paidInvoice] = await tx
        .insert(billingInvoices)
        .values({
          workspaceId: tenant.workspaceId,
          subscriptionId: activated.subscription.id,
          invoiceNumber,
          planCode: plan.code,
          billingCycle: input.billingCycle,
          paymentMethod: "card",
          provider: "card_direct",
          status: "paid",
          currencyCode: pricing.currencyCode,
          amountMinor: pricing.amountMinor,
          periodStart: activated.periodStart,
          periodEnd: activated.periodEnd,
          cardBrand: input.cardBrand || "Card",
          cardLast4: input.cardLast4,
          notes: `Paid by ${input.cardholderName} (${input.cardBrand || "Card"} •••• ${input.cardLast4})`,
          paidAt: now,
          createdBy: tenant.userId,
        })
        .returning();

      await tx.insert(notifications).values({
        workspaceId: tenant.workspaceId,
        category: "finance",
        severity: "success",
        title: `${plan.name} plan activated via Card`,
        body: `Invoice ${invoiceNumber} paid. Your workspace limits have been updated immediately.`,
        actionUrl: "/settings",
      });

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "billing.card_payment_completed",
          entityType: "billing_invoice",
          entityId: paidInvoice.id,
          newValue: {
            invoiceNumber,
            planCode: plan.code,
            billingCycle: input.billingCycle,
            amountMinor: pricing.amountMinor,
            currencyCode: pricing.currencyCode,
            cardBrand: paidInvoice.cardBrand,
            cardLast4: paidInvoice.cardLast4,
          },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return {
        success: true,
        mode: "instant_card",
        invoice: paidInvoice,
        subscription: activated.subscription,
      };
    });
  }

  @Post("billing/checkout/bank-transfer")
  @RequirePermissions("settings:manage")
  async submitBankTransfer(@CurrentTenant() tenant: TenantContext, @Body() rawBody: unknown) {
    const input = BankTransferSchema.parse(rawBody);
    const plan = getSaasPlan(input.planCode);
    const pricing = getPlanPriceMinor(plan.code, input.billingCycle, input.currencyCode);

    return this.dbService.withPlatformScope(async (tx) => {
      const paymentConfig = await this.getPlatformPaymentConfig(tx);
      if (!paymentConfig.bankTransferEnabled) {
        throw new BadRequestException("Bank transfers are currently disabled. Please pay by Card.");
      }

      const [existingSub] = await tx
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.workspaceId, tenant.workspaceId))
        .limit(1);

      const invoiceNumber = generateInvoiceNumber();
      const [invoice] = await tx
        .insert(billingInvoices)
        .values({
          workspaceId: tenant.workspaceId,
          subscriptionId: existingSub?.id || null,
          invoiceNumber,
          planCode: plan.code,
          billingCycle: input.billingCycle,
          paymentMethod: "bank_transfer",
          provider: "bank_transfer",
          status: "under_review",
          currencyCode: pricing.currencyCode,
          amountMinor: pricing.amountMinor,
          bankName: input.bankName,
          bankReference: input.bankReference,
          bankSenderName: input.bankSenderName,
          receiptUrl: input.receiptUrl || null,
          notes: input.notes || null,
          createdBy: tenant.userId,
        })
        .returning();

      await tx.insert(notifications).values({
        workspaceId: tenant.workspaceId,
        category: "finance",
        severity: "info",
        title: `Bank transfer submitted (${invoiceNumber})`,
        body: `Your ${plan.name} (${input.billingCycle}) transfer ref ${input.bankReference} is pending verification.`,
        actionUrl: "/settings",
      });

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "billing.bank_transfer_submitted",
          entityType: "billing_invoice",
          entityId: invoice.id,
          newValue: {
            invoiceNumber,
            planCode: plan.code,
            billingCycle: input.billingCycle,
            amountMinor: pricing.amountMinor,
            currencyCode: pricing.currencyCode,
            bankName: input.bankName,
            bankReference: input.bankReference,
          },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return {
        success: true,
        invoice,
        message: `Bank transfer reference ${input.bankReference} submitted for verification.`,
      };
    });
  }

  @Post("billing/cancel")
  @RequirePermissions("settings:manage")
  async toggleCancelAtPeriodEnd(@CurrentTenant() tenant: TenantContext, @Body() rawBody: unknown) {
    const input = CancelToggleSchema.parse(rawBody || {});
    return this.dbService.withPlatformScope(async (tx) => {
      const [sub] = await tx
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.workspaceId, tenant.workspaceId))
        .limit(1);
      if (!sub) throw new BadRequestException("No active subscription found for this workspace.");

      const nextCancel = !input.resume;
      const [updated] = await tx
        .update(subscriptions)
        .set({ cancelAtPeriodEnd: nextCancel, updatedAt: new Date() })
        .where(eq(subscriptions.id, sub.id))
        .returning();

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: nextCancel ? "billing.subscription_cancel_scheduled" : "billing.subscription_resumed",
          entityType: "subscription",
          entityId: updated.id,
          newValue: { cancelAtPeriodEnd: nextCancel },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return { success: true, subscription: updated };
    });
  }

  @Post("webhooks/billing/stripe")
  @PublicRoute()
  async handleStripeWebhook(
    @Req() req: FastifyRequest & { rawBody?: string | Buffer },
    @Headers("stripe-signature") signatureHeader: string,
    @Body() body: any,
  ) {
    const env = getEnv();
    if (!env.STRIPE_WEBHOOK_SECRET) {
      throw new UnauthorizedException("Stripe webhook secret is not configured.");
    }
    const rawPayload =
      typeof req.rawBody === "string"
        ? req.rawBody
        : Buffer.isBuffer(req.rawBody)
          ? req.rawBody.toString("utf8")
          : JSON.stringify(body || {});

    if (!verifyStripeWebhookSignature(rawPayload, signatureHeader || "", env.STRIPE_WEBHOOK_SECRET)) {
      throw new UnauthorizedException("Invalid Stripe webhook signature.");
    }

    const eventType = String(body?.type || "");
    const obj = body?.data?.object || {};

    if (eventType === "checkout.session.completed") {
      const invoiceId = String(obj?.metadata?.invoiceId || "").trim();
      const workspaceId = String(obj?.metadata?.workspaceId || "").trim();
      const planCode = String(obj?.metadata?.planCode || "starter").trim();
      const billingCycle = obj?.metadata?.billingCycle === "yearly" ? "yearly" : "monthly";

      if (invoiceId && workspaceId) {
        await this.dbService.withPlatformScope(async (tx) => {
          const [inv] = await tx
            .select()
            .from(billingInvoices)
            .where(and(eq(billingInvoices.id, invoiceId), eq(billingInvoices.workspaceId, workspaceId)))
            .limit(1);
          if (!inv || inv.status === "paid") return;

          const now = new Date();
          const activated = await this.activateWorkspacePlan(tx, {
            workspaceId,
            planCode,
            billingCycle,
            paymentMethod: "card",
            provider: "stripe",
            externalCustomerId: obj.customer ? String(obj.customer) : null,
            externalSubscriptionId: obj.subscription ? String(obj.subscription) : null,
            now,
          });

          await tx
            .update(billingInvoices)
            .set({
              status: "paid",
              subscriptionId: activated.subscription.id,
              periodStart: activated.periodStart,
              periodEnd: activated.periodEnd,
              externalPaymentId: obj.payment_intent ? String(obj.payment_intent) : inv.externalPaymentId,
              paidAt: now,
              updatedAt: now,
            })
            .where(eq(billingInvoices.id, inv.id));

          await tx.insert(notifications).values({
            workspaceId,
            category: "finance",
            severity: "success",
            title: `Card payment confirmed (${inv.invoiceNumber})`,
            body: `Your ${getSaasPlan(planCode).name} subscription is now active.`,
            actionUrl: "/settings",
          });
        });
      }
    }

    return { received: true };
  }
}
