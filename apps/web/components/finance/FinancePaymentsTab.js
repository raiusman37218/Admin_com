"use client";

import { useEffect, useState } from "react";
import { Edit3, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import { formatDate, money, sortFinanceAccounts } from "./financeUtils";

function PayBillInline({ bill, accounts, busy, onPay }) {
  const sorted = sortFinanceAccounts(accounts);
  const remaining = Number(bill.remaining_pkr || 0);
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState(String(remaining));
  const [accountId, setAccountId] = useState(sorted[0]?.id || "");

  useEffect(() => {
    if (!open) {
      setAmount(String(remaining));
      setAccountId(sorted[0]?.id || "");
    }
  }, [open, remaining]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open) {
    return (
      <button type="button" className="fin-btn fin-btn-primary fin-btn-xs" disabled={busy} onClick={() => setOpen(true)}>
        Pay
      </button>
    );
  }

  return (
    <form
      style={{ display: "inline-flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}
      onSubmit={async (e) => {
        e.preventDefault();
        const num = Number(amount || 0);
        if (!(num > 0) || num > remaining || !accountId) return;
        const ok = await onPay(num, accountId);
        if (ok) setOpen(false);
      }}
    >
      <input
        type="number"
        min="0.01"
        max={remaining}
        step="0.01"
        className="fin-input fin-input-sm"
        style={{ width: "92px" }}
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
      />
      <select
        className="fin-select fin-select-sm"
        style={{ maxWidth: "130px" }}
        value={accountId}
        onChange={(e) => setAccountId(e.target.value)}
        required
      >
        {sorted.map((a) => (
          <option key={a.id} value={a.id}>{a.name}</option>
        ))}
      </select>
      <button type="submit" className="fin-btn fin-btn-primary fin-btn-xs" disabled={busy || !accountId}>
        Confirm
      </button>
      <button type="button" className="fin-btn fin-btn-xs" onClick={() => setOpen(false)} disabled={busy}>
        Cancel
      </button>
    </form>
  );
}

export default function FinancePaymentsTab({
  report,
  paymentScenarios,
  sortedAccounts,
  primaryBankAccount,
  primaryWalletAccount,
  subTab,
  setSubTab,
  advanceFilter,
  setAdvanceFilter,
  advanceSearch,
  setAdvanceSearch,
  billFilter,
  setBillFilter,
  busy,
  postexSyncing,
  onSyncPostex,
  onBackfill,
  onOpenModal,
  onVerifyOrderPayment,
  onUnverifyOrderPayment,
  onPayBill,
  onVoidBill,
  onEditTx,
  onVoidTx,
}) {
  const { postex, advances, suppliers, pnl, accounts, settings = {} } = report;
  const [verifyAccountByOrder, setVerifyAccountByOrder] = useState({});

  const scenarioRows = paymentScenarios.rows?.length ? paymentScenarios.rows : advances.rows || [];
  const pendingVerifyCount = scenarioRows.filter(
    (r) => r.needsVerification || (Number(r.advancePkr || 0) > 0 && (!r.verified || !r.cashPosted) && !r.isRejected && !r.isCancelled)
  ).length;

  const filteredAdvances = scenarioRows.filter((row) => {
    if (advanceFilter === "needs_action") {
      if (!(row.needsVerification || (Number(row.advancePkr || 0) > 0 && (!row.verified || !row.cashPosted) && !row.isRejected && !row.isCancelled))) return false;
    } else if (advanceFilter === "advance_all") {
      if (!(Number(row.advancePkr || 0) > 0 || row.scenario === "full_advance" || row.scenario === "delivery_advance" || row.scenario === "partial_advance")) return false;
    } else if (advanceFilter === "full_advance") {
      if (row.scenario !== "full_advance") return false;
    } else if (advanceFilter === "delivery_advance") {
      if (row.scenario !== "delivery_advance" && row.scenario !== "partial_advance") return false;
    } else if (advanceFilter === "cod") {
      if (row.scenario !== "cod") return false;
    } else if (advanceFilter === "posted") {
      if (!(row.verified && row.cashPosted)) return false;
    }
    if (advanceSearch.trim()) {
      const q = advanceSearch.trim().toLowerCase();
      const hay = `${row.orderNumber || ""} ${row.customer || ""} ${row.phone || ""} ${row.city || ""} ${row.scenarioLabel || ""} ${row.paymentStatus || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const postexReceipts = (report.transactions || []).filter(
    (t) => t.entry_type === "postex_bank_receipt" || t.entry_type === "courier_bank_receipt"
  );

  const todayIso = new Date().toISOString().slice(0, 10);
  const activeBills = (suppliers.bills || []).filter((b) => b.status !== "voided");
  const filteredBills = activeBills.filter((bill) => {
    const remaining = Number(bill.remaining_pkr || 0);
    if (billFilter === "open") return bill.status !== "paid" && remaining > 0;
    if (billFilter === "overdue") return bill.status !== "paid" && remaining > 0 && bill.due_date && bill.due_date < todayIso;
    if (billFilter === "paid") return bill.status === "paid" || remaining <= 0;
    return true;
  });

  const needsBackfill = Boolean(pnl.estimatedCogsOrderCount || advances.notInCashCount);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
      {/* Clean Sub-tab Switcher */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", flexWrap: "wrap" }}>
        <div className="fin-segmented">
          <button type="button" className={`fin-segBtn ${subTab === "orders" ? "active" : ""}`} onClick={() => setSubTab("orders")}>
            Order Payments
            {pendingVerifyCount > 0 && <span className="fin-tabBadge">{pendingVerifyCount}</span>}
          </button>
          <button type="button" className={`fin-segBtn ${subTab === "courier" ? "active" : ""}`} onClick={() => setSubTab("courier")}>
            Courier Payouts
            {postex.stuckReceivables?.length > 0 && <span className="fin-tabBadge">{postex.stuckReceivables.length}</span>}
          </button>
          <button type="button" className={`fin-segBtn ${subTab === "bills" ? "active" : ""}`} onClick={() => setSubTab("bills")}>
            Supplier Bills
            {suppliers.overdue?.length > 0 && <span className="fin-tabBadge">{suppliers.overdue.length}</span>}
          </button>
        </div>

        {subTab === "bills" && (
          <button type="button" className="fin-btn fin-btn-primary fin-btn-sm" onClick={() => onOpenModal("supplier_bill")}>
            <Plus size={14} /> Add Supplier Bill
          </button>
        )}
        {subTab === "courier" && (
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <button type="button" className="fin-btn fin-btn-sm" onClick={onSyncPostex} disabled={postexSyncing}>
              <RefreshCw size={13} className={postexSyncing ? "fin-spin" : ""} />
              {postexSyncing ? "Syncing..." : "Sync Courier"}
            </button>
            <button
              type="button"
              className="fin-btn fin-btn-primary fin-btn-sm"
              onClick={() => onOpenModal("income", { account: primaryBankAccount?.id || "", incomeType: "postex_bank_receipt" })}
            >
              <Plus size={13} /> Record Payout
            </button>
          </div>
        )}
      </div>

      {/* Compact Backfill Bar (only shown when needed) */}
      {needsBackfill && (
        <div className="fin-banner fin-banner-warn">
          <div className="fin-bannerLeft">
            <span>
              {pnl.estimatedCogsOrderCount ? `${pnl.estimatedCogsOrderCount} order(s) need COGS lock. ` : ""}
              {advances.notInCashCount ? `${advances.notInCashCount} verified advance(s) (${money(advances.notInCashPkr)}) not yet posted to Cashbook.` : ""}
            </span>
          </div>
          <button type="button" className="fin-btn fin-btn-primary fin-btn-sm" onClick={onBackfill} disabled={busy}>
            {busy ? "Syncing..." : "Sync & Lock"}
          </button>
        </div>
      )}

      {/* ==================== SUB-TAB 1: ORDER PAYMENTS ==================== */}
      {subTab === "orders" && (
        <section className="fin-card fin-card-flush">
          <div className="fin-cardHead">
            <div>
              <h3>Order Payment Verification</h3>
              <p>Verify prepaid &amp; advance payments to post them directly to your Cashbook</p>
            </div>
            <div className="fin-pills">
              {[
                ["needs_action", `Needs Action (${pendingVerifyCount})`],
                ["advance_all", "All Advances"],
                ["full_advance", "Full Prepaid"],
                ["delivery_advance", "Advance + COD"],
                ["cod", "Pure COD"],
                ["all", "All Orders"],
              ].map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  className={`fin-pill ${advanceFilter === val ? "active" : ""}`}
                  onClick={() => setAdvanceFilter(val)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="fin-filterBar">
            <div className="fin-searchWrap">
              <Search size={14} />
              <input
                type="text"
                className="fin-input fin-input-sm"
                placeholder="Search order #, customer, phone, city..."
                value={advanceSearch}
                onChange={(e) => setAdvanceSearch(e.target.value)}
              />
            </div>
          </div>

          <div className="fin-tableWrap">
            <table className="fin-table">
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Customer</th>
                  <th>Scenario</th>
                  <th className="fin-alignRight">Advance</th>
                  <th className="fin-alignRight">COD Due</th>
                  <th>Status</th>
                  <th className="fin-alignRight">Action</th>
                </tr>
              </thead>
              <tbody>
                {filteredAdvances.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="fin-emptyCell">No orders match this filter.</td>
                  </tr>
                ) : (
                  filteredAdvances.map((row) => {
                    const targetAccountId = verifyAccountByOrder[row.id] || row.postedAccountId || primaryWalletAccount?.id || "";
                    const isPrepaidFull = row.scenario === "full_advance";
                    return (
                      <tr key={row.id}>
                        <td>
                          <b>{row.orderNumber ? `#${row.orderNumber}` : String(row.id).slice(0, 8)}</b>
                          <div className="fin-muted" style={{ fontSize: "11px" }}>{row.orderStage}</div>
                        </td>
                        <td>
                          <b>{row.customer}</b>
                          <div className="fin-muted" style={{ fontSize: "11.5px" }}>{[row.phone, row.city].filter(Boolean).join(" · ")}</div>
                        </td>
                        <td>
                          <span className={`fin-badge ${isPrepaidFull ? "fin-badge-good" : row.scenario === "delivery_advance" ? "fin-badge-brand" : ""}`}>
                            {row.scenarioLabel}
                          </span>
                          <div style={{ fontSize: "12px", fontWeight: 600, marginTop: "2px" }}>{money(row.totalPkr)}</div>
                        </td>
                        <td className="fin-alignRight fin-num">
                          <span className={Number(row.advancePkr) > 0 ? "fin-pos" : "fin-muted"} style={{ fontWeight: 700 }}>
                            {Number(row.advancePkr) > 0 ? `+ ${money(row.advancePkr)}` : money(0)}
                          </span>
                          {row.cashPosted && <div className="fin-pos" style={{ fontSize: "10.5px" }}>in {row.postedAccountName || "Cashbook"}</div>}
                        </td>
                        <td className="fin-alignRight fin-num">
                          <b>{row.codRemainingPkr === 0 ? "Prepaid" : money(row.codRemainingPkr)}</b>
                        </td>
                        <td>
                          <span className={`fin-badge ${row.verified && (row.cashPosted || row.advancePkr === 0) ? "fin-badge-good" : row.needsVerification ? "fin-badge-warn" : ""}`}>
                            {row.paymentStatus}
                          </span>
                        </td>
                        <td className="fin-alignRight" style={{ whiteSpace: "nowrap" }}>
                          {!row.verified || !row.cashPosted ? (
                            <div style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                              <select
                                className="fin-select fin-select-sm"
                                style={{ maxWidth: "125px" }}
                                value={targetAccountId}
                                onChange={(e) => setVerifyAccountByOrder({ ...verifyAccountByOrder, [row.id]: e.target.value })}
                                disabled={busy}
                              >
                                {sortedAccounts.map((acc) => (
                                  <option key={acc.id} value={acc.id}>{acc.name}</option>
                                ))}
                              </select>
                              <button
                                type="button"
                                className="fin-btn fin-btn-primary fin-btn-xs"
                                disabled={busy}
                                onClick={() => onVerifyOrderPayment(row, isPrepaidFull, targetAccountId)}
                              >
                                {row.verified ? "Post" : "Verify & Post"}
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              className="fin-btn fin-btn-ghost fin-btn-xs"
                              disabled={busy}
                              onClick={() => onUnverifyOrderPayment(row)}
                            >
                              Unverify
                            </button>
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
      )}

      {/* ==================== SUB-TAB 2: COURIER PAYOUTS ==================== */}
      {subTab === "courier" && (
        <>
          <div className="fin-kpiGrid" style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
            <div className="fin-kpi fin-kpiStatic">
              <span className="fin-kpiLabel">Expected COD (All Time)</span>
              <span className="fin-kpiValue">{money(postex.expectedNetAllTimePkr)}</span>
              <span className="fin-kpiMeta">Net settlement from delivered COD</span>
            </div>
            <div className="fin-kpi fin-kpiStatic">
              <span className="fin-kpiLabel">Bank Payouts Received</span>
              <span className="fin-kpiValue fin-pos">{money(postex.receivedPkr)}</span>
              <span className="fin-kpiMeta">Reconciled into accounts</span>
            </div>
            <div className="fin-kpi fin-kpiStatic">
              <span className="fin-kpiLabel">Pending Receivable</span>
              <span className={`fin-kpiValue ${postex.receivablePkr > 0 ? "fin-warn" : ""}`}>{money(postex.receivablePkr)}</span>
              <span className="fin-kpiMeta">Awaiting carrier bank transfer</span>
            </div>
          </div>

          {postex.stuckReceivables?.length > 0 && (
            <section className="fin-card fin-card-flush">
              <div className="fin-cardHead">
                <div>
                  <h3>Overdue Carrier Receivables ({postex.stuckReceivables.length})</h3>
                  <p>Delivered orders waiting {settings.receivableStuckAlertDays || 7}+ days without settlement</p>
                </div>
              </div>
              <div className="fin-tableWrap">
                <table className="fin-table">
                  <thead>
                    <tr>
                      <th>Order</th>
                      <th>Customer</th>
                      <th>Delivered</th>
                      <th className="fin-alignRight">Amount</th>
                      <th className="fin-alignRight">Waiting</th>
                    </tr>
                  </thead>
                  <tbody>
                    {postex.stuckReceivables.slice(0, 30).map((row) => (
                      <tr key={row.id}>
                        <td><b>{row.orderNumber ? `#${row.orderNumber}` : String(row.id).slice(0, 8)}</b></td>
                        <td>{row.customer}</td>
                        <td className="fin-muted">{formatDate(row.deliveredAt)}</td>
                        <td className="fin-alignRight fin-num"><b>{money(row.amountPkr)}</b></td>
                        <td className="fin-alignRight fin-neg" style={{ fontWeight: 700 }}>{row.daysWaiting} days</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          <section className="fin-card fin-card-flush">
            <div className="fin-cardHead">
              <div>
                <h3>Courier Bank Payout History</h3>
                <p>Bank receipts recorded from shipping carriers</p>
              </div>
            </div>
            <div className="fin-tableWrap">
              <table className="fin-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Reference / Title</th>
                    <th>Account</th>
                    <th className="fin-alignRight">Amount</th>
                    <th className="fin-alignRight">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {postexReceipts.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="fin-emptyCell">No courier payout receipts recorded in this period.</td>
                    </tr>
                  ) : (
                    postexReceipts.map((entry) => {
                      const account = accounts.find((a) => a.id === entry.account_id);
                      return (
                        <tr key={entry.id} className={entry.voided ? "is-voided" : ""}>
                          <td className="fin-muted" style={{ whiteSpace: "nowrap" }}>{formatDate(entry.occurred_on)}</td>
                          <td>
                            <b>{entry.reference || entry.title}</b>
                            {entry.note ? <div className="fin-muted" style={{ fontSize: "11.5px" }}>{entry.note}</div> : null}
                          </td>
                          <td>{account?.name || "Unassigned"}</td>
                          <td className="fin-alignRight fin-num fin-pos" style={{ fontWeight: 700 }}>+ {money(entry.amount_pkr)}</td>
                          <td className="fin-alignRight">
                            {entry.voided ? (
                              <span className="fin-muted" style={{ fontSize: "11.5px" }}>Voided</span>
                            ) : (
                              <div style={{ display: "inline-flex", gap: "4px" }}>
                                <button type="button" className="fin-iconBtn fin-iconBtn-sm" onClick={() => onEditTx(entry)}><Edit3 size={13} /></button>
                                <button type="button" className="fin-iconBtn fin-iconBtn-sm fin-iconBtn-danger" onClick={() => onVoidTx(entry)}><Trash2 size={13} /></button>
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
        </>
      )}

      {/* ==================== SUB-TAB 3: SUPPLIER BILLS ==================== */}
      {subTab === "bills" && (
        <section className="fin-card fin-card-flush">
          <div className="fin-cardHead">
            <div>
              <h3>Supplier Bills &amp; Payables</h3>
              <p>Total outstanding: <b className={suppliers.payablePkr > 0 ? "fin-warn" : ""}>{money(suppliers.payablePkr)}</b></p>
            </div>
            <div className="fin-pills">
              {[
                ["open", "Open"],
                ["overdue", `Overdue (${suppliers.overdue?.length || 0})`],
                ["paid", "Paid"],
                ["all", "All"],
              ].map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  className={`fin-pill ${billFilter === val ? "active" : ""}`}
                  onClick={() => setBillFilter(val)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="fin-tableWrap">
            <table className="fin-table">
              <thead>
                <tr>
                  <th>Supplier</th>
                  <th>Ref</th>
                  <th>Due Date</th>
                  <th className="fin-alignRight">Total</th>
                  <th className="fin-alignRight">Paid</th>
                  <th className="fin-alignRight">Remaining</th>
                  <th className="fin-alignRight">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredBills.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="fin-emptyCell">No supplier bills match this filter.</td>
                  </tr>
                ) : (
                  filteredBills.map((bill) => {
                    const remaining = Number(bill.remaining_pkr || 0);
                    const isOverdue = bill.due_date && bill.due_date < todayIso && remaining > 0;
                    return (
                      <tr key={bill.id}>
                        <td>
                          <b>{bill.supplier}</b>
                          {bill.note ? <div className="fin-muted" style={{ fontSize: "11.5px" }}>{bill.note}</div> : null}
                        </td>
                        <td className="fin-muted">{bill.reference || "—"}</td>
                        <td className={isOverdue ? "fin-neg" : "fin-muted"} style={{ fontWeight: isOverdue ? 700 : 400, whiteSpace: "nowrap" }}>
                          {bill.due_date ? formatDate(bill.due_date) : "—"}
                          {isOverdue ? <span style={{ marginLeft: "6px", fontSize: "11px" }}>(Overdue)</span> : null}
                        </td>
                        <td className="fin-alignRight fin-num">{money(bill.total_pkr)}</td>
                        <td className="fin-alignRight fin-num fin-muted">{money(bill.paid_pkr)}</td>
                        <td className="fin-alignRight fin-num"><b>{money(remaining)}</b></td>
                        <td className="fin-alignRight" style={{ whiteSpace: "nowrap" }}>
                          <div style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                            {remaining > 0 && (
                              <PayBillInline
                                bill={bill}
                                accounts={accounts}
                                busy={busy}
                                onPay={(amountPkr, accountId) => onPayBill(bill.id, amountPkr, accountId)}
                              />
                            )}
                            <button
                              type="button"
                              className="fin-iconBtn fin-iconBtn-sm fin-iconBtn-danger"
                              title="Void bill"
                              disabled={busy}
                              onClick={() => {
                                if (window.confirm(`Void bill from "${bill.supplier}" (${money(bill.total_pkr)})? Linked payments will be reversed.`)) {
                                  onVoidBill(bill.id);
                                }
                              }}
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
