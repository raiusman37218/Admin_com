"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ArrowLeft,
  Building2,
  CheckCircle2,
  CreditCard,
  Landmark,
  Loader2,
  Receipt,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Users,
  X,
  XCircle,
} from "lucide-react";
import { apiFetch, extractApiError } from "../../lib/apiClient";
import { formatTenantMoney } from "../../lib/formatCurrency";
import { useTenant } from "../../lib/tenantContext";

function formatMinor(minor, curr = "USD") {
  return formatTenantMoney(Number(minor || 0) / 100, curr);
}

function Pill({ status }) {
  const styles = {
    active: { bg: "#eef2ff", color: "#2447c5", border: "#ccd7ff" },
    paid: { bg: "#ecfdf5", color: "#047857", border: "#a7f3d0" },
    trialing: { bg: "#f4f6fb", color: "#2d3444", border: "#d1d6e2" },
    under_review: { bg: "#fffbeb", color: "#b45309", border: "#fde68a" },
    pending: { bg: "#f4f6fb", color: "#5a6376", border: "#e5e8f0" },
    suspended: { bg: "#fef2f2", color: "#b91c1c", border: "#fecaca" },
    rejected: { bg: "#fef2f2", color: "#b91c1c", border: "#fecaca" },
    past_due: { bg: "#fef2f2", color: "#b91c1c", border: "#fecaca" },
    cancelled: { bg: "#f4f6fb", color: "#5a6376", border: "#e5e8f0" },
  };
  const s = styles[String(status || "").toLowerCase()] || styles.pending;
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        padding: "2px 9px",
        borderRadius: "999px",
        fontSize: "11.5px",
        fontWeight: 650,
        background: s.bg,
        color: s.color,
        border: `1px solid ${s.border}`,
        textTransform: "capitalize",
        whiteSpace: "nowrap",
      }}
    >
      {String(status || "unknown").replaceAll("_", " ")}
    </span>
  );
}

export default function PlatformAdminConsole() {
  const tenant = useTenant();
  const [tab, setTab] = useState("workspaces"); // "workspaces" | "invoices" | "settings"
  const [overview, setOverview] = useState(null);
  const [workspaces, setWorkspaces] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [billingSettings, setBillingSettings] = useState({
    bankAccountTitle: "",
    bankName: "",
    accountNumber: "",
    iban: "",
    swiftBic: "",
    instructions: "",
    cardGatewayEnabled: true,
    bankTransferEnabled: true,
  });

  const [wsSearch, setWsSearch] = useState("");
  const [wsStatus, setWsStatus] = useState("all");
  const [invStatus, setInvStatus] = useState("all");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Workspace governance modal
  const [editingWs, setEditingWs] = useState(null);
  const [editForm, setEditForm] = useState({
    status: "active",
    planCode: "starter",
    subscriptionStatus: "active",
    billingCycle: "monthly",
    maxStores: 2,
    maxMembers: 5,
    maxMonthlyOrders: 1500,
    extendDays: "",
  });

  // Reject reason modal
  const [rejectingInvoice, setRejectingInvoice] = useState(null);
  const [rejectReason, setRejectReason] = useState("");

  const isSuperAdmin = Boolean(tenant?.user?.isPlatformSuperAdmin);

  const loadAll = useCallback(async () => {
    if (!isSuperAdmin) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const [ovRes, wsRes, invRes, cfgRes] = await Promise.all([
        apiFetch("/api/v1/platform/overview", { cache: "no-store" }),
        apiFetch(
          `/api/v1/platform/workspaces?search=${encodeURIComponent(wsSearch)}&status=${encodeURIComponent(wsStatus)}`,
          { cache: "no-store" },
        ),
        apiFetch(`/api/v1/platform/invoices?status=${encodeURIComponent(invStatus)}`, { cache: "no-store" }),
        apiFetch("/api/v1/platform/billing-settings", { cache: "no-store" }),
      ]);

      const [ov, ws, inv, cfg] = await Promise.all([
        ovRes.json().catch(() => ({})),
        wsRes.json().catch(() => ({})),
        invRes.json().catch(() => ({})),
        cfgRes.json().catch(() => ({})),
      ]);

      if (!ovRes.ok) throw new Error(extractApiError(ov, "Unable to load platform overview."));
      setOverview(ov.metrics || null);
      if (wsRes.ok) setWorkspaces(ws.workspaces || []);
      if (invRes.ok) setInvoices(inv.invoices || []);
      if (cfgRes.ok && cfg.settings) {
        setBillingSettings({
          bankAccountTitle: cfg.settings.bankAccountTitle || "",
          bankName: cfg.settings.bankName || "",
          accountNumber: cfg.settings.accountNumber || "",
          iban: cfg.settings.iban || "",
          swiftBic: cfg.settings.swiftBic || "",
          instructions: cfg.settings.instructions || "",
          cardGatewayEnabled: cfg.settings.cardGatewayEnabled !== false,
          bankTransferEnabled: cfg.settings.bankTransferEnabled !== false,
        });
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [isSuperAdmin, wsSearch, wsStatus, invStatus]);

  useEffect(() => {
    if (tenant?.loading) return;
    loadAll();
  }, [tenant?.loading, loadAll]);

  function openWorkspaceEditor(ws) {
    setEditingWs(ws);
    setEditForm({
      status: ws.status || "active",
      planCode: ws.subscription?.planCode || ws.planTier || "starter",
      subscriptionStatus: ws.subscription?.status || "active",
      billingCycle: ws.subscription?.billingCycle || "monthly",
      maxStores: ws.subscription?.maxStores ?? 2,
      maxMembers: ws.subscription?.maxMembers ?? 5,
      maxMonthlyOrders: ws.subscription?.maxMonthlyOrders ?? 1500,
      extendDays: "",
    });
  }

  async function handleSaveWorkspaceGovernance(e) {
    e.preventDefault();
    if (!editingWs || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const payload = {
        status: editForm.status,
        planCode: editForm.planCode,
        subscriptionStatus: editForm.subscriptionStatus,
        billingCycle: editForm.billingCycle,
        maxStores: Number(editForm.maxStores),
        maxMembers: Number(editForm.maxMembers),
        maxMonthlyOrders: Number(editForm.maxMonthlyOrders),
        ...(editForm.extendDays ? { extendDays: Number(editForm.extendDays) } : {}),
      };
      const res = await apiFetch(`/api/v1/platform/workspaces/${editingWs.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(data, "Unable to update workspace."));
      setEditingWs(null);
      setNotice(`Updated workspace "${editingWs.name}" cleanly.`);
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleReviewInvoice(invoice, action, reason = "") {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch(`/api/v1/platform/invoices/${invoice.id}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          ...(reason ? { rejectionReason: reason } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(data, `Unable to ${action} invoice.`));
      setRejectingInvoice(null);
      setRejectReason("");
      setNotice(
        action === "approve"
          ? `Approved invoice ${invoice.invoiceNumber} — ${invoice.workspaceName} is now on ${invoice.planCode} plan.`
          : `Rejected invoice ${invoice.invoiceNumber}.`,
      );
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveBillingSettings(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch("/api/v1/platform/billing-settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(billingSettings),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(data, "Unable to save payment settings."));
      setNotice("Platform bank transfer & card payment settings saved.");
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (tenant?.loading) {
    return (
      <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", background: "#fafafc", color: "#5a6376" }}>
        <span><Loader2 size={18} style={{ verticalAlign: "middle", marginRight: "8px" }} /> Loading Platform Console...</span>
      </main>
    );
  }

  if (!tenant?.authenticated) {
    return (
      <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", background: "#fafafc", padding: "24px" }}>
        <div style={{ maxWidth: 440, width: "100%", background: "#ffffff", border: "1px solid #e5e8f0", borderRadius: 14, padding: 32, textAlign: "center", display: "grid", gap: 14 }}>
          <img src="/brand-mark.svg" alt="CommerceOS" style={{ width: 36, height: 36, margin: "0 auto" }} />
          <h1 style={{ margin: 0, fontSize: 21, color: "#11141c" }}>Platform Super-Admin Sign In</h1>
          <p style={{ margin: 0, fontSize: 13.5, color: "#5a6376" }}>Sign in with your CommerceOS Platform Super-Admin account to manage brand workspaces and billing approvals.</p>
          <a href="/login?next=/platform" className="shopifyBtnPrimary" style={{ justifyContent: "center", padding: "10px 18px" }}>
            Sign In to Platform Console
          </a>
        </div>
      </main>
    );
  }

  if (!isSuperAdmin) {
    return (
      <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", background: "#fafafc", padding: "24px" }}>
        <div style={{ maxWidth: 460, width: "100%", background: "#ffffff", border: "1px solid #e5e8f0", borderRadius: 14, padding: 32, textAlign: "center", display: "grid", gap: 14 }}>
          <ShieldAlert size={36} color="#dc2626" style={{ margin: "0 auto" }} />
          <h1 style={{ margin: 0, fontSize: 21, color: "#11141c" }}>Platform Super-Admin Only</h1>
          <p style={{ margin: 0, fontSize: 13.5, color: "#5a6376", lineHeight: 1.5 }}>
            Your account ({tenant.user?.email}) does not have Platform Super-Admin privileges. Return to your brand workspace to manage your stores and billing.
          </p>
          <a href="/workspace" className="shopifyBtnPrimary" style={{ justifyContent: "center", padding: "10px 18px" }}>
            Return to My Workspace
          </a>
        </div>
      </main>
    );
  }

  return (
    <main style={{ minHeight: "100vh", background: "#fafafc", color: "#11141c", fontFamily: '"Segoe UI Variable Text", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif' }}>
      {/* Top Header */}
      <header
        style={{
          position: "sticky",
          top: 0,
          zIndex: 40,
          height: "62px",
          padding: "0 28px",
          background: "rgba(255, 255, 255, 0.94)",
          backdropFilter: "blur(12px)",
          borderBottom: "1px solid #e5e8f0",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
          <img src="/brand-mark.svg" alt="CommerceOS" style={{ width: 28, height: 28, borderRadius: 7 }} />
          <div>
            <div style={{ fontSize: "15px", fontWeight: 750, color: "#11141c", letterSpacing: "-0.02em" }}>
              CommerceOS Platform Console
            </div>
            <div style={{ fontSize: "11.5px", color: "#5a6376" }}>
              Multi-Tenant SaaS Governance, MRR &amp; Bank Transfer Approvals
            </div>
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <button type="button" className="shopifyBtnSecondary" onClick={loadAll} disabled={loading}>
            <RefreshCw size={13} /> Refresh
          </button>
          <a href="/workspace" className="shopifyBtnSecondary" style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
            <ArrowLeft size={13} /> Workspace
          </a>
        </div>
      </header>

      <div style={{ maxWidth: "1260px", margin: "0 auto", padding: "24px 28px 56px", display: "grid", gap: "20px" }}>
        {error && <div className="adminErrorBanner">{error}</div>}
        {notice && (
          <div style={{ background: "#eef2ff", border: "1px solid #ccd7ff", color: "#1c39a3", padding: "11px 14px", borderRadius: "10px", fontSize: "13px", fontWeight: 600, display: "flex", alignItems: "center", gap: "8px" }}>
            <CheckCircle2 size={16} /> <span>{notice}</span>
          </div>
        )}

        {/* KPI Cards */}
        <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: "14px" }}>
          {[
            { label: "Total Brand Workspaces", value: overview?.totalWorkspaces ?? 0, sub: `${overview?.activePaidSubscriptions ?? 0} active paid · ${overview?.trialingSubscriptions ?? 0} trialing` },
            { label: "Pending Bank Transfers", value: overview?.pendingBankTransfers ?? 0, sub: "Awaiting Super-Admin approval", highlight: (overview?.pendingBankTransfers || 0) > 0 },
            { label: "Estimated MRR (USD)", value: formatMinor(overview?.estimatedMrrUsdMinor || 0, "USD"), sub: "Active recurring plans" },
            { label: "Collected Revenue", value: formatMinor(overview?.paidRevenueUsdMinor || 0, "USD"), sub: `+ ${formatMinor(overview?.paidRevenuePkrMinor || 0, "PKR")} PKR` },
            { label: "Platform Scale", value: `${overview?.totalStores ?? 0} Stores`, sub: `${overview?.totalUsers ?? 0} users · ${overview?.monthlyPlatformOrders ?? 0} orders/mo` },
          ].map((kpi) => (
            <div
              key={kpi.label}
              style={{
                background: "#ffffff",
                border: kpi.highlight ? "1.5px solid #2447c5" : "1px solid #e5e8f0",
                borderRadius: "12px",
                padding: "16px 18px",
                display: "grid",
                gap: "5px",
              }}
            >
              <span style={{ fontSize: "12px", fontWeight: 600, color: "#5a6376" }}>{kpi.label}</span>
              <strong style={{ fontSize: "22px", fontWeight: 800, color: kpi.highlight ? "#2447c5" : "#11141c", letterSpacing: "-0.02em" }}>
                {kpi.value}
              </strong>
              <span style={{ fontSize: "11.5px", color: "#8a93a6" }}>{kpi.sub}</span>
            </div>
          ))}
        </section>

        {/* Navigation Tabs */}
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", borderBottom: "1px solid #e5e8f0", paddingBottom: "10px" }}>
          {[
            { id: "workspaces", label: `Brand Workspaces (${workspaces.length})`, icon: Building2 },
            {
              id: "invoices",
              label: `Invoices & Bank Transfers${overview?.pendingBankTransfers ? ` (${overview.pendingBankTransfers} Pending)` : ""}`,
              icon: Receipt,
            },
            { id: "settings", label: "Bank & Card Payment Settings", icon: Settings },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px",
                  padding: "8px 14px",
                  borderRadius: "8px",
                  border: active ? "1px solid #ccd7ff" : "1px solid #e5e8f0",
                  background: active ? "#eef2ff" : "#ffffff",
                  color: active ? "#2447c5" : "#2d3444",
                  fontSize: "13px",
                  fontWeight: active ? 700 : 600,
                  cursor: "pointer",
                }}
              >
                <Icon size={14} /> {item.label}
              </button>
            );
          })}
        </div>

        {/* TAB 1: BRAND WORKSPACES */}
        {tab === "workspaces" && (
          <section style={{ background: "#ffffff", border: "1px solid #e5e8f0", borderRadius: "12px", padding: "20px", display: "grid", gap: "14px" }}>
            <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "10px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", flex: "1 1 260px", maxWidth: "380px", background: "#f4f6fb", border: "1px solid #e5e8f0", borderRadius: "8px", padding: "0 10px" }}>
                <Search size={14} color="#5a6376" />
                <input
                  value={wsSearch}
                  onChange={(e) => setWsSearch(e.target.value)}
                  placeholder="Search brand name, slug, or plan..."
                  style={{ border: "none", outline: "none", background: "transparent", padding: "8px 0", width: "100%", fontSize: "13px" }}
                />
              </div>
              <select className="shopifySelect" value={wsStatus} onChange={(e) => setWsStatus(e.target.value)} style={{ height: "36px", padding: "0 10px" }}>
                <option value="all">All Statuses</option>
                <option value="active">Active</option>
                <option value="trialing">Trialing</option>
                <option value="suspended">Suspended</option>
              </select>
            </div>

            <div style={{ overflowX: "auto" }}>
              <table className="adminTable" style={{ width: "100%", borderCollapse: "collapse", fontSize: "13px" }}>
                <thead>
                  <tr>
                    <th style={{ textAlign: "left", padding: "10px 12px" }}>Workspace</th>
                    <th style={{ textAlign: "left", padding: "10px 12px" }}>Plan &amp; Sub</th>
                    <th style={{ textAlign: "left", padding: "10px 12px" }}>Usage (Stores / Seats / Orders)</th>
                    <th style={{ textAlign: "left", padding: "10px 12px" }}>Status</th>
                    <th style={{ textAlign: "left", padding: "10px 12px" }}>Period End</th>
                    <th style={{ textAlign: "right", padding: "10px 12px" }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {workspaces.map((ws) => (
                    <tr key={ws.id} style={{ borderBottom: "1px solid #eef1f7" }}>
                      <td style={{ padding: "10px 12px" }}>
                        <strong style={{ color: "#11141c" }}>{ws.name}</strong>
                        <div style={{ fontSize: "11.5px", color: "#5a6376" }}>
                          {ws.slug} · {ws.defaultCurrency}
                        </div>
                      </td>
                      <td style={{ padding: "10px 12px", textTransform: "capitalize" }}>
                        <strong>{ws.subscription?.planCode || ws.planTier}</strong>
                        <div style={{ fontSize: "11.5px", color: "#5a6376" }}>
                          {ws.subscription?.billingCycle || "monthly"} · {ws.subscription?.paymentMethod || "card"}
                        </div>
                      </td>
                      <td style={{ padding: "10px 12px", fontSize: "12.5px", color: "#2d3444" }}>
                        {ws.storesCount}/{ws.subscription?.maxStores ?? "—"} stores ·{" "}
                        {ws.membersCount}/{ws.subscription?.maxMembers ?? "—"} seats ·{" "}
                        {ws.monthlyOrdersCount}/{ws.subscription?.maxMonthlyOrders ?? "—"} orders
                      </td>
                      <td style={{ padding: "10px 12px" }}>
                        <div style={{ display: "flex", gap: "5px", flexWrap: "wrap" }}>
                          <Pill status={ws.status} />
                          {ws.subscription?.status && ws.subscription.status !== ws.status && (
                            <Pill status={ws.subscription.status} />
                          )}
                        </div>
                      </td>
                      <td style={{ padding: "10px 12px", fontSize: "12px", color: "#5a6376" }}>
                        {ws.subscription?.currentPeriodEnd
                          ? new Date(ws.subscription.currentPeriodEnd).toLocaleDateString(undefined, { dateStyle: "medium" })
                          : "—"}
                      </td>
                      <td style={{ padding: "10px 12px", textAlign: "right" }}>
                        <button type="button" className="shopifyRowBtn" onClick={() => openWorkspaceEditor(ws)}>
                          Manage
                        </button>
                      </td>
                    </tr>
                  ))}
                  {workspaces.length === 0 && (
                    <tr>
                      <td colSpan={6} style={{ padding: "28px", textAlign: "center", color: "#8a93a6" }}>
                        No matching brand workspaces found.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* TAB 2: INVOICES & BANK TRANSFER APPROVAL QUEUE */}
        {tab === "invoices" && (
          <section style={{ background: "#ffffff", border: "1px solid #e5e8f0", borderRadius: "12px", padding: "20px", display: "grid", gap: "14px" }}>
            <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
              {[
                { id: "all", label: "All Invoices" },
                { id: "under_review", label: "Pending Bank Transfers" },
                { id: "paid", label: "Paid" },
                { id: "pending", label: "Pending Card" },
                { id: "rejected", label: "Rejected" },
              ].map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setInvStatus(f.id)}
                  className={invStatus === f.id ? "shopifyBtnPrimary" : "shopifyBtnSecondary"}
                  style={{ padding: "6px 12px", fontSize: "12px" }}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <div style={{ overflowX: "auto" }}>
              <table className="adminTable" style={{ width: "100%", borderCollapse: "collapse", fontSize: "13px" }}>
                <thead>
                  <tr>
                    <th style={{ textAlign: "left", padding: "10px 12px" }}>Invoice &amp; Brand</th>
                    <th style={{ textAlign: "left", padding: "10px 12px" }}>Plan</th>
                    <th style={{ textAlign: "left", padding: "10px 12px" }}>Payment Proof</th>
                    <th style={{ textAlign: "right", padding: "10px 12px" }}>Amount</th>
                    <th style={{ textAlign: "left", padding: "10px 12px" }}>Status</th>
                    <th style={{ textAlign: "right", padding: "10px 12px" }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {invoices.map((inv) => (
                    <tr key={inv.id} style={{ borderBottom: "1px solid #eef1f7" }}>
                      <td style={{ padding: "10px 12px" }}>
                        <strong style={{ fontFamily: "monospace", fontSize: "12px" }}>{inv.invoiceNumber}</strong>
                        <div style={{ fontSize: "12.5px", color: "#11141c", fontWeight: 600 }}>{inv.workspaceName}</div>
                      </td>
                      <td style={{ padding: "10px 12px", textTransform: "capitalize" }}>
                        <strong>{inv.planCode}</strong> ({inv.billingCycle})
                      </td>
                      <td style={{ padding: "10px 12px", fontSize: "12px", color: "#2d3444" }}>
                        {inv.paymentMethod === "bank_transfer" ? (
                          <div>
                            <Landmark size={12} color="#2447c5" style={{ verticalAlign: "middle", marginRight: "4px" }} />
                            <strong>{inv.bankName}</strong> · Ref: <code>{inv.bankReference}</code>
                            <div style={{ color: "#5a6376" }}>Sender: {inv.bankSenderName || "—"}</div>
                            {inv.receiptUrl && (
                              <a href={inv.receiptUrl} target="_blank" rel="noreferrer" style={{ color: "#2447c5", fontWeight: 600 }}>
                                View Receipt →
                              </a>
                            )}
                          </div>
                        ) : (
                          <div>
                            <CreditCard size={12} color="#2447c5" style={{ verticalAlign: "middle", marginRight: "4px" }} />
                            Card {inv.cardLast4 ? `(${inv.cardBrand || "Card"} •••• ${inv.cardLast4})` : `(${inv.provider})`}
                          </div>
                        )}
                      </td>
                      <td style={{ padding: "10px 12px", textAlign: "right", fontWeight: 700 }}>
                        {formatMinor(inv.amountMinor, inv.currencyCode)}
                      </td>
                      <td style={{ padding: "10px 12px" }}>
                        <Pill status={inv.status} />
                      </td>
                      <td style={{ padding: "10px 12px", textAlign: "right" }}>
                        {(inv.status === "under_review" || inv.status === "pending") ? (
                          <div style={{ display: "inline-flex", gap: "6px" }}>
                            <button
                              type="button"
                              className="shopifyBtnPrimary"
                              disabled={busy}
                              onClick={() => handleReviewInvoice(inv, "approve")}
                              style={{ padding: "5px 10px", fontSize: "12px" }}
                            >
                              <CheckCircle2 size={13} /> Approve
                            </button>
                            <button
                              type="button"
                              className="shopifyRowBtn danger"
                              disabled={busy}
                              onClick={() => { setRejectingInvoice(inv); setRejectReason(""); }}
                              style={{ padding: "5px 10px", fontSize: "12px" }}
                            >
                              <XCircle size={13} /> Reject
                            </button>
                          </div>
                        ) : (
                          <span style={{ fontSize: "12px", color: "#8a93a6" }}>
                            {inv.paidAt ? new Date(inv.paidAt).toLocaleDateString() : inv.reviewedAt ? new Date(inv.reviewedAt).toLocaleDateString() : "—"}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                  {invoices.length === 0 && (
                    <tr>
                      <td colSpan={6} style={{ padding: "28px", textAlign: "center", color: "#8a93a6" }}>
                        No invoices found for this filter.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* TAB 3: PLATFORM BANK TRANSFER & CARD SETTINGS */}
        {tab === "settings" && (
          <form
            onSubmit={handleSaveBillingSettings}
            style={{
              background: "#ffffff",
              border: "1px solid #e5e8f0",
              borderRadius: "12px",
              padding: "22px",
              display: "grid",
              gap: "14px",
              maxWidth: "740px",
            }}
          >
            <div>
              <h3 style={{ margin: 0, fontSize: "16px", fontWeight: 700, color: "#11141c" }}>
                SaaS Payment Methods &amp; Official Bank Account
              </h3>
              <p style={{ margin: "4px 0 0", fontSize: "12.5px", color: "#5a6376" }}>
                These details are displayed to brands when they choose Bank Transfer inside Settings → Billing &amp; Plan.
              </p>
            </div>

            <div style={{ display: "flex", gap: "18px", flexWrap: "wrap", padding: "12px", background: "#f4f6fb", borderRadius: "10px", border: "1px solid #e5e8f0" }}>
              <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "13px", fontWeight: 600, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={billingSettings.cardGatewayEnabled}
                  onChange={(e) => setBillingSettings((s) => ({ ...s, cardGatewayEnabled: e.target.checked }))}
                />
                Enable Card Payments (Stripe / Direct Card)
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "13px", fontWeight: 600, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={billingSettings.bankTransferEnabled}
                  onChange={(e) => setBillingSettings((s) => ({ ...s, bankTransferEnabled: e.target.checked }))}
                />
                Enable Bank Transfer (Manual Verification)
              </label>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
              <label style={{ display: "grid", gap: "5px", fontSize: "12.5px", fontWeight: 600 }}>
                Account Title
                <input
                  className="shopifyInput"
                  required
                  value={billingSettings.bankAccountTitle}
                  onChange={(e) => setBillingSettings((s) => ({ ...s, bankAccountTitle: e.target.value }))}
                />
              </label>
              <label style={{ display: "grid", gap: "5px", fontSize: "12.5px", fontWeight: 600 }}>
                Bank Name
                <input
                  className="shopifyInput"
                  required
                  value={billingSettings.bankName}
                  onChange={(e) => setBillingSettings((s) => ({ ...s, bankName: e.target.value }))}
                />
              </label>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "12px" }}>
              <label style={{ display: "grid", gap: "5px", fontSize: "12.5px", fontWeight: 600 }}>
                Account Number
                <input
                  className="shopifyInput"
                  value={billingSettings.accountNumber}
                  onChange={(e) => setBillingSettings((s) => ({ ...s, accountNumber: e.target.value }))}
                  placeholder="01020304050607"
                />
              </label>
              <label style={{ display: "grid", gap: "5px", fontSize: "12.5px", fontWeight: 600 }}>
                IBAN
                <input
                  className="shopifyInput"
                  value={billingSettings.iban}
                  onChange={(e) => setBillingSettings((s) => ({ ...s, iban: e.target.value }))}
                  placeholder="PK00MEZN0000..."
                />
              </label>
              <label style={{ display: "grid", gap: "5px", fontSize: "12.5px", fontWeight: 600 }}>
                SWIFT / BIC
                <input
                  className="shopifyInput"
                  value={billingSettings.swiftBic}
                  onChange={(e) => setBillingSettings((s) => ({ ...s, swiftBic: e.target.value }))}
                  placeholder="MEZNPKKA"
                />
              </label>
            </div>

            <label style={{ display: "grid", gap: "5px", fontSize: "12.5px", fontWeight: 600 }}>
              Transfer Instructions Shown to Brands
              <textarea
                rows={3}
                className="shopifyInput"
                value={billingSettings.instructions}
                onChange={(e) => setBillingSettings((s) => ({ ...s, instructions: e.target.value }))}
              />
            </label>

            <div>
              <button type="submit" className="shopifyBtnPrimary" disabled={busy}>
                {busy ? "Saving..." : "Save Payment Configuration"}
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Workspace Governance Modal */}
      {editingWs && (
        <div
          onClick={(e) => { if (e.target === e.currentTarget) setEditingWs(null); }}
          style={{ position: "fixed", inset: 0, background: "rgba(17,20,28,0.5)", backdropFilter: "blur(3px)", zIndex: 10500, display: "grid", placeItems: "center", padding: "16px" }}
        >
          <form
            onSubmit={handleSaveWorkspaceGovernance}
            style={{ width: "min(480px, 100%)", background: "#ffffff", borderRadius: "14px", border: "1px solid #e5e8f0", padding: "22px", display: "grid", gap: "12px", boxShadow: "0 24px 60px rgba(17,20,28,0.22)" }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h3 style={{ margin: 0, fontSize: "17px", color: "#11141c" }}>Manage {editingWs.name}</h3>
              <button type="button" className="shopifyRowBtn" onClick={() => setEditingWs(null)}><X size={16} /></button>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
              <label style={{ display: "grid", gap: "4px", fontSize: "12.5px", fontWeight: 600 }}>
                Workspace Status
                <select className="shopifySelect" value={editForm.status} onChange={(e) => setEditForm((f) => ({ ...f, status: e.target.value }))}>
                  <option value="active">Active</option>
                  <option value="suspended">Suspended</option>
                </select>
              </label>
              <label style={{ display: "grid", gap: "4px", fontSize: "12.5px", fontWeight: 600 }}>
                Plan Tier
                <select className="shopifySelect" value={editForm.planCode} onChange={(e) => setEditForm((f) => ({ ...f, planCode: e.target.value }))}>
                  <option value="starter">Starter</option>
                  <option value="growth">Growth</option>
                  <option value="scale">Scale</option>
                  <option value="enterprise">Enterprise</option>
                </select>
              </label>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
              <label style={{ display: "grid", gap: "4px", fontSize: "12.5px", fontWeight: 600 }}>
                Subscription Status
                <select className="shopifySelect" value={editForm.subscriptionStatus} onChange={(e) => setEditForm((f) => ({ ...f, subscriptionStatus: e.target.value }))}>
                  <option value="active">Active</option>
                  <option value="trialing">Trialing</option>
                  <option value="past_due">Past Due</option>
                  <option value="cancelled">Cancelled</option>
                </select>
              </label>
              <label style={{ display: "grid", gap: "4px", fontSize: "12.5px", fontWeight: 600 }}>
                Extend Period (Days)
                <input
                  type="number"
                  min={1}
                  max={3650}
                  className="shopifyInput"
                  placeholder="e.g. 30"
                  value={editForm.extendDays}
                  onChange={(e) => setEditForm((f) => ({ ...f, extendDays: e.target.value }))}
                />
              </label>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "10px" }}>
              <label style={{ display: "grid", gap: "4px", fontSize: "12px", fontWeight: 600 }}>
                Max Stores
                <input type="number" min={1} className="shopifyInput" value={editForm.maxStores} onChange={(e) => setEditForm((f) => ({ ...f, maxStores: e.target.value }))} />
              </label>
              <label style={{ display: "grid", gap: "4px", fontSize: "12px", fontWeight: 600 }}>
                Max Seats
                <input type="number" min={1} className="shopifyInput" value={editForm.maxMembers} onChange={(e) => setEditForm((f) => ({ ...f, maxMembers: e.target.value }))} />
              </label>
              <label style={{ display: "grid", gap: "4px", fontSize: "12px", fontWeight: 600 }}>
                Orders/Mo
                <input type="number" min={50} className="shopifyInput" value={editForm.maxMonthlyOrders} onChange={(e) => setEditForm((f) => ({ ...f, maxMonthlyOrders: e.target.value }))} />
              </label>
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", paddingTop: "6px" }}>
              <button type="button" className="shopifyBtnSecondary" onClick={() => setEditingWs(null)}>Cancel</button>
              <button type="submit" className="shopifyBtnPrimary" disabled={busy}>{busy ? "Saving..." : "Save Overrides"}</button>
            </div>
          </form>
        </div>
      )}

      {/* Reject Bank Transfer Modal */}
      {rejectingInvoice && (
        <div
          onClick={(e) => { if (e.target === e.currentTarget) setRejectingInvoice(null); }}
          style={{ position: "fixed", inset: 0, background: "rgba(17,20,28,0.5)", backdropFilter: "blur(3px)", zIndex: 10500, display: "grid", placeItems: "center", padding: "16px" }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleReviewInvoice(rejectingInvoice, "reject", rejectReason);
            }}
            style={{ width: "min(440px, 100%)", background: "#ffffff", borderRadius: "14px", border: "1px solid #e5e8f0", padding: "22px", display: "grid", gap: "12px" }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h3 style={{ margin: 0, fontSize: "16px", color: "#11141c" }}>Reject Transfer {rejectingInvoice.invoiceNumber}</h3>
              <button type="button" className="shopifyRowBtn" onClick={() => setRejectingInvoice(null)}><X size={16} /></button>
            </div>
            <label style={{ display: "grid", gap: "5px", fontSize: "12.5px", fontWeight: 600 }}>
              Rejection Reason (shown to brand)
              <textarea
                rows={3}
                required
                className="shopifyInput"
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder="e.g. Reference number not found on bank statement or amount mismatch."
              />
            </label>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
              <button type="button" className="shopifyBtnSecondary" onClick={() => setRejectingInvoice(null)}>Cancel</button>
              <button type="submit" className="shopifyRowBtn danger" disabled={busy}>{busy ? "Rejecting..." : "Confirm Rejection"}</button>
            </div>
          </form>
        </div>
      )}
    </main>
  );
}
