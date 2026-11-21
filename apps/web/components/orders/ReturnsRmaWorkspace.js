"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ArrowLeftRight,
  CheckCircle2,
  PackageCheck,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Wallet,
  X,
} from "lucide-react";
import { apiFetch } from "../../lib/apiClient";
import { formatTenantMoney } from "../../lib/formatCurrency";

export default function ReturnsRmaWorkspace() {
  const [summary, setSummary] = useState({
    totalRmas: 0,
    pendingInspection: 0,
    awaitingRefund: 0,
    totalRefunded: 0,
    restockedUnits: 0,
    exchangesCreated: 0,
    currencyCode: "USD",
  });
  const [returnsList, setReturnsList] = useState([]);
  const [accounts, setAccounts] = useState([]);
  const [statusFilter, setStatusFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Create RMA modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [recentOrders, setRecentOrders] = useState([]);
  const [selectedOrderId, setSelectedOrderId] = useState("");
  const [rmaResolutionType, setRmaResolutionType] = useState("refund");
  const [rmaReason, setRmaReason] = useState("");
  const [rmaItemSelections, setRmaItemSelections] = useState([]);

  // Inspect QC modal
  const [inspectRma, setInspectRma] = useState(null);
  const [qcDecisions, setQcDecisions] = useState({});
  const [qcNote, setQcNote] = useState("");

  // Refund modal
  const [refundRma, setRefundRma] = useState(null);
  const [refundAmount, setRefundAmount] = useState("");
  const [refundMethod, setRefundMethod] = useState("bank_transfer");
  const [refundAccountId, setRefundAccountId] = useState("");
  const [refundReason, setRefundReason] = useState("");

  // Exchange modal
  const [exchangeRma, setExchangeRma] = useState(null);
  const [exchangeShipping, setExchangeShipping] = useState("0");
  const [exchangeNotes, setExchangeNotes] = useState("");

  const loadReturns = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const qs = statusFilter !== "all" ? `?status=${encodeURIComponent(statusFilter)}` : "";
      const res = await apiFetch(`/api/v1/returns${qs}`, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || data?.error || "Unable to load returns.");
      setSummary(data.summary || {});
      setReturnsList(data.returns || []);
      const accs = data.accounts || [];
      setAccounts(accs);
      if (!refundAccountId && accs[0]) setRefundAccountId(accs[0].id);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [statusFilter, refundAccountId]);

  useEffect(() => {
    loadReturns();
  }, [loadReturns]);

  async function openCreateRmaModal() {
    setShowCreateModal(true);
    setError("");
    try {
      const res = await apiFetch("/api/v1/orders?page=1&pageSize=100", { cache: "no-store" });
      if (res.ok) {
        const d = await res.json();
        const rows = d.data || d.orders || [];
        setRecentOrders(rows);
        if (rows[0]) {
          selectOrderForRma(rows[0].id, rows);
        }
      }
    } catch {
      // Non-fatal
    }
  }

  function selectOrderForRma(orderId, list = recentOrders) {
    setSelectedOrderId(orderId);
    const ord = list.find((o) => o.id === orderId);
    const rawItems = ord?.items || ord?.order_items || [];
    setRmaItemSelections(
      rawItems.map((it) => ({
        orderItemId: it.id,
        productId: it.productId || it.product_id || null,
        variantId: it.variantId || it.variant_id || null,
        title: it.title || it.name || "Item",
        sku: it.sku || "",
        maxQty: Number(it.quantity || 1),
        quantity: Number(it.quantity || 1),
        unitPrice: Number(it.unit_price_pkr ?? it.unitPrice ?? it.price ?? 0),
        selected: true,
      })),
    );
  }

  async function handleCreateRma(e) {
    e.preventDefault();
    if (!selectedOrderId) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const picked = rmaItemSelections
        .filter((it) => it.selected && it.quantity > 0)
        .map((it) => ({
          orderItemId: it.orderItemId,
          productId: it.productId,
          variantId: it.variantId,
          title: it.title,
          sku: it.sku,
          quantity: Number(it.quantity),
          unitPrice: Number(it.unitPrice || 0),
        }));
      const res = await apiFetch("/api/v1/returns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderId: selectedOrderId,
          resolutionType: rmaResolutionType,
          reason: rmaReason,
          ...(picked.length > 0 ? { items: picked } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || data?.error || "Unable to create RMA.");
      setShowCreateModal(false);
      setRmaReason("");
      setNotice(`Return ${data.rma.rmaNumber} opened.`);
      await loadReturns();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function openInspectModal(rma) {
    setInspectRma(rma);
    setQcNote(rma.returnResolution || "");
    const initial = {};
    for (const it of rma.items || []) {
      initial[it.id] = it.qcOutcome && it.qcOutcome !== "pending" ? it.qcOutcome : "restock";
    }
    setQcDecisions(initial);
  }

  async function handleSubmitInspection(e) {
    e.preventDefault();
    if (!inspectRma) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const items = (inspectRma.items || []).map((it) => ({
        returnItemId: it.id,
        qcOutcome: qcDecisions[it.id] || "restock",
      }));
      const res = await apiFetch(`/api/v1/returns/${inspectRma.id}/inspect`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items, note: qcNote }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || data?.error || "QC inspection failed.");
      setNotice(`QC inspection saved for ${inspectRma.rmaNumber}. Warehouse stock updated.`);
      setInspectRma(null);
      await loadReturns();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function openRefundModal(rma) {
    setRefundRma(rma);
    const itemsSum = (rma.items || []).reduce((s, it) => s + Number(it.unitPrice || 0) * Number(it.quantity || 1), 0);
    setRefundAmount(String(itemsSum > 0 ? itemsSum : rma.orderTotal || 0));
    setRefundReason(rma.returnReason || "RMA refund");
  }

  async function handleSubmitRefund(e) {
    e.preventDefault();
    if (!refundRma) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch(`/api/v1/returns/${refundRma.id}/refund`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: Number(refundAmount),
          method: refundMethod,
          accountId: refundMethod === "store_credit" ? null : refundAccountId || null,
          reason: refundReason,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || data?.error || "Refund failed.");
      setNotice(`Refund of ${formatTenantMoney(refundAmount, refundRma.currencyCode)} recorded and posted to cashbook.`);
      setRefundRma(null);
      await loadReturns();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateExchange(e) {
    e.preventDefault();
    if (!exchangeRma) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch(`/api/v1/returns/${exchangeRma.id}/exchange`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shippingCharge: Number(exchangeShipping || 0),
          notes: exchangeNotes,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || data?.error || "Exchange order failed.");
      setNotice(`Exchange order #${data.exchangeOrder.orderNumber} created and stock reserved.`);
      setExchangeRma(null);
      setExchangeNotes("");
      await loadReturns();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const cur = summary.currencyCode || "USD";
  const visibleRows = returnsList.filter((r) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.trim().toLowerCase();
    return `${r.rmaNumber} ${r.orderNumber} ${r.customerName} ${r.returnReason}`.toLowerCase().includes(q);
  });

  return (
    <div style={{ display: "grid", gap: "18px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "12px" }}>
        <div>
          <h1 style={{ margin: 0, fontSize: "22px", fontWeight: 700, color: "#0f172a" }}>Returns, Exchanges &amp; Refunds (RMA)</h1>
          <p style={{ margin: "2px 0 0", fontSize: "13px", color: "#64748b" }}>
            Open RMAs, run warehouse QC inspection (restock vs damaged), post cashbook refunds, and issue instant exchange orders
          </p>
        </div>
        <div style={{ display: "flex", gap: "8px" }}>
          <button type="button" className="shopifyRowBtn" onClick={loadReturns} disabled={loading}>
            <RefreshCw size={13} /> Refresh
          </button>
          <button type="button" className="shopifyBtnPrimary" onClick={openCreateRmaModal}>
            <Plus size={14} /> Open Return / RMA
          </button>
        </div>
      </div>

      {error && <div className="adminErrorBanner">{error}</div>}
      {notice && (
        <div style={{ background: "#f0fdf4", border: "1px solid #bbf7d0", color: "#166534", padding: "10px 14px", borderRadius: "8px", fontSize: "13px", fontWeight: 600 }}>
          {notice}
        </div>
      )}

      {/* KPI Strip */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: "12px" }}>
        {[
          { label: "Total RMAs", value: summary.totalRmas, sub: "All return requests" },
          { label: "Pending QC Inspection", value: summary.pendingInspection, sub: "Awaiting warehouse check", warn: summary.pendingInspection > 0 },
          { label: "Awaiting Refund", value: summary.awaitingRefund, sub: "Resolution = Refund" },
          { label: "Restocked Units", value: summary.restockedUnits, sub: "Added back to sellable" },
          { label: "Total Refunded", value: formatTenantMoney(summary.totalRefunded, cur), sub: `${summary.exchangesCreated} exchange order(s)` },
        ].map((k) => (
          <div key={k.label} className="adminCard" style={{ padding: "14px 16px" }}>
            <div style={{ fontSize: "12px", color: "#64748b", fontWeight: 600 }}>{k.label}</div>
            <div style={{ fontSize: "22px", fontWeight: 800, color: k.warn ? "#b45309" : "#0f172a", marginTop: "4px" }}>{k.value}</div>
            <div style={{ fontSize: "11.5px", color: "#64748b", marginTop: "2px" }}>{k.sub}</div>
          </div>
        ))}
      </div>

      {/* Filters & Table */}
      <section className="adminCard" style={{ padding: "16px", display: "grid", gap: "14px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
            {[
              { id: "all", label: "All RMAs" },
              { id: "pending_qc", label: "Pending QC" },
              { id: "inspected", label: "Inspected" },
              { id: "refunded", label: "Refunded" },
              { id: "exchange", label: "Exchanges" },
            ].map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setStatusFilter(f.id)}
                style={{
                  padding: "5px 11px",
                  borderRadius: "999px",
                  fontSize: "12px",
                  fontWeight: 600,
                  border: statusFilter === f.id ? "1px solid #0f172a" : "1px solid #e2e8f0",
                  background: statusFilter === f.id ? "#0f172a" : "#f8fafc",
                  color: statusFilter === f.id ? "#fff" : "#334155",
                  cursor: "pointer",
                }}
              >
                {f.label}
              </button>
            ))}
          </div>
          <div style={{ position: "relative" }}>
            <Search size={14} style={{ position: "absolute", left: "10px", top: "50%", transform: "translateY(-50%)", color: "#94a3b8" }} />
            <input
              className="shopifyInput"
              style={{ paddingLeft: "30px", width: "230px" }}
              placeholder="Search RMA #, order #, buyer..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
        </div>

        <div className="adminTableWrap">
          <table className="adminTable">
            <thead>
              <tr>
                <th>RMA / Order</th>
                <th>Customer &amp; Reason</th>
                <th>Returned Items</th>
                <th>QC Status</th>
                <th>Resolution / Refund</th>
                <th>Workflow Actions</th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ textAlign: "center", padding: "28px", color: "#64748b" }}>
                    {loading ? "Loading RMAs..." : "No returns found."}
                  </td>
                </tr>
              ) : (
                visibleRows.map((rma) => (
                  <tr key={rma.id}>
                    <td>
                      <b>{rma.rmaNumber}</b>
                      <div style={{ fontSize: "12px", color: "#475569" }}>Order #{rma.orderNumber || "—"}</div>
                      <div style={{ fontSize: "11px", color: "#64748b" }}>{new Date(rma.createdAt).toLocaleDateString()}</div>
                    </td>
                    <td>
                      <b>{rma.customerName}</b>
                      <div style={{ fontSize: "11.5px", color: "#64748b" }}>{rma.customerPhone || rma.customerCity || ""}</div>
                      <div style={{ fontSize: "12px", color: "#334155", marginTop: "3px" }}>{rma.returnReason || "—"}</div>
                    </td>
                    <td>
                      {(rma.items || []).map((it) => (
                        <div key={it.id} style={{ fontSize: "12px" }}>
                          {it.title} × <b>{it.quantity}</b>{" "}
                          <span style={{ fontSize: "11px", color: it.qcOutcome === "restock" ? "#15803d" : it.qcOutcome === "damaged" ? "#b91c1c" : "#64748b" }}>
                            ({it.qcOutcome})
                          </span>
                        </div>
                      ))}
                    </td>
                    <td>
                      <span className={`statusBadge ${rma.qcStatus === "inspected" ? "activeStatus" : "pending"}`}>
                        {rma.qcStatus === "inspected" ? "Inspected" : "Pending QC"}
                      </span>
                    </td>
                    <td>
                      <div style={{ fontWeight: 700 }}>{rma.returnStatus}</div>
                      {rma.refundAmount > 0 && (
                        <div style={{ fontSize: "12px", color: "#15803d", fontWeight: 700 }}>
                          Refunded {formatTenantMoney(rma.refundAmount, rma.currencyCode)}
                        </div>
                      )}
                      {rma.exchangeOrderId && (
                        <div style={{ fontSize: "11.5px", color: "#3730a3", fontWeight: 600 }}>
                          {rma.returnResolution || "Exchange Created"}
                        </div>
                      )}
                    </td>
                    <td>
                      <div style={{ display: "flex", gap: "5px", flexWrap: "wrap" }}>
                        {rma.items?.length > 0 && (
                          <button type="button" className="shopifyRowBtn" disabled={busy} onClick={() => openInspectModal(rma)}>
                            <PackageCheck size={12} /> {rma.qcStatus === "inspected" ? "QC Done" : "Inspect QC"}
                          </button>
                        )}
                        <button type="button" className="shopifyRowBtn primary" disabled={busy} onClick={() => openRefundModal(rma)}>
                          <Wallet size={12} /> Issue Refund
                        </button>
                        {!rma.exchangeOrderId && (
                          <button type="button" className="shopifyRowBtn" disabled={busy} onClick={() => setExchangeRma(rma)}>
                            <ArrowLeftRight size={12} /> Exchange
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* CREATE RMA MODAL */}
      {showCreateModal && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,0.5)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }}>
          <form onSubmit={handleCreateRma} className="adminCard" style={{ width: "100%", maxWidth: "560px", maxHeight: "90vh", overflowY: "auto", padding: "20px", display: "grid", gap: "12px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h3 style={{ margin: 0, display: "flex", alignItems: "center", gap: "6px" }}>
                <RotateCcw size={16} /> Open Return / RMA
              </h3>
              <button type="button" className="shopifyRowBtn" onClick={() => setShowCreateModal(false)}><X size={14} /></button>
            </div>

            <label className="shopifyFieldLabel">Select Order *
              <select className="shopifyInput" required value={selectedOrderId} onChange={(e) => selectOrderForRma(e.target.value)}>
                {recentOrders.map((o) => (
                  <option key={o.id} value={o.id}>
                    #{o.order_number || o.orderNumber} — {o.shipping_full_name || "Customer"} ({formatTenantMoney(o.total_pkr || 0, o.currency_code || cur)})
                  </option>
                ))}
              </select>
            </label>

            <label className="shopifyFieldLabel">Resolution Requested
              <select className="shopifyInput" value={rmaResolutionType} onChange={(e) => setRmaResolutionType(e.target.value)}>
                <option value="refund">Refund to Customer</option>
                <option value="exchange">Size / Item Exchange</option>
                <option value="store_credit">Store Credit</option>
              </select>
            </label>

            {rmaItemSelections.length > 0 && (
              <div style={{ display: "grid", gap: "6px", background: "#f8fafc", padding: "10px", borderRadius: "8px", border: "1px solid #e2e8f0" }}>
                <div style={{ fontSize: "12px", fontWeight: 700 }}>Items to Return</div>
                {rmaItemSelections.map((it, idx) => (
                  <div key={it.orderItemId || idx} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", fontSize: "12.5px" }}>
                    <label style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                      <input
                        type="checkbox"
                        checked={it.selected}
                        onChange={(e) =>
                          setRmaItemSelections((prev) => prev.map((x, i) => (i === idx ? { ...x, selected: e.target.checked } : x)))
                        }
                      />
                      {it.title} ({it.sku || "No SKU"})
                    </label>
                    <input
                      className="shopifyInput"
                      type="number"
                      min="1"
                      max={it.maxQty}
                      style={{ width: "70px" }}
                      value={it.quantity}
                      onChange={(e) =>
                        setRmaItemSelections((prev) => prev.map((x, i) => (i === idx ? { ...x, quantity: Number(e.target.value) } : x)))
                      }
                    />
                  </div>
                ))}
              </div>
            )}

            <label className="shopifyFieldLabel">Return Reason *
              <textarea className="shopifyInput" required rows={2} placeholder="e.g. Size too small / Damaged in transit / Customer changed mind" value={rmaReason} onChange={(e) => setRmaReason(e.target.value)} />
            </label>

            <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
              <button type="button" className="shopifyRowBtn" onClick={() => setShowCreateModal(false)}>Cancel</button>
              <button type="submit" className="shopifyBtnPrimary" disabled={busy}>{busy ? "Opening..." : "Create RMA"}</button>
            </div>
          </form>
        </div>
      )}

      {/* QC INSPECTION MODAL */}
      {inspectRma && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,0.5)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }}>
          <form onSubmit={handleSubmitInspection} className="adminCard" style={{ width: "100%", maxWidth: "520px", padding: "20px", display: "grid", gap: "12px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h3 style={{ margin: 0 }}>QC Inspection — {inspectRma.rmaNumber}</h3>
              <button type="button" className="shopifyRowBtn" onClick={() => setInspectRma(null)}><X size={14} /></button>
            </div>
            <p style={{ margin: 0, fontSize: "12.5px", color: "#64748b" }}>
              Choose disposition for each returned item. Selecting Restock automatically increments warehouse sellable stock.
            </p>
            {(inspectRma.items || []).map((it) => (
              <div key={it.id} style={{ padding: "10px", border: "1px solid #e2e8f0", borderRadius: "8px", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px" }}>
                <div>
                  <b>{it.title}</b> × <b>{it.quantity}</b>
                  <div style={{ fontSize: "11px", color: "#64748b" }}>{it.processed ? "Already stock-processed" : "Pending stock update"}</div>
                </div>
                <select
                  className="shopifyInput"
                  style={{ width: "190px" }}
                  value={qcDecisions[it.id] || "restock"}
                  onChange={(e) => setQcDecisions((p) => ({ ...p, [it.id]: e.target.value }))}
                >
                  <option value="restock">Restock (Sellable +Qty)</option>
                  <option value="damaged">Damaged Bucket (+Damaged)</option>
                  <option value="dispose">Write-off / Dispose</option>
                </select>
              </div>
            ))}
            <label className="shopifyFieldLabel">QC Notes
              <input className="shopifyInput" value={qcNote} onChange={(e) => setQcNote(e.target.value)} placeholder="Condition verified at warehouse" />
            </label>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
              <button type="button" className="shopifyRowBtn" onClick={() => setInspectRma(null)}>Cancel</button>
              <button type="submit" className="shopifyBtnPrimary" disabled={busy}>
                <CheckCircle2 size={13} /> {busy ? "Saving..." : "Complete Inspection"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ISSUE REFUND MODAL */}
      {refundRma && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,0.5)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }}>
          <form onSubmit={handleSubmitRefund} className="adminCard" style={{ width: "100%", maxWidth: "460px", padding: "20px", display: "grid", gap: "12px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h3 style={{ margin: 0 }}>Issue Refund — {refundRma.rmaNumber}</h3>
              <button type="button" className="shopifyRowBtn" onClick={() => setRefundRma(null)}><X size={14} /></button>
            </div>
            <label className="shopifyFieldLabel">Refund Amount ({refundRma.currencyCode}) *
              <input className="shopifyInput" type="number" step="0.01" min="0.01" required value={refundAmount} onChange={(e) => setRefundAmount(e.target.value)} />
            </label>
            <label className="shopifyFieldLabel">Refund Method
              <select className="shopifyInput" value={refundMethod} onChange={(e) => setRefundMethod(e.target.value)}>
                <option value="bank_transfer">Bank Transfer / IBFT</option>
                <option value="original_payment">Original Card / Gateway</option>
                <option value="cash">Cash Counter</option>
                <option value="store_credit">Store Credit</option>
              </select>
            </label>
            {refundMethod !== "store_credit" && accounts.length > 0 && (
              <label className="shopifyFieldLabel">Finance Cashbook Account
                <select className="shopifyInput" value={refundAccountId} onChange={(e) => setRefundAccountId(e.target.value)}>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>{a.name} ({a.currencyCode})</option>
                  ))}
                </select>
              </label>
            )}
            <label className="shopifyFieldLabel">Reason / Reference
              <input className="shopifyInput" value={refundReason} onChange={(e) => setRefundReason(e.target.value)} />
            </label>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
              <button type="button" className="shopifyRowBtn" onClick={() => setRefundRma(null)}>Cancel</button>
              <button type="submit" className="shopifyBtnPrimary" disabled={busy}>{busy ? "Posting..." : "Post Refund"}</button>
            </div>
          </form>
        </div>
      )}

      {/* CREATE EXCHANGE MODAL */}
      {exchangeRma && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,0.5)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }}>
          <form onSubmit={handleCreateExchange} className="adminCard" style={{ width: "100%", maxWidth: "460px", padding: "20px", display: "grid", gap: "12px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h3 style={{ margin: 0 }}>Create Exchange Order — {exchangeRma.rmaNumber}</h3>
              <button type="button" className="shopifyRowBtn" onClick={() => setExchangeRma(null)}><X size={14} /></button>
            </div>
            <p style={{ margin: 0, fontSize: "12.5px", color: "#64748b" }}>
              Creates a confirmed replacement order for <b>{exchangeRma.customerName}</b> and reserves replacement stock.
            </p>
            <label className="shopifyFieldLabel">Additional Shipping / Difference Charge ({exchangeRma.currencyCode})
              <input className="shopifyInput" type="number" step="0.01" min="0" value={exchangeShipping} onChange={(e) => setExchangeShipping(e.target.value)} />
            </label>
            <label className="shopifyFieldLabel">Exchange Instructions
              <textarea className="shopifyInput" rows={2} placeholder="e.g. Send Medium instead of Small" value={exchangeNotes} onChange={(e) => setExchangeNotes(e.target.value)} />
            </label>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
              <button type="button" className="shopifyRowBtn" onClick={() => setExchangeRma(null)}>Cancel</button>
              <button type="submit" className="shopifyBtnPrimary" disabled={busy}>{busy ? "Creating..." : "Create Exchange Order"}</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
