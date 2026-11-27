import {
  pgTable,
  uuid,
  text,
  integer,
  bigint,
  boolean,
  timestamp,
  jsonb,
  uniqueIndex,
  index,
} from "drizzle-orm/pg-core";
import { workspaces, stores, users } from "./identity";
import { products, productVariants } from "./catalog";

export const customers = pgTable(
  "customers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
    fullName: text("full_name").notNull(),
    email: text("email"),
    phone: text("phone"),
    city: text("city").notNull().default(""),
    countryCode: text("country_code").notNull().default("US"),
    marketingOptIn: boolean("marketing_opt_in").notNull().default(false),
    tags: jsonb("tags").$type<string[]>().notNull().default([]),
    notes: text("notes").notNull().default(""),
    ordersCount: integer("orders_count").notNull().default(0),
    lifetimeValueMinor: bigint("lifetime_value_minor", { mode: "number" }).notNull().default(0),
    storeCreditBalanceMinor: bigint("store_credit_balance_minor", { mode: "number" }).notNull().default(0),
    loyaltyPointsBalance: integer("loyalty_points_balance").notNull().default(0),
    currencyCode: text("currency_code").notNull().default("USD"),
    externalCustomerId: text("external_customer_id"),
    riskScore: integer("risk_score").notNull().default(0),
    isBlocked: boolean("is_blocked").notNull().default(false),
    segmentOverride: text("segment_override"),
    lastContactedAt: timestamp("last_contacted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("customers_ws_store_idx").on(t.workspaceId, t.storeId),
    index("customers_store_email_idx").on(t.storeId, t.email),
    index("customers_store_phone_idx").on(t.storeId, t.phone),
  ],
);

export const customerAddresses = pgTable(
  "customer_addresses",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    customerId: uuid("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "cascade" }),
    label: text("label").notNull().default("Shipping"),
    fullName: text("full_name").notNull(),
    phone: text("phone").notNull().default(""),
    line1: text("line1").notNull(),
    line2: text("line2").notNull().default(""),
    city: text("city").notNull(),
    state: text("state").notNull().default(""),
    postalCode: text("postal_code").notNull().default(""),
    countryCode: text("country_code").notNull().default("US"),
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("customer_addresses_customer_idx").on(t.customerId)],
);

export const orders = pgTable(
  "orders",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
    customerId: uuid("customer_id").references(() => customers.id, { onDelete: "set null" }),
    orderNumber: text("order_number").notNull(),
    sourcePlatform: text("source_platform").notNull().default("native"), // native | shopify | woocommerce | custom_headless | manual
    externalOrderId: text("external_order_id"),
    currencyCode: text("currency_code").notNull().default("USD"),

    // Exact minor-unit monetary fields (immutable snapshot at checkout)
    subtotalMinor: bigint("subtotal_minor", { mode: "number" }).notNull().default(0),
    shippingMinor: bigint("shipping_minor", { mode: "number" }).notNull().default(0),
    discountMinor: bigint("discount_minor", { mode: "number" }).notNull().default(0),
    taxMinor: bigint("tax_minor", { mode: "number" }).notNull().default(0),
    totalMinor: bigint("total_minor", { mode: "number" }).notNull().default(0),
    advancePaidMinor: bigint("advance_paid_minor", { mode: "number" }).notNull().default(0),
    codDueMinor: bigint("cod_due_minor", { mode: "number" }).notNull().default(0),

    // Frozen COGS snapshot captured on delivery
    cogsSnapshotMinor: bigint("cogs_snapshot_minor", { mode: "number" }),
    cogsSnapshotAt: timestamp("cogs_snapshot_at", { withTimezone: true }),
    cogsSnapshotBreakdown: jsonb("cogs_snapshot_breakdown").$type<Record<string, unknown>>().notNull().default({}),

    // Lifecycle statuses & optimistic locking
    version: integer("version").notNull().default(1),
    idempotencyKey: text("idempotency_key"),
    orderStatus: text("order_status").notNull().default("pending"), // draft | pending | awaiting_confirmation | confirmed | processing | ready_to_ship | shipped | out_for_delivery | delivered | delivery_failed | return_requested | return_in_transit | returned | cancelled
    codConfirmationStatus: text("cod_confirmation_status").notNull().default("not_required"), // not_required | pending | confirmed | no_answer | rejected
    paymentMethod: text("payment_method").notNull().default("cod"),
    paymentStatus: text("payment_status").notNull().default("awaiting_payment"),
    paymentProofStatus: text("payment_proof_status").notNull().default("awaiting_payment"),
    paymentReference: text("payment_reference"),
    fulfillmentStatus: text("fulfillment_status").notNull().default("unfulfilled"),

    // Courier & tracking state (denormalized latest fulfillment for fast grid queries)
    courierAccountId: uuid("courier_account_id"),
    courierProvider: text("courier_provider"),
    courierTrackingNumber: text("courier_tracking_number"),
    courierServiceType: text("courier_service_type"),
    courierRawStatus: text("courier_raw_status"),
    courierNormalizedStatus: text("courier_normalized_status").notNull().default("unassigned"),
    courierLastSyncedAt: timestamp("courier_last_synced_at", { withTimezone: true }),
    courierSyncError: text("courier_sync_error"),

    // Snapshots & notes
    shippingSnapshot: jsonb("shipping_snapshot")
      .$type<{
        fullName?: string;
        email?: string;
        phone?: string;
        line1?: string;
        line2?: string;
        city?: string;
        state?: string;
        postalCode?: string;
        countryCode?: string;
      }>()
      .notNull()
      .default({}),
    paymentSnapshot: jsonb("payment_snapshot").$type<Record<string, unknown>>().notNull().default({}),
    tags: jsonb("tags").$type<string[]>().notNull().default([]),
    internalNotes: text("internal_notes").notNull().default(""),

    // Revenue recognition & lifecycle timestamps
    advanceVerifiedAt: timestamp("advance_verified_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    returnedAt: timestamp("returned_at", { withTimezone: true }),
    returnedRestockedAt: timestamp("returned_restocked_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelReason: text("cancel_reason"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    placedAt: timestamp("placed_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("orders_store_number_uniq").on(t.storeId, t.orderNumber),
    index("orders_ws_store_created_idx").on(t.workspaceId, t.storeId, t.createdAt),
    index("orders_ws_delivered_idx").on(t.workspaceId, t.deliveredAt),
    index("orders_tracking_idx").on(t.workspaceId, t.courierTrackingNumber),
    index("orders_external_idx").on(t.storeId, t.externalOrderId),
  ],
);

export const orderItems = pgTable(
  "order_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
    variantId: uuid("variant_id").references(() => productVariants.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    sku: text("sku").notNull().default(""),
    variantLabel: text("variant_label").notNull().default(""),
    quantity: integer("quantity").notNull().default(1),
    qtyReserved: integer("qty_reserved").notNull().default(0),
    qtyFulfilled: integer("qty_fulfilled").notNull().default(0),
    qtyReturned: integer("qty_returned").notNull().default(0),
    qtyCancelled: integer("qty_cancelled").notNull().default(0),
    unitPriceMinor: bigint("unit_price_minor", { mode: "number" }).notNull().default(0),
    unitCostMinor: bigint("unit_cost_minor", { mode: "number" }).notNull().default(0),
    lineTotalMinor: bigint("line_total_minor", { mode: "number" }).notNull().default(0),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [index("order_items_order_idx").on(t.orderId)],
);

export const orderFulfillments = pgTable(
  "order_fulfillments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    courierAccountId: uuid("courier_account_id"),
    provider: text("provider").notNull().default("manual"),
    trackingNumber: text("tracking_number"),
    trackingUrl: text("tracking_url"),
    serviceType: text("service_type").notNull().default("COD"),
    rawStatus: text("raw_status").notNull().default("booked"),
    normalizedStatus: text("normalized_status").notNull().default("booked"),
    rawResponse: jsonb("raw_response").$type<Record<string, unknown>>().notNull().default({}),
    bookedAt: timestamp("booked_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("order_fulfillments_order_idx").on(t.orderId),
    index("order_fulfillments_tracking_idx").on(t.workspaceId, t.trackingNumber),
  ],
);

export const orderReturns = pgTable(
  "order_returns",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storeId: uuid("store_id").references(() => stores.id, { onDelete: "set null" }),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    customerId: uuid("customer_id").references(() => customers.id, { onDelete: "set null" }),
    rmaNumber: text("rma_number").notNull().default(""),
    resolutionType: text("resolution_type").notNull().default("refund"), // refund | exchange | store_credit
    qcStatus: text("qc_status").notNull().default("pending"), // pending | inspected
    returnStatus: text("return_status").notNull().default("No return"),
    returnReason: text("return_reason").notNull().default(""),
    returnResolution: text("return_resolution").notNull().default(""),
    refundAmountMinor: bigint("refund_amount_minor", { mode: "number" }).notNull().default(0),
    refundMethod: text("refund_method"),
    exchangeOrderId: uuid("exchange_order_id"),
    refundTransactionId: uuid("refund_transaction_id"),
    restockedAt: timestamp("restocked_at", { withTimezone: true }),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("order_returns_order_idx").on(t.orderId),
    index("order_returns_ws_idx").on(t.workspaceId, t.createdAt),
  ],
);

export const orderReturnItems = pgTable(
  "order_return_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    returnId: uuid("return_id")
      .notNull()
      .references(() => orderReturns.id, { onDelete: "cascade" }),
    orderItemId: uuid("order_item_id"),
    productId: uuid("product_id"),
    variantId: uuid("variant_id"),
    title: text("title").notNull().default("Item"),
    sku: text("sku").notNull().default(""),
    quantity: integer("quantity").notNull().default(1),
    unitPriceMinor: bigint("unit_price_minor", { mode: "number" }).notNull().default(0),
    qcOutcome: text("qc_outcome").notNull().default("pending"), // pending | restock | damaged | dispose
    processed: boolean("processed").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("order_return_items_return_idx").on(t.returnId)],
);

export const refunds = pgTable(
  "refunds",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storeId: uuid("store_id").references(() => stores.id, { onDelete: "set null" }),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    returnId: uuid("return_id").references(() => orderReturns.id, { onDelete: "set null" }),
    customerId: uuid("customer_id").references(() => customers.id, { onDelete: "set null" }),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull().default(0),
    currencyCode: text("currency_code").notNull().default("USD"),
    method: text("method").notNull().default("bank_transfer"),
    accountId: uuid("account_id"),
    financeTransactionId: uuid("finance_transaction_id"),
    reason: text("reason").notNull().default(""),
    status: text("status").notNull().default("completed"),
    processedBy: uuid("processed_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("refunds_ws_order_idx").on(t.workspaceId, t.orderId)],
);

export const customerCommunications = pgTable(
  "customer_communications",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storeId: uuid("store_id").references(() => stores.id, { onDelete: "set null" }),
    customerId: uuid("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "cascade" }),
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "set null" }),
    channel: text("channel").notNull().default("note"), // call | whatsapp | sms | email | note
    direction: text("direction").notNull().default("outbound"), // outbound | inbound | internal
    outcome: text("outcome").notNull().default("info"), // confirmed | no_answer | callback | rejected | info
    summary: text("summary").notNull().default(""),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("customer_comms_customer_idx").on(t.customerId, t.createdAt),
    index("customer_comms_ws_idx").on(t.workspaceId, t.createdAt),
  ],
);

export const customerSegments = pgTable(
  "customer_segments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    description: text("description").notNull().default(""),
    rules: jsonb("rules")
      .$type<{
        minOrders?: number;
        minLtv?: number;
        maxCodReliability?: number;
        minDaysInactive?: number;
        requiredTag?: string;
        isBlocked?: boolean;
      }>()
      .notNull()
      .default({}),
    isSystem: boolean("is_system").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("customer_segments_ws_slug_uniq").on(t.workspaceId, t.slug)],
);

export const codVerifications = pgTable(
  "cod_verifications",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    customerId: uuid("customer_id").references(() => customers.id, { onDelete: "set null" }),
    status: text("status").notNull().default("pending"), // pending | confirmed | no_answer | callback_requested | rejected
    riskScore: integer("risk_score").notNull().default(0),
    riskReasons: jsonb("risk_reasons").$type<string[]>().notNull().default([]),
    isSuspectedDuplicate: boolean("is_suspected_duplicate").notNull().default(false),
    duplicateOfOrderId: uuid("duplicate_of_order_id"),
    attemptsCount: integer("attempts_count").notNull().default(0),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
    lastChannel: text("last_channel"),
    verifiedBy: uuid("verified_by").references(() => users.id, { onDelete: "set null" }),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    notes: text("notes").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("cod_verifications_order_uniq").on(t.orderId),
    index("cod_verifications_ws_status_idx").on(t.workspaceId, t.status),
  ],
);

export const orderFulfillmentItems = pgTable(
  "order_fulfillment_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    fulfillmentId: uuid("fulfillment_id")
      .notNull()
      .references(() => orderFulfillments.id, { onDelete: "cascade" }),
    orderItemId: uuid("order_item_id")
      .notNull()
      .references(() => orderItems.id, { onDelete: "cascade" }),
    quantity: integer("quantity").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("order_fulfillment_items_fulfillment_idx").on(t.fulfillmentId)],
);

export const shipmentEvents = pgTable(
  "shipment_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    fulfillmentId: uuid("fulfillment_id").references(() => orderFulfillments.id, { onDelete: "cascade" }),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("booked"),
    rawStatus: text("raw_status").notNull().default(""),
    location: text("location").notNull().default(""),
    description: text("description").notNull().default(""),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("shipment_events_order_idx").on(t.orderId, t.occurredAt)],
);

export const savedViews = pgTable(
  "saved_views",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    module: text("module").notNull(), // orders | products | inventory
    name: text("name").notNull(),
    filters: jsonb("filters").$type<Record<string, unknown>>().notNull().default({}),
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("saved_views_ws_module_idx").on(t.workspaceId, t.module)],
);

export const discountCoupons = pgTable(
  "discount_coupons",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
    code: text("code").notNull(),
    title: text("title").notNull().default(""),
    discountType: text("discount_type").notNull().default("percentage"), // percentage | fixed
    discountValue: bigint("discount_value", { mode: "number" }).notNull().default(0), // 1..100 for percentage, minor units for fixed
    minOrderMinor: bigint("min_order_minor", { mode: "number" }).notNull().default(0),
    maxDiscountMinor: bigint("max_discount_minor", { mode: "number" }),
    usageLimit: integer("usage_limit"),
    usedCount: integer("used_count").notNull().default(0),
    isActive: boolean("is_active").notNull().default(true),
    startsAt: timestamp("starts_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("discount_coupons_store_code_uniq").on(t.storeId, t.code),
    index("discount_coupons_ws_store_idx").on(t.workspaceId, t.storeId, t.isActive),
  ],
);

export const checkoutLinks = pgTable(
  "checkout_links",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
    token: text("token").notNull(),
    title: text("title").notNull().default("Express Order Link"),
    items: jsonb("items")
      .$type<
        Array<{
          productId?: string | null;
          variantId?: string | null;
          title: string;
          sku?: string;
          variantLabel?: string;
          quantity: number;
          unitPriceMinor: number;
          imageUrl?: string | null;
        }>
      >()
      .notNull()
      .default([]),
    couponCode: text("coupon_code"),
    shippingMinor: bigint("shipping_minor", { mode: "number" }).notNull().default(0),
    currencyCode: text("currency_code").notNull().default("USD"),
    paymentMethods: jsonb("payment_methods").$type<string[]>().notNull().default(["cod", "bank_transfer", "card"]),
    customerName: text("customer_name").notNull().default(""),
    customerPhone: text("customer_phone").notNull().default(""),
    customerEmail: text("customer_email").notNull().default(""),
    customerCity: text("customer_city").notNull().default(""),
    notes: text("notes").notNull().default(""),
    status: text("status").notNull().default("active"), // active | completed | expired | disabled
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "set null" }),
    maxUses: integer("max_uses").notNull().default(1),
    usedCount: integer("used_count").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("checkout_links_token_uniq").on(t.token),
    index("checkout_links_ws_store_idx").on(t.workspaceId, t.storeId, t.createdAt),
  ],
);

export const loyaltyPrograms = pgTable(
  "loyalty_programs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(true),
    pointsPerUnit: integer("points_per_unit").notNull().default(1),
    spendUnitMinor: bigint("spend_unit_minor", { mode: "number" }).notNull().default(10000), // e.g. 100.00 spent earns pointsPerUnit
    pointValueMinor: bigint("point_value_minor", { mode: "number" }).notNull().default(100), // e.g. 1 point = 1.00 store credit
    minRedeemPoints: integer("min_redeem_points").notNull().default(50),
    returnWindowDays: integer("return_window_days").notNull().default(14),
    allowSelfServiceReturns: boolean("allow_self_service_returns").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("loyalty_programs_ws_uniq").on(t.workspaceId)],
);

export const storeCreditTransactions = pgTable(
  "store_credit_transactions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storeId: uuid("store_id").references(() => stores.id, { onDelete: "set null" }),
    customerId: uuid("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "cascade" }),
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "set null" }),
    returnId: uuid("return_id").references(() => orderReturns.id, { onDelete: "set null" }),
    kind: text("kind").notNull().default("credit_issued"), // credit_issued | credit_redeemed | rma_credit | points_earned | points_redeemed | points_converted | adjustment
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull().default(0),
    pointsDelta: integer("points_delta").notNull().default(0),
    balanceAfterMinor: bigint("balance_after_minor", { mode: "number" }).notNull().default(0),
    pointsAfter: integer("points_after").notNull().default(0),
    currencyCode: text("currency_code").notNull().default("USD"),
    reason: text("reason").notNull().default(""),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("store_credit_tx_ws_created_idx").on(t.workspaceId, t.createdAt),
    index("store_credit_tx_customer_idx").on(t.customerId, t.createdAt),
  ],
);
