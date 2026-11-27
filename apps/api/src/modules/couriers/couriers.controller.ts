import { randomUUID } from "node:crypto";
import {
  BadRequestException,
  NotFoundException,
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Req,
  UnauthorizedException,
} from "@nestjs/common";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { FastifyRequest } from "fastify";
import { z } from "zod";
import {
  COURIER_PROVIDER_TYPES,
  fromMinorUnits,
  isCancelledOrderStatus,
  normalizeCourierStatusText,
} from "@commerce-os/shared";
import { DatabaseService } from "../../db";
import {
  courierAccounts,
  inventoryLevels,
  inventoryLocations,
  inventoryMovements,
  orderFulfillmentItems,
  orderFulfillments,
  orderItems,
  orders,
  shipmentEvents,
} from "../../db/schema";
import { CryptoService } from "../../common/crypto.service";
import { QueuesService } from "../../common/queues.service";
import { AuditService } from "../../common/audit.service";
import { RedisService } from "../../common/redis.service";
import { CurrentTenant, TenantContext } from "../../common/decorators/current-tenant.decorator";
import { PublicRoute, RequirePermissions } from "../../common/decorators/permissions.decorator";
import { assertStoreAllowed, buildStoreScopeCondition } from "../../common/tenant-scope";
import { CourierAdapterRegistry } from "./courier-adapter.registry";

const SaveCourierAccountSchema = z.object({
  id: z.string().uuid().optional(),
  code: z.string().trim().min(2).max(50).optional(),
  name: z.string().trim().min(2).max(100),
  provider: z.enum(COURIER_PROVIDER_TYPES),
  status: z.enum(["active", "paused", "disconnected"]).default("active"),
  isDefault: z.boolean().optional().default(false),
  apiBaseUrl: z.string().max(400).optional().nullable(),
  merchantId: z.string().max(200).optional().nullable(),
  pickupAddressCode: z.string().max(200).optional().nullable(),
  credentials: z.record(z.string()).optional().default({}),
  settings: z.record(z.unknown()).optional().default({}),
  capabilities: z
    .object({
      booking: z.boolean().default(false),
      tracking: z.boolean().default(false),
      settlements: z.boolean().default(false),
      cities: z.boolean().default(false),
      webhooks: z.boolean().default(false),
    })
    .optional(),
});

@Controller("api/v1")
export class CouriersController {
  constructor(
    private readonly dbService: DatabaseService,
    private readonly crypto: CryptoService,
    private readonly queues: QueuesService,
    private readonly audit: AuditService,
    private readonly redis: RedisService,
    private readonly adapterRegistry: CourierAdapterRegistry,
  ) {}

  private toSafeAccount(row: typeof courierAccounts.$inferSelect) {
    const creds = row.credentialsEncrypted
      ? this.crypto.decryptJson<Record<string, string>>(row.credentialsEncrypted)
      : {};
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      provider: row.provider,
      status: row.status,
      isDefault: row.isDefault,
      apiBaseUrl: row.apiBaseUrl || "",
      merchantId: row.merchantId || "",
      pickupAddressCode: row.pickupAddressCode || "",
      settings: row.settings,
      capabilities: row.capabilities,
      lastSyncedAt: row.lastSyncedAt,
      lastError: row.lastError || "",
      credentialState: {
        apiToken: Boolean(creds.apiToken),
        apiKey: Boolean(creds.apiKey),
        apiSecret: Boolean(creds.apiSecret),
        webhookSecret: Boolean(creds.webhookSecret),
      },
      credentialPreview: {
        apiToken: this.crypto.maskSecret(creds.apiToken),
        apiKey: this.crypto.maskSecret(creds.apiKey),
      },
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private async resolveDefaultLocation(
    tx: Parameters<Parameters<DatabaseService["withTenant"]>[1]>[0],
    workspaceId: string,
    storeId: string,
  ) {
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

  /**
   * Atomically deducts `on_hand` and releases `reserved` for the specified fulfilled item quantities,
   * recording an `inventory_movements` ledger entry and updating `order_items.qty_fulfilled` / `qty_reserved`.
   */
  private async fulfillOrderStockInTx(
    tx: Parameters<Parameters<DatabaseService["withTenant"]>[1]>[0],
    workspaceId: string,
    actorId: string | null,
    order: typeof orders.$inferSelect,
    itemsToFulfill: Array<{ item: typeof orderItems.$inferSelect; fulfillQty: number }>,
  ) {
    const valid = itemsToFulfill
      .filter((entry) => entry.fulfillQty > 0)
      .sort((a, b) => String(a.item.variantId || "").localeCompare(String(b.item.variantId || "")));
    if (!valid.length) return;

    const loc = await this.resolveDefaultLocation(tx, workspaceId, order.storeId);

    for (const { item, fulfillQty } of valid) {
      const nextFulfilled = Math.min(item.quantity, item.qtyFulfilled + fulfillQty);
      const actualDelta = Math.max(0, nextFulfilled - item.qtyFulfilled);
      if (actualDelta <= 0) continue;

      let releasedFromItem = Math.min(item.qtyReserved, actualDelta);

      if (item.variantId) {
        const locked = await tx.execute(
          sql`SELECT id, on_hand, reserved FROM inventory_levels WHERE variant_id = ${item.variantId} AND location_id = ${loc.id} FOR UPDATE`,
        );
        const lv = locked[0] as { id: string; on_hand: number; reserved: number } | undefined;
        if (lv) {
          const beforeOnHand = Number(lv.on_hand);
          const afterOnHand = Math.max(0, beforeOnHand - actualDelta);
          const releaseReserved = Math.min(Number(lv.reserved), item.qtyReserved, actualDelta);
          const afterReserved = Math.max(0, Number(lv.reserved) - releaseReserved);
          releasedFromItem = releaseReserved;

          await tx
            .update(inventoryLevels)
            .set({ onHand: afterOnHand, reserved: afterReserved, updatedAt: new Date() })
            .where(eq(inventoryLevels.id, lv.id));

          await tx.insert(inventoryMovements).values({
            workspaceId,
            storeId: order.storeId,
            productId: item.productId,
            variantId: item.variantId,
            locationId: loc.id,
            quantityChange: -actualDelta,
            stockBefore: beforeOnHand,
            stockAfter: afterOnHand,
            reason: `Fulfilled Order ${order.orderNumber}`,
            referenceType: "order_fulfillment",
            referenceId: order.id,
            actorId,
          });
        }
      }

      await tx
        .update(orderItems)
        .set({
          qtyFulfilled: nextFulfilled,
          qtyReserved: Math.max(0, item.qtyReserved - releasedFromItem),
        })
        .where(eq(orderItems.id, item.id));
    }
  }

  @Get("couriers")
  @RequirePermissions("couriers:read")
  async listCouriers(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const rows = await tx
        .select()
        .from(courierAccounts)
        .where(eq(courierAccounts.workspaceId, tenant.workspaceId));
      return {
        success: true,
        setupAvailable: true,
        adapters: this.adapterRegistry.listAvailable(),
        couriers: rows.map((r) => this.toSafeAccount(r)),
      };
    });
  }

  @Post("couriers")
  @RequirePermissions("couriers:write")
  async saveCourier(@CurrentTenant() tenant: TenantContext, @Body() rawBody: unknown) {
    return this.handleSaveCourier(tenant, rawBody);
  }

  @Patch("couriers")
  @RequirePermissions("couriers:write")
  async patchCourier(@CurrentTenant() tenant: TenantContext, @Body() rawBody: unknown) {
    return this.handleSaveCourier(tenant, rawBody);
  }

  @Patch("couriers/:id")
  @RequirePermissions("couriers:write")
  async patchCourierById(
    @CurrentTenant() tenant: TenantContext,
    @Param("id") id: string,
    @Body() rawBody: Record<string, unknown>,
  ) {
    return this.handleSaveCourier(tenant, { ...rawBody, id });
  }

  private async handleSaveCourier(tenant: TenantContext, rawBody: unknown) {
    const rawObj = (rawBody && typeof rawBody === "object" ? rawBody : {}) as Record<string, unknown>;
    const normalizedInput =
      "courier" in rawObj && rawObj.courier && typeof rawObj.courier === "object"
        ? (rawObj.courier as Record<string, unknown>)
        : rawObj;
    const input = SaveCourierAccountSchema.parse(normalizedInput);
    const code = (input.code || input.name)
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48);

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const existing = input.id
        ? (
            await tx
              .select()
              .from(courierAccounts)
              .where(
                and(
                  eq(courierAccounts.id, input.id),
                  eq(courierAccounts.workspaceId, tenant.workspaceId),
                ),
              )
              .limit(1)
          )[0]
        : (
            await tx
              .select()
              .from(courierAccounts)
              .where(
                and(
                  eq(courierAccounts.code, code),
                  eq(courierAccounts.workspaceId, tenant.workspaceId),
                ),
              )
              .limit(1)
          )[0];

      const prevCreds = existing?.credentialsEncrypted
        ? this.crypto.decryptJson<Record<string, string>>(existing.credentialsEncrypted)
        : {};
      const nextCreds = { ...prevCreds };
      for (const [k, v] of Object.entries(input.credentials)) {
        if (v && v.trim()) nextCreds[k] = v.trim();
      }
      const credentialsEncrypted = this.crypto.encryptJson(nextCreds);

      if (input.isDefault) {
        await tx
          .update(courierAccounts)
          .set({ isDefault: false })
          .where(eq(courierAccounts.workspaceId, tenant.workspaceId));
      }

      let saved;
      if (existing) {
        [saved] = await tx
          .update(courierAccounts)
          .set({
            name: input.name,
            provider: input.provider,
            status: input.status,
            isDefault: input.isDefault,
            apiBaseUrl: input.apiBaseUrl ?? existing.apiBaseUrl,
            merchantId: input.merchantId ?? existing.merchantId,
            pickupAddressCode: input.pickupAddressCode ?? existing.pickupAddressCode,
            credentialsEncrypted,
            settings: { ...(existing.settings || {}), ...input.settings },
            capabilities: input.capabilities ?? existing.capabilities,
            lastError: null,
            updatedAt: new Date(),
          })
          .where(eq(courierAccounts.id, existing.id))
          .returning();
      } else {
        [saved] = await tx
          .insert(courierAccounts)
          .values({
            workspaceId: tenant.workspaceId,
            code,
            name: input.name,
            provider: input.provider,
            status: input.status,
            isDefault: input.isDefault,
            apiBaseUrl: input.apiBaseUrl || null,
            merchantId: input.merchantId || null,
            pickupAddressCode: input.pickupAddressCode || null,
            credentialsEncrypted,
            settings: input.settings,
            capabilities: input.capabilities || (() => {
              try {
                return this.adapterRegistry.get(input.provider).capabilities;
              } catch {
                return {
                  booking: input.provider === "manual",
                  tracking: false,
                  settlements: false,
                  cities: false,
                  webhooks: false,
                };
              }
            })(),
          })
          .returning();
      }

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "courier_account.saved",
          entityType: "courier_account",
          entityId: saved.id,
          newValue: { code: saved.code, provider: saved.provider, status: saved.status },
          requestId: tenant.requestId,
        },
        tx,
      );

      return { success: true, courier: this.toSafeAccount(saved) };
    });
  }

  private pickRecommendedCarrier(
    order: typeof orders.$inferSelect,
    accounts: (typeof courierAccounts.$inferSelect)[],
  ) {
    const active = accounts.filter((a) => a.status === "active");
    if (active.length === 0) return null;

    const pm = String(order.paymentMethod || "").toLowerCase();
    const isCod = pm.includes("cod") || pm.includes("cash") || Number(order.codDueMinor || 0) > 0;
    const cityLower = String(order.shippingSnapshot?.city || "").trim().toLowerCase();

    const scored = active
      .map((a) => {
        const s = (a.settings || {}) as Record<string, unknown>;
        const codOk = s.codEnabled !== false;
        const prepaidOk = s.prepaidEnabled !== false;
        if (isCod && !codOk) return null;
        if (!isCod && !prepaidOk) return null;

        const covered = Array.isArray(s.coveredCities)
          ? s.coveredCities.map((c) => String(c).trim().toLowerCase()).filter(Boolean)
          : [];
        const hasSpecificCities = covered.length > 0 && !covered.includes("all");
        const cityMatched = cityLower ? covered.includes(cityLower) : false;
        if (hasSpecificCities && cityLower && !cityMatched) return null;

        const priority = Number(s.priority ?? 0);
        const estimatedCostPkr = Number(s.estimatedCostPkr ?? 999999);
        return { account: a, cityMatched, priority, estimatedCostPkr };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));

    const candidates =
      scored.length > 0
        ? scored
        : active.map((a) => {
            const s = (a.settings || {}) as Record<string, unknown>;
            return {
              account: a,
              cityMatched: false,
              priority: Number(s.priority ?? 0),
              estimatedCostPkr: Number(s.estimatedCostPkr ?? 999999),
            };
          });

    candidates.sort((a, b) => {
      if (a.cityMatched !== b.cityMatched) return a.cityMatched ? -1 : 1;
      if (b.priority !== a.priority) return b.priority - a.priority;
      if (a.estimatedCostPkr !== b.estimatedCostPkr) return a.estimatedCostPkr - b.estimatedCostPkr;
      if (a.account.isDefault !== b.account.isDefault) return a.account.isDefault ? -1 : 1;
      return 0;
    });

    const winner = candidates[0];
    if (!winner) return null;
    return {
      id: winner.account.id,
      name: winner.account.name,
      provider: winner.account.provider,
      estimatedCostPkr: winner.estimatedCostPkr < 999999 ? winner.estimatedCostPkr : null,
      reason: winner.cityMatched
        ? `City match (${order.shippingSnapshot?.city || ""})`
        : winner.account.isDefault
          ? "Default active carrier"
          : "Lowest cost / highest priority",
    };
  }

  private async fetchOperationsPayload(
    tx: Parameters<Parameters<DatabaseService["withTenant"]>[1]>[0],
    tenant: TenantContext,
  ) {
    const orderScope = buildStoreScopeCondition(orders.workspaceId, orders.storeId, tenant);
    const [accounts, orderRows] = await Promise.all([
      tx.select().from(courierAccounts).where(eq(courierAccounts.workspaceId, tenant.workspaceId)),
      tx.select().from(orders).where(orderScope).orderBy(desc(orders.createdAt)).limit(300),
    ]);
    const orderIds = orderRows.map((o) => o.id);
    const [fulfillmentRows, eventRows, itemRows] =
      orderIds.length > 0
        ? await Promise.all([
            tx
              .select()
              .from(orderFulfillments)
              .where(and(eq(orderFulfillments.workspaceId, tenant.workspaceId), inArray(orderFulfillments.orderId, orderIds)))
              .orderBy(desc(orderFulfillments.bookedAt)),
            tx
              .select()
              .from(shipmentEvents)
              .where(and(eq(shipmentEvents.workspaceId, tenant.workspaceId), inArray(shipmentEvents.orderId, orderIds)))
              .orderBy(desc(shipmentEvents.occurredAt)),
            tx.select().from(orderItems).where(inArray(orderItems.orderId, orderIds)),
          ])
        : [[], [], []];

    const fulfillmentsByOrder = new Map<string, typeof fulfillmentRows>();
    for (const f of fulfillmentRows) {
      if (!fulfillmentsByOrder.has(f.orderId)) fulfillmentsByOrder.set(f.orderId, []);
      fulfillmentsByOrder.get(f.orderId)!.push(f);
    }

    const eventsByOrder = new Map<string, typeof eventRows>();
    for (const ev of eventRows) {
      if (!eventsByOrder.has(ev.orderId)) eventsByOrder.set(ev.orderId, []);
      eventsByOrder.get(ev.orderId)!.push(ev);
    }

    const itemsByOrder = new Map<string, typeof itemRows>();
    for (const it of itemRows) {
      if (!itemsByOrder.has(it.orderId)) itemsByOrder.set(it.orderId, []);
      itemsByOrder.get(it.orderId)!.push(it);
    }

    const accMap = new Map(accounts.map((a) => [a.id, a]));
    const now = Date.now();
    const activeTracked = new Set(["booked", "picked_up", "in_transit", "out_for_delivery", "attempted", "on_hold"]);
    const ndrStatuses = new Set(["attempted", "on_hold", "failed"]);
    const awaitingStatuses = new Set(["confirmed", "processing", "packed", "pending_confirmation"]);

    const shipments = orderRows
      .filter((o) => o.courierTrackingNumber || o.courierAccountId)
      .map((o) => {
        const acc = o.courierAccountId ? accMap.get(o.courierAccountId) : undefined;
        const cur = o.currencyCode || tenant.storeCurrency || "USD";
        const refMs = (o.courierLastSyncedAt || o.createdAt).getTime();
        const isDelayed = activeTracked.has(o.courierNormalizedStatus) && now - refMs > 5 * 86400000;
        const isNdr = ndrStatuses.has(o.courierNormalizedStatus) || isDelayed;
        return {
          id: o.id,
          order_number: o.orderNumber,
          order_status: o.orderStatus,
          fulfillment_status: o.fulfillmentStatus,
          shipping_full_name: o.shippingSnapshot?.fullName || "",
          shipping_phone: o.shippingSnapshot?.phone || "",
          shipping_address: o.shippingSnapshot?.line1 || "",
          shipping_city: o.shippingSnapshot?.city || "",
          currency_code: cur,
          cod_amount: fromMinorUnits(o.codDueMinor, cur),
          total_amount: fromMinorUnits(o.totalMinor, cur),
          courier_tracking_number: o.courierTrackingNumber || "",
          courier_raw_status: o.courierRawStatus || o.orderStatus,
          courier_normalized_status: o.courierNormalizedStatus,
          provider: acc?.provider || o.courierProvider || "manual",
          courierName: acc?.name || o.courierProvider || "Manual",
          isDelayed,
          isNdr,
          lastSyncedAt: o.courierLastSyncedAt,
          syncError: o.courierSyncError || "",
          created_at: o.createdAt,
          fulfillments: fulfillmentsByOrder.get(o.id) || [],
          events: eventsByOrder.get(o.id) || [],
          items: (itemsByOrder.get(o.id) || []).map((li) => ({
            id: li.id,
            title: li.title,
            sku: li.sku,
            quantity: li.quantity,
            qtyFulfilled: li.qtyFulfilled,
          })),
        };
      });

    const awaitingBooking = orderRows
      .filter((o) => !o.archivedAt && !o.courierTrackingNumber && awaitingStatuses.has(o.orderStatus))
      .map((o) => {
        const cur = o.currencyCode || tenant.storeCurrency || "USD";
        const oItems = itemsByOrder.get(o.id) || [];
        return {
          id: o.id,
          order_number: o.orderNumber,
          order_status: o.orderStatus,
          cod_confirmation_status: o.codConfirmationStatus,
          shipping_full_name: o.shippingSnapshot?.fullName || "",
          shipping_phone: o.shippingSnapshot?.phone || "",
          shipping_address: o.shippingSnapshot?.line1 || "",
          shipping_city: o.shippingSnapshot?.city || "",
          payment_method: o.paymentMethod,
          currency_code: cur,
          cod_amount: fromMinorUnits(o.codDueMinor, cur),
          total_amount: fromMinorUnits(o.totalMinor, cur),
          created_at: o.createdAt,
          recommendedCarrier: this.pickRecommendedCarrier(o, accounts),
          items: oItems.map((li) => ({
            id: li.id,
            title: li.title,
            sku: li.sku,
            quantity: li.quantity,
            qtyFulfilled: li.qtyFulfilled,
            remainingQty: Math.max(0, li.quantity - li.qtyFulfilled),
          })),
        };
      });

    return {
      couriers: accounts.map((a) => this.toSafeAccount(a)),
      shipments,
      awaitingBooking,
    };
  }

  @Get("couriers/operations")
  @RequirePermissions("couriers:read")
  async getCourierOperations(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const payload = await this.fetchOperationsPayload(tx, tenant);
      return { success: true, ...payload };
    });
  }

  @Post("couriers/shipments/:orderId/resolve")
  @RequirePermissions("couriers:book")
  async resolveShipmentException(
    @CurrentTenant() tenant: TenantContext,
    @Param("orderId") orderId: string,
    @Body() rawBody: unknown,
  ) {
    const parsed = z
      .object({
        action: z.enum(["reattempt", "update_address", "mark_delivered", "initiate_rto"]),
        note: z.string().trim().max(500).optional().default(""),
        newAddress: z.string().trim().max(300).optional(),
        newCity: z.string().trim().max(120).optional(),
        newPhone: z.string().trim().max(40).optional(),
      })
      .safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || "Invalid shipment resolution payload.");
    }
    const input = parsed.data;

    const result = await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [order] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!order) throw new NotFoundException("Order shipment not found.");
      assertStoreAllowed(tenant, order.storeId);

      const now = new Date();
      let nextCourierStatus = order.courierNormalizedStatus;
      let nextRawStatus = order.courierRawStatus || order.orderStatus;
      let nextOrderStatus = order.orderStatus;
      let nextShippingSnapshot = order.shippingSnapshot;
      let description = input.note || "";
      const wasDelivered = order.orderStatus === "delivered" || order.courierNormalizedStatus === "delivered";

      let cogsPatch: Partial<typeof orders.$inferInsert> = {};
      if (input.action === "reattempt") {
        nextCourierStatus = "out_for_delivery";
        nextRawStatus = "Reattempt Requested";
        description = description || "Scheduled courier delivery reattempt";
      } else if (input.action === "update_address") {
        nextCourierStatus = "out_for_delivery";
        nextRawStatus = "Address Updated - Reattempt";
        nextShippingSnapshot = {
          ...(order.shippingSnapshot || { fullName: "Customer", line1: "", city: "" }),
          ...(input.newAddress ? { line1: input.newAddress } : {}),
          ...(input.newCity ? { city: input.newCity } : {}),
          ...(input.newPhone ? { phone: input.newPhone } : {}),
        };
        description = description || `Updated delivery address (${nextShippingSnapshot.city || ""} ${nextShippingSnapshot.line1 || ""})`;
      } else if (input.action === "mark_delivered") {
        if (isCancelledOrderStatus(order.orderStatus)) {
          throw new BadRequestException("Cannot mark a cancelled order as delivered.");
        }
        nextCourierStatus = "delivered";
        nextRawStatus = "Delivered";
        nextOrderStatus = "delivered";
        description = description || "Marked delivered from Shipping Hub";

        const lines = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id));
        await this.fulfillOrderStockInTx(
          tx,
          tenant.workspaceId,
          tenant.userId,
          order,
          lines.map((li) => ({ item: li, fulfillQty: Math.max(0, li.quantity - li.qtyFulfilled) })),
        );
        if (order.cogsSnapshotMinor === null || order.cogsSnapshotMinor === undefined) {
          cogsPatch = {
            cogsSnapshotMinor: lines.reduce((s, li) => s + li.unitCostMinor * li.quantity, 0),
            cogsSnapshotAt: now,
          };
        }
      } else if (input.action === "initiate_rto") {
        nextCourierStatus = "returned";
        nextRawStatus = "RTO Initiated";
        nextOrderStatus = "rto";
        description = description || "RTO initiated by operations";
      }

      const [updated] = await tx
        .update(orders)
        .set({
          version: order.version + 1,
          courierNormalizedStatus: nextCourierStatus,
          courierRawStatus: nextRawStatus,
          orderStatus: nextOrderStatus,
          shippingSnapshot: nextShippingSnapshot,
          ...(input.action === "mark_delivered"
            ? { deliveredAt: order.deliveredAt || now, fulfillmentStatus: "fulfilled", ...cogsPatch }
            : {}),
          ...(input.action === "initiate_rto" ? { returnedAt: order.returnedAt || now } : {}),
          courierLastSyncedAt: now,
          updatedAt: now,
        })
        .where(eq(orders.id, order.id))
        .returning();

      const [latestFulfillment] = await tx
        .select()
        .from(orderFulfillments)
        .where(eq(orderFulfillments.orderId, order.id))
        .orderBy(desc(orderFulfillments.bookedAt))
        .limit(1);

      if (latestFulfillment) {
        await tx
          .update(orderFulfillments)
          .set({ rawStatus: nextRawStatus, normalizedStatus: nextCourierStatus, updatedAt: now })
          .where(eq(orderFulfillments.id, latestFulfillment.id));
      }

      await tx.insert(shipmentEvents).values({
        workspaceId: tenant.workspaceId,
        fulfillmentId: latestFulfillment?.id || null,
        orderId: order.id,
        status: nextCourierStatus,
        rawStatus: nextRawStatus,
        location: nextShippingSnapshot?.city || "",
        description,
        occurredAt: now,
      });

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: order.storeId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "shipment.resolved",
          entityType: "order",
          entityId: order.id,
          newValue: { resolutionAction: input.action, nextCourierStatus, nextOrderStatus },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return {
        success: true,
        order: updated,
        status: nextCourierStatus,
        _meta: {
          orderNumber: order.orderNumber,
          storeId: order.storeId,
          rawStatus: nextRawStatus,
          wasDelivered,
          markedDelivered: input.action === "mark_delivered",
        },
      };
    });

    await this.redis.publishTenantEvent({
      id: tenant.requestId || randomUUID(),
      workspaceId: tenant.workspaceId,
      storeId: result._meta.storeId,
      type: "courier.synced",
      payload: {
        orderId,
        orderNumber: result._meta.orderNumber,
        status: result._meta.rawStatus,
        normalized: result.status,
      },
      occurredAt: new Date().toISOString(),
    });
    await this.redis.publishTenantEvent({
      id: randomUUID(),
      workspaceId: tenant.workspaceId,
      storeId: result._meta.storeId,
      type: "order.updated",
      payload: { orderId, status: result.order.orderStatus },
      occurredAt: new Date().toISOString(),
    });

    if (result._meta.markedDelivered) {
      await this.redis.publishTenantEvent({
        id: randomUUID(),
        workspaceId: tenant.workspaceId,
        storeId: result._meta.storeId,
        type: "inventory.updated",
        payload: { orderId, reason: "shipment_delivered" },
        occurredAt: new Date().toISOString(),
      });
      if (!result._meta.wasDelivered) {
        await this.queues.safeEnqueue(
          this.queues.outboundWebhooks,
          "order.delivered",
          {
            workspaceId: tenant.workspaceId,
            hookName: "onOrderDelivered",
            eventId: `ord-delivered-${orderId}`,
            payload: {
              orderId,
              orderNumber: result._meta.orderNumber,
              status: result._meta.rawStatus,
            },
          },
          { jobId: `ord-delivered-${orderId}` },
        );
      }
    }

    return { success: true, order: result.order, status: result.status };
  }

  /**
   * Handles live single/bulk shipment tracking syncs from CourierOperationsPanel (fixes BUG-07 & P4-01/P4-04).
   * External courier HTTP calls run outside database transactions.
   */
  @Post("couriers/operations")
  @RequirePermissions("couriers:book")
  async postCourierOperations(
    @CurrentTenant() tenant: TenantContext,
    @Body() body: { action?: string; orderId?: string; trackingNumber?: string },
  ) {
    const { accounts, targetOrders } = await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const accRows = await tx
        .select()
        .from(courierAccounts)
        .where(and(eq(courierAccounts.workspaceId, tenant.workspaceId), eq(courierAccounts.status, "active")));

      const orderScope = buildStoreScopeCondition(orders.workspaceId, orders.storeId, tenant);
      const ordRows = body.orderId
        ? await tx
            .select()
            .from(orders)
            .where(and(orderScope, eq(orders.id, body.orderId)))
            .limit(1)
        : await tx.select().from(orders).where(orderScope).orderBy(desc(orders.createdAt)).limit(100);

      return { accounts: accRows, targetOrders: ordRows };
    });

    const accMap = new Map(accounts.map((a) => [a.id, a]));
    const trackResults: Array<{
      order: typeof orders.$inferSelect;
      track?: Awaited<ReturnType<ReturnType<CourierAdapterRegistry["get"]>["trackShipment"]>>;
      error?: string;
    }> = [];

    for (const order of targetOrders) {
      if (!order.courierTrackingNumber) continue;
      if (order.courierNormalizedStatus === "delivered" || order.courierNormalizedStatus === "returned") {
        if (!body.orderId) continue;
      }
      const acc =
        (order.courierAccountId ? accMap.get(order.courierAccountId) : undefined) ||
        accounts.find((a) => a.provider === order.courierProvider);
      if (!acc) continue;

      const adapter = this.adapterRegistry.get(acc.provider);
      try {
        const creds = acc.credentialsEncrypted
          ? this.crypto.decryptJson<Record<string, string>>(acc.credentialsEncrypted)
          : {};
        const track = await adapter.trackShipment(
          {
            workspaceId: tenant.workspaceId,
            courierAccountId: acc.id,
            provider: acc.provider as (typeof COURIER_PROVIDER_TYPES)[number],
            apiBaseUrl: acc.apiBaseUrl,
            merchantId: acc.merchantId,
            pickupAddressCode: acc.pickupAddressCode,
            credentials: creds,
            settings: acc.settings,
          },
          order.courierTrackingNumber,
        );
        trackResults.push({ order, track });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Courier sync failed";
        trackResults.push({ order, error: message });
      }
    }

    const opResult = await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      let synced = 0;
      const failed: Array<{ orderId: string; orderNumber: string; error: string }> = [];
      const emittedEvents: Array<{
        orderId: string;
        storeId: string;
        orderNumber: string;
        rawStatus: string;
        normalizedStatus: string;
        statusChanged: boolean;
        newlyDelivered: boolean;
        stockDeducted: boolean;
      }> = [];

      for (const item of trackResults) {
        const { order, track, error } = item;
        if (error || !track) {
          const msg = error || "Courier sync failed";
          await tx
            .update(orders)
            .set({ courierSyncError: msg, courierLastSyncedAt: new Date() })
            .where(eq(orders.id, order.id));
          failed.push({ orderId: order.id, orderNumber: order.orderNumber, error: msg });
          continue;
        }

        const now = new Date();
        const statusChanged =
          track.rawStatus !== order.courierRawStatus || track.normalizedStatus !== order.courierNormalizedStatus;
        const cancelled = isCancelledOrderStatus(order.orderStatus);
        const wasDelivered = order.orderStatus === "delivered" || order.courierNormalizedStatus === "delivered";
        let stockDeducted = false;

        const patch: Partial<typeof orders.$inferInsert> = {
          courierRawStatus: track.rawStatus,
          courierNormalizedStatus: track.normalizedStatus,
          courierLastSyncedAt: now,
          courierSyncError: null,
          updatedAt: now,
        };

        if (track.normalizedStatus === "delivered" && !cancelled) {
          patch.orderStatus = "delivered";
          patch.fulfillmentStatus = "fulfilled";
          if (!order.deliveredAt) {
            patch.deliveredAt = now;
          }
          const lines = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id));
          const unfulfilled = lines
            .map((li) => ({ item: li, fulfillQty: Math.max(0, li.quantity - li.qtyFulfilled) }))
            .filter((entry) => entry.fulfillQty > 0);
          if (unfulfilled.length > 0) {
            await this.fulfillOrderStockInTx(tx, tenant.workspaceId, tenant.userId, order, unfulfilled);
            stockDeducted = true;
          }
          if (order.cogsSnapshotMinor === null || order.cogsSnapshotMinor === undefined) {
            patch.cogsSnapshotMinor = lines.reduce((s, li) => s + li.unitCostMinor * li.quantity, 0);
            patch.cogsSnapshotAt = now;
          }
        } else if (track.normalizedStatus === "returned" && !cancelled && !order.returnedAt) {
          patch.orderStatus = "returned";
          patch.returnedAt = now;
        }

        await tx.update(orders).set(patch).where(eq(orders.id, order.id));
        const updatedFulfillments = await tx
          .update(orderFulfillments)
          .set({
            rawStatus: track.rawStatus,
            normalizedStatus: track.normalizedStatus,
            rawResponse: track.rawResponse,
            updatedAt: now,
          })
          .where(
            and(
              eq(orderFulfillments.orderId, order.id),
              eq(orderFulfillments.trackingNumber, order.courierTrackingNumber!),
            ),
          )
          .returning({ id: orderFulfillments.id });

        if (statusChanged) {
          await tx.insert(shipmentEvents).values({
            workspaceId: tenant.workspaceId,
            fulfillmentId: updatedFulfillments[0]?.id || null,
            orderId: order.id,
            status: track.normalizedStatus,
            rawStatus: track.rawStatus,
            location: order.shippingSnapshot?.city || "",
            description: `Courier tracking updated to ${track.rawStatus}`,
            occurredAt: now,
          });
        }
        emittedEvents.push({
          orderId: order.id,
          storeId: order.storeId,
          orderNumber: order.orderNumber,
          rawStatus: track.rawStatus,
          normalizedStatus: track.normalizedStatus,
          statusChanged,
          newlyDelivered: track.normalizedStatus === "delivered" && !cancelled && !wasDelivered,
          stockDeducted,
        });
        synced += 1;
      }

      const payload = await this.fetchOperationsPayload(tx, tenant);
      return { response: { success: true, synced, failed, ...payload }, emittedEvents };
    });

    for (const evt of opResult.emittedEvents) {
      await this.redis.publishTenantEvent({
        id: randomUUID(),
        workspaceId: tenant.workspaceId,
        storeId: evt.storeId,
        type: "courier.synced",
        payload: {
          orderId: evt.orderId,
          orderNumber: evt.orderNumber,
          status: evt.rawStatus,
          normalized: evt.normalizedStatus,
          statusChanged: evt.statusChanged,
        },
        occurredAt: new Date().toISOString(),
      });
      if (evt.stockDeducted) {
        await this.redis.publishTenantEvent({
          id: randomUUID(),
          workspaceId: tenant.workspaceId,
          storeId: evt.storeId,
          type: "inventory.updated",
          payload: { orderId: evt.orderId, reason: "courier_delivered" },
          occurredAt: new Date().toISOString(),
        });
      }
      if (evt.newlyDelivered) {
        await this.queues.safeEnqueue(
          this.queues.outboundWebhooks,
          "order.delivered",
          {
            workspaceId: tenant.workspaceId,
            hookName: "onOrderDelivered",
            eventId: `ord-delivered-${evt.orderId}`,
            payload: {
              orderId: evt.orderId,
              orderNumber: evt.orderNumber,
              status: evt.rawStatus,
            },
          },
          { jobId: `ord-delivered-${evt.orderId}` },
        );
      }
    }

    return opResult.response;
  }

  @Post("couriers/sync")
  @RequirePermissions("couriers:book")
  async enqueueCourierSync(
    @CurrentTenant() tenant: TenantContext,
    @Body() body: { orderId?: string },
  ) {
    if (body.orderId) {
      const result = await this.postCourierOperations(tenant, {
        action: "sync_shipment",
        orderId: body.orderId,
      });
      const updated = result.shipments.find((s) => s.id === body.orderId);
      return {
        success: true,
        updatedCount: result.synced,
        rawStatus: updated?.courier_raw_status || null,
        normalizedStatus: updated?.courier_normalized_status || null,
        failed: result.failed,
      };
    }

    const job = await this.queues.safeEnqueue(this.queues.courierSync, "sync-shipments", {
      workspaceId: tenant.workspaceId,
      orderId: null,
    });
    if (!job) {
      // Redis offline -> perform immediate live sync fallback
      const live = await this.postCourierOperations(tenant, { action: "sync_shipments" });
      return { success: true, queued: false, updatedCount: live.synced, failed: live.failed };
    }
    return { success: true, queued: true, jobId: job.id };
  }

  @Post("couriers/book/:orderId")
  @RequirePermissions("couriers:book")
  async bookOrderShipment(
    @CurrentTenant() tenant: TenantContext,
    @Param("orderId") orderId: string,
    @Body()
    body: {
      courierAccountId?: string;
      deliveryMethod?: string;
      pickupAddressCode?: string;
      returnAddressCode?: string;
      items?: Array<{ orderItemId: string; quantity: number }>;
    },
  ) {
    const preferredProvider = body.deliveryMethod ? String(body.deliveryMethod).trim().toLowerCase() : "";

    // 1. Read order, courier account, and line items outside the external HTTP call
    const { order, account, lines } = await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [ord] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!ord) throw new BadRequestException("Order not found.");
      assertStoreAllowed(tenant, ord.storeId);
      if (isCancelledOrderStatus(ord.orderStatus)) {
        throw new BadRequestException("Cancelled orders cannot be booked for shipment.");
      }

      const [acc] = body.courierAccountId
        ? await tx
            .select()
            .from(courierAccounts)
            .where(and(eq(courierAccounts.id, body.courierAccountId), eq(courierAccounts.workspaceId, tenant.workspaceId)))
            .limit(1)
        : preferredProvider
          ? await tx
              .select()
              .from(courierAccounts)
              .where(
                and(
                  eq(courierAccounts.workspaceId, tenant.workspaceId),
                  eq(courierAccounts.provider, preferredProvider),
                  eq(courierAccounts.status, "active"),
                ),
              )
              .limit(1)
          : await tx
              .select()
              .from(courierAccounts)
              .where(and(eq(courierAccounts.workspaceId, tenant.workspaceId), eq(courierAccounts.status, "active")))
              .limit(1);

      const lineRows = await tx.select().from(orderItems).where(eq(orderItems.orderId, ord.id));
      return { order: ord, account: acc, lines: lineRows };
    });

    const provider = account?.provider || "manual";
    const adapter = this.adapterRegistry.get(provider);
    const credentials = account?.credentialsEncrypted
      ? this.crypto.decryptJson<Record<string, string>>(account.credentialsEncrypted)
      : {};

    const itemCount = Math.max(1, lines.reduce((s, li) => s + li.quantity, 0));
    const itemSummary =
      lines
        .map((li) => `${li.title}${li.variantLabel ? ` (${li.variantLabel})` : ""} x${li.quantity}`)
        .join(", ")
        .slice(0, 240) || `Order ${order.orderNumber}`;

    // 2. Call external courier API outside database transaction
    const booking = await adapter.bookShipment(
      {
        workspaceId: tenant.workspaceId,
        courierAccountId: account?.id || "manual",
        provider: provider as (typeof COURIER_PROVIDER_TYPES)[number],
        apiBaseUrl: account?.apiBaseUrl,
        merchantId: account?.merchantId,
        pickupAddressCode: body.pickupAddressCode || account?.pickupAddressCode,
        credentials,
        settings: account?.settings || {},
      },
      {
        orderNumber: order.orderNumber,
        invoiceAmountMinor: order.codDueMinor,
        currencyCode: order.currencyCode,
        serviceType: order.codDueMinor > 0 ? "COD" : "PREPAID",
        itemCount,
        itemSummary,
        recipientName: order.shippingSnapshot?.fullName || "Customer",
        recipientPhone: order.shippingSnapshot?.phone || "",
        deliveryAddress: order.shippingSnapshot?.line1 || "",
        destinationCity: order.shippingSnapshot?.city || "",
        pickupAddressCode: body.pickupAddressCode || account?.pickupAddressCode || undefined,
        returnAddressCode: body.returnAddressCode || undefined,
        notes: order.internalNotes,
      },
    );

    // 3. Persist fulfillment, deduct inventory stock for booked quantities, and record shipment event
    const booked = await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const currentLines = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id));
      const [createdFulfillment] = await tx
        .insert(orderFulfillments)
        .values({
          workspaceId: tenant.workspaceId,
          orderId: order.id,
          courierAccountId: account?.id || null,
          provider,
          trackingNumber: booking.trackingNumber,
          trackingUrl: booking.trackingUrl || null,
          serviceType: order.codDueMinor > 0 ? "COD" : "PREPAID",
          rawStatus: booking.rawStatus,
          normalizedStatus: booking.normalizedStatus,
          rawResponse: booking.rawResponse,
        })
        .returning();

      const requestedItemsMap = new Map(
        (Array.isArray(body.items) ? body.items : []).map((i) => [i.orderItemId, Math.max(1, Number(i.quantity || 1))]),
      );
      const fulfillmentLineRows: Array<{
        workspaceId: string;
        fulfillmentId: string;
        orderItemId: string;
        quantity: number;
      }> = [];
      const itemsToFulfill: Array<{ item: typeof orderItems.$inferSelect; fulfillQty: number }> = [];

      for (const li of currentLines) {
        const remaining = Math.max(0, li.quantity - li.qtyFulfilled);
        if (remaining <= 0) continue;
        const fulfillQty =
          requestedItemsMap.size > 0
            ? Math.min(remaining, requestedItemsMap.get(li.id) || 0)
            : remaining;
        if (fulfillQty <= 0) continue;

        fulfillmentLineRows.push({
          workspaceId: tenant.workspaceId,
          fulfillmentId: createdFulfillment.id,
          orderItemId: li.id,
          quantity: fulfillQty,
        });
        itemsToFulfill.push({ item: li, fulfillQty });
      }

      if (fulfillmentLineRows.length > 0) {
        await tx.insert(orderFulfillmentItems).values(fulfillmentLineRows);
      }
      if (itemsToFulfill.length > 0) {
        await this.fulfillOrderStockInTx(tx, tenant.workspaceId, tenant.userId, order, itemsToFulfill);
      }

      await tx.insert(shipmentEvents).values({
        workspaceId: tenant.workspaceId,
        fulfillmentId: createdFulfillment.id,
        orderId: order.id,
        status: booking.normalizedStatus,
        rawStatus: booking.rawStatus,
        location: order.shippingSnapshot?.city || "",
        description: `Shipment booked via ${provider} (${booking.trackingNumber})`,
        occurredAt: new Date(),
      });

      await tx
        .update(orders)
        .set({
          version: order.version + 1,
          courierAccountId: account?.id || null,
          courierProvider: provider,
          courierTrackingNumber: booking.trackingNumber,
          courierRawStatus: booking.rawStatus,
          courierNormalizedStatus: booking.normalizedStatus,
          fulfillmentStatus: "booked",
          orderStatus: order.orderStatus === "pending" || order.orderStatus === "confirmed" ? "ready_to_ship" : order.orderStatus,
          courierLastSyncedAt: new Date(),
          courierSyncError: null,
          updatedAt: new Date(),
        })
        .where(eq(orders.id, order.id));

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: order.storeId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "order.courier_booked",
          entityType: "order",
          entityId: order.id,
          newValue: { provider, trackingNumber: booking.trackingNumber, rawStatus: booking.rawStatus },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return {
        response: {
          success: true,
          booking,
          orderRef: order.orderNumber,
          trackingNumber: booking.trackingNumber,
          courierStatus: booking.rawStatus,
          courierBooked: true,
        },
        stockDeducted: itemsToFulfill.length > 0,
      };
    });

    await this.redis.publishTenantEvent({
      id: tenant.requestId || randomUUID(),
      workspaceId: tenant.workspaceId,
      storeId: order.storeId,
      type: "courier.synced",
      payload: {
        orderId: order.id,
        orderNumber: order.orderNumber,
        trackingNumber: booking.trackingNumber,
        status: booking.rawStatus,
        normalized: booking.normalizedStatus,
      },
      occurredAt: new Date().toISOString(),
    });
    if (booked.stockDeducted) {
      await this.redis.publishTenantEvent({
        id: randomUUID(),
        workspaceId: tenant.workspaceId,
        storeId: order.storeId,
        type: "inventory.updated",
        payload: { orderId: order.id, reason: "courier_booked" },
        occurredAt: new Date().toISOString(),
      });
    }

    return booked.response;
  }

  @Get("couriers/:provider/cities")
  @RequirePermissions("couriers:read")
  async getCourierCities(@CurrentTenant() tenant: TenantContext, @Param("provider") provider: string) {
    const adapter = this.adapterRegistry.get(provider);
    if (!adapter.listCities) return { success: true, cities: [] };

    const account = await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [row] = await tx
        .select()
        .from(courierAccounts)
        .where(
          and(
            eq(courierAccounts.workspaceId, tenant.workspaceId),
            eq(courierAccounts.provider, provider),
            eq(courierAccounts.status, "active"),
          ),
        )
        .limit(1);
      return row;
    });

    if (!account) return { success: true, cities: [] };
    const cities = await adapter.listCities({
      workspaceId: tenant.workspaceId,
      courierAccountId: account.id,
      provider: provider as (typeof COURIER_PROVIDER_TYPES)[number],
      credentials: this.crypto.decryptJson(account.credentialsEncrypted),
      settings: account.settings,
    });
    return { success: true, cities };
  }

  @Get("couriers/:provider/pickup-addresses")
  @RequirePermissions("couriers:read")
  async getPickupAddresses(@CurrentTenant() tenant: TenantContext, @Param("provider") provider: string) {
    const adapter = this.adapterRegistry.get(provider);
    if (!adapter.listPickupAddresses) return { success: true, addresses: [] };

    const account = await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [row] = await tx
        .select()
        .from(courierAccounts)
        .where(
          and(
            eq(courierAccounts.workspaceId, tenant.workspaceId),
            eq(courierAccounts.provider, provider),
            eq(courierAccounts.status, "active"),
          ),
        )
        .limit(1);
      return row;
    });

    if (!account) return { success: true, addresses: [] };
    const addresses = await adapter.listPickupAddresses({
      workspaceId: tenant.workspaceId,
      courierAccountId: account.id,
      provider: provider as (typeof COURIER_PROVIDER_TYPES)[number],
      pickupAddressCode: account.pickupAddressCode,
      credentials: this.crypto.decryptJson(account.credentialsEncrypted),
      settings: account.settings,
    });
    return { success: true, addresses };
  }

  @Post("webhooks/courier/:provider/:accountId")
  @PublicRoute()
  async receiveCourierWebhook(
    @Param("provider") provider: string,
    @Param("accountId") accountId: string,
    @Headers() headers: Record<string, string | undefined>,
    @Body() payload: Record<string, unknown>,
    @Req() req: FastifyRequest & { rawBody?: Buffer },
  ) {
    const account = await this.dbService.withPlatformScope(async (tx) => {
      const [row] = await tx
        .select()
        .from(courierAccounts)
        .where(and(eq(courierAccounts.id, accountId), eq(courierAccounts.provider, provider)))
        .limit(1);
      return row;
    });

    if (!account) throw new UnauthorizedException("Courier account not found.");
    const creds = this.crypto.decryptJson<Record<string, string>>(account.credentialsEncrypted);
    const sig = headers["x-courier-signature"] || headers["x-signature"];
    const raw = req.rawBody || Buffer.from(JSON.stringify(payload || {}), "utf8");
    if (!creds.webhookSecret || !this.crypto.verifyHmacSha256(raw, creds.webhookSecret, sig, "hex")) {
      throw new UnauthorizedException("Invalid courier webhook signature.");
    }

    const tracking = String(payload?.trackingNumber || payload?.tracking_number || "").trim();
    const rawStatus = String(payload?.status || payload?.transactionStatus || "").trim();
    if (tracking && rawStatus) {
      const normalized = normalizeCourierStatusText(rawStatus, true);
      const webhookEvents = await this.dbService.withTenant(account.workspaceId, async (tx) => {
        const matchedOrders = await tx
          .select()
          .from(orders)
          .where(
            and(
              eq(orders.workspaceId, account.workspaceId),
              eq(orders.courierTrackingNumber, tracking),
            ),
          );

        const now = new Date();
        const emitted: Array<{
          orderId: string;
          storeId: string;
          orderNumber: string;
          statusChanged: boolean;
          newlyDelivered: boolean;
          stockDeducted: boolean;
        }> = [];

        for (const order of matchedOrders) {
          const statusChanged =
            rawStatus !== order.courierRawStatus || normalized !== order.courierNormalizedStatus;
          const cancelled = isCancelledOrderStatus(order.orderStatus);
          const wasDelivered = order.orderStatus === "delivered" || order.courierNormalizedStatus === "delivered";
          let stockDeducted = false;

          const patch: Partial<typeof orders.$inferInsert> = {
            courierRawStatus: rawStatus,
            courierNormalizedStatus: normalized,
            courierLastSyncedAt: now,
            updatedAt: now,
          };

          if (normalized === "delivered" && !cancelled) {
            patch.orderStatus = "delivered";
            patch.fulfillmentStatus = "fulfilled";
            if (!order.deliveredAt) {
              patch.deliveredAt = now;
            }
            const lines = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id));
            const unfulfilled = lines
              .map((li) => ({ item: li, fulfillQty: Math.max(0, li.quantity - li.qtyFulfilled) }))
              .filter((entry) => entry.fulfillQty > 0);
            if (unfulfilled.length > 0) {
              await this.fulfillOrderStockInTx(tx, account.workspaceId, null, order, unfulfilled);
              stockDeducted = true;
            }
            if (order.cogsSnapshotMinor === null || order.cogsSnapshotMinor === undefined) {
              patch.cogsSnapshotMinor = lines.reduce((s, li) => s + li.unitCostMinor * li.quantity, 0);
              patch.cogsSnapshotAt = now;
            }
          } else if (normalized === "returned" && !cancelled && !order.returnedAt) {
            patch.orderStatus = "returned";
            patch.returnedAt = now;
          }

          await tx.update(orders).set(patch).where(eq(orders.id, order.id));
          const updatedFulfillments = await tx
            .update(orderFulfillments)
            .set({
              rawStatus,
              normalizedStatus: normalized,
              updatedAt: now,
            })
            .where(
              and(
                eq(orderFulfillments.orderId, order.id),
                eq(orderFulfillments.trackingNumber, tracking),
              ),
            )
            .returning({ id: orderFulfillments.id });

          if (statusChanged) {
            await tx.insert(shipmentEvents).values({
              workspaceId: account.workspaceId,
              fulfillmentId: updatedFulfillments[0]?.id || null,
              orderId: order.id,
              status: normalized,
              rawStatus,
              location: String(payload?.city || payload?.location || order.shippingSnapshot?.city || ""),
              description: `Courier webhook status: ${rawStatus}`,
              occurredAt: now,
            });
          }

          emitted.push({
            orderId: order.id,
            storeId: order.storeId,
            orderNumber: order.orderNumber,
            statusChanged,
            newlyDelivered: normalized === "delivered" && !cancelled && !wasDelivered,
            stockDeducted,
          });
        }
        return emitted;
      });

      for (const evt of webhookEvents) {
        await this.redis.publishTenantEvent({
          id: randomUUID(),
          workspaceId: account.workspaceId,
          storeId: evt.storeId,
          type: "courier.synced",
          payload: {
            orderId: evt.orderId,
            orderNumber: evt.orderNumber,
            trackingNumber: tracking,
            status: rawStatus,
            normalized,
            statusChanged: evt.statusChanged,
          },
          occurredAt: new Date().toISOString(),
        });
        if (evt.stockDeducted) {
          await this.redis.publishTenantEvent({
            id: randomUUID(),
            workspaceId: account.workspaceId,
            storeId: evt.storeId,
            type: "inventory.updated",
            payload: { orderId: evt.orderId, reason: "courier_webhook_delivered" },
            occurredAt: new Date().toISOString(),
          });
        }
        if (evt.newlyDelivered) {
          await this.queues.safeEnqueue(
            this.queues.outboundWebhooks,
            "order.delivered",
            {
              workspaceId: account.workspaceId,
              hookName: "onOrderDelivered",
              eventId: `ord-delivered-${evt.orderId}`,
              payload: {
                orderId: evt.orderId,
                orderNumber: evt.orderNumber,
                trackingNumber: tracking,
                status: rawStatus,
              },
            },
            { jobId: `ord-delivered-${evt.orderId}` },
          );
        }
      }
    }

    return { accepted: true, provider, tracking };
  }
}
