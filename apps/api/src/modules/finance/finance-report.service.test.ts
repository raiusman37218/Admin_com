import test from "node:test";
import assert from "node:assert/strict";
import { FinanceReportService } from "./finance-report.service";

test("FinanceReportService computes canonical report & excludes internal transfers from cash in/out", () => {
  const svc = new FinanceReportService();
  const now = new Date();
  const today = now.toISOString().slice(0, 10);

  const { report, trend } = svc.buildReport({
    currencyCode: "USD",
    period: "all",
    includeTrend: true,
    accounts: [
      {
        id: "acc-1",
        workspaceId: "ws-1",
        slug: "operating_bank",
        name: "Operating Bank",
        kind: "bank",
        holder: "Business",
        currencyCode: "USD",
        openingBalanceMinor: 100000, // $1,000.00
        isActive: true,
        sortOrder: 1,
        note: "",
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "acc-2",
        workspaceId: "ws-1",
        slug: "cash_drawer",
        name: "Cash Drawer",
        kind: "cash",
        holder: "Store",
        currencyCode: "USD",
        openingBalanceMinor: 0,
        isActive: true,
        sortOrder: 2,
        note: "",
        createdAt: now,
        updatedAt: now,
      },
    ],
    allTransactions: [
      {
        id: "tx-1",
        workspaceId: "ws-1",
        storeId: "st-1",
        accountId: "acc-1",
        entryType: "business_expense",
        cashDirection: "out",
        title: "Packaging boxes",
        category: "Packaging",
        currencyCode: "USD",
        amountMinor: 15000, // $150
        occurredOn: today,
        reference: "",
        counterparty: "BoxCo",
        note: "",
        source: "manual",
        orderId: null,
        supplierBillId: null,
        productionBatchId: "",
        transferGroupId: null,
        voided: false,
        voidedAt: null,
        voidedBy: null,
        createdBy: null,
        createdAt: now,
        updatedAt: now,
      },
      // Internal transfer $200 from acc-1 to acc-2 MUST NOT inflate cash in/out or change total cash
      {
        id: "tx-2",
        workspaceId: "ws-1",
        storeId: "st-1",
        accountId: "acc-1",
        entryType: "transfer_out",
        cashDirection: "out",
        title: "Transfer to Cash",
        category: "Transfer",
        currencyCode: "USD",
        amountMinor: 20000,
        occurredOn: today,
        reference: "",
        counterparty: "",
        note: "",
        source: "manual",
        orderId: null,
        supplierBillId: null,
        productionBatchId: "",
        transferGroupId: "grp-1",
        voided: false,
        voidedAt: null,
        voidedBy: null,
        createdBy: null,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "tx-3",
        workspaceId: "ws-1",
        storeId: "st-1",
        accountId: "acc-2",
        entryType: "transfer_in",
        cashDirection: "in",
        title: "Transfer from Bank",
        category: "Transfer",
        currencyCode: "USD",
        amountMinor: 20000,
        occurredOn: today,
        reference: "",
        counterparty: "",
        note: "",
        source: "manual",
        orderId: null,
        supplierBillId: null,
        productionBatchId: "",
        transferGroupId: "grp-1",
        voided: false,
        voidedAt: null,
        voidedBy: null,
        createdBy: null,
        createdAt: now,
        updatedAt: now,
      },
    ],
    bills: [],
    campaigns: [],
    settings: null,
    orders: [
      {
        id: "ord-1",
        workspaceId: "ws-1",
        storeId: "st-1",
        customerId: null,
        orderNumber: "ORD-1001",
        sourcePlatform: "native",
        externalOrderId: null,
        currencyCode: "USD",
        subtotalMinor: 50000,
        shippingMinor: 0,
        discountMinor: 0,
        taxMinor: 0,
        totalMinor: 50000, // $500
        advancePaidMinor: 0,
        codDueMinor: 50000,
        cogsSnapshotMinor: 20000, // $200
        cogsSnapshotAt: now,
        cogsSnapshotBreakdown: {},
        version: 1,
        idempotencyKey: null,
        orderStatus: "delivered",
        codConfirmationStatus: "confirmed",
        paymentMethod: "cod",
        paymentStatus: "Paid",
        paymentProofStatus: "Paid",
        paymentReference: null,
        fulfillmentStatus: "fulfilled",
        courierAccountId: null,
        courierProvider: "manual",
        courierTrackingNumber: null,
        courierServiceType: null,
        courierRawStatus: "Delivered",
        courierNormalizedStatus: "delivered",
        courierLastSyncedAt: now,
        courierSyncError: null,
        shippingSnapshot: { fullName: "Alice", city: "Austin" },
        paymentSnapshot: {},
        tags: [],
        internalNotes: "",
        advanceVerifiedAt: null,
        deliveredAt: now,
        returnedAt: null,
        returnedRestockedAt: null,
        cancelledAt: null,
        cancelReason: null,
        archivedAt: null,
        placedAt: now,
        createdAt: now,
        updatedAt: now,
      },
    ],
    orderItems: [],
    settlements: [],
    products: [],
    variants: [],
    levels: [],
  });

  // Total cash = $1000 opening - $150 expense = $850 (transfer net is $0!)
  assert.equal(report.cash.availableCashPkr, 850);
  assert.equal(report.cash.inPkr, 0);
  assert.equal(report.cash.outPkr, 150);
  assert.equal(report.accounts[0].balancePkr, 650);
  assert.equal(report.accounts[1].balancePkr, 200);

  // P&L = $500 revenue - $200 COGS - $150 opex = $150 net profit (30% margin)
  assert.equal(report.pnl.revenuePkr, 500);
  assert.equal(report.pnl.cogsPkr, 200);
  assert.equal(report.pnl.grossProfitPkr, 300);
  assert.equal(report.pnl.operatingExpensesPkr, 150);
  assert.equal(report.pnl.netProfitPkr, 150);
  assert.equal(report.pnl.marginPercent, 30);

  assert.equal(trend?.length, 12);
});
