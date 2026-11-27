import { randomBytes } from "node:crypto";
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Optional,
  Param,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { AuditService } from "../../common/audit.service";
import { CurrentTenant, TenantContext } from "../../common/decorators/current-tenant.decorator";
import { PublicRoute, RequirePermissions } from "../../common/decorators/permissions.decorator";
import { RedisService } from "../../common/redis.service";
import { assertStoreAllowed } from "../../common/tenant-scope";
import { DatabaseService } from "../../db";
import { MessagingService } from "../messaging/messaging.service";
import { CodRiskShieldService } from "../orders/cod-risk-shield.service";
import {
  categories,
  checkoutLinks,
  codVerifications,
  customers,
  discountCoupons,
  inventoryLevels,
  inventoryLocations,
  inventoryMovements,
  notifications,
  orderItems,
  orders,
  products,
  productVariants,
  shipmentEvents,
  stores,
  workspaces,
} from "../../db/schema";

const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CreateCouponSchema = z.object({
  code: z
    .string()
    .trim()
    .min(2, "Coupon code must be at least 2 characters.")
    .max(40)
    .transform((v) => v.toUpperCase().replace(/[^A-Z0-9_-]/g, "")),
  title: z.string().trim().max(120).optional().default(""),
  discountType: z.enum(["percentage", "fixed"]).default("percentage"),
  discountValue: z.coerce.number().int().min(1, "Discount value must be greater than zero."),
  minOrderMinor: z.coerce.number().int().min(0).optional().default(0),
  maxDiscountMinor: z.coerce.number().int().min(1).nullable().optional(),
  usageLimit: z.coerce.number().int().min(1).nullable().optional(),
  isActive: z.boolean().optional().default(true),
  expiresAt: z.string().datetime().nullable().optional(),
});

const UpdateCouponSchema = z.object({
  title: z.string().trim().max(120).optional(),
  isActive: z.boolean().optional(),
  usageLimit: z.coerce.number().int().min(1).nullable().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
});

const CreateCheckoutLinkSchema = z.object({
  title: z.string().trim().min(2).max(120).default("Express Order Link"),
  items: z
    .array(
      z.object({
        productId: z.string().uuid().optional(),
        variantId: z.string().uuid().optional(),
        title: z.string().trim().min(1).max(160),
        sku: z.string().trim().max(80).optional().default(""),
        variantLabel: z.string().trim().max(80).optional().default(""),
        quantity: z.coerce.number().int().min(1).max(500).default(1),
        unitPriceMinor: z.coerce.number().int().min(0),
        imageUrl: z.string().trim().max(500).nullable().optional(),
      }),
    )
    .min(1, "At least one item is required for a checkout link.")
    .max(50),
  couponCode: z.string().trim().max(40).nullable().optional(),
  shippingMinor: z.coerce.number().int().min(0).optional().default(0),
  paymentMethods: z
    .array(z.enum(["cod", "bank_transfer", "card"]))
    .min(1)
    .optional()
    .default(["cod", "bank_transfer", "card"]),
  customerName: z.string().trim().max(120).optional().default(""),
  customerPhone: z.string().trim().max(40).optional().default(""),
  customerEmail: z.string().trim().max(160).optional().default(""),
  customerCity: z.string().trim().max(80).optional().default(""),
  notes: z.string().trim().max(500).optional().default(""),
  maxUses: z.coerce.number().int().min(1).max(1000).optional().default(1),
  expiresInDays: z.coerce.number().int().min(1).max(365).optional(),
});

const ValidateCouponSchema = z.object({
  code: z.string().trim().min(1).max(40),
  subtotalMinor: z.coerce.number().int().min(0),
});

const PublicCheckoutSchema = z.object({
  items: z
    .array(
      z.object({
        productId: z.string().uuid().optional(),
        variantId: z.string().uuid().optional(),
        quantity: z.coerce.number().int().min(1).max(200),
      }),
    )
    .min(1, "Cart cannot be empty.")
    .max(50),
  customerName: z.string().trim().min(2, "Full name is required.").max(120),
  customerPhone: z.string().trim().min(6, "Valid phone number is required.").max(40),
  customerEmail: z
    .preprocess(
      (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
      z.string().trim().email("Invalid email address.").max(160).optional(),
    ),
  addressLine1: z.string().trim().min(4, "Delivery address is required.").max(260),
  addressLine2: z.string().trim().max(160).optional().default(""),
  city: z.string().trim().min(2, "City is required.").max(80),
  postalCode: z.string().trim().max(24).optional().default(""),
  paymentMethod: z.enum(["cod", "bank_transfer", "card"]).default("cod"),
  paymentReference: z.string().trim().max(120).optional(),
  couponCode: z.string().trim().max(40).optional(),
  notes: z.string().trim().max(400).optional().default(""),
  idempotencyKey: z.string().trim().max(120).optional(),
});

const CompleteCheckoutLinkSchema = z.object({
  customerName: z.string().trim().min(2, "Full name is required.").max(120),
  customerPhone: z.string().trim().min(6, "Valid phone number is required.").max(40),
  customerEmail: z
    .preprocess(
      (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
      z.string().trim().email("Invalid email address.").max(160).optional(),
    ),
  addressLine1: z.string().trim().min(4, "Delivery address is required.").max(260),
  addressLine2: z.string().trim().max(160).optional().default(""),
  city: z.string().trim().min(2, "City is required.").max(80),
  postalCode: z.string().trim().max(24).optional().default(""),
  paymentMethod: z.enum(["cod", "bank_transfer", "card"]).default("cod"),
  paymentReference: z.string().trim().max(120).optional(),
  couponCode: z.string().trim().max(40).optional(),
  notes: z.string().trim().max(400).optional().default(""),
});

export interface CouponCandidate {
  code: string;
  title?: string;
  discountType: string;
  discountValue: number;
  minOrderMinor: number;
  maxDiscountMinor?: number | null;
  usageLimit?: number | null;
  usedCount: number;
  isActive: boolean;
  startsAt?: Date | null;
  expiresAt?: Date | null;
}

export function calculateCouponDiscount(
  coupon: CouponCandidate,
  subtotalMinor: number,
  now = new Date(),
): { valid: true; discountMinor: number; label: string } | { valid: false; reason: string } {
  if (!coupon.isActive) return { valid: false, reason: "This coupon is no longer active." };
  if (coupon.startsAt && coupon.startsAt.getTime() > now.getTime()) {
    return { valid: false, reason: "This coupon is not active yet." };
  }
  if (coupon.expiresAt && coupon.expiresAt.getTime() < now.getTime()) {
    return { valid: false, reason: "This coupon has expired." };
  }
  if (coupon.usageLimit !== null && coupon.usageLimit !== undefined && coupon.usedCount >= coupon.usageLimit) {
    return { valid: false, reason: "This coupon has reached its redemption limit." };
  }
  const safeSubtotal = Math.max(0, Math.floor(Number(subtotalMinor || 0)));
  if (safeSubtotal < Number(coupon.minOrderMinor || 0)) {
    return { valid: false, reason: "Order subtotal does not meet the minimum amount for this coupon." };
  }

  let discountMinor = 0;
  let label = coupon.code;
  if (coupon.discountType === "percentage") {
    const pct = Math.min(100, Math.max(0, Number(coupon.discountValue || 0)));
    discountMinor = Math.round((safeSubtotal * pct) / 100);
    if (coupon.maxDiscountMinor && discountMinor > coupon.maxDiscountMinor) {
      discountMinor = coupon.maxDiscountMinor;
    }
    label = `${coupon.code} (${pct}% off)`;
  } else {
    discountMinor = Math.min(safeSubtotal, Math.max(0, Number(coupon.discountValue || 0)));
    label = `${coupon.code} (Fixed discount)`;
  }
  discountMinor = Math.min(safeSubtotal, Math.max(0, discountMinor));
  return { valid: true, discountMinor, label };
}

function normalizeStoreKey(raw: string): string {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "");
}

function getStorePublicSlug(store: { slug: string }, workspace: { slug: string }): string {
  return store.slug === "primary-store" ? workspace.slug : store.slug;
}

function maskCustomerFirstName(fullName?: string | null): string {
  const first = String(fullName || "Customer").trim().split(/\s+/)[0] || "Customer";
  return first.length <= 2 ? first : `${first.slice(0, 2)}${"•".repeat(Math.min(6, first.length - 2))}`;
}

@Controller("api/v1")
export class StorefrontController {
  constructor(
    private readonly dbService: DatabaseService,
    private readonly audit: AuditService,
    private readonly redis: RedisService,
    private readonly messagingService: MessagingService,
    @Optional() private readonly codShield?: CodRiskShieldService,
  ) {}

  private async resolveActiveStoreId(tenant: TenantContext): Promise<string> {
    if (tenant.storeId) {
      assertStoreAllowed(tenant, tenant.storeId);
      return tenant.storeId;
    }
    return this.dbService.withTenant(tenant.workspaceId, async (tx) => {
      const wsStores = await tx
        .select({ id: stores.id })
        .from(stores)
        .where(and(eq(stores.workspaceId, tenant.workspaceId), eq(stores.status, "active")))
        .orderBy(asc(stores.createdAt));
      const allowed = tenant.allowedStoreIds
        ? wsStores.find((s) => tenant.allowedStoreIds!.includes(s.id))
        : wsStores[0];
      if (!allowed) throw new BadRequestException("Please select an active store first.");
      return allowed.id;
    });
  }

  private async resolvePublicStore(rawKey: string) {
    const cleanKey = normalizeStoreKey(rawKey);
    if (!cleanKey) throw new NotFoundException("Storefront not found.");

    return this.dbService.withPlatformScope(async (tx) => {
      if (UUID_RX.test(cleanKey)) {
        const [byId] = await tx
          .select({ store: stores, workspace: workspaces })
          .from(stores)
          .innerJoin(workspaces, eq(stores.workspaceId, workspaces.id))
          .where(
            and(
              eq(stores.id, cleanKey),
              eq(stores.status, "active"),
              eq(workspaces.status, "active"),
            ),
          )
          .limit(1);
        if (byId) return { ...byId, publicSlug: getStorePublicSlug(byId.store, byId.workspace) };
      }

      // Match custom domain, store slug, or workspace slug (primary store)
      const [byDomainOrSlug] = await tx
        .select({ store: stores, workspace: workspaces })
        .from(stores)
        .innerJoin(workspaces, eq(stores.workspaceId, workspaces.id))
        .where(
          and(
            eq(stores.status, "active"),
            eq(workspaces.status, "active"),
            or(
              sql`lower(${stores.domain}) = ${cleanKey}`,
              sql`lower(${stores.slug}) = ${cleanKey}`,
              sql`lower(${workspaces.slug}) = ${cleanKey}`,
            ),
          ),
        )
        .orderBy(asc(stores.createdAt))
        .limit(1);

      if (!byDomainOrSlug) {
        throw new NotFoundException(`Storefront "${rawKey}" was not found or is currently paused.`);
      }

      return {
        ...byDomainOrSlug,
        publicSlug: getStorePublicSlug(byDomainOrSlug.store, byDomainOrSlug.workspace),
      };
    });
  }

  private resolveStoreShippingMinor(store: typeof stores.$inferSelect, subtotalMinor: number): number {
    const settings = (store.settings || {}) as Record<string, any>;
    const delivery = settings.deliverySettings || settings.delivery || {};
    const freeThresholdMajor = Number(delivery.freeDeliveryThreshold ?? delivery.freeShippingThreshold ?? 0);
    const flatFeeMajor = Number(delivery.standardDeliveryFee ?? delivery.defaultDeliveryFee ?? 0);
    if (freeThresholdMajor > 0 && subtotalMinor >= Math.round(freeThresholdMajor * 100)) {
      return 0;
    }
    return flatFeeMajor > 0 ? Math.round(flatFeeMajor * 100) : 0;
  }

  private async createPublicOrderAtomic(params: {
    workspace: typeof workspaces.$inferSelect;
    store: typeof stores.$inferSelect;
    publicSlug: string;
    resolvedItems: Array<{
      productId: string | null;
      variantId: string | null;
      title: string;
      sku: string;
      variantLabel: string;
      quantity: number;
      unitPriceMinor: number;
      unitCostMinor: number;
    }>;
    shippingMinor: number;
    couponCode?: string | null;
    customerName: string;
    customerPhone: string;
    customerEmail?: string;
    addressLine1: string;
    addressLine2?: string;
    city: string;
    postalCode?: string;
    paymentMethod: "cod" | "bank_transfer" | "card";
    paymentReference?: string;
    notes?: string;
    idempotencyKey?: string;
    sourceTag: string;
    onOrderCreatedInTx?: (tx: any, orderId: string) => Promise<void>;
  }) {
    const { workspace, store } = params;

    const result = await this.dbService.withTenant(
      workspace.id,
      async (tx) => {
        // Idempotency replay guard
        if (params.idempotencyKey) {
          const [existing] = await tx
            .select()
            .from(orders)
            .where(
              and(
                eq(orders.storeId, store.id),
                eq(orders.idempotencyKey, params.idempotencyKey),
              ),
            )
            .limit(1);
          if (existing) {
            return {
              order: existing,
              replayed: true,
            };
          }
        }

        // Resolve default warehouse for stock reservation
        let [defaultLoc] = await tx
          .select()
          .from(inventoryLocations)
          .where(and(eq(inventoryLocations.storeId, store.id), eq(inventoryLocations.isDefault, true)))
          .limit(1);
        if (!defaultLoc) {
          [defaultLoc] = await tx
            .select()
            .from(inventoryLocations)
            .where(eq(inventoryLocations.storeId, store.id))
            .limit(1);
        }
        if (!defaultLoc) {
          [defaultLoc] = await tx
            .insert(inventoryLocations)
            .values({
              workspaceId: workspace.id,
              storeId: store.id,
              name: "Primary Warehouse",
              code: "MAIN",
              isDefault: true,
            })
            .returning();
        }

        // Lock variant inventory rows in deterministic order (prevents deadlocks!)
        const itemsWithVariants = params.resolvedItems
          .filter((it) => Boolean(it.variantId))
          .sort((a, b) => String(a.variantId).localeCompare(String(b.variantId)));

        const lockedLevels = new Map<
          string,
          { id: string; onHand: number; reserved: number }
        >();

        for (const it of itemsWithVariants) {
          const locked = await tx.execute(
            sql`SELECT id, on_hand, reserved FROM inventory_levels WHERE variant_id = ${it.variantId} AND location_id = ${defaultLoc.id} FOR UPDATE`,
          );
          const lv = locked[0] as { id: string; on_hand: number; reserved: number } | undefined;
          if (lv) {
            const onHand = Number(lv.on_hand);
            const reserved = Number(lv.reserved);
            const avail = onHand - reserved;
            if (avail < it.quantity) {
              throw new ConflictException(
                `Insufficient stock for "${it.title}": only ${Math.max(0, avail)} left.`,
              );
            }
            lockedLevels.set(it.variantId!, { id: lv.id, onHand, reserved });
          }
        }

        const subtotalMinor = params.resolvedItems.reduce(
          (sum, it) => sum + it.unitPriceMinor * it.quantity,
          0,
        );

        // Coupon validation & atomic usage increment
        let discountMinor = 0;
        let appliedCouponCode: string | null = null;
        if (params.couponCode && params.couponCode.trim()) {
          const normalizedCode = params.couponCode.trim().toUpperCase();
          const [coupon] = await tx
            .select()
            .from(discountCoupons)
            .where(
              and(eq(discountCoupons.storeId, store.id), eq(discountCoupons.code, normalizedCode)),
            )
            .limit(1);
          if (!coupon) {
            throw new BadRequestException(`Coupon code "${normalizedCode}" is invalid.`);
          }
          const evalRes = calculateCouponDiscount(coupon, subtotalMinor);
          if (!evalRes.valid) {
            throw new BadRequestException(evalRes.reason);
          }
          discountMinor = evalRes.discountMinor;
          appliedCouponCode = coupon.code;
          await tx
            .update(discountCoupons)
            .set({ usedCount: sql`${discountCoupons.usedCount} + 1`, updatedAt: new Date() })
            .where(eq(discountCoupons.id, coupon.id));
        }

        const shippingMinor = Math.max(0, Math.floor(params.shippingMinor));
        const totalMinor = Math.max(0, subtotalMinor - discountMinor + shippingMinor);
        const isCod = params.paymentMethod === "cod";
        const isCardPaid = params.paymentMethod === "card";
        const advancePaidMinor = isCardPaid ? totalMinor : 0;
        const codDueMinor = isCod ? totalMinor : isCardPaid ? 0 : totalMinor;

        // Upsert customer strictly within this store
        const cleanPhone = params.customerPhone.trim();
        const cleanEmail = params.customerEmail?.trim().toLowerCase() || null;
        let [customer] = await tx
          .select()
          .from(customers)
          .where(
            and(
              eq(customers.storeId, store.id),
              cleanEmail
                ? or(eq(customers.phone, cleanPhone), eq(customers.email, cleanEmail))
                : eq(customers.phone, cleanPhone),
            ),
          )
          .limit(1);

        if (customer) {
          [customer] = await tx
            .update(customers)
            .set({
              fullName: params.customerName,
              city: params.city,
              ...(cleanEmail && !customer.email ? { email: cleanEmail } : {}),
              ordersCount: sql`${customers.ordersCount} + 1`,
              updatedAt: new Date(),
            })
            .where(eq(customers.id, customer.id))
            .returning();
        } else {
          [customer] = await tx
            .insert(customers)
            .values({
              workspaceId: workspace.id,
              storeId: store.id,
              fullName: params.customerName,
              phone: cleanPhone,
              email: cleanEmail,
              city: params.city,
              countryCode: store.countryCode || "US",
              currencyCode: store.currencyCode || workspace.defaultCurrency,
              ordersCount: 1,
            })
            .returning();
        }

        const orderNumber = `ORD-${Date.now().toString(36).slice(-5).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;

        const [order] = await tx
          .insert(orders)
          .values({
            workspaceId: workspace.id,
            storeId: store.id,
            customerId: customer.id,
            orderNumber,
            sourcePlatform: "native",
            currencyCode: store.currencyCode || workspace.defaultCurrency,
            subtotalMinor,
            shippingMinor,
            discountMinor,
            taxMinor: 0,
            totalMinor,
            advancePaidMinor,
            codDueMinor,
            idempotencyKey: params.idempotencyKey || null,
            orderStatus: isCod ? "awaiting_confirmation" : "confirmed",
            codConfirmationStatus: isCod ? "pending" : "not_required",
            paymentMethod: params.paymentMethod,
            paymentStatus: isCardPaid
              ? "paid"
              : params.paymentMethod === "bank_transfer"
                ? "awaiting_verification"
                : "awaiting_payment",
            paymentProofStatus: isCardPaid ? "verified" : "awaiting_payment",
            paymentReference: params.paymentReference || null,
            fulfillmentStatus: "unfulfilled",
            shippingSnapshot: {
              fullName: params.customerName,
              phone: cleanPhone,
              email: cleanEmail || undefined,
              line1: params.addressLine1,
              line2: params.addressLine2 || "",
              city: params.city,
              postalCode: params.postalCode || "",
              countryCode: store.countryCode || "US",
            },
            paymentSnapshot: {
              method: params.paymentMethod,
              couponCode: appliedCouponCode,
              source: params.sourceTag,
            },
            tags: [params.sourceTag, ...(appliedCouponCode ? [`coupon:${appliedCouponCode}`] : [])],
            internalNotes: params.notes || "",
          })
          .returning();

        // Insert order items & reserve stock
        for (const it of params.resolvedItems) {
          const lv = it.variantId ? lockedLevels.get(it.variantId) : undefined;
          let qtyReserved = 0;
          if (lv && it.variantId) {
            const nextReserved = lv.reserved + it.quantity;
            await tx
              .update(inventoryLevels)
              .set({ reserved: nextReserved, updatedAt: new Date() })
              .where(eq(inventoryLevels.id, lv.id));
            await tx.insert(inventoryMovements).values({
              workspaceId: workspace.id,
              storeId: store.id,
              productId: it.productId,
              variantId: it.variantId,
              locationId: defaultLoc.id,
              quantityChange: -it.quantity,
              stockBefore: Math.max(0, lv.onHand - lv.reserved),
              stockAfter: Math.max(0, lv.onHand - nextReserved),
              reason: `Reserved for ${params.sourceTag} Order ${orderNumber}`,
              referenceType: "order_reservation",
              referenceId: order.id,
            });
            lv.reserved = nextReserved;
            qtyReserved = it.quantity;
          }

          await tx.insert(orderItems).values({
            workspaceId: workspace.id,
            orderId: order.id,
            productId: it.productId,
            variantId: it.variantId,
            title: it.title,
            sku: it.sku,
            variantLabel: it.variantLabel,
            quantity: it.quantity,
            qtyReserved,
            unitPriceMinor: it.unitPriceMinor,
            unitCostMinor: it.unitCostMinor,
            lineTotalMinor: it.unitPriceMinor * it.quantity,
          });
        }

        if (isCod) {
          await tx.insert(codVerifications).values({
            workspaceId: workspace.id,
            storeId: store.id,
            orderId: order.id,
            customerId: customer.id,
            status: "pending",
            riskScore: customer.riskScore || 15,
            riskReasons: ["Storefront COD order"],
          });
        }

        await tx.insert(shipmentEvents).values({
          workspaceId: workspace.id,
          orderId: order.id,
          status: "placed",
          rawStatus: "Order Placed",
          location: params.city,
          description: `Order placed via ${store.name} (${params.paymentMethod.toUpperCase()}).`,
        });

        await tx.insert(notifications).values({
          workspaceId: workspace.id,
          storeId: store.id,
          category: "order",
          severity: "info",
          title: `New Storefront Order ${orderNumber}`,
          body: `${params.customerName} (${params.city}) placed a ${params.paymentMethod.toUpperCase()} order.`,
          actionUrl: "/orders",
        });

        if (params.onOrderCreatedInTx) {
          await params.onOrderCreatedInTx(tx, order.id);
        }

        return { order, replayed: false };
      },
      store.id,
    );

    if (!result.replayed) {
      if ((params.paymentMethod === "cod" || Number(result.order.codDueMinor || 0) > 0) && this.codShield) {
        void this.codShield.scanAndPersistOrder(workspace.id, result.order.id).catch(() => {});
      }
      await this.redis
        .publishTenantEvent({
          id: result.order.id,
          type: "order.created",
          workspaceId: workspace.id,
          storeId: store.id,
          payload: {
            orderId: result.order.id,
            orderNumber: result.order.orderNumber,
            totalMinor: result.order.totalMinor,
          },
          occurredAt: new Date().toISOString(),
        })
        .catch(() => {});

      if (params.paymentMethod === "cod") {
        await this.messagingService
          .triggerLifecycleAutomations({
            workspaceId: workspace.id,
            storeId: store.id,
            triggerEvent: "order_placed_cod",
            customerId: result.order.customerId,
            orderId: result.order.id,
            customerPhone: params.customerPhone,
            customerEmail: params.customerEmail,
            variables: {
              customer_name: params.customerName,
              store_name: store.name,
              order_number: result.order.orderNumber,
              total: `${result.order.currencyCode} ${(Number(result.order.totalMinor || 0) / 100).toFixed(2)}`,
              tracking_url: `/track/${encodeURIComponent(result.order.orderNumber)}`,
            },
          })
          .catch(() => {});
      }
    }

    return {
      success: true,
      replayed: result.replayed,
      order: {
        id: result.order.id,
        orderNumber: result.order.orderNumber,
        status: result.order.orderStatus,
        paymentMethod: result.order.paymentMethod,
        paymentStatus: result.order.paymentStatus,
        subtotalMinor: result.order.subtotalMinor,
        discountMinor: result.order.discountMinor,
        shippingMinor: result.order.shippingMinor,
        totalMinor: result.order.totalMinor,
        currencyCode: result.order.currencyCode,
        trackingUrl: `/track/${encodeURIComponent(result.order.orderNumber)}`,
      },
    };
  }

  // =========================================================================
  // A. PUBLIC HOSTED STOREFRONT, COUPON VALIDATION, CHECKOUT & TRACKING APIs
  // =========================================================================

  @Get("public/store/:storeKey/catalog")
  @PublicRoute()
  async getPublicStoreCatalog(@Param("storeKey") storeKey: string) {
    const { store, workspace, publicSlug } = await this.resolvePublicStore(storeKey);

    return this.dbService.withTenant(
      workspace.id,
      async (tx) => {
        const [catRows, prodRows, varRows, levelRows] = await Promise.all([
          tx
            .select()
            .from(categories)
            .where(and(eq(categories.storeId, store.id), eq(categories.status, "active")))
            .orderBy(asc(categories.sortOrder), asc(categories.name)),
          tx
            .select()
            .from(products)
            .where(and(eq(products.storeId, store.id), eq(products.status, "active")))
            .orderBy(desc(products.isBestseller), desc(products.createdAt)),
          tx
            .select()
            .from(productVariants)
            .where(and(eq(productVariants.storeId, store.id), eq(productVariants.isActive, true))),
          tx
            .select()
            .from(inventoryLevels)
            .where(eq(inventoryLevels.storeId, store.id)),
        ]);

        const availByVariant = new Map<string, number>();
        for (const lv of levelRows) {
          const cur = availByVariant.get(lv.variantId) || 0;
          availByVariant.set(lv.variantId, cur + Math.max(0, Number(lv.onHand) - Number(lv.reserved)));
        }

        const varsByProduct = new Map<string, any[]>();
        for (const v of varRows) {
          const list = varsByProduct.get(v.productId) || [];
          list.push({
            id: v.id,
            sku: v.sku,
            title: v.title,
            options: v.options || {},
            priceMinor: Number(v.priceMinor || 0),
            compareAtMinor: v.compareAtMinor ? Number(v.compareAtMinor) : null,
            imageUrl: v.imageUrl || null,
            availableStock: availByVariant.get(v.id) ?? 0,
          });
          varsByProduct.set(v.productId, list);
        }

        const settings = (store.settings || {}) as Record<string, any>;
        const delivery = settings.deliverySettings || settings.delivery || {};

        return {
          success: true,
          store: {
            id: store.id,
            name: store.name,
            workspaceName: workspace.name,
            slug: store.slug,
            publicSlug,
            domain: store.domain,
            logoUrl: store.logoUrl || workspace.logoUrl || "/brand-mark.svg",
            currencyCode: store.currencyCode || workspace.defaultCurrency,
            countryCode: store.countryCode || "US",
            standardShippingMinor: Math.round(Number(delivery.standardDeliveryFee ?? delivery.defaultDeliveryFee ?? 0) * 100),
            freeShippingThresholdMinor: Math.round(Number(delivery.freeDeliveryThreshold ?? delivery.freeShippingThreshold ?? 0) * 100),
            supportPhone: settings.supportPhone || settings.contactPhone || "",
            supportEmail: settings.supportEmail || settings.contactEmail || "",
            branding: {
              brandName: String((settings.branding as Record<string, unknown> | undefined)?.brandName || store.name),
              tagline: String((settings.branding as Record<string, unknown> | undefined)?.tagline || ""),
              accentColor: String((settings.branding as Record<string, unknown> | undefined)?.accentColor || "#2447C5"),
              faviconUrl: String((settings.branding as Record<string, unknown> | undefined)?.faviconUrl || ""),
              hidePoweredBy: Boolean((settings.branding as Record<string, unknown> | undefined)?.hidePoweredBy),
            },
          },
          categories: catRows.map((c) => ({
            id: c.id,
            name: c.name,
            slug: c.slug,
            description: c.description,
            imageUrl: c.imageUrl,
          })),
          products: prodRows.map((p) => {
            const pVars = varsByProduct.get(p.id) || [];
            const totalAvailable = pVars.reduce((sum, v) => sum + v.availableStock, 0);
            return {
              id: p.id,
              title: p.title,
              slug: p.slug,
              categoryId: p.primaryCategoryId,
              brand: p.brand,
              description: p.description,
              isNew: p.isNew,
              isBestseller: p.isBestseller,
              currencyCode: p.currencyCode || store.currencyCode,
              basePriceMinor: Number(p.basePriceMinor || 0),
              compareAtMinor: p.compareAtMinor ? Number(p.compareAtMinor) : null,
              mediaUrls: p.mediaUrls || [],
              optionsSchema: p.optionsSchema || [],
              tags: p.tags || [],
              availableStock: totalAvailable,
              variants: pVars,
            };
          }),
        };
      },
      store.id,
    );
  }

  @Post("public/store/:storeKey/validate-coupon")
  @PublicRoute()
  async validatePublicCoupon(
    @Param("storeKey") storeKey: string,
    @Body() rawBody: unknown,
  ) {
    const input = ValidateCouponSchema.parse(rawBody);
    const { store, workspace } = await this.resolvePublicStore(storeKey);

    return this.dbService.withTenant(
      workspace.id,
      async (tx) => {
        const code = input.code.trim().toUpperCase();
        const [coupon] = await tx
          .select()
          .from(discountCoupons)
          .where(and(eq(discountCoupons.storeId, store.id), eq(discountCoupons.code, code)))
          .limit(1);

        if (!coupon) {
          throw new BadRequestException(`Coupon code "${code}" is invalid.`);
        }

        const evalRes = calculateCouponDiscount(coupon, input.subtotalMinor);
        if (!evalRes.valid) {
          throw new BadRequestException(evalRes.reason);
        }

        return {
          success: true,
          coupon: {
            code: coupon.code,
            title: coupon.title,
            discountType: coupon.discountType,
            discountValue: coupon.discountValue,
            discountMinor: evalRes.discountMinor,
            label: evalRes.label,
          },
        };
      },
      store.id,
    );
  }

  @Post("public/store/:storeKey/checkout")
  @PublicRoute()
  async publicStoreCheckout(
    @Param("storeKey") storeKey: string,
    @Body() rawBody: unknown,
  ) {
    const input = PublicCheckoutSchema.parse(rawBody);
    const { store, workspace, publicSlug } = await this.resolvePublicStore(storeKey);

    // Resolve authentic server-side prices from this store's catalog ONLY (never trust client prices!)
    const resolvedItems = await this.dbService.withTenant(
      workspace.id,
      async (tx) => {
        const out: Array<{
          productId: string | null;
          variantId: string | null;
          title: string;
          sku: string;
          variantLabel: string;
          quantity: number;
          unitPriceMinor: number;
          unitCostMinor: number;
        }> = [];

        for (const reqItem of input.items) {
          let variantRow: typeof productVariants.$inferSelect | undefined;
          let productRow: typeof products.$inferSelect | undefined;

          if (reqItem.variantId) {
            [variantRow] = await tx
              .select()
              .from(productVariants)
              .where(
                and(
                  eq(productVariants.id, reqItem.variantId),
                  eq(productVariants.storeId, store.id),
                  eq(productVariants.isActive, true),
                ),
              )
              .limit(1);
            if (!variantRow) {
              throw new BadRequestException("One of the selected product variants is no longer available.");
            }
            [productRow] = await tx
              .select()
              .from(products)
              .where(and(eq(products.id, variantRow.productId), eq(products.storeId, store.id)))
              .limit(1);
          } else if (reqItem.productId) {
            [productRow] = await tx
              .select()
              .from(products)
              .where(
                and(
                  eq(products.id, reqItem.productId),
                  eq(products.storeId, store.id),
                  eq(products.status, "active"),
                ),
              )
              .limit(1);
            if (!productRow) {
              throw new BadRequestException("One of the selected products is no longer available.");
            }
            [variantRow] = await tx
              .select()
              .from(productVariants)
              .where(
                and(
                  eq(productVariants.productId, productRow.id),
                  eq(productVariants.storeId, store.id),
                  eq(productVariants.isActive, true),
                ),
              )
              .limit(1);
          } else {
            throw new BadRequestException("Each checkout item must specify a productId or variantId.");
          }

          if (!productRow) {
            throw new BadRequestException("Product could not be resolved for this store.");
          }

          out.push({
            productId: productRow.id,
            variantId: variantRow?.id || null,
            title: productRow.title,
            sku: variantRow?.sku || productRow.skuPrefix || "",
            variantLabel: variantRow?.title || "Default",
            quantity: reqItem.quantity,
            unitPriceMinor: Number(variantRow?.priceMinor || productRow.basePriceMinor || 0),
            unitCostMinor: Number(variantRow?.costMinor || productRow.costTotalMinor || 0),
          });
        }
        return out;
      },
      store.id,
    );

    const subtotalMinor = resolvedItems.reduce((s, i) => s + i.unitPriceMinor * i.quantity, 0);
    const shippingMinor = this.resolveStoreShippingMinor(store, subtotalMinor);

    return this.createPublicOrderAtomic({
      workspace,
      store,
      publicSlug,
      resolvedItems,
      shippingMinor,
      couponCode: input.couponCode,
      customerName: input.customerName,
      customerPhone: input.customerPhone,
      customerEmail: input.customerEmail,
      addressLine1: input.addressLine1,
      addressLine2: input.addressLine2,
      city: input.city,
      postalCode: input.postalCode,
      paymentMethod: input.paymentMethod,
      paymentReference: input.paymentReference,
      notes: input.notes,
      idempotencyKey: input.idempotencyKey,
      sourceTag: "storefront",
    });
  }

  @Get("public/pay/:token")
  @PublicRoute()
  async getPublicCheckoutLink(@Param("token") token: string) {
    return this.dbService.withPlatformScope(async (tx) => {
      const [row] = await tx
        .select({
          link: checkoutLinks,
          store: stores,
          workspace: workspaces,
        })
        .from(checkoutLinks)
        .innerJoin(stores, eq(checkoutLinks.storeId, stores.id))
        .innerJoin(workspaces, eq(checkoutLinks.workspaceId, workspaces.id))
        .where(eq(checkoutLinks.token, token.trim()))
        .limit(1);

      if (!row || row.store.status !== "active" || row.workspace.status !== "active") {
        throw new NotFoundException("Checkout link not found.");
      }

      const link = row.link;
      const isExpired = Boolean(link.expiresAt && link.expiresAt.getTime() < Date.now());
      const isExhausted = link.usedCount >= link.maxUses;
      const effectiveStatus =
        link.status !== "active"
          ? link.status
          : isExpired
            ? "expired"
            : isExhausted
              ? "completed"
              : "active";

      const subtotalMinor = (link.items || []).reduce(
        (sum, it) => sum + Number(it.unitPriceMinor || 0) * Number(it.quantity || 1),
        0,
      );

      let discountMinor = 0;
      if (link.couponCode) {
        const [coupon] = await tx
          .select()
          .from(discountCoupons)
          .where(and(eq(discountCoupons.storeId, row.store.id), eq(discountCoupons.code, link.couponCode.toUpperCase())))
          .limit(1);
        if (coupon) {
          const evalRes = calculateCouponDiscount(coupon, subtotalMinor);
          if (evalRes.valid) discountMinor = evalRes.discountMinor;
        }
      }

      return {
        success: true,
        link: {
          token: link.token,
          title: link.title,
          status: effectiveStatus,
          items: link.items || [],
          couponCode: link.couponCode,
          subtotalMinor,
          discountMinor,
          shippingMinor: Number(link.shippingMinor || 0),
          totalMinor: Math.max(0, subtotalMinor - discountMinor + Number(link.shippingMinor || 0)),
          currencyCode: link.currencyCode || row.store.currencyCode,
          paymentMethods: link.paymentMethods || ["cod", "bank_transfer", "card"],
          prefill: {
            customerName: link.customerName,
            customerPhone: link.customerPhone,
            customerEmail: link.customerEmail,
            customerCity: link.customerCity,
          },
          notes: link.notes,
          expiresAt: link.expiresAt,
        },
        store: {
          name: row.store.name,
          workspaceName: row.workspace.name,
          publicSlug: getStorePublicSlug(row.store, row.workspace),
          logoUrl: row.store.logoUrl || row.workspace.logoUrl || "/brand-mark.svg",
          currencyCode: row.store.currencyCode,
        },
      };
    });
  }

  @Post("public/pay/:token/complete")
  @PublicRoute()
  async completePublicCheckoutLink(
    @Param("token") token: string,
    @Body() rawBody: unknown,
  ) {
    const input = CompleteCheckoutLinkSchema.parse(rawBody);
    const linkRow = await this.dbService.withPlatformScope(async (tx) => {
      const [row] = await tx
        .select({
          link: checkoutLinks,
          store: stores,
          workspace: workspaces,
        })
        .from(checkoutLinks)
        .innerJoin(stores, eq(checkoutLinks.storeId, stores.id))
        .innerJoin(workspaces, eq(checkoutLinks.workspaceId, workspaces.id))
        .where(eq(checkoutLinks.token, token.trim()))
        .limit(1);
      return row || null;
    });

    if (!linkRow || linkRow.store.status !== "active" || linkRow.workspace.status !== "active") {
      throw new NotFoundException("Checkout link not found.");
    }
    const { link, store, workspace } = linkRow;
    if (link.status !== "active") {
      throw new BadRequestException(`This checkout link is ${link.status}.`);
    }
    if (link.expiresAt && link.expiresAt.getTime() < Date.now()) {
      throw new BadRequestException("This checkout link has expired.");
    }
    if (link.usedCount >= link.maxUses) {
      throw new BadRequestException("This checkout link has already been completed.");
    }
    if (link.paymentMethods?.length && !link.paymentMethods.includes(input.paymentMethod)) {
      throw new BadRequestException(`Payment method "${input.paymentMethod}" is not enabled for this link.`);
    }

    const resolvedItems = (link.items || []).map((it) => ({
      productId: it.productId || null,
      variantId: it.variantId || null,
      title: it.title,
      sku: it.sku || "",
      variantLabel: it.variantLabel || "Default",
      quantity: Math.max(1, Number(it.quantity || 1)),
      unitPriceMinor: Math.max(0, Number(it.unitPriceMinor || 0)),
      unitCostMinor: 0,
    }));

    return this.createPublicOrderAtomic({
      workspace,
      store,
      publicSlug: getStorePublicSlug(store, workspace),
      resolvedItems,
      shippingMinor: Number(link.shippingMinor || 0),
      couponCode: input.couponCode || link.couponCode || undefined,
      customerName: input.customerName,
      customerPhone: input.customerPhone,
      customerEmail: input.customerEmail,
      addressLine1: input.addressLine1,
      addressLine2: input.addressLine2,
      city: input.city,
      postalCode: input.postalCode,
      paymentMethod: input.paymentMethod,
      paymentReference: input.paymentReference,
      notes: [link.notes, input.notes].filter(Boolean).join(" | "),
      sourceTag: "checkout_link",
      onOrderCreatedInTx: async (tx, orderId) => {
        const nextUsed = link.usedCount + 1;
        await tx
          .update(checkoutLinks)
          .set({
            usedCount: nextUsed,
            orderId,
            status: nextUsed >= link.maxUses ? "completed" : "active",
            updatedAt: new Date(),
          })
          .where(eq(checkoutLinks.id, link.id));
      },
    });
  }

  @Get("public/track/:orderRef")
  @PublicRoute()
  async trackPublicOrder(
    @Param("orderRef") orderRef: string,
    @Query("store") storeKey = "",
  ) {
    const ref = String(orderRef || "").trim();
    if (!ref) throw new BadRequestException("Order number or tracking number is required.");

    return this.dbService.withPlatformScope(async (tx) => {
      let targetStoreId: string | null = null;
      if (storeKey.trim()) {
        const resolved = await this.resolvePublicStore(storeKey);
        targetStoreId = resolved.store.id;
      }

      const [orderJoin] = await tx
        .select({
          order: orders,
          store: stores,
          workspace: workspaces,
        })
        .from(orders)
        .innerJoin(stores, eq(orders.storeId, stores.id))
        .innerJoin(workspaces, eq(orders.workspaceId, workspaces.id))
        .where(
          and(
            eq(workspaces.status, "active"),
            targetStoreId ? eq(orders.storeId, targetStoreId) : undefined,
            or(
              sql`lower(${orders.orderNumber}) = ${ref.toLowerCase()}`,
              sql`lower(${orders.courierTrackingNumber}) = ${ref.toLowerCase()}`,
            ),
          ),
        )
        .orderBy(desc(orders.createdAt))
        .limit(1);

      if (!orderJoin) {
        throw new NotFoundException(`No order found for reference "${ref}".`);
      }

      const { order, store, workspace } = orderJoin;
      const [items, events] = await Promise.all([
        tx
          .select({
            title: orderItems.title,
            variantLabel: orderItems.variantLabel,
            quantity: orderItems.quantity,
            unitPriceMinor: orderItems.unitPriceMinor,
            lineTotalMinor: orderItems.lineTotalMinor,
          })
          .from(orderItems)
          .where(eq(orderItems.orderId, order.id)),
        tx
          .select({
            id: shipmentEvents.id,
            status: shipmentEvents.status,
            rawStatus: shipmentEvents.rawStatus,
            location: shipmentEvents.location,
            description: shipmentEvents.description,
            occurredAt: shipmentEvents.occurredAt,
          })
          .from(shipmentEvents)
          .where(eq(shipmentEvents.orderId, order.id))
          .orderBy(asc(shipmentEvents.occurredAt)),
      ]);

      return {
        success: true,
        brand: {
          name: store.name,
          workspaceName: workspace.name,
          logoUrl: store.logoUrl || workspace.logoUrl || "/brand-mark.svg",
          publicSlug: getStorePublicSlug(store, workspace),
        },
        order: {
          orderNumber: order.orderNumber,
          placedAt: order.placedAt,
          orderStatus: order.orderStatus,
          fulfillmentStatus: order.fulfillmentStatus,
          paymentMethod: order.paymentMethod,
          paymentStatus: order.paymentStatus,
          currencyCode: order.currencyCode,
          subtotalMinor: order.subtotalMinor,
          discountMinor: order.discountMinor,
          shippingMinor: order.shippingMinor,
          totalMinor: order.totalMinor,
          codDueMinor: order.codDueMinor,
          courierProvider: order.courierProvider,
          courierTrackingNumber: order.courierTrackingNumber,
          courierNormalizedStatus: order.courierNormalizedStatus,
          customerFirstName: maskCustomerFirstName(order.shippingSnapshot?.fullName),
          destinationCity: order.shippingSnapshot?.city || "",
          deliveredAt: order.deliveredAt,
          items,
          timeline:
            events.length > 0
              ? events
              : [
                  {
                    id: "initial",
                    status: order.orderStatus,
                    rawStatus: "Order Placed",
                    location: order.shippingSnapshot?.city || "",
                    description: `Order ${order.orderNumber} received by ${store.name}.`,
                    occurredAt: order.placedAt,
                  },
                ],
        },
      };
    });
  }

  // =========================================================================
  // B. AUTHENTICATED WORKSPACE STOREFRONT HUB, COUPONS & CHECKOUT LINKS APIs
  // =========================================================================

  @Get("storefront/info")
  async getStorefrontHubInfo(@CurrentTenant() tenant: TenantContext) {
    const storeId = await this.resolveActiveStoreId(tenant);
    return this.dbService.withTenant(
      tenant.workspaceId,
      async (tx) => {
        const [[storeRow], [wsRow], [couponCount], [linkCount], [activeProducts]] = await Promise.all([
          tx.select().from(stores).where(eq(stores.id, storeId)).limit(1),
          tx.select().from(workspaces).where(eq(workspaces.id, tenant.workspaceId)).limit(1),
          tx.select({ count: sql<number>`count(*)::int` }).from(discountCoupons).where(eq(discountCoupons.storeId, storeId)),
          tx.select({ count: sql<number>`count(*)::int` }).from(checkoutLinks).where(eq(checkoutLinks.storeId, storeId)),
          tx
            .select({ count: sql<number>`count(*)::int` })
            .from(products)
            .where(and(eq(products.storeId, storeId), eq(products.status, "active"))),
        ]);

        if (!storeRow || !wsRow) throw new NotFoundException("Active store not found.");
        const publicSlug = getStorePublicSlug(storeRow, wsRow);

        return {
          success: true,
          storefront: {
            storeId: storeRow.id,
            storeName: storeRow.name,
            publicSlug,
            domain: storeRow.domain,
            currencyCode: storeRow.currencyCode,
            storefrontPath: `/store/${publicSlug}`,
            trackingPath: "/track",
            activeProductsCount: Number(activeProducts?.count || 0),
            couponsCount: Number(couponCount?.count || 0),
            checkoutLinksCount: Number(linkCount?.count || 0),
          },
        };
      },
      storeId,
    );
  }

  @Get("storefront/coupons")
  @RequirePermissions("orders:read")
  async listCoupons(@CurrentTenant() tenant: TenantContext) {
    const storeId = await this.resolveActiveStoreId(tenant);
    return this.dbService.withTenant(
      tenant.workspaceId,
      async (tx) => {
        const rows = await tx
          .select()
          .from(discountCoupons)
          .where(eq(discountCoupons.storeId, storeId))
          .orderBy(desc(discountCoupons.createdAt));
        return { success: true, coupons: rows };
      },
      storeId,
    );
  }

  @Post("storefront/coupons")
  @RequirePermissions("orders:write")
  async createCoupon(@CurrentTenant() tenant: TenantContext, @Body() rawBody: unknown) {
    const input = CreateCouponSchema.parse(rawBody);
    if (input.discountType === "percentage" && input.discountValue > 100) {
      throw new BadRequestException("Percentage discount cannot exceed 100%.");
    }
    const storeId = await this.resolveActiveStoreId(tenant);
    assertStoreAllowed(tenant, storeId);

    return this.dbService.withTenant(
      tenant.workspaceId,
      async (tx) => {
        const [existing] = await tx
          .select({ id: discountCoupons.id })
          .from(discountCoupons)
          .where(and(eq(discountCoupons.storeId, storeId), eq(discountCoupons.code, input.code)))
          .limit(1);
        if (existing) {
          throw new ConflictException(`Coupon code "${input.code}" already exists in this store.`);
        }

        const [created] = await tx
          .insert(discountCoupons)
          .values({
            workspaceId: tenant.workspaceId,
            storeId,
            code: input.code,
            title: input.title || `${input.code} Promo`,
            discountType: input.discountType,
            discountValue: input.discountValue,
            minOrderMinor: input.minOrderMinor,
            maxDiscountMinor: input.maxDiscountMinor ?? null,
            usageLimit: input.usageLimit ?? null,
            isActive: input.isActive,
            expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
          })
          .returning();

        await this.audit.log(
          {
            workspaceId: tenant.workspaceId,
            storeId,
            actorId: tenant.userId,
            actorRole: tenant.roleSlug,
            action: "coupon.created",
            entityType: "discount_coupon",
            entityId: created.id,
            newValue: { code: created.code, discountType: created.discountType, discountValue: created.discountValue },
            requestId: tenant.requestId,
            ipAddress: tenant.ipAddress,
          },
          tx,
        );

        return { success: true, coupon: created };
      },
      storeId,
    );
  }

  @Patch("storefront/coupons/:id")
  @RequirePermissions("orders:write")
  async updateCoupon(
    @CurrentTenant() tenant: TenantContext,
    @Param("id") id: string,
    @Body() rawBody: unknown,
  ) {
    const input = UpdateCouponSchema.parse(rawBody);
    const storeId = await this.resolveActiveStoreId(tenant);
    return this.dbService.withTenant(
      tenant.workspaceId,
      async (tx) => {
        const [updated] = await tx
          .update(discountCoupons)
          .set({
            ...(input.title !== undefined ? { title: input.title } : {}),
            ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
            ...(input.usageLimit !== undefined ? { usageLimit: input.usageLimit } : {}),
            ...(input.expiresAt !== undefined
              ? { expiresAt: input.expiresAt ? new Date(input.expiresAt) : null }
              : {}),
            updatedAt: new Date(),
          })
          .where(and(eq(discountCoupons.id, id), eq(discountCoupons.storeId, storeId)))
          .returning();
        if (!updated) throw new NotFoundException("Coupon not found.");
        return { success: true, coupon: updated };
      },
      storeId,
    );
  }

  @Delete("storefront/coupons/:id")
  @RequirePermissions("orders:write")
  async deleteCoupon(@CurrentTenant() tenant: TenantContext, @Param("id") id: string) {
    const storeId = await this.resolveActiveStoreId(tenant);
    return this.dbService.withTenant(
      tenant.workspaceId,
      async (tx) => {
        const deleted = await tx
          .delete(discountCoupons)
          .where(and(eq(discountCoupons.id, id), eq(discountCoupons.storeId, storeId)))
          .returning({ id: discountCoupons.id });
        if (!deleted.length) throw new NotFoundException("Coupon not found.");
        return { success: true, deleted: true };
      },
      storeId,
    );
  }

  @Get("storefront/checkout-links")
  @RequirePermissions("orders:read")
  async listCheckoutLinks(@CurrentTenant() tenant: TenantContext) {
    const storeId = await this.resolveActiveStoreId(tenant);
    return this.dbService.withTenant(
      tenant.workspaceId,
      async (tx) => {
        const rows = await tx
          .select()
          .from(checkoutLinks)
          .where(eq(checkoutLinks.storeId, storeId))
          .orderBy(desc(checkoutLinks.createdAt))
          .limit(100);
        return {
          success: true,
          links: rows.map((l) => ({ ...l, sharePath: `/pay/${l.token}` })),
        };
      },
      storeId,
    );
  }

  @Post("storefront/checkout-links")
  @RequirePermissions("orders:write")
  async createCheckoutLink(@CurrentTenant() tenant: TenantContext, @Body() rawBody: unknown) {
    const input = CreateCheckoutLinkSchema.parse(rawBody);
    const storeId = await this.resolveActiveStoreId(tenant);
    assertStoreAllowed(tenant, storeId);

    return this.dbService.withTenant(
      tenant.workspaceId,
      async (tx) => {
        const [storeRow] = await tx.select().from(stores).where(eq(stores.id, storeId)).limit(1);
        const token = `pay_${randomBytes(9).toString("base64url")}`;
        const expiresAt = input.expiresInDays
          ? new Date(Date.now() + input.expiresInDays * 86400 * 1000)
          : null;

        const [created] = await tx
          .insert(checkoutLinks)
          .values({
            workspaceId: tenant.workspaceId,
            storeId,
            token,
            title: input.title,
            items: input.items,
            couponCode: input.couponCode ? input.couponCode.trim().toUpperCase() : null,
            shippingMinor: input.shippingMinor,
            currencyCode: storeRow?.currencyCode || tenant.storeCurrency || tenant.defaultCurrency,
            paymentMethods: input.paymentMethods,
            customerName: input.customerName,
            customerPhone: input.customerPhone,
            customerEmail: input.customerEmail,
            customerCity: input.customerCity,
            notes: input.notes,
            maxUses: input.maxUses,
            expiresAt,
            createdBy: tenant.userId,
          })
          .returning();

        await this.audit.log(
          {
            workspaceId: tenant.workspaceId,
            storeId,
            actorId: tenant.userId,
            actorRole: tenant.roleSlug,
            action: "checkout_link.created",
            entityType: "checkout_link",
            entityId: created.id,
            newValue: { token: created.token, title: created.title, itemsCount: input.items.length },
            requestId: tenant.requestId,
            ipAddress: tenant.ipAddress,
          },
          tx,
        );

        return {
          success: true,
          link: { ...created, sharePath: `/pay/${created.token}` },
        };
      },
      storeId,
    );
  }

  @Patch("storefront/checkout-links/:id")
  @RequirePermissions("orders:write")
  async toggleCheckoutLink(
    @CurrentTenant() tenant: TenantContext,
    @Param("id") id: string,
    @Body() body: { status?: "active" | "disabled" },
  ) {
    const storeId = await this.resolveActiveStoreId(tenant);
    const nextStatus = body?.status === "disabled" ? "disabled" : "active";
    return this.dbService.withTenant(
      tenant.workspaceId,
      async (tx) => {
        const [updated] = await tx
          .update(checkoutLinks)
          .set({ status: nextStatus, updatedAt: new Date() })
          .where(and(eq(checkoutLinks.id, id), eq(checkoutLinks.storeId, storeId)))
          .returning();
        if (!updated) throw new NotFoundException("Checkout link not found.");
        return { success: true, link: { ...updated, sharePath: `/pay/${updated.token}` } };
      },
      storeId,
    );
  }
}
