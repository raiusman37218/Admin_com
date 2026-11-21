import { Injectable } from "@nestjs/common";
import {
  AdapterContext,
  CanonicalCustomer,
  CanonicalFulfillment,
  CanonicalOrder,
  CanonicalProduct,
  CanonicalRefund,
  CanonicalWebhookEvent,
  CommercePlatformAdapter,
  PaginatedAdapterResult,
  toMinorUnits,
} from "@commerce-os/shared";
import { CryptoService } from "../../../common/crypto.service";

@Injectable()
export class WooCommerceAdapter implements CommercePlatformAdapter {
  readonly platform = "woocommerce" as const;
  readonly displayName = "WooCommerce";
  readonly capabilities = {
    catalogPull: true,
    catalogPush: true,
    orderPull: true,
    orderFulfillmentPush: true,
    inventorySync: true,
    refundsPush: true,
    webhooks: true,
  };

  constructor(private readonly crypto: CryptoService) {}

  private baseUrl(ctx: AdapterContext): string {
    const raw = String(ctx.externalDomain || "").trim().replace(/\/+$/, "");
    if (!raw) throw new Error("WooCommerce store URL is required (e.g. https://shop.example.com).");
    return raw.startsWith("http") ? raw : `https://${raw}`;
  }

  private async request<T>(
    ctx: AdapterContext,
    endpoint: string,
    init: RequestInit = {},
  ): Promise<T> {
    const key = ctx.credentials.consumerKey || ctx.credentials.apiKey;
    const secret = ctx.credentials.consumerSecret || ctx.credentials.apiSecret;
    if (!key || !secret) {
      throw new Error("WooCommerce consumerKey and consumerSecret are required.");
    }
    const auth = Buffer.from(`${key}:${secret}`).toString("base64");
    const response = await fetch(`${this.baseUrl(ctx)}/wp-json/wc/v3/${endpoint}`, {
      ...init,
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/json",
        ...(init.headers || {}),
      },
      signal: AbortSignal.timeout(20000),
    });
    const json = await response.json().catch(() => null);
    if (!response.ok) {
      const msg = (json as { message?: string } | null)?.message || `WooCommerce HTTP ${response.status}`;
      throw new Error(msg);
    }
    return json as T;
  }

  async verifyConnection(ctx: AdapterContext): Promise<{ ok: boolean; shopName?: string; error?: string }> {
    try {
      const info = await this.request<{ environment?: { site_url?: string } }>(ctx, "system_status");
      return { ok: true, shopName: info?.environment?.site_url || this.baseUrl(ctx) };
    } catch (err: unknown) {
      return { ok: false, error: err instanceof Error ? err.message : "WooCommerce connection failed" };
    }
  }

  verifyWebhookSignature(
    rawBody: Buffer,
    headers: Record<string, string | undefined>,
    secret: string,
  ): boolean {
    const sig = headers["x-wc-webhook-signature"];
    return this.crypto.verifyHmacSha256(rawBody, secret, sig, "base64");
  }

  async pullProducts(
    ctx: AdapterContext,
    cursor?: string,
  ): Promise<PaginatedAdapterResult<CanonicalProduct>> {
    const page = Number(cursor || 1);
    const list = await this.request<Array<Record<string, unknown>>>(
      ctx,
      `products?per_page=50&page=${page}`,
    );

    const items: CanonicalProduct[] = (list || []).map((p) => {
      const priceMinor = toMinorUnits(Number(p.price || p.regular_price || 0));
      const images = Array.isArray(p.images)
        ? (p.images as Array<{ src?: string }>).map((i) => i.src || "").filter(Boolean)
        : [];
      const cats = Array.isArray(p.categories)
        ? (p.categories as Array<{ name?: string }>).map((c) => c.name || "").filter(Boolean)
        : [];
      return {
        externalId: String(p.id),
        title: String(p.name || "Untitled"),
        slug: String(p.slug || `woo-${p.id}`),
        description: String(p.description || ""),
        status: p.status === "publish" ? "active" : p.status === "trash" ? "archived" : "draft",
        categoryNames: cats,
        tags: Array.isArray(p.tags)
          ? (p.tags as Array<{ name?: string }>).map((t) => t.name || "").filter(Boolean)
          : [],
        mediaUrls: images,
        attributes: { wooType: p.type },
        variants: [
          {
            externalId: String(p.id),
            sku: String(p.sku || `WOO-${p.id}`),
            title: "Default",
            options: {},
            priceMinor,
            compareAtMinor: p.regular_price ? toMinorUnits(Number(p.regular_price)) : null,
            inventoryQuantity: Number(p.stock_quantity ?? 0),
          },
        ],
      };
    });

    return {
      items,
      nextCursor: items.length === 50 ? String(page + 1) : null,
      hasMore: items.length === 50,
    };
  }

  async pushProduct(ctx: AdapterContext, product: CanonicalProduct): Promise<{ externalId: string }> {
    const primary = product.variants[0];
    const created = await this.request<{ id: number }>(ctx, "products", {
      method: "POST",
      body: JSON.stringify({
        name: product.title,
        description: product.description,
        status: product.status === "active" ? "publish" : "draft",
        sku: primary?.sku,
        regular_price: primary ? String(primary.priceMinor / 100) : "0",
      }),
    });
    return { externalId: String(created.id) };
  }

  async pushInventoryLevel(
    ctx: AdapterContext,
    externalVariantId: string,
    _sku: string,
    quantity: number,
  ): Promise<void> {
    await this.request(ctx, `products/${encodeURIComponent(externalVariantId)}`, {
      method: "PUT",
      body: JSON.stringify({ manage_stock: true, stock_quantity: quantity }),
    });
  }

  async pullOrders(
    ctx: AdapterContext,
    sinceIso?: string,
    cursor?: string,
  ): Promise<PaginatedAdapterResult<CanonicalOrder>> {
    const page = Number(cursor || 1);
    const query = new URLSearchParams({ per_page: "50", page: String(page) });
    if (sinceIso) query.set("after", sinceIso);
    const list = await this.request<Array<Record<string, unknown>>>(ctx, `orders?${query.toString()}`);

    const items: CanonicalOrder[] = (list || []).map((o) => {
      const currency = String(o.currency || "USD");
      const billing = (o.billing || {}) as Record<string, string>;
      const shipping = (o.shipping || {}) as Record<string, string>;
      const lineItems = Array.isArray(o.line_items) ? (o.line_items as Array<Record<string, unknown>>) : [];
      return {
        externalId: String(o.id),
        orderNumber: `#${String(o.number || o.id)}`,
        currencyCode: currency,
        subtotalMinor: toMinorUnits(Number(o.total || 0) - Number(o.shipping_total || 0), currency),
        shippingMinor: toMinorUnits(Number(o.shipping_total || 0), currency),
        discountMinor: toMinorUnits(Number(o.discount_total || 0), currency),
        taxMinor: toMinorUnits(Number(o.total_tax || 0), currency),
        totalMinor: toMinorUnits(Number(o.total || 0), currency),
        paymentMethod: String(o.payment_method || "cod"),
        paymentStatus: o.date_paid ? "paid" : "awaiting_payment",
        fulfillmentStatus: o.status === "completed" ? "delivered" : "unfulfilled",
        orderStatus: String(o.status || "processing"),
        customer: {
          externalId: o.customer_id ? String(o.customer_id) : undefined,
          email: billing.email,
          phone: billing.phone,
          fullName: `${billing.first_name || ""} ${billing.last_name || ""}`.trim() || "Woo Customer",
        },
        shippingAddress: {
          fullName: `${shipping.first_name || billing.first_name || ""} ${shipping.last_name || billing.last_name || ""}`.trim(),
          phone: billing.phone,
          line1: shipping.address_1 || billing.address_1 || "",
          line2: shipping.address_2 || billing.address_2,
          city: shipping.city || billing.city || "",
          state: shipping.state || billing.state,
          postalCode: shipping.postcode || billing.postcode,
          countryCode: shipping.country || billing.country || "US",
        },
        items: lineItems.map((li) => ({
          externalLineId: String(li.id),
          externalProductId: String(li.product_id || ""),
          externalVariantId: li.variation_id ? String(li.variation_id) : undefined,
          sku: String(li.sku || ""),
          title: String(li.name || "Item"),
          quantity: Number(li.quantity || 1),
          unitPriceMinor: toMinorUnits(Number(li.price || 0), currency),
        })),
        notes: String(o.customer_note || ""),
        placedAt: String(o.date_created_gmt || o.date_created || new Date().toISOString()),
      };
    });

    return {
      items,
      nextCursor: items.length === 50 ? String(page + 1) : null,
      hasMore: items.length === 50,
    };
  }

  async pushFulfillment(
    ctx: AdapterContext,
    externalOrderId: string,
    fulfillment: CanonicalFulfillment,
  ): Promise<{ externalFulfillmentId?: string }> {
    await this.request(ctx, `orders/${encodeURIComponent(externalOrderId)}`, {
      method: "PUT",
      body: JSON.stringify({
        status: "completed",
        meta_data: fulfillment.trackingNumber
          ? [{ key: "_tracking_number", value: fulfillment.trackingNumber }]
          : [],
      }),
    });
    return { externalFulfillmentId: externalOrderId };
  }

  async pushRefund(
    ctx: AdapterContext,
    externalOrderId: string,
    refund: CanonicalRefund,
  ): Promise<{ externalRefundId?: string }> {
    const created = await this.request<{ id: number }>(
      ctx,
      `orders/${encodeURIComponent(externalOrderId)}/refunds`,
      {
        method: "POST",
        body: JSON.stringify({
          amount: String(refund.amountMinor / 100),
          reason: refund.reason || "",
        }),
      },
    );
    return { externalRefundId: String(created.id) };
  }

  async pullCustomers(
    ctx: AdapterContext,
    cursor?: string,
  ): Promise<PaginatedAdapterResult<CanonicalCustomer>> {
    const page = Number(cursor || 1);
    const list = await this.request<Array<Record<string, unknown>>>(
      ctx,
      `customers?per_page=50&page=${page}`,
    );
    return {
      items: (list || []).map((c) => ({
        externalId: String(c.id),
        email: String(c.email || ""),
        fullName: `${String(c.first_name || "")} ${String(c.last_name || "")}`.trim() || "Customer",
      })),
      nextCursor: list.length === 50 ? String(page + 1) : null,
      hasMore: list.length === 50,
    };
  }

  parseWebhookEvent(
    headers: Record<string, string | undefined>,
    payload: unknown,
  ): CanonicalWebhookEvent {
    const topic = String(headers["x-wc-webhook-topic"] || "").toLowerCase();
    const deliveryId = String(headers["x-wc-webhook-delivery-id"] || `woo-${Date.now()}`);
    const obj = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;

    const topicMap: Record<string, CanonicalWebhookEvent["topic"]> = {
      "order.created": "order.created",
      "order.updated": "order.updated",
      "product.created": "product.upserted",
      "product.updated": "product.upserted",
      "product.deleted": "product.deleted",
      "customer.created": "customer.upserted",
      "customer.updated": "customer.upserted",
    };

    return {
      topic: topicMap[topic] || "unknown",
      idempotencyKey: deliveryId,
      externalEntityId: String(obj.id || ""),
      payload,
      occurredAt: new Date().toISOString(),
    };
  }
}
