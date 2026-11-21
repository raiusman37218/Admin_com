export type CommercePlatformType = "native" | "shopify" | "woocommerce" | "custom_headless";

export interface CommerceAdapterCapabilities {
  catalogPull: boolean;
  catalogPush: boolean;
  orderPull: boolean;
  orderFulfillmentPush: boolean;
  inventorySync: boolean;
  refundsPush: boolean;
  webhooks: boolean;
}

export interface AdapterContext {
  workspaceId: string;
  storeId: string;
  integrationId: string;
  externalDomain?: string | null;
  credentials: Record<string, string>;
  settings?: Record<string, unknown>;
}

export interface CanonicalVariant {
  externalId?: string;
  sku: string;
  barcode?: string;
  title?: string;
  options: Record<string, string>;
  priceMinor: number;
  compareAtMinor?: number | null;
  costMinor?: number;
  inventoryQuantity?: number;
}

export interface CanonicalProduct {
  externalId?: string;
  title: string;
  slug: string;
  description: string;
  status: "active" | "draft" | "archived";
  categoryNames: string[];
  tags: string[];
  mediaUrls: string[];
  attributes: Record<string, unknown>;
  variants: CanonicalVariant[];
}

export interface CanonicalAddress {
  fullName: string;
  phone?: string;
  line1: string;
  line2?: string;
  city: string;
  state?: string;
  postalCode?: string;
  countryCode: string;
}

export interface CanonicalCustomer {
  externalId?: string;
  email?: string;
  phone?: string;
  fullName: string;
  marketingOptIn?: boolean;
  tags?: string[];
  defaultAddress?: CanonicalAddress;
}

export interface CanonicalOrderItem {
  externalLineId?: string;
  externalProductId?: string;
  externalVariantId?: string;
  sku?: string;
  title: string;
  variantLabel?: string;
  quantity: number;
  unitPriceMinor: number;
  discountMinor?: number;
  taxMinor?: number;
}

export interface CanonicalOrder {
  externalId: string;
  orderNumber: string;
  currencyCode: string;
  subtotalMinor: number;
  shippingMinor: number;
  discountMinor: number;
  taxMinor: number;
  totalMinor: number;
  paymentMethod: string;
  paymentStatus: string;
  fulfillmentStatus: string;
  orderStatus: string;
  customer?: CanonicalCustomer;
  shippingAddress?: CanonicalAddress;
  items: CanonicalOrderItem[];
  notes?: string;
  tags?: string[];
  placedAt: string;
  rawPayload?: Record<string, unknown>;
}

export interface CanonicalFulfillment {
  trackingNumber?: string;
  trackingUrl?: string;
  courierName?: string;
  notifyCustomer?: boolean;
  lineItems?: Array<{ externalLineId?: string; sku?: string; quantity: number }>;
}

export interface CanonicalRefund {
  amountMinor: number;
  currencyCode: string;
  reason?: string;
  restock?: boolean;
  method?: string;
}

export interface PaginatedAdapterResult<T> {
  items: T[];
  nextCursor?: string | null;
  hasMore: boolean;
}

export interface CanonicalWebhookEvent {
  topic:
    | "order.created"
    | "order.updated"
    | "order.cancelled"
    | "product.upserted"
    | "product.deleted"
    | "inventory.updated"
    | "customer.upserted"
    | "refund.created"
    | "unknown";
  idempotencyKey: string;
  externalEntityId: string;
  payload: unknown;
  occurredAt: string;
}

export interface CommercePlatformAdapter {
  readonly platform: CommercePlatformType;
  readonly displayName: string;
  readonly capabilities: CommerceAdapterCapabilities;

  verifyConnection(ctx: AdapterContext): Promise<{ ok: boolean; shopName?: string; error?: string }>;
  verifyWebhookSignature(rawBody: Buffer, headers: Record<string, string | undefined>, secret: string): boolean;

  pullProducts(ctx: AdapterContext, cursor?: string): Promise<PaginatedAdapterResult<CanonicalProduct>>;
  pushProduct(ctx: AdapterContext, product: CanonicalProduct): Promise<{ externalId: string }>;
  pushInventoryLevel(ctx: AdapterContext, externalVariantId: string, sku: string, quantity: number): Promise<void>;

  pullOrders(ctx: AdapterContext, sinceIso?: string, cursor?: string): Promise<PaginatedAdapterResult<CanonicalOrder>>;
  pushFulfillment(ctx: AdapterContext, externalOrderId: string, fulfillment: CanonicalFulfillment): Promise<{ externalFulfillmentId?: string }>;
  pushRefund(ctx: AdapterContext, externalOrderId: string, refund: CanonicalRefund): Promise<{ externalRefundId?: string }>;

  pullCustomers(ctx: AdapterContext, cursor?: string): Promise<PaginatedAdapterResult<CanonicalCustomer>>;
  parseWebhookEvent(headers: Record<string, string | undefined>, payload: unknown): CanonicalWebhookEvent;
}
