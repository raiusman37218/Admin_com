import {
  pgTable,
  uuid,
  text,
  boolean,
  integer,
  bigint,
  timestamp,
  jsonb,
  uniqueIndex,
  index,
} from "drizzle-orm/pg-core";

export const users = pgTable(
  "users",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    passwordHash: text("password_hash").notNull(),
    avatarUrl: text("avatar_url"),
    isPlatformSuperAdmin: boolean("is_platform_super_admin").notNull().default(false),
    totpSecretEncrypted: text("totp_secret_encrypted"),
    twoFactorEnabled: boolean("two_factor_enabled").notNull().default(false),
    twoFactorRecoveryCodesHash: jsonb("two_factor_recovery_codes_hash")
      .$type<string[]>()
      .notNull()
      .default([]),
    totpLastUsedStep: bigint("totp_last_used_step", { mode: "number" }),
    status: text("status").notNull().default("active"), // active | disabled
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("users_email_uniq").on(t.email)],
);

export const authChallenges = pgTable(
  "auth_challenges",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    purpose: text("purpose").notNull(), // mfa_login | password_reset
    tokenHash: text("token_hash").notNull(),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    ipAddress: text("ip_address"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("auth_challenges_token_hash_uniq").on(t.tokenHash),
    index("auth_challenges_user_purpose_idx").on(t.userId, t.purpose, t.expiresAt),
  ],
);

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    activeWorkspaceId: uuid("active_workspace_id"),
    activeStoreId: uuid("active_store_id"),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("sessions_token_hash_uniq").on(t.tokenHash),
    index("sessions_user_id_idx").on(t.userId),
  ],
);

export const workspaces = pgTable(
  "workspaces",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    logoUrl: text("logo_url"),
    defaultCurrency: text("default_currency").notNull().default("USD"),
    timezone: text("timezone").notNull().default("UTC"),
    planTier: text("plan_tier").notNull().default("starter"), // starter | growth | scale | enterprise
    featureFlags: jsonb("feature_flags")
      .$type<{
        manufacturingEnabled?: boolean;
        codSettlementsEnabled?: boolean;
        pixelEventsEnabled?: boolean;
        pluginsEnabled?: boolean;
      }>()
      .notNull()
      .default({
        manufacturingEnabled: false,
        codSettlementsEnabled: true,
        pixelEventsEnabled: true,
        pluginsEnabled: true,
      }),
    status: text("status").notNull().default("active"), // active | suspended
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("workspaces_slug_uniq").on(t.slug)],
);

export const roles = pgTable(
  "roles",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(), // owner | admin | manager | staff | custom_*
    name: text("name").notNull(),
    isSystem: boolean("is_system").notNull().default(false),
    permissions: jsonb("permissions").$type<string[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("roles_workspace_slug_uniq").on(t.workspaceId, t.slug),
    index("roles_workspace_idx").on(t.workspaceId),
  ],
);

export const workspaceMembers = pgTable(
  "workspace_members",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "restrict" }),
    status: text("status").notNull().default("active"), // active | invited | disabled
    invitedBy: uuid("invited_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("workspace_members_ws_user_uniq").on(t.workspaceId, t.userId),
    index("workspace_members_user_idx").on(t.userId),
  ],
);

export const stores = pgTable(
  "stores",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    platformType: text("platform_type").notNull().default("native"), // native | shopify | woocommerce | custom_headless
    currencyCode: text("currency_code").notNull().default("USD"),
    countryCode: text("country_code").notNull().default("US"),
    domain: text("domain"),
    logoUrl: text("logo_url"),
    settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
    status: text("status").notNull().default("active"), // active | paused | archived
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("stores_ws_slug_uniq").on(t.workspaceId, t.slug),
    index("stores_workspace_idx").on(t.workspaceId),
  ],
);

export const storeMembers = pgTable(
  "store_members",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
    workspaceMemberId: uuid("workspace_member_id")
      .notNull()
      .references(() => workspaceMembers.id, { onDelete: "cascade" }),
    roleOverrideId: uuid("role_override_id").references(() => roles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("store_members_store_member_uniq").on(t.storeId, t.workspaceMemberId),
    index("store_members_ws_idx").on(t.workspaceId),
  ],
);

export const subscriptions = pgTable(
  "subscriptions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    provider: text("provider").notNull().default("manual"), // manual | stripe | card_direct | bank_transfer | paddle | lemon_squeezy
    externalCustomerId: text("external_customer_id"),
    externalSubscriptionId: text("external_subscription_id"),
    planCode: text("plan_code").notNull().default("starter"),
    billingCycle: text("billing_cycle").notNull().default("monthly"), // monthly | yearly
    paymentMethod: text("payment_method").notNull().default("card"), // card | bank_transfer | manual
    status: text("status").notNull().default("active"), // trialing | active | past_due | cancelled
    maxStores: integer("max_stores").notNull().default(2),
    maxMembers: integer("max_members").notNull().default(5),
    maxMonthlyOrders: integer("max_monthly_orders").notNull().default(1500),
    trialEndsAt: timestamp("trial_ends_at", { withTimezone: true }),
    gracePeriodEndsAt: timestamp("grace_period_ends_at", { withTimezone: true }),
    cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
    lastPaymentAt: timestamp("last_payment_at", { withTimezone: true }),
    currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("subscriptions_ws_uniq").on(t.workspaceId)],
);

export const billingInvoices = pgTable(
  "billing_invoices",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    subscriptionId: uuid("subscription_id").references(() => subscriptions.id, { onDelete: "set null" }),
    invoiceNumber: text("invoice_number").notNull(),
    planCode: text("plan_code").notNull(),
    billingCycle: text("billing_cycle").notNull().default("monthly"), // monthly | yearly
    paymentMethod: text("payment_method").notNull().default("card"), // card | bank_transfer
    provider: text("provider").notNull().default("manual"), // stripe | card_direct | bank_transfer | manual
    status: text("status").notNull().default("pending"), // pending | under_review | paid | failed | rejected | refunded | void
    currencyCode: text("currency_code").notNull().default("USD"),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull().default(0),
    periodStart: timestamp("period_start", { withTimezone: true }),
    periodEnd: timestamp("period_end", { withTimezone: true }),
    externalPaymentId: text("external_payment_id"),
    cardBrand: text("card_brand"),
    cardLast4: text("card_last4"),
    bankName: text("bank_name"),
    bankReference: text("bank_reference"),
    bankSenderName: text("bank_sender_name"),
    receiptUrl: text("receipt_url"),
    notes: text("notes"),
    reviewedBy: uuid("reviewed_by").references(() => users.id, { onDelete: "set null" }),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    rejectionReason: text("rejection_reason"),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("billing_invoices_number_uniq").on(t.invoiceNumber),
    index("billing_invoices_ws_created_idx").on(t.workspaceId, t.createdAt),
    index("billing_invoices_status_idx").on(t.status, t.createdAt),
  ],
);

export const platformBillingSettings = pgTable("platform_billing_settings", {
  id: text("id").primaryKey().default("default"),
  bankAccountTitle: text("bank_account_title").notNull().default("CommerceOS Technologies"),
  bankName: text("bank_name").notNull().default("Meezan Bank / Commercial Bank"),
  accountNumber: text("account_number").notNull().default(""),
  iban: text("iban").notNull().default(""),
  swiftBic: text("swift_bic").notNull().default(""),
  instructions: text("instructions")
    .notNull()
    .default(
      "Transfer the exact invoice amount, include your Workspace Name in the payment reference, and submit the transfer reference below for quick verification.",
    ),
  cardGatewayEnabled: boolean("card_gateway_enabled").notNull().default(true),
  bankTransferEnabled: boolean("bank_transfer_enabled").notNull().default(true),
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const apiKeys = pgTable(
  "api_keys",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storeId: uuid("store_id").references(() => stores.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    keyPrefix: text("key_prefix").notNull(),
    keyHash: text("key_hash").notNull(),
    scopes: jsonb("scopes").$type<string[]>().notNull().default([]),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("api_keys_hash_uniq").on(t.keyHash),
    index("api_keys_ws_idx").on(t.workspaceId),
  ],
);

export const workspaceInvitations = pgTable(
  "workspace_invitations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    name: text("name").notNull().default(""),
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "cascade" }),
    storeIds: jsonb("store_ids").$type<string[]>().notNull().default([]),
    permissions: jsonb("permissions").$type<string[]>().notNull().default([]),
    tokenHash: text("token_hash").notNull(),
    status: text("status").notNull().default("pending"), // pending | accepted | revoked | expired
    invitedBy: uuid("invited_by").references(() => users.id, { onDelete: "set null" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("workspace_invitations_token_uniq").on(t.tokenHash),
    index("workspace_invitations_ws_status_idx").on(t.workspaceId, t.status),
  ],
);

export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storeId: uuid("store_id").references(() => stores.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    category: text("category").notNull().default("order"), // order | cod | inventory | shipping | finance | security
    severity: text("severity").notNull().default("info"), // info | warning | critical | success
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    actionUrl: text("action_url").notNull().default("/"),
    isRead: boolean("is_read").notNull().default(false),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("notifications_ws_created_idx").on(t.workspaceId, t.isRead, t.createdAt)],
);
