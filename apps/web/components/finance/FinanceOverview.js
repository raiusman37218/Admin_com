"use client";

import { useState } from "react";
import {
  ArrowLeftRight,
  ArrowRight,
  Landmark,
  Loader2,
  Plus,
  Settings2,
  TrendingUp,
  Truck,
  WalletCards,
} from "lucide-react";
import { compactMoney, entryTypeLabel, formatDate, money, monthLabel, pct } from "./financeUtils";

export default function FinanceOverview({
  report,
  trend = [],
  trendLoading = false,
  paymentScenarios,
  sortedAccounts = [],
  unassignedCount = 0,
  postexReceiptAccountId = "",
  busy = false,
  onNavigate,
  onOpenModal,
  onBackfill,
}) {
  const [showAllActions, setShowAllActions] = useState(false);

  const { cash, sales, pnl, postex, advances, suppliers, settings = {} } = report;
  const threshold = Number(settings.lowCashThresholdPkr || 0);
  const hasSales = Number(pnl.revenuePkr || 0) > 0;
  const pendingSync = Number(pnl.estimatedCogsOrderCount || 0) + Number(advances.notInCashCount || 0);

  // Build concise, high-signal action list (only real items needing attention)
  const actionItems = [];
  if (cash.availableCashPkr < 0) {
    actionItems.push({
      id: "negative_cash",
      level: "danger",
      title: "Available cash is negative",
      detail: "Check for missing payout receipts or duplicate expenses.",
      cta: "Open Cashbook",
      onClick: () => onNavigate("cash"),
    });
  } else if (threshold > 0 && cash.availableCashPkr < threshold) {
    actionItems.push({
      id: "low_cash",
      level: "danger",
      title: `Cash below reserve (${money(threshold)})`,
      detail: `Current available cash is ${money(cash.availableCashPkr)}.`,
      cta: "Cashbook",
      onClick: () => onNavigate("cash"),
    });
  }
  if (suppliers.overdue?.length) {
    const overdueTotal = suppliers.overdue.reduce((sum, b) => sum + Number(b.remaining_pkr || 0), 0);
    actionItems.push({
      id: "overdue_bills",
      level: "danger",
      title: `${suppliers.overdue.length} overdue supplier bill${suppliers.overdue.length === 1 ? "" : "s"} (${money(overdueTotal)})`,
      detail: suppliers.overdue.slice(0, 2).map((b) => b.supplier).join(", "),
      cta: "Pay Bills",
      onClick: () => onNavigate("bills", { filter: "overdue" }),
    });
  }
  if (paymentScenarios.needsVerificationCount > 0) {
    actionItems.push({
      id: "verify_advances",
      level: "warning",
      title: `${paymentScenarios.needsVerificationCount} customer payment${paymentScenarios.needsVerificationCount === 1 ? "" : "s"} to verify (${money(paymentScenarios.needsVerificationPkr)})`,
      detail: "Verify to post advance funds directly into your Cashbook.",
      cta: "Verify",
      onClick: () => onNavigate("verify"),
    });
  }
  if (postex.receivablePkr > 0) {
    actionItems.push({
      id: "postex_receivable",
      level: "info",
      title: `${money(postex.receivablePkr)} courier COD payout pending`,
      detail: "Record the bank receipt when your carrier transfers funds.",
      cta: "Record Payout",
      onClick: () => onOpenModal("income", { account: postexReceiptAccountId, incomeType: "postex_bank_receipt" }),
    });
  }
  if (pendingSync > 0) {
    actionItems.push({
      id: "sync_backfill",
      level: "info",
      title: `${pendingSync} record${pendingSync === 1 ? "" : "s"} ready to sync & lock`,
      detail: "Lock delivered order COGS and post verified advances.",
      cta: busy ? "Syncing..." : "Sync Now",
      onClick: onBackfill,
      disabled: busy,
    });
  }
  if (unassignedCount > 0) {
    actionItems.push({
      id: "unassigned",
      level: "info",
      title: `${unassignedCount} ledger entr${unassignedCount === 1 ? "y" : "ies"} without an account`,
      detail: "Assign an account so balances stay accurate.",
      cta: "Assign",
      onClick: () => onNavigate("cash", { account: "unassigned" }),
    });
  }

  const visibleActions = showAllActions ? actionItems : actionItems.slice(0, 4);

  // 6-month trend bars
  const trendRows = trend.slice(-6);
  const trendMax = Math.max(
    1,
    ...trendRows.map((row) => Math.max(Math.abs(row.revenuePkr || 0), Math.abs(row.netProfitPkr || 0)))
  );
  const cashFlowMax = Math.max(1, Number(cash.inPkr || 0), Number(cash.outPkr || 0));

  // Recent non-voided ledger activity
  const recentEntries = (report.transactions || []).filter((t) => !t.voided).slice(0, 6);
  const accountMap = new Map((report.accounts || []).map((a) => [String(a.id), a.name]));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
      {/* 1. Four Clean KPI Cards */}
      <section className="fin-kpiGrid">
        <button type="button" className="fin-kpi" onClick={() => onNavigate("cash")}>
          <span className="fin-kpiLabel">
            Available Cash <WalletCards size={15} />
          </span>
          <span className={`fin-kpiValue ${cash.availableCashPkr < 0 ? "fin-neg" : ""}`}>
            {money(cash.availableCashPkr)}
          </span>
          <span className="fin-kpiMeta">
            Across {sortedAccounts.length} account{sortedAccounts.length === 1 ? "" : "s"}
          </span>
        </button>

        <button type="button" className="fin-kpi" onClick={() => onNavigate("pnl")}>
          <span className="fin-kpiLabel">
            Net Profit <TrendingUp size={15} />
          </span>
          <span className={`fin-kpiValue ${pnl.netProfitPkr < 0 ? "fin-neg" : ""}`}>
            {money(pnl.netProfitPkr)}
          </span>
          <span className="fin-kpiMeta">
            {hasSales ? `${pct(pnl.marginPercent)} margin · ${compactMoney(pnl.revenuePkr)} rev` : "No delivered sales yet"}
          </span>
        </button>

        <button type="button" className="fin-kpi" onClick={() => onNavigate("courier")}>
          <span className="fin-kpiLabel">
            COD Receivable <Truck size={15} />
          </span>
          <span className="fin-kpiValue">{money(postex.receivablePkr)}</span>
          <span className="fin-kpiMeta">
            {postex.stuckReceivables?.length
              ? <span className="fin-warn">{postex.stuckReceivables.length} overdue</span>
              : `${sales.deliveredOrders} delivered orders`}
          </span>
        </button>

        <button type="button" className="fin-kpi" onClick={() => onNavigate("bills", { filter: "open" })}>
          <span className="fin-kpiLabel">
            Supplier Payables <Landmark size={15} />
          </span>
          <span className="fin-kpiValue">{money(suppliers.payablePkr)}</span>
          <span className="fin-kpiMeta">
            {suppliers.overdue?.length
              ? <span className="fin-neg">{suppliers.overdue.length} overdue</span>
              : "All bills on schedule"}
          </span>
        </button>
      </section>

      {/* 2. Compact Action Needed Strip (only shown when items exist) */}
      {actionItems.length > 0 && (
        <section className="fin-actionCard">
          <div className="fin-actionHeader">
            <h3>Needs Attention ({actionItems.length})</h3>
            {actionItems.length > 4 && (
              <button type="button" className="fin-btn fin-btn-ghost fin-btn-xs" onClick={() => setShowAllActions((v) => !v)}>
                {showAllActions ? "Show less" : `Show all (${actionItems.length})`}
              </button>
            )}
          </div>
          <ul className="fin-actionList">
            {visibleActions.map((item) => (
              <li key={item.id} className="fin-actionRow">
                <div className="fin-actionInfo">
                  <span className={`fin-dot fin-dot-${item.level}`} />
                  <div className="fin-actionText">
                    <b>{item.title}</b>
                    <span>{item.detail}</span>
                  </div>
                </div>
                <button
                  type="button"
                  className="fin-btn fin-btn-sm"
                  onClick={item.onClick}
                  disabled={item.disabled}
                >
                  {item.cta} <ArrowRight size={12} />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* 3. Two-Column Core: Accounts + Cash Flow & Trend */}
      <section className="fin-grid2">
        <div className="fin-card">
          <div className="fin-cardHead">
            <div>
              <h3>Accounts</h3>
              <p>Live balances across bank, wallet, and cash</p>
            </div>
            <div style={{ display: "flex", gap: "6px" }}>
              <button type="button" className="fin-btn fin-btn-sm" onClick={() => onOpenModal("add_account")}>
                <Plus size={13} /> Add
              </button>
              <button type="button" className="fin-btn fin-btn-ghost fin-btn-sm" onClick={() => onNavigate("cash")}>
                Cashbook <ArrowRight size={13} />
              </button>
            </div>
          </div>

          {sortedAccounts.length === 0 ? (
            <div style={{ textAlign: "center", padding: "28px 12px", color: "#5b6478", fontSize: "13px" }}>
              No accounts yet. Create your first bank or cash account.
            </div>
          ) : (
            <div className="fin-accountList">
              {sortedAccounts.map((acc) => (
                <div key={acc.id} className="fin-accountRow">
                  <div
                    className="fin-accountMeta"
                    style={{ cursor: "pointer", flex: 1 }}
                    onClick={() => onNavigate("cash", { account: acc.id })}
                  >
                    <b>{acc.name}</b>
                    <small>
                      {acc.holder || (acc.kind === "cash" ? "Cash" : acc.kind === "mobile_wallet" ? "Wallet" : "Bank")} · {acc.movementCount} entries
                    </small>
                  </div>
                  <div className="fin-accountRight">
                    <span className={`fin-accountBal ${acc.balancePkr < 0 ? "fin-neg" : ""}`}>
                      {money(acc.balancePkr)}
                    </span>
                    <button
                      type="button"
                      className="fin-iconBtn fin-iconBtn-sm"
                      title="Transfer from this account"
                      onClick={() => onOpenModal("transfer", { account: acc.id })}
                    >
                      <ArrowLeftRight size={14} />
                    </button>
                    <button
                      type="button"
                      className="fin-iconBtn fin-iconBtn-sm"
                      title="Reconcile balance"
                      onClick={() => onOpenModal("adjust_balance", { balanceAccount: acc })}
                    >
                      <Settings2 size={14} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="fin-card">
          <div className="fin-cardHead">
            <div>
              <h3>Cash Flow &amp; Trend</h3>
              <p>30-day projected cash: <b style={{ color: "#11141c" }}>{money(cash.expectedClosingCashPkr)}</b></p>
            </div>
            <button type="button" className="fin-btn fin-btn-ghost fin-btn-sm" onClick={() => onNavigate("reports")}>
              Reports <ArrowRight size={13} />
            </button>
          </div>

          {trendRows.length > 0 ? (
            <>
              <div className="fin-chart">
                {trendRows.map((row) => (
                  <div key={row.month} className="fin-chartCol">
                    <div className="fin-chartBars">
                      <span
                        className="fin-bar fin-bar-rev"
                        style={{ height: `${Math.max(4, (Math.abs(row.revenuePkr) / trendMax) * 100)}%` }}
                        title={`Revenue: ${money(row.revenuePkr)}`}
                      />
                      <span
                        className={`fin-bar ${row.netProfitPkr < 0 ? "fin-bar-loss" : "fin-bar-profit"}`}
                        style={{ height: `${Math.max(4, (Math.abs(row.netProfitPkr) / trendMax) * 100)}%` }}
                        title={`Net Profit: ${money(row.netProfitPkr)}`}
                      />
                    </div>
                    <span className="fin-chartLabel">{monthLabel(row.month)}</span>
                  </div>
                ))}
              </div>
              <div className="fin-chartLegend">
                <span><i className="fin-bar-rev" /> Revenue</span>
                <span><i className="fin-bar-profit" /> Profit</span>
                <span><i className="fin-bar-loss" /> Loss</span>
              </div>
            </>
          ) : (
            <div style={{ height: "130px", display: "flex", alignItems: "center", justifyContent: "center", gap: "8px", color: "#5b6478", fontSize: "13px" }}>
              {trendLoading ? <><Loader2 size={16} className="fin-spin" /> Loading trend...</> : "No monthly trend data yet."}
            </div>
          )}

          <div className="fin-flowMeters">
            <div className="fin-meterRow">
              <span className="fin-muted">Inflow</span>
              <div className="fin-meterTrack">
                <span className="fin-meterFill fin-meterFill-in" style={{ width: `${(Number(cash.inPkr || 0) / cashFlowMax) * 100}%` }} />
              </div>
              <b className="fin-pos fin-num">{money(cash.inPkr)}</b>
            </div>
            <div className="fin-meterRow">
              <span className="fin-muted">Outflow</span>
              <div className="fin-meterTrack">
                <span className="fin-meterFill fin-meterFill-out" style={{ width: `${(Number(cash.outPkr || 0) / cashFlowMax) * 100}%` }} />
              </div>
              <b className="fin-neg fin-num">{money(cash.outPkr)}</b>
            </div>
          </div>
        </div>
      </section>

      {/* 4. Recent Activity */}
      <section className="fin-card fin-card-flush">
        <div className="fin-cardHead">
          <div>
            <h3>Recent Activity</h3>
            <p>Latest entries across all accounts</p>
          </div>
          <button type="button" className="fin-btn fin-btn-ghost fin-btn-sm" onClick={() => onNavigate("cash")}>
            View all <ArrowRight size={13} />
          </button>
        </div>

        <div className="fin-tableWrap">
          <table className="fin-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Description</th>
                <th>Type</th>
                <th>Account</th>
                <th className="fin-alignRight">Amount</th>
              </tr>
            </thead>
            <tbody>
              {recentEntries.length === 0 ? (
                <tr>
                  <td colSpan={5} className="fin-emptyCell">
                    No transactions recorded yet. Click &ldquo;Record Entry&rdquo; to add your first expense or receipt.
                  </td>
                </tr>
              ) : (
                recentEntries.map((entry) => (
                  <tr key={entry.id}>
                    <td style={{ whiteSpace: "nowrap", color: "#5b6478" }}>{formatDate(entry.occurred_on)}</td>
                    <td>
                      <b>{entry.title}</b>
                      {entry.category ? <span className="fin-muted" style={{ fontSize: "12px", marginLeft: "6px" }}>· {entry.category}</span> : null}
                    </td>
                    <td><span className="fin-badge">{entryTypeLabel(entry.entry_type)}</span></td>
                    <td className="fin-muted">{accountMap.get(String(entry.account_id)) || "Unassigned"}</td>
                    <td className={`fin-alignRight fin-num ${entry.cash_direction === "in" ? "fin-pos" : "fin-neg"}`} style={{ fontWeight: 700, whiteSpace: "nowrap" }}>
                      {entry.cash_direction === "in" ? "+" : "−"} {money(entry.amount_pkr)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
