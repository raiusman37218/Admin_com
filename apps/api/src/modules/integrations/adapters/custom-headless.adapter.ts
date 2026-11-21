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
import { CryptoService } from "../../../common/crypto.service";

/**
 * Standardized adapter for custom-built websites and headless storefronts.
 * Merchants can connect any custom e-commerce site using our Scoped API Keys
 * plus signed bidirectional webhooks (`X-CommerceOS-Signature: sha256=...`).
 */
@Injectable()
export class CustomHeadlessAdapter implements CommercePlatformAdapter {
  readonly platform = "custom_headless" as const;
  readonly displayName = "Custom / Headless Storefront";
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

  async verifyConnection(ctx: AdapterContext): Promise<{ ok: boolean; shopName?: string; error?: string }> {
    if (!ctx.externalDomain) {
      return { ok: true, shopName: "Headless API Store (Push Mode)" };
    }
    try {
      const url = this.crypto.assertSafeExternalUrl(
        ctx.externalDomain.startsWith("http") ? ctx.externalDomain : `https://${ctx.externalDomain}`,
      );
      const res = await fetch(`${url.origin}/health`, { signal: AbortSignal.timeout(8000) }).catch(() => null);
      return { ok: true, shopName: res?.ok ? url.hostname : `${url.hostname} (configured)` };
    } catch (err: unknown) {
      return { ok: false, error: err instanceof Error ? err.message : "Invalid storefront URL" };
    }
  }

  verifyWebhookSignature(
    rawBody: Buffer,
    headers: Record<string, string | undefined>,
    secret: string,
  ): boolean {
    const sig = headers["x-commerceos-signature"] || headers["x-signature"];
    return this.crypto.verifyHmacSha256(rawBody, secret, sig, "hex");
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

  parseWebhookEvent(
    headers: Record<string, string | undefined>,
    payload: unknown,
  ): CanonicalWebhookEvent {
    const obj = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;
    const topic = String(headers["x-commerceos-topic"] || obj.topic || "unknown") as CanonicalWebhookEvent["topic"];
    return {
      topic,
      idempotencyKey: String(headers["x-idempotency-key"] || obj.eventId || `custom-${Date.now()}`),
      externalEntityId: String(obj.externalId || obj.id || ""),
      payload,
      occurredAt: String(obj.occurredAt || new Date().toISOString()),
    };
  }
}
