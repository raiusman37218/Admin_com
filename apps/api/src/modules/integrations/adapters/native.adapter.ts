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
} from "@commerce-os/shared";

/**
 * Built-in adapter for businesses operating directly inside CommerceOS
 * (social commerce, WhatsApp/Instagram orders, wholesale, or custom direct sales)
 * without an external Shopify or WooCommerce storefront.
 */
@Injectable()
export class NativeDirectStoreAdapter implements CommercePlatformAdapter {
  readonly platform = "native" as const;
  readonly displayName = "Native Direct Store";
  readonly capabilities = {
    catalogPull: false,
    catalogPush: false,
    orderPull: false,
    orderFulfillmentPush: false,
    inventorySync: false,
    refundsPush: false,
    webhooks: false,
  };

  async verifyConnection(): Promise<{ ok: boolean; shopName?: string }> {
    return { ok: true, shopName: "Direct Operations Store" };
  }

  verifyWebhookSignature(): boolean {
    return true;
  }

  async pullProducts(): Promise<PaginatedAdapterResult<CanonicalProduct>> {
    return { items: [], hasMore: false };
  }

  async pushProduct(_ctx: AdapterContext, product: CanonicalProduct): Promise<{ externalId: string }> {
    return { externalId: product.externalId || product.slug };
  }

  async pushInventoryLevel(): Promise<void> {}

  async pullOrders(): Promise<PaginatedAdapterResult<CanonicalOrder>> {
    return { items: [], hasMore: false };
  }

  async pushFulfillment(): Promise<{ externalFulfillmentId?: string }> {
    return {};
  }

  async pushRefund(): Promise<{ externalRefundId?: string }> {
    return {};
  }

  async pullCustomers(): Promise<PaginatedAdapterResult<CanonicalCustomer>> {
    return { items: [], hasMore: false };
  }

  parseWebhookEvent(): CanonicalWebhookEvent {
    return {
      topic: "unknown",
      idempotencyKey: `native-${Date.now()}`,
      externalEntityId: "",
      payload: {},
      occurredAt: new Date().toISOString(),
    };
  }
}
