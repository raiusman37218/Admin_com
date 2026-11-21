import { Injectable } from "@nestjs/common";
import {
  fromMinorUnits,
  isCancelledOrderStatus,
  isDeliveredOrderStatus,
  isReturnedOrderStatus,
} from "@commerce-os/shared";
import {
  courierSettlements,
  financeAccounts,
  financeSettings,
  financeTransactions,
  inventoryLevels,
  marketingCampaigns,
  orderItems,
  orders,
  products,
  productVariants,
  supplierBills,
} from "../../db/schema";

export interface FinanceReportInput {
  currencyCode: string;
  period: string;
  from?: string;
  to?: string;
  includeTrend?: boolean;
  accounts: (typeof financeAccounts.$inferSelect)[];
  allTransactions: (typeof financeTransactions.$inferSelect)[];
  bills: (typeof supplierBills.$inferSelect)[];
  campaigns: (typeof marketingCampaigns.$inferSelect)[];
  settings: typeof financeSettings.$inferSelect | null;
  orders: (typeof orders.$inferSelect)[];
  orderItems: (typeof orderItems.$inferSelect)[];
  settlements: (typeof courierSettlements.$inferSelect)[];
  products: (typeof products.$inferSelect)[];
  variants: (typeof productVariants.$inferSelect)[];
  levels: (typeof inventoryLevels.$inferSelect)[];
}

export function resolveFinancePeriod(periodRaw?: string, fromQ?: string, toQ?: string): {
  key: string;
  label: string;
  from: string | null;
  to: string | null;
} {
  const now = new Date();
  const todayIso = now.toISOString().slice(0, 10);
  const key = String(periodRaw || "all").trim();

  if (key === "today") {
    return { key: "today", label: "Today", from: todayIso, to: todayIso };
  }
  if (key === "month") {
    const start = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
    return { key: "month", label: "This month", from: start, to: todayIso };
  }
  if (key === "lastMonth") {
    const firstOfLast = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    const lastOfLast = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0));
    return {
      key: "lastMonth",
      label: "Last month",
      from: firstOfLast.toISOString().slice(0, 10),
      to: lastOfLast.toISOString().slice(0, 10),
    };
  }
  if (key === "year") {
    return { key: "year", label: "This year", from: `${now.getUTCFullYear()}-01-01`, to: todayIso };
  }
  if (key === "custom" && fromQ && toQ) {
    const f = fromQ.slice(0, 10);
    const t = toQ.slice(0, 10);
    return { key: "custom", label: `${f} to ${t}`, from: f, to: t };
  }
  return { key: "all", label: "All time", from: null, to: null };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function isDateInRange(isoDate: string | null | undefined, from: string | null, to: string | null): boolean {
  if (!from && !to) return true;
  if (!isoDate) return false;
  const d = isoDate.slice(0, 10);
  if (from && d < from) return false;
  if (to && d > to) return false;
  return true;
}

function isVerifiedPayment(status?: string | null): boolean {
  const s = String(status || "").trim().toLowerCase();
  return s === "paid" || s === "payment verified" || s === "verified";
}

function isRejectedPayment(status?: string | null): boolean {
  const s = String(status || "").trim().toLowerCase();
  return s.includes("reject") || s.includes("fail");
}

@Injectable()
export class FinanceReportService {
  buildReport(input: FinanceReportInput) {
    const cur = input.currencyCode;
    const toMajor = (minor: number) => fromMinorUnits(minor, cur);
    const period = resolveFinancePeriod(input.period, input.from, input.to);
    const todayIso = new Date().toISOString().slice(0, 10);
    const nowMs = Date.now();

    const activeAllTxns = input.allTransactions.filter((t) => !t.voided);
    const periodTxnsAll = input.allTransactions.filter((t) => isDateInRange(t.occurredOn, period.from, period.to));
    const periodTxnsActive = periodTxnsAll.filter((t) => !t.voided);

    // 1. Account live balances (all-time active ledger + opening balances)
    const balanceMinorByAcc = new Map<string, number>();
    const countByAcc = new Map<string, number>();
    for (const acc of input.accounts) {
      balanceMinorByAcc.set(acc.id, acc.openingBalanceMinor);
      countByAcc.set(acc.id, 0);
    }

    let unassignedBalanceMinor = 0;
    for (const t of activeAllTxns) {
      const delta = t.cashDirection === "in" ? t.amountMinor : -t.amountMinor;
      if (t.accountId && balanceMinorByAcc.has(t.accountId)) {
        balanceMinorByAcc.set(t.accountId, (balanceMinorByAcc.get(t.accountId) || 0) + delta);
        countByAcc.set(t.accountId, (countByAcc.get(t.accountId) || 0) + 1);
      } else {
        unassignedBalanceMinor += delta;
      }
    }

    const formattedAccounts = input.accounts.map((a) => {
      const balMinor = balanceMinorByAcc.get(a.id) ?? a.openingBalanceMinor;
      return {
        ...a,
        openingBalance: toMajor(a.openingBalanceMinor),
        openingBalancePkr: toMajor(a.openingBalanceMinor),
        currentBalance: toMajor(balMinor),
        balancePkr: toMajor(balMinor),
        movementCount: countByAcc.get(a.id) || 0,
      };
    });

    const accNameById = new Map(formattedAccounts.map((a) => [a.id, a.name]));
    const availableCashMinor =
      formattedAccounts.reduce((s, a) => s + (balanceMinorByAcc.get(a.id) || 0), 0) + unassignedBalanceMinor;

    // 2. Period cash flow breakdown (exclude internal account transfers from In/Out cash totals)
    let inMinor = 0;
    let outMinor = 0;
    let postexReceiptsMinor = 0;
    let advanceReceiptsMinor = 0;
    let otherIncomeMinor = 0;
    let ownerInvestmentsMinor = 0;
    let inventorySpendMinor = 0;
    let operatingExpensesMinor = 0;
    let supplierPaymentsMinor = 0;
    let ownerWithdrawalsMinor = 0;
    const expenseByCatMinor = new Map<string, number>();

    for (const t of periodTxnsActive) {
      if (t.entryType === "transfer_in" || t.entryType === "transfer_out") continue;
      if (t.cashDirection === "in") {
        inMinor += t.amountMinor;
        if (t.entryType === "postex_bank_receipt" || t.entryType === "courier_bank_receipt") {
          postexReceiptsMinor += t.amountMinor;
        } else if (t.entryType === "customer_advance") {
          advanceReceiptsMinor += t.amountMinor;
        } else if (t.entryType === "owner_investment") {
          ownerInvestmentsMinor += t.amountMinor;
        } else {
          otherIncomeMinor += t.amountMinor;
        }
      } else {
        outMinor += t.amountMinor;
        const cat = t.category || "Other";
        if (t.entryType === "owner_withdrawal") {
          ownerWithdrawalsMinor += t.amountMinor;
        } else if (t.entryType === "supplier_payment") {
          supplierPaymentsMinor += t.amountMinor;
          expenseByCatMinor.set(cat, (expenseByCatMinor.get(cat) || 0) + t.amountMinor);
        } else if (t.entryType === "inventory_purchase" || cat.toLowerCase().includes("fabric") || cat.toLowerCase().includes("stock")) {
          inventorySpendMinor += t.amountMinor;
          expenseByCatMinor.set(cat, (expenseByCatMinor.get(cat) || 0) + t.amountMinor);
        } else if (t.entryType !== "cash_reset") {
          operatingExpensesMinor += t.amountMinor;
          expenseByCatMinor.set(cat, (expenseByCatMinor.get(cat) || 0) + t.amountMinor);
        }
      }
    }

    const expenseByCategory = [...expenseByCatMinor.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([category, minor]) => ({ category, amountPkr: toMajor(minor) }));

    // 3. Supplier payables
    const paidByBillMinor = new Map<string, number>();
    for (const t of activeAllTxns) {
      if (t.supplierBillId) {
        paidByBillMinor.set(t.supplierBillId, (paidByBillMinor.get(t.supplierBillId) || 0) + t.amountMinor);
      }
    }

    const dueAlertDays = input.settings?.supplierDueAlertDays ?? 3;
    const dueSoonCutoff = new Date(nowMs + dueAlertDays * 86_400_000).toISOString().slice(0, 10);
    const due30Cutoff = new Date(nowMs + 30 * 86_400_000).toISOString().slice(0, 10);

    const formattedBills = input.bills.map((b) => {
      const paidMinor = paidByBillMinor.get(b.id) || 0;
      const remainingMinor = b.status === "voided" ? 0 : Math.max(0, b.totalMinor - paidMinor);
      return {
        ...b,
        supplier: b.supplierName,
        bill_date: b.billDate,
        due_date: b.dueDate,
        total: toMajor(b.totalMinor),
        total_pkr: toMajor(b.totalMinor),
        paid: toMajor(paidMinor),
        paid_pkr: toMajor(paidMinor),
        remaining: toMajor(remainingMinor),
        remaining_pkr: toMajor(remainingMinor),
        _remainingMinor: remainingMinor,
      };
    });

    const openBills = formattedBills.filter((b) => b.status !== "voided" && b.status !== "paid" && b._remainingMinor > 0);
    const overdueBills = openBills.filter((b) => b.due_date && b.due_date < todayIso);
    const dueSoonBills = openBills.filter((b) => b.due_date && b.due_date >= todayIso && b.due_date <= dueSoonCutoff);
    const dueIn30DaysMinor = openBills
      .filter((b) => !b.due_date || b.due_date <= due30Cutoff)
      .reduce((s, b) => s + b._remainingMinor, 0);
    const totalPayableMinor = openBills.reduce((s, b) => s + b._remainingMinor, 0);

    // 4. Orders, settlements, products & P&L
    const itemsByOrder = new Map<string, (typeof orderItems.$inferSelect)[]>();
    for (const it of input.orderItems) {
      itemsByOrder.set(it.orderId, [...(itemsByOrder.get(it.orderId) || []), it]);
    }
    const settlementByOrder = new Map(input.settlements.map((s) => [s.orderId, s]));
    const productById = new Map(input.products.map((p) => [p.id, p]));

    // Advance transactions posted in cashbook by orderId
    const advanceTxByOrder = new Map<string, typeof financeTransactions.$inferSelect>();
    for (const t of activeAllTxns) {
      if (t.orderId && t.entryType === "customer_advance") {
        advanceTxByOrder.set(t.orderId, t);
      }
    }

    const nonArchivedOrders = input.orders.filter((o) => !o.archivedAt);
    const periodOrders = nonArchivedOrders.filter((o) => {
      const refDate = (o.deliveredAt || o.placedAt || o.createdAt).toISOString().slice(0, 10);
      return isDateInRange(refDate, period.from, period.to);
    });

    const deliveredOrders = periodOrders.filter((o) => isDeliveredOrderStatus(o.orderStatus, o.courierNormalizedStatus));
    const returnedOrders = periodOrders.filter((o) => isReturnedOrderStatus(o.orderStatus, o.courierNormalizedStatus));
    const pipelineOrders = periodOrders.filter(
      (o) =>
        !isDeliveredOrderStatus(o.orderStatus, o.courierNormalizedStatus) &&
        !isReturnedOrderStatus(o.orderStatus, o.courierNormalizedStatus) &&
        !isCancelledOrderStatus(o.orderStatus),
    );

    const statusCountsMap = new Map<string, number>();
    for (const o of periodOrders) {
      const label = o.orderStatus || "Pending";
      statusCountsMap.set(label, (statusCountsMap.get(label) || 0) + 1);
    }
    const statusBreakdown = [...statusCountsMap.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([status, count]) => ({ status, count }));

    // Per-order profit calculation & product/category rollups
    let revenueMinor = 0;
    let cogsMinor = 0;
    let gstMinor = 0;
    let taxMinor = 0;
    let courierCostMinor = 0;
    let unitsSold = 0;
    let estimatedCogsOrderCount = 0;

    const productStats = new Map<
      string,
      {
        productId: string | null;
        name: string;
        sku: string;
        category: string;
        units: number;
        revenueMinor: number;
        costMinor: number;
        costKnown: boolean;
      }
    >();
    const categoryStats = new Map<string, { category: string; units: number; revenueMinor: number; costMinor: number }>();

    const orderProfitRows = deliveredOrders.map((o) => {
      const lines = itemsByOrder.get(o.id) || [];
      const orderUnits = lines.reduce((s, li) => s + li.quantity, 0);
      unitsSold += orderUnits;

      const hasFrozenCogs = o.cogsSnapshotMinor !== null && o.cogsSnapshotMinor !== undefined;
      const estimatedCogs = lines.reduce((s, li) => {
        const prod = li.productId ? productById.get(li.productId) : null;
        const unitCost = li.unitCostMinor > 0 ? li.unitCostMinor : prod?.costTotalMinor || 0;
        return s + unitCost * li.quantity;
      }, 0);
      const orderCogsMinor = hasFrozenCogs ? Number(o.cogsSnapshotMinor) : estimatedCogs;
      if (!hasFrozenCogs) estimatedCogsOrderCount += 1;

      const sett = settlementByOrder.get(o.id);
      const orderCourierFeeMinor = sett?.transactionFeeMinor || 0;
      const orderGstMinor = sett?.transactionTaxMinor || 0;
      const orderTaxMinor = 0;

      revenueMinor += o.totalMinor;
      cogsMinor += orderCogsMinor;
      courierCostMinor += orderCourierFeeMinor;
      gstMinor += orderGstMinor;
      taxMinor += orderTaxMinor;

      const orderNetMinor = o.totalMinor - orderCogsMinor - orderCourierFeeMinor - orderGstMinor - orderTaxMinor;
      const orderMargin = o.totalMinor > 0 ? round2((orderNetMinor / o.totalMinor) * 100) : 0;

      // Attribute to products & categories
      for (const li of lines) {
        const prod = li.productId ? productById.get(li.productId) : null;
        const attrs = (prod?.attributes || {}) as Record<string, unknown>;
        const cat = String(attrs.category || "Uncategorized");
        const key = li.productId || li.title;
        const unitCost = li.unitCostMinor > 0 ? li.unitCostMinor : prod?.costTotalMinor || 0;
        const lineCostMinor = unitCost * li.quantity;

        const ps = productStats.get(key) || {
          productId: li.productId,
          name: prod?.title || li.title,
          sku: prod?.skuPrefix || li.sku,
          category: cat,
          units: 0,
          revenueMinor: 0,
          costMinor: 0,
          costKnown: unitCost > 0,
        };
        ps.units += li.quantity;
        ps.revenueMinor += li.lineTotalMinor;
        ps.costMinor += lineCostMinor;
        ps.costKnown = ps.costKnown && unitCost > 0;
        productStats.set(key, ps);

        const cs = categoryStats.get(cat) || { category: cat, units: 0, revenueMinor: 0, costMinor: 0 };
        cs.units += li.quantity;
        cs.revenueMinor += li.lineTotalMinor;
        cs.costMinor += lineCostMinor;
        categoryStats.set(cat, cs);
      }

      return {
        id: o.id,
        orderNumber: o.orderNumber,
        customer: o.shippingSnapshot?.fullName || "Guest",
        city: o.shippingSnapshot?.city || "",
        trackingNumber: o.courierTrackingNumber || "",
        deliveredAt: (o.deliveredAt || o.updatedAt).toISOString(),
        units: orderUnits,
        revenuePkr: toMajor(o.totalMinor),
        costPkr: toMajor(orderCogsMinor),
        costEstimated: !hasFrozenCogs,
        courierCostPkr: toMajor(orderCourierFeeMinor),
        gstPkr: toMajor(orderGstMinor),
        taxPkr: toMajor(orderTaxMinor),
        netProfitPkr: toMajor(orderNetMinor),
        marginPercent: orderMargin,
      };
    });

    const returnLossMinor = returnedOrders.reduce((s, o) => {
      const sett = settlementByOrder.get(o.id);
      return s + (sett ? sett.reversalFeeMinor + sett.reversalTaxMinor : o.shippingMinor);
    }, 0);

    const grossProfitMinor = revenueMinor - cogsMinor;
    const netProfitMinor =
      grossProfitMinor - gstMinor - taxMinor - courierCostMinor - returnLossMinor - operatingExpensesMinor;
    const marginPercent = revenueMinor > 0 ? round2((netProfitMinor / revenueMinor) * 100) : 0;

    // 5. Settings & allocation
    const marketingPercent = Number(input.settings?.marketingPercent ?? 25);
    const ownerPercent = Number(input.settings?.ownerPercent ?? 30);
    const stockPercent = Math.max(0, round2(100 - marketingPercent - ownerPercent));
    const monthlyFixedCostsMinor = input.settings?.monthlyFixedCostsMinor ?? 0;
    const lowCashThresholdMinor = input.settings?.lowCashThresholdMinor ?? 0;
    const receivableStuckAlertDays = input.settings?.receivableStuckAlertDays ?? 15;

    const contributionMinorPerOrder =
      deliveredOrders.length > 0
        ? Math.round((revenueMinor - cogsMinor - courierCostMinor - gstMinor - taxMinor) / deliveredOrders.length)
        : 0;
    const breakEvenOrders =
      monthlyFixedCostsMinor > 0 && contributionMinorPerOrder > 0
        ? Math.ceil(monthlyFixedCostsMinor / contributionMinorPerOrder)
        : 0;

    const allocatableMinor = Math.max(0, netProfitMinor);

    // 6. Courier / COD receivables (all-time delivered COD expected minus received bank payouts)
    const allDelivered = nonArchivedOrders.filter((o) =>
      isDeliveredOrderStatus(o.orderStatus, o.courierNormalizedStatus),
    );
    let expectedNetAllTimeMinor = 0;
    const stuckReceivables: Array<{
      id: string;
      orderNumber: string;
      customer: string;
      deliveredAt: string;
      amountPkr: number;
      daysWaiting: number;
    }> = [];

    for (const o of allDelivered) {
      if (o.codDueMinor <= 0) continue;
      const sett = settlementByOrder.get(o.id);
      const netCodMinor = sett ? sett.expectedNetMinor : o.codDueMinor;
      expectedNetAllTimeMinor += netCodMinor;

      const deliveredDt = o.deliveredAt || o.updatedAt;
      const daysWaiting = Math.floor((nowMs - deliveredDt.getTime()) / 86_400_000);
      if (daysWaiting >= receivableStuckAlertDays && !sett?.courierSettled) {
        stuckReceivables.push({
          id: o.id,
          orderNumber: o.orderNumber,
          customer: o.shippingSnapshot?.fullName || "Guest",
          deliveredAt: deliveredDt.toISOString(),
          amountPkr: toMajor(netCodMinor),
          daysWaiting,
        });
      }
    }
    stuckReceivables.sort((a, b) => b.daysWaiting - a.daysWaiting);

    const allTimeCourierReceiptsMinor = activeAllTxns
      .filter((t) => t.entryType === "postex_bank_receipt" || t.entryType === "courier_bank_receipt")
      .reduce((s, t) => s + t.amountMinor, 0);
    const courierReceivableMinor = Math.max(0, expectedNetAllTimeMinor - allTimeCourierReceiptsMinor);
    const expectedClosingCashMinor = availableCashMinor + courierReceivableMinor - dueIn30DaysMinor;

    // 7. Payment Scenarios & Customer Advances
    let fullAdvanceCount = 0;
    let fullAdvanceTotalMinor = 0;
    let fullAdvanceVerifiedMinor = 0;
    let fullAdvancePendingMinor = 0;
    let deliveryAdvanceCount = 0;
    let deliveryAdvanceVerifiedMinor = 0;
    let deliveryAdvancePendingMinor = 0;
    let deliveryAdvanceCodRemainingMinor = 0;
    let codOnlyCount = 0;
    let codOnlyTotalMinor = 0;
    let codOnlyDeliveredMinor = 0;
    let codOnlyInPipelineMinor = 0;
    let needsVerificationCount = 0;
    let needsVerificationMinor = 0;
    let cashPostedMinor = 0;
    let notInCashCount = 0;
    let notInCashMinor = 0;
    let pendingAdvanceMinor = 0;

    const scenarioRows = periodOrders.map((o) => {
      const advTx = advanceTxByOrder.get(o.id);
      const verified = isVerifiedPayment(o.paymentStatus) || isVerifiedPayment(o.paymentProofStatus) || Boolean(o.advanceVerifiedAt);
      const rejected = isRejectedPayment(o.paymentStatus);
      const cancelled = isCancelledOrderStatus(o.orderStatus);
      const delivered = isDeliveredOrderStatus(o.orderStatus, o.courierNormalizedStatus);
      const cashPosted = Boolean(advTx);

      const scenario =
        o.advancePaidMinor > 0 && o.codDueMinor === 0
          ? "full_advance"
          : o.advancePaidMinor > 0
            ? "delivery_advance"
            : "cod";
      const scenarioLabel =
        scenario === "full_advance"
          ? "Full Advance"
          : scenario === "delivery_advance"
            ? "Advance + COD"
            : "Pure COD";

      const needsVerification = o.advancePaidMinor > 0 && !verified && !rejected && !cancelled;

      if (!cancelled) {
        if (scenario === "full_advance") {
          fullAdvanceCount += 1;
          fullAdvanceTotalMinor += o.totalMinor;
          if (verified) fullAdvanceVerifiedMinor += o.advancePaidMinor;
          else fullAdvancePendingMinor += o.advancePaidMinor;
        } else if (scenario === "delivery_advance") {
          deliveryAdvanceCount += 1;
          deliveryAdvanceCodRemainingMinor += o.codDueMinor;
          if (verified) deliveryAdvanceVerifiedMinor += o.advancePaidMinor;
          else deliveryAdvancePendingMinor += o.advancePaidMinor;
        } else {
          codOnlyCount += 1;
          codOnlyTotalMinor += o.totalMinor;
          if (delivered) codOnlyDeliveredMinor += o.totalMinor;
          else codOnlyInPipelineMinor += o.totalMinor;
        }

        if (needsVerification) {
          needsVerificationCount += 1;
          needsVerificationMinor += o.advancePaidMinor;
          pendingAdvanceMinor += o.advancePaidMinor;
        }
        if (cashPosted && advTx) {
          cashPostedMinor += advTx.amountMinor;
        } else if (o.advancePaidMinor > 0 && verified) {
          notInCashCount += 1;
          notInCashMinor += o.advancePaidMinor;
        }
      }

      return {
        id: o.id,
        orderNumber: o.orderNumber,
        customer: o.shippingSnapshot?.fullName || "Guest",
        phone: o.shippingSnapshot?.phone || "",
        city: o.shippingSnapshot?.city || "",
        orderStage: o.orderStatus,
        fulfillmentStatus: o.fulfillmentStatus,
        scenario,
        scenarioLabel,
        totalPkr: toMajor(o.totalMinor),
        advancePkr: toMajor(o.advancePaidMinor),
        codRemainingPkr: toMajor(o.codDueMinor),
        paymentStatus: o.paymentStatus,
        paymentReference: o.paymentReference || "",
        verified,
        cashPosted,
        postedAccountId: advTx?.accountId || "",
        postedAccountName: advTx?.accountId ? accNameById.get(advTx.accountId) || "" : "",
        needsVerification,
        isRejected: rejected,
        isCancelled: cancelled,
        isDelivered: delivered,
      };
    });

    // 8. Marketing campaigns ROI
    const periodCampaigns = input.campaigns.filter((c) => isDateInRange(c.occurredOn, period.from, period.to));
    const mktSpendMinor = periodCampaigns.reduce((s, c) => s + c.spendMinor, 0);
    const mktSalesMinor = periodCampaigns.reduce((s, c) => s + c.attributedSalesMinor, 0);
    const mktNewCustomers = periodCampaigns.reduce((s, c) => s + c.newCustomers, 0);
    const roas = mktSpendMinor > 0 ? round2(mktSalesMinor / mktSpendMinor) : 0;
    const cacMinor = mktNewCustomers > 0 ? Math.round(mktSpendMinor / mktNewCustomers) : 0;

    // 9. Inventory valuation & dead stock
    const onHandByVariant = new Map<string, { onHand: number; threshold: number }>();
    for (const lv of input.levels) {
      const curLv = onHandByVariant.get(lv.variantId) || { onHand: 0, threshold: lv.lowStockThreshold };
      curLv.onHand += lv.onHand;
      curLv.threshold = Math.min(curLv.threshold, lv.lowStockThreshold);
      onHandByVariant.set(lv.variantId, curLv);
    }
    const varsByProduct = new Map<string, (typeof productVariants.$inferSelect)[]>();
    for (const v of input.variants) {
      varsByProduct.set(v.productId, [...(varsByProduct.get(v.productId) || []), v]);
    }

    let costValueMinor = 0;
    let retailValueMinor = 0;
    let lowStockCount = 0;
    let missingCostCount = 0;
    let deadStockValueMinor = 0;
    const deadStock: Array<{ id: string; name: string; stock: number; costValuePkr: number }> = [];
    const stockByProdId = new Map<string, number>();

    for (const p of input.products) {
      if (p.status === "archived") continue;
      if (!p.costTotalMinor || p.costTotalMinor <= 0) missingCostCount += 1;
      const vars = varsByProduct.get(p.id) || [];
      const stock = vars.reduce((s, v) => s + (onHandByVariant.get(v.id)?.onHand || 0), 0);
      const threshold = vars[0] ? onHandByVariant.get(vars[0].id)?.threshold ?? 5 : 5;
      stockByProdId.set(p.id, stock);
      if (stock <= threshold) lowStockCount += 1;

      const prodCostVal = stock * p.costTotalMinor;
      const prodRetailVal = stock * p.basePriceMinor;
      costValueMinor += prodCostVal;
      retailValueMinor += prodRetailVal;

      const soldEntry = productStats.get(p.id);
      if (stock > 0 && (!soldEntry || soldEntry.units === 0)) {
        deadStockValueMinor += prodCostVal;
        deadStock.push({ id: p.id, name: p.title, stock, costValuePkr: toMajor(prodCostVal) });
      }
    }

    const formattedProducts = [...productStats.values()]
      .map((ps) => {
        const profitMinor = ps.revenueMinor - ps.costMinor;
        return {
          productId: ps.productId,
          name: ps.name,
          sku: ps.sku,
          category: ps.category,
          units: ps.units,
          revenuePkr: toMajor(ps.revenueMinor),
          costPkr: toMajor(ps.costMinor),
          profitPkr: toMajor(profitMinor),
          marginPercent: ps.revenueMinor > 0 ? round2((profitMinor / ps.revenueMinor) * 100) : 0,
          stock: ps.productId ? stockByProdId.get(ps.productId) || 0 : 0,
          costKnown: ps.costKnown,
        };
      })
      .sort((a, b) => b.profitPkr - a.profitPkr);

    const formattedCategories = [...categoryStats.values()]
      .map((cs) => {
        const profitMinor = cs.revenueMinor - cs.costMinor;
        return {
          category: cs.category,
          units: cs.units,
          revenuePkr: toMajor(cs.revenueMinor),
          profitPkr: toMajor(profitMinor),
          marginPercent: cs.revenueMinor > 0 ? round2((profitMinor / cs.revenueMinor) * 100) : 0,
        };
      })
      .sort((a, b) => b.profitPkr - a.profitPkr);

    // 10. Alerts
    const alerts: Array<{ id: string; level: "danger" | "warning" | "info"; title: string; detail: string }> = [];
    if (availableCashMinor < 0) {
      alerts.push({
        id: "negative_cash",
        level: "danger",
        title: "Negative liquid cash balance",
        detail: "Review cashbook entries for missing receipts or duplicate expense entries.",
      });
    } else if (lowCashThresholdMinor > 0 && availableCashMinor < lowCashThresholdMinor) {
      alerts.push({
        id: "low_cash",
        level: "danger",
        title: "Cash below configured minimum threshold",
        detail: `Available cash is below your configured reserve of ${cur} ${toMajor(lowCashThresholdMinor).toLocaleString()}.`,
      });
    }
    if (overdueBills.length > 0) {
      alerts.push({
        id: "supplier_overdue",
        level: "danger",
        title: `${overdueBills.length} overdue supplier bill(s)`,
        detail: "Prioritize overdue supplier invoices to keep inventory fulfillment uninterrupted.",
      });
    }

    const closedOrderCount = deliveredOrders.length + returnedOrders.length;
    const returnRatePercent =
      closedOrderCount > 0 ? round2((returnedOrders.length / closedOrderCount) * 100) : 0;

    // 11. 12-month performance trend (when requested)
    let trend: Array<{ month: string; revenuePkr: number; netProfitPkr: number; deliveredOrders: number }> | undefined;
    if (input.includeTrend) {
      const now = new Date();
      const months: string[] = [];
      for (let i = 11; i >= 0; i--) {
        const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
        months.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
      }
      const bucket = new Map<string, { revenueMinor: number; cogsMinor: number; expMinor: number; delivered: number }>();
      for (const m of months) bucket.set(m, { revenueMinor: 0, cogsMinor: 0, expMinor: 0, delivered: 0 });

      for (const o of allDelivered) {
        const m = (o.deliveredAt || o.placedAt || o.createdAt).toISOString().slice(0, 7);
        const b = bucket.get(m);
        if (!b) continue;
        b.revenueMinor += o.totalMinor;
        b.cogsMinor += o.cogsSnapshotMinor || 0;
        b.delivered += 1;
      }
      for (const t of activeAllTxns) {
        if (t.entryType !== "business_expense") continue;
        const m = t.occurredOn.slice(0, 7);
        const b = bucket.get(m);
        if (!b) continue;
        b.expMinor += t.amountMinor;
      }

      trend = months.map((month) => {
        const b = bucket.get(month)!;
        return {
          month,
          revenuePkr: toMajor(b.revenueMinor),
          netProfitPkr: toMajor(b.revenueMinor - b.cogsMinor - b.expMinor),
          deliveredOrders: b.delivered,
        };
      });
    }

    const report = {
      period,
      currencyCode: cur,
      accounts: formattedAccounts,
      transactions: periodTxnsAll.map((t) => ({
        ...t,
        account_id: t.accountId,
        entry_type: t.entryType,
        cash_direction: t.cashDirection,
        amount: toMajor(t.amountMinor),
        amount_pkr: toMajor(t.amountMinor),
        occurred_on: t.occurredOn,
        order_id: t.orderId,
        supplier_bill_id: t.supplierBillId,
        production_batch_id: t.productionBatchId,
        created_at: t.createdAt,
      })),
      cash: {
        availableCashPkr: toMajor(availableCashMinor),
        expectedClosingCashPkr: toMajor(expectedClosingCashMinor),
        inPkr: toMajor(inMinor),
        outPkr: toMajor(outMinor),
        netPkr: toMajor(inMinor - outMinor),
        unassignedBalancePkr: toMajor(unassignedBalanceMinor),
        postexReceiptsPkr: toMajor(postexReceiptsMinor),
        advanceReceiptsPkr: toMajor(advanceReceiptsMinor),
        otherIncomePkr: toMajor(otherIncomeMinor),
        ownerInvestmentsPkr: toMajor(ownerInvestmentsMinor),
        inventorySpendPkr: toMajor(inventorySpendMinor),
        operatingExpensesPkr: toMajor(operatingExpensesMinor),
        supplierPaymentsPkr: toMajor(supplierPaymentsMinor),
        ownerWithdrawalsPkr: toMajor(ownerWithdrawalsMinor),
        expenseByCategory,
      },
      sales: {
        grossRevenuePkr: toMajor(revenueMinor),
        deliveredOrders: deliveredOrders.length,
        returnedOrders: returnedOrders.length,
        returnRatePercent,
        unitsSold,
        averageOrderValuePkr:
          deliveredOrders.length > 0 ? toMajor(Math.round(revenueMinor / deliveredOrders.length)) : 0,
        pipelineOrders: pipelineOrders.length,
        pipelineValuePkr: toMajor(pipelineOrders.reduce((s, o) => s + o.totalMinor, 0)),
        statusBreakdown,
      },
      pnl: {
        revenuePkr: toMajor(revenueMinor),
        cogsPkr: toMajor(cogsMinor),
        grossProfitPkr: toMajor(grossProfitMinor),
        gstPkr: toMajor(gstMinor),
        taxPkr: toMajor(taxMinor),
        courierCostPkr: toMajor(courierCostMinor),
        returnLossPkr: toMajor(returnLossMinor),
        operatingExpensesPkr: toMajor(operatingExpensesMinor),
        netProfitPkr: toMajor(netProfitMinor),
        marginPercent,
        estimatedCogsOrderCount,
        contributionPerOrderPkr: toMajor(contributionMinorPerOrder),
        breakEvenOrders,
        allocation: {
          allocatablePkr: toMajor(allocatableMinor),
          marketingPkr: toMajor(Math.round((allocatableMinor * marketingPercent) / 100)),
          ownerPkr: toMajor(Math.round((allocatableMinor * ownerPercent) / 100)),
          stockPkr: toMajor(Math.round((allocatableMinor * stockPercent) / 100)),
        },
      },
      postex: {
        expectedNetAllTimePkr: toMajor(expectedNetAllTimeMinor),
        receivedPkr: toMajor(allTimeCourierReceiptsMinor),
        receivablePkr: toMajor(courierReceivableMinor),
        stuckReceivables,
      },
      advances: {
        cashPostedPkr: toMajor(cashPostedMinor),
        notInCashCount,
        notInCashPkr: toMajor(notInCashMinor),
        pendingPkr: toMajor(pendingAdvanceMinor),
        rows: scenarioRows,
      },
      paymentScenarios: {
        totalOrdersCount: scenarioRows.length,
        needsVerificationCount,
        needsVerificationPkr: toMajor(needsVerificationMinor),
        fullAdvanceCount,
        fullAdvanceTotalPkr: toMajor(fullAdvanceTotalMinor),
        fullAdvanceVerifiedPkr: toMajor(fullAdvanceVerifiedMinor),
        fullAdvancePendingPkr: toMajor(fullAdvancePendingMinor),
        deliveryAdvanceCount,
        deliveryAdvanceVerifiedPkr: toMajor(deliveryAdvanceVerifiedMinor),
        deliveryAdvancePendingPkr: toMajor(deliveryAdvancePendingMinor),
        deliveryAdvanceCodRemainingPkr: toMajor(deliveryAdvanceCodRemainingMinor),
        codOnlyCount,
        codOnlyTotalPkr: toMajor(codOnlyTotalMinor),
        codOnlyDeliveredPkr: toMajor(codOnlyDeliveredMinor),
        codOnlyInPipelinePkr: toMajor(codOnlyInPipelineMinor),
        verifiedAdvanceInPipelinePkr: toMajor(
          scenarioRows
            .filter((r) => !r.isDelivered && !r.isCancelled && r.verified)
            .reduce((s, r) => s + toMajor(0) + r.advancePkr, 0) * 100,
        ),
        totalConfirmedRevenuePkr: toMajor(revenueMinor),
        rows: scenarioRows,
      },
      suppliers: {
        payablePkr: toMajor(totalPayableMinor),
        dueIn30DaysPkr: toMajor(dueIn30DaysMinor),
        overdue: overdueBills,
        dueSoon: dueSoonBills,
        bills: formattedBills,
      },
      marketing: {
        spendPkr: toMajor(mktSpendMinor),
        attributedSalesPkr: toMajor(mktSalesMinor),
        roas,
        cacPkr: toMajor(cacMinor),
        campaigns: periodCampaigns.map((c) => ({
          ...c,
          spend: toMajor(c.spendMinor),
          spend_pkr: toMajor(c.spendMinor),
          attributedSales: toMajor(c.attributedSalesMinor),
          attributed_sales_pkr: toMajor(c.attributedSalesMinor),
          new_customers: c.newCustomers,
          occurred_on: c.occurredOn,
        })),
      },
      inventory: {
        costValuePkr: toMajor(costValueMinor),
        retailValuePkr: toMajor(retailValueMinor),
        deadStock,
        deadStockValuePkr: toMajor(deadStockValueMinor),
        lowStockCount,
        missingCostCount,
      },
      products: formattedProducts,
      categories: formattedCategories,
      orders: orderProfitRows,
      settings: {
        marketingPercent,
        ownerPercent,
        stockPercent,
        monthlyFixedCostsPkr: toMajor(monthlyFixedCostsMinor),
        lowCashThresholdPkr: toMajor(lowCashThresholdMinor),
        supplierDueAlertDays: dueAlertDays,
        receivableStuckAlertDays,
      },
      alerts,
    };

    return {
      report,
      ...(trend ? { trend } : {}),
    };
  }
}
