"use client";

import { useCallback, useEffect, useState } from "react";
import {
  BarChart3,
  CheckCircle2,
  Coins,
  CreditCard,
  Download,
  FileSpreadsheet,
  Globe,
  Layers,
  Percent,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Trash2,
  TrendingUp,
  Truck,
  Users,
} from "lucide-react";
import { apiFetch } from "../../lib/apiClient";
import { formatTenantMoney, getActiveCurrencyCode } from "../../lib/formatCurrency";

const REPORT_TABS = [
  { id: "salesOverTime", label: "1. Sales Over Time", icon: TrendingUp },
  { id: "orderFunnel", label: "2. Order Funnel", icon: Layers },
  { id: "codAndRtoByCity", label: "3. COD & RTO by City", icon: Globe },
  { id: "productPerformance", label: "4. SKU Performance", icon: BarChart3 },
  { id: "categoryBreakdown", label: "5. Categories", icon: Layers },
  { id: "inventoryValuation", label: "6. Inventory Valuation", icon: FileSpreadsheet },
  { id: "customerCohorts", label: "7. Customer Cohorts", icon: Users },
  { id: "courierSla", label: "8. Courier SLA", icon: Truck },
  { id: "marketingRoas", label: "9. Marketing & ROAS", icon: TrendingUp },
  { id: "returnsBreakdown", label: "10. Returns & Reasons", icon: RotateCcw },
  { id: "pnlAndTaxSummary", label: "11. P&L, Tax & Order Profit", icon: Coins },
];

function downloadCsv(filename, headers, rows) {
  const esc = (v) => {
    const s = String(v ?? "");
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const csv = [headers.map(esc).join(","), ...rows.map((r) => r.map(esc).join(","))].join("\r\n");
  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function DeltaPill({ value }) {
  if (value === null || value === undefined) return null;
  const pos = value >= 0;
  return (
    <span
      style={{
        padding: "2px 7px",
        borderRadius: "999px",
        fontSize: "11px",
        fontWeight: 700,
        background: pos ? "#dcfce7" : "#fee2e2",
        color: pos ? "#166534" : "#991b1b",
      }}
    >
      {pos ? `+${value}%` : `${value}%`} vs prior
    </span>
  );
}

export default function AnalyticsSuiteWorkspace() {
  const [topView, setTopView] = useState("reports"); // "reports" | "financial_completeness"
  const [activeReport, setActiveReport] = useState("salesOverTime");
  const [period, setPeriod] = useState("30");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [baseCurrency, setBaseCurrency] = useState(() => getActiveCurrencyCode());

  const [suiteData, setSuiteData] = useState(null);
  const [finConfig, setFinConfig] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Forms for Financial Completeness
  const [payForm, setPayForm] = useState({ orderId: "", amount: "", method: "bank_transfer", accountId: "", reference: "", notes: "" });
  const [taxForm, setTaxForm] = useState({ name: "GST / Sales Tax", code: "GST", countryCode: "PK", region: "", ratePct: "16", isInclusive: true });
  const [fxForm, setFxForm] = useState({ baseCurrency: "USD", quoteCurrency: "PKR", rate: "278.5" });

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const qs = new URLSearchParams({ period, currency: baseCurrency });
      if (period === "custom" && fromDate && toDate) {
        qs.set("from", fromDate);
        qs.set("to", toDate);
      }
      const res = await apiFetch(`/api/v1/analytics/reports?${qs.toString()}`, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || data?.error || "Unable to load 11-report analytics suite.");
      setSuiteData(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [period, fromDate, toDate, baseCurrency]);

  const loadFinanceCompleteness = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await apiFetch("/api/v1/finance/completeness", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || data?.error || "Unable to load financial completeness config.");
      setFinConfig(data);
      if (data.recentOrders?.[0] && !payForm.orderId) {
        setPayForm((p) => ({
          ...p,
          orderId: data.recentOrders[0].id,
          amount: String(data.recentOrders[0].total || ""),
          accountId: data.accounts?.[0]?.id || "",
        }));
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [payForm.orderId]);

  useEffect(() => {
    if (topView === "reports") {
      loadAnalytics();
    } else {
      loadFinanceCompleteness();
    }
  }, [topView, loadAnalytics, loadFinanceCompleteness]);

  async function handleRecordPayment(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch("/api/v1/finance/payments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderId: payForm.orderId,
          amount: Number(payForm.amount),
          method: payForm.method,
          accountId: payForm.accountId || null,
          reference: payForm.reference,
          notes: payForm.notes,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || data?.error || "Unable to record payment.");
      setNotice("Order payment captured and posted to Finance Cashbook.");
      setPayForm((p) => ({ ...p, reference: "", notes: "" }));
      await loadFinanceCompleteness();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveTaxRate(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch("/api/v1/finance/tax-rates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: taxForm.name,
          code: taxForm.code,
          countryCode: taxForm.countryCode,
          region: taxForm.region,
          ratePct: Number(taxForm.ratePct),
          isInclusive: taxForm.isInclusive,
          isActive: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || data?.error || "Unable to save tax rate.");
      setNotice(`Tax rule "${taxForm.name} (${taxForm.ratePct}%)" saved.`);
      await loadFinanceCompleteness();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteTaxRate(id) {
    setBusy(true);
    try {
      await apiFetch(`/api/v1/finance/tax-rates/${id}`, { method: "DELETE" });
      await loadFinanceCompleteness();
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveFxRate(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch("/api/v1/finance/fx-rates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseCurrency: fxForm.baseCurrency,
          quoteCurrency: fxForm.quoteCurrency,
          rate: Number(fxForm.rate),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || data?.error || "Unable to save FX rate.");
      setNotice(`FX rate 1 ${fxForm.baseCurrency} = ${fxForm.rate} ${fxForm.quoteCurrency} saved.`);
      await loadFinanceCompleteness();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleReconcileBatch(batch) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch(`/api/v1/finance/reconcile-batch/${batch.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accountId: finConfig?.accounts?.[0]?.id || null,
          receivedAmount: batch.expectedBank,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || data?.error || "Reconciliation failed.");
      setNotice(`Settlement batch ${batch.batchNumber} reconciled and linked to bank ledger.`);
      await loadFinanceCompleteness();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const cur = suiteData?.currencyCode || baseCurrency || "USD";
  const r = suiteData?.reports || {};

  function exportActiveReportCsv() {
    if (!r) return;
    if (activeReport === "salesOverTime") {
      downloadCsv(
        "report-1-sales-over-time.csv",
        ["Date", "Orders", "Gross Sales", "Delivered Revenue", "Refunds", "Net Revenue"],
        (r.salesOverTime?.series || []).map((d) => [d.date, d.orders, d.grossSales, d.deliveredRevenue, d.refunds, d.netRevenue]),
      );
    } else if (activeReport === "codAndRtoByCity") {
      downloadCsv(
        "report-3-cod-rto-by-city.csv",
        ["City", "Total Orders", "COD Orders", "Prepaid Orders", "Delivered", "RTO Count", "RTO %", "Revenue"],
        (r.codAndRtoByCity || []).map((c) => [c.city, c.totalOrders, c.codOrders, c.prepaidOrders, c.delivered, c.rtoCount, c.rtoRatePct, c.revenue]),
      );
    } else if (activeReport === "productPerformance") {
      downloadCsv(
        "report-4-sku-performance.csv",
        ["Product", "SKU", "Category", "Units Sold", "Revenue", "COGS", "Gross Profit", "Margin %", "Return %"],
        (r.productPerformance || []).map((p) => [p.title, p.sku, p.category, p.unitsSold, p.revenue, p.cogs, p.grossProfit, p.marginPct, p.returnRatePct]),
      );
    } else if (activeReport === "pnlAndTaxSummary") {
      downloadCsv(
        "report-11-order-profitability.csv",
        ["Order #", "Date", "Customer", "Status", "Revenue", "COGS", "Courier Fee", "Est. Tax", "Net Profit", "Margin %"],
        (r.pnlAndTaxSummary?.orderProfitability || []).map((o) => [o.orderNumber, o.date, o.customer, o.status, o.revenue, o.cogs, o.courierFee, o.estimatedTax, o.netProfit, o.marginPct]),
      );
    } else {
      downloadCsv(
        `analytics-${activeReport}.csv`,
        ["Report", "Currency", "Generated At"],
        [[activeReport, cur, new Date().toISOString()]],
      );
    }
  }

  return (
    <div style={{ display: "grid", gap: "18px" }}>
      {/* Header */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "12px" }}>
        <div>
          <h1 style={{ margin: 0, fontSize: "22px", fontWeight: 700, color: "#0f172a" }}>
            11-Report Analytics Suite &amp; Multi-Currency Finance
          </h1>
          <p style={{ margin: "2px 0 0", fontSize: "13px", color: "#64748b" }}>
            Consolidated multi-currency reporting, SKU &amp; order-level profitability, tax/FX engines, and COD settlement reconciliation
          </p>
        </div>

        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
          <button
            type="button"
            onClick={() => setTopView("reports")}
            style={{
              padding: "7px 14px",
              borderRadius: "8px",
              fontWeight: 700,
              fontSize: "13px",
              border: topView === "reports" ? "1px solid #4f46e5" : "1px solid #e2e8f0",
              background: topView === "reports" ? "#eef2ff" : "#fff",
              color: topView === "reports" ? "#3730a3" : "#334155",
              cursor: "pointer",
            }}
          >
            <BarChart3 size={14} style={{ display: "inline", marginRight: "5px", verticalAlign: "middle" }} />
            11 Analytics Reports
          </button>
          <button
            type="button"
            onClick={() => setTopView("financial_completeness")}
            style={{
              padding: "7px 14px",
              borderRadius: "8px",
              fontWeight: 700,
              fontSize: "13px",
              border: topView === "financial_completeness" ? "1px solid #4f46e5" : "1px solid #e2e8f0",
              background: topView === "financial_completeness" ? "#eef2ff" : "#fff",
              color: topView === "financial_completeness" ? "#3730a3" : "#334155",
              cursor: "pointer",
            }}
          >
            <CreditCard size={14} style={{ display: "inline", marginRight: "5px", verticalAlign: "middle" }} />
            Payments, Tax, FX &amp; Reconciliation
          </button>
        </div>
      </div>

      {error && <div className="adminErrorBanner">{error}</div>}
      {notice && (
        <div style={{ background: "#f0fdf4", border: "1px solid #bbf7d0", color: "#166534", padding: "10px 14px", borderRadius: "8px", fontSize: "13px", fontWeight: 600 }}>
          {notice}
        </div>
      )}

      {/* ================================================================= */}
      {/* VIEW 1: 11-REPORT ANALYTICS SUITE                                 */}
      {/* ================================================================= */}
      {topView === "reports" && (
        <>
          {/* Period & Consolidated Currency Controls */}
          <section className="adminCard" style={{ padding: "14px 16px", display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
            <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
              {[
                { id: "today", label: "Today" },
                { id: "7", label: "7 Days" },
                { id: "30", label: "30 Days" },
                { id: "90", label: "90 Days" },
                { id: "all", label: "All Time" },
                { id: "custom", label: "Custom" },
              ].map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPeriod(p.id)}
                  style={{
                    padding: "5px 11px",
                    borderRadius: "999px",
                    fontSize: "12px",
                    fontWeight: 600,
                    border: period === p.id ? "1px solid #0f172a" : "1px solid #e2e8f0",
                    background: period === p.id ? "#0f172a" : "#f8fafc",
                    color: period === p.id ? "#fff" : "#334155",
                    cursor: "pointer",
                  }}
                >
                  {p.label}
                </button>
              ))}
              {period === "custom" && (
                <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                  <input type="date" className="shopifyInput" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
                  <span>to</span>
                  <input type="date" className="shopifyInput" value={toDate} onChange={(e) => setToDate(e.target.value)} />
                </div>
              )}
            </div>

            <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
              <label style={{ fontSize: "12px", fontWeight: 600, color: "#475569", display: "flex", alignItems: "center", gap: "5px" }}>
                Reporting Currency:
                <select className="shopifyInput" style={{ width: "95px" }} value={baseCurrency} onChange={(e) => setBaseCurrency(e.target.value)}>
                  {["USD", "PKR", "AED", "SAR", "GBP", "EUR", "CAD", "AUD", "INR"].map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </label>
              <button type="button" className="shopifyRowBtn" onClick={exportActiveReportCsv}>
                <Download size={13} /> Export CSV
              </button>
              <button type="button" className="shopifyRowBtn" onClick={() => window.print()}>
                <Printer size={13} /> Print
              </button>
              <button type="button" className="shopifyRowBtn" onClick={loadAnalytics} disabled={loading}>
                <RefreshCw size={13} />
              </button>
            </div>
          </section>

          {/* 11 Report Selector Pills */}
          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
            {REPORT_TABS.map((t) => {
              const Icon = t.icon;
              const active = activeReport === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveReport(t.id)}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "5px",
                    padding: "7px 12px",
                    borderRadius: "8px",
                    fontSize: "12.5px",
                    fontWeight: active ? 700 : 600,
                    border: active ? "1px solid #4f46e5" : "1px solid #e2e8f0",
                    background: active ? "#eef2ff" : "#fff",
                    color: active ? "#3730a3" : "#475569",
                    cursor: "pointer",
                  }}
                >
                  <Icon size={13} /> {t.label}
                </button>
              );
            })}
          </div>

          {loading || !suiteData ? (
            <div className="adminCard" style={{ padding: "36px", textAlign: "center", color: "#64748b" }}>
              Computing 11 verified reports across store ledgers...
            </div>
          ) : (
            <section className="adminCard" style={{ padding: "18px", display: "grid", gap: "16px" }}>
              {/* REPORT 1: SALES OVER TIME */}
              {activeReport === "salesOverTime" && r.salesOverTime && (
                <>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: "12px" }}>
                    <div className="adminCard" style={{ padding: "14px" }}>
                      <div style={{ fontSize: "12px", color: "#64748b" }}>Gross Placed Sales</div>
                      <div style={{ fontSize: "22px", fontWeight: 800, margin: "4px 0" }}>{formatTenantMoney(r.salesOverTime.grossSales, cur)}</div>
                      <DeltaPill value={r.salesOverTime.grossSalesChangePct} />
                    </div>
                    <div className="adminCard" style={{ padding: "14px" }}>
                      <div style={{ fontSize: "12px", color: "#64748b" }}>Delivered Revenue</div>
                      <div style={{ fontSize: "22px", fontWeight: 800, margin: "4px 0", color: "#15803d" }}>{formatTenantMoney(r.salesOverTime.deliveredRevenue, cur)}</div>
                      <DeltaPill value={r.salesOverTime.deliveredChangePct} />
                    </div>
                    <div className="adminCard" style={{ padding: "14px" }}>
                      <div style={{ fontSize: "12px", color: "#64748b" }}>Refunds Issued</div>
                      <div style={{ fontSize: "22px", fontWeight: 800, margin: "4px 0", color: "#b91c1c" }}>{formatTenantMoney(r.salesOverTime.refunds, cur)}</div>
                    </div>
                    <div className="adminCard" style={{ padding: "14px" }}>
                      <div style={{ fontSize: "12px", color: "#64748b" }}>Net Recognized Revenue</div>
                      <div style={{ fontSize: "22px", fontWeight: 800, margin: "4px 0" }}>{formatTenantMoney(r.salesOverTime.netRevenue, cur)}</div>
                      <DeltaPill value={r.salesOverTime.ordersChangePct} />
                    </div>
                  </div>
                  <div className="adminTableWrap">
                    <table className="adminTable">
                      <thead>
                        <tr><th>Date</th><th>Orders</th><th>Gross Sales</th><th>Delivered Revenue</th><th>Refunds</th><th>Net Revenue</th></tr>
                      </thead>
                      <tbody>
                        {(r.salesOverTime.series || []).map((d) => (
                          <tr key={d.date}>
                            <td><b>{d.date}</b></td>
                            <td>{d.orders}</td>
                            <td>{formatTenantMoney(d.grossSales, cur)}</td>
                            <td>{formatTenantMoney(d.deliveredRevenue, cur)}</td>
                            <td>{formatTenantMoney(d.refunds, cur)}</td>
                            <td><b>{formatTenantMoney(d.netRevenue, cur)}</b></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}

              {/* REPORT 2: ORDER FUNNEL */}
              {activeReport === "orderFunnel" && r.orderFunnel && (
                <div style={{ display: "grid", gap: "10px" }}>
                  <h3 style={{ margin: 0, fontSize: "16px" }}>Order Lifecycle &amp; Fulfillment Conversion Funnel</h3>
                  {(r.orderFunnel.stages || []).map((st) => (
                    <div key={st.stage} style={{ padding: "12px 14px", border: "1px solid #e2e8f0", borderRadius: "8px", display: "grid", gap: "6px" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700, fontSize: "13.5px" }}>
                        <span>{st.stage}</span>
                        <span>{st.count} orders ({st.conversionPct}%)</span>
                      </div>
                      <div style={{ height: "8px", background: "#f1f5f9", borderRadius: "999px", overflow: "hidden" }}>
                        <div style={{ width: `${Math.min(100, st.conversionPct)}%`, height: "100%", background: "#4f46e5" }} />
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* REPORT 3: COD & RTO BY CITY */}
              {activeReport === "codAndRtoByCity" && (
                <div className="adminTableWrap">
                  <table className="adminTable">
                    <thead>
                      <tr><th>City</th><th>Total Orders</th><th>COD Orders</th><th>Prepaid</th><th>Delivered</th><th>RTO / Returned</th><th>RTO Rate %</th><th>Total Volume</th></tr>
                    </thead>
                    <tbody>
                      {(r.codAndRtoByCity || []).map((c) => (
                        <tr key={c.city}>
                          <td><b>{c.city}</b></td>
                          <td>{c.totalOrders}</td>
                          <td>{c.codOrders}</td>
                          <td>{c.prepaidOrders}</td>
                          <td style={{ color: "#15803d", fontWeight: 700 }}>{c.delivered}</td>
                          <td style={{ color: c.rtoCount > 0 ? "#b91c1c" : "#64748b", fontWeight: 700 }}>{c.rtoCount}</td>
                          <td><b>{c.rtoRatePct}%</b></td>
                          <td>{formatTenantMoney(c.revenue, cur)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* REPORT 4: PRODUCT & SKU PERFORMANCE */}
              {activeReport === "productPerformance" && (
                <div className="adminTableWrap">
                  <table className="adminTable">
                    <thead>
                      <tr><th>Product / Title</th><th>SKU</th><th>Category</th><th>Units Sold</th><th>Revenue</th><th>COGS</th><th>Gross Profit</th><th>Margin %</th><th>Return Rate</th></tr>
                    </thead>
                    <tbody>
                      {(r.productPerformance || []).map((p) => (
                        <tr key={p.key}>
                          <td><b>{p.title}</b></td>
                          <td><code>{p.sku}</code></td>
                          <td>{p.category}</td>
                          <td><b>{p.unitsSold}</b></td>
                          <td>{formatTenantMoney(p.revenue, cur)}</td>
                          <td>{formatTenantMoney(p.cogs, cur)}</td>
                          <td style={{ color: p.grossProfit >= 0 ? "#15803d" : "#b91c1c", fontWeight: 700 }}>{formatTenantMoney(p.grossProfit, cur)}</td>
                          <td><b>{p.marginPct}%</b></td>
                          <td>{p.returnRatePct}% ({p.returnedUnits})</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* REPORT 5: CATEGORY BREAKDOWN */}
              {activeReport === "categoryBreakdown" && (
                <div className="adminTableWrap">
                  <table className="adminTable">
                    <thead>
                      <tr><th>Category</th><th>Units Sold</th><th>Revenue</th><th>COGS</th><th>Gross Profit</th><th>Revenue Share %</th></tr>
                    </thead>
                    <tbody>
                      {(r.categoryBreakdown || []).map((c) => (
                        <tr key={c.category}>
                          <td><b>{c.category}</b></td>
                          <td>{c.unitsSold}</td>
                          <td>{formatTenantMoney(c.revenue, cur)}</td>
                          <td>{formatTenantMoney(c.cogs, cur)}</td>
                          <td><b>{formatTenantMoney(c.grossProfit, cur)}</b></td>
                          <td>{c.sharePct}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* REPORT 6: INVENTORY VALUATION */}
              {activeReport === "inventoryValuation" && r.inventoryValuation && (
                <>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(175px, 1fr))", gap: "12px" }}>
                    <div className="adminCard" style={{ padding: "14px" }}>
                      <div style={{ fontSize: "12px", color: "#64748b" }}>On-Hand / Available</div>
                      <div style={{ fontSize: "20px", fontWeight: 800 }}>{r.inventoryValuation.onHandUnits} / {r.inventoryValuation.availableUnits}</div>
                    </div>
                    <div className="adminCard" style={{ padding: "14px" }}>
                      <div style={{ fontSize: "12px", color: "#64748b" }}>Cost Valuation (COGS)</div>
                      <div style={{ fontSize: "20px", fontWeight: 800 }}>{formatTenantMoney(r.inventoryValuation.costValuation, cur)}</div>
                    </div>
                    <div className="adminCard" style={{ padding: "14px" }}>
                      <div style={{ fontSize: "12px", color: "#64748b" }}>Retail Valuation</div>
                      <div style={{ fontSize: "20px", fontWeight: 800 }}>{formatTenantMoney(r.inventoryValuation.retailValuation, cur)}</div>
                    </div>
                    <div className="adminCard" style={{ padding: "14px" }}>
                      <div style={{ fontSize: "12px", color: "#64748b" }}>Projected Gross Profit</div>
                      <div style={{ fontSize: "20px", fontWeight: 800, color: "#15803d" }}>{formatTenantMoney(r.inventoryValuation.projectedProfit, cur)}</div>
                    </div>
                  </div>
                  <div className="adminTableWrap">
                    <table className="adminTable">
                      <thead>
                        <tr><th>SKU</th><th>Product Variant</th><th>On Hand</th><th>Reserved</th><th>Available</th><th>Cost Val</th><th>Retail Val</th><th>Health / Aging</th></tr>
                      </thead>
                      <tbody>
                        {(r.inventoryValuation.items || []).map((it) => (
                          <tr key={it.variantId}>
                            <td><code>{it.sku}</code></td>
                            <td><b>{it.title}</b></td>
                            <td>{it.onHand}</td>
                            <td>{it.reserved}</td>
                            <td><b>{it.available}</b></td>
                            <td>{formatTenantMoney(it.costValuation, cur)}</td>
                            <td>{formatTenantMoney(it.retailValuation, cur)}</td>
                            <td>
                              <span className={`statusBadge ${it.status === "Healthy" ? "activeStatus" : "cancelled"}`}>{it.status}</span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}

              {/* REPORT 7: CUSTOMER COHORTS */}
              {activeReport === "customerCohorts" && r.customerCohorts && (
                <>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(175px, 1fr))", gap: "12px" }}>
                    <div className="adminCard" style={{ padding: "14px" }}><div style={{ fontSize: "12px", color: "#64748b" }}>Total Buyers</div><div style={{ fontSize: "20px", fontWeight: 800 }}>{r.customerCohorts.totalCustomers}</div></div>
                    <div className="adminCard" style={{ padding: "14px" }}><div style={{ fontSize: "12px", color: "#64748b" }}>Repeat Purchase Rate</div><div style={{ fontSize: "20px", fontWeight: 800, color: "#15803d" }}>{r.customerCohorts.repeatRatePct}%</div></div>
                    <div className="adminCard" style={{ padding: "14px" }}><div style={{ fontSize: "12px", color: "#64748b" }}>VIP Buyers</div><div style={{ fontSize: "20px", fontWeight: 800 }}>{r.customerCohorts.vipCount}</div></div>
                    <div className="adminCard" style={{ padding: "14px" }}><div style={{ fontSize: "12px", color: "#64748b" }}>At-Risk COD Buyers</div><div style={{ fontSize: "20px", fontWeight: 800, color: "#b91c1c" }}>{r.customerCohorts.atRiskCount}</div></div>
                  </div>
                  <div className="adminTableWrap">
                    <table className="adminTable">
                      <thead>
                        <tr><th>Top Customer</th><th>City</th><th>Orders</th><th>COD Reliability</th><th>Lifetime Value</th><th>Segments</th></tr>
                      </thead>
                      <tbody>
                        {(r.customerCohorts.topCustomers || []).map((c) => (
                          <tr key={c.id}>
                            <td><b>{c.fullName}</b><div style={{ fontSize: "11px", color: "#64748b" }}>{c.phone}</div></td>
                            <td>{c.city || "—"}</td>
                            <td><b>{c.ordersCount}</b></td>
                            <td>{c.codReliabilityPct}%</td>
                            <td><b>{formatTenantMoney(c.lifetimeValue, cur)}</b></td>
                            <td>{(c.segments || []).join(", ")}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}

              {/* REPORT 8: COURIER SLA */}
              {activeReport === "courierSla" && (
                <div className="adminTableWrap">
                  <table className="adminTable">
                    <thead>
                      <tr><th>Carrier</th><th>Shipments</th><th>Delivered</th><th>In Transit</th><th>RTO / Failed</th><th>Delayed &gt;5d</th><th>Delivery Success %</th><th>COD Volume</th></tr>
                    </thead>
                    <tbody>
                      {(r.courierSla || []).map((c) => (
                        <tr key={c.carrier}>
                          <td><b>{c.carrier}</b></td>
                          <td>{c.shipments}</td>
                          <td style={{ color: "#15803d", fontWeight: 700 }}>{c.delivered}</td>
                          <td>{c.inTransit}</td>
                          <td style={{ color: "#b91c1c", fontWeight: 700 }}>{c.rtoOrFailed}</td>
                          <td>{c.delayedCount}</td>
                          <td><b>{c.deliverySuccessPct}%</b></td>
                          <td>{formatTenantMoney(c.codVolume, cur)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* REPORT 9: MARKETING & ROAS */}
              {activeReport === "marketingRoas" && r.marketingRoas && (
                <>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(175px, 1fr))", gap: "12px" }}>
                    <div className="adminCard" style={{ padding: "14px" }}><div style={{ fontSize: "12px", color: "#64748b" }}>Ad Spend</div><div style={{ fontSize: "20px", fontWeight: 800 }}>{formatTenantMoney(r.marketingRoas.totalSpend, cur)}</div></div>
                    <div className="adminCard" style={{ padding: "14px" }}><div style={{ fontSize: "12px", color: "#64748b" }}>Attributed Revenue</div><div style={{ fontSize: "20px", fontWeight: 800 }}>{formatTenantMoney(r.marketingRoas.attributedRevenue, cur)}</div></div>
                    <div className="adminCard" style={{ padding: "14px" }}><div style={{ fontSize: "12px", color: "#64748b" }}>Campaign ROAS</div><div style={{ fontSize: "20px", fontWeight: 800, color: "#15803d" }}>{r.marketingRoas.campaignRoas}x</div></div>
                    <div className="adminCard" style={{ padding: "14px" }}><div style={{ fontSize: "12px", color: "#64748b" }}>Blended Store ROAS</div><div style={{ fontSize: "20px", fontWeight: 800 }}>{r.marketingRoas.blendedRoas}x</div></div>
                  </div>
                  <div className="adminTableWrap">
                    <table className="adminTable">
                      <thead>
                        <tr><th>Campaign</th><th>Platform</th><th>Date</th><th>Spend</th><th>Attributed Sales</th><th>New Buyers</th><th>ROAS</th><th>CPA</th></tr>
                      </thead>
                      <tbody>
                        {(r.marketingRoas.campaigns || []).map((c) => (
                          <tr key={c.id}>
                            <td><b>{c.name}</b></td>
                            <td>{c.platform}</td>
                            <td>{c.occurredOn}</td>
                            <td>{formatTenantMoney(c.spend, cur)}</td>
                            <td>{formatTenantMoney(c.attributedRevenue, cur)}</td>
                            <td>{c.newCustomers}</td>
                            <td><b>{c.roas}x</b></td>
                            <td>{formatTenantMoney(c.cpa, cur)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}

              {/* REPORT 10: RETURNS & REASONS */}
              {activeReport === "returnsBreakdown" && r.returnsBreakdown && (
                <>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(175px, 1fr))", gap: "12px" }}>
                    <div className="adminCard" style={{ padding: "14px" }}><div style={{ fontSize: "12px", color: "#64748b" }}>Total RMAs</div><div style={{ fontSize: "20px", fontWeight: 800 }}>{r.returnsBreakdown.totalReturns} ({r.returnsBreakdown.returnRatePct}%)</div></div>
                    <div className="adminCard" style={{ padding: "14px" }}><div style={{ fontSize: "12px", color: "#64748b" }}>Total Refunded</div><div style={{ fontSize: "20px", fontWeight: 800, color: "#b91c1c" }}>{formatTenantMoney(r.returnsBreakdown.totalRefunded, cur)}</div></div>
                    <div className="adminCard" style={{ padding: "14px" }}><div style={{ fontSize: "12px", color: "#64748b" }}>Restocked Units</div><div style={{ fontSize: "20px", fontWeight: 800, color: "#15803d" }}>{r.returnsBreakdown.restockedUnits}</div></div>
                    <div className="adminCard" style={{ padding: "14px" }}><div style={{ fontSize: "12px", color: "#64748b" }}>Damaged QC Units</div><div style={{ fontSize: "20px", fontWeight: 800 }}>{r.returnsBreakdown.damagedUnits}</div></div>
                  </div>
                  <div className="adminTableWrap">
                    <table className="adminTable">
                      <thead><tr><th>Return Reason</th><th>Occurrences</th></tr></thead>
                      <tbody>
                        {(r.returnsBreakdown.topReasons || []).map((tr) => (
                          <tr key={tr.reason}><td><b>{tr.reason}</b></td><td>{tr.count}</td></tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}

              {/* REPORT 11: ACCRUAL P&L, TAX SUMMARY & ORDER-LEVEL PROFITABILITY */}
              {activeReport === "pnlAndTaxSummary" && r.pnlAndTaxSummary && (
                <div style={{ display: "grid", gap: "16px" }}>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "12px" }}>
                    <div className="adminCard" style={{ padding: "14px" }}>
                      <div style={{ fontSize: "12px", color: "#64748b" }}>Net Recognized Revenue</div>
                      <div style={{ fontSize: "22px", fontWeight: 800 }}>{formatTenantMoney(r.pnlAndTaxSummary.netRevenue, cur)}</div>
                      <small style={{ color: "#64748b" }}>After refunds ({formatTenantMoney(r.pnlAndTaxSummary.refunds, cur)})</small>
                    </div>
                    <div className="adminCard" style={{ padding: "14px" }}>
                      <div style={{ fontSize: "12px", color: "#64748b" }}>Gross Profit ({r.pnlAndTaxSummary.grossMarginPct}%)</div>
                      <div style={{ fontSize: "22px", fontWeight: 800, color: "#15803d" }}>{formatTenantMoney(r.pnlAndTaxSummary.grossProfit, cur)}</div>
                      <small style={{ color: "#64748b" }}>COGS: {formatTenantMoney(r.pnlAndTaxSummary.cogs, cur)}</small>
                    </div>
                    <div className="adminCard" style={{ padding: "14px" }}>
                      <div style={{ fontSize: "12px", color: "#64748b" }}>Estimated Tax Liability</div>
                      <div style={{ fontSize: "22px", fontWeight: 800 }}>{formatTenantMoney(r.pnlAndTaxSummary.estimatedTax, cur)}</div>
                      <small style={{ color: "#64748b" }}>{r.pnlAndTaxSummary.activeTaxLabel}</small>
                    </div>
                    <div className="adminCard" style={{ padding: "14px" }}>
                      <div style={{ fontSize: "12px", color: "#64748b" }}>Net Operating Profit ({r.pnlAndTaxSummary.netMarginPct}%)</div>
                      <div style={{ fontSize: "22px", fontWeight: 800, color: r.pnlAndTaxSummary.netOperatingProfit >= 0 ? "#15803d" : "#b91c1c" }}>
                        {formatTenantMoney(r.pnlAndTaxSummary.netOperatingProfit, cur)}
                      </div>
                      <small style={{ color: "#64748b" }}>After Courier, Ads &amp; OpEx</small>
                    </div>
                  </div>

                  <h4 style={{ margin: "4px 0 0", fontSize: "15px" }}>Order-Level Profitability &amp; Tax Breakdown</h4>
                  <div className="adminTableWrap">
                    <table className="adminTable">
                      <thead>
                        <tr><th>Order #</th><th>Date</th><th>Customer</th><th>Status</th><th>Revenue</th><th>COGS</th><th>Courier Fee</th><th>Est. Tax</th><th>Net Profit</th><th>Margin %</th></tr>
                      </thead>
                      <tbody>
                        {(r.pnlAndTaxSummary.orderProfitability || []).map((o) => (
                          <tr key={o.orderId}>
                            <td><b>#{o.orderNumber}</b></td>
                            <td>{o.date}</td>
                            <td>{o.customer}</td>
                            <td><span className="statusBadge">{o.status}</span></td>
                            <td>{formatTenantMoney(o.revenue, cur)}</td>
                            <td>{formatTenantMoney(o.cogs, cur)}</td>
                            <td>{formatTenantMoney(o.courierFee, cur)}</td>
                            <td>{formatTenantMoney(o.estimatedTax, cur)}</td>
                            <td style={{ fontWeight: 700, color: o.netProfit >= 0 ? "#15803d" : "#b91c1c" }}>
                              {formatTenantMoney(o.netProfit, cur)}
                            </td>
                            <td><b>{o.marginPct}%</b></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </section>
          )}
        </>
      )}

      {/* ================================================================= */}
      {/* VIEW 2: PAYMENTS, TAX RATES, FX & SETTLEMENT RECONCILIATION        */}
      {/* ================================================================= */}
      {topView === "financial_completeness" && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(380px, 1fr))", gap: "16px", alignItems: "start" }}>
          {/* 1. Record Order Payment */}
          <section className="adminCard" style={{ padding: "18px", display: "grid", gap: "12px" }}>
            <h3 style={{ margin: 0, fontSize: "16px", display: "flex", alignItems: "center", gap: "6px" }}>
              <CreditCard size={16} /> Order Payments Ledger (`payments`)
            </h3>
            <form onSubmit={handleRecordPayment} style={{ display: "grid", gap: "10px" }}>
              <label className="shopifyFieldLabel">Order
                <select
                  className="shopifyInput"
                  required
                  value={payForm.orderId}
                  onChange={(e) => {
                    const ord = finConfig?.recentOrders?.find((o) => o.id === e.target.value);
                    setPayForm((p) => ({ ...p, orderId: e.target.value, amount: ord ? String(ord.total) : p.amount }));
                  }}
                >
                  {(finConfig?.recentOrders || []).map((o) => (
                    <option key={o.id} value={o.id}>
                      #{o.orderNumber} — {o.customer} ({formatTenantMoney(o.total, o.currencyCode)} · {o.paymentStatus})
                    </option>
                  ))}
                </select>
              </label>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                <label className="shopifyFieldLabel">Amount *
                  <input className="shopifyInput" type="number" step="0.01" min="0.01" required value={payForm.amount} onChange={(e) => setPayForm((p) => ({ ...p, amount: e.target.value }))} />
                </label>
                <label className="shopifyFieldLabel">Method
                  <select className="shopifyInput" value={payForm.method} onChange={(e) => setPayForm((p) => ({ ...p, method: e.target.value }))}>
                    <option value="bank_transfer">Bank Transfer</option>
                    <option value="cod">COD Remittance</option>
                    <option value="card">Card / Gateway</option>
                    <option value="wallet">Mobile Wallet</option>
                    <option value="cash">Cash</option>
                  </select>
                </label>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                <label className="shopifyFieldLabel">Deposit Account
                  <select className="shopifyInput" value={payForm.accountId} onChange={(e) => setPayForm((p) => ({ ...p, accountId: e.target.value }))}>
                    {(finConfig?.accounts || []).map((a) => (
                      <option key={a.id} value={a.id}>{a.name} ({a.currencyCode})</option>
                    ))}
                  </select>
                </label>
                <label className="shopifyFieldLabel">Transaction Ref
                  <input className="shopifyInput" placeholder="Bank / Receipt #" value={payForm.reference} onChange={(e) => setPayForm((p) => ({ ...p, reference: e.target.value }))} />
                </label>
              </div>
              <button type="submit" className="shopifyBtnPrimary" disabled={busy}>
                <Plus size={13} /> Capture Payment &amp; Post to Cashbook
              </button>
            </form>

            {(finConfig?.payments || []).length > 0 && (
              <div className="adminTableWrap" style={{ maxHeight: "220px", overflowY: "auto" }}>
                <table className="adminTable">
                  <thead><tr><th>Order</th><th>Method</th><th>Amount</th><th>Date</th></tr></thead>
                  <tbody>
                    {finConfig.payments.map((p) => (
                      <tr key={p.id}>
                        <td><b>#{p.orderNumber}</b></td>
                        <td>{p.method}</td>
                        <td><b>{formatTenantMoney(p.amount, p.currencyCode)}</b></td>
                        <td>{new Date(p.paidAt).toLocaleDateString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* 2. Tax Rates & Multi-Currency FX Rates */}
          <section className="adminCard" style={{ padding: "18px", display: "grid", gap: "14px" }}>
            <h3 style={{ margin: 0, fontSize: "16px", display: "flex", alignItems: "center", gap: "6px" }}>
              <Percent size={16} /> Tax Rules (`tax_rates`) &amp; FX Exchange Rates (`fx_rates`)
            </h3>

            <form onSubmit={handleSaveTaxRate} style={{ display: "grid", gap: "8px", background: "#f8fafc", padding: "12px", borderRadius: "8px", border: "1px solid #e2e8f0" }}>
              <div style={{ fontWeight: 700, fontSize: "13px" }}>Add Tax Rule</div>
              <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr", gap: "8px" }}>
                <input className="shopifyInput" required placeholder="Tax Name (e.g. GST)" value={taxForm.name} onChange={(e) => setTaxForm((p) => ({ ...p, name: e.target.value }))} />
                <input className="shopifyInput" required placeholder="Code" value={taxForm.code} onChange={(e) => setTaxForm((p) => ({ ...p, code: e.target.value }))} />
                <input className="shopifyInput" type="number" step="0.01" required placeholder="Rate %" value={taxForm.ratePct} onChange={(e) => setTaxForm((p) => ({ ...p, ratePct: e.target.value }))} />
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <label style={{ fontSize: "12.5px", display: "flex", gap: "6px", alignItems: "center" }}>
                  <input type="checkbox" checked={taxForm.isInclusive} onChange={(e) => setTaxForm((p) => ({ ...p, isInclusive: e.target.checked }))} /> Tax Inclusive in Product Prices
                </label>
                <button type="submit" className="shopifyBtnPrimary" disabled={busy}>Save Tax Rule</button>
              </div>
            </form>

            {(finConfig?.taxRates || []).map((t) => (
              <div key={t.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "8px 10px", border: "1px solid #e2e8f0", borderRadius: "6px", fontSize: "13px" }}>
                <div><b>{t.name} ({t.code})</b> — {t.ratePct}% ({t.isInclusive ? "Inclusive" : "Exclusive"})</div>
                <button type="button" className="shopifyRowBtn danger" onClick={() => handleDeleteTaxRate(t.id)}><Trash2 size={12} /></button>
              </div>
            ))}

            <form onSubmit={handleSaveFxRate} style={{ display: "grid", gap: "8px", background: "#f8fafc", padding: "12px", borderRadius: "8px", border: "1px solid #e2e8f0", marginTop: "6px" }}>
              <div style={{ fontWeight: 700, fontSize: "13px" }}>Multi-Currency FX Override</div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1.5fr auto", gap: "8px", alignItems: "center" }}>
                <select className="shopifyInput" value={fxForm.baseCurrency} onChange={(e) => setFxForm((p) => ({ ...p, baseCurrency: e.target.value }))}>
                  {["USD", "EUR", "GBP", "AED", "SAR", "PKR"].map((c) => <option key={c} value={c}>1 {c}</option>)}
                </select>
                <select className="shopifyInput" value={fxForm.quoteCurrency} onChange={(e) => setFxForm((p) => ({ ...p, quoteCurrency: e.target.value }))}>
                  {["PKR", "USD", "AED", "SAR", "EUR", "GBP", "INR"].map((c) => <option key={c} value={c}>to {c}</option>)}
                </select>
                <input className="shopifyInput" type="number" step="0.0001" required value={fxForm.rate} onChange={(e) => setFxForm((p) => ({ ...p, rate: e.target.value }))} />
                <button type="submit" className="shopifyBtnPrimary" disabled={busy}>Set FX</button>
              </div>
            </form>

            {(finConfig?.fxRates || []).map((f) => (
              <div key={f.id} style={{ fontSize: "12.5px", color: "#334155", padding: "6px 10px", background: "#eef2ff", borderRadius: "6px" }}>
                Custom FX: <b>1 {f.baseCurrency} = {f.rate} {f.quoteCurrency}</b>
              </div>
            ))}
          </section>

          {/* 3. COD Settlement Batch Bank Reconciliation */}
          <section className="adminCard" style={{ padding: "18px", display: "grid", gap: "12px" }}>
            <h3 style={{ margin: 0, fontSize: "16px", display: "flex", alignItems: "center", gap: "6px" }}>
              <CheckCircle2 size={16} /> Courier COD Settlement Bank Reconciliation
            </h3>
            <p style={{ margin: 0, fontSize: "12.5px", color: "#64748b" }}>
              Reconcile courier CPR / settlement batches directly into your operating bank account ledger (`Unsettled COD orders: {finConfig?.unsettledCodCount || 0}`).
            </p>
            {(finConfig?.settlementBatches || []).length === 0 ? (
              <div style={{ padding: "18px", background: "#f8fafc", borderRadius: "8px", fontSize: "13px", color: "#64748b" }}>
                No courier settlement batches recorded yet.
              </div>
            ) : (
              <div className="adminTableWrap">
                <table className="adminTable">
                  <thead><tr><th>Batch #</th><th>Expected Bank</th><th>Received</th><th>Status</th><th>Action</th></tr></thead>
                  <tbody>
                    {finConfig.settlementBatches.map((b) => (
                      <tr key={b.id}>
                        <td><b>{b.batchNumber}</b><div style={{ fontSize: "11px", color: "#64748b" }}>{b.courierProvider}</div></td>
                        <td>{formatTenantMoney(b.expectedBank, b.currencyCode)}</td>
                        <td><b>{formatTenantMoney(b.bankReceived, b.currencyCode)}</b></td>
                        <td><span className={`statusBadge ${b.status === "reconciled" ? "activeStatus" : "pending"}`}>{b.status}</span></td>
                        <td>
                          {b.status !== "reconciled" && (
                            <button type="button" className="shopifyRowBtn primary" disabled={busy} onClick={() => handleReconcileBatch(b)}>
                              Reconcile to Bank
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
