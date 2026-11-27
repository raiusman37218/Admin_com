"use client";

import { useState } from "react";
import {
  ArrowLeftRight,
  Download,
  Edit3,
  Plus,
  Search,
  Settings2,
  Trash2,
} from "lucide-react";
import { downloadCsv, entryTypeLabel, formatDate, money, sortFinanceAccounts } from "./financeUtils";

export default function FinanceCashbookTab({
  report,
  sortedAccounts,
  unassignedCount,
  ledgerSearch,
  setLedgerSearch,
  ledgerAccountFilter,
  setLedgerAccountFilter,
  ledgerTypeFilter,
  setLedgerTypeFilter,
  showVoidedLedger,
  setShowVoidedLedger,
  busy,
  onOpenModal,
  onEditTx,
  onVoidTx,
  onAssignUnassigned,
}) {
  const { cash, accounts } = report;
  const [assignAccountId, setAssignAccountId] = useState(sortedAccounts[0]?.id || "");

  const filteredTransactions = (report.transactions || []).filter((entry) => {
    if (!showVoidedLedger && entry.voided) return false;
    if (ledgerAccountFilter === "unassigned") {
      if (entry.account_id) return false;
    } else if (ledgerAccountFilter !== "all") {
      if (String(entry.account_id) !== String(ledgerAccountFilter)) return false;
    }
    if (ledgerTypeFilter === "in" && entry.cash_direction !== "in") return false;
    if (ledgerTypeFilter === "out" && entry.cash_direction !== "out") return false;
    if (ledgerTypeFilter === "transfer" && entry.entry_type !== "transfer_in" && entry.entry_type !== "transfer_out") return false;
    if (
      ledgerTypeFilter !== "all" &&
      ledgerTypeFilter !== "in" &&
      ledgerTypeFilter !== "out" &&
      ledgerTypeFilter !== "transfer" &&
      entry.entry_type !== ledgerTypeFilter
    ) {
      return false;
    }
    if (ledgerSearch.trim()) {
      const q = ledgerSearch.trim().toLowerCase();
      const hay = `${entry.title || ""} ${entry.counterparty || ""} ${entry.category || ""} ${entry.reference || ""} ${entry.note || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const filteredIn = filteredTransactions
    .filter((t) => !t.voided && t.cash_direction === "in")
    .reduce((sum, t) => sum + Number(t.amount_pkr || 0), 0);
  const filteredOut = filteredTransactions
    .filter((t) => !t.voided && t.cash_direction === "out")
    .reduce((sum, t) => sum + Number(t.amount_pkr || 0), 0);

  const unassignedTxIds = (report.transactions || [])
    .filter((t) => !t.account_id && !t.voided)
    .map((t) => t.id);

  const hasFilters = Boolean(ledgerSearch || ledgerAccountFilter !== "all" || ledgerTypeFilter !== "all");

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
      {/* Accounts Strip */}
      <div>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "10px", gap: "10px", flexWrap: "wrap" }}>
          <div>
            <b style={{ fontSize: "14px" }}>Accounts</b>
            <span className="fin-muted" style={{ fontSize: "12.5px", marginLeft: "8px" }}>
              Total: <b style={{ color: "#11141c" }}>{money(cash.availableCashPkr)}</b>
              {ledgerAccountFilter !== "all" ? " · Click card again to clear filter" : " · Click any account to filter"}
            </span>
          </div>
          <button type="button" className="fin-btn fin-btn-sm" onClick={() => onOpenModal("add_account")}>
            <Plus size={13} /> New Account
          </button>
        </div>

        <div className="fin-accountCards">
          {sortedAccounts.map((acc) => {
            const isSelected = String(ledgerAccountFilter) === String(acc.id);
            return (
              <div
                key={acc.id}
                className={`fin-accountCard ${isSelected ? "selected" : ""}`}
                onClick={() => setLedgerAccountFilter(isSelected ? "all" : acc.id)}
              >
                <div className="fin-accountCardTop">
                  <div>
                    <b>{acc.name}</b>
                    <small>{acc.holder || (acc.kind === "cash" ? "Cash" : acc.kind === "mobile_wallet" ? "Wallet" : "Bank")}</small>
                  </div>
                  <span className={`fin-badge ${isSelected ? "fin-badge-brand" : ""}`}>
                    {isSelected ? "Filtered" : `${acc.movementCount}`}
                  </span>
                </div>
                <div className={`fin-accountCardBal ${acc.balancePkr < 0 ? "fin-neg" : ""}`}>
                  {money(acc.balancePkr)}
                </div>
                <div className="fin-accountCardActions" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    className="fin-btn fin-btn-xs"
                    onClick={() => onOpenModal("expense", { account: acc.id })}
                  >
                    <Plus size={11} /> Entry
                  </button>
                  <button
                    type="button"
                    className="fin-btn fin-btn-xs"
                    onClick={() => onOpenModal("transfer", { account: acc.id })}
                  >
                    <ArrowLeftRight size={11} /> Transfer
                  </button>
                  <button
                    type="button"
                    className="fin-iconBtn fin-iconBtn-sm"
                    style={{ marginLeft: "auto" }}
                    title="Reconcile balance"
                    onClick={() => onOpenModal("adjust_balance", { balanceAccount: acc })}
                  >
                    <Settings2 size={13} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Compact Unassigned Fixer Banner */}
      {unassignedCount > 0 && (
        <div className="fin-banner fin-banner-warn">
          <div className="fin-bannerLeft">
            <span>
              <b>{unassignedCount}</b> entr{unassignedCount === 1 ? "y is" : "ies are"} not linked to an account yet.
            </span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <select
              className="fin-select fin-select-sm"
              value={assignAccountId}
              onChange={(e) => setAssignAccountId(e.target.value)}
            >
              {sortFinanceAccounts(accounts).map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </select>
            <button
              type="button"
              className="fin-btn fin-btn-primary fin-btn-sm"
              disabled={busy || !assignAccountId}
              onClick={() => onAssignUnassigned(unassignedTxIds, assignAccountId)}
            >
              Assign All
            </button>
          </div>
        </div>
      )}

      {/* Cash Ledger Table */}
      <section className="fin-card fin-card-flush">
        <div className="fin-cardHead">
          <div>
            <h3>Cash Ledger</h3>
            <p>
              {filteredTransactions.length} entries · In: <b className="fin-pos">{money(filteredIn)}</b> · Out: <b className="fin-neg">{money(filteredOut)}</b>
            </p>
          </div>
          <button
            type="button"
            className="fin-btn fin-btn-sm"
            onClick={() => downloadCsv("transactions", filteredTransactions, report)}
          >
            <Download size={13} /> Export CSV
          </button>
        </div>

        <div className="fin-filterBar">
          <div className="fin-searchWrap">
            <Search size={14} />
            <input
              type="text"
              className="fin-input fin-input-sm"
              placeholder="Search title, vendor, ref..."
              value={ledgerSearch}
              onChange={(e) => setLedgerSearch(e.target.value)}
            />
          </div>

          <select
            className="fin-select fin-select-sm"
            value={ledgerAccountFilter}
            onChange={(e) => setLedgerAccountFilter(e.target.value)}
          >
            <option value="all">All Accounts</option>
            {sortedAccounts.map((acc) => (
              <option key={acc.id} value={acc.id}>{acc.name}</option>
            ))}
            {unassignedCount > 0 && <option value="unassigned">Unassigned ({unassignedCount})</option>}
          </select>

          <select
            className="fin-select fin-select-sm"
            value={ledgerTypeFilter}
            onChange={(e) => setLedgerTypeFilter(e.target.value)}
          >
            <option value="all">All Types</option>
            <option value="in">Money In (+)</option>
            <option value="out">Money Out (−)</option>
            <option value="business_expense">Expenses</option>
            <option value="supplier_payment">Supplier Payments</option>
            <option value="postex_bank_receipt">Courier Payouts</option>
            <option value="customer_advance">Customer Advances</option>
            <option value="owner_withdrawal">Withdrawals</option>
            <option value="owner_investment">Owner Capital</option>
            <option value="transfer">Transfers</option>
            <option value="cash_reset">Adjustments</option>
          </select>

          <label style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "12.5px", color: "#5b6478", cursor: "pointer" }}>
            <input type="checkbox" checked={showVoidedLedger} onChange={(e) => setShowVoidedLedger(e.target.checked)} />
            Voided
          </label>

          {hasFilters && (
            <button
              type="button"
              className="fin-btn fin-btn-ghost fin-btn-xs"
              onClick={() => {
                setLedgerSearch("");
                setLedgerAccountFilter("all");
                setLedgerTypeFilter("all");
              }}
            >
              Reset
            </button>
          )}
        </div>

        <div className="fin-tableWrap">
          <table className="fin-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Detail</th>
                <th>Type</th>
                <th>Account</th>
                <th className="fin-alignRight">Amount</th>
                <th className="fin-alignRight">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredTransactions.length === 0 ? (
                <tr>
                  <td colSpan={6} className="fin-emptyCell">No ledger entries match this filter.</td>
                </tr>
              ) : (
                filteredTransactions.map((entry) => {
                  const account = accounts.find((a) => a.id === entry.account_id);
                  const sub = [entry.category, entry.counterparty, entry.reference ? `Ref: ${entry.reference}` : ""].filter(Boolean).join(" · ");
                  return (
                    <tr key={entry.id} className={entry.voided ? "is-voided" : ""}>
                      <td style={{ whiteSpace: "nowrap", color: "#5b6478" }}>{formatDate(entry.occurred_on)}</td>
                      <td style={{ maxWidth: "360px" }}>
                        <b>{entry.title}</b>
                        {sub ? <div className="fin-muted" style={{ fontSize: "11.5px", marginTop: "2px" }}>{sub}</div> : null}
                        {entry.note ? <div className="fin-muted" style={{ fontSize: "11px", opacity: 0.85 }}>{entry.note}</div> : null}
                      </td>
                      <td><span className="fin-badge">{entryTypeLabel(entry.entry_type)}</span></td>
                      <td>{account?.name || <span className="fin-neg" style={{ fontSize: "12px", fontWeight: 600 }}>Unassigned</span>}</td>
                      <td className={`fin-alignRight fin-num ${entry.cash_direction === "in" ? "fin-pos" : "fin-neg"}`} style={{ fontWeight: 700, whiteSpace: "nowrap" }}>
                        {entry.cash_direction === "in" ? "+" : "−"} {money(entry.amount_pkr)}
                      </td>
                      <td className="fin-alignRight" style={{ whiteSpace: "nowrap" }}>
                        {entry.voided ? (
                          <span className="fin-muted" style={{ fontSize: "11.5px" }}>Voided</span>
                        ) : (
                          <div style={{ display: "inline-flex", gap: "4px" }}>
                            <button
                              type="button"
                              className="fin-iconBtn fin-iconBtn-sm"
                              title="Edit entry"
                              disabled={busy}
                              onClick={() => onEditTx(entry)}
                            >
                              <Edit3 size={13} />
                            </button>
                            {!entry.production_batch_id && (
                              <button
                                type="button"
                                className="fin-iconBtn fin-iconBtn-sm fin-iconBtn-danger"
                                title="Void entry"
                                disabled={busy}
                                onClick={() => onVoidTx(entry)}
                              >
                                <Trash2 size={13} />
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
