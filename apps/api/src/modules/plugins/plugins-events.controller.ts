import { createHmac, randomUUID } from "node:crypto";
import { BadRequestException, Body, Controller, Get, Post, Query } from "@nestjs/common";
import { and, desc, eq, gte } from "drizzle-orm";
import { fromMinorUnits, toMinorUnits } from "@commerce-os/shared";
import { DatabaseService } from "../../db";
import { installedPlugins, pixelEvents, stores, webhookDeliveries } from "../../db/schema";
import { CryptoService } from "../../common/crypto.service";
import { QueuesService } from "../../common/queues.service";
import { CurrentTenant, TenantContext } from "../../common/decorators/current-tenant.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { buildStoreScopeCondition } from "../../common/tenant-scope";

const BUILTIN_AUTOMATION_PLUGINS = [
  {
    pluginKey: "order-webhook-dispatcher",
    name: "Automated Webhook Dispatcher",
    version: "2.0.0",
    category: "Automation",
    description:
      "Stream order lifecycle events to Zapier, Make, n8n, Slack, Discord, or any custom HTTPS endpoint with SSRF protection and retries.",
    hooks: ["onOrderCreated", "onOrderDelivered", "onOrderCancelled"],
    settingsSchema: [
      { key: "webhookUrl", label: "Webhook Endpoint URL (HTTPS)", type: "url", placeholder: "https://hooks.example.com/commerce" },
      { key: "secretHeader", label: "Signing Secret (X-CommerceOS-Secret)", type: "password", placeholder: "Optional shared secret" },
    ],
  },
  {
    pluginKey: "order-notification-templates",
    name: "Customer Dispatch Notifications",
    version: "2.0.0",
    category: "Orders & Shipping",
    description: "Configure automated order confirmation and delivery notification templates for email and messaging providers.",
    hooks: ["onOrderCreated", "onOrderDelivered"],
    settingsSchema: [
      { key: "webhookUrl", label: "Messaging Provider Webhook URL (Optional)", type: "url", placeholder: "https://api.provider.com/messages" },
      { key: "confirmationTemplate", label: "Order Confirmation Template", type: "textarea", placeholder: "Hi {{customer_name}}, your order {{order_number}} has been confirmed." },
    ],
  },
];

@Controller("api/v1")
export class PluginsAndEventsController {
  constructor(
    private readonly dbService: DatabaseService,
    private readonly crypto: CryptoService,
    private readonly queues: QueuesService,
  ) {}

  private async fetchPluginsPayload(
    tx: Parameters<Parameters<DatabaseService["withTenant"]>[1]>[0],
    tenant: TenantContext,
  ) {
    const [installed, logs] = await Promise.all([
      tx.select().from(installedPlugins).where(eq(installedPlugins.workspaceId, tenant.workspaceId)),
      tx
        .select()
        .from(webhookDeliveries)
        .where(eq(webhookDeliveries.workspaceId, tenant.workspaceId))
        .orderBy(desc(webhookDeliveries.createdAt))
        .limit(50),
    ]);

    const byKey = new Map(installed.map((p) => [p.pluginKey, p]));
    const merged = [
      ...BUILTIN_AUTOMATION_PLUGINS.map((bp) => {
        const row = byKey.get(bp.pluginKey);
        return {
          id: bp.pluginKey,
          ...bp,
          enabled: row ? row.enabled : false,
          webhookUrl: row?.webhookUrl || "",
          settings: {
            ...(row?.settings || {}),
            ...(row?.webhookUrl ? { webhookUrl: row.webhookUrl } : {}),
          },
          isCustom: false,
        };
      }),
      ...installed
        .filter((p) => p.isCustom)
        .map((p) => ({
          id: p.pluginKey,
          pluginKey: p.pluginKey,
          name: p.name,
          version: p.version,
          category: p.category,
          description: p.description,
          enabled: p.enabled,
          hooks: p.hooks,
          webhookUrl: p.webhookUrl || "",
          settings: {
            ...(p.settings || {}),
            ...(p.webhookUrl ? { webhookUrl: p.webhookUrl } : {}),
          },
          settingsSchema: [
            { key: "webhookUrl", label: "Webhook Endpoint URL (HTTPS)", type: "url", placeholder: "https://..." },
            { key: "secretHeader", label: "Signing Secret", type: "password", placeholder: "Optional secret" },
          ],
          isCustom: true,
        })),
    ];

    const formattedLogs = logs.map((l) => ({
      ...l,
      hook: l.hookName,
      plugin: l.pluginKey,
      timestamp: l.createdAt.toISOString(),
    }));

    return { plugins: merged, logs: formattedLogs };
  }

  // --- DB-BACKED PLUGINS & SSRF-SAFE OUTBOUND WEBHOOKS ---

  @Get("plugins")
  @RequirePermissions("plugins:read")
  async listPlugins(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const payload = await this.fetchPluginsPayload(tx, tenant);
      return { success: true, ...payload };
    });
  }

  @Post("plugins")
  @RequirePermissions("plugins:manage")
  async managePlugin(
    @CurrentTenant() tenant: TenantContext,
    @Body()
    body: {
      action?: string;
      pluginId?: string;
      hookName?: string;
      enabled?: boolean;
      name?: string;
      description?: string;
      category?: string;
      webhookUrl?: string;
      secretHeader?: string;
      hooks?: string[];
      settings?: Record<string, unknown>;
      pluginData?: {
        name?: string;
        description?: string;
        category?: string;
        webhookUrl?: string;
        secretHeader?: string;
        hooks?: string[];
        settings?: Record<string, unknown>;
      };
    },
  ) {
    const action = body.action || "update";

    if (action === "test" || action === "testHook") {
      const hookName = body.hookName || "onOrderCreated";
      const pluginKey = body.pluginId || "order-webhook-dispatcher";
      const job = await this.queues.safeEnqueue(this.queues.outboundWebhooks, "test.event", {
        workspaceId: tenant.workspaceId,
        hookName,
        pluginKey,
        payload: { message: "Test event from CommerceOS", workspaceId: tenant.workspaceId, hookName },
      });

      if (!job) {
        // Queue offline -> read configured URL first, then dispatch external HTTP outside DB transaction
        const pluginRow = await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
          const [row] = await tx
            .select()
            .from(installedPlugins)
            .where(and(eq(installedPlugins.workspaceId, tenant.workspaceId), eq(installedPlugins.pluginKey, pluginKey)))
            .limit(1);
          return row;
        });

        const targetUrl = pluginRow?.webhookUrl || "";
        let status = "failed";
        let httpStatus: number | null = null;
        let message = "No webhook URL configured on this plugin.";

        if (targetUrl) {
          try {
            await this.crypto.assertSafeExternalUrlAsync(targetUrl);
            const deliveryId = randomUUID();
            const secret = pluginRow?.secretEncrypted
              ? this.crypto.decryptJson<Record<string, string>>(pluginRow.secretEncrypted).secretHeader || ""
              : "";
            const bodyText = JSON.stringify({
              id: deliveryId,
              event: hookName,
              test: true,
              source: "CommerceOS",
              workspaceId: tenant.workspaceId,
              timestamp: new Date().toISOString(),
            });
            const headers: Record<string, string> = {
              "Content-Type": "application/json",
              "X-CommerceOS-Event": hookName,
              "X-CommerceOS-Delivery-Id": `${deliveryId}:${pluginKey}`,
            };
            if (secret) {
              headers["X-CommerceOS-Secret"] = secret;
              headers["X-CommerceOS-Signature"] = `sha256=${createHmac("sha256", secret).update(bodyText).digest("hex")}`;
            }
            const res = await fetch(targetUrl, {
              method: "POST",
              headers,
              body: bodyText,
              redirect: "manual",
              signal: AbortSignal.timeout(8000),
            });
            httpStatus = res.status;
            const isRedirect = res.status >= 300 && res.status < 400;
            status = !isRedirect && res.ok ? "success" : "failed";
            message = isRedirect
              ? "Redirect blocked (SSRF protection)"
              : res.ok
                ? `Delivered HTTP ${res.status}`
                : `Endpoint returned HTTP ${res.status}`;
          } catch (err: unknown) {
            message = err instanceof Error ? err.message : "Webhook delivery failed";
          }
        }

        return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
          await tx.insert(webhookDeliveries).values({
            workspaceId: tenant.workspaceId,
            pluginKey,
            hookName,
            targetUrl: targetUrl || "(unconfigured)",
            status,
            httpStatus,
            attemptCount: 1,
            message,
          });
          const payload = await this.fetchPluginsPayload(tx, tenant);
          return { success: true, queued: false, ...payload };
        });
      }

      return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
        const payload = await this.fetchPluginsPayload(tx, tenant);
        return { success: true, queued: true, ...payload };
      });
    }

    const src = body.pluginData ? { ...body, ...body.pluginData } : body;
    const rawWebhookUrl = String(
      src.webhookUrl ?? (src.settings && typeof src.settings.webhookUrl === "string" ? src.settings.webhookUrl : "") ?? "",
    ).trim();

    if (rawWebhookUrl) {
      await this.crypto.assertSafeExternalUrlAsync(rawWebhookUrl);
    }

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      if (action === "delete" && body.pluginId) {
        await tx
          .delete(installedPlugins)
          .where(
            and(
              eq(installedPlugins.workspaceId, tenant.workspaceId),
              eq(installedPlugins.pluginKey, body.pluginId),
              eq(installedPlugins.isCustom, true),
            ),
          );
        const payload = await this.fetchPluginsPayload(tx, tenant);
        return { success: true, deleted: true, ...payload };
      }

      const key = String(body.pluginId || src.name || `custom-${Date.now()}`)
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .slice(0, 60);

      const rawSecret = String(
        src.secretHeader ??
          (src.settings && typeof src.settings.secretHeader === "string" ? src.settings.secretHeader : "") ??
          "",
      ).trim();

      const secretEncrypted = rawSecret ? this.crypto.encryptJson({ secretHeader: rawSecret }) : undefined;
      const cleanSettings = { ...(src.settings || {}) };
      delete cleanSettings.secretHeader;

      const [existing] = await tx
        .select()
        .from(installedPlugins)
        .where(and(eq(installedPlugins.workspaceId, tenant.workspaceId), eq(installedPlugins.pluginKey, key)))
        .limit(1);

      if (existing) {
        await tx
          .update(installedPlugins)
          .set({
            ...(body.enabled !== undefined ? { enabled: Boolean(body.enabled) } : {}),
            ...(src.webhookUrl !== undefined || (src.settings && "webhookUrl" in src.settings)
              ? { webhookUrl: rawWebhookUrl || null }
              : {}),
            ...(secretEncrypted ? { secretEncrypted } : {}),
            ...(src.settings ? { settings: { ...(existing.settings || {}), ...cleanSettings } } : {}),
            ...(Array.isArray(src.hooks) ? { hooks: src.hooks } : {}),
            updatedAt: new Date(),
          })
          .where(eq(installedPlugins.id, existing.id));
      } else {
        const builtin = BUILTIN_AUTOMATION_PLUGINS.find((b) => b.pluginKey === key);
        await tx.insert(installedPlugins).values({
          workspaceId: tenant.workspaceId,
          pluginKey: key,
          name: src.name || builtin?.name || key,
          category: src.category || builtin?.category || "Custom",
          description: src.description || builtin?.description || "",
          enabled: body.enabled !== false,
          isCustom: !builtin,
          hooks: Array.isArray(src.hooks) && src.hooks.length ? src.hooks : builtin?.hooks || ["onOrderCreated"],
          webhookUrl: rawWebhookUrl || null,
          secretEncrypted: secretEncrypted || null,
          settings: cleanSettings,
        });
      }

      const payload = await this.fetchPluginsPayload(tx, tenant);
      return { success: true, ...payload };
    });
  }

  // --- MARKETING PIXEL / CAPI TELEMETRY EVENTS ---

  @Get("events")
  @RequirePermissions("events:read")
  async listEvents(@CurrentTenant() tenant: TenantContext, @Query("days") daysQ?: string) {
    const days = Math.min(90, Math.max(1, Number.parseInt(daysQ || "30", 10) || 30));
    const since = new Date(Date.now() - days * 86400000);

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const pixelScope = buildStoreScopeCondition(pixelEvents.workspaceId, pixelEvents.storeId, tenant);
      const [rows, storeRows] = await Promise.all([
        tx
          .select()
          .from(pixelEvents)
          .where(and(pixelScope, gte(pixelEvents.createdAt, since)))
          .orderBy(desc(pixelEvents.createdAt))
          .limit(250),
        tx.select().from(stores).where(eq(stores.workspaceId, tenant.workspaceId)),
      ]);

      const visibleStores = tenant.allowedStoreIds
        ? storeRows.filter((s) => tenant.allowedStoreIds!.includes(s.id))
        : storeRows;
      const activeStore = tenant.storeId
        ? visibleStores.find((s) => s.id === tenant.storeId)
        : visibleStores[0];
      const domainSettings = ((activeStore?.settings || {}) as Record<string, unknown>).domainSettings as
        | Record<string, unknown>
        | undefined;

      const pixelId = String(domainSettings?.metaPixelId || "").trim();
      const hasPixelId = Boolean(pixelId);
      const hasCapiToken = Boolean(
        domainSettings?.metaCapiAccessTokenEncrypted || domainSettings?.metaCapiAccessToken,
      );
      const hasTestEventCode = Boolean(domainSettings?.metaTestEventCode);

      const delivered = rows.filter((r) => r.success).length;
      const failed = rows.length - delivered;
      const counts: Record<string, number> = {};
      for (const r of rows) {
        counts[r.eventName] = (counts[r.eventName] || 0) + 1;
      }

      const withPii = rows.filter((r) => r.emailHashed || r.phoneHashed).length;
      const piiMatchPct = rows.length ? Math.round((withPii / rows.length) * 100) : 0;

      return {
        success: true,
        currencyCode: tenant.storeCurrency,
        summary: {
          total: rows.length,
          delivered,
          failed,
          successRate: rows.length ? Math.round((delivered / rows.length) * 100) : null,
          counts,
          health: {
            configured: hasPixelId && hasCapiToken,
            hasPixelId,
            hasCapiToken,
            hasTestEventCode,
            pixelId: hasPixelId ? `${pixelId.slice(0, 4)}...${pixelId.slice(-4)}` : "",
            status: hasPixelId && hasCapiToken ? "connected" : "not_configured",
          },
          analytics: {
            capiDeliveryRate: rows.length ? Math.round((delivered / rows.length) * 1000) / 10 : null,
            piiCoveragePercent: piiMatchPct,
          },
        },
        events: rows.map((r) => ({
          ...r,
          event_name: r.eventName,
          event_id: r.eventId,
          http_status: r.httpStatus,
          value: r.valueMinor != null ? fromMinorUnits(r.valueMinor, r.currencyCode || tenant.storeCurrency) : null,
          currency: r.currencyCode || tenant.storeCurrency,
          created_at: r.createdAt,
        })),
      };
    });
  }

  /**
   * Honest Meta Conversions API test dispatch (fixes BUG-10: never fakes 200 OK when unconfigured).
   */
  @Post("events/test")
  @RequirePermissions("events:write")
  async recordTestEvent(
    @CurrentTenant() tenant: TenantContext,
    @Body() body: { eventName?: string; value?: number; testEventCode?: string },
  ) {
    const eventName = String(body.eventName || "PageView");

    const domainSettings = await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const storeRows = await tx.select().from(stores).where(eq(stores.workspaceId, tenant.workspaceId));
      const activeStore = tenant.storeId ? storeRows.find((s) => s.id === tenant.storeId) : storeRows[0];
      return ((activeStore?.settings || {}) as Record<string, unknown>).domainSettings as
        | Record<string, unknown>
        | undefined;
    });

    const pixelId = String(domainSettings?.metaPixelId || "").trim();
    const encryptedToken = String(domainSettings?.metaCapiAccessTokenEncrypted || "").trim();
    const accessToken = encryptedToken
      ? this.crypto.decryptJson<{ token?: string }>(encryptedToken).token || ""
      : String(domainSettings?.metaCapiAccessToken || "").trim();

    if (!pixelId || !accessToken) {
      throw new BadRequestException({
        error:
          "Meta Pixel ID and Conversions API Access Token must be configured in Settings before dispatching a live CAPI test event.",
        reason: "capi_token_not_configured",
      });
    }

    const eventId = `test-${Date.now()}`;
    const testCode = String(body.testEventCode || domainSettings?.metaTestEventCode || "").trim();
    const url = `https://graph.facebook.com/v20.0/${encodeURIComponent(pixelId)}/events?access_token=${encodeURIComponent(accessToken)}`;

    let ok = false;
    let httpStatus = 0;
    let traceId: string | null = null;
    let eventsReceived: number | null = null;
    let errorMessage: string | null = null;

    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          data: [
            {
              event_name: eventName,
              event_time: Math.floor(Date.now() / 1000),
              event_id: eventId,
              action_source: "website",
              custom_data: body.value
                ? { currency: tenant.storeCurrency, value: Number(body.value) }
                : undefined,
            },
          ],
          ...(testCode ? { test_event_code: testCode } : {}),
        }),
        signal: AbortSignal.timeout(10000),
      });
      httpStatus = res.status;
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      ok = res.ok;
      traceId = typeof json.fbtrace_id === "string" ? json.fbtrace_id : null;
      eventsReceived = typeof json.events_received === "number" ? json.events_received : null;
      if (!res.ok) {
        const errObj = json.error as Record<string, unknown> | undefined;
        errorMessage = String(errObj?.message || `Meta Graph API returned HTTP ${res.status}`);
      }
    } catch (err: unknown) {
      errorMessage = err instanceof Error ? err.message : "Failed to reach Meta Graph API";
    }

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [row] = await tx
        .insert(pixelEvents)
        .values({
          workspaceId: tenant.workspaceId,
          storeId: tenant.storeId,
          eventName,
          eventId,
          source: "server",
          success: ok,
          httpStatus: httpStatus || null,
          traceId,
          eventsReceived,
          valueMinor: body.value ? toMinorUnits(body.value, tenant.storeCurrency) : null,
          currencyCode: tenant.storeCurrency,
          errorMessage,
        })
        .returning();

      return { success: ok, httpStatus, error: errorMessage, event: row };
    });
  }
}
