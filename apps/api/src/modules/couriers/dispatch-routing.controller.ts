import { randomBytes, randomUUID } from "node:crypto";
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Req,
} from "@nestjs/common";
import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import { FastifyRequest } from "fastify";
import { z } from "zod";
import { DatabaseService } from "../../db";
import {
  courierAccounts,
  courierRoutingRules,
  dispatchManifests,
  orderItems,
  orders,
  shipmentEvents,
} from "../../db/schema";
import { AuditService } from "../../common/audit.service";
import { RedisService } from "../../common/redis.service";
import { CurrentTenant, TenantContext } from "../../common/decorators/current-tenant.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { buildStoreScopeCondition } from "../../common/tenant-scope";
import { selectBestCourierForOrder } from "./smart-routing";

const RoutingConditionsSchema = z.object({
  cities: z.array(z.string().trim().min(1).max(80)).max(200).optional().default([]),
  paymentMethod: z.enum(["cod", "prepaid", "any"]).optional().default("any"),
  minCodMinor: z.number().int().min(0).nullable().optional(),
  maxCodMinor: z.number().int().min(0).nullable().optional(),
  minItems: z.number().int().min(1).nullable().optional(),
  maxItems: z.number().int().min(1).nullable().optional(),
});

const CreateRoutingRuleSchema = z.object({
  name: z.string().trim().min(2).max(120),
  priority: z.number().int().min(1).max(999).default(10),
  isActive: z.boolean().optional().default(true),
  targetCourierAccountId: z.string().uuid(),
  conditions: RoutingConditionsSchema.optional().default({}),
});

const UpdateRoutingRuleSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  priority: z.number().int().min(1).max(999).optional(),
  isActive: z.boolean().optional(),
  targetCourierAccountId: z.string().uuid().optional(),
  conditions: RoutingConditionsSchema.optional(),
});

const RecommendCourierSchema = z.object({
  orderId: z.string().uuid().optional(),
  city: z.string().trim().max(120).optional(),
  paymentMethod: z.string().trim().max(40).optional(),
  codAmountMinor: z.number().int().min(0).optional(),
  itemCount: z.number().int().min(1).optional(),
});

const ScanToPackSchema = z.object({
  orderRef: z.string().trim().min(1).max(120),
  scannedCode: z.string().trim().max(120).optional(),
  markReady: z.boolean().optional().default(false),
});

const CreateManifestSchema = z.object({
  courierAccountId: z.string().uuid().optional().nullable(),
  orderIds: z.array(z.string().uuid()).min(1).max(200),
  riderName: z.string().trim().max(120).optional().default(""),
  riderPhone: z.string().trim().max(40).optional().default(""),
  notes: z.string().trim().max(500).optional().default(""),
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function generateManifestNumber(): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const rand = randomBytes(2).toString("hex").toUpperCase();
  return `MAN-${datePart}-${rand}`;
}

@Controller("api/v1")
export class DispatchRoutingController {
  constructor(
    private readonly dbService: DatabaseService,
    private readonly audit: AuditService,
    private readonly redis: RedisService,
  ) {}

  @Get("shipping/routing-rules")
  @RequirePermissions("couriers:read")
  async listRoutingRules(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [rules, accounts] = await Promise.all([
        tx
          .select()
          .from(courierRoutingRules)
          .where(eq(courierRoutingRules.workspaceId, tenant.workspaceId))
          .orderBy(asc(courierRoutingRules.priority), desc(courierRoutingRules.createdAt)),
        tx
          .select({
            id: courierAccounts.id,
            name: courierAccounts.name,
            provider: courierAccounts.provider,
            status: courierAccounts.status,
            isDefault: courierAccounts.isDefault,
          })
          .from(courierAccounts)
          .where(eq(courierAccounts.workspaceId, tenant.workspaceId)),
      ]);

      const accMap = new Map(accounts.map((a) => [a.id, a]));
      return {
        rules: rules.map((rule) => ({
          ...rule,
          targetCourier: accMap.get(rule.targetCourierAccountId) || null,
        })),
      };
    });
  }

  @Post("shipping/routing-rules")
  @RequirePermissions("couriers:write")
  async createRoutingRule(
    @CurrentTenant() tenant: TenantContext,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const input = CreateRoutingRuleSchema.parse(body);

    const created = await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [carrier] = await tx
        .select({ id: courierAccounts.id, name: courierAccounts.name, provider: courierAccounts.provider })
        .from(courierAccounts)
        .where(
          and(
            eq(courierAccounts.workspaceId, tenant.workspaceId),
            eq(courierAccounts.id, input.targetCourierAccountId),
          ),
        )
        .limit(1);

      if (!carrier) {
        throw new BadRequestException("Target courier account not found in this workspace.");
      }

      const [row] = await tx
        .insert(courierRoutingRules)
        .values({
          workspaceId: tenant.workspaceId,
          name: input.name,
          priority: input.priority,
          isActive: input.isActive,
          targetCourierAccountId: carrier.id,
          conditions: input.conditions,
        })
        .returning();

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "shipping.routing_rule.created",
          entityType: "courier_routing_rule",
          entityId: row.id,
          newValue: { name: row.name, priority: row.priority, targetCourier: carrier.name },
          requestId: String(req.id || randomUUID()),
          ipAddress: req.ip,
        },
        tx,
      );

      return { ...row, targetCourier: carrier };
    });

    return { success: true, rule: created };
  }

  @Patch("shipping/routing-rules/:id")
  @RequirePermissions("couriers:write")
  async updateRoutingRule(
    @CurrentTenant() tenant: TenantContext,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    if (!UUID_RE.test(id)) {
      throw new BadRequestException("Invalid routing rule ID.");
    }
    const input = UpdateRoutingRuleSchema.parse(body);

    const updated = await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [existing] = await tx
        .select()
        .from(courierRoutingRules)
        .where(
          and(
            eq(courierRoutingRules.workspaceId, tenant.workspaceId),
            eq(courierRoutingRules.id, id),
          ),
        )
        .limit(1);

      if (!existing) {
        throw new NotFoundException("Routing rule not found.");
      }

      if (input.targetCourierAccountId) {
        const [carrier] = await tx
          .select({ id: courierAccounts.id })
          .from(courierAccounts)
          .where(
            and(
              eq(courierAccounts.workspaceId, tenant.workspaceId),
              eq(courierAccounts.id, input.targetCourierAccountId),
            ),
          )
          .limit(1);
        if (!carrier) {
          throw new BadRequestException("Target courier account not found in this workspace.");
        }
      }

      const [row] = await tx
        .update(courierRoutingRules)
        .set({
          name: input.name ?? existing.name,
          priority: input.priority ?? existing.priority,
          isActive: input.isActive ?? existing.isActive,
          targetCourierAccountId: input.targetCourierAccountId ?? existing.targetCourierAccountId,
          conditions: input.conditions ?? existing.conditions,
          updatedAt: new Date(),
        })
        .where(eq(courierRoutingRules.id, existing.id))
        .returning();

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "shipping.routing_rule.updated",
          entityType: "courier_routing_rule",
          entityId: row.id,
          previousValue: { name: existing.name, priority: existing.priority, isActive: existing.isActive },
          newValue: { name: row.name, priority: row.priority, isActive: row.isActive },
          requestId: String(req.id || randomUUID()),
          ipAddress: req.ip,
        },
        tx,
      );

      return row;
    });

    return { success: true, rule: updated };
  }

  @Delete("shipping/routing-rules/:id")
  @RequirePermissions("couriers:write")
  async deleteRoutingRule(
    @CurrentTenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() req: FastifyRequest,
  ) {
    if (!UUID_RE.test(id)) {
      throw new BadRequestException("Invalid routing rule ID.");
    }

    await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [deleted] = await tx
        .delete(courierRoutingRules)
        .where(
          and(
            eq(courierRoutingRules.workspaceId, tenant.workspaceId),
            eq(courierRoutingRules.id, id),
          ),
        )
        .returning();

      if (!deleted) {
        throw new NotFoundException("Routing rule not found.");
      }

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "shipping.routing_rule.deleted",
          entityType: "courier_routing_rule",
          entityId: deleted.id,
          previousValue: { name: deleted.name, priority: deleted.priority },
          requestId: String(req.id || randomUUID()),
          ipAddress: req.ip,
        },
        tx,
      );
    });

    return { success: true };
  }

  @Post("shipping/routing-rules/recommend")
  @RequirePermissions("couriers:read")
  async recommendCourier(
    @CurrentTenant() tenant: TenantContext,
    @Body() body: unknown,
  ) {
    const input = RecommendCourierSchema.parse(body);

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      let city = input.city || "";
      let paymentMethod = input.paymentMethod || "cod";
      let codAmountMinor = input.codAmountMinor ?? 0;
      let itemCount = input.itemCount ?? 1;

      if (input.orderId) {
        const scopeCond = buildStoreScopeCondition(orders.workspaceId, orders.storeId, tenant);
        const [order] = await tx
          .select()
          .from(orders)
          .where(
            and(
              eq(orders.workspaceId, tenant.workspaceId),
              eq(orders.id, input.orderId),
              scopeCond,
            ),
          )
          .limit(1);

        if (!order) {
          throw new NotFoundException("Order not found in current workspace scope.");
        }

        const items = await tx
          .select({ quantity: orderItems.quantity })
          .from(orderItems)
          .where(eq(orderItems.orderId, order.id));

        city = String(order.shippingSnapshot?.city || city);
        paymentMethod = order.paymentMethod || paymentMethod;
        codAmountMinor = Number(order.codDueMinor || order.totalMinor || 0);
        itemCount = Math.max(
          1,
          items.reduce((sum, item) => sum + Math.max(1, Number(item.quantity || 1)), 0),
        );
      }

      const [rules, accounts] = await Promise.all([
        tx
          .select()
          .from(courierRoutingRules)
          .where(eq(courierRoutingRules.workspaceId, tenant.workspaceId)),
        tx
          .select({
            id: courierAccounts.id,
            code: courierAccounts.code,
            name: courierAccounts.name,
            provider: courierAccounts.provider,
            status: courierAccounts.status,
            isDefault: courierAccounts.isDefault,
            settings: courierAccounts.settings,
          })
          .from(courierAccounts)
          .where(eq(courierAccounts.workspaceId, tenant.workspaceId)),
      ]);

      const recommendation = selectBestCourierForOrder(rules, accounts, {
        city,
        paymentMethod,
        codAmountMinor,
        itemCount,
      });

      if (recommendation.matchedRule) {
        await tx
          .update(courierRoutingRules)
          .set({
            matchedCount: sql`${courierRoutingRules.matchedCount} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(courierRoutingRules.id, recommendation.matchedRule.id));
      }

      return {
        ...recommendation,
        evaluatedContext: { city, paymentMethod, codAmountMinor, itemCount },
      };
    });
  }

  /**
   * Warehouse Scan-to-Pack Verification Desk:
   * Scans an Order # / Tracking # and optional item SKU/barcode, verifies against order_items,
   * and optionally transitions the order to `ready_to_ship`.
   */
  @Post("shipping/scan-pack")
  @RequirePermissions("orders:write")
  async scanToPack(
    @CurrentTenant() tenant: TenantContext,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const input = ScanToPackSchema.parse(body);
    const refClean = input.orderRef.trim();

    const result = await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const scopeCond = buildStoreScopeCondition(orders.workspaceId, orders.storeId, tenant);
      const refFilters = [
        sql`lower(${orders.orderNumber}) = lower(${refClean})`,
        sql`lower(coalesce(${orders.courierTrackingNumber}, '')) = lower(${refClean})`,
      ];
      if (UUID_RE.test(refClean)) {
        refFilters.push(eq(orders.id, refClean));
      }

      const [order] = await tx
        .select()
        .from(orders)
        .where(
          and(
            eq(orders.workspaceId, tenant.workspaceId),
            scopeCond,
            or(...refFilters),
          ),
        )
        .limit(1);

      if (!order) {
        throw new NotFoundException(`No order found matching "${refClean}".`);
      }

      const items = await tx
        .select()
        .from(orderItems)
        .where(eq(orderItems.orderId, order.id));

      const scannedClean = String(input.scannedCode || "").trim().toLowerCase();
      let matchedItemId: string | null = null;
      let scanMatched = !scannedClean;

      if (scannedClean) {
        if (
          order.orderNumber.toLowerCase() === scannedClean ||
          String(order.courierTrackingNumber || "").toLowerCase() === scannedClean
        ) {
          scanMatched = true;
        } else {
          const hit = items.find(
            (item) =>
              item.sku.trim().toLowerCase() === scannedClean ||
              item.title.trim().toLowerCase() === scannedClean ||
              item.id.toLowerCase() === scannedClean,
          );
          if (hit) {
            scanMatched = true;
            matchedItemId = hit.id;
          }
        }
      }

      let updatedStatus = order.orderStatus;
      let statusChanged = false;

      if (input.markReady) {
        if (["cancelled", "returned", "delivered"].includes(order.orderStatus)) {
          throw new BadRequestException(
            `Order ${order.orderNumber} is already "${order.orderStatus}" and cannot be marked Ready to Ship.`,
          );
        }
        updatedStatus = "ready_to_ship";
        statusChanged = order.orderStatus !== "ready_to_ship";

        await tx
          .update(orders)
          .set({
            orderStatus: "ready_to_ship",
            updatedAt: new Date(),
          })
          .where(eq(orders.id, order.id));

        await tx.insert(shipmentEvents).values({
          workspaceId: tenant.workspaceId,
          orderId: order.id,
          status: "packed",
          rawStatus: "Packed & Verified at Warehouse",
          location: "Warehouse Dispatch Desk",
          description: scannedClean
            ? `Scan-to-pack verified (${input.scannedCode}) and marked ready to ship.`
            : "Order verified at Warehouse Dispatch Desk and marked ready to ship.",
        });

        await this.audit.log(
          {
            workspaceId: tenant.workspaceId,
            storeId: order.storeId,
            actorId: tenant.userId,
            actorRole: tenant.roleSlug,
            action: "warehouse.scan_pack.verified",
            entityType: "order",
            entityId: order.id,
            previousValue: { orderStatus: order.orderStatus },
            newValue: { orderStatus: "ready_to_ship", scannedCode: input.scannedCode || null },
            requestId: String(req.id || randomUUID()),
            ipAddress: req.ip,
          },
          tx,
        );
      }

      return {
        order: {
          id: order.id,
          storeId: order.storeId,
          orderNumber: order.orderNumber,
          orderStatus: updatedStatus,
          fulfillmentStatus: order.fulfillmentStatus,
          paymentMethod: order.paymentMethod,
          totalMinor: order.totalMinor,
          codDueMinor: order.codDueMinor,
          currencyCode: order.currencyCode,
          courierProvider: order.courierProvider,
          courierTrackingNumber: order.courierTrackingNumber,
          shippingSnapshot: order.shippingSnapshot,
        },
        items: items.map((item) => ({
          id: item.id,
          title: item.title,
          sku: item.sku,
          variantLabel: item.variantLabel,
          quantity: item.quantity,
          matched: matchedItemId === item.id,
        })),
        scanMatched,
        matchedItemId,
        statusChanged,
      };
    });

    if (result.statusChanged) {
      await this.redis.publishTenantEvent({
        id: randomUUID(),
        type: "order.updated",
        workspaceId: tenant.workspaceId,
        storeId: result.order.storeId,
        payload: {
          orderId: result.order.id,
          orderNumber: result.order.orderNumber,
          orderStatus: result.order.orderStatus,
        },
        occurredAt: new Date().toISOString(),
      });
    }

    return { success: true, ...result };
  }

  @Get("shipping/manifests")
  @RequirePermissions("couriers:read")
  async listManifests(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const manifests = await tx
        .select()
        .from(dispatchManifests)
        .where(eq(dispatchManifests.workspaceId, tenant.workspaceId))
        .orderBy(desc(dispatchManifests.createdAt))
        .limit(50);

      return { manifests };
    });
  }

  @Post("shipping/manifests")
  @RequirePermissions("couriers:book")
  async createManifest(
    @CurrentTenant() tenant: TenantContext,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const input = CreateManifestSchema.parse(body);
    const uniqueOrderIds = [...new Set(input.orderIds)];

    const result = await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const scopeCond = buildStoreScopeCondition(orders.workspaceId, orders.storeId, tenant);
      const selectedOrders = await tx
        .select()
        .from(orders)
        .where(
          and(
            eq(orders.workspaceId, tenant.workspaceId),
            scopeCond,
            inArray(orders.id, uniqueOrderIds),
          ),
        );

      if (selectedOrders.length === 0) {
        throw new BadRequestException("No valid orders found in current workspace scope.");
      }

      let courierAccount: typeof courierAccounts.$inferSelect | null = null;
      const targetCourierId =
        input.courierAccountId ||
        selectedOrders.find((o) => Boolean(o.courierAccountId))?.courierAccountId ||
        null;

      if (targetCourierId) {
        const [acc] = await tx
          .select()
          .from(courierAccounts)
          .where(
            and(
              eq(courierAccounts.workspaceId, tenant.workspaceId),
              eq(courierAccounts.id, targetCourierId),
            ),
          )
          .limit(1);
        courierAccount = acc || null;
      }

      const trackingNumbers = selectedOrders
        .map((o) => String(o.courierTrackingNumber || "").trim())
        .filter(Boolean);

      const totalCodMinor = selectedOrders.reduce(
        (sum, o) => sum + Math.max(0, Number(o.codDueMinor || 0)),
        0,
      );

      const currencyCode = selectedOrders[0]?.currencyCode || "USD";
      const storeId = selectedOrders[0]?.storeId || null;
      const manifestNumber = generateManifestNumber();
      const courierName =
        courierAccount?.name ||
        selectedOrders[0]?.courierProvider?.toUpperCase() ||
        "Multi-Carrier Handover";
      const provider =
        courierAccount?.provider || selectedOrders[0]?.courierProvider || "manual";

      const [manifest] = await tx
        .insert(dispatchManifests)
        .values({
          workspaceId: tenant.workspaceId,
          storeId,
          manifestNumber,
          courierAccountId: courierAccount?.id || null,
          courierName,
          provider,
          orderIds: selectedOrders.map((o) => o.id),
          trackingNumbers,
          parcelsCount: selectedOrders.length,
          totalCodMinor,
          currencyCode,
          riderName: input.riderName,
          riderPhone: input.riderPhone,
          notes: input.notes,
          createdBy: tenant.userId,
        })
        .returning();

      // Record courier handover timeline event on each included order
      await tx.insert(shipmentEvents).values(
        selectedOrders.map((o) => ({
          workspaceId: tenant.workspaceId,
          orderId: o.id,
          status: "in_transit",
          rawStatus: "Handed Over to Courier Rider",
          location: "Warehouse Dispatch Handover",
          description: `Included in Load-Sheet ${manifestNumber}${
            input.riderName ? ` (Rider: ${input.riderName})` : ""
          }.`,
        })),
      );

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: storeId || undefined,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "shipping.manifest.created",
          entityType: "dispatch_manifest",
          entityId: manifest.id,
          newValue: {
            manifestNumber,
            courierName,
            parcelsCount: selectedOrders.length,
            totalCodMinor,
          },
          requestId: String(req.id || randomUUID()),
          ipAddress: req.ip,
        },
        tx,
      );

      return {
        manifest,
        orders: selectedOrders.map((o) => ({
          id: o.id,
          orderNumber: o.orderNumber,
          trackingNumber: o.courierTrackingNumber || "",
          courierProvider: o.courierProvider || provider,
          recipientName: o.shippingSnapshot?.fullName || "Customer",
          recipientPhone: o.shippingSnapshot?.phone || "",
          city: o.shippingSnapshot?.city || "",
          address: o.shippingSnapshot?.line1 || "",
          codDueMinor: o.codDueMinor,
          totalMinor: o.totalMinor,
          currencyCode: o.currencyCode,
          paymentMethod: o.paymentMethod,
        })),
      };
    });

    return { success: true, ...result };
  }
}
