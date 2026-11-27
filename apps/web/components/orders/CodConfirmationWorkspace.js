"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Loader2,
  MessageCircle,
  PhoneCall,
  PhoneOff,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { apiFetch } from "../../lib/apiClient";
import { formatTenantMoney } from "../../lib/formatCurrency";

const COD_STATUS_STYLE = {
  pending: { label: "Pending", bg: "#fef3c7", color: "#92400e" },
  confirmed: { label: "Confirmed", bg: "#dcfce7", color: "#166534" },
  no_answer: { label: "No Answer", bg: "#ffedd5", color: "#9a3412" },
  callback_requested: { label: "Callback", bg: "#e0e7ff", color: "#3730a3" },
  rejected: { label: "Rejected", bg: "#fee2e2", color: "#991b1b" },
};

export default function CodConfirmationWorkspace() {
  const [summary, setSummary] = useState({
    total: 0,
    pending: 0,
    confirmed: 0,
    noAnswer: 0,
    callbackRequested: 0,
    rejected: 0,
    highRisk: 0,
    suspectedDuplicates: 0,
  });
  const [items, setItems] = useState([]);
  const [statusFilter, setStatusFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [aiScanningId, setAiScanningId] = useState("");
  const [batchScanning, setBatchScanning] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Messaging channels modal
  const [showChannelsModal, setShowChannelsModal] = useState(false);
  const [messagingAccounts, setMessagingAccounts] = useState([]);
  const [chanForm, setChanForm] = useState({
    provider: "whatsapp_cloud",
    name: "",
    status: "active",
    apiKey: "",
    phoneNumberId: "",
    codTemplate: "Assalam-o-Alaikum {{name}}, please reply YES to confirm order {{order_number}} ({{amount}}).",
  });

  const loadQueue = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const qs = new URLSearchParams();
      if (statusFilter !== "all") qs.set("status", statusFilter);
      if (searchQuery.trim()) qs.set("search", searchQuery.trim());
      const res = await apiFetch(`/api/v1/cod/queue?${qs.toString()}`, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || data?.error || "Unable to load COD confirmation queue.");
      setSummary(data.summary || {});
      setItems(data.items || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [statusFilter, searchQuery]);

  const loadMessagingAccounts = useCallback(async () => {
    try {
      const res = await apiFetch("/api/v1/cod/messaging-accounts", { cache: "no-store" });
      if (res.ok) {
        const d = await res.json();
        setMessagingAccounts(d.accounts || []);
      }
    } catch {
      // Non-fatal
    }
  }, []);

  useEffect(() => {
    loadQueue();
  }, [loadQueue]);

  async function handleScanSingleOrder(item) {
    setAiScanningId(item.orderId);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch(`/api/v1/cod/${item.orderId}/ai-scan`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error?.message || data?.message || "Jev AI COD scan failed.");
      if (!data.configured) {
        setNotice(data.message || "Add TYPESAFE_API_KEY in .env to enable Jev COD Risk Shield.");
      } else {
        setNotice(
          `Jev AI scanned #${item.orderNumber}: ${data.recommendedActionLabel || data.riskLevel} (Risk ${data.riskScore}/100)`,
        );
      }
      await loadQueue();
    } catch (err) {
      setError(err.message);
    } finally {
      setAiScanningId("");
    }
  }

  async function handleScanBatchQueue() {
    setBatchScanning(true);
    setError("");
    setNotice("");
    try {
      const unscannedIds = items
        .filter((i) => i.codStatus !== "rejected" && !i.jevShield?.ok)
        .slice(0, 8)
        .map((i) => i.orderId);
      const targetIds = unscannedIds.length > 0 ? unscannedIds : items.slice(0, 6).map((i) => i.orderId);
      const res = await apiFetch("/api/v1/cod/ai-scan-batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderIds: targetIds, limit: 8 }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error?.message || data?.message || "Batch Jev AI scan failed.");
      if (!data.configured) {
        setNotice(data.message || "Add TYPESAFE_API_KEY in .env to enable Jev COD Risk Shield.");
      } else {
        setNotice(`TypeSafe Jev AI analyzed ${data.scannedCount || 0} COD order(s) for RTO & fake-address risk.`);
      }
      await loadQueue();
    } catch (err) {
      setError(err.message);
    } finally {
      setBatchScanning(false);
    }
  }

  async function handleCodAction(item, action, channel = "call") {
    let reason = "";
    if (action === "reject_cancel") {
      const promptReason = window.prompt(`Reject & cancel COD order #${item.orderNumber}? Reserved stock will be released.`, "Customer cancelled / unverified COD");
      if (promptReason === null) return;
      reason = promptReason;
    }

    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch(`/api/v1/cod/${item.orderId}/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          channel,
          reason,
          note: action === "send_prompt" ? `Sent WhatsApp confirmation prompt for #${item.orderNumber}` : "",
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || data?.error || "Action failed.");
      setNotice(`Order #${item.orderNumber} updated -> ${action.replace(/_/g, " ")}`);
      await loadQueue();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveChannel(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const credentials = {};
      if (chanForm.apiKey.trim()) credentials.apiKey = chanForm.apiKey.trim();
      if (chanForm.phoneNumberId.trim()) credentials.phoneNumberId = chanForm.phoneNumberId.trim();

      const res = await apiFetch("/api/v1/cod/messaging-accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: chanForm.provider,
          name: chanForm.name,
          status: chanForm.status,
          credentials,
          templates: { codConfirmation: chanForm.codTemplate },
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || data?.error || "Unable to save messaging channel.");
      setChanForm((p) => ({ ...p, name: "", apiKey: "", phoneNumberId: "" }));
      setNotice("Messaging channel credentials encrypted & saved.");
      await loadMessagingAccounts();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteChannel(id) {
    setBusy(true);
    try {
      const res = await apiFetch(`/api/v1/cod/messaging-accounts/${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Unable to delete channel.");
      await loadMessagingAccounts();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "grid", gap: "18px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "12px" }}>
        <div>
          <h1 style={{ margin: 0, fontSize: "22px", fontWeight: 700, color: "#0f172a" }}>COD Confirmation &amp; Risk Queue</h1>
          <p style={{ margin: "2px 0 0", fontSize: "13px", color: "#64748b" }}>
            Verify high-value or duplicate COD orders before dispatch, log call/WhatsApp attempts, and auto-release stock on rejection
          </p>
        </div>
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          <button
            type="button"
            className="shopifyBtnPrimary"
            onClick={handleScanBatchQueue}
            disabled={batchScanning || loading || items.length === 0}
            style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
            title="Analyze pending COD orders for fake buyers, vague addresses & RTO risk with TypeSafe Jev AI"
          >
            {batchScanning ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
            <span>{batchScanning ? "Scanning with Jev..." : "Scan Queue (Jev AI)"}</span>
          </button>
          <button
            type="button"
            className="shopifyRowBtn"
            onClick={() => {
              loadMessagingAccounts();
              setShowChannelsModal(true);
            }}
          >
            <Settings size={14} /> Messaging Channels
          </button>
          <button type="button" className="shopifyRowBtn" onClick={loadQueue} disabled={loading}>
            <RefreshCw size={13} /> Refresh
          </button>
        </div>
      </div>

      {error && <div className="adminErrorBanner">{error}</div>}
      {notice && <div className="wsNoticeBanner">{notice}</div>}

      {/* Minimalist Unified Metric Strip */}
      <div className="wsMetricStrip wsMetricCols5">
        {[
          { label: "Pending Verification", value: summary.pending, sub: `${summary.total} total COD orders` },
          { label: "High Risk Alerts", value: summary.highRisk, sub: "Score >= 55", alert: summary.highRisk > 0 },
          { label: "Suspected Duplicates", value: summary.suspectedDuplicates, sub: "48h phone window", alert: summary.suspectedDuplicates > 0 },
          { label: "Follow-Up Needed", value: (summary.noAnswer || 0) + (summary.callbackRequested || 0), sub: "No answer / callback" },
          { label: "Confirmed Ready", value: summary.confirmed, sub: "Cleared for dispatch", accent: true },
        ].map((k) => (
          <div key={k.label} className="wsMetricCell">
            <span className="wsMetricLabel">{k.label}</span>
            <strong className={`wsMetricValue ${k.alert ? "isAlert" : k.accent ? "isAccent" : ""}`}>{k.value}</strong>
            <span className="wsMetricSub">{k.sub}</span>
          </div>
        ))}
      </div>

      {/* Filter Bar + Table */}
      <section className="adminCard" style={{ padding: "16px", display: "grid", gap: "14px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
          <div className="wsSubTabBar" style={{ borderBottom: "none", paddingBottom: 0 }}>
            {[
              { id: "all", label: `All (${summary.total})` },
              { id: "pending", label: `Pending (${summary.pending})` },
              { id: "high_risk", label: `High Risk (${summary.highRisk})` },
              { id: "duplicates", label: `Duplicates (${summary.suspectedDuplicates})` },
              { id: "no_answer", label: `No Answer (${summary.noAnswer})` },
              { id: "callback_requested", label: `Callback (${summary.callbackRequested})` },
              { id: "confirmed", label: `Confirmed (${summary.confirmed})` },
              { id: "rejected", label: `Rejected (${summary.rejected})` },
            ].map((f) => (
              <button
                key={f.id}
                type="button"
                className={`wsSubTab ${statusFilter === f.id ? "isActive" : ""}`}
                onClick={() => setStatusFilter(f.id)}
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
              placeholder="Order #, buyer, phone, city..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
        </div>

        <div className="adminTableWrap">
          <table className="adminTable">
            <thead>
              <tr>
                <th>Order</th>
                <th>Buyer &amp; Address</th>
                <th>COD Due</th>
                <th>Risk Signals</th>
                <th>Verification Status</th>
                <th>Verification Actions</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ textAlign: "center", padding: "28px", color: "#64748b" }}>
                    {loading ? "Scoring COD queue..." : "No COD orders match this filter."}
                  </td>
                </tr>
              ) : (
                items.map((item) => {
                  const st = COD_STATUS_STYLE[item.codStatus] || COD_STATUS_STYLE.pending;
                  return (
                    <tr key={item.orderId}>
                      <td>
                        <b>#{item.orderNumber}</b>
                        <div style={{ fontSize: "11px", color: "#64748b" }}>{new Date(item.createdAt).toLocaleString()}</div>
                        <div style={{ fontSize: "11px", color: "#475569" }}>{item.items?.map((i) => `${i.title} ×${i.quantity}`).join(", ") || "—"}</div>
                      </td>
                      <td>
                        <b>{item.customerName}</b>
                        <div style={{ fontSize: "12px", color: "#1d4ed8" }}>
                          {item.customerPhone ? <a href={`tel:${item.customerPhone}`}>{item.customerPhone}</a> : "No phone"}
                        </div>
                        <div style={{ fontSize: "11.5px", color: "#64748b", maxWidth: "220px" }}>
                          {item.shippingCity}{item.shippingAddress ? ` — ${item.shippingAddress}` : ""}
                        </div>
                      </td>
                      <td>
                        <b>{formatTenantMoney(item.codDue, item.currencyCode)}</b>
                      </td>
                      <td>
                        <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap", marginBottom: "4px" }}>
                          <span
                            style={{
                              padding: "2px 8px",
                              borderRadius: "999px",
                              fontSize: "11px",
                              fontWeight: 700,
                              background: item.riskLevel === "high" ? "#fee2e2" : item.riskLevel === "medium" ? "#fef3c7" : "#dcfce7",
                              color: item.riskLevel === "high" ? "#991b1b" : item.riskLevel === "medium" ? "#92400e" : "#166534",
                            }}
                          >
                            <ShieldAlert size={11} style={{ display: "inline", marginRight: "3px" }} />
                            {item.riskLevel.toUpperCase()} ({item.riskScore})
                          </span>
                          {item.jevShield?.ok && (
                            <span
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: "4px",
                                padding: "2px 8px",
                                borderRadius: "999px",
                                fontSize: "11px",
                                fontWeight: 650,
                                background:
                                  item.jevShield.recommendedAction === "auto_confirm"
                                    ? "#eef2ff"
                                    : item.jevShield.recommendedAction === "hold_fake_order"
                                      ? "#fef2f2"
                                      : "#f8fafc",
                                color:
                                  item.jevShield.recommendedAction === "auto_confirm"
                                    ? "#2447c5"
                                    : item.jevShield.recommendedAction === "hold_fake_order"
                                      ? "#b91c1c"
                                      : "#334155",
                                border: "1px solid #cbd5e1",
                              }}
                              title={`Evaluated by TypeSafe Jev (${item.jevShield.model})`}
                            >
                              <Sparkles size={10} />
                              {item.jevShield.recommendedActionLabel || item.jevShield.recommendedAction}
                            </span>
                          )}
                          {item.isSuspectedDuplicate && (
                            <span style={{ padding: "2px 7px", borderRadius: "6px", fontSize: "11px", fontWeight: 700, background: "#fef2f2", color: "#b91c1c", border: "1px solid #fecaca" }}>
                              <AlertTriangle size={10} style={{ display: "inline" }} /> DUP
                            </span>
                          )}
                        </div>
                        {(item.riskReasons || []).length > 0 && (
                          <div style={{ fontSize: "11px", color: "#64748b", maxWidth: "220px" }}>
                            {item.riskReasons.join(" · ")}
                          </div>
                        )}
                      </td>
                      <td>
                        <span style={{ padding: "3px 9px", borderRadius: "999px", fontSize: "11.5px", fontWeight: 700, background: st.bg, color: st.color }}>
                          {st.label}
                        </span>
                        <div style={{ fontSize: "11px", color: "#64748b", marginTop: "3px" }}>
                          {item.attemptsCount || 0} attempt(s) {item.lastChannel ? `via ${item.lastChannel}` : ""}
                        </div>
                      </td>
                      <td>
                        <div style={{ display: "flex", gap: "5px", flexWrap: "wrap" }}>
                          <button
                            type="button"
                            className="shopifyRowBtn"
                            disabled={busy || aiScanningId === item.orderId}
                            onClick={() => handleScanSingleOrder(item)}
                            title="Evaluate address & RTO risk with TypeSafe Jev AI"
                            style={{ color: "#2447c5", borderColor: "#c7d2fe", background: "#f8faff" }}
                          >
                            {aiScanningId === item.orderId ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
                            <span>{item.jevShield?.ok ? "Re-scan" : "Jev Scan"}</span>
                          </button>
                          {item.codStatus !== "confirmed" && item.codStatus !== "rejected" && (
                            <button type="button" className="shopifyRowBtn primary" disabled={busy} onClick={() => handleCodAction(item, "confirm", "call")}>
                              <CheckCircle2 size={12} /> Confirm
                            </button>
                          )}
                          {item.codStatus !== "rejected" && (
                            <>
                              <button type="button" className="shopifyRowBtn" disabled={busy} onClick={() => handleCodAction(item, "no_answer", "call")}>
                                <PhoneOff size={12} /> No Answer
                              </button>
                              <button type="button" className="shopifyRowBtn" disabled={busy} onClick={() => handleCodAction(item, "callback_requested", "call")}>
                                <Clock size={12} /> Callback
                              </button>
                              {item.whatsappClickUrl && (
                                <a
                                  href={item.whatsappClickUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="shopifyRowBtn"
                                  style={{ textDecoration: "none", display: "inline-flex", alignItems: "center", gap: "4px", color: "#15803d", borderColor: "#bbf7d0" }}
                                  onClick={() => handleCodAction(item, "send_prompt", "whatsapp")}
                                >
                                  <MessageCircle size={12} /> WhatsApp
                                </a>
                              )}
                              <button type="button" className="shopifyRowBtn danger" disabled={busy} onClick={() => handleCodAction(item, "reject_cancel", "call")}>
                                <XCircle size={12} /> Reject
                              </button>
                            </>
                          )}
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

      {/* Messaging Channels Config Modal */}
      {showChannelsModal && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,0.5)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }}>
          <div className="adminCard" style={{ width: "100%", maxWidth: "600px", maxHeight: "90vh", overflowY: "auto", padding: "20px", display: "grid", gap: "14px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h3 style={{ margin: 0, display: "flex", alignItems: "center", gap: "6px" }}>
                <PhoneCall size={16} /> COD Messaging Channels &amp; Templates
              </h3>
              <button type="button" className="shopifyRowBtn" onClick={() => setShowChannelsModal(false)}><X size={14} /></button>
            </div>

            {messagingAccounts.length > 0 && (
              <div style={{ display: "grid", gap: "8px" }}>
                {messagingAccounts.map((acc) => (
                  <div key={acc.id} style={{ padding: "10px 12px", border: "1px solid #e2e8f0", borderRadius: "8px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <div>
                      <b>{acc.name}</b> <code style={{ fontSize: "11px" }}>({acc.provider})</code>
                      <span className="statusBadge activeStatus" style={{ marginLeft: "6px" }}>{acc.status}</span>
                      <div style={{ fontSize: "11.5px", color: "#64748b", marginTop: "2px" }}>
                        {acc.hasCredentials ? "Encrypted API credentials saved" : "Template-only / Click-to-chat"}
                      </div>
                    </div>
                    <button type="button" className="shopifyRowBtn danger" disabled={busy} onClick={() => handleDeleteChannel(acc.id)}>
                      <Trash2 size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <form onSubmit={handleSaveChannel} style={{ borderTop: "1px solid #e2e8f0", paddingTop: "12px", display: "grid", gap: "10px" }}>
              <h4 style={{ margin: 0, fontSize: "14px" }}>Connect WhatsApp / SMS Channel</h4>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
                <label className="shopifyFieldLabel">Provider
                  <select className="shopifyInput" value={chanForm.provider} onChange={(e) => setChanForm((p) => ({ ...p, provider: e.target.value }))}>
                    <option value="whatsapp_cloud">WhatsApp Cloud API</option>
                    <option value="twilio_sms">Twilio SMS</option>
                    <option value="wati">WATI Business WhatsApp</option>
                    <option value="custom_webhook">Custom Webhook</option>
                  </select>
                </label>
                <label className="shopifyFieldLabel">Channel Label *
                  <input className="shopifyInput" required placeholder="e.g. Primary WhatsApp" value={chanForm.name} onChange={(e) => setChanForm((p) => ({ ...p, name: e.target.value }))} />
                </label>
                <label className="shopifyFieldLabel">API Token / Secret
                  <input className="shopifyInput" type="password" placeholder="Optional API token (AES-256 encrypted)" value={chanForm.apiKey} onChange={(e) => setChanForm((p) => ({ ...p, apiKey: e.target.value }))} />
                </label>
                <label className="shopifyFieldLabel">Sender / Phone ID
                  <input className="shopifyInput" placeholder="e.g. +92300... or Phone ID" value={chanForm.phoneNumberId} onChange={(e) => setChanForm((p) => ({ ...p, phoneNumberId: e.target.value }))} />
                </label>
              </div>
              <label className="shopifyFieldLabel">COD Confirmation Template
                <textarea className="shopifyInput" rows={2} value={chanForm.codTemplate} onChange={(e) => setChanForm((p) => ({ ...p, codTemplate: e.target.value }))} />
              </label>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
                <button type="submit" className="shopifyBtnPrimary" disabled={busy}>{busy ? "Saving..." : "Save Channel"}</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
