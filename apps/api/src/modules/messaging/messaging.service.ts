import { createHmac, timingSafeEqual } from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { CryptoService } from "../../common/crypto.service";
import { QueuesService } from "../../common/queues.service";
import { DatabaseService } from "../../db";
import {
  crmAutomationRules,
  customerCommunications,
  messageDispatches,
  messagingAccounts,
} from "../../db/schema";

export type LifecycleTriggerEvent =
  | "order_placed_cod"
  | "order_shipped"
  | "out_for_delivery"
  | "ndr_failed"
  | "order_delivered"
  | "abandoned_checkout";

export type CodReplyIntent = "confirm" | "cancel" | "unknown";

export function renderMessageTemplate(
  template: string,
  variables: Record<string, string | number | null | undefined>,
): string {
  return String(template || "").replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, key: string) => {
    const val = variables[key];
    return val === null || val === undefined ? "" : String(val);
  });
}

export function parseCodReplyIntent(rawText: string): CodReplyIntent {
  const clean = String(rawText || "")
    .trim()
    .toLowerCase()
    .replace(/[!.,?]+/g, "");
  if (!clean) return "unknown";

  if (
    clean === "1" ||
    clean === "confirm" ||
    clean === "confirmed" ||
    clean === "yes" ||
    clean === "y" ||
    clean === "ok" ||
    clean === "haan" ||
    clean === "han" ||
    clean === "ji" ||
    clean.startsWith("confirm ") ||
    clean.includes("cod_confirm")
  ) {
    return "confirm";
  }

  if (
    clean === "2" ||
    clean === "cancel" ||
    clean === "cancelled" ||
    clean === "no" ||
    clean === "n" ||
    clean === "reject" ||
    clean === "nahi" ||
    clean === "nhi" ||
    clean.startsWith("cancel ") ||
    clean.includes("cod_cancel")
  ) {
    return "cancel";
  }

  return "unknown";
}

export function verifyMetaHubSignature(
  rawPayload: string,
  signatureHeader: string,
  appSecret: string,
): boolean {
  if (!signatureHeader || !appSecret) return false;
  const sig = signatureHeader.trim();
  const hexProvided = sig.startsWith("sha256=") ? sig.slice(7) : sig;
  const expectedHex = createHmac("sha256", appSecret).update(rawPayload).digest("hex");
  const a = Buffer.from(hexProvided, "utf8");
  const b = Buffer.from(expectedHex, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function normalizePhoneLast10(phone?: string | null): string {
  const digits = String(phone || "").replace(/\D/g, "");
  return digits.length > 10 ? digits.slice(-10) : digits;
}

@Injectable()
export class MessagingService {
  private readonly logger = new Logger(MessagingService.name);

  constructor(
    private readonly dbService: DatabaseService,
    private readonly crypto: CryptoService,
    private readonly queues: QueuesService,
  ) {}

  async sendChannelMessage(params: {
    workspaceId: string;
    storeId?: string | null;
    customerId?: string | null;
    orderId?: string | null;
    campaignId?: string | null;
    automationRuleId?: string | null;
    messagingAccountId?: string | null;
    channel: "whatsapp" | "sms" | "email";
    recipient: string;
    subject?: string;
    body: string;
    interactiveCodOrderNumber?: string;
    actorId?: string | null;
  }) {
    const cleanRecipient = String(params.recipient || "").trim();
    if (!cleanRecipient) {
      return { success: false, status: "failed", error: "Missing recipient phone or email." };
    }

    let accountRow: typeof messagingAccounts.$inferSelect | null = null;
    if (params.channel !== "email") {
      accountRow = await this.dbService.withPlatformScope(async (tx) => {
        if (params.messagingAccountId) {
          const [byId] = await tx
            .select()
            .from(messagingAccounts)
            .where(
              and(
                eq(messagingAccounts.id, params.messagingAccountId),
                eq(messagingAccounts.workspaceId, params.workspaceId),
                eq(messagingAccounts.status, "active"),
              ),
            )
            .limit(1);
          if (byId) return byId;
        }
        const preferredProvider = params.channel === "sms" ? "twilio_sms" : "whatsapp_cloud";
        const rows = await tx
          .select()
          .from(messagingAccounts)
          .where(
            and(
              eq(messagingAccounts.workspaceId, params.workspaceId),
              eq(messagingAccounts.status, "active"),
            ),
          );
        return rows.find((r) => r.provider === preferredProvider) || rows[0] || null;
      });
    }

    let providerUsed = "simulated";
    let status: "queued" | "sent" | "failed" = "sent";
    let externalMessageId: string | null = null;
    let errorMessage: string | null = null;

    if (params.channel === "email") {
      providerUsed = "smtp";
      const job = await this.queues.safeEnqueue(this.queues.notifications, "crm-email", {
        template: "crm_broadcast",
        workspaceId: params.workspaceId,
        to: cleanRecipient,
        subject: params.subject || "Update from your store",
        text: params.body,
      });
      status = job ? "queued" : "sent";
      externalMessageId = job?.id ? String(job.id) : `sim_email_${Date.now()}`;
    } else if (accountRow) {
      providerUsed = accountRow.provider;
      let creds: Record<string, string> = {};
      if (accountRow.credentialsEncrypted) {
        try {
          creds = this.crypto.decryptJson<Record<string, string>>(accountRow.credentialsEncrypted);
        } catch {
          creds = {};
        }
      }
      const isSandbox = creds.sandbox === "true" || creds.mode === "sandbox";

      if (!isSandbox && accountRow.provider === "whatsapp_cloud" && creds.phoneNumberId && creds.accessToken) {
        try {
          const toDigits = cleanRecipient.replace(/\D/g, "");
          const payload = params.interactiveCodOrderNumber
            ? {
                messaging_product: "whatsapp",
                to: toDigits,
                type: "interactive",
                interactive: {
                  type: "button",
                  body: { text: params.body },
                  action: {
                    buttons: [
                      {
                        type: "reply",
                        reply: { id: `cod_confirm:${params.interactiveCodOrderNumber}`, title: "1 - Confirm Order" },
                      },
                      {
                        type: "reply",
                        reply: { id: `cod_cancel:${params.interactiveCodOrderNumber}`, title: "2 - Cancel Order" },
                      },
                    ],
                  },
                },
              }
            : {
                messaging_product: "whatsapp",
                to: toDigits,
                type: "text",
                text: { body: params.body },
              };

          const res = await fetch(
            `https://graph.facebook.com/v21.0/${encodeURIComponent(creds.phoneNumberId)}/messages`,
            {
              method: "POST",
              headers: {
                Authorization: `Bearer ${creds.accessToken}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify(payload),
              signal: AbortSignal.timeout(12000),
            },
          );
          const json = (await res.json().catch(() => ({}))) as {
            messages?: Array<{ id?: string }>;
            error?: { message?: string };
          };
          if (!res.ok) {
            status = "failed";
            errorMessage = json?.error?.message || `WhatsApp Cloud HTTP ${res.status}`;
          } else {
            status = "sent";
            externalMessageId = json?.messages?.[0]?.id || null;
          }
        } catch (err: any) {
          status = "failed";
          errorMessage = err?.message || "WhatsApp Cloud request failed.";
        }
      } else if (
        !isSandbox &&
        accountRow.provider === "twilio_sms" &&
        creds.accountSid &&
        creds.authToken &&
        creds.fromNumber
      ) {
        try {
          const form = new URLSearchParams();
          form.set("To", cleanRecipient);
          form.set("From", creds.fromNumber);
          form.set("Body", params.body);
          const basic = Buffer.from(`${creds.accountSid}:${creds.authToken}`).toString("base64");
          const res = await fetch(
            `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(creds.accountSid)}/Messages.json`,
            {
              method: "POST",
              headers: {
                Authorization: `Basic ${basic}`,
                "Content-Type": "application/x-www-form-urlencoded",
              },
              body: form.toString(),
              signal: AbortSignal.timeout(12000),
            },
          );
          const json = (await res.json().catch(() => ({}))) as { sid?: string; message?: string };
          if (!res.ok) {
            status = "failed";
            errorMessage = json?.message || `Twilio SMS HTTP ${res.status}`;
          } else {
            status = "sent";
            externalMessageId = json?.sid || null;
          }
        } catch (err: any) {
          status = "failed";
          errorMessage = err?.message || "Twilio SMS request failed.";
        }
      } else if (!isSandbox && (accountRow.provider === "custom_webhook" || accountRow.provider === "wati") && creds.webhookUrl) {
        try {
          const safeUrl = this.crypto.assertSafeExternalUrl(creds.webhookUrl);
          const serialized = JSON.stringify({
            channel: params.channel,
            to: cleanRecipient,
            body: params.body,
            orderId: params.orderId || null,
          });
          const headers: Record<string, string> = { "Content-Type": "application/json" };
          if (creds.webhookSecret) {
            headers["X-CommerceOS-Signature"] = createHmac("sha256", creds.webhookSecret)
              .update(serialized)
              .digest("hex");
          }
          const res = await fetch(safeUrl.toString(), {
            method: "POST",
            headers,
            body: serialized,
            redirect: "manual",
            signal: AbortSignal.timeout(12000),
          });
          if (!res.ok) {
            status = "failed";
            errorMessage = `Webhook gateway HTTP ${res.status}`;
          } else {
            status = "sent";
            externalMessageId = `wh_${Date.now()}`;
          }
        } catch (err: any) {
          status = "failed";
          errorMessage = err?.message || "Webhook messaging delivery failed.";
        }
      } else {
        // Sandbox / dry-run mode (no live API tokens yet)
        providerUsed = `${accountRow.provider}_sandbox`;
        status = "sent";
        externalMessageId = `sim_${Date.now().toString(36)}`;
      }
    } else {
      externalMessageId = `sim_${Date.now().toString(36)}`;
    }

    const saved = await this.dbService.withPlatformScope(async (tx) => {
      const [dispatch] = await tx
        .insert(messageDispatches)
        .values({
          workspaceId: params.workspaceId,
          storeId: params.storeId || null,
          customerId: params.customerId || null,
          orderId: params.orderId || null,
          campaignId: params.campaignId || null,
          automationRuleId: params.automationRuleId || null,
          messagingAccountId: accountRow?.id || null,
          channel: params.channel,
          provider: providerUsed,
          direction: "outbound",
          recipient: cleanRecipient,
          body: params.body,
          status,
          externalMessageId,
          errorMessage,
        })
        .returning();

      if (params.customerId) {
        await tx.insert(customerCommunications).values({
          workspaceId: params.workspaceId,
          storeId: params.storeId || null,
          customerId: params.customerId,
          orderId: params.orderId || null,
          channel: params.channel,
          direction: "outbound",
          outcome: status === "failed" ? "info" : "info",
          summary: `[${params.channel.toUpperCase()}] ${params.body.slice(0, 280)}`,
          actorId: params.actorId || null,
        });
      }

      return dispatch;
    });

    return {
      success: status !== "failed",
      status,
      provider: providerUsed,
      dispatch: saved,
      error: errorMessage,
    };
  }

  async triggerLifecycleAutomations(params: {
    workspaceId: string;
    storeId?: string | null;
    triggerEvent: LifecycleTriggerEvent;
    customerId?: string | null;
    orderId?: string | null;
    customerPhone?: string | null;
    customerEmail?: string | null;
    variables: Record<string, string | number | null | undefined>;
  }): Promise<number> {
    try {
      const rules = await this.dbService.withPlatformScope(async (tx) =>
        tx
          .select()
          .from(crmAutomationRules)
          .where(
            and(
              eq(crmAutomationRules.workspaceId, params.workspaceId),
              eq(crmAutomationRules.triggerEvent, params.triggerEvent),
              eq(crmAutomationRules.isActive, true),
              params.storeId
                ? or(isNull(crmAutomationRules.storeId), eq(crmAutomationRules.storeId, params.storeId))
                : undefined,
            ),
          ),
      );

      let dispatched = 0;
      for (const rule of rules) {
        const channel = (rule.channel === "sms" || rule.channel === "email" ? rule.channel : "whatsapp") as
          | "whatsapp"
          | "sms"
          | "email";
        const recipient = channel === "email" ? params.customerEmail : params.customerPhone;
        if (!recipient) continue;

        const rendered = renderMessageTemplate(rule.templateBody, params.variables);
        const res = await this.sendChannelMessage({
          workspaceId: params.workspaceId,
          storeId: params.storeId,
          customerId: params.customerId,
          orderId: params.orderId,
          automationRuleId: rule.id,
          messagingAccountId: rule.messagingAccountId,
          channel,
          recipient,
          subject: `${rule.name} — ${params.variables.store_name || "CommerceOS"}`,
          body: rendered,
          interactiveCodOrderNumber:
            params.triggerEvent === "order_placed_cod" && params.variables.order_number
              ? String(params.variables.order_number)
              : undefined,
        });

        if (res.success) {
          dispatched += 1;
          await this.dbService.withPlatformScope(async (tx) => {
            await tx
              .update(crmAutomationRules)
              .set({
                sentCount: sql`${crmAutomationRules.sentCount} + 1`,
                lastTriggeredAt: new Date(),
                updatedAt: new Date(),
              })
              .where(eq(crmAutomationRules.id, rule.id));
          });
        }
      }
      return dispatched;
    } catch (err: any) {
      this.logger.warn(`Lifecycle automation (${params.triggerEvent}) warning: ${err?.message}`);
      return 0;
    }
  }
}
