"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Plus,
  RefreshCw,
  X,
} from "lucide-react";
import { apiFetch, extractApiError } from "../lib/apiClient";
import { PERIODS, TABS, sortFinanceAccounts } from "./finance/financeUtils";
import FinanceOverview from "./finance/FinanceOverview";
import FinanceCashbookTab from "./finance/FinanceCashbookTab";
import FinancePnlTab from "./finance/FinancePnlTab";
import FinancePaymentsTab from "./finance/FinancePaymentsTab";
import FinanceReportsTab from "./finance/FinanceReportsTab";
import {
  AddAccountModal,
  AdjustBalanceModal,
  CampaignModal,
  EditTransactionModal,
  RecordEntryModal,
  SupplierBillModal,
  VoidConfirmModal,
} from "./finance/FinanceModals";

export default function FinanceWorkspace({ currentAdminUser, showTitle = true, initialTab = "overview" }) {
  const canAccessFinance = useMemo(() => {
    if (!currentAdminUser) return true;
    const role = String(currentAdminUser.role || currentAdminUser.roleSlug || "").toLowerCase();
    if (role === "owner" || role === "super_admin") return true;
    const perms = Array.isArray(currentAdminUser.permissions) ? currentAdminUser.permissions : [];
    return perms.includes("finance:read") || perms.includes("finance");
  }, [currentAdminUser]);

  const [tab, setTab] = useState(initialTab || "overview");
  useEffect(() => {
    if (initialTab && TABS.some(([key]) => key === initialTab)) {
      setTab(initialTab);
    }
  }, [initialTab]);

  const [period, setPeriod] = useState("all");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [report, setReport] = useState(null);
  const [trend, setTrend] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [postexSyncing, setPostexSyncing] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Modals
  const [activeModal, setActiveModal] = useState(null);
  // "expense" | "income" | "transfer" | "add_account" | "supplier_bill" | "campaign" | "adjust_balance" | "edit_tx" | "void_tx" | null
  const [modalDefaultAccount, setModalDefaultAccount] = useState("");
  const [modalDefaultIncomeType, setModalDefaultIncomeType] = useState("other_income");
  const [modalDefaultExpenseType, setModalDefaultExpenseType] = useState("business_expense");
  const [selectedAccountForBalance, setSelectedAccountForBalance] = useState(null);
  const [selectedTxForEdit, setSelectedTxForEdit] = useState(null);
  const [selectedTxForVoid, setSelectedTxForVoid] = useState(null);

  // Tab filter states
  const [ledgerSearch, setLedgerSearch] = useState("");
  const [ledgerAccountFilter, setLedgerAccountFilter] = useState("all");
  const [ledgerTypeFilter, setLedgerTypeFilter] = useState("all");
  const [showVoidedLedger, setShowVoidedLedger] = useState(false);

  const [orderProfitFilter, setOrderProfitFilter] = useState("all");
  const [orderProfitSearch, setOrderProfitSearch] = useState("");

  const [paymentsSubTab, setPaymentsSubTab] = useState("orders"); // "orders" | "courier" | "bills"
  const [advanceFilter, setAdvanceFilter] = useState("advance_all");
  const [advanceSearch, setAdvanceSearch] = useState("");
  const [billFilter, setBillFilter] = useState("open");

  const query = useMemo(() => {
    const params = new URLSearchParams({ period });
    if (period === "custom") {
      params.set("from", customFrom);
      params.set("to", customTo);
    }
    return params;
  }, [period, customFrom, customTo]);

  const load = useCallback(
    async ({ withTrend = false } = {}) => {
      if (period === "custom" && (!customFrom || !customTo)) {
        setLoading(false);
        setError("");
        return;
      }
      setLoading(true);
      setError("");
      try {
        const params = new URLSearchParams(query);
        if (withTrend) params.set("trend", "1");
        const response = await apiFetch(`/api/v1/finance/overview?${params}`, { cache: "no-store" });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(
            [extractApiError(result, "Unable to load finance overview."), result.detail, result.hint].filter(Boolean).join("\n")
          );
        }
        setReport(result.report);
        if (result.trend) setTrend(result.trend);
      } catch (loadError) {
        setError(loadError.message);
      } finally {
        setLoading(false);
      }
    },
    [query, period, customFrom, customTo]
  );

  useEffect(() => {
    load({ withTrend: tab === "reports" && !trend.length });
  }, [load]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (tab === "reports" && !trend.length && report) load({ withTrend: true });
  }, [tab]); // eslint-disable-line react-hooks/exhaustive-deps

  // Quietly load 6-month trend for Overview in background
  const trendRequestedRef = useRef(false);
  const [trendLoading, setTrendLoading] = useState(false);
  useEffect(() => {
    if (tab !== "overview" || !report || trend.length || trendRequestedRef.current) return;
    trendRequestedRef.current = true;
    setTrendLoading(true);
    apiFetch("/api/v1/finance/overview?period=all&trend=1", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((res) => { if (res?.trend) setTrend(res.trend); })
      .catch(() => {})
      .finally(() => setTrendLoading(false));
  }, [tab, report, trend.length]);

  function goTo(target, options = {}) {
    if (target === "cash") {
      setLedgerAccountFilter(options.account || "all");
      setTab("cash");
    } else if (target === "verify") {
      setAdvanceFilter("needs_action");
      setPaymentsSubTab("orders");
      setTab("payments");
    } else if (target === "advances") {
      setAdvanceFilter(options.filter || "all");
      setPaymentsSubTab("orders");
      setTab("payments");
    } else if (target === "courier") {
      setPaymentsSubTab("courier");
      setTab("payments");
    } else if (target === "bills") {
      setBillFilter(options.filter || "open");
      setPaymentsSubTab("bills");
      setTab("payments");
    } else if (target === "lossOrders") {
      setOrderProfitFilter("loss");
      setTab("pnl");
    } else if (target === "pnl") {
      setOrderProfitFilter("all");
      setTab("pnl");
    } else {
      setTab(target);
    }
    if (typeof document !== "undefined") {
      document.querySelector(".fin-shell")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  function openModal(modal, { account = "", incomeType, expenseType, balanceAccount } = {}) {
    setModalDefaultAccount(account);
    setModalDefaultIncomeType(incomeType || "other_income");
    setModalDefaultExpenseType(expenseType || "business_expense");
    if (balanceAccount) setSelectedAccountForBalance(balanceAccount);
    setActiveModal(modal);
  }

  async function post(body, successMessage) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await apiFetch("/api/v1/finance/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(extractApiError(result, "Unable to complete finance action."));
      if (successMessage) setNotice(typeof successMessage === "function" ? successMessage(result) : successMessage);
      await load({ withTrend: tab === "reports" });
      setActiveModal(null);
      setSelectedTxForEdit(null);
      setSelectedTxForVoid(null);
      setSelectedAccountForBalance(null);
      return result;
    } catch (actionError) {
      setError(actionError.message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function syncPostexNow() {
    setPostexSyncing(true);
    setError("");
    setNotice("");
    try {
      const response = await apiFetch("/api/v1/finance/settlements/reconcile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sync" }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(extractApiError(result, "Courier settlement sync failed."));
      setNotice(
        result.failed?.length
          ? `Courier sync: ${result.synced || 0} orders synced (${result.failed.length} skipped).`
          : `Courier sync complete: ${result.synced || 0} orders refreshed.`
      );
      await load();
    } catch (syncError) {
      setError(syncError.message);
    } finally {
      setPostexSyncing(false);
    }
  }

  if (!canAccessFinance) {
    return (
      <div className="fin-shell">
        <div className="fin-card" style={{ textAlign: "center", padding: "48px 20px" }}>
          <h3 style={{ margin: 0, fontSize: "17px" }}>Finance Permission Required</h3>
          <p className="fin-muted" style={{ margin: "6px 0 0", fontSize: "13px" }}>
            You need the <code>finance:read</code> permission to view Finances.
          </p>
        </div>
      </div>
    );
  }

  if (loading && !report) {
    return (
      <div className="fin-shell">
        <div className="fin-card" style={{ textAlign: "center", padding: "56px 20px", display: "flex", flexDirection: "column", alignItems: "center", gap: "10px" }}>
          <Loader2 size={26} className="fin-spin" style={{ color: "#2447c5" }} />
          <b style={{ fontSize: "15px" }}>Loading Finances...</b>
          <span className="fin-muted" style={{ fontSize: "12.5px" }}>Fetching accounts, ledger, and profit statements</span>
        </div>
      </div>
    );
  }

  if (error && !report) {
    return (
      <div className="fin-shell">
        <div className="fin-card" style={{ borderLeft: "3px solid #b91c1c" }}>
          <h3 style={{ margin: 0, color: "#b91c1c" }}>Unable to Load Finances</h3>
          <p className="fin-muted" style={{ fontSize: "13px", marginTop: "8px", whiteSpace: "pre-wrap" }}>{error}</p>
          <button type="button" className="fin-btn fin-btn-primary" style={{ marginTop: "12px" }} onClick={() => load()}>
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (!report) return null;

  const { sales, postex, advances, suppliers, accounts } = report;
  const paymentScenarios = report.paymentScenarios || {
    needsVerificationCount: (advances.rows || []).filter((r) => !r.verified).length,
    needsVerificationPkr: advances.pendingPkr || 0,
    totalConfirmedRevenuePkr: sales.grossRevenuePkr || 0,
    rows: advances.rows || [],
  };

  const sortedAccounts = sortFinanceAccounts(accounts);
  const primaryBankAccount = sortedAccounts.find((a) => a.kind === "bank") || sortedAccounts[0];
  const primaryWalletAccount = sortedAccounts.find((a) => a.kind === "mobile_wallet" || a.kind === "gateway") || sortedAccounts[0];
  const unassignedCount = (report.transactions || []).filter((t) => !t.account_id && !t.voided).length;
  const paymentsBadgeCount =
    Number(paymentScenarios.needsVerificationCount || 0) + Number(suppliers.overdue?.length || 0);

  const handleBackfill = () =>
    post(
      { action: "backfill" },
      (res) => `Synced: ${res.cogs?.snapshotted || 0} order costs locked, ${res.advances?.recorded || 0} advances posted.`
    );

  return (
    <div className="fin-shell">
      {/* Minimal Header */}
      {showTitle && (
        <header className="fin-header">
          <div className="fin-headerLeft">
            <h1>Finances</h1>
            <p>{report.period?.label || "All time"} · Cashbook, P&amp;L, settlements &amp; bills</p>
          </div>
          <div className="fin-headerActions">
            <button
              type="button"
              className="fin-btn fin-btn-primary"
              onClick={() => openModal("expense")}
            >
              <Plus size={15} /> Record Entry
            </button>
            <button
              type="button"
              className="fin-iconBtn"
              onClick={() => load({ withTrend: tab === "reports" })}
              disabled={loading}
              title="Refresh data"
              aria-label="Refresh finances"
            >
              <RefreshCw size={15} className={loading ? "fin-spin" : ""} />
            </button>
          </div>
        </header>
      )}

      {/* Clean Underline Tabs + Period Selector */}
      <div className="fin-navBar">
        <div className="fin-tabs" role="tablist">
          {TABS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              className={`fin-tab ${tab === key ? "active" : ""}`}
              onClick={() => setTab(key)}
            >
              {label}
              {key === "payments" && paymentsBadgeCount > 0 && (
                <span className="fin-tabBadge">{paymentsBadgeCount}</span>
              )}
            </button>
          ))}
        </div>

        <div className="fin-periodWrap">
          <select
            className="fin-select fin-select-sm"
            value={period}
            onChange={(e) => setPeriod(e.target.value)}
            aria-label="Filter period"
          >
            {PERIODS.map(([val, label]) => (
              <option key={val} value={val}>{label}</option>
            ))}
          </select>
          {period === "custom" && (
            <>
              <input
                type="date"
                className="fin-input fin-input-sm"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
              />
              <span className="fin-muted" style={{ fontSize: "12px" }}>to</span>
              <input
                type="date"
                className="fin-input fin-input-sm"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
              />
            </>
          )}
        </div>
      </div>

      {/* Inline Feedback Banners */}
      {error && (
        <div className="fin-banner fin-banner-bad">
          <div className="fin-bannerLeft">
            <AlertCircle size={16} />
            <span>{error}</span>
          </div>
          <button type="button" className="fin-iconBtn fin-iconBtn-sm" onClick={() => setError("")} aria-label="Dismiss error">
            <X size={15} />
          </button>
        </div>
      )}

      {notice && (
        <div className="fin-banner fin-banner-good">
          <div className="fin-bannerLeft">
            <CheckCircle2 size={16} />
            <span>{notice}</span>
          </div>
          <button type="button" className="fin-iconBtn fin-iconBtn-sm" onClick={() => setNotice("")} aria-label="Dismiss notice">
            <X size={15} />
          </button>
        </div>
      )}

      {/* Active Tab Content */}
      {tab === "overview" && (
        <FinanceOverview
          report={report}
          trend={trend}
          trendLoading={trendLoading}
          paymentScenarios={paymentScenarios}
          sortedAccounts={sortedAccounts}
          unassignedCount={unassignedCount}
          postexReceiptAccountId={primaryBankAccount?.id || ""}
          busy={busy}
          onNavigate={goTo}
          onOpenModal={openModal}
          onBackfill={handleBackfill}
        />
      )}

      {tab === "cash" && (
        <FinanceCashbookTab
          report={report}
          sortedAccounts={sortedAccounts}
          unassignedCount={unassignedCount}
          ledgerSearch={ledgerSearch}
          setLedgerSearch={setLedgerSearch}
          ledgerAccountFilter={ledgerAccountFilter}
          setLedgerAccountFilter={setLedgerAccountFilter}
          ledgerTypeFilter={ledgerTypeFilter}
          setLedgerTypeFilter={setLedgerTypeFilter}
          showVoidedLedger={showVoidedLedger}
          setShowVoidedLedger={setShowVoidedLedger}
          busy={busy}
          onOpenModal={openModal}
          onEditTx={(entry) => { setSelectedTxForEdit(entry); setActiveModal("edit_tx"); }}
          onVoidTx={(entry) => { setSelectedTxForVoid(entry); setActiveModal("void_tx"); }}
          onAssignUnassigned={(transactionIds, accountId) =>
            post({ action: "assign_account", transactionIds, accountId }, "Entries assigned to account.")
          }
        />
      )}

      {tab === "pnl" && (
        <FinancePnlTab
          report={report}
          orderProfitFilter={orderProfitFilter}
          setOrderProfitFilter={setOrderProfitFilter}
          orderProfitSearch={orderProfitSearch}
          setOrderProfitSearch={setOrderProfitSearch}
          busy={busy}
          onSaveSettings={(patch) => post({ action: "save_settings", settings: patch }, "Cost & reserve settings saved.")}
        />
      )}

      {tab === "payments" && (
        <FinancePaymentsTab
          report={report}
          paymentScenarios={paymentScenarios}
          sortedAccounts={sortedAccounts}
          primaryBankAccount={primaryBankAccount}
          primaryWalletAccount={primaryWalletAccount}
          subTab={paymentsSubTab}
          setSubTab={setPaymentsSubTab}
          advanceFilter={advanceFilter}
          setAdvanceFilter={setAdvanceFilter}
          advanceSearch={advanceSearch}
          setAdvanceSearch={setAdvanceSearch}
          billFilter={billFilter}
          setBillFilter={setBillFilter}
          busy={busy}
          postexSyncing={postexSyncing}
          onSyncPostex={syncPostexNow}
          onBackfill={handleBackfill}
          onOpenModal={openModal}
          onVerifyOrderPayment={(row, isPrepaidFull, accountId) =>
            post(
              {
                action: "update_order_payment",
                orderId: row.id,
                mode: "verify",
                paymentStatus: isPrepaidFull ? "Paid" : "Payment Verified",
                accountId,
              },
              `Order ${row.orderNumber ? `#${row.orderNumber}` : ""} verified & posted to Cashbook.`
            )
          }
          onUnverifyOrderPayment={(row) =>
            post(
              { action: "update_order_payment", orderId: row.id, mode: "unverify" },
              `Order ${row.orderNumber ? `#${row.orderNumber}` : ""} payment unverified.`
            )
          }
          onPayBill={(billId, amountPkr, accountId) =>
            post({ action: "pay_supplier_bill", billId, amountPkr, accountId }, "Supplier payment recorded.")
          }
          onVoidBill={(billId) => post({ action: "void_supplier_bill", billId }, "Supplier bill voided.")}
          onEditTx={(entry) => { setSelectedTxForEdit(entry); setActiveModal("edit_tx"); }}
          onVoidTx={(entry) => { setSelectedTxForVoid(entry); setActiveModal("void_tx"); }}
        />
      )}

      {tab === "reports" && (
        <FinanceReportsTab
          report={report}
          trend={trend}
          busy={busy}
          onOpenModal={openModal}
          onSaveSettings={(patch) => post({ action: "save_settings", settings: patch }, "Profit allocation saved.")}
        />
      )}

      {/* Modals */}
      {(activeModal === "expense" || activeModal === "income" || activeModal === "transfer") && (
        <RecordEntryModal
          accounts={accounts}
          initialMode={activeModal}
          defaultAccountId={modalDefaultAccount}
          defaultIncomeType={modalDefaultIncomeType}
          defaultExpenseType={modalDefaultExpenseType}
          postexReceivablePkr={postex.receivablePkr}
          busy={busy}
          onClose={() => setActiveModal(null)}
          onSubmitTransaction={(entry, msg) => post({ action: "add_transaction", entry }, msg)}
          onSubmitTransfer={(body) => post({ action: "transfer", ...body }, "Transfer completed.")}
        />
      )}

      {activeModal === "add_account" && (
        <AddAccountModal
          busy={busy}
          onClose={() => setActiveModal(null)}
          onSubmit={(payload) => post({ action: "create_account", ...payload }, `Account "${payload.name}" created.`)}
        />
      )}

      {activeModal === "adjust_balance" && selectedAccountForBalance && (
        <AdjustBalanceModal
          account={selectedAccountForBalance}
          busy={busy}
          onClose={() => { setActiveModal(null); setSelectedAccountForBalance(null); }}
          onSubmit={(payload) => post({ action: "adjust_account_balance", ...payload }, "Account balance updated.")}
        />
      )}

      {activeModal === "edit_tx" && selectedTxForEdit && (
        <EditTransactionModal
          entry={selectedTxForEdit}
          accounts={accounts}
          busy={busy}
          onClose={() => { setActiveModal(null); setSelectedTxForEdit(null); }}
          onSubmit={(patch) => post({ action: "edit_transaction", transactionId: selectedTxForEdit.id, patch }, "Entry updated.")}
        />
      )}

      {activeModal === "void_tx" && selectedTxForVoid && (
        <VoidConfirmModal
          entry={selectedTxForVoid}
          busy={busy}
          onClose={() => { setActiveModal(null); setSelectedTxForVoid(null); }}
          onConfirm={() => post({ action: "void_transaction", transactionId: selectedTxForVoid.id, confirmation: "VOID" }, "Entry voided.")}
        />
      )}

      {activeModal === "supplier_bill" && (
        <SupplierBillModal
          accounts={accounts}
          busy={busy}
          onClose={() => setActiveModal(null)}
          onSubmit={(bill) => post({ action: "add_supplier_bill", bill }, "Supplier bill saved.")}
        />
      )}

      {activeModal === "campaign" && (
        <CampaignModal
          accounts={accounts}
          busy={busy}
          onClose={() => setActiveModal(null)}
          onSubmit={(campaign) => post({ action: "add_campaign", campaign }, "Campaign saved.")}
        />
      )}
    </div>
  );
}
