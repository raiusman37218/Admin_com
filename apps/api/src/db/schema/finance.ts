import {
  pgTable,
  uuid,
  text,
  integer,
  bigint,
  boolean,
  date,
  timestamp,
  jsonb,
  numeric,
  uniqueIndex,
  index,
} from "drizzle-orm/pg-core";
import { workspaces, stores, users } from "./identity";
import { orders } from "./orders";

export const financeAccounts = pgTable(
  "finance_accounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    kind: text("kind").notNull().default("bank"), // courier_wallet | mobile_wallet | bank | cash | gateway
    holder: text("holder").notNull().default(""),
    currencyCode: text("currency_code").notNull().default("USD"),
    openingBalanceMinor: bigint("opening_balance_minor", { mode: "number" }).notNull().default(0),
    isActive: boolean("is_active").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    note: text("note").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("finance_accounts_ws_slug_uniq").on(t.workspaceId, t.slug),
    index("finance_accounts_ws_idx").on(t.workspaceId, t.sortOrder),
  ],
);

export const supplierBills = pgTable(
  "supplier_bills",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    supplierName: text("supplier_name").notNull(),
    reference: text("reference").notNull().default(""),
    currencyCode: text("currency_code").notNull().default("USD"),
    totalMinor: bigint("total_minor", { mode: "number" }).notNull(),
    billDate: date("bill_date").notNull().defaultNow(),
    dueDate: date("due_date"),
    note: text("note").notNull().default(""),
    status: text("status").notNull().default("open"), // open | paid | voided
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("supplier_bills_ws_due_idx").on(t.workspaceId, t.status, t.dueDate)],
);

export const financeTransactions = pgTable(
  "finance_transactions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storeId: uuid("store_id").references(() => stores.id, { onDelete: "set null" }),
    accountId: uuid("account_id").references(() => financeAccounts.id, { onDelete: "restrict" }),
    entryType: text("entry_type").notNull(),
    cashDirection: text("cash_direction").notNull(), // in | out
    title: text("title").notNull().default("Finance entry"),
    category: text("category").notNull().default("Other"),
    currencyCode: text("currency_code").notNull().default("USD"),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull(),
    occurredOn: date("occurred_on").notNull().defaultNow(),
    reference: text("reference").notNull().default(""),
    counterparty: text("counterparty").notNull().default(""),
    note: text("note").notNull().default(""),
    source: text("source").notNull().default("manual"),
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "set null" }),
    supplierBillId: uuid("supplier_bill_id").references(() => supplierBills.id, {
      onDelete: "set null",
    }),
    productionBatchId: text("production_batch_id").notNull().default(""),
    transferGroupId: uuid("transfer_group_id"),
    voided: boolean("voided").notNull().default(false),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    voidedBy: uuid("voided_by").references(() => users.id, { onDelete: "set null" }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("finance_txn_ws_date_idx").on(t.workspaceId, t.occurredOn),
    index("finance_txn_account_idx").on(t.accountId, t.occurredOn),
    index("finance_txn_bill_idx").on(t.supplierBillId),
  ],
);

export const marketingCampaigns = pgTable(
  "marketing_campaigns",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storeId: uuid("store_id").references(() => stores.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    platform: text("platform").notNull().default("Meta"),
    currencyCode: text("currency_code").notNull().default("USD"),
    spendMinor: bigint("spend_minor", { mode: "number" }).notNull().default(0),
    attributedSalesMinor: bigint("attributed_sales_minor", { mode: "number" }).notNull().default(0),
    newCustomers: integer("new_customers").notNull().default(0),
    occurredOn: date("occurred_on").notNull().defaultNow(),
    note: text("note").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("marketing_campaigns_ws_date_idx").on(t.workspaceId, t.occurredOn)],
);

export const financeSettings = pgTable(
  "finance_settings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    marketingPercent: numeric("marketing_percent", { precision: 5, scale: 2 }).notNull().default("25.00"),
    ownerPercent: numeric("owner_percent", { precision: 5, scale: 2 }).notNull().default("30.00"),
    monthlyFixedCostsMinor: bigint("monthly_fixed_costs_minor", { mode: "number" }).notNull().default(0),
    packagingExpenseMinor: bigint("packaging_expense_minor", { mode: "number" }).notNull().default(0),
    deliveryExpenseMinor: bigint("delivery_expense_minor", { mode: "number" }).notNull().default(0),
    lowCashThresholdMinor: bigint("low_cash_threshold_minor", { mode: "number" }).notNull().default(0),
    supplierDueAlertDays: integer("supplier_due_alert_days").notNull().default(3),
    receivableStuckAlertDays: integer("receivable_stuck_alert_days").notNull().default(15),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("finance_settings_ws_uniq").on(t.workspaceId)],
);

export const courierSettlements = pgTable(
  "courier_settlements",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    courierAccountId: uuid("courier_account_id"),
    courierProvider: text("courier_provider").notNull().default("postex"),
    orderNumber: text("order_number").notNull(),
    trackingNumber: text("tracking_number").notNull(),
    courierStatus: text("courier_status").notNull().default(""),
    currencyCode: text("currency_code").notNull().default("USD"),
    invoicePaymentMinor: bigint("invoice_payment_minor", { mode: "number" }).notNull().default(0),
    transactionTaxMinor: bigint("transaction_tax_minor", { mode: "number" }).notNull().default(0),
    transactionFeeMinor: bigint("transaction_fee_minor", { mode: "number" }).notNull().default(0),
    reversalTaxMinor: bigint("reversal_tax_minor", { mode: "number" }).notNull().default(0),
    reversalFeeMinor: bigint("reversal_fee_minor", { mode: "number" }).notNull().default(0),
    expectedNetMinor: bigint("expected_net_minor", { mode: "number" }).notNull().default(0),
    courierSettled: boolean("courier_settled").notNull().default(false),
    settlementDate: timestamp("settlement_date", { withTimezone: true }),
    cprNumber1: text("cpr_number_1"),
    cprDate1: timestamp("cpr_date_1", { withTimezone: true }),
    cprNumber2: text("cpr_number_2"),
    cprDate2: timestamp("cpr_date_2", { withTimezone: true }),
    paymentStatus: text("payment_status").notNull().default("awaiting"),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    lastError: text("last_error"),
    rawResponse: jsonb("raw_response").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("courier_settlements_order_uniq").on(t.orderId),
    uniqueIndex("courier_settlements_ws_tracking_uniq").on(t.workspaceId, t.trackingNumber),
    index("courier_settlements_ws_status_idx").on(t.workspaceId, t.paymentStatus),
  ],
);

export const settlementBatches = pgTable(
  "settlement_batches",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    courierAccountId: uuid("courier_account_id"),
    courierProvider: text("courier_provider").notNull().default("postex"),
    batchNumber: text("batch_number").notNull(),
    batchDate: date("batch_date"),
    periodStart: date("period_start"),
    periodEnd: date("period_end"),
    currencyCode: text("currency_code").notNull().default("USD"),
    expectedGrossMinor: bigint("expected_gross_minor", { mode: "number" }).notNull().default(0),
    courierDeductionsMinor: bigint("courier_deductions_minor", { mode: "number" }).notNull().default(0),
    additionalDeductionsMinor: bigint("additional_deductions_minor", { mode: "number" }).notNull().default(0),
    expectedBankMinor: bigint("expected_bank_minor", { mode: "number" }).notNull().default(0),
    bankReceivedMinor: bigint("bank_received_minor", { mode: "number" }).notNull().default(0),
    bankReceivedDate: date("bank_received_date"),
    carriedForwardMinor: bigint("carried_forward_minor", { mode: "number" }).notNull().default(0),
    status: text("status").notNull().default("open"), // open | partial | reconciled | disputed | voided
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    voidedBy: uuid("voided_by").references(() => users.id, { onDelete: "set null" }),
    notes: text("notes").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("settlement_batches_ws_number_uniq").on(t.workspaceId, t.batchNumber),
    index("settlement_batches_ws_status_idx").on(t.workspaceId, t.status),
  ],
);

export const settlementBatchItems = pgTable(
  "settlement_batch_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    batchId: uuid("batch_id")
      .notNull()
      .references(() => settlementBatches.id, { onDelete: "cascade" }),
    settlementId: uuid("settlement_id")
      .notNull()
      .references(() => courierSettlements.id, { onDelete: "cascade" }),
    expectedNetMinor: bigint("expected_net_minor", { mode: "number" }).notNull().default(0),
    allocatedReceivedMinor: bigint("allocated_received_minor", { mode: "number" }).notNull().default(0),
    carriedForwardMinor: bigint("carried_forward_minor", { mode: "number" }).notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("settlement_batch_items_uniq").on(t.batchId, t.settlementId)],
);

export const payments = pgTable(
  "payments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storeId: uuid("store_id").references(() => stores.id, { onDelete: "set null" }),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    customerId: uuid("customer_id"),
    amountMinor: bigint("amount_minor", { mode: "number" }).notNull().default(0),
    currencyCode: text("currency_code").notNull().default("USD"),
    method: text("method").notNull().default("bank_transfer"), // cod | bank_transfer | card | wallet | cash
    provider: text("provider").notNull().default("manual"),
    reference: text("reference").notNull().default(""),
    accountId: uuid("account_id").references(() => financeAccounts.id, { onDelete: "set null" }),
    financeTransactionId: uuid("finance_transaction_id"),
    status: text("status").notNull().default("captured"), // pending | captured | failed | refunded
    notes: text("notes").notNull().default(""),
    paidAt: timestamp("paid_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("payments_ws_order_idx").on(t.workspaceId, t.orderId),
    index("payments_ws_paid_idx").on(t.workspaceId, t.paidAt),
  ],
);

export const taxRates = pgTable(
  "tax_rates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    storeId: uuid("store_id").references(() => stores.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    code: text("code").notNull().default("GST"),
    countryCode: text("country_code").notNull().default("PK"),
    region: text("region").notNull().default(""),
    rateBps: integer("rate_bps").notNull().default(1600), // 1600 bps = 16.00%
    isInclusive: boolean("is_inclusive").notNull().default(true),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("tax_rates_ws_idx").on(t.workspaceId, t.isActive)],
);

export const fxRates = pgTable(
  "fx_rates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    baseCurrency: text("base_currency").notNull().default("USD"),
    quoteCurrency: text("quote_currency").notNull().default("PKR"),
    rateMicros: bigint("rate_micros", { mode: "number" }).notNull().default(1000000), // 1.000000 = 1_000_000
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("fx_rates_ws_pair_uniq").on(t.workspaceId, t.baseCurrency, t.quoteCurrency)],
);
