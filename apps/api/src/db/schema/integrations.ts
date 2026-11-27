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

export const storeIntegrations = pgTable(
  "store_integrations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
    platform: text("platform").notNull(), // native | shopify | woocommerce | custom_headless | meta_capi
    status: text("status").notNull().default("connected"), // connected | paused | error | disconnected
    externalDomain: text("external_domain"),
    /** AES-256-GCM envelope-encrypted JSON payload (accessToken, apiKey, apiSecret, webhookSecret) */
    credentialsEncrypted: text("credentials_encrypted").notNull().default(""),
    settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
    syncCursor: jsonb("sync_cursor").$type<Record<string, unknown>>().notNull().default({}),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("store_integrations_store_platform_uniq").on(t.storeId, t.platform),
    index("store_integrations_ws_idx").on(t.workspaceId),
  ],
);

export const externalEntityMappings = pgTable(
  "external_entity_mappings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
    platform: text("platform").notNull(),
    entityType: text("entity_type").notNull(), // product | variant | order | customer | fulfillment
    internalId: uuid("internal_id").notNull(),
    externalId: text("external_id").notNull(),
    syncHash: text("sync_hash"),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("ext_mappings_store_platform_ext_uniq").on(
      t.storeId,
      t.platform,
      t.entityType,
      t.externalId,
    ),
    index("ext_mappings_internal_idx").on(t.storeId, t.entityType, t.internalId),
  ],
);

export const courierAccounts = pgTable(
  "courier_accounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    code: text("code").notNull(),
    name: text("name").notNull(),
    provider: text("provider").notNull(), // postex | leopards | tcs | mnp | trax | shippo | easypost | manual | custom
    status: text("status").notNull().default("active"), // active | paused | disconnected
    isDefault: boolean("is_default").notNull().default(false),
    apiBaseUrl: text("api_base_url"),
    merchantId: text("merchant_id"),
    pickupAddressCode: text("pickup_address_code"),
    /** AES-256-GCM envelope-encrypted JSON credentials (never exposed raw!) */
    credentialsEncrypted: text("credentials_encrypted").notNull().default(""),
    settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
    capabilities: jsonb("capabilities")
      .$type<{
        booking: boolean;
        tracking: boolean;
        settlements: boolean;
        cities: boolean;
        webhooks: boolean;
      }>()
      .notNull()
      .default({ booking: false, tracking: false, settlements: false, cities: false, webhooks: false }),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("courier_accounts_ws_code_uniq").on(t.workspaceId, t.code),
    index("courier_accounts_ws_status_idx").on(t.workspaceId, t.status),
  ],
);

export const installedPlugins = pgTable(
  "installed_plugins",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    pluginKey: text("plugin_key").notNull(),
    name: text("name").notNull(),
    version: text("version").notNull().default("1.0.0"),
    category: text("category").notNull().default("Automation"),
    description: text("description").notNull().default(""),
    enabled: boolean("enabled").notNull().default(true),
    isCustom: boolean("is_custom").notNull().default(false),
    hooks: jsonb("hooks").$type<string[]>().notNull().default([]),
    webhookUrl: text("webhook_url"),
    secretEncrypted: text("secret_encrypted"),
    settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("installed_plugins_ws_key_uniq").on(t.workspaceId, t.pluginKey)],
);

export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    pluginKey: text("plugin_key").notNull(),
    hookName: text("hook_name").notNull(),
    targetUrl: text("target_url").notNull(),
    status: text("status").notNull(), // queued | success | failed
    httpStatus: integer("http_status"),
    attemptCount: integer("attempt_count").notNull().default(1),
    message: text("message").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("webhook_deliveries_ws_created_idx").on(t.workspaceId, t.createdAt)],
);

export const pixelEvents = pgTable(
  "pixel_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storeId: uuid("store_id").references(() => stores.id, { onDelete: "cascade" }),
    eventName: text("event_name").notNull(),
    eventId: text("event_id"),
    source: text("source").notNull().default("server"),
    success: boolean("success").notNull().default(false),
    httpStatus: integer("http_status"),
    traceId: text("trace_id"),
    eventsReceived: integer("events_received"),
    eventSourceUrl: text("event_source_url"),
    valueMinor: bigint("value_minor", { mode: "number" }),
    currencyCode: text("currency_code").default("USD"),
    contentIds: jsonb("content_ids").$type<string[]>().notNull().default([]),
    emailHashed: boolean("email_hashed").notNull().default(false),
    phoneHashed: boolean("phone_hashed").notNull().default(false),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("pixel_events_ws_created_idx").on(t.workspaceId, t.createdAt)],
);

export const newsletterSubscribers = pgTable(
  "newsletter_subscribers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storeId: uuid("store_id").references(() => stores.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    source: text("source").notNull().default("manual"),
    discountCode: text("discount_code"),
    status: text("status").notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("newsletter_ws_email_uniq").on(t.workspaceId, t.email)],
);

/**
 * Platform-wide immutable append-only audit log (protected by PostgreSQL BEFORE UPDATE/DELETE trigger).
 */
export const auditLogs = pgTable(
  "audit_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storeId: uuid("store_id"),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    actorRole: text("actor_role").notNull().default("system"),
    action: text("action").notNull(), // e.g. order.updated, finance.voided, role.changed
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    previousValue: jsonb("previous_value").$type<Record<string, unknown>>().notNull().default({}),
    newValue: jsonb("new_value").$type<Record<string, unknown>>().notNull().default({}),
    note: text("note"),
    requestId: text("request_id").notNull(),
    ipAddress: text("ip_address"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("audit_logs_ws_created_idx").on(t.workspaceId, t.createdAt),
    index("audit_logs_entity_idx").on(t.workspaceId, t.entityType, t.entityId),
  ],
);

export const messagingAccounts = pgTable(
  "messaging_accounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(), // whatsapp_cloud | twilio_sms | wati | custom_webhook
    name: text("name").notNull(),
    status: text("status").notNull().default("active"), // active | paused
    credentialsEncrypted: text("credentials_encrypted").notNull().default(""),
    templates: jsonb("templates")
      .$type<{
        codConfirmation?: string;
        orderShipped?: string;
        deliveryFailed?: string;
      }>()
      .notNull()
      .default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("messaging_accounts_ws_idx").on(t.workspaceId, t.provider)],
);

export const crmAutomationRules = pgTable(
  "crm_automation_rules",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storeId: uuid("store_id").references(() => stores.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    triggerEvent: text("trigger_event").notNull(), // order_placed_cod | order_shipped | out_for_delivery | ndr_failed | order_delivered | abandoned_checkout
    channel: text("channel").notNull().default("whatsapp"), // whatsapp | sms | email
    messagingAccountId: uuid("messaging_account_id").references(() => messagingAccounts.id, {
      onDelete: "set null",
    }),
    templateBody: text("template_body").notNull(),
    delayMinutes: integer("delay_minutes").notNull().default(0),
    isActive: boolean("is_active").notNull().default(true),
    sentCount: integer("sent_count").notNull().default(0),
    lastTriggeredAt: timestamp("last_triggered_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("crm_automation_rules_ws_trigger_idx").on(t.workspaceId, t.triggerEvent, t.isActive)],
);

export const crmCampaigns = pgTable(
  "crm_campaigns",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storeId: uuid("store_id").references(() => stores.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    channel: text("channel").notNull().default("whatsapp"), // whatsapp | sms | email
    messagingAccountId: uuid("messaging_account_id").references(() => messagingAccounts.id, {
      onDelete: "set null",
    }),
    segmentSlug: text("segment_slug").notNull().default("all"), // all | vip | returning | new | at_risk | opted_in | custom
    subject: text("subject").notNull().default(""),
    messageBody: text("message_body").notNull(),
    couponCode: text("coupon_code"),
    status: text("status").notNull().default("draft"), // draft | sending | sent | failed
    recipientsCount: integer("recipients_count").notNull().default(0),
    sentCount: integer("sent_count").notNull().default(0),
    failedCount: integer("failed_count").notNull().default(0),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("crm_campaigns_ws_created_idx").on(t.workspaceId, t.createdAt)],
);

export const messageDispatches = pgTable(
  "message_dispatches",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storeId: uuid("store_id").references(() => stores.id, { onDelete: "cascade" }),
    customerId: uuid("customer_id"),
    orderId: uuid("order_id"),
    campaignId: uuid("campaign_id").references(() => crmCampaigns.id, { onDelete: "set null" }),
    automationRuleId: uuid("automation_rule_id").references(() => crmAutomationRules.id, {
      onDelete: "set null",
    }),
    messagingAccountId: uuid("messaging_account_id").references(() => messagingAccounts.id, {
      onDelete: "set null",
    }),
    channel: text("channel").notNull().default("whatsapp"), // whatsapp | sms | email
    provider: text("provider").notNull().default("simulated"),
    direction: text("direction").notNull().default("outbound"), // outbound | inbound
    recipient: text("recipient").notNull().default(""),
    body: text("body").notNull().default(""),
    status: text("status").notNull().default("sent"), // queued | sent | delivered | failed | received
    externalMessageId: text("external_message_id"),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("message_dispatches_ws_created_idx").on(t.workspaceId, t.createdAt),
    index("message_dispatches_order_idx").on(t.orderId),
  ],
);

export const courierRoutingRules = pgTable(
  "courier_routing_rules",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    priority: integer("priority").notNull().default(10),
    isActive: boolean("is_active").notNull().default(true),
    targetCourierAccountId: uuid("target_courier_account_id")
      .notNull()
      .references(() => courierAccounts.id, { onDelete: "cascade" }),
    conditions: jsonb("conditions")
      .$type<{
        cities?: string[];
        paymentMethod?: "cod" | "prepaid" | "any";
        minCodMinor?: number | null;
        maxCodMinor?: number | null;
        minItems?: number | null;
        maxItems?: number | null;
      }>()
      .notNull()
      .default({}),
    matchedCount: integer("matched_count").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("courier_routing_rules_ws_prio_idx").on(t.workspaceId, t.isActive, t.priority)],
);

export const dispatchManifests = pgTable(
  "dispatch_manifests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storeId: uuid("store_id").references(() => stores.id, { onDelete: "set null" }),
    manifestNumber: text("manifest_number").notNull(),
    courierAccountId: uuid("courier_account_id").references(() => courierAccounts.id, {
      onDelete: "set null",
    }),
    courierName: text("courier_name").notNull().default("Courier"),
    provider: text("provider").notNull().default("manual"),
    orderIds: jsonb("order_ids").$type<string[]>().notNull().default([]),
    trackingNumbers: jsonb("tracking_numbers").$type<string[]>().notNull().default([]),
    parcelsCount: integer("parcels_count").notNull().default(0),
    totalCodMinor: bigint("total_cod_minor", { mode: "number" }).notNull().default(0),
    currencyCode: text("currency_code").notNull().default("USD"),
    riderName: text("rider_name").notNull().default(""),
    riderPhone: text("rider_phone").notNull().default(""),
    notes: text("notes").notNull().default(""),
    handedOverAt: timestamp("handed_over_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("dispatch_manifests_number_uniq").on(t.manifestNumber),
    index("dispatch_manifests_ws_created_idx").on(t.workspaceId, t.createdAt),
  ],
);
