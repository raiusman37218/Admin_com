import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UnauthorizedException,
} from "@nestjs/common";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { FastifyRequest } from "fastify";
import { z } from "zod";
import { AuditService } from "../../common/audit.service";
import { CryptoService } from "../../common/crypto.service";
import { CurrentTenant, TenantContext } from "../../common/decorators/current-tenant.decorator";
import { PublicRoute, RequirePermissions } from "../../common/decorators/permissions.decorator";
import { RedisService } from "../../common/redis.service";
import { DatabaseService } from "../../db";
import {
  codVerifications,
  crmAutomationRules,
  crmCampaigns,
  customerCommunications,
  customers,
  messageDispatches,
  messagingAccounts,
  notifications,
  orders,
  stores,
} from "../../db/schema";
import {
  MessagingService,
  normalizePhoneLast10,
  parseCodReplyIntent,
  renderMessageTemplate,
  verifyMetaHubSignature,
} from "./messaging.service";

const SaveMessagingAccountSchema = z.object({
  id: z.string().uuid().optional(),
  provider: z.enum(["whatsapp_cloud", "twilio_sms", "wati", "custom_webhook"]),
  name: z.string().trim().min(2).max(120),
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

const CreateAutomationSchema = z.object({
  name: z.string().trim().min(2).max(120),
  triggerEvent: z.enum([
    "order_placed_cod",
    "order_shipped",
    "out_for_delivery",
    "ndr_failed",
    "order_delivered",
    "abandoned_checkout",
  ]),
  channel: z.enum(["whatsapp", "sms", "email"]).default("whatsapp"),
  messagingAccountId: z.string().uuid().nullable().optional(),
  templateBody: z.string().trim().min(5).max(1500),
  delayMinutes: z.coerce.number().int().min(0).max(10080).optional().default(0),
  isActive: z.boolean().optional().default(true),
});

const UpdateAutomationSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  channel: z.enum(["whatsapp", "sms", "email"]).optional(),
  templateBody: z.string().trim().min(5).max(1500).optional(),
  delayMinutes: z.coerce.number().int().min(0).max(10080).optional(),
  isActive: z.boolean().optional(),
});

const CreateCampaignSchema = z.object({
  name: z.string().trim().min(2).max(140),
  channel: z.enum(["whatsapp", "sms", "email"]).default("whatsapp"),
  messagingAccountId: z.string().uuid().nullable().optional(),
  segmentSlug: z
    .enum(["all", "vip", "returning", "new", "at_risk", "opted_in"])
    .default("all"),
  subject: z.string().trim().max(160).optional().default(""),
  messageBody: z.string().trim().min(5).max(1500),
  couponCode: z.string().trim().max(40).nullable().optional(),
  sendNow: z.boolean().optional().default(false),
});

const TestSendSchema = z.object({
  channel: z.enum(["whatsapp", "sms", "email"]).default("whatsapp"),
  messagingAccountId: z.string().uuid().nullable().optional(),
  recipient: z.string().trim().min(4).max(160),
  body: z.string().trim().min(2).max(1000),
});

const DEFAULT_AUTOMATION_TEMPLATES = [
  {
    name: "Automated COD Confirmation Bot",
    triggerEvent: "order_placed_cod" as const,
    channel: "whatsapp" as const,
    templateBody:
      "Hi {{customer_name}}, thank you for ordering from {{store_name}}! Order #{{order_number}} ({{total}} COD). Reply 1 to CONFIRM dispatch or 2 to CANCEL.",
  },
  {
    name: "Order Shipped & Tracking Alert",
    triggerEvent: "order_shipped" as const,
    channel: "whatsapp" as const,
    templateBody:
      "Good news {{customer_name}}! Your {{store_name}} order #{{order_number}} has been shipped. Track live: {{tracking_url}}",
  },
  {
    name: "Out for Delivery Reminder",
    triggerEvent: "out_for_delivery" as const,
    channel: "sms" as const,
    templateBody:
      "{{store_name}}: Order #{{order_number}} is Out for Delivery today ({{total}}). Please keep your phone available.",
  },
  {
    name: "NDR Failed Attempt Recovery",
    triggerEvent: "ndr_failed" as const,
    channel: "whatsapp" as const,
    templateBody:
      "Hi {{customer_name}}, our courier could not deliver order #{{order_number}}. Reply with your preferred delivery time or updated address so we can reschedule.",
  },
  {
    name: "Post-Delivery Thank You & VIP Retention",
    triggerEvent: "order_delivered" as const,
    channel: "whatsapp" as const,
    templateBody:
      "Hi {{customer_name}}, your {{store_name}} order #{{order_number}} was delivered! Thank you for shopping with us.",
  },
];

@Controller("api/v1")
export class MessagingController {
  constructor(
    private readonly dbService: DatabaseService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly redis: RedisService,
    private readonly messagingService: MessagingService,
  ) {}

  // =========================================================================
  // 1. MESSAGING CHANNELS (WHATSAPP CLOUD, TWILIO SMS, WATI, CUSTOM WEBHOOK)
  // =========================================================================

  @Get("messaging/accounts")
  @RequirePermissions("customers:read")
  async listAccounts(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const rows = await tx
        .select()
        .from(messagingAccounts)
        .where(eq(messagingAccounts.workspaceId, tenant.workspaceId))
        .orderBy(desc(messagingAccounts.createdAt));

      return {
        success: true,
        accounts: rows.map((r) => {
          let hasCredentials = false;
          let sandboxMode = false;
          if (r.credentialsEncrypted) {
            try {
              const dec = this.crypto.decryptJson<Record<string, string>>(r.credentialsEncrypted);
              hasCredentials = Object.values(dec).some((v) => Boolean(String(v || "").trim()));
              sandboxMode = dec.sandbox === "true" || dec.mode === "sandbox";
            } catch {}
          }
          return {
            id: r.id,
            provider: r.provider,
            name: r.name,
            status: r.status,
            hasCredentials,
            sandboxMode,
            templates: r.templates,
            webhookPath: `/api/v1/webhooks/messaging/whatsapp/${r.id}`,
            createdAt: r.createdAt,
          };
        }),
      };
    });
  }

  @Post("messaging/accounts")
  @RequirePermissions("settings:manage")
  async saveAccount(@CurrentTenant() tenant: TenantContext, @Body() rawBody: unknown) {
    const input = SaveMessagingAccountSchema.parse(rawBody);
    const hasIncomingCreds = Object.values(input.credentials || {}).some((v) => Boolean(v.trim()));
    const encrypted = hasIncomingCreds ? this.crypto.encryptJson(input.credentials) : "";

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      let row;
      if (input.id) {
        const [existing] = await tx
          .select()
          .from(messagingAccounts)
          .where(and(eq(messagingAccounts.id, input.id), eq(messagingAccounts.workspaceId, tenant.workspaceId)))
          .limit(1);
        if (!existing) throw new NotFoundException("Messaging account not found.");

        [row] = await tx
          .update(messagingAccounts)
          .set({
            provider: input.provider,
            name: input.name,
            status: input.status,
            ...(hasIncomingCreds ? { credentialsEncrypted: encrypted } : {}),
            templates: { ...(existing.templates || {}), ...(input.templates || {}) },
            updatedAt: new Date(),
          })
          .where(eq(messagingAccounts.id, existing.id))
          .returning();
      } else {
        [row] = await tx
          .insert(messagingAccounts)
          .values({
            workspaceId: tenant.workspaceId,
            provider: input.provider,
            name: input.name,
            status: input.status,
            credentialsEncrypted: encrypted,
            templates: input.templates || {},
          })
          .returning();
      }

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "messaging_account.saved",
          entityType: "messaging_account",
          entityId: row.id,
          newValue: { provider: row.provider, name: row.name, status: row.status },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return {
        success: true,
        account: {
          id: row.id,
          provider: row.provider,
          name: row.name,
          status: row.status,
          hasCredentials: Boolean(row.credentialsEncrypted),
          webhookPath: `/api/v1/webhooks/messaging/whatsapp/${row.id}`,
        },
      };
    });
  }

  @Delete("messaging/accounts/:id")
  @RequirePermissions("settings:manage")
  async deleteAccount(@CurrentTenant() tenant: TenantContext, @Param("id") id: string) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const deleted = await tx
        .delete(messagingAccounts)
        .where(and(eq(messagingAccounts.id, id), eq(messagingAccounts.workspaceId, tenant.workspaceId)))
        .returning({ id: messagingAccounts.id });
      if (!deleted.length) throw new NotFoundException("Messaging account not found.");
      return { success: true, deleted: true };
    });
  }

  @Post("messaging/test-send")
  @RequirePermissions("customers:write")
  async sendTestMessage(@CurrentTenant() tenant: TenantContext, @Body() rawBody: unknown) {
    const input = TestSendSchema.parse(rawBody);
    const result = await this.messagingService.sendChannelMessage({
      workspaceId: tenant.workspaceId,
      storeId: tenant.storeId,
      messagingAccountId: input.messagingAccountId,
      channel: input.channel,
      recipient: input.recipient,
      body: input.body,
      actorId: tenant.userId,
    });
    return { success: result.success, result };
  }

  // =========================================================================
  // 2. EVENT-DRIVEN LIFECYCLE AUTOMATIONS
  // =========================================================================

  @Get("messaging/automations")
  @RequirePermissions("customers:read")
  async listAutomations(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const rules = await tx
        .select()
        .from(crmAutomationRules)
        .where(eq(crmAutomationRules.workspaceId, tenant.workspaceId))
        .orderBy(desc(crmAutomationRules.createdAt));
      return { success: true, automations: rules };
    });
  }

  @Post("messaging/automations/seed-defaults")
  @RequirePermissions("customers:write")
  async seedDefaultAutomations(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const existing = await tx
        .select({ triggerEvent: crmAutomationRules.triggerEvent })
        .from(crmAutomationRules)
        .where(eq(crmAutomationRules.workspaceId, tenant.workspaceId));
      const existingTriggers = new Set(existing.map((e) => e.triggerEvent));

      const toInsert = DEFAULT_AUTOMATION_TEMPLATES.filter(
        (t) => !existingTriggers.has(t.triggerEvent),
      );
      if (toInsert.length) {
        await tx.insert(crmAutomationRules).values(
          toInsert.map((t) => ({
            workspaceId: tenant.workspaceId,
            storeId: tenant.storeId || null,
            name: t.name,
            triggerEvent: t.triggerEvent,
            channel: t.channel,
            templateBody: t.templateBody,
            isActive: true,
          })),
        );
      }

      const rules = await tx
        .select()
        .from(crmAutomationRules)
        .where(eq(crmAutomationRules.workspaceId, tenant.workspaceId))
        .orderBy(desc(crmAutomationRules.createdAt));

      return { success: true, added: toInsert.length, automations: rules };
    });
  }

  @Post("messaging/automations")
  @RequirePermissions("customers:write")
  async createAutomation(@CurrentTenant() tenant: TenantContext, @Body() rawBody: unknown) {
    const input = CreateAutomationSchema.parse(rawBody);
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [created] = await tx
        .insert(crmAutomationRules)
        .values({
          workspaceId: tenant.workspaceId,
          storeId: tenant.storeId || null,
          name: input.name,
          triggerEvent: input.triggerEvent,
          channel: input.channel,
          messagingAccountId: input.messagingAccountId || null,
          templateBody: input.templateBody,
          delayMinutes: input.delayMinutes,
          isActive: input.isActive,
        })
        .returning();
      return { success: true, automation: created };
    });
  }

  @Patch("messaging/automations/:id")
  @RequirePermissions("customers:write")
  async updateAutomation(
    @CurrentTenant() tenant: TenantContext,
    @Param("id") id: string,
    @Body() rawBody: unknown,
  ) {
    const input = UpdateAutomationSchema.parse(rawBody);
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [updated] = await tx
        .update(crmAutomationRules)
        .set({ ...input, updatedAt: new Date() })
        .where(and(eq(crmAutomationRules.id, id), eq(crmAutomationRules.workspaceId, tenant.workspaceId)))
        .returning();
      if (!updated) throw new NotFoundException("Automation rule not found.");
      return { success: true, automation: updated };
    });
  }

  @Delete("messaging/automations/:id")
  @RequirePermissions("customers:write")
  async deleteAutomation(@CurrentTenant() tenant: TenantContext, @Param("id") id: string) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const deleted = await tx
        .delete(crmAutomationRules)
        .where(and(eq(crmAutomationRules.id, id), eq(crmAutomationRules.workspaceId, tenant.workspaceId)))
        .returning({ id: crmAutomationRules.id });
      if (!deleted.length) throw new NotFoundException("Automation rule not found.");
      return { success: true, deleted: true };
    });
  }

  // =========================================================================
  // 3. SEGMENTED CRM BROADCAST CAMPAIGNS & DISPATCH LOGS
  // =========================================================================

  private async executeCampaignDispatch(
    tenant: TenantContext,
    campaign: typeof crmCampaigns.$inferSelect,
  ) {
    const targetCustomers = await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const all = await tx
        .select()
        .from(customers)
        .where(
          and(
            eq(customers.workspaceId, tenant.workspaceId),
            eq(customers.isBlocked, false),
            tenant.storeId ? eq(customers.storeId, tenant.storeId) : undefined,
          ),
        );
      return all.filter((c) => {
        if (campaign.segmentSlug === "vip") return c.ordersCount >= 3 || c.lifetimeValueMinor >= 2500000;
        if (campaign.segmentSlug === "returning") return c.ordersCount >= 2;
        if (campaign.segmentSlug === "new") return c.ordersCount <= 1;
        if (campaign.segmentSlug === "at_risk") return c.riskScore >= 50;
        if (campaign.segmentSlug === "opted_in") return c.marketingOptIn === true;
        return true;
      });
    });

    const channel = (campaign.channel === "sms" || campaign.channel === "email" ? campaign.channel : "whatsapp") as
      | "whatsapp"
      | "sms"
      | "email";

    let sentCount = 0;
    let failedCount = 0;

    for (const cust of targetCustomers) {
      const recipient = channel === "email" ? cust.email : cust.phone;
      if (!recipient) continue;
      const body = renderMessageTemplate(campaign.messageBody, {
        customer_name: cust.fullName || "Valued Customer",
        store_name: tenant.workspaceName,
        coupon_code: campaign.couponCode || "",
      });
      const res = await this.messagingService.sendChannelMessage({
        workspaceId: tenant.workspaceId,
        storeId: cust.storeId,
        customerId: cust.id,
        campaignId: campaign.id,
        messagingAccountId: campaign.messagingAccountId,
        channel,
        recipient,
        subject: campaign.subject || campaign.name,
        body,
        actorId: tenant.userId,
      });
      if (res.success) sentCount += 1;
      else failedCount += 1;
    }

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [updated] = await tx
        .update(crmCampaigns)
        .set({
          status: sentCount > 0 || targetCustomers.length === 0 ? "sent" : "failed",
          recipientsCount: targetCustomers.length,
          sentCount,
          failedCount,
          sentAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(crmCampaigns.id, campaign.id))
        .returning();
      return updated;
    });
  }

  @Get("messaging/campaigns")
  @RequirePermissions("customers:read")
  async listCampaigns(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const rows = await tx
        .select()
        .from(crmCampaigns)
        .where(eq(crmCampaigns.workspaceId, tenant.workspaceId))
        .orderBy(desc(crmCampaigns.createdAt))
        .limit(50);
      return { success: true, campaigns: rows };
    });
  }

  @Post("messaging/campaigns")
  @RequirePermissions("customers:write")
  async createCampaign(@CurrentTenant() tenant: TenantContext, @Body() rawBody: unknown) {
    const input = CreateCampaignSchema.parse(rawBody);
    const created = await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [row] = await tx
        .insert(crmCampaigns)
        .values({
          workspaceId: tenant.workspaceId,
          storeId: tenant.storeId || null,
          name: input.name,
          channel: input.channel,
          messagingAccountId: input.messagingAccountId || null,
          segmentSlug: input.segmentSlug,
          subject: input.subject || input.name,
          messageBody: input.messageBody,
          couponCode: input.couponCode ? input.couponCode.trim().toUpperCase() : null,
          status: input.sendNow ? "sending" : "draft",
          createdBy: tenant.userId,
        })
        .returning();
      return row;
    });

    const finalCampaign = input.sendNow
      ? await this.executeCampaignDispatch(tenant, created)
      : created;

    return { success: true, campaign: finalCampaign };
  }

  @Post("messaging/campaigns/:id/send")
  @RequirePermissions("customers:write")
  async sendCampaign(@CurrentTenant() tenant: TenantContext, @Param("id") id: string) {
    const campaign = await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [row] = await tx
        .select()
        .from(crmCampaigns)
        .where(and(eq(crmCampaigns.id, id), eq(crmCampaigns.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!row) throw new NotFoundException("Campaign not found.");
      return row;
    });

    const updated = await this.executeCampaignDispatch(tenant, campaign);
    return { success: true, campaign: updated };
  }

  @Get("messaging/dispatches")
  @RequirePermissions("customers:read")
  async listDispatches(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const rows = await tx
        .select()
        .from(messageDispatches)
        .where(eq(messageDispatches.workspaceId, tenant.workspaceId))
        .orderBy(desc(messageDispatches.createdAt))
        .limit(100);
      return { success: true, dispatches: rows };
    });
  }

  // =========================================================================
  // 4. PUBLIC INBOUND WHATSAPP / SMS COD CONFIRMATION BOT WEBHOOK
  // =========================================================================

  @Get("webhooks/messaging/whatsapp/:accountId")
  @PublicRoute()
  async verifyWhatsAppWebhook(
    @Param("accountId") accountId: string,
    @Query("hub.mode") mode: string,
    @Query("hub.verify_token") verifyToken: string,
    @Query("hub.challenge") challenge: string,
  ) {
    const account = await this.dbService.withPlatformScope(async (tx) => {
      const [row] = await tx
        .select()
        .from(messagingAccounts)
        .where(eq(messagingAccounts.id, accountId))
        .limit(1);
      return row || null;
    });
    if (!account) throw new NotFoundException("Messaging account not found.");

    let creds: Record<string, string> = {};
    if (account.credentialsEncrypted) {
      try {
        creds = this.crypto.decryptJson<Record<string, string>>(account.credentialsEncrypted);
      } catch {}
    }

    if (mode === "subscribe" && creds.verifyToken && verifyToken === creds.verifyToken) {
      return challenge || "ok";
    }
    throw new UnauthorizedException("Invalid WhatsApp webhook verification token.");
  }

  @Post("webhooks/messaging/whatsapp/:accountId")
  @PublicRoute()
  async handleInboundCodWebhook(
    @Param("accountId") accountId: string,
    @Req() req: FastifyRequest & { rawBody?: string | Buffer },
    @Headers("x-hub-signature-256") hubSignature: string,
    @Body() body: any,
  ) {
    const account = await this.dbService.withPlatformScope(async (tx) => {
      const [row] = await tx
        .select()
        .from(messagingAccounts)
        .where(eq(messagingAccounts.id, accountId))
        .limit(1);
      return row || null;
    });
    if (!account || account.status !== "active") {
      throw new NotFoundException("Active messaging account not found.");
    }

    let creds: Record<string, string> = {};
    if (account.credentialsEncrypted) {
      try {
        creds = this.crypto.decryptJson<Record<string, string>>(account.credentialsEncrypted);
      } catch {}
    }

    if (creds.appSecret) {
      const rawPayload =
        typeof req.rawBody === "string"
          ? req.rawBody
          : Buffer.isBuffer(req.rawBody)
            ? req.rawBody.toString("utf8")
            : JSON.stringify(body || {});
      if (!verifyMetaHubSignature(rawPayload, hubSignature || "", creds.appSecret)) {
        throw new UnauthorizedException("Invalid Meta X-Hub-Signature-256 signature.");
      }
    }

    // Parse either official Meta WhatsApp Cloud API payload OR direct { from, text, orderNumber } payload
    let senderPhone = "";
    let messageText = "";
    let explicitOrderNumber = "";

    const metaMsg = body?.entry?.[0]?.changes?.[0]?.value?.messages?.[0];
    if (metaMsg) {
      senderPhone = String(metaMsg.from || "");
      messageText =
        String(
          metaMsg.text?.body ||
            metaMsg.interactive?.button_reply?.id ||
            metaMsg.interactive?.button_reply?.title ||
            "",
        );
      if (messageText.includes(":")) {
        const [, ord] = messageText.split(":");
        if (ord) explicitOrderNumber = ord.trim();
      }
    } else {
      senderPhone = String(body?.from || body?.phone || "").trim();
      messageText = String(body?.text || body?.body || "").trim();
      explicitOrderNumber = String(body?.orderNumber || "").trim();
    }

    if (!senderPhone || !messageText) {
      return { success: true, ignored: true, reason: "No message text or sender phone." };
    }

    const intent = parseCodReplyIntent(messageText);
    const senderLast10 = normalizePhoneLast10(senderPhone);

    const outcome = await this.dbService.withPlatformScope(async (tx) => {
      // Find pending COD verification order matching explicit orderNumber or customer phone
      const pendingCods = await tx
        .select({
          cod: codVerifications,
          order: orders,
        })
        .from(codVerifications)
        .innerJoin(orders, eq(codVerifications.orderId, orders.id))
        .where(
          and(
            eq(codVerifications.workspaceId, account.workspaceId),
            eq(codVerifications.status, "pending"),
          ),
        )
        .orderBy(desc(codVerifications.createdAt))
        .limit(50);

      const matched = pendingCods.find(({ order }) => {
        if (explicitOrderNumber && order.orderNumber.toLowerCase() === explicitOrderNumber.toLowerCase()) {
          return true;
        }
        const snapPhone = normalizePhoneLast10(order.shippingSnapshot?.phone);
        return Boolean(senderLast10 && snapPhone && snapPhone === senderLast10);
      });

      // Always record inbound message dispatch
      await tx.insert(messageDispatches).values({
        workspaceId: account.workspaceId,
        storeId: matched?.order.storeId || null,
        customerId: matched?.order.customerId || null,
        orderId: matched?.order.id || null,
        messagingAccountId: account.id,
        channel: account.provider === "twilio_sms" ? "sms" : "whatsapp",
        provider: account.provider,
        direction: "inbound",
        recipient: senderPhone,
        body: messageText,
        status: "received",
      });

      if (!matched || intent === "unknown") {
        return { matched: Boolean(matched), intent, updated: false, orderNumber: matched?.order.orderNumber || null };
      }

      const now = new Date();
      const nextCodStatus = intent === "confirm" ? "confirmed" : "rejected";
      const nextOrderStatus = intent === "confirm" ? "confirmed" : "cancelled";

      await tx
        .update(codVerifications)
        .set({
          status: nextCodStatus,
          lastChannel: account.provider === "twilio_sms" ? "sms" : "whatsapp",
          lastAttemptAt: now,
          attemptsCount: sql`${codVerifications.attemptsCount} + 1`,
          verifiedAt: now,
          notes: `Auto-${nextCodStatus} via customer reply: "${messageText.slice(0, 120)}"`,
          updatedAt: now,
        })
        .where(eq(codVerifications.id, matched.cod.id));

      await tx
        .update(orders)
        .set({
          codConfirmationStatus: nextCodStatus,
          orderStatus: nextOrderStatus,
          ...(intent === "cancel" ? { cancelledAt: now, cancelReason: "Cancelled by customer via COD bot reply" } : {}),
          updatedAt: now,
        })
        .where(eq(orders.id, matched.order.id));

      if (matched.order.customerId) {
        await tx.insert(customerCommunications).values({
          workspaceId: account.workspaceId,
          storeId: matched.order.storeId,
          customerId: matched.order.customerId,
          orderId: matched.order.id,
          channel: account.provider === "twilio_sms" ? "sms" : "whatsapp",
          direction: "inbound",
          outcome: intent === "confirm" ? "confirmed" : "rejected",
          summary: `Customer replied "${messageText}" — COD order #${matched.order.orderNumber} auto-${nextCodStatus}.`,
        });
      }

      await tx.insert(notifications).values({
        workspaceId: account.workspaceId,
        storeId: matched.order.storeId,
        category: "cod",
        severity: intent === "confirm" ? "success" : "warning",
        title: `COD Bot: Order #${matched.order.orderNumber} ${nextCodStatus}`,
        body: `Customer (${senderPhone}) replied "${messageText}".`,
        actionUrl: "/orders/cod",
      });

      return {
        matched: true,
        intent,
        updated: true,
        orderId: matched.order.id,
        storeId: matched.order.storeId,
        orderNumber: matched.order.orderNumber,
        nextOrderStatus,
      };
    });

    if (outcome.updated && outcome.orderId) {
      await this.redis
        .publishTenantEvent({
          id: outcome.orderId,
          type: "order.updated",
          workspaceId: account.workspaceId,
          storeId: outcome.storeId,
          payload: { orderId: outcome.orderId, orderStatus: outcome.nextOrderStatus },
          occurredAt: new Date().toISOString(),
        })
        .catch(() => {});
    }

    return { success: true, ...outcome };
  }
}
