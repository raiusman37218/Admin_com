import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Param,
  Post,
  Req,
  UnauthorizedException,
} from "@nestjs/common";
import { and, eq } from "drizzle-orm";
import { FastifyRequest } from "fastify";
import { z } from "zod";
import { CommercePlatformType } from "@commerce-os/shared";
import { DatabaseService } from "../../db";
import { storeIntegrations, stores } from "../../db/schema";
import { CryptoService } from "../../common/crypto.service";
import { QueuesService } from "../../common/queues.service";
import { AuditService } from "../../common/audit.service";
import { CurrentTenant, TenantContext } from "../../common/decorators/current-tenant.decorator";
import { PublicRoute, RequirePermissions } from "../../common/decorators/permissions.decorator";
import { assertStoreAllowed, buildStoreScopeCondition } from "../../common/tenant-scope";
import { CommerceAdapterRegistry } from "./commerce-adapter.registry";

const ConnectIntegrationSchema = z.object({
  storeId: z.string().uuid().optional(),
  platform: z.enum(["native", "shopify", "woocommerce", "custom_headless"]),
  externalDomain: z.string().max(255).optional().default(""),
  credentials: z.record(z.string()).optional().default({}),
  settings: z.record(z.unknown()).optional().default({}),
});

@Controller("api/v1")
export class IntegrationsController {
  constructor(
    private readonly dbService: DatabaseService,
    private readonly crypto: CryptoService,
    private readonly queues: QueuesService,
    private readonly audit: AuditService,
    private readonly registry: CommerceAdapterRegistry,
  ) {}

  @Get("integrations/platforms")
  @RequirePermissions("integrations:read")
  listSupportedPlatforms() {
    return { success: true, platforms: this.registry.listSupported() };
  }

  @Get("integrations")
  @RequirePermissions("integrations:read")
  async listIntegrations(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const scope = buildStoreScopeCondition(
        storeIntegrations.workspaceId,
        storeIntegrations.storeId,
        tenant,
      );
      const rows = await tx.select().from(storeIntegrations).where(scope);

      return {
        success: true,
        integrations: rows.map((row) => {
          const decrypted = row.credentialsEncrypted
            ? this.crypto.decryptJson<Record<string, string>>(row.credentialsEncrypted)
            : {};
          return {
            id: row.id,
            storeId: row.storeId,
            platform: row.platform,
            status: row.status,
            externalDomain: row.externalDomain,
            settings: row.settings,
            lastSyncedAt: row.lastSyncedAt,
            lastError: row.lastError,
            credentialKeys: Object.keys(decrypted).map((k) => ({
              key: k,
              masked: this.crypto.maskSecret(decrypted[k]),
            })),
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
          };
        }),
      };
    });
  }

  @Post("integrations/connect")
  @RequirePermissions("integrations:manage")
  async connectIntegration(
    @CurrentTenant() tenant: TenantContext,
    @Body() rawBody: unknown,
  ) {
    const input = ConnectIntegrationSchema.parse(rawBody);
    const storeId = input.storeId || tenant.storeId;
    if (!storeId) {
      throw new BadRequestException("Select a store before connecting an integration.");
    }
    assertStoreAllowed(tenant, storeId);

    const adapter = this.registry.get(input.platform);

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [existing] = await tx
        .select()
        .from(storeIntegrations)
        .where(
          and(
            eq(storeIntegrations.workspaceId, tenant.workspaceId),
            eq(storeIntegrations.storeId, storeId),
            eq(storeIntegrations.platform, input.platform),
          ),
        )
        .limit(1);

      const previousCreds = existing?.credentialsEncrypted
        ? this.crypto.decryptJson<Record<string, string>>(existing.credentialsEncrypted)
        : {};
      const mergedCreds: Record<string, string> = { ...previousCreds };
      for (const [k, v] of Object.entries(input.credentials)) {
        if (v && v.trim()) mergedCreds[k] = v.trim();
      }

      const verify = await adapter.verifyConnection({
        workspaceId: tenant.workspaceId,
        storeId,
        integrationId: existing?.id || "pending",
        externalDomain: input.externalDomain || existing?.externalDomain,
        credentials: mergedCreds,
        settings: input.settings,
      });

      const encrypted = this.crypto.encryptJson(mergedCreds);

      let saved;
      if (existing) {
        [saved] = await tx
          .update(storeIntegrations)
          .set({
            externalDomain: input.externalDomain || existing.externalDomain,
            credentialsEncrypted: encrypted,
            settings: { ...(existing.settings || {}), ...input.settings },
            status: verify.ok ? "connected" : "error",
            lastError: verify.ok ? null : verify.error || "Verification failed",
          })
          .where(eq(storeIntegrations.id, existing.id))
          .returning();
      } else {
        [saved] = await tx
          .insert(storeIntegrations)
          .values({
            workspaceId: tenant.workspaceId,
            storeId,
            platform: input.platform,
            externalDomain: input.externalDomain || null,
            credentialsEncrypted: encrypted,
            settings: input.settings,
            status: verify.ok ? "connected" : "error",
            lastError: verify.ok ? null : verify.error || "Verification failed",
          })
          .returning();
      }

      await tx
        .update(stores)
        .set({ platformType: input.platform as CommercePlatformType })
        .where(and(eq(stores.id, storeId), eq(stores.workspaceId, tenant.workspaceId)));

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "integration.connected",
          entityType: "store_integration",
          entityId: saved.id,
          newValue: { platform: input.platform, status: saved.status, externalDomain: saved.externalDomain },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return {
        success: true,
        verified: verify.ok,
        shopName: verify.shopName,
        error: verify.error,
        integration: {
          id: saved.id,
          storeId: saved.storeId,
          platform: saved.platform,
          status: saved.status,
          externalDomain: saved.externalDomain,
        },
      };
    });
  }

  @Post("integrations/:id/sync")
  @RequirePermissions("integrations:manage")
  async triggerSync(
    @CurrentTenant() tenant: TenantContext,
    @Param("id") integrationId: string,
    @Body() body: { entities?: string[] } = {},
  ) {
    const integration = await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [row] = await tx
        .select()
        .from(storeIntegrations)
        .where(
          and(
            eq(storeIntegrations.id, integrationId),
            eq(storeIntegrations.workspaceId, tenant.workspaceId),
          ),
        )
        .limit(1);
      return row;
    });

    if (!integration) {
      throw new BadRequestException("Integration not found.");
    }
    assertStoreAllowed(tenant, integration.storeId);

    const entities = Array.isArray(body?.entities) && body.entities.length
      ? body.entities
      : ["products", "orders", "customers"];

    const job = await this.queues.safeEnqueue(this.queues.commerceSync, "manual-sync", {
      workspaceId: tenant.workspaceId,
      storeId: integration.storeId,
      integrationId: integration.id,
      platform: integration.platform,
      entities,
    });

    return { success: true, queued: Boolean(job), jobId: job?.id || null, entities };
  }

  @Delete("integrations/:id")
  @RequirePermissions("integrations:manage")
  async disconnectIntegration(
    @CurrentTenant() tenant: TenantContext,
    @Param("id") integrationId: string,
  ) {
    await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [existing] = await tx
        .select()
        .from(storeIntegrations)
        .where(
          and(
            eq(storeIntegrations.id, integrationId),
            eq(storeIntegrations.workspaceId, tenant.workspaceId),
          ),
        )
        .limit(1);
      if (!existing) return;
      assertStoreAllowed(tenant, existing.storeId);
      await tx
        .delete(storeIntegrations)
        .where(
          and(
            eq(storeIntegrations.id, integrationId),
            eq(storeIntegrations.workspaceId, tenant.workspaceId),
          ),
        );
    });
    return { success: true, disconnected: true };
  }

  /**
   * Unified incoming Commerce Webhook Gateway.
   * Verifies platform-specific HMAC signature against the store's encrypted webhookSecret,
   * normalizes into a CanonicalWebhookEvent, and enqueues asynchronously to BullMQ.
   */
  @Post("webhooks/commerce/:platform/:storeId")
  @PublicRoute()
  async receiveCommerceWebhook(
    @Param("platform") platform: string,
    @Param("storeId") storeId: string,
    @Headers() headers: Record<string, string | undefined>,
    @Body() payload: unknown,
    @Req() req: FastifyRequest & { rawBody?: Buffer },
  ) {
    const adapter = this.registry.get(platform);
    const integration = await this.dbService.withPlatformScope(async (tx) => {
      const [row] = await tx
        .select()
        .from(storeIntegrations)
        .where(
          and(
            eq(storeIntegrations.storeId, storeId),
            eq(storeIntegrations.platform, platform),
            eq(storeIntegrations.status, "connected"),
          ),
        )
        .limit(1);
      return row;
    });

    if (!integration) {
      throw new UnauthorizedException("Unknown or inactive store integration.");
    }

    const creds = this.crypto.decryptJson<Record<string, string>>(integration.credentialsEncrypted);
    const rawBuffer = req.rawBody || Buffer.from(JSON.stringify(payload || {}), "utf8");
    const secret = creds.webhookSecret || creds.apiSecret || "";

    if (!secret || !adapter.verifyWebhookSignature(rawBuffer, headers, secret)) {
      throw new UnauthorizedException("Invalid commerce webhook signature.");
    }

    const canonical = adapter.parseWebhookEvent(headers, payload);
    const job = await this.queues.safeEnqueue(
      this.queues.commerceSync,
      `webhook:${canonical.topic}`,
      {
        workspaceId: integration.workspaceId,
        storeId: integration.storeId,
        integrationId: integration.id,
        platform,
        event: canonical,
      },
      { jobId: `${storeId}:${canonical.idempotencyKey}` },
    );

    return {
      accepted: true,
      queued: Boolean(job),
      topic: canonical.topic,
      idempotencyKey: canonical.idempotencyKey,
    };
  }
}
