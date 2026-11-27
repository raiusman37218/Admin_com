import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from "@nestjs/common";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { fromMinorUnits, hasPermission, parseCsv, toMinorUnits } from "@commerce-os/shared";
import { DatabaseService } from "../../db";
import {
  categories,
  inventoryLevels,
  inventoryLocations,
  inventoryMovements,
  orderItems,
  products,
  productVariants,
  stores,
} from "../../db/schema";
import { AuditService } from "../../common/audit.service";
import { RedisService } from "../../common/redis.service";
import { CurrentTenant, TenantContext } from "../../common/decorators/current-tenant.decorator";
import { RequirePermissions } from "../../common/decorators/permissions.decorator";
import { assertStoreAllowed, buildStoreScopeCondition } from "../../common/tenant-scope";
import { ProductAiService } from "./product-ai.service";

const DetectProductAiBodySchema = z.object({
  imageBase64: z.string().max(22_000_000).optional(),
  imageUrl: z.string().max(2048).optional(),
  title: z.string().max(500).optional(),
  description: z.string().max(4000).optional(),
  candidateCategories: z.array(z.string().max(120)).max(80).optional(),
});

const CategorySchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(120),
  slug: z.string().trim().max(140).optional(),
  description: z.string().max(1000).optional().default(""),
  image: z.string().max(1000).optional().default(""),
  parentId: z.string().uuid().nullable().optional(),
  status: z.enum(["active", "draft", "archived", "Active", "Draft", "Archived"]).optional().default("active"),
  sortOrder: z.coerce.number().int().optional().default(100),
});

function slugify(v: string): string {
  return (
    String(v || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || `item-${Date.now().toString(36)}`
  );
}

@Controller("api/v1")
export class CatalogController {
  constructor(
    private readonly dbService: DatabaseService,
    private readonly audit: AuditService,
    private readonly redis: RedisService,
    private readonly productAi: ProductAiService,
  ) {}

  @Get("catalog/ai-status")
  @RequirePermissions("products:read")
  getProductAiStatus() {
    return this.productAi.getStatus();
  }

  @Post("catalog/ai-detect")
  @RequirePermissions("products:write")
  async detectProductAiAttributes(
    @CurrentTenant() tenant: TenantContext,
    @Body() body: unknown,
  ) {
    const parsed = DetectProductAiBodySchema.safeParse(body ?? {});
    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
      throw new BadRequestException(`Invalid AI detection payload: ${msg}`);
    }
    const result = await this.productAi.detectProductAttributes(parsed.data);
    if (result.ok) {
      await this.audit.log({
        workspaceId: tenant.workspaceId,
        storeId: tenant.storeId ?? null,
        actorId: tenant.userId,
        actorRole: tenant.roleSlug,
        action: "catalog.product_ai_detected",
        entityType: "product_ai",
        entityId: tenant.storeId || tenant.workspaceId,
        newValue: {
          provider: result.provider,
          model: result.model,
          primaryColor: result.primaryColor,
          confidence: result.confidence,
          suggestedCategory: result.suggestedCategory,
        },
      });
    }
    return result;
  }

  private async resolveStore(
    tx: Parameters<Parameters<DatabaseService["withTenant"]>[1]>[0],
    tenant: TenantContext,
    requestedStoreId?: string,
  ) {
    const candidateId = requestedStoreId || tenant.storeId;
    if (candidateId) {
      assertStoreAllowed(tenant, candidateId);
      const [store] = await tx
        .select()
        .from(stores)
        .where(and(eq(stores.id, candidateId), eq(stores.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!store) throw new BadRequestException("Requested store not found in workspace.");
      return store;
    }

    if (tenant.allowedStoreIds !== null) {
      if (!tenant.allowedStoreIds.length) {
        throw new ForbiddenException("You do not have access to any active store.");
      }
      const [store] = await tx
        .select()
        .from(stores)
        .where(and(eq(stores.workspaceId, tenant.workspaceId), inArray(stores.id, tenant.allowedStoreIds)))
        .limit(1);
      if (!store) throw new BadRequestException("No accessible active store found in workspace.");
      return store;
    }

    const [store] = await tx
      .select()
      .from(stores)
      .where(eq(stores.workspaceId, tenant.workspaceId))
      .limit(1);
    if (!store) throw new BadRequestException("No active store found in workspace.");
    return store;
  }

  private async resolveDefaultLocation(
    tx: Parameters<Parameters<DatabaseService["withTenant"]>[1]>[0],
    workspaceId: string,
    storeId: string,
    requestedLocationId?: string,
  ) {
    if (requestedLocationId) {
      const [found] = await tx
        .select()
        .from(inventoryLocations)
        .where(
          and(
            eq(inventoryLocations.id, requestedLocationId),
            eq(inventoryLocations.workspaceId, workspaceId),
            eq(inventoryLocations.storeId, storeId),
          ),
        )
        .limit(1);
      if (found) return found;
    }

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

  // --- PRODUCTS & NORMALIZED VARIANTS ---

  @Get("catalog")
  @RequirePermissions("products:read")
  async listCatalog(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const prodScope = buildStoreScopeCondition(products.workspaceId, products.storeId, tenant);
      const variantScope = buildStoreScopeCondition(productVariants.workspaceId, productVariants.storeId, tenant);
      const levelScope = buildStoreScopeCondition(inventoryLevels.workspaceId, inventoryLevels.storeId, tenant);
      const movementScope = buildStoreScopeCondition(inventoryMovements.workspaceId, inventoryMovements.storeId, tenant);

      const [prodRows, variantRows, levelRows, movementRows] = await Promise.all([
        tx.select().from(products).where(prodScope).orderBy(desc(products.createdAt)),
        tx.select().from(productVariants).where(variantScope),
        tx.select().from(inventoryLevels).where(levelScope),
        tx.select().from(inventoryMovements).where(movementScope).orderBy(desc(inventoryMovements.createdAt)).limit(100),
      ]);

      const levelByVariant = new Map<
        string,
        { onHand: number; reserved: number; incoming: number; damaged: number; lowStockThreshold: number }
      >();
      for (const lv of levelRows) {
        const cur = levelByVariant.get(lv.variantId) || {
          onHand: 0,
          reserved: 0,
          incoming: 0,
          damaged: 0,
          lowStockThreshold: lv.lowStockThreshold,
        };
        cur.onHand += lv.onHand;
        cur.reserved += lv.reserved;
        cur.incoming += lv.incoming;
        cur.damaged += lv.damaged;
        cur.lowStockThreshold = Math.min(cur.lowStockThreshold, lv.lowStockThreshold);
        levelByVariant.set(lv.variantId, cur);
      }

      const variantsByProduct = new Map<string, typeof variantRows>();
      for (const v of variantRows) {
        variantsByProduct.set(v.productId, [...(variantsByProduct.get(v.productId) || []), v]);
      }

      const formatted = prodRows.map((p) => {
        const vars = variantsByProduct.get(p.id) || [];
        const totalOnHand = vars.reduce((s, v) => s + (levelByVariant.get(v.id)?.onHand || 0), 0);
        const totalReserved = vars.reduce((s, v) => s + (levelByVariant.get(v.id)?.reserved || 0), 0);
        const totalIncoming = vars.reduce((s, v) => s + (levelByVariant.get(v.id)?.incoming || 0), 0);
        const totalDamaged = vars.reduce((s, v) => s + (levelByVariant.get(v.id)?.damaged || 0), 0);
        const totalAvailable = Math.max(0, totalOnHand - totalReserved);
        const threshold = vars[0] ? levelByVariant.get(vars[0].id)?.lowStockThreshold ?? 5 : 5;
        const attrs = (p.attributes || {}) as Record<string, unknown>;

        return {
          id: p.id,
          storeId: p.storeId,
          name: p.title,
          title: p.title,
          slug: p.slug,
          productType: p.productType || "variable",
          brand: p.brand || "",
          seoTitle: p.seoTitle || "",
          seoDescription: p.seoDescription || "",
          weightGrams: p.weightGrams ?? null,
          dimensions: p.dimensions || {},
          optionsSchema: p.optionsSchema || [],
          bundleItems: p.bundleItems || [],
          description: p.description,
          category: String(attrs.category || "Uncategorized"),
          categories: Array.isArray(attrs.categories) ? attrs.categories : [String(attrs.category || "Uncategorized")],
          subcategory: String(attrs.subcategory || ""),
          collection: String(attrs.collection || ""),
          articleNumber: p.skuPrefix || vars[0]?.sku || "",
          sku: vars[0]?.sku || p.skuPrefix || "",
          barcode: vars[0]?.barcode || "",
          currencyCode: p.currencyCode,
          price: fromMinorUnits(p.basePriceMinor, p.currencyCode),
          priceMinor: p.basePriceMinor,
          compareAtPrice: p.compareAtMinor ? fromMinorUnits(p.compareAtMinor, p.currencyCode) : 0,
          costTotalPkr: fromMinorUnits(p.costTotalMinor, p.currencyCode),
          costTotal: fromMinorUnits(p.costTotalMinor, p.currencyCode),
          cost_breakdown: p.costBreakdown,
          delivery_fee_mode: String(attrs.delivery_fee_mode || "default"),
          delivery_fee_pkr: Number(attrs.delivery_fee_pkr || 0),
          stock: totalOnHand,
          onHand: totalOnHand,
          reserved: totalReserved,
          available: totalAvailable,
          incoming: totalIncoming,
          damaged: totalDamaged,
          lowStockThreshold: threshold,
          sizes: Array.isArray(attrs.sizes) ? attrs.sizes : [],
          colors: Array.isArray(attrs.colors) ? attrs.colors : [],
          colorHexMap: attrs.colorHexMap || {},
          colorImages: attrs.colorImages || {},
          tags: Array.isArray(attrs.tags) ? attrs.tags : [],
          images: p.mediaUrls || [],
          image: p.mediaUrls?.[0] || "/brand-mark.svg",
          status: p.status === "active" ? "Active" : p.status === "archived" ? "Archived" : "Draft",
          isNew: p.isNew,
          isBestseller: p.isBestseller,
          variants: vars.map((v) => {
            const lv = levelByVariant.get(v.id) || {
              onHand: 0,
              reserved: 0,
              incoming: 0,
              damaged: 0,
              lowStockThreshold: 5,
            };
            return {
              id: v.id,
              sku: v.sku,
              barcode: v.barcode || "",
              title: v.title,
              options: v.options,
              size: v.options?.size || "",
              color: v.options?.color || "",
              weightGrams: v.weightGrams ?? p.weightGrams ?? null,
              price: fromMinorUnits(v.priceMinor, p.currencyCode),
              cost: fromMinorUnits(v.costMinor, p.currencyCode),
              stock: lv.onHand,
              onHand: lv.onHand,
              reserved: lv.reserved,
              available: Math.max(0, lv.onHand - lv.reserved),
              incoming: lv.incoming,
              damaged: lv.damaged,
              lowStockThreshold: lv.lowStockThreshold,
            };
          }),
          createdAt: p.createdAt,
        };
      });

      return {
        success: true,
        products: formatted,
        movements: movementRows.map((m) => ({
          id: m.id,
          product_id: m.productId,
          variant_id: m.variantId,
          location_id: m.locationId,
          quantity_change: m.quantityChange,
          stock_before: m.stockBefore,
          stock_after: m.stockAfter,
          reason: m.reason,
          reference_type: m.referenceType,
          reference_id: m.referenceId,
          created_at: m.createdAt,
        })),
      };
    });
  }

  /**
   * Separate HTTP method handlers (fixes BUG-01 stacked decorator bug where @Put overwrote @Post).
   */
  @Post("catalog")
  @RequirePermissions("products:write")
  async createProductPost(
    @CurrentTenant() tenant: TenantContext,
    @Body() body: { product?: Record<string, unknown>; stock?: number; lowStockThreshold?: number; storeId?: string },
  ) {
    return this.handleCreateProduct(tenant, body);
  }

  @Put("catalog")
  @RequirePermissions("products:write")
  async createProductPut(
    @CurrentTenant() tenant: TenantContext,
    @Body() body: { product?: Record<string, unknown>; stock?: number; lowStockThreshold?: number; storeId?: string },
  ) {
    return this.handleCreateProduct(tenant, body);
  }

  private async handleCreateProduct(
    tenant: TenantContext,
    body: { product?: Record<string, unknown>; stock?: number; lowStockThreshold?: number; storeId?: string },
  ) {
    const p = body.product || (body as Record<string, unknown>);
    const title = String(p.title || p.name || "").trim();
    if (!title) throw new BadRequestException("Product title is required.");

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const store = await this.resolveStore(tx, tenant, body.storeId || (p.storeId as string | undefined));
      const loc = await this.resolveDefaultLocation(tx, tenant.workspaceId, store.id);
      const currency = String(p.currencyCode || store.currencyCode);
      const priceMinor = toMinorUnits(Number(p.price ?? 0), currency);
      const compareAtRaw = Number(p.compareAtPrice ?? p.compare_at_price ?? 0);
      const compareAtMinor = compareAtRaw > 0 ? toMinorUnits(compareAtRaw, currency) : null;
      const costTotalMinor = toMinorUnits(
        Number(p.costTotal ?? p.cost_total_pkr ?? p.costTotalPkr ?? 0),
        currency,
      );
      const skuBase = String(
        p.articleNumber || p.article_number || p.sku || `SKU-${Date.now().toString(36).toUpperCase()}`,
      ).trim();
      const statusRaw = String(p.status || "active").toLowerCase();
      const status = statusRaw === "archived" ? "archived" : statusRaw === "draft" ? "draft" : "active";

      const mediaUrls = Array.isArray(p.images)
        ? (p.images as string[]).filter(Boolean)
        : typeof p.img === "string"
          ? (() => {
              try {
                const parsed = JSON.parse(p.img);
                return Array.isArray(parsed) ? parsed.filter(Boolean) : [p.img];
              } catch {
                return p.img ? [p.img] : [];
              }
            })()
          : [];

      const [created] = await tx
        .insert(products)
        .values({
          workspaceId: tenant.workspaceId,
          storeId: store.id,
          title,
          slug: `${slugify(title)}-${Date.now().toString(36).slice(-4)}`,
          productType: ["simple", "variable", "digital", "bundle"].includes(String(p.productType || "").toLowerCase())
            ? String(p.productType).toLowerCase()
            : "variable",
          brand: String(p.brand || "").trim().slice(0, 120),
          skuPrefix: skuBase,
          description: String(p.description || ""),
          seoTitle: String(p.seoTitle || "").trim().slice(0, 200),
          seoDescription: String(p.seoDescription || "").trim().slice(0, 500),
          weightGrams: p.weightGrams !== undefined && p.weightGrams !== "" ? Math.max(0, Math.round(Number(p.weightGrams))) : null,
          dimensions: (typeof p.dimensions === "object" && p.dimensions ? p.dimensions : {}) as Record<string, unknown>,
          optionsSchema: Array.isArray(p.optionsSchema) ? (p.optionsSchema as Array<{ name: string; values: string[] }>) : [],
          bundleItems: Array.isArray(p.bundleItems) ? (p.bundleItems as Array<{ variantId: string; quantity: number }>) : [],
          status,
          isNew: Boolean(p.isNew ?? p.is_new ?? p.new),
          isBestseller: Boolean(p.isBestseller ?? p.is_bestseller ?? p.bestseller ?? p.bestsellere),
          currencyCode: currency,
          basePriceMinor: priceMinor,
          compareAtMinor,
          costTotalMinor,
          costBreakdown: (typeof p.cost_breakdown === "object" && p.cost_breakdown ? p.cost_breakdown : {}) as Record<
            string,
            number
          >,
          mediaUrls,
          attributes: {
            category: p.category || "Uncategorized",
            categories: Array.isArray(p.categories) ? p.categories : [p.category || "Uncategorized"],
            subcategory: p.subcategory || "",
            collection: p.collection || "",
            sizes: Array.isArray(p.sizes) ? p.sizes : [],
            colors: Array.isArray(p.colors) ? p.colors : [],
            colorHexMap: p.colorHexMap || {},
            colorImages: p.colorImages || {},
            tags: Array.isArray(p.tags) ? p.tags : [],
            delivery_fee_mode: p.delivery_fee_mode || "default",
            delivery_fee_pkr: Number(p.delivery_fee_pkr || 0),
          },
        })
        .returning();

      const incomingVariants =
        Array.isArray(p.variants) && p.variants.length
          ? (p.variants as Array<Record<string, unknown>>)
          : [{ sku: skuBase, title: "Default", options: {}, price: p.price, stock: body.stock ?? p.stock ?? 0 }];

      const lowStockThreshold = Math.max(0, Number(body.lowStockThreshold ?? p.lowStockThreshold ?? 5));

      for (let i = 0; i < incomingVariants.length; i++) {
        const v = incomingVariants[i];
        const vSku = String(v.sku || `${skuBase}-${i + 1}`).trim();
        const vQty = Math.max(0, Number(v.stock ?? v.quantity ?? (i === 0 ? body.stock ?? 0 : 0)));
        const [variant] = await tx
          .insert(productVariants)
          .values({
            workspaceId: tenant.workspaceId,
            storeId: store.id,
            productId: created.id,
            sku: vSku,
            barcode: v.barcode ? String(v.barcode).trim() : p.barcode ? String(p.barcode).trim() : null,
            title: String(v.title || [v.color, v.size].filter(Boolean).join(" / ") || "Default"),
            options: (v.options as Record<string, string>) || {
              ...(v.size ? { size: String(v.size) } : {}),
              ...(v.color ? { color: String(v.color) } : {}),
            },
            weightGrams: v.weightGrams !== undefined ? Math.max(0, Math.round(Number(v.weightGrams))) : null,
            priceMinor: v.price !== undefined ? toMinorUnits(Number(v.price), currency) : priceMinor,
            costMinor: v.cost !== undefined ? toMinorUnits(Number(v.cost), currency) : costTotalMinor,
          })
          .returning();

        await tx.insert(inventoryLevels).values({
          workspaceId: tenant.workspaceId,
          storeId: store.id,
          variantId: variant.id,
          locationId: loc.id,
          onHand: vQty,
          reserved: 0,
          incoming: 0,
          damaged: 0,
          lowStockThreshold,
        });

        if (vQty > 0) {
          await tx.insert(inventoryMovements).values({
            workspaceId: tenant.workspaceId,
            storeId: store.id,
            productId: created.id,
            variantId: variant.id,
            locationId: loc.id,
            quantityChange: vQty,
            stockBefore: 0,
            stockAfter: vQty,
            reason: "Initial stock",
            referenceType: "manual",
            actorId: tenant.userId,
          });
        }
      }

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: store.id,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "product.created",
          entityType: "product",
          entityId: created.id,
          newValue: { title: created.title, skuPrefix: created.skuPrefix },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      await this.redis.publishTenantEvent({
        id: tenant.requestId,
        workspaceId: tenant.workspaceId,
        storeId: store.id,
        type: "catalog.updated",
        payload: { productId: created.id },
        occurredAt: new Date().toISOString(),
      });

      return { success: true, result: created };
    });
  }

  /**
   * Handles both product metadata edits (`products:write`) and variant-level stock
   * adjustments (`inventory:adjust`) with `FOR UPDATE` row-level locking.
   */
  @Patch("catalog")
  async updateOrAdjustCatalog(
    @CurrentTenant() tenant: TenantContext,
    @Body() body: Record<string, unknown>,
  ) {
    const productId = String(body.productId || "").trim();
    if (!productId) throw new BadRequestException("productId is required.");

    if (body.action === "adjust") {
      if (!hasPermission(tenant.roleSlug, tenant.permissions, "inventory:adjust", tenant.isPlatformSuperAdmin)) {
        throw new ForbiddenException("Missing required permission: inventory:adjust");
      }

      return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
        const [prod] = await tx
          .select()
          .from(products)
          .where(and(eq(products.id, productId), eq(products.workspaceId, tenant.workspaceId)))
          .limit(1);
        if (!prod) throw new BadRequestException("Product not found.");
        assertStoreAllowed(tenant, prod.storeId);

        const allVariants = await tx
          .select()
          .from(productVariants)
          .where(and(eq(productVariants.productId, productId), eq(productVariants.workspaceId, tenant.workspaceId)));
        if (!allVariants.length) throw new BadRequestException("Product variant not found.");

        const loc = await this.resolveDefaultLocation(
          tx,
          tenant.workspaceId,
          prod.storeId,
          body.locationId ? String(body.locationId) : undefined,
        );

        const reason = String(body.reason || "Manual adjustment").slice(0, 200);
        const requestedVariants = Array.isArray(body.variants)
          ? (body.variants as Array<Record<string, unknown>>)
          : null;

        // Build per-variant adjustment plan
        const targets: Array<{
          variantId: string;
          setStock?: number;
          change?: number;
          lowStockThreshold?: number;
          incoming?: number;
          damaged?: number;
        }> = [];

        if (requestedVariants && requestedVariants.length > 0) {
          for (const rv of requestedVariants) {
            const match =
              allVariants.find((v) => v.id === rv.id || v.id === rv.variantId) ||
              allVariants.find((v) => rv.sku && v.sku === String(rv.sku)) ||
              allVariants.find(
                (v) =>
                  (rv.size || rv.color) &&
                  String(v.options?.size || "") === String(rv.size || "") &&
                  String(v.options?.color || "") === String(rv.color || ""),
              );
            if (!match) continue;
            targets.push({
              variantId: match.id,
              ...(rv.setStock !== undefined || rv.stock !== undefined
                ? { setStock: Number(rv.setStock ?? rv.stock) }
                : {}),
              ...(rv.change !== undefined ? { change: Number(rv.change) } : {}),
              ...(rv.lowStockThreshold !== undefined ? { lowStockThreshold: Number(rv.lowStockThreshold) } : {}),
              ...(rv.incoming !== undefined ? { incoming: Math.max(0, Number(rv.incoming)) } : {}),
              ...(rv.damaged !== undefined ? { damaged: Math.max(0, Number(rv.damaged)) } : {}),
            });
          }
        } else {
          const singleVariant =
            (body.variantId ? allVariants.find((v) => v.id === String(body.variantId)) : allVariants[0]) ||
            allVariants[0];
          targets.push({
            variantId: singleVariant.id,
            ...(body.setStock !== undefined ? { setStock: Number(body.setStock) } : {}),
            ...(body.change !== undefined ? { change: Number(body.change) } : {}),
            ...(body.lowStockThreshold !== undefined ? { lowStockThreshold: Number(body.lowStockThreshold) } : {}),
            ...(body.incoming !== undefined ? { incoming: Math.max(0, Number(body.incoming)) } : {}),
            ...(body.damaged !== undefined ? { damaged: Math.max(0, Number(body.damaged)) } : {}),
          });
        }

        // Sort deterministically by variantId to avoid lock-ordering deadlocks
        targets.sort((a, b) => a.variantId.localeCompare(b.variantId));

        let totalBefore = 0;
        let totalAfter = 0;
        const adjustedVariants: Array<{ variantId: string; stockBefore: number; stockAfter: number }> = [];

        for (const t of targets) {
          const locked = await tx.execute(
            sql`SELECT id, on_hand, reserved, incoming, damaged, low_stock_threshold FROM inventory_levels WHERE variant_id = ${t.variantId} AND location_id = ${loc.id} FOR UPDATE`,
          );
          const row = locked[0] as
            | {
                id: string;
                on_hand: number;
                reserved: number;
                incoming: number;
                damaged: number;
                low_stock_threshold: number;
              }
            | undefined;

          const before = Number(row?.on_hand ?? 0);
          const after =
            t.setStock !== undefined
              ? Math.max(0, Math.round(t.setStock))
              : Math.max(0, before + Math.round(t.change ?? 0));
          const delta = after - before;
          const threshold =
            t.lowStockThreshold !== undefined
              ? Math.max(0, Math.round(t.lowStockThreshold))
              : Number(row?.low_stock_threshold ?? 5);
          const nextIncoming = t.incoming !== undefined ? Math.round(t.incoming) : Number(row?.incoming ?? 0);
          const nextDamaged = t.damaged !== undefined ? Math.round(t.damaged) : Number(row?.damaged ?? 0);

          if (row) {
            await tx
              .update(inventoryLevels)
              .set({
                onHand: after,
                lowStockThreshold: threshold,
                incoming: nextIncoming,
                damaged: nextDamaged,
                updatedAt: new Date(),
              })
              .where(eq(inventoryLevels.id, row.id));
          } else {
            await tx.insert(inventoryLevels).values({
              workspaceId: tenant.workspaceId,
              storeId: prod.storeId,
              variantId: t.variantId,
              locationId: loc.id,
              onHand: after,
              reserved: 0,
              incoming: nextIncoming,
              damaged: nextDamaged,
              lowStockThreshold: threshold,
            });
          }

          if (delta !== 0) {
            await tx.insert(inventoryMovements).values({
              workspaceId: tenant.workspaceId,
              storeId: prod.storeId,
              productId,
              variantId: t.variantId,
              locationId: loc.id,
              quantityChange: delta,
              stockBefore: before,
              stockAfter: after,
              reason,
              referenceType: "manual",
              actorId: tenant.userId,
            });
          }

          totalBefore += before;
          totalAfter += after;
          adjustedVariants.push({ variantId: t.variantId, stockBefore: before, stockAfter: after });
        }

        await this.audit.log(
          {
            workspaceId: tenant.workspaceId,
            storeId: prod.storeId,
            actorId: tenant.userId,
            actorRole: tenant.roleSlug,
            action: "inventory.adjusted",
            entityType: "product",
            entityId: productId,
            newValue: { reason, variants: adjustedVariants },
            requestId: tenant.requestId,
            ipAddress: tenant.ipAddress,
          },
          tx,
        );

        await this.redis.publishTenantEvent({
          id: tenant.requestId,
          workspaceId: tenant.workspaceId,
          storeId: prod.storeId,
          type: "inventory.updated",
          payload: { productId, stockAfter: totalAfter, variants: adjustedVariants },
          occurredAt: new Date().toISOString(),
        });

        return {
          success: true,
          result: { productId, stockBefore: totalBefore, stockAfter: totalAfter, variants: adjustedVariants },
        };
      });
    }

    if (!hasPermission(tenant.roleSlug, tenant.permissions, "products:write", tenant.isPlatformSuperAdmin)) {
      throw new ForbiddenException("Missing required permission: products:write");
    }

    const p = (body.product || {}) as Record<string, unknown>;
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [existing] = await tx
        .select()
        .from(products)
        .where(and(eq(products.id, productId), eq(products.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!existing) throw new BadRequestException("Product not found.");
      assertStoreAllowed(tenant, existing.storeId);

      const currency = existing.currencyCode;
      const existingAttrs = (existing.attributes || {}) as Record<string, unknown>;
      const statusRaw = p.status !== undefined ? String(p.status).toLowerCase() : existing.status;

      const mediaUrls = Array.isArray(p.images)
        ? (p.images as string[]).filter(Boolean)
        : typeof p.img === "string"
          ? (() => {
              try {
                const parsed = JSON.parse(p.img);
                return Array.isArray(parsed) ? parsed.filter(Boolean) : [p.img];
              } catch {
                return p.img ? [p.img] : existing.mediaUrls;
              }
            })()
          : undefined;

      const [updated] = await tx
        .update(products)
        .set({
          ...(p.name || p.title ? { title: String(p.title || p.name).trim() } : {}),
          ...(p.productType && ["simple", "variable", "digital", "bundle"].includes(String(p.productType).toLowerCase())
            ? { productType: String(p.productType).toLowerCase() }
            : {}),
          ...(p.brand !== undefined ? { brand: String(p.brand).trim().slice(0, 120) } : {}),
          ...(p.seoTitle !== undefined ? { seoTitle: String(p.seoTitle).trim().slice(0, 200) } : {}),
          ...(p.seoDescription !== undefined ? { seoDescription: String(p.seoDescription).trim().slice(0, 500) } : {}),
          ...(p.weightGrams !== undefined
            ? { weightGrams: p.weightGrams === "" || p.weightGrams === null ? null : Math.max(0, Math.round(Number(p.weightGrams))) }
            : {}),
          ...(p.dimensions && typeof p.dimensions === "object" ? { dimensions: p.dimensions as Record<string, unknown> } : {}),
          ...(Array.isArray(p.optionsSchema) ? { optionsSchema: p.optionsSchema as Array<{ name: string; values: string[] }> } : {}),
          ...(Array.isArray(p.bundleItems) ? { bundleItems: p.bundleItems as Array<{ variantId: string; quantity: number }> } : {}),
          ...(p.description !== undefined ? { description: String(p.description) } : {}),
          ...(p.articleNumber !== undefined || p.article_number !== undefined || p.sku !== undefined
            ? { skuPrefix: String(p.articleNumber ?? p.article_number ?? p.sku ?? existing.skuPrefix).trim() }
            : {}),
          ...(p.isNew !== undefined || p.is_new !== undefined || p.new !== undefined
            ? { isNew: Boolean(p.isNew ?? p.is_new ?? p.new) }
            : {}),
          ...(p.isBestseller !== undefined || p.is_bestseller !== undefined || p.bestseller !== undefined
            ? { isBestseller: Boolean(p.isBestseller ?? p.is_bestseller ?? p.bestseller) }
            : {}),
          ...(p.price !== undefined ? { basePriceMinor: toMinorUnits(Number(p.price), currency) } : {}),
          ...(p.compareAtPrice !== undefined || p.compare_at_price !== undefined
            ? {
                compareAtMinor:
                  Number(p.compareAtPrice ?? p.compare_at_price ?? 0) > 0
                    ? toMinorUnits(Number(p.compareAtPrice ?? p.compare_at_price), currency)
                    : null,
              }
            : {}),
          ...(p.costTotal !== undefined || p.cost_total_pkr !== undefined || p.costTotalPkr !== undefined
            ? { costTotalMinor: toMinorUnits(Number(p.costTotal ?? p.cost_total_pkr ?? p.costTotalPkr), currency) }
            : {}),
          ...(p.cost_breakdown && typeof p.cost_breakdown === "object"
            ? { costBreakdown: p.cost_breakdown as Record<string, number> }
            : {}),
          ...(mediaUrls ? { mediaUrls } : {}),
          status: statusRaw === "archived" ? "archived" : statusRaw === "draft" ? "draft" : "active",
          attributes: {
            ...existingAttrs,
            ...(p.category !== undefined ? { category: p.category } : {}),
            ...(Array.isArray(p.categories) ? { categories: p.categories } : {}),
            ...(p.subcategory !== undefined ? { subcategory: p.subcategory } : {}),
            ...(p.collection !== undefined ? { collection: p.collection } : {}),
            ...(Array.isArray(p.sizes) ? { sizes: p.sizes } : {}),
            ...(Array.isArray(p.colors) ? { colors: p.colors } : {}),
            ...(p.colorHexMap ? { colorHexMap: p.colorHexMap } : {}),
            ...(p.colorImages ? { colorImages: p.colorImages } : {}),
            ...(Array.isArray(p.tags) ? { tags: p.tags } : {}),
            ...(p.delivery_fee_mode !== undefined ? { delivery_fee_mode: p.delivery_fee_mode } : {}),
            ...(p.delivery_fee_pkr !== undefined ? { delivery_fee_pkr: Number(p.delivery_fee_pkr || 0) } : {}),
          },
          updatedAt: new Date(),
        })
        .where(eq(products.id, productId))
        .returning();

      // Sync base cost/barcode onto variants if supplied
      if (p.costTotal !== undefined || p.cost_total_pkr !== undefined || p.costTotalPkr !== undefined || p.barcode !== undefined) {
        await tx
          .update(productVariants)
          .set({
            ...(p.costTotal !== undefined || p.cost_total_pkr !== undefined || p.costTotalPkr !== undefined
              ? { costMinor: updated.costTotalMinor }
              : {}),
            ...(p.barcode !== undefined ? { barcode: p.barcode ? String(p.barcode).trim() : null } : {}),
          })
          .where(eq(productVariants.productId, productId));
      }

      // If body.stock was explicitly supplied alongside product edit, update default variant stock if permitted
      if (
        body.stock !== undefined &&
        hasPermission(tenant.roleSlug, tenant.permissions, "inventory:adjust", tenant.isPlatformSuperAdmin)
      ) {
        const [firstVar] = await tx
          .select()
          .from(productVariants)
          .where(eq(productVariants.productId, productId))
          .limit(1);
        if (firstVar) {
          const loc = await this.resolveDefaultLocation(tx, tenant.workspaceId, existing.storeId);
          const locked = await tx.execute(
            sql`SELECT id, on_hand FROM inventory_levels WHERE variant_id = ${firstVar.id} AND location_id = ${loc.id} FOR UPDATE`,
          );
          const row = locked[0] as { id: string; on_hand: number } | undefined;
          const before = Number(row?.on_hand ?? 0);
          const after = Math.max(0, Math.round(Number(body.stock)));
          const threshold =
            body.lowStockThreshold !== undefined ? Math.max(0, Math.round(Number(body.lowStockThreshold))) : undefined;
          if (row) {
            await tx
              .update(inventoryLevels)
              .set({ onHand: after, ...(threshold !== undefined ? { lowStockThreshold: threshold } : {}) })
              .where(eq(inventoryLevels.id, row.id));
          } else {
            await tx.insert(inventoryLevels).values({
              workspaceId: tenant.workspaceId,
              storeId: existing.storeId,
              variantId: firstVar.id,
              locationId: loc.id,
              onHand: after,
              lowStockThreshold: threshold ?? 5,
            });
          }
          if (after !== before) {
            await tx.insert(inventoryMovements).values({
              workspaceId: tenant.workspaceId,
              storeId: existing.storeId,
              productId,
              variantId: firstVar.id,
              locationId: loc.id,
              quantityChange: after - before,
              stockBefore: before,
              stockAfter: after,
              reason: "Product edit stock update",
              referenceType: "manual",
              actorId: tenant.userId,
            });
          }
        }
      }

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: existing.storeId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "product.updated",
          entityType: "product",
          entityId: productId,
          newValue: { title: updated.title, status: updated.status },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      await this.redis.publishTenantEvent({
        id: tenant.requestId,
        workspaceId: tenant.workspaceId,
        storeId: existing.storeId,
        type: "catalog.updated",
        payload: { productId },
        occurredAt: new Date().toISOString(),
      });

      return { success: true, result: updated };
    });
  }

  /**
   * Hard-deletes if unreferenced by orders, otherwise safely archives to protect financial & order history.
   */
  @Delete("catalog")
  @RequirePermissions("products:delete")
  async deleteProduct(
    @CurrentTenant() tenant: TenantContext,
    @Body() body: { productId?: string },
  ) {
    if (!body.productId) throw new BadRequestException("productId is required.");

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [existing] = await tx
        .select()
        .from(products)
        .where(and(eq(products.id, body.productId!), eq(products.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!existing) throw new BadRequestException("Product not found.");
      assertStoreAllowed(tenant, existing.storeId);

      const referenced = await tx
        .select({ id: orderItems.id })
        .from(orderItems)
        .where(eq(orderItems.productId, body.productId!))
        .limit(1);

      if (referenced.length > 0) {
        await tx
          .update(products)
          .set({ status: "archived" })
          .where(and(eq(products.id, body.productId!), eq(products.workspaceId, tenant.workspaceId)));
        return { success: true, deleted: false, archived: true };
      }

      await tx
        .delete(products)
        .where(and(eq(products.id, body.productId!), eq(products.workspaceId, tenant.workspaceId)));
      return { success: true, deleted: true, archived: false };
    });
  }

  /**
   * Duplicate an existing product and all of its variants (initial stock 0).
   */
  @Post("catalog/:id/duplicate")
  @RequirePermissions("products:write")
  async duplicateProduct(@CurrentTenant() tenant: TenantContext, @Param("id") productId: string) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [source] = await tx
        .select()
        .from(products)
        .where(and(eq(products.id, productId), eq(products.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!source) throw new BadRequestException("Product not found.");
      assertStoreAllowed(tenant, source.storeId);

      const loc = await this.resolveDefaultLocation(tx, tenant.workspaceId, source.storeId);
      const suffix = Date.now().toString(36).slice(-4).toUpperCase();
      const [clone] = await tx
        .insert(products)
        .values({
          workspaceId: tenant.workspaceId,
          storeId: source.storeId,
          primaryCategoryId: source.primaryCategoryId,
          title: `${source.title} (Copy)`,
          slug: `${slugify(source.title)}-copy-${suffix.toLowerCase()}`,
          productType: source.productType,
          brand: source.brand,
          skuPrefix: source.skuPrefix ? `${source.skuPrefix}-COPY-${suffix}` : `COPY-${suffix}`,
          description: source.description,
          seoTitle: source.seoTitle,
          seoDescription: source.seoDescription,
          weightGrams: source.weightGrams,
          dimensions: source.dimensions,
          optionsSchema: source.optionsSchema,
          bundleItems: source.bundleItems,
          status: "draft",
          isNew: false,
          isBestseller: false,
          currencyCode: source.currencyCode,
          basePriceMinor: source.basePriceMinor,
          compareAtMinor: source.compareAtMinor,
          costTotalMinor: source.costTotalMinor,
          costBreakdown: source.costBreakdown,
          mediaUrls: source.mediaUrls,
          tags: source.tags,
          attributes: source.attributes,
        })
        .returning();

      const srcVars = await tx.select().from(productVariants).where(eq(productVariants.productId, source.id));
      for (let i = 0; i < srcVars.length; i++) {
        const v = srcVars[i];
        const [cv] = await tx
          .insert(productVariants)
          .values({
            workspaceId: tenant.workspaceId,
            storeId: source.storeId,
            productId: clone.id,
            sku: `${v.sku}-COPY-${suffix}-${i + 1}`,
            title: v.title,
            options: v.options,
            priceMinor: v.priceMinor,
            compareAtMinor: v.compareAtMinor,
            costMinor: v.costMinor,
            imageUrl: v.imageUrl,
            weightGrams: v.weightGrams,
            isActive: true,
          })
          .returning();

        await tx.insert(inventoryLevels).values({
          workspaceId: tenant.workspaceId,
          storeId: source.storeId,
          variantId: cv.id,
          locationId: loc.id,
          onHand: 0,
          reserved: 0,
          incoming: 0,
          damaged: 0,
          lowStockThreshold: 5,
        });
      }

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: source.storeId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "product.duplicated",
          entityType: "product",
          entityId: clone.id,
          newValue: { sourceProductId: source.id, title: clone.title },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return { success: true, product: clone };
    });
  }

  /**
   * Bulk product updates: set_status, set_category, set_brand, price_percent.
   */
  @Post("catalog/bulk")
  @RequirePermissions("products:write")
  async bulkUpdateProducts(
    @CurrentTenant() tenant: TenantContext,
    @Body()
    body: {
      productIds?: string[];
      action?: "set_status" | "set_category" | "set_brand" | "price_percent";
      status?: string;
      category?: string;
      brand?: string;
      percent?: number;
    },
  ) {
    const ids = Array.isArray(body.productIds) ? body.productIds.filter(Boolean) : [];
    if (!ids.length) throw new BadRequestException("Select at least one product.");
    if (!body.action) throw new BadRequestException("Bulk action is required.");

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const targetRows = await tx
        .select()
        .from(products)
        .where(and(eq(products.workspaceId, tenant.workspaceId), inArray(products.id, ids)));
      if (!targetRows.length) throw new BadRequestException("No matching products found.");

      let updatedCount = 0;
      for (const p of targetRows) {
        assertStoreAllowed(tenant, p.storeId);
        if (body.action === "set_status" && body.status) {
          const st = body.status.toLowerCase();
          const normalized = st === "archived" ? "archived" : st === "draft" ? "draft" : "active";
          await tx.update(products).set({ status: normalized, updatedAt: new Date() }).where(eq(products.id, p.id));
          updatedCount++;
        } else if (body.action === "set_category" && body.category) {
          const attrs = (p.attributes || {}) as Record<string, unknown>;
          await tx
            .update(products)
            .set({ attributes: { ...attrs, category: body.category.trim(), categories: [body.category.trim()] }, updatedAt: new Date() })
            .where(eq(products.id, p.id));
          updatedCount++;
        } else if (body.action === "set_brand") {
          await tx
            .update(products)
            .set({ brand: String(body.brand || "").trim().slice(0, 120), updatedAt: new Date() })
            .where(eq(products.id, p.id));
          updatedCount++;
        } else if (body.action === "price_percent" && Number.isFinite(Number(body.percent))) {
          const factor = 1 + Number(body.percent) / 100;
          const nextPrice = Math.max(0, Math.round(p.basePriceMinor * factor));
          await tx.update(products).set({ basePriceMinor: nextPrice, updatedAt: new Date() }).where(eq(products.id, p.id));
          const prodVars = await tx
            .select({ id: productVariants.id, priceMinor: productVariants.priceMinor })
            .from(productVariants)
            .where(and(eq(productVariants.productId, p.id), eq(productVariants.workspaceId, tenant.workspaceId)));
          for (const pv of prodVars) {
            const nextVarPrice = Math.max(
              0,
              Math.round((pv.priceMinor > 0 ? pv.priceMinor : p.basePriceMinor) * factor),
            );
            await tx
              .update(productVariants)
              .set({ priceMinor: nextVarPrice })
              .where(eq(productVariants.id, pv.id));
          }
          updatedCount++;
        }
      }

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: `product.bulk_${body.action}`,
          entityType: "product",
          entityId: ids[0],
          newValue: { count: updatedCount, action: body.action },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return { success: true, updatedCount };
    });
  }

  /**
   * Working CSV Product Import (validates headers, creates or updates by SKU).
   */
  @Post("catalog/import")
  @RequirePermissions("products:write")
  async importProductsCsv(
    @CurrentTenant() tenant: TenantContext,
    @Body() body: { csvText?: string; storeId?: string },
  ) {
    const csvText = String(body.csvText || "").trim();
    if (!csvText) throw new BadRequestException("CSV content is required.");

    const parsed = parseCsv(csvText);
    if (!parsed.rows.length) {
      throw new BadRequestException("CSV contains no data rows.");
    }

    const getCol = (row: Record<string, string>, keys: string[]) => {
      for (const k of Object.keys(row)) {
        const lower = k.toLowerCase().trim();
        if (keys.includes(lower)) return row[k];
      }
      return "";
    };

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const store = await this.resolveStore(tx, tenant, body.storeId);
      const loc = await this.resolveDefaultLocation(tx, tenant.workspaceId, store.id);
      const cur = store.currencyCode;

      const existingVars = await tx
        .select()
        .from(productVariants)
        .where(eq(productVariants.storeId, store.id));
      const varBySku = new Map(existingVars.map((v) => [v.sku.toLowerCase(), v]));

      let createdCount = 0;
      let updatedCount = 0;
      const errors: Array<{ row: number; message: string }> = [];

      for (let idx = 0; idx < parsed.rows.length; idx++) {
        const r = parsed.rows[idx];
        const rowNum = idx + 2;
        const title = getCol(r, ["title", "name", "product name", "product"]);
        if (!title) {
          errors.push({ row: rowNum, message: "Missing required Title/Name column." });
          continue;
        }
        const sku = getCol(r, ["sku", "article number", "article_number"]) || `IMP-${Date.now().toString(36).toUpperCase()}-${idx + 1}`;
        const barcode = getCol(r, ["barcode", "upc", "ean"]);
        const rawPrice = getCol(r, ["price", "selling price"]);
        const rawCost = getCol(r, ["cost", "cost price", "cogs"]);
        const rawCompare = getCol(r, ["compare at price", "compare_at_price", "compareat"]);
        const rawStock = getCol(r, ["stock", "quantity", "on_hand", "qty"]);
        const priceNum = Number(rawPrice || 0);
        const costNum = Number(rawCost || 0);
        const compareNum = Number(rawCompare || 0);
        const stockRawNum = Number(rawStock || 0);
        if (Number.isNaN(priceNum) || priceNum < 0) {
          errors.push({ row: rowNum, message: `Invalid price for SKU ${sku}.` });
          continue;
        }
        if (Number.isNaN(costNum) || costNum < 0 || Number.isNaN(stockRawNum) || stockRawNum < 0) {
          errors.push({ row: rowNum, message: `Invalid cost or stock number for SKU ${sku}.` });
          continue;
        }
        const safeCompareNum = Number.isFinite(compareNum) && compareNum > 0 ? compareNum : 0;
        const stockNum = Math.max(0, Math.round(stockRawNum));
        const category = getCol(r, ["category", "collection"]) || "Uncategorized";
        const brand = getCol(r, ["brand", "vendor"]);
        const typeRaw = getCol(r, ["type", "product type", "product_type"]).toLowerCase();
        const productType = ["simple", "variable", "digital", "bundle"].includes(typeRaw) ? typeRaw : "simple";
        const statusRaw = (getCol(r, ["status"]) || "active").toLowerCase();
        const status = statusRaw === "archived" ? "archived" : statusRaw === "draft" ? "draft" : "active";
        const weightRaw = getCol(r, ["weight", "weightgrams", "weight_grams"]);
        const weightParsed = weightRaw ? Number(weightRaw) : null;
        const weightGrams = weightParsed !== null && Number.isFinite(weightParsed) ? Math.max(0, Math.round(weightParsed)) : null;

        const existingVar = varBySku.get(sku.toLowerCase());
        if (existingVar) {
          await tx
            .update(products)
            .set({
              title,
              brand,
              productType,
              basePriceMinor: toMinorUnits(priceNum, cur),
              ...(safeCompareNum > 0 ? { compareAtMinor: toMinorUnits(safeCompareNum, cur) } : {}),
              costTotalMinor: toMinorUnits(costNum, cur),
              weightGrams,
              status,
              updatedAt: new Date(),
            })
            .where(eq(products.id, existingVar.productId));

          await tx
            .update(productVariants)
            .set({
              priceMinor: toMinorUnits(priceNum, cur),
              costMinor: toMinorUnits(costNum, cur),
              ...(barcode ? { barcode } : {}),
              weightGrams,
            })
            .where(eq(productVariants.id, existingVar.id));

          if (rawStock.trim() !== "") {
            const locked = await tx.execute(
              sql`SELECT id, on_hand FROM inventory_levels WHERE variant_id = ${existingVar.id} AND location_id = ${loc.id} FOR UPDATE`,
            );
            const lv = locked[0] as { id: string; on_hand: number } | undefined;
            const before = Number(lv?.on_hand ?? 0);
            if (lv) {
              await tx
                .update(inventoryLevels)
                .set({ onHand: stockNum, updatedAt: new Date() })
                .where(eq(inventoryLevels.id, lv.id));
            } else {
              await tx.insert(inventoryLevels).values({
                workspaceId: tenant.workspaceId,
                storeId: store.id,
                variantId: existingVar.id,
                locationId: loc.id,
                onHand: stockNum,
                reserved: 0,
                incoming: 0,
                damaged: 0,
                lowStockThreshold: 5,
              });
            }
            if (stockNum !== before) {
              await tx.insert(inventoryMovements).values({
                workspaceId: tenant.workspaceId,
                storeId: store.id,
                productId: existingVar.productId,
                variantId: existingVar.id,
                locationId: loc.id,
                quantityChange: stockNum - before,
                stockBefore: before,
                stockAfter: stockNum,
                reason: "CSV import stock update",
                referenceType: "manual",
                actorId: tenant.userId,
              });
            }
          }

          updatedCount++;
        } else {
          const [prod] = await tx
            .insert(products)
            .values({
              workspaceId: tenant.workspaceId,
              storeId: store.id,
              title,
              slug: `${slugify(title)}-${Date.now().toString(36).slice(-4)}-${idx}`,
              productType,
              brand,
              skuPrefix: sku,
              weightGrams,
              status,
              currencyCode: cur,
              basePriceMinor: toMinorUnits(priceNum, cur),
              compareAtMinor: safeCompareNum > 0 ? toMinorUnits(safeCompareNum, cur) : null,
              costTotalMinor: toMinorUnits(costNum, cur),
              attributes: { category, categories: [category] },
            })
            .returning();

          const [newVar] = await tx
            .insert(productVariants)
            .values({
              workspaceId: tenant.workspaceId,
              storeId: store.id,
              productId: prod.id,
              sku,
              barcode: barcode || null,
              title: "Default",
              weightGrams,
              priceMinor: toMinorUnits(priceNum, cur),
              costMinor: toMinorUnits(costNum, cur),
            })
            .returning();

          await tx.insert(inventoryLevels).values({
            workspaceId: tenant.workspaceId,
            storeId: store.id,
            variantId: newVar.id,
            locationId: loc.id,
            onHand: stockNum,
            reserved: 0,
            incoming: 0,
            damaged: 0,
            lowStockThreshold: 5,
          });
          if (stockNum > 0) {
            await tx.insert(inventoryMovements).values({
              workspaceId: tenant.workspaceId,
              storeId: store.id,
              productId: prod.id,
              variantId: newVar.id,
              locationId: loc.id,
              quantityChange: stockNum,
              stockBefore: 0,
              stockAfter: stockNum,
              reason: "CSV import initial stock",
              referenceType: "manual",
              actorId: tenant.userId,
            });
          }
          varBySku.set(sku.toLowerCase(), newVar);
          createdCount++;
        }
      }

      await this.audit.log(
        {
          workspaceId: tenant.workspaceId,
          storeId: store.id,
          actorId: tenant.userId,
          actorRole: tenant.roleSlug,
          action: "product.csv_imported",
          entityType: "product",
          entityId: store.id,
          newValue: { createdCount, updatedCount, errorCount: errors.length },
          requestId: tenant.requestId,
          ipAddress: tenant.ipAddress,
        },
        tx,
      );

      return { success: true, createdCount, updatedCount, errors };
    });
  }

  // --- CATEGORIES ---

  @Get("categories")
  @RequirePermissions("categories:read")
  async listCategories(@CurrentTenant() tenant: TenantContext) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const scope = buildStoreScopeCondition(categories.workspaceId, categories.storeId, tenant);
      const rows = await tx
        .select()
        .from(categories)
        .where(scope)
        .orderBy(asc(categories.sortOrder), asc(categories.name));

      const slugById = new Map(rows.map((r) => [r.id, r.slug]));
      return {
        success: true,
        categories: rows.map((r) => ({
          id: r.id,
          storeId: r.storeId,
          name: r.name,
          slug: r.slug,
          description: r.description,
          image: r.imageUrl,
          parentId: r.parentId,
          parentSlug: r.parentId ? slugById.get(r.parentId) || "" : "",
          status: r.status === "active" ? "Active" : r.status === "archived" ? "Archived" : "Draft",
          sortOrder: r.sortOrder,
        })),
      };
    });
  }

  /** Separate HTTP method handlers (fixes BUG-01 stacked decorator bug on categories). */
  @Post("categories")
  @RequirePermissions("categories:write")
  async createCategoryPost(@CurrentTenant() tenant: TenantContext, @Body() rawBody: unknown) {
    return this.handleUpsertCategory(tenant, rawBody);
  }

  @Put("categories")
  @RequirePermissions("categories:write")
  async createCategoryPut(@CurrentTenant() tenant: TenantContext, @Body() rawBody: unknown) {
    return this.handleUpsertCategory(tenant, rawBody);
  }

  @Patch("categories")
  @RequirePermissions("categories:write")
  async updateCategoryPatch(@CurrentTenant() tenant: TenantContext, @Body() rawBody: unknown) {
    return this.handleUpsertCategory(tenant, rawBody);
  }

  private async handleUpsertCategory(tenant: TenantContext, rawBody: unknown) {
    const rawObj = (rawBody && typeof rawBody === "object" ? rawBody : {}) as Record<string, unknown>;
    const payload =
      "category" in rawObj && rawObj.category && typeof rawObj.category === "object"
        ? { ...(rawObj.category as Record<string, unknown>), id: (rawObj.category as Record<string, unknown>).id || rawObj.categoryId || rawObj.id }
        : { ...rawObj, id: rawObj.id || rawObj.categoryId };

    const input = CategorySchema.parse(payload);

    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const store = await this.resolveStore(tx, tenant);
      const slug = slugify(input.slug || input.name);
      const status = input.status.toLowerCase();

      if (input.id) {
        const [existing] = await tx
          .select()
          .from(categories)
          .where(and(eq(categories.id, input.id), eq(categories.workspaceId, tenant.workspaceId)))
          .limit(1);
        if (!existing) throw new BadRequestException("Category not found.");
        assertStoreAllowed(tenant, existing.storeId);

        const [updated] = await tx
          .update(categories)
          .set({
            name: input.name,
            slug,
            description: input.description,
            imageUrl: input.image,
            parentId: input.parentId ?? null,
            status,
            sortOrder: input.sortOrder,
          })
          .where(and(eq(categories.id, input.id), eq(categories.workspaceId, tenant.workspaceId)))
          .returning();
        return { success: true, category: updated };
      }

      const [created] = await tx
        .insert(categories)
        .values({
          workspaceId: tenant.workspaceId,
          storeId: store.id,
          name: input.name,
          slug,
          description: input.description,
          imageUrl: input.image,
          parentId: input.parentId ?? null,
          status,
          sortOrder: input.sortOrder,
        })
        .returning();
      return { success: true, category: created };
    });
  }

  @Delete("categories")
  @RequirePermissions("categories:write")
  async deleteCategoryBody(
    @CurrentTenant() tenant: TenantContext,
    @Body() body: { id?: string; categoryId?: string; permanent?: boolean },
  ) {
    const id = String(body?.id || body?.categoryId || "").trim();
    if (!id) throw new BadRequestException("categoryId is required.");
    return this.handleDeleteCategory(tenant, id, Boolean(body?.permanent));
  }

  @Delete("categories/:id")
  @RequirePermissions("categories:write")
  async deleteCategoryById(
    @CurrentTenant() tenant: TenantContext,
    @Param("id") id: string,
    @Query("permanent") permanentQ?: string,
  ) {
    return this.handleDeleteCategory(tenant, id, permanentQ === "true" || permanentQ === "1");
  }

  private async handleDeleteCategory(tenant: TenantContext, id: string, permanent: boolean) {
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const [existing] = await tx
        .select()
        .from(categories)
        .where(and(eq(categories.id, id), eq(categories.workspaceId, tenant.workspaceId)))
        .limit(1);
      if (!existing) throw new BadRequestException("Category not found.");
      assertStoreAllowed(tenant, existing.storeId);

      if (permanent) {
        await tx
          .delete(categories)
          .where(and(eq(categories.id, id), eq(categories.workspaceId, tenant.workspaceId)));
        return { success: true, deleted: true, archived: false };
      }

      await tx
        .update(categories)
        .set({ status: "archived" })
        .where(and(eq(categories.id, id), eq(categories.workspaceId, tenant.workspaceId)));
      return { success: true, deleted: false, archived: true };
    });
  }
}
