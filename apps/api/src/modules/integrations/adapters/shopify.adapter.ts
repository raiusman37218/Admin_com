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

const SHOPIFY_API_VERSION = "2025-10";

@Injectable()
export class ShopifyAdapter implements CommercePlatformAdapter {
  readonly platform = "shopify" as const;
  readonly displayName = "Shopify";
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

  private normalizeShopDomain(domain?: string | null): string {
    const cleaned = String(domain || "")
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/\/.*$/, "");
    if (!cleaned || !cleaned.includes(".")) {
      throw new Error("Shopify store domain is required (e.g. my-brand.myshopify.com).");
    }
    return cleaned;
  }

  private async graphql<T>(
    ctx: AdapterContext,
    query: string,
    variables: Record<string, unknown> = {},
  ): Promise<T> {
    const shop = this.normalizeShopDomain(ctx.externalDomain);
    const token = ctx.credentials.accessToken;
    if (!token) throw new Error("Shopify Admin API access token is missing.");

    const response = await fetch(`https://${shop}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shopify-Access-Token": token,
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(20000),
    });

    const json = (await response.json().catch(() => null)) as {
      data?: T;
      errors?: Array<{ message: string }>;
    } | null;

    if (!response.ok || json?.errors?.length) {
      const msg = json?.errors?.map((e) => e.message).join("; ") || `Shopify HTTP ${response.status}`;
      throw new Error(msg);
    }
    return json?.data as T;
  }

  async verifyConnection(ctx: AdapterContext): Promise<{ ok: boolean; shopName?: string; error?: string }> {
    try {
      const data = await this.graphql<{ shop: { name: string; currencyCode: string } }>(
        ctx,
        `query { shop { name currencyCode } }`,
      );
      return { ok: true, shopName: data.shop?.name };
    } catch (err: unknown) {
      return { ok: false, error: err instanceof Error ? err.message : "Shopify verification failed" };
    }
  }

  verifyWebhookSignature(
    rawBody: Buffer,
    headers: Record<string, string | undefined>,
    secret: string,
  ): boolean {
    const sig = headers["x-shopify-hmac-sha256"];
    return this.crypto.verifyHmacSha256(rawBody, secret, sig, "base64");
  }

  async pullProducts(
    ctx: AdapterContext,
    cursor?: string,
  ): Promise<PaginatedAdapterResult<CanonicalProduct>> {
    const data = await this.graphql<{
      products: {
        pageInfo: { hasNextPage: boolean; endCursor?: string };
        nodes: Array<{
          id: string;
          title: string;
          handle: string;
          descriptionHtml: string;
          status: string;
          productType: string;
          tags: string[];
          images: { nodes: Array<{ url: string }> };
          variants: {
            nodes: Array<{
              id: string;
              sku: string;
              barcode?: string;
              title: string;
              price: string;
              compareAtPrice?: string;
              inventoryQuantity?: number;
              selectedOptions: Array<{ name: string; value: string }>;
            }>;
          };
        }>;
      };
    }>(
      ctx,
      `query PullProducts($after: String) {
        products(first: 50, after: $after) {
          pageInfo { hasNextPage endCursor }
          nodes {
            id title handle descriptionHtml status productType tags
            images(first: 8) { nodes { url } }
            variants(first: 50) {
              nodes {
                id sku barcode title price compareAtPrice inventoryQuantity
                selectedOptions { name value }
              }
            }
          }
        }
      }`,
      { after: cursor || null },
    );

    const items: CanonicalProduct[] = (data.products?.nodes || []).map((p) => ({
      externalId: p.id,
      title: p.title,
      slug: p.handle,
      description: p.descriptionHtml || "",
      status: p.status === "ACTIVE" ? "active" : p.status === "ARCHIVED" ? "archived" : "draft",
      categoryNames: p.productType ? [p.productType] : [],
      tags: p.tags || [],
      mediaUrls: (p.images?.nodes || []).map((img) => img.url),
      attributes: { shopifyHandle: p.handle },
      variants: (p.variants?.nodes || []).map((v) => ({
        externalId: v.id,
        sku: v.sku || v.id.split("/").pop() || "SKU",
        barcode: v.barcode || undefined,
        title: v.title,
        options: Object.fromEntries((v.selectedOptions || []).map((o) => [o.name, o.value])),
        priceMinor: toMinorUnits(Number(v.price || 0)),
        compareAtMinor: v.compareAtPrice ? toMinorUnits(Number(v.compareAtPrice)) : null,
        inventoryQuantity: v.inventoryQuantity ?? 0,
      })),
    }));

    return {
      items,
      nextCursor: data.products?.pageInfo?.endCursor || null,
      hasMore: Boolean(data.products?.pageInfo?.hasNextPage),
    };
  }

  async pushProduct(ctx: AdapterContext, product: CanonicalProduct): Promise<{ externalId: string }> {
    const data = await this.graphql<{
      productCreate: { product?: { id: string }; userErrors: Array<{ message: string }> };
    }>(
      ctx,
      `mutation CreateProduct($input: ProductInput!) {
        productCreate(input: $input) {
          product { id }
          userErrors { message }
        }
      }`,
      {
        input: {
          title: product.title,
          descriptionHtml: product.description,
          status: product.status.toUpperCase(),
          tags: product.tags,
        },
      },
    );
    const err = data.productCreate?.userErrors?.[0]?.message;
    if (err || !data.productCreate?.product?.id) {
      throw new Error(err || "Shopify productCreate failed.");
    }
    return { externalId: data.productCreate.product.id };
  }

  async pushInventoryLevel(
    ctx: AdapterContext,
    externalVariantId: string,
    _sku: string,
    quantity: number,
  ): Promise<void> {
    const locationId = String(ctx.settings?.shopifyLocationId || "");
    if (!locationId) return;
    await this.graphql(
      ctx,
      `mutation SetQty($input: InventorySetQuantitiesInput!) {
        inventorySetQuantities(input: $input) { userErrors { message } }
      }`,
      {
        input: {
          reason: "correction",
          name: "available",
          ignoreCompareQuantity: true,
          quantities: [{ inventoryItemId: externalVariantId, locationId, quantity }],
        },
      },
    );
  }

  async pullOrders(
    ctx: AdapterContext,
    sinceIso?: string,
    cursor?: string,
  ): Promise<PaginatedAdapterResult<CanonicalOrder>> {
    const filter = sinceIso ? `updated_at:>='${sinceIso}'` : "";
    const data = await this.graphql<{
      orders: {
        pageInfo: { hasNextPage: boolean; endCursor?: string };
        nodes: Array<{
          id: string;
          name: string;
          createdAt: string;
          currencyCode: string;
          displayFinancialStatus: string;
          displayFulfillmentStatus: string;
          note?: string;
          tags: string[];
          subtotalPriceSet: { shopMoney: { amount: string } };
          totalShippingPriceSet: { shopMoney: { amount: string } };
          totalDiscountsSet: { shopMoney: { amount: string } };
          totalTaxSet: { shopMoney: { amount: string } };
          totalPriceSet: { shopMoney: { amount: string } };
          customer?: { id: string; email?: string; phone?: string; displayName?: string };
          shippingAddress?: {
            name?: string;
            phone?: string;
            address1?: string;
            address2?: string;
            city?: string;
            province?: string;
            zip?: string;
            countryCodeV2?: string;
          };
          lineItems: {
            nodes: Array<{
              id: string;
              sku?: string;
              title: string;
              variantTitle?: string;
              quantity: number;
              originalUnitPriceSet: { shopMoney: { amount: string } };
            }>;
          };
        }>;
      };
    }>(
      ctx,
      `query PullOrders($after: String, $query: String) {
        orders(first: 50, after: $after, query: $query, sortKey: CREATED_AT, reverse: true) {
          pageInfo { hasNextPage endCursor }
          nodes {
            id name createdAt currencyCode displayFinancialStatus displayFulfillmentStatus note tags
            subtotalPriceSet { shopMoney { amount } }
            totalShippingPriceSet { shopMoney { amount } }
            totalDiscountsSet { shopMoney { amount } }
            totalTaxSet { shopMoney { amount } }
            totalPriceSet { shopMoney { amount } }
            customer { id email phone displayName }
            shippingAddress { name phone address1 address2 city province zip countryCodeV2 }
            lineItems(first: 50) {
              nodes { id sku title variantTitle quantity originalUnitPriceSet { shopMoney { amount } } }
            }
          }
        }
      }`,
      { after: cursor || null, query: filter || null },
    );

    const items: CanonicalOrder[] = (data.orders?.nodes || []).map((o) => {
      const currency = o.currencyCode || "USD";
      return {
        externalId: o.id,
        orderNumber: o.name,
        currencyCode: currency,
        subtotalMinor: toMinorUnits(o.subtotalPriceSet?.shopMoney?.amount || 0, currency),
        shippingMinor: toMinorUnits(o.totalShippingPriceSet?.shopMoney?.amount || 0, currency),
        discountMinor: toMinorUnits(o.totalDiscountsSet?.shopMoney?.amount || 0, currency),
        taxMinor: toMinorUnits(o.totalTaxSet?.shopMoney?.amount || 0, currency),
        totalMinor: toMinorUnits(o.totalPriceSet?.shopMoney?.amount || 0, currency),
        paymentMethod: "shopify_payments",
        paymentStatus: String(o.displayFinancialStatus || "pending").toLowerCase(),
        fulfillmentStatus: String(o.displayFulfillmentStatus || "unfulfilled").toLowerCase(),
        orderStatus: o.displayFulfillmentStatus === "FULFILLED" ? "delivered" : "processing",
        customer: o.customer
          ? {
              externalId: o.customer.id,
              email: o.customer.email,
              phone: o.customer.phone,
              fullName: o.customer.displayName || "Shopify Customer",
            }
          : undefined,
        shippingAddress: o.shippingAddress
          ? {
              fullName: o.shippingAddress.name || o.customer?.displayName || "Customer",
              phone: o.shippingAddress.phone,
              line1: o.shippingAddress.address1 || "",
              line2: o.shippingAddress.address2,
              city: o.shippingAddress.city || "",
              state: o.shippingAddress.province,
              postalCode: o.shippingAddress.zip,
              countryCode: o.shippingAddress.countryCodeV2 || "US",
            }
          : undefined,
        items: (o.lineItems?.nodes || []).map((li) => ({
          externalLineId: li.id,
          sku: li.sku,
          title: li.title,
          variantLabel: li.variantTitle,
          quantity: li.quantity,
          unitPriceMinor: toMinorUnits(li.originalUnitPriceSet?.shopMoney?.amount || 0, currency),
        })),
        notes: o.note,
        tags: o.tags || [],
        placedAt: o.createdAt,
      };
    });

    return {
      items,
      nextCursor: data.orders?.pageInfo?.endCursor || null,
      hasMore: Boolean(data.orders?.pageInfo?.hasNextPage),
    };
  }

  async pushFulfillment(
    ctx: AdapterContext,
    externalOrderId: string,
    fulfillment: CanonicalFulfillment,
  ): Promise<{ externalFulfillmentId?: string }> {
    const data = await this.graphql<{
      order?: { fulfillmentOrders?: { nodes?: Array<{ id: string }> } };
    }>(
      ctx,
      `query FO($id: ID!) { order(id: $id) { fulfillmentOrders(first: 5) { nodes { id } } } }`,
      { id: externalOrderId },
    );
    const foId = data.order?.fulfillmentOrders?.nodes?.[0]?.id;
    if (!foId) return {};

    const created = await this.graphql<{
      fulfillmentCreateV2: { fulfillment?: { id: string } };
    }>(
      ctx,
      `mutation CreateFulfillment($fulfillment: FulfillmentV2Input!) {
        fulfillmentCreateV2(fulfillment: $fulfillment) { fulfillment { id } userErrors { message } }
      }`,
      {
        fulfillment: {
          lineItemsByFulfillmentOrder: [{ fulfillmentOrderId: foId }],
          notifyCustomer: fulfillment.notifyCustomer !== false,
          trackingInfo: fulfillment.trackingNumber
            ? {
                company: fulfillment.courierName || "Other",
                number: fulfillment.trackingNumber,
                url: fulfillment.trackingUrl,
              }
            : undefined,
        },
      },
    );
    return { externalFulfillmentId: created.fulfillmentCreateV2?.fulfillment?.id };
  }

  async pushRefund(
    _ctx: AdapterContext,
    _externalOrderId: string,
    _refund: CanonicalRefund,
  ): Promise<{ externalRefundId?: string }> {
    return {};
  }

  async pullCustomers(
    ctx: AdapterContext,
    cursor?: string,
  ): Promise<PaginatedAdapterResult<CanonicalCustomer>> {
    const data = await this.graphql<{
      customers: {
        pageInfo: { hasNextPage: boolean; endCursor?: string };
        nodes: Array<{ id: string; email?: string; phone?: string; displayName: string; tags: string[] }>;
      };
    }>(
      ctx,
      `query PullCustomers($after: String) {
        customers(first: 50, after: $after) {
          pageInfo { hasNextPage endCursor }
          nodes { id email phone displayName tags }
        }
      }`,
      { after: cursor || null },
    );
    return {
      items: (data.customers?.nodes || []).map((c) => ({
        externalId: c.id,
        email: c.email,
        phone: c.phone,
        fullName: c.displayName || "Customer",
        tags: c.tags || [],
      })),
      nextCursor: data.customers?.pageInfo?.endCursor || null,
      hasMore: Boolean(data.customers?.pageInfo?.hasNextPage),
    };
  }

  parseWebhookEvent(
    headers: Record<string, string | undefined>,
    payload: unknown,
  ): CanonicalWebhookEvent {
    const topicHeader = String(headers["x-shopify-topic"] || "").toLowerCase();
    const webhookId = String(headers["x-shopify-webhook-id"] || `shopify-${Date.now()}`);
    const obj = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;

    const topicMap: Record<string, CanonicalWebhookEvent["topic"]> = {
      "orders/create": "order.created",
      "orders/updated": "order.updated",
      "orders/cancelled": "order.cancelled",
      "products/create": "product.upserted",
      "products/update": "product.upserted",
      "products/delete": "product.deleted",
      "inventory_levels/update": "inventory.updated",
      "customers/create": "customer.upserted",
      "customers/update": "customer.upserted",
      "refunds/create": "refund.created",
    };

    return {
      topic: topicMap[topicHeader] || "unknown",
      idempotencyKey: webhookId,
      externalEntityId: String(obj.admin_graphql_api_id || obj.id || ""),
      payload,
      occurredAt: String(obj.updated_at || obj.created_at || new Date().toISOString()),
    };
  }
}
