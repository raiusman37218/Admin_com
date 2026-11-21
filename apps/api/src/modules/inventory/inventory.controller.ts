import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from "@nestjs/common";
import { and, desc, eq, gte, inArray, isNull, ne, sql } from "drizzle-orm";
import { fromMinorUnits, toMinorUnits } from "@commerce-os/shared";
import { DatabaseService } from "../../db";
import {
  inventoryLevels,
  inventoryLocations,
  inventoryMovements,
  orderItems,
  orders,
  productionBatches,
  productionBatchItems,
  products,
  productVariants,
  purchaseOrderItems,
  purchaseOrders,
  rawMaterials,
  stockTransferItems,
  stockTransfers,
  stores,
  vendors,
} from "../../db/schema";
import { AuditService } from "../../common/audit.service";
import { CurrentTenant, TenantContext } from "../../common/decorators/current-tenant.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { assertStoreAllowed, buildStoreScopeCondition } from "../../common/tenant-scope";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type TxDb = Parameters<Parameters<DatabaseService["withTenant"]>[1]>[0];

@Controller("api/v1/inventory")
export class InventoryController {
  constructor(
    private readonly dbService: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  private async resolveStore(tx: TxDb, tenant: TenantContext, requestedStoreId?: string) {
    const candidateId = requestedStoreId || tenant.storeId;
    if (candidateId) {
      assertStoreAllowed(tenant, candidateId);
      const [store] = await tx
        .select()
        .from(stores)
        .where(and(eq(stores.id, candidateId), eq(stores.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!store) throw new BadRequestException("Store not found in workspace.");
      return store;
    }
    const storeScope = tenant.allowedStoreIds
      ? and(eq(stores.workspaceId, tenant.workspaceId), inArray(stores.id, tenant.allowedStoreIds))
      : eq(stores.workspaceId, tenant.workspaceId);
    const [store] = await tx.select().from(stores).where(storeScope).limit(1);
    if (!store) throw new BadRequestException("Active store required.");
    return store;
  }

  @Get("projection")
  @RequirePermissions("inventory:read")
  async getProjection(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const thirtyDaysAgo = new Date(Date.now() - 30 * 86400000);
      const orderScope = buildStoreScopeCondition(orders.workspaceId, orders.storeId, tenant);
      const prodScope = buildStoreScopeCondition(products.workspaceId, products.storeId, tenant);
      const varScope = buildStoreScopeCondition(productVariants.workspaceId, productVariants.storeId, tenant);
      const levelScope = buildStoreScopeCondition(inventoryLevels.workspaceId, inventoryLevels.storeId, tenant);

      const [recentOrders, prodRows, variants, levels] = await Promise.all([
        tx
          .select({ id: orders.id })
          .from(orders)
          .where(
            and(
              orderScope,
              gte(orders.createdAt, thirtyDaysAgo),
              isNull(orders.archivedAt),
              ne(orders.orderStatus, "cancelled"),
              ne(orders.orderStatus, "draft"),
            ),
          ),
        tx.select().from(products).where(prodScope),
        tx.select().from(productVariants).where(varScope),
        tx.select().from(inventoryLevels).where(levelScope),
      ]);

      const recentIds = recentOrders.map((o) => o.id);
      const items = recentIds.length
        ? await tx.select().from(orderItems).where(inArray(orderItems.orderId, recentIds))
        : [];

      const unitsSold30d = new Map<string, number>();
      for (const it of items) {
        if (it.productId) {
          unitsSold30d.set(it.productId, (unitsSold30d.get(it.productId) || 0) + it.quantity);
        }
      }

      const levelByVariant = new Map<string, { onHand: number; reserved: number }>();
      for (const lv of levels) {
        const cur = levelByVariant.get(lv.variantId) || { onHand: 0, reserved: 0 };
        cur.onHand += lv.onHand;
        cur.reserved += lv.reserved;
        levelByVariant.set(lv.variantId, cur);
      }

      const stockByProduct = new Map<string, { onHand: number; reserved: number; available: number }>();
      for (const v of variants) {
        const cur = stockByProduct.get(v.productId) || { onHand: 0, reserved: 0, available: 0 };
        const lv = levelByVariant.get(v.id) || { onHand: 0, reserved: 0 };
        cur.onHand += lv.onHand;
        cur.reserved += lv.reserved;
        cur.available += Math.max(0, lv.onHand - lv.reserved);
        stockByProduct.set(v.productId, cur);
      }

      const projections = prodRows.map((p) => {
        const st = stockByProduct.get(p.id) || { onHand: 0, reserved: 0, available: 0 };
        const sold30 = unitsSold30d.get(p.id) || 0;
        const dailyVelocity = sold30 / 30;
        const daysRemaining = dailyVelocity > 0 ? Math.round(st.available / dailyVelocity) : null;
        return {
          productId: p.id,
          title: p.title,
          sku: p.skuPrefix,
          stock: st.onHand,
          reserved: st.reserved,
          available: st.available,
          soldLast30Days: sold30,
          dailyVelocity: Math.round(dailyVelocity * 100) / 100,
          daysRemaining,
          needsRestock: daysRemaining !== null && daysRemaining <= 14,
        };
      });

      return { success: true, projections };
    });
  }

  // --- NORMALIZED VENDORS & RAW MATERIALS (Upsert safely without duplicates - BUG-08) ---

  @Get("resources")
  @RequirePermissions("inventory:read")
  async getResources(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [vendorRows, materialRows] = await Promise.all([
        tx.select().from(vendors).where(eq(vendors.workspaceId, tenant.workspaceId)),
        tx.select().from(rawMaterials).where(eq(rawMaterials.workspaceId, tenant.workspaceId)),
      ]);
      return {
        success: true,
        sources: vendorRows,
        materials: materialRows.map((m) => ({
          ...m,
          unitCost: fromMinorUnits(m.unitCostMinor, m.currencyCode),
        })),
      };
    });
  }

  @Put("resources")
  @RequirePermissions("inventory:adjust")
  async saveResources(
    @CurrentTenant() tenant: TenantContext,
    @Body() body: { sources?: Array<Record<string, unknown>>; materials?: Array<Record<string, unknown>> },
  ) {
    await this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      if (Array.isArray(body.sources)) {
        const existingVendors = await tx
          .select()
          .from(vendors)
          .where(eq(vendors.workspaceId, tenant.workspaceId));
        const byId = new Map(existingVendors.map((v) => [v.id, v]));
        const byName = new Map(existingVendors.map((v) => [v.name.toLowerCase(), v]));
        const keptIds = new Set<string>();

        for (const s of body.sources) {
          const name = String(s.name || "").trim();
          if (!name) continue;
          const id = typeof s.id === "string" && UUID_RE.test(s.id) ? s.id : null;
          const matched = (id ? byId.get(id) : undefined) || byName.get(name.toLowerCase());

          const payload = {
            name,
            category: String(s.category || "Supplier"),
            contactName: String(s.contactName || ""),
            phone: String(s.phone || ""),
            email: String(s.email || ""),
            city: String(s.city || ""),
            notes: String(s.notes || ""),
            updatedAt: new Date(),
          };

          if (matched) {
            await tx.update(vendors).set(payload).where(eq(vendors.id, matched.id));
            keptIds.add(matched.id);
          } else {
            const [created] = await tx
              .insert(vendors)
              .values({ workspaceId: tenant.workspaceId, ...payload })
              .returning();
            keptIds.add(created.id);
          }
        }
        // Remove vendors explicitly removed from the saved list
        const toRemove = existingVendors.filter((v) => !keptIds.has(v.id)).map((v) => v.id);
        if (toRemove.length) {
          await tx
            .delete(vendors)
            .where(and(eq(vendors.workspaceId, tenant.workspaceId), inArray(vendors.id, toRemove)));
        }
      }

      if (Array.isArray(body.materials)) {
        const existingMats = await tx
          .select()
          .from(rawMaterials)
          .where(eq(rawMaterials.workspaceId, tenant.workspaceId));
        const byId = new Map(existingMats.map((m) => [m.id, m]));
        const byName = new Map(existingMats.map((m) => [m.name.toLowerCase(), m]));
        const keptIds = new Set<string>();

        for (const m of body.materials) {
          const name = String(m.name || "").trim();
          if (!name) continue;
          const id = typeof m.id === "string" && UUID_RE.test(m.id) ? m.id : null;
          const matched = (id ? byId.get(id) : undefined) || byName.get(name.toLowerCase());

          const payload = {
            name,
            sku: String(m.sku || ""),
            unit: String(m.unit || "unit"),
            quantityOnHand: Math.max(0, Math.round(Number(m.quantityOnHand ?? m.stock ?? 0))),
            unitCostMinor: toMinorUnits(Number(m.unitCost ?? m.unit_cost ?? 0), tenant.storeCurrency),
            currencyCode: tenant.storeCurrency,
            notes: String(m.notes || ""),
            updatedAt: new Date(),
          };

          if (matched) {
            await tx.update(rawMaterials).set(payload).where(eq(rawMaterials.id, matched.id));
            keptIds.add(matched.id);
          } else {
            const [created] = await tx
              .insert(rawMaterials)
              .values({ workspaceId: tenant.workspaceId, ...payload })
              .returning();
            keptIds.add(created.id);
          }
        }
        const toRemove = existingMats.filter((m) => !keptIds.has(m.id)).map((m) => m.id);
        if (toRemove.length) {
          await tx
            .delete(rawMaterials)
            .where(and(eq(rawMaterials.workspaceId, tenant.workspaceId), inArray(rawMaterials.id, toRemove)));
        }
      }
    });

    return this.getResources(tenant);
  }

  // --- NORMALIZED PRODUCTION BATCHES (Toggleable Manufacturing Module) ---

  private async fetchBatches(
    tx: Parameters<Parameters<DatabaseService["withTenant"]>[1]>[0],
    tenant: TenantContext,
  ) {
    const scope = buildStoreScopeCondition(productionBatches.workspaceId, productionBatches.storeId, tenant);
    const batches = await tx
      .select()
      .from(productionBatches)
      .where(scope)
      .orderBy(desc(productionBatches.batchDate), desc(productionBatches.createdAt));

    const batchIds = batches.map((b) => b.id);
    const batchItems = batchIds.length
      ? await tx.select().from(productionBatchItems).where(inArray(productionBatchItems.batchId, batchIds))
      : [];

    const itemsByBatch = new Map<string, typeof batchItems>();
    for (const bi of batchItems) {
      itemsByBatch.set(bi.batchId, [...(itemsByBatch.get(bi.batchId) || []), bi]);
    }

    return batches.map((b) => ({
      ...b,
      totalCost: fromMinorUnits(b.totalCostMinor, b.currencyCode),
      items: (itemsByBatch.get(b.id) || []).map((i) => ({
        ...i,
        unitCost: fromMinorUnits(i.unitCostMinor, b.currencyCode),
      })),
    }));
  }

  @Get("production-batches")
  @RequirePermissions("inventory:read")
  async listBatches(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const batches = await this.fetchBatches(tx, tenant);
      return { success: true, batches };
    });
  }

  @Post("production-batches")
  @RequirePermissions("inventory:batches")
  async createOrManageBatch(
    @CurrentTenant() tenant: TenantContext,
    @Body()
    body: {
      action?: string;
      batchId?: string;
      reason?: string;
      costEntry?: { label?: string; category?: string; amount?: number; amountPkr?: number; note?: string };
      name?: string;
      batchCode?: string;
      batchDate?: string;
      sharedCosts?: Record<string, number>;
      notes?: string;
      items?: Array<{ productId: string; quantity: number; directCostBreakdown?: Record<string, number> }>;
    },
  ) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      // Action: void a production batch and reverse stock additions (BUG-07 fix)
      if (body.action === "void") {
        if (!body.batchId) throw new BadRequestException("batchId is required to void a production batch.");
        const [batch] = await tx
          .select()
          .from(productionBatches)
          .where(and(eq(productionBatches.id, body.batchId), eq(productionBatches.workspaceId, tenant.workspaceId)))
          .limit(1);
        if (!batch) throw new BadRequestException("Production batch not found.");
        assertStoreAllowed(tenant, batch.storeId);
        if (batch.status === "cancelled") {
          const batches = await this.fetchBatches(tx, tenant);
          return { success: true, alreadyVoided: true, batches };
        }

        const [loc] = await tx
          .select()
          .from(inventoryLocations)
          .where(and(eq(inventoryLocations.storeId, batch.storeId), eq(inventoryLocations.isDefault, true)))
          .limit(1);

        const bItems = await tx
          .select()
          .from(productionBatchItems)
          .where(eq(productionBatchItems.batchId, batch.id));

        if (loc) {
          for (const bi of bItems) {
            if (!bi.variantId) continue;
            const locked = await tx.execute(
              sql`SELECT id, on_hand FROM inventory_levels WHERE variant_id = ${bi.variantId} AND location_id = ${loc.id} FOR UPDATE`,
            );
            const lv = locked[0] as { id: string; on_hand: number } | undefined;
            if (lv) {
              const before = Number(lv.on_hand);
              const after = Math.max(0, before - bi.quantity);
              await tx
                .update(inventoryLevels)
                .set({ onHand: after, updatedAt: new Date() })
                .where(eq(inventoryLevels.id, lv.id));
              await tx.insert(inventoryMovements).values({
                workspaceId: tenant.workspaceId,
                storeId: batch.storeId,
                productId: bi.productId,
                variantId: bi.variantId,
                locationId: loc.id,
                quantityChange: -(before - after),
                stockBefore: before,
                stockAfter: after,
                reason: `Voided batch ${batch.batchCode}: ${body.reason || "Voided by operator"}`,
                referenceType: "production_batch",
                referenceId: batch.id,
                actorId: tenant.userId,
              });
            }
          }
        }

        await tx
          .update(productionBatches)
          .set({ status: "cancelled", updatedAt: new Date() })
          .where(eq(productionBatches.id, batch.id));

        const batches = await this.fetchBatches(tx, tenant);
        return { success: true, voided: true, batches };
      }

      // Action: append additional cost entry to an existing batch (BUG-07 & BIZ-16 fix)
      if (body.action === "add_cost") {
        if (!body.batchId) throw new BadRequestException("batchId is required to add batch cost.");
        const [batch] = await tx
          .select()
          .from(productionBatches)
          .where(and(eq(productionBatches.id, body.batchId), eq(productionBatches.workspaceId, tenant.workspaceId)))
          .limit(1);
        if (!batch) throw new BadRequestException("Production batch not found.");
        assertStoreAllowed(tenant, batch.storeId);
        if (batch.status === "cancelled") {
          throw new BadRequestException("Cannot add cost to a voided production batch.");
        }

        const ce = body.costEntry || {};
        const amountMajor = Number(ce.amount ?? ce.amountPkr ?? 0);
        if (!(amountMajor > 0)) throw new BadRequestException("Positive cost amount is required.");
        const deltaMinor = toMinorUnits(amountMajor, batch.currencyCode);
        const nextEntries = [
          ...(Array.isArray(batch.costEntries) ? batch.costEntries : []),
          {
            label: String(ce.label || ce.category || "Additional cost").slice(0, 120),
            amount: amountMajor,
            note: String(ce.note || "").slice(0, 300),
            addedAt: new Date().toISOString(),
          },
        ];

        await tx
          .update(productionBatches)
          .set({
            totalCostMinor: batch.totalCostMinor + deltaMinor,
            costEntries: nextEntries,
            updatedAt: new Date(),
          })
          .where(eq(productionBatches.id, batch.id));

        const bItems = await tx
          .select()
          .from(productionBatchItems)
          .where(eq(productionBatchItems.batchId, batch.id));
        const totalUnits = Math.max(1, batch.totalUnits || bItems.reduce((s, i) => s + i.quantity, 0));
        const perUnitDeltaMinor = Math.round(deltaMinor / totalUnits);

        if (perUnitDeltaMinor > 0) {
          for (const bi of bItems) {
            const nextUnitCostMinor = bi.unitCostMinor + perUnitDeltaMinor;
            await tx
              .update(productionBatchItems)
              .set({ unitCostMinor: nextUnitCostMinor })
              .where(eq(productionBatchItems.id, bi.id));
            if (bi.productId) {
              await tx
                .update(products)
                .set({ costTotalMinor: nextUnitCostMinor, updatedAt: new Date() })
                .where(and(eq(products.id, bi.productId), eq(products.workspaceId, tenant.workspaceId)));
            }
            if (bi.variantId) {
              await tx
                .update(productVariants)
                .set({ costMinor: nextUnitCostMinor })
                .where(and(eq(productVariants.id, bi.variantId), eq(productVariants.workspaceId, tenant.workspaceId)));
            }
          }
        }

        const batches = await this.fetchBatches(tx, tenant);
        return { success: true, batches };
      }

      // Default: create new production batch
      const items = Array.isArray(body.items) ? body.items.filter((i) => i.productId && Number(i.quantity) > 0) : [];
      if (!items.length) throw new BadRequestException("At least one product item with quantity > 0 is required.");

      const [store] = tenant.storeId
        ? await tx.select().from(stores).where(eq(stores.id, tenant.storeId)).limit(1)
        : tenant.allowedStoreIds
          ? await tx
              .select()
              .from(stores)
              .where(and(eq(stores.workspaceId, tenant.workspaceId), inArray(stores.id, tenant.allowedStoreIds)))
              .limit(1)
          : await tx.select().from(stores).where(eq(stores.workspaceId, tenant.workspaceId)).limit(1);
      if (!store) throw new BadRequestException("Active store required.");

      let [loc] = await tx
        .select()
        .from(inventoryLocations)
        .where(and(eq(inventoryLocations.storeId, store.id), eq(inventoryLocations.isDefault, true)))
        .limit(1);
      if (!loc) {
        [loc] = await tx
          .insert(inventoryLocations)
          .values({ workspaceId: tenant.workspaceId, storeId: store.id, name: "Default Warehouse", code: "MAIN", isDefault: true })
          .returning();
      }

      const totalUnits = items.reduce((s, i) => s + Number(i.quantity), 0);
      const sharedTotal = Object.values(body.sharedCosts || {}).reduce((s, v) => s + Number(v || 0), 0);
      const directTotal = items.reduce(
        (s, i) => s + Object.values(i.directCostBreakdown || {}).reduce((a, b) => a + Number(b || 0), 0),
        0,
      );
      const totalCostMinor = toMinorUnits(sharedTotal + directTotal, store.currencyCode);
      const batchCode = body.batchCode || `PB-${Date.now().toString(36).toUpperCase()}`;

      const [batch] = await tx
        .insert(productionBatches)
        .values({
          workspaceId: tenant.workspaceId,
          storeId: store.id,
          batchCode,
          name: body.name || `Production Batch ${batchCode}`,
          status: "completed",
          currencyCode: store.currencyCode,
          totalUnits,
          totalCostMinor,
          sharedCosts: body.sharedCosts || {},
          batchDate: body.batchDate || new Date().toISOString().slice(0, 10),
          notes: body.notes || "",
        })
        .returning();

      for (const item of items) {
        const itemDirect = Object.values(item.directCostBreakdown || {}).reduce((a, b) => a + Number(b || 0), 0);
        const unitCostMajor = (itemDirect + (sharedTotal * item.quantity) / totalUnits) / item.quantity;
        const unitCostMinor = toMinorUnits(unitCostMajor, store.currencyCode);

        const [variant] = await tx
          .select()
          .from(productVariants)
          .where(and(eq(productVariants.productId, item.productId), eq(productVariants.workspaceId, tenant.workspaceId)))
          .limit(1);

        await tx.insert(productionBatchItems).values({
          workspaceId: tenant.workspaceId,
          batchId: batch.id,
          productId: item.productId,
          variantId: variant?.id || null,
          quantity: item.quantity,
          unitCostMinor,
          directCostBreakdown: item.directCostBreakdown || {},
        });

        await tx
          .update(products)
          .set({ costTotalMinor: unitCostMinor })
          .where(and(eq(products.id, item.productId), eq(products.workspaceId, tenant.workspaceId)));

        if (variant && loc) {
          const locked = await tx.execute(
            sql`SELECT id, on_hand FROM inventory_levels WHERE variant_id = ${variant.id} AND location_id = ${loc.id} FOR UPDATE`,
          );
          const existingLv = locked[0] as { id: string; on_hand: number } | undefined;
          const before = Number(existingLv?.on_hand ?? 0);
          const after = before + item.quantity;
          if (existingLv) {
            await tx.update(inventoryLevels).set({ onHand: after, updatedAt: new Date() }).where(eq(inventoryLevels.id, existingLv.id));
          } else {
            await tx.insert(inventoryLevels).values({
              workspaceId: tenant.workspaceId,
              storeId: store.id,
              variantId: variant.id,
              locationId: loc.id,
              onHand: after,
            });
          }

          await tx.insert(inventoryMovements).values({
            workspaceId: tenant.workspaceId,
            storeId: store.id,
            productId: item.productId,
            variantId: variant.id,
            locationId: loc.id,
            quantityChange: item.quantity,
            stockBefore: before,
            stockAfter: after,
            reason: `Production batch ${batchCode}`,
            referenceType: "production_batch",
            referenceId: batch.id,
            actorId: tenant.userId,
          });
        }
      }

      const batches = await this.fetchBatches(tx, tenant);
      return { success: true, batch, batches };
    });
  }

  // --- MULTI-WAREHOUSE LOCATIONS CRUD ---

  @Get("locations")
  @RequirePermissions("inventory:read")
  async listLocations(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const locScope = buildStoreScopeCondition(inventoryLocations.workspaceId, inventoryLocations.storeId, tenant);
      const levelScope = buildStoreScopeCondition(inventoryLevels.workspaceId, inventoryLevels.storeId, tenant);
      const [locs, levels] = await Promise.all([
        tx.select().from(inventoryLocations).where(locScope).orderBy(desc(inventoryLocations.isDefault), inventoryLocations.name),
        tx.select().from(inventoryLevels).where(levelScope),
      ]);

      const statsByLoc = new Map<string, { skuCount: number; onHand: number; reserved: number; incoming: number; damaged: number }>();
      for (const lv of levels) {
        const s = statsByLoc.get(lv.locationId) || { skuCount: 0, onHand: 0, reserved: 0, incoming: 0, damaged: 0 };
        if (lv.onHand > 0 || lv.incoming > 0 || lv.reserved > 0) s.skuCount++;
        s.onHand += lv.onHand;
        s.reserved += lv.reserved;
        s.incoming += lv.incoming;
        s.damaged += lv.damaged;
        statsByLoc.set(lv.locationId, s);
      }

      return {
        success: true,
        locations: locs.map((l) => {
          const st = statsByLoc.get(l.id) || { skuCount: 0, onHand: 0, reserved: 0, incoming: 0, damaged: 0 };
          return {
            ...l,
            ...st,
            available: Math.max(0, st.onHand - st.reserved),
          };
        }),
      };
    });
  }

  @Post("locations")
  @RequirePermissions("inventory:adjust")
  async createLocation(
    @CurrentTenant() tenant: TenantContext,
    @Body() body: { name?: string; code?: string; city?: string; address?: string; storeId?: string; isDefault?: boolean },
  ) {
    const name = String(body.name || "").trim();
    if (!name) throw new BadRequestException("Warehouse name is required.");
    const code = (String(body.code || "").trim() || name.replace(/[^a-zA-Z0-9]+/g, "-").slice(0, 12)).toUpperCase();

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const store = await this.resolveStore(tx, tenant, body.storeId);
      if (body.isDefault) {
        await tx
          .update(inventoryLocations)
          .set({ isDefault: false })
          .where(and(eq(inventoryLocations.storeId, store.id), eq(inventoryLocations.workspaceId, tenant.workspaceId)));
      }
      const [created] = await tx
        .insert(inventoryLocations)
        .values({
          workspaceId: tenant.workspaceId,
          storeId: store.id,
          name: name.slice(0, 120),
          code: code.slice(0, 24),
          city: String(body.city || "").trim().slice(0, 100),
          address: String(body.address || "").trim().slice(0, 300),
          isDefault: Boolean(body.isDefault),
        })
        .returning();
      return { success: true, location: created };
    });
  }

  @Patch("locations/:id")
  @RequirePermissions("inventory:adjust")
  async updateLocation(
    @CurrentTenant() tenant: TenantContext,
    @Param("id") id: string,
    @Body() body: { name?: string; code?: string; city?: string; address?: string; isDefault?: boolean },
  ) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [existing] = await tx
        .select()
        .from(inventoryLocations)
        .where(and(eq(inventoryLocations.id, id), eq(inventoryLocations.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!existing) throw new BadRequestException("Warehouse location not found.");
      assertStoreAllowed(tenant, existing.storeId);

      if (body.isDefault) {
        await tx
          .update(inventoryLocations)
          .set({ isDefault: false })
          .where(and(eq(inventoryLocations.storeId, existing.storeId), eq(inventoryLocations.workspaceId, tenant.workspaceId)));
      }

      const [updated] = await tx
        .update(inventoryLocations)
        .set({
          ...(body.name ? { name: body.name.trim().slice(0, 120) } : {}),
          ...(body.code ? { code: body.code.trim().toUpperCase().slice(0, 24) } : {}),
          ...(body.city !== undefined ? { city: body.city.trim().slice(0, 100) } : {}),
          ...(body.address !== undefined ? { address: body.address.trim().slice(0, 300) } : {}),
          ...(body.isDefault !== undefined ? { isDefault: Boolean(body.isDefault) } : {}),
          updatedAt: new Date(),
        })
        .where(eq(inventoryLocations.id, id))
        .returning();

      return { success: true, location: updated };
    });
  }

  @Delete("locations/:id")
  @RequirePermissions("inventory:adjust")
  async deleteLocation(@CurrentTenant() tenant: TenantContext, @Param("id") id: string) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [existing] = await tx
        .select()
        .from(inventoryLocations)
        .where(and(eq(inventoryLocations.id, id), eq(inventoryLocations.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!existing) throw new BadRequestException("Warehouse location not found.");
      assertStoreAllowed(tenant, existing.storeId);
      if (existing.isDefault) throw new BadRequestException("Default warehouse cannot be deleted.");

      const levels = await tx.select().from(inventoryLevels).where(eq(inventoryLevels.locationId, id));
      const hasStock = levels.some((l) => l.onHand > 0 || l.reserved > 0 || l.incoming > 0);
      if (hasStock) {
        throw new BadRequestException("Transfer or clear all stock at this warehouse before deleting it.");
      }
      await tx.delete(inventoryLocations).where(eq(inventoryLocations.id, id));
      return { success: true, deleted: true };
    });
  }

  // --- STOCK MOVEMENTS LEDGER ---

  @Get("movements")
  @RequirePermissions("inventory:read")
  async listMovements(
    @CurrentTenant() tenant: TenantContext,
    @Query("locationId") locationIdQ?: string,
    @Query("referenceType") refTypeQ?: string,
    @Query("limit") limitQ?: string,
  ) {
    const limit = Math.min(300, Math.max(10, Number.parseInt(limitQ || "100", 10) || 100));
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const scope = buildStoreScopeCondition(inventoryMovements.workspaceId, inventoryMovements.storeId, tenant);
      const conditions = [
        scope,
        ...(locationIdQ && locationIdQ !== "all" ? [eq(inventoryMovements.locationId, locationIdQ)] : []),
        ...(refTypeQ && refTypeQ !== "all" ? [eq(inventoryMovements.referenceType, refTypeQ)] : []),
      ];

      const [rows, locs, vars, prods] = await Promise.all([
        tx
          .select()
          .from(inventoryMovements)
          .where(and(...conditions))
          .orderBy(desc(inventoryMovements.createdAt))
          .limit(limit),
        tx.select().from(inventoryLocations).where(eq(inventoryLocations.workspaceId, tenant.workspaceId)),
        tx.select().from(productVariants).where(eq(productVariants.workspaceId, tenant.workspaceId)),
        tx.select().from(products).where(eq(products.workspaceId, tenant.workspaceId)),
      ]);

      const locById = new Map(locs.map((l) => [l.id, l]));
      const varById = new Map(vars.map((v) => [v.id, v]));
      const prodById = new Map(prods.map((p) => [p.id, p]));

      return {
        success: true,
        movements: rows.map((m) => ({
          ...m,
          locationName: m.locationId ? locById.get(m.locationId)?.name || "Warehouse" : "—",
          sku: m.variantId ? varById.get(m.variantId)?.sku || "" : "",
          productTitle: m.productId ? prodById.get(m.productId)?.title || "Product" : "Item",
        })),
      };
    });
  }

  // --- INTER-WAREHOUSE STOCK TRANSFERS ---

  @Get("transfers")
  @RequirePermissions("inventory:read")
  async listTransfers(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const scope = buildStoreScopeCondition(stockTransfers.workspaceId, stockTransfers.storeId, tenant);
      const [rows, locs, items, vars, prods] = await Promise.all([
        tx.select().from(stockTransfers).where(scope).orderBy(desc(stockTransfers.createdAt)).limit(100),
        tx.select().from(inventoryLocations).where(eq(inventoryLocations.workspaceId, tenant.workspaceId)),
        tx.select().from(stockTransferItems).where(eq(stockTransferItems.workspaceId, tenant.workspaceId)),
        tx.select().from(productVariants).where(eq(productVariants.workspaceId, tenant.workspaceId)),
        tx.select().from(products).where(eq(products.workspaceId, tenant.workspaceId)),
      ]);

      const locById = new Map(locs.map((l) => [l.id, l]));
      const varById = new Map(vars.map((v) => [v.id, v]));
      const prodById = new Map(prods.map((p) => [p.id, p]));
      const itemsByTr = new Map<string, typeof items>();
      for (const it of items) {
        itemsByTr.set(it.transferId, [...(itemsByTr.get(it.transferId) || []), it]);
      }

      return {
        success: true,
        transfers: rows.map((tr) => ({
          ...tr,
          fromLocationName: locById.get(tr.fromLocationId)?.name || "Origin",
          toLocationName: locById.get(tr.toLocationId)?.name || "Destination",
          items: (itemsByTr.get(tr.id) || []).map((it) => {
            const v = varById.get(it.variantId);
            const p = v ? prodById.get(v.productId) : undefined;
            return {
              ...it,
              sku: v?.sku || "",
              title: p ? `${p.title}${v && v.title !== "Default" ? ` (${v.title})` : ""}` : "SKU",
            };
          }),
        })),
      };
    });
  }

  @Post("transfers")
  @RequirePermissions("inventory:adjust")
  async createTransfer(
    @CurrentTenant() tenant: TenantContext,
    @Body()
    body: {
      fromLocationId?: string;
      toLocationId?: string;
      notes?: string;
      receiveImmediately?: boolean;
      items?: Array<{ variantId: string; quantity: number }>;
    },
  ) {
    if (!body.fromLocationId || !body.toLocationId) {
      throw new BadRequestException("Source and destination warehouses are required.");
    }
    if (body.fromLocationId === body.toLocationId) {
      throw new BadRequestException("Source and destination warehouses must be different.");
    }
    const validItems = (Array.isArray(body.items) ? body.items : []).filter(
      (i) => i.variantId && Number(i.quantity) > 0,
    );
    if (!validItems.length) throw new BadRequestException("At least one transfer item with quantity > 0 is required.");

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [fromLoc] = await tx
        .select()
        .from(inventoryLocations)
        .where(and(eq(inventoryLocations.id, body.fromLocationId!), eq(inventoryLocations.workspaceId, tenant.workspaceId)))
        .limit(1);
      const [toLoc] = await tx
        .select()
        .from(inventoryLocations)
        .where(and(eq(inventoryLocations.id, body.toLocationId!), eq(inventoryLocations.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!fromLoc || !toLoc) throw new BadRequestException("Warehouse not found.");
      assertStoreAllowed(tenant, fromLoc.storeId);
      assertStoreAllowed(tenant, toLoc.storeId);

      const trNumber = `TRF-${Date.now().toString(36).toUpperCase()}`;
      const immediate = Boolean(body.receiveImmediately);

      const [transfer] = await tx
        .insert(stockTransfers)
        .values({
          workspaceId: tenant.workspaceId,
          storeId: fromLoc.storeId,
          transferNumber: trNumber,
          fromLocationId: fromLoc.id,
          toLocationId: toLoc.id,
          status: immediate ? "received" : "in_transit",
          notes: String(body.notes || "").slice(0, 500),
          createdBy: tenant.userId,
          receivedAt: immediate ? new Date() : null,
        })
        .returning();

      const sortedItems = [...validItems].sort((a, b) => a.variantId.localeCompare(b.variantId));
      for (const item of sortedItems) {
        const qty = Math.round(Number(item.quantity));
        const [variant] = await tx.select().from(productVariants).where(eq(productVariants.id, item.variantId)).limit(1);
        if (!variant) throw new BadRequestException("Variant not found.");

        const srcLocked = await tx.execute(
          sql`SELECT id, on_hand, reserved FROM inventory_levels WHERE variant_id = ${variant.id} AND location_id = ${fromLoc.id} FOR UPDATE`,
        );
        const srcRow = srcLocked[0] as { id: string; on_hand: number; reserved: number } | undefined;
        const available = Number(srcRow?.on_hand ?? 0) - Number(srcRow?.reserved ?? 0);
        if (!srcRow || available < qty) {
          throw new ConflictException(
            `Insufficient available stock for SKU ${variant.sku} at ${fromLoc.name}: available ${Math.max(0, available)}, requested ${qty}.`,
          );
        }

        const beforeSrc = Number(srcRow.on_hand);
        const afterSrc = beforeSrc - qty;
        await tx
          .update(inventoryLevels)
          .set({ onHand: afterSrc, updatedAt: new Date() })
          .where(eq(inventoryLevels.id, srcRow.id));

        await tx.insert(inventoryMovements).values({
          workspaceId: tenant.workspaceId,
          storeId: fromLoc.storeId,
          productId: variant.productId,
          variantId: variant.id,
          locationId: fromLoc.id,
          quantityChange: -qty,
          stockBefore: beforeSrc,
          stockAfter: afterSrc,
          reason: `Transfer ${trNumber} out to ${toLoc.name}`,
          referenceType: "transfer",
          referenceId: transfer.id,
          actorId: tenant.userId,
        });

        // Update destination level (incoming if in_transit, onHand if immediate)
        const dstLocked = await tx.execute(
          sql`SELECT id, on_hand, incoming FROM inventory_levels WHERE variant_id = ${variant.id} AND location_id = ${toLoc.id} FOR UPDATE`,
        );
        const dstRow = dstLocked[0] as { id: string; on_hand: number; incoming: number } | undefined;
        const beforeDst = Number(dstRow?.on_hand ?? 0);
        if (dstRow) {
          await tx
            .update(inventoryLevels)
            .set({
              ...(immediate
                ? { onHand: beforeDst + qty }
                : { incoming: Number(dstRow.incoming) + qty }),
              updatedAt: new Date(),
            })
            .where(eq(inventoryLevels.id, dstRow.id));
        } else {
          await tx.insert(inventoryLevels).values({
            workspaceId: tenant.workspaceId,
            storeId: toLoc.storeId,
            variantId: variant.id,
            locationId: toLoc.id,
            onHand: immediate ? qty : 0,
            incoming: immediate ? 0 : qty,
          });
        }

        if (immediate) {
          await tx.insert(inventoryMovements).values({
            workspaceId: tenant.workspaceId,
            storeId: toLoc.storeId,
            productId: variant.productId,
            variantId: variant.id,
            locationId: toLoc.id,
            quantityChange: qty,
            stockBefore: beforeDst,
            stockAfter: beforeDst + qty,
            reason: `Transfer ${trNumber} received from ${fromLoc.name}`,
            referenceType: "transfer",
            referenceId: transfer.id,
            actorId: tenant.userId,
          });
        }

        await tx.insert(stockTransferItems).values({
          workspaceId: tenant.workspaceId,
          transferId: transfer.id,
          variantId: variant.id,
          quantity: qty,
          receivedQuantity: immediate ? qty : 0,
        });
      }

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: fromLoc.storeId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "inventory.transfer_created",
          entityType: "stock_transfer",
          entityId: transfer.id,
          newValue: { transferNumber: trNumber, from: fromLoc.name, to: toLoc.name, status: transfer.status },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return { success: true, transfer };
    });
  }

  @Post("transfers/:id/action")
  @RequirePermissions("inventory:adjust")
  async actOnTransfer(
    @CurrentTenant() tenant: TenantContext,
    @Param("id") transferId: string,
    @Body() body: { action?: "receive" | "cancel" },
  ) {
    if (!body.action || !["receive", "cancel"].includes(body.action)) {
      throw new BadRequestException("Action must be 'receive' or 'cancel'.");
    }

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      await tx.execute(
        sql`SELECT id, status FROM stock_transfers WHERE id = ${transferId} AND workspace_id = ${tenant.workspaceId} FOR UPDATE`,
      );
      const [tr] = await tx
        .select()
        .from(stockTransfers)
        .where(and(eq(stockTransfers.id, transferId), eq(stockTransfers.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!tr) throw new BadRequestException("Transfer not found.");
      assertStoreAllowed(tenant, tr.storeId);
      if (tr.status !== "in_transit") {
        throw new BadRequestException(`Transfer is already "${tr.status}".`);
      }

      const items = await tx
        .select()
        .from(stockTransferItems)
        .where(eq(stockTransferItems.transferId, tr.id));

      for (const it of items.sort((a, b) => a.variantId.localeCompare(b.variantId))) {
        const [variant] = await tx.select().from(productVariants).where(eq(productVariants.id, it.variantId)).limit(1);
        const dstLocked = await tx.execute(
          sql`SELECT id, on_hand, incoming FROM inventory_levels WHERE variant_id = ${it.variantId} AND location_id = ${tr.toLocationId} FOR UPDATE`,
        );
        const dstRow = dstLocked[0] as { id: string; on_hand: number; incoming: number } | undefined;

        if (body.action === "receive") {
          const beforeDst = Number(dstRow?.on_hand ?? 0);
          const nextIncoming = Math.max(0, Number(dstRow?.incoming ?? 0) - it.quantity);
          if (dstRow) {
            await tx
              .update(inventoryLevels)
              .set({ onHand: beforeDst + it.quantity, incoming: nextIncoming, updatedAt: new Date() })
              .where(eq(inventoryLevels.id, dstRow.id));
          } else {
            await tx.insert(inventoryLevels).values({
              workspaceId: tenant.workspaceId,
              storeId: tr.storeId,
              variantId: it.variantId,
              locationId: tr.toLocationId,
              onHand: it.quantity,
            });
          }
          await tx
            .update(stockTransferItems)
            .set({ receivedQuantity: it.quantity })
            .where(eq(stockTransferItems.id, it.id));

          await tx.insert(inventoryMovements).values({
            workspaceId: tenant.workspaceId,
            storeId: tr.storeId,
            productId: variant?.productId || null,
            variantId: it.variantId,
            locationId: tr.toLocationId,
            quantityChange: it.quantity,
            stockBefore: beforeDst,
            stockAfter: beforeDst + it.quantity,
            reason: `Transfer ${tr.transferNumber} received`,
            referenceType: "transfer",
            referenceId: tr.id,
            actorId: tenant.userId,
          });
        } else {
          // Cancel: clear destination incoming and restore source onHand
          if (dstRow) {
            await tx
              .update(inventoryLevels)
              .set({ incoming: Math.max(0, Number(dstRow.incoming) - it.quantity), updatedAt: new Date() })
              .where(eq(inventoryLevels.id, dstRow.id));
          }
          const srcLocked = await tx.execute(
            sql`SELECT id, on_hand FROM inventory_levels WHERE variant_id = ${it.variantId} AND location_id = ${tr.fromLocationId} FOR UPDATE`,
          );
          const srcRow = srcLocked[0] as { id: string; on_hand: number } | undefined;
          if (srcRow) {
            const beforeSrc = Number(srcRow.on_hand);
            await tx
              .update(inventoryLevels)
              .set({ onHand: beforeSrc + it.quantity, updatedAt: new Date() })
              .where(eq(inventoryLevels.id, srcRow.id));
            await tx.insert(inventoryMovements).values({
              workspaceId: tenant.workspaceId,
              storeId: tr.storeId,
              productId: variant?.productId || null,
              variantId: it.variantId,
              locationId: tr.fromLocationId,
              quantityChange: it.quantity,
              stockBefore: beforeSrc,
              stockAfter: beforeSrc + it.quantity,
              reason: `Transfer ${tr.transferNumber} cancelled (returned)`,
              referenceType: "transfer",
              referenceId: tr.id,
              actorId: tenant.userId,
            });
          }
        }
      }

      const [updated] = await tx
        .update(stockTransfers)
        .set({
          status: body.action === "receive" ? "received" : "cancelled",
          ...(body.action === "receive" ? { receivedAt: new Date() } : {}),
          updatedAt: new Date(),
        })
        .where(eq(stockTransfers.id, tr.id))
        .returning();

      return { success: true, transfer: updated };
    });
  }

  // --- PURCHASE ORDERS (Incoming Inventory) ---

  @Get("purchase-orders")
  @RequirePermissions("inventory:read")
  async listPurchaseOrders(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const scope = buildStoreScopeCondition(purchaseOrders.workspaceId, purchaseOrders.storeId, tenant);
      const [pos, poItems, locs, vendorRows, vars, prods] = await Promise.all([
        tx.select().from(purchaseOrders).where(scope).orderBy(desc(purchaseOrders.createdAt)).limit(100),
        tx.select().from(purchaseOrderItems).where(eq(purchaseOrderItems.workspaceId, tenant.workspaceId)),
        tx.select().from(inventoryLocations).where(eq(inventoryLocations.workspaceId, tenant.workspaceId)),
        tx.select().from(vendors).where(eq(vendors.workspaceId, tenant.workspaceId)),
        tx.select().from(productVariants).where(eq(productVariants.workspaceId, tenant.workspaceId)),
        tx.select().from(products).where(eq(products.workspaceId, tenant.workspaceId)),
      ]);

      const locById = new Map(locs.map((l) => [l.id, l]));
      const vendorById = new Map(vendorRows.map((v) => [v.id, v]));
      const varById = new Map(vars.map((v) => [v.id, v]));
      const prodById = new Map(prods.map((p) => [p.id, p]));
      const itemsByPo = new Map<string, typeof poItems>();
      for (const it of poItems) {
        itemsByPo.set(it.purchaseOrderId, [...(itemsByPo.get(it.purchaseOrderId) || []), it]);
      }

      return {
        success: true,
        purchaseOrders: pos.map((po) => ({
          ...po,
          totalCost: fromMinorUnits(po.totalCostMinor, po.currencyCode),
          locationName: locById.get(po.locationId)?.name || "Warehouse",
          vendorName: po.vendorId ? vendorById.get(po.vendorId)?.name || "Supplier" : "Unspecified Supplier",
          items: (itemsByPo.get(po.id) || []).map((it) => {
            const v = varById.get(it.variantId);
            const p = v ? prodById.get(v.productId) : undefined;
            return {
              ...it,
              unitCost: fromMinorUnits(it.unitCostMinor, po.currencyCode),
              sku: v?.sku || "",
              title: p ? `${p.title}${v && v.title !== "Default" ? ` (${v.title})` : ""}` : "SKU",
            };
          }),
        })),
      };
    });
  }

  @Post("purchase-orders")
  @RequirePermissions("inventory:adjust")
  async createPurchaseOrder(
    @CurrentTenant() tenant: TenantContext,
    @Body()
    body: {
      vendorId?: string | null;
      locationId?: string;
      expectedAt?: string;
      notes?: string;
      items?: Array<{ variantId: string; quantityOrdered: number; unitCost?: number }>;
    },
  ) {
    const validItems = (Array.isArray(body.items) ? body.items : []).filter(
      (i) => i.variantId && Number(i.quantityOrdered) > 0,
    );
    if (!validItems.length) throw new BadRequestException("At least one PO line item is required.");

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const store = await this.resolveStore(tx, tenant);
      const cur = store.currencyCode;
      let locId = body.locationId;
      if (!locId) {
        const [defLoc] = await tx
          .select()
          .from(inventoryLocations)
          .where(and(eq(inventoryLocations.storeId, store.id), eq(inventoryLocations.isDefault, true)))
          .limit(1);
        locId = defLoc?.id;
      }
      if (!locId) throw new BadRequestException("Target warehouse location is required.");

      const [loc] = await tx
        .select()
        .from(inventoryLocations)
        .where(and(eq(inventoryLocations.id, locId), eq(inventoryLocations.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!loc) throw new BadRequestException("Warehouse location not found.");
      assertStoreAllowed(tenant, loc.storeId);

      const poNumber = `PO-${Date.now().toString(36).toUpperCase()}`;
      let totalCostMinor = 0;
      const prepared = validItems.map((it) => {
        const qty = Math.round(Number(it.quantityOrdered));
        const unitCostMinor = toMinorUnits(Math.max(0, Number(it.unitCost || 0)), cur);
        totalCostMinor += qty * unitCostMinor;
        return { variantId: it.variantId, qty, unitCostMinor };
      });

      const [po] = await tx
        .insert(purchaseOrders)
        .values({
          workspaceId: tenant.workspaceId,
          storeId: loc.storeId,
          poNumber,
          vendorId: body.vendorId || null,
          locationId: loc.id,
          status: "ordered",
          currencyCode: cur,
          totalCostMinor,
          expectedAt: body.expectedAt ? new Date(body.expectedAt) : null,
          notes: String(body.notes || "").slice(0, 500),
          createdBy: tenant.userId,
        })
        .returning();

      for (const item of prepared.sort((a, b) => a.variantId.localeCompare(b.variantId))) {
        await tx.insert(purchaseOrderItems).values({
          workspaceId: tenant.workspaceId,
          purchaseOrderId: po.id,
          variantId: item.variantId,
          quantityOrdered: item.qty,
          quantityReceived: 0,
          unitCostMinor: item.unitCostMinor,
        });

        const locked = await tx.execute(
          sql`SELECT id, incoming FROM inventory_levels WHERE variant_id = ${item.variantId} AND location_id = ${loc.id} FOR UPDATE`,
        );
        const lv = locked[0] as { id: string; incoming: number } | undefined;
        if (lv) {
          await tx
            .update(inventoryLevels)
            .set({ incoming: Number(lv.incoming) + item.qty, updatedAt: new Date() })
            .where(eq(inventoryLevels.id, lv.id));
        } else {
          await tx.insert(inventoryLevels).values({
            workspaceId: tenant.workspaceId,
            storeId: loc.storeId,
            variantId: item.variantId,
            locationId: loc.id,
            onHand: 0,
            incoming: item.qty,
          });
        }
      }

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: loc.storeId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "inventory.po_created",
          entityType: "purchase_order",
          entityId: po.id,
          newValue: { poNumber, totalCostMinor, location: loc.name },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return { success: true, purchaseOrder: po };
    });
  }

  @Post("purchase-orders/:id/receive")
  @RequirePermissions("inventory:adjust")
  async receivePurchaseOrder(
    @CurrentTenant() tenant: TenantContext,
    @Param("id") poId: string,
    @Body() body?: { items?: Array<{ itemId?: string; variantId?: string; receiveQuantity: number }> },
  ) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      await tx.execute(
        sql`SELECT id, status FROM purchase_orders WHERE id = ${poId} AND workspace_id = ${tenant.workspaceId} FOR UPDATE`,
      );
      const [po] = await tx
        .select()
        .from(purchaseOrders)
        .where(and(eq(purchaseOrders.id, poId), eq(purchaseOrders.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!po) throw new BadRequestException("Purchase order not found.");
      assertStoreAllowed(tenant, po.storeId);
      if (po.status === "received" || po.status === "cancelled") {
        throw new BadRequestException(`Purchase order is already "${po.status}".`);
      }

      const items = await tx
        .select()
        .from(purchaseOrderItems)
        .where(eq(purchaseOrderItems.purchaseOrderId, po.id));

      const overrideMap = new Map<string, number>();
      if (Array.isArray(body?.items)) {
        for (const row of body.items) {
          const key = row.itemId || row.variantId;
          if (key) overrideMap.set(key, Math.max(0, Math.round(Number(row.receiveQuantity))));
        }
      }

      for (const it of items.sort((a, b) => a.variantId.localeCompare(b.variantId))) {
        const remaining = Math.max(0, it.quantityOrdered - it.quantityReceived);
        const requested = overrideMap.has(it.id)
          ? overrideMap.get(it.id)!
          : overrideMap.has(it.variantId)
            ? overrideMap.get(it.variantId)!
            : remaining;
        const qtyRecv = Math.min(remaining, requested);
        if (qtyRecv <= 0) continue;

        const [variant] = await tx.select().from(productVariants).where(eq(productVariants.id, it.variantId)).limit(1);
        const locked = await tx.execute(
          sql`SELECT id, on_hand, incoming FROM inventory_levels WHERE variant_id = ${it.variantId} AND location_id = ${po.locationId} FOR UPDATE`,
        );
        const lv = locked[0] as { id: string; on_hand: number; incoming: number } | undefined;
        const before = Number(lv?.on_hand ?? 0);
        const after = before + qtyRecv;
        const nextIncoming = Math.max(0, Number(lv?.incoming ?? 0) - qtyRecv);

        if (lv) {
          await tx
            .update(inventoryLevels)
            .set({ onHand: after, incoming: nextIncoming, updatedAt: new Date() })
            .where(eq(inventoryLevels.id, lv.id));
        } else {
          await tx.insert(inventoryLevels).values({
            workspaceId: tenant.workspaceId,
            storeId: po.storeId,
            variantId: it.variantId,
            locationId: po.locationId,
            onHand: after,
            incoming: 0,
          });
        }

        if (it.unitCostMinor > 0 && variant) {
          await tx.update(productVariants).set({ costMinor: it.unitCostMinor }).where(eq(productVariants.id, variant.id));
        }

        await tx
          .update(purchaseOrderItems)
          .set({ quantityReceived: it.quantityReceived + qtyRecv })
          .where(eq(purchaseOrderItems.id, it.id));

        await tx.insert(inventoryMovements).values({
          workspaceId: tenant.workspaceId,
          storeId: po.storeId,
          productId: variant?.productId || null,
          variantId: it.variantId,
          locationId: po.locationId,
          quantityChange: qtyRecv,
          stockBefore: before,
          stockAfter: after,
          reason: `Received ${po.poNumber}`,
          referenceType: "purchase_order",
          referenceId: po.id,
          actorId: tenant.userId,
        });
      }

      const refreshedItems = await tx
        .select()
        .from(purchaseOrderItems)
        .where(eq(purchaseOrderItems.purchaseOrderId, po.id));
      const allReceived = refreshedItems.every((i) => i.quantityReceived >= i.quantityOrdered);
      const anyReceived = refreshedItems.some((i) => i.quantityReceived > 0);
      const nextStatus = allReceived ? "received" : anyReceived ? "partial" : po.status;

      const [updated] = await tx
        .update(purchaseOrders)
        .set({
          status: nextStatus,
          ...(allReceived ? { receivedAt: new Date() } : {}),
          updatedAt: new Date(),
        })
        .where(eq(purchaseOrders.id, po.id))
        .returning();

      return { success: true, purchaseOrder: updated };
    });
  }

  @Post("purchase-orders/:id/cancel")
  @RequirePermissions("inventory:adjust")
  async cancelPurchaseOrder(@CurrentTenant() tenant: TenantContext, @Param("id") poId: string) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      await tx.execute(
        sql`SELECT id, status FROM purchase_orders WHERE id = ${poId} AND workspace_id = ${tenant.workspaceId} FOR UPDATE`,
      );
      const [po] = await tx
        .select()
        .from(purchaseOrders)
        .where(and(eq(purchaseOrders.id, poId), eq(purchaseOrders.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!po) throw new BadRequestException("Purchase order not found.");
      assertStoreAllowed(tenant, po.storeId);
      if (po.status === "received" || po.status === "cancelled") {
        throw new BadRequestException(`Cannot cancel purchase order in status "${po.status}".`);
      }

      const items = await tx
        .select()
        .from(purchaseOrderItems)
        .where(eq(purchaseOrderItems.purchaseOrderId, po.id));

      for (const it of items) {
        const unreceived = Math.max(0, it.quantityOrdered - it.quantityReceived);
        if (unreceived <= 0) continue;
        const locked = await tx.execute(
          sql`SELECT id, incoming FROM inventory_levels WHERE variant_id = ${it.variantId} AND location_id = ${po.locationId} FOR UPDATE`,
        );
        const lv = locked[0] as { id: string; incoming: number } | undefined;
        if (lv) {
          await tx
            .update(inventoryLevels)
            .set({ incoming: Math.max(0, Number(lv.incoming) - unreceived), updatedAt: new Date() })
            .where(eq(inventoryLevels.id, lv.id));
        }
      }

      const [updated] = await tx
        .update(purchaseOrders)
        .set({ status: "cancelled", updatedAt: new Date() })
        .where(eq(purchaseOrders.id, po.id))
        .returning();
      return { success: true, purchaseOrder: updated };
    });
  }
}
