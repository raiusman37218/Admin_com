"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Download,
  GitMerge,
  Mail,
  MapPin,
  MessageSquare,
  Phone,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Tag,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { apiFetch } from "../../lib/apiClient";
import { formatTenantMoney } from "../../lib/formatCurrency";

const SEGMENT_BADGE_STYLES = {
  VIP: { bg: "#fef3c7", color: "#92400e", border: "#fde68a" },
  "High Value": { bg: "#ede9fe", color: "#5b21b6", border: "#ddd6fe" },
  Returning: { bg: "#dbeafe", color: "#1e40af", border: "#bfdbfe" },
  New: { bg: "#f1f5f9", color: "#334155", border: "#e2e8f0" },
  "At-Risk COD": { bg: "#fee2e2", color: "#991b1b", border: "#fecaca" },
  "Inactive 60d+": { bg: "#ffedd5", color: "#9a3412", border: "#fed7aa" },
  Blocked: { bg: "#1e293b", color: "#f8fafc", border: "#0f172a" },
};

function RiskBadge({ score = 0, blocked = false }) {
  if (blocked) {
    return (
      <span style={{ display: "inline-flex", alignItems: "center", gap: "4px", padding: "2px 8px", borderRadius: "999px", fontSize: "11px", fontWeight: 700, background: "#0f172a", color: "#fff" }}>
        <Ban size={11} /> Blocked
      </span>
    );
  }
  const level = score >= 55 ? { label: `High (${score})`, bg: "#fef2f2", color: "#b91c1c", border: "#fecaca" }
    : score >= 25 ? { label: `Med (${score})`, bg: "#fffbeb", color: "#b45309", border: "#fde68a" }
    : { label: `Low (${score})`, bg: "#f0fdf4", color: "#15803d", border: "#bbf7d0" };
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: "4px", padding: "2px 8px", borderRadius: "999px", fontSize: "11px", fontWeight: 700, background: level.bg, color: level.color, border: `1px solid ${level.border}` }}>
      {score >= 55 ? <ShieldAlert size={11} /> : <ShieldCheck size={11} />}
      {level.label}
    </span>
  );
}

function downloadCsvFile(filename, headers, rows) {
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

export default function CustomersCrmWorkspace() {
  const [subTab, setSubTab] = useState("directory");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Directory state
  const [summary, setSummary] = useState({
    totalCustomers: 0,
    repeatBuyers: 0,
    vipCount: 0,
    atRiskCount: 0,
    blockedCount: 0,
    avgLtv: 0,
    duplicateClusters: 0,
    currencyCode: "USD",
  });
  const [customers, setCustomers] = useState([]);
  const [segmentFilter, setSegmentFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");

  // Segments & Duplicates & Subscribers
  const [segments, setSegments] = useState([]);
  const [duplicateGroups, setDuplicateGroups] = useState([]);
  const [subscribers, setSubscribers] = useState([]);

  // Create customer modal
  const [showAddModal, setShowAddModal] = useState(false);
  const [newForm, setNewForm] = useState({ fullName: "", email: "", phone: "", city: "", tags: "", notes: "", marketingOptIn: false });

  // Segment modal
  const [showSegModal, setShowSegModal] = useState(false);
  const [segForm, setSegForm] = useState({ name: "", description: "", minOrders: "", minLtv: "", maxCodReliability: "", minDaysInactive: "", requiredTag: "" });

  // Customer 360 Drawer
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [drawerTab, setDrawerTab] = useState("profile");
  const [profileData, setProfileData] = useState(null);
  const [editProfile, setEditProfile] = useState({
    fullName: "",
    email: "",
    phone: "",
    city: "",
    tagsText: "",
    notes: "",
    marketingOptIn: false,
    isBlocked: false,
    riskScore: 0,
    segmentOverride: "",
  });

  // Address form inside Drawer
  const [addrForm, setAddrForm] = useState({ label: "Home", fullName: "", phone: "", line1: "", line2: "", city: "", state: "", postalCode: "", isDefault: true });

  // Comms form inside Drawer
  const [commForm, setCommForm] = useState({ channel: "whatsapp", direction: "outbound", outcome: "info", summary: "" });

  const loadDirectory = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const qs = new URLSearchParams();
      if (segmentFilter !== "all") qs.set("segment", segmentFilter);
      if (searchQuery.trim()) qs.set("search", searchQuery.trim());
      const [dirRes, segRes] = await Promise.all([
        apiFetch(`/api/v1/customers/directory?${qs.toString()}`, { cache: "no-store" }),
        apiFetch("/api/v1/customers/segments", { cache: "no-store" }),
      ]);
      if (!dirRes.ok) {
        const d = await dirRes.json().catch(() => ({}));
        throw new Error(d?.error?.message || d?.error || "Unable to load customer CRM directory.");
      }
      const dirData = await dirRes.json();
      setSummary(dirData.summary || {});
      setCustomers(dirData.customers || []);
      if (segRes.ok) {
        const segData = await segRes.json();
        setSegments(segData.segments || []);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [segmentFilter, searchQuery]);

  const loadDuplicates = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await apiFetch("/api/v1/customers/duplicates", { cache: "no-store" });
      if (!res.ok) throw new Error("Unable to scan duplicate profiles.");
      const data = await res.json();
      setDuplicateGroups(data.groups || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadSubscribers = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await apiFetch("/api/v1/subscribers", { cache: "no-store" });
      if (!res.ok) throw new Error("Unable to load subscribers.");
      const data = await res.json();
      setSubscribers(data.subscribers || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (subTab === "directory" || subTab === "segments") {
      loadDirectory();
    } else if (subTab === "duplicates") {
      loadDuplicates();
    } else if (subTab === "subscribers") {
      loadSubscribers();
    }
  }, [subTab, loadDirectory, loadDuplicates, loadSubscribers]);

  async function openCustomer360(customerId) {
    setDrawerOpen(true);
    setDrawerLoading(true);
    setDrawerTab("profile");
    setError("");
    try {
      const res = await apiFetch(`/api/v1/customers/360/${customerId}`, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || data?.error || "Unable to load Customer 360.");
      setProfileData(data);
      const c = data.customer;
      setEditProfile({
        fullName: c.fullName || "",
        email: c.email || "",
        phone: c.phone || "",
        city: c.city || "",
        tagsText: Array.isArray(c.tags) ? c.tags.join(", ") : "",
        notes: c.notes || "",
        marketingOptIn: Boolean(c.marketingOptIn),
        isBlocked: Boolean(c.isBlocked),
        riskScore: Number(c.riskScore || 0),
        segmentOverride: c.segmentOverride || "",
      });
      setAddrForm((prev) => ({
        ...prev,
        fullName: c.fullName || "",
        phone: c.phone || "",
        city: c.city || "",
      }));
    } catch (err) {
      setError(err.message);
    } finally {
      setDrawerLoading(false);
    }
  }

  async function handleCreateCustomer(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const tags = newForm.tags
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const res = await apiFetch("/api/v1/customers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: newForm.fullName,
          email: newForm.email,
          phone: newForm.phone,
          city: newForm.city,
          tags,
          notes: newForm.notes,
          marketingOptIn: newForm.marketingOptIn,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || data?.error || "Unable to create customer.");
      setShowAddModal(false);
      setNewForm({ fullName: "", email: "", phone: "", city: "", tags: "", notes: "", marketingOptIn: false });
      setNotice("Customer created in CRM.");
      await loadDirectory();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveProfile(e) {
    e.preventDefault();
    if (!profileData?.customer?.id) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const tags = editProfile.tagsText
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const res = await apiFetch(`/api/v1/customers/${profileData.customer.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: editProfile.fullName,
          email: editProfile.email,
          phone: editProfile.phone,
          city: editProfile.city,
          tags,
          notes: editProfile.notes,
          marketingOptIn: editProfile.marketingOptIn,
          isBlocked: editProfile.isBlocked,
          riskScore: Number(editProfile.riskScore || 0),
          segmentOverride: editProfile.segmentOverride || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || data?.error || "Unable to save customer profile.");
      setNotice("Customer profile updated.");
      await openCustomer360(profileData.customer.id);
      await loadDirectory();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleBlock(cust) {
    setBusy(true);
    setError("");
    try {
      const res = await apiFetch(`/api/v1/customers/${cust.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isBlocked: !cust.isBlocked }),
      });
      if (!res.ok) throw new Error("Unable to update block status.");
      setNotice(cust.isBlocked ? `${cust.fullName} unblocked.` : `${cust.fullName} marked Blocked from COD.`);
      if (drawerOpen && profileData?.customer?.id === cust.id) {
        await openCustomer360(cust.id);
      }
      await loadDirectory();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteCustomer(cust) {
    if (!window.confirm(`Delete customer "${cust.fullName}"? Past orders will be kept unlinked.`)) return;
    setBusy(true);
    setError("");
    try {
      const res = await apiFetch(`/api/v1/customers/${cust.id}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error?.message || data?.error || "Unable to delete customer.");
      setDrawerOpen(false);
      setProfileData(null);
      setNotice(`Customer "${cust.fullName}" removed from CRM.`);
      await loadDirectory();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleAddAddress(e) {
    e.preventDefault();
    if (!profileData?.customer?.id) return;
    setBusy(true);
    setError("");
    try {
      const res = await apiFetch(`/api/v1/customers/${profileData.customer.id}/addresses`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(addrForm),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || data?.error || "Unable to add address.");
      setAddrForm({ label: "Shipping", fullName: profileData.customer.fullName || "", phone: profileData.customer.phone || "", line1: "", line2: "", city: "", state: "", postalCode: "", isDefault: false });
      setNotice("Address saved to address book.");
      await openCustomer360(profileData.customer.id);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSetDefaultAddress(addrId) {
    if (!profileData?.customer?.id) return;
    setBusy(true);
    try {
      const res = await apiFetch(`/api/v1/customers/${profileData.customer.id}/addresses/${addrId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isDefault: true }),
      });
      if (!res.ok) throw new Error("Unable to update default address.");
      await openCustomer360(profileData.customer.id);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteAddress(addrId) {
    if (!profileData?.customer?.id) return;
    setBusy(true);
    try {
      const res = await apiFetch(`/api/v1/customers/${profileData.customer.id}/addresses/${addrId}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Unable to delete address.");
      await openCustomer360(profileData.customer.id);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleLogCommunication(e) {
    e.preventDefault();
    if (!profileData?.customer?.id) return;
    setBusy(true);
    setError("");
    try {
      const res = await apiFetch(`/api/v1/customers/${profileData.customer.id}/communications`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(commForm),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || data?.error || "Unable to log communication.");
      setCommForm((p) => ({ ...p, summary: "" }));
      setNotice("Interaction logged to customer timeline.");
      await openCustomer360(profileData.customer.id);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveSegment(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const rules = {};
      if (segForm.minOrders !== "") rules.minOrders = Number(segForm.minOrders);
      if (segForm.minLtv !== "") rules.minLtv = Number(segForm.minLtv);
      if (segForm.maxCodReliability !== "") rules.maxCodReliability = Number(segForm.maxCodReliability);
      if (segForm.minDaysInactive !== "") rules.minDaysInactive = Number(segForm.minDaysInactive);
      if (segForm.requiredTag.trim()) rules.requiredTag = segForm.requiredTag.trim();

      const res = await apiFetch("/api/v1/customers/segments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: segForm.name, description: segForm.description, rules }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || data?.error || "Unable to create segment.");
      setShowSegModal(false);
      setSegForm({ name: "", description: "", minOrders: "", minLtv: "", maxCodReliability: "", minDaysInactive: "", requiredTag: "" });
      setNotice(`Segment "${data.segment.name}" saved.`);
      await loadDirectory();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteSegment(segId) {
    setBusy(true);
    try {
      const res = await apiFetch(`/api/v1/customers/segments/${segId}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Unable to delete segment.");
      await loadDirectory();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleMergeCluster(group) {
    const dupIds = group.duplicates.map((d) => d.id);
    if (!window.confirm(`Merge ${dupIds.length} duplicate profile(s) into primary "${group.primary.fullName}"? Orders, addresses, returns, and notes will be combined.`)) {
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await apiFetch("/api/v1/customers/merge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ primaryId: group.primary.id, duplicateIds: dupIds }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || data?.error || "Merge failed.");
      setNotice(`Merged ${data.mergedCount} duplicate profile(s) into "${group.primary.fullName}".`);
      await loadDuplicates();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteSubscriber(subId) {
    setBusy(true);
    try {
      const res = await apiFetch(`/api/v1/subscribers/${subId}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Unable to remove subscriber.");
      await loadSubscribers();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const cur = summary.currencyCode || "USD";
  const segmentChips = useMemo(() => {
    const base = [
      { key: "all", label: "All Customers", count: summary.totalCustomers },
      { key: "VIP", label: "VIP", count: summary.vipCount },
      { key: "Returning", label: "Returning", count: summary.repeatBuyers },
      { key: "At-Risk COD", label: "At-Risk COD", count: summary.atRiskCount },
      { key: "Blocked", label: "Blocked", count: summary.blockedCount },
    ];
    for (const seg of segments) {
      if (!seg.isSystem) {
        base.push({ key: seg.slug, label: seg.name, count: seg.customerCount });
      }
    }
    return base;
  }, [summary, segments]);

  return (
    <div style={{ display: "grid", gap: "18px" }}>
      {/* Header & Top Action Bar */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "12px" }}>
        <div>
          <h1 style={{ margin: 0, fontSize: "22px", fontWeight: 700, color: "#0f172a" }}>Customer CRM</h1>
          <p style={{ margin: "2px 0 0", fontSize: "13px", color: "#64748b" }}>
            360 buyer profiles, COD reliability &amp; risk intelligence, address books, communication logs, segments &amp; deduplication
          </p>
        </div>
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          <button
            type="button"
            className="shopifyRowBtn"
            onClick={() =>
              downloadCsvFile(
                "customers-crm.csv",
                ["Name", "Phone", "Email", "City", "Orders", "LTV", "COD Reliability %", "Risk Score", "Blocked", "Segments", "Tags"],
                customers.map((c) => [
                  c.fullName,
                  c.phone || "",
                  c.email || "",
                  c.city || "",
                  c.ordersCount,
                  c.lifetimeValue,
                  c.codReliabilityPct,
                  c.computedRiskScore,
                  c.isBlocked ? "Yes" : "No",
                  (c.computedSegments || []).join("; "),
                  (c.tags || []).join("; "),
                ]),
              )
            }
          >
            <Download size={14} /> Export CSV
          </button>
          <button type="button" className="shopifyBtnPrimary" onClick={() => setShowAddModal(true)}>
            <UserPlus size={14} /> Add Customer
          </button>
        </div>
      </div>

      {error && <div className="adminErrorBanner">{error}</div>}
      {notice && (
        <div style={{ background: "#f0fdf4", border: "1px solid #bbf7d0", color: "#166534", padding: "10px 14px", borderRadius: "8px", fontSize: "13px", fontWeight: 600 }}>
          {notice}
        </div>
      )}

      {/* Sub-navigation tabs */}
      <div style={{ display: "flex", gap: "8px", borderBottom: "1px solid #e2e8f0", paddingBottom: "10px", flexWrap: "wrap" }}>
        {[
          { id: "directory", label: `Directory (${summary.totalCustomers})`, icon: Users },
          { id: "segments", label: `Segments (${segments.length})`, icon: Tag },
          { id: "duplicates", label: `Duplicates & Merge (${summary.duplicateClusters || 0})`, icon: GitMerge },
          { id: "subscribers", label: "Newsletter Subscribers", icon: Mail },
        ].map((t) => {
          const Icon = t.icon;
          const active = subTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "6px",
                padding: "7px 14px",
                borderRadius: "8px",
                border: active ? "1px solid #4f46e5" : "1px solid #e2e8f0",
                background: active ? "#eef2ff" : "#fff",
                color: active ? "#3730a3" : "#475569",
                fontWeight: active ? 700 : 600,
                fontSize: "13px",
                cursor: "pointer",
              }}
            >
              <Icon size={14} /> {t.label}
            </button>
          );
        })}
      </div>

      {/* KPI Strip */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(175px, 1fr))", gap: "12px" }}>
        {[
          { label: "Total Customers", value: summary.totalCustomers, sub: `${summary.repeatBuyers} repeat buyers` },
          { label: "VIP Segment", value: summary.vipCount, sub: "High orders or LTV" },
          { label: "Average LTV", value: formatTenantMoney(summary.avgLtv, cur), sub: "Across CRM directory" },
          { label: "At-Risk COD", value: summary.atRiskCount, sub: `${summary.blockedCount} blocked buyers`, danger: summary.atRiskCount > 0 },
          { label: "Duplicate Alerts", value: summary.duplicateClusters || 0, sub: "Phone/email matches" },
        ].map((k) => (
          <div key={k.label} className="adminCard" style={{ padding: "14px 16px" }}>
            <div style={{ fontSize: "12px", color: "#64748b", fontWeight: 600 }}>{k.label}</div>
            <div style={{ fontSize: "22px", fontWeight: 800, color: k.danger ? "#b91c1c" : "#0f172a", marginTop: "4px" }}>{k.value}</div>
            <div style={{ fontSize: "11.5px", color: "#64748b", marginTop: "2px" }}>{k.sub}</div>
          </div>
        ))}
      </div>

      {/* TAB 1: DIRECTORY */}
      {subTab === "directory" && (
        <section className="adminCard" style={{ padding: "16px", display: "grid", gap: "14px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
            <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
              {segmentChips.map((chip) => (
                <button
                  key={chip.key}
                  type="button"
                  onClick={() => setSegmentFilter(chip.key)}
                  style={{
                    padding: "5px 11px",
                    borderRadius: "999px",
                    fontSize: "12px",
                    fontWeight: 600,
                    border: segmentFilter === chip.key ? "1px solid #0f172a" : "1px solid #e2e8f0",
                    background: segmentFilter === chip.key ? "#0f172a" : "#f8fafc",
                    color: segmentFilter === chip.key ? "#fff" : "#334155",
                    cursor: "pointer",
                  }}
                >
                  {chip.label} ({chip.count})
                </button>
              ))}
            </div>
            <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
              <div style={{ position: "relative" }}>
                <Search size={14} style={{ position: "absolute", left: "10px", top: "50%", transform: "translateY(-50%)", color: "#94a3b8" }} />
                <input
                  className="shopifyInput"
                  style={{ paddingLeft: "30px", width: "240px" }}
                  placeholder="Search name, phone, email, tag..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
              </div>
              <button type="button" className="shopifyRowBtn" onClick={loadDirectory} disabled={loading}>
                <RefreshCw size={13} /> Refresh
              </button>
            </div>
          </div>

          <div className="adminTableWrap">
            <table className="adminTable">
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>City</th>
                  <th>Orders</th>
                  <th>LTV / AOV</th>
                  <th>COD Reliability</th>
                  <th>Risk / Status</th>
                  <th>Segments</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {customers.length === 0 ? (
                  <tr>
                    <td colSpan={8} style={{ textAlign: "center", padding: "28px", color: "#64748b" }}>
                      {loading ? "Loading customer intelligence..." : "No customers match this filter."}
                    </td>
                  </tr>
                ) : (
                  customers.map((c) => (
                    <tr key={c.id}>
                      <td>
                        <button
                          type="button"
                          onClick={() => openCustomer360(c.id)}
                          style={{ background: "none", border: "none", padding: 0, textAlign: "left", cursor: "pointer", fontWeight: 700, color: "#1d4ed8", fontSize: "13.5px" }}
                        >
                          {c.fullName}
                        </button>
                        <div style={{ fontSize: "11.5px", color: "#64748b" }}>
                          {c.phone || "No phone"} {c.email ? `· ${c.email}` : ""}
                        </div>
                      </td>
                      <td>{c.city || "—"}</td>
                      <td>
                        <b>{c.ordersCount}</b>
                        <div style={{ fontSize: "11px", color: "#64748b" }}>
                          {c.deliveredCount} deliv · {c.rtoOrReturnedCount} ret
                        </div>
                      </td>
                      <td>
                        <b>{formatTenantMoney(c.lifetimeValue, cur)}</b>
                        <div style={{ fontSize: "11px", color: "#64748b" }}>AOV {formatTenantMoney(c.avgOrderValue, cur)}</div>
                      </td>
                      <td>
                        <span style={{ fontWeight: 700, color: c.codReliabilityPct < 70 ? "#b91c1c" : "#15803d" }}>
                          {c.codReliabilityPct}%
                        </span>
                        <div style={{ fontSize: "11px", color: "#64748b" }}>{c.codOrdersCount} COD order(s)</div>
                      </td>
                      <td><RiskBadge score={c.computedRiskScore} blocked={c.isBlocked} /></td>
                      <td>
                        <div style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}>
                          {(c.computedSegments || []).slice(0, 3).map((seg) => {
                            const st = SEGMENT_BADGE_STYLES[seg] || { bg: "#f1f5f9", color: "#334155", border: "#e2e8f0" };
                            return (
                              <span key={seg} style={{ padding: "2px 7px", borderRadius: "6px", fontSize: "11px", fontWeight: 600, background: st.bg, color: st.color, border: `1px solid ${st.border}` }}>
                                {seg}
                              </span>
                            );
                          })}
                        </div>
                      </td>
                      <td>
                        <div style={{ display: "flex", gap: "6px" }}>
                          <button type="button" className="shopifyRowBtn primary" onClick={() => openCustomer360(c.id)}>
                            360 View
                          </button>
                          <button type="button" className="shopifyRowBtn" disabled={busy} onClick={() => handleToggleBlock(c)}>
                            {c.isBlocked ? "Unblock" : "Block"}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* TAB 2: SEGMENTS */}
      {subTab === "segments" && (
        <section className="adminCard" style={{ padding: "18px", display: "grid", gap: "14px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div>
              <h2 style={{ margin: 0, fontSize: "17px" }}>Customer Segments (System &amp; Custom Rules)</h2>
              <small style={{ color: "#64748b" }}>Click any segment to filter the Customer CRM directory</small>
            </div>
            <button type="button" className="shopifyBtnPrimary" onClick={() => setShowSegModal(true)}>
              <Plus size={14} /> Create Custom Segment
            </button>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: "12px" }}>
            {segments.map((seg) => (
              <div key={seg.id} className="adminCard" style={{ padding: "14px", border: "1px solid #e2e8f0", display: "grid", gap: "8px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "start" }}>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: "14.5px", color: "#0f172a" }}>{seg.name}</div>
                    <div style={{ fontSize: "12px", color: "#64748b" }}>{seg.description || "Custom dynamic rule"}</div>
                  </div>
                  <span style={{ padding: "2px 8px", borderRadius: "999px", fontSize: "12px", fontWeight: 700, background: "#eef2ff", color: "#3730a3" }}>
                    {seg.customerCount}
                  </span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: "4px" }}>
                  <button
                    type="button"
                    className="shopifyRowBtn primary"
                    onClick={() => {
                      setSegmentFilter(seg.isSystem ? seg.name : seg.slug);
                      setSubTab("directory");
                    }}
                  >
                    View Customers
                  </button>
                  {!seg.isSystem && (
                    <button type="button" className="shopifyRowBtn danger" disabled={busy} onClick={() => handleDeleteSegment(seg.id)}>
                      <Trash2 size={12} /> Delete
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* TAB 3: DUPLICATES & MERGE */}
      {subTab === "duplicates" && (
        <section className="adminCard" style={{ padding: "18px", display: "grid", gap: "14px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div>
              <h2 style={{ margin: 0, fontSize: "17px", display: "flex", alignItems: "center", gap: "7px" }}>
                <GitMerge size={17} /> Duplicate Detection &amp; 1-Click Profile Merge
              </h2>
              <small style={{ color: "#64748b" }}>Profiles sharing normalized phone numbers or email addresses across orders</small>
            </div>
            <button type="button" className="shopifyRowBtn" onClick={loadDuplicates} disabled={loading}>
              <RefreshCw size={13} /> Rescan
            </button>
          </div>
          {duplicateGroups.length === 0 ? (
            <div style={{ padding: "32px", textAlign: "center", color: "#15803d", background: "#f0fdf4", borderRadius: "10px", fontWeight: 600 }}>
              <CheckCircle2 size={20} style={{ display: "inline", marginRight: "6px", verticalAlign: "middle" }} />
              Zero duplicate customer profiles detected.
            </div>
          ) : (
            <div style={{ display: "grid", gap: "12px" }}>
              {duplicateGroups.map((g, idx) => (
                <div key={`${g.matchType}-${g.matchKey}-${idx}`} className="adminCard" style={{ padding: "14px", border: "1px solid #fde68a", background: "#fffbeb" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "10px", flexWrap: "wrap", gap: "8px" }}>
                    <div style={{ fontWeight: 700, fontSize: "13.5px", color: "#92400e" }}>
                      <AlertTriangle size={14} style={{ display: "inline", marginRight: "5px", verticalAlign: "middle" }} />
                      Matched on {g.matchType.toUpperCase()}: <code>{g.matchKey}</code>
                    </div>
                    <button type="button" className="shopifyBtnPrimary" disabled={busy} onClick={() => handleMergeCluster(g)}>
                      <GitMerge size={13} /> Merge {g.duplicates.length} into Primary
                    </button>
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "10px" }}>
                    <div style={{ background: "#fff", padding: "10px", borderRadius: "8px", border: "2px solid #22c55e" }}>
                      <div style={{ fontSize: "11px", fontWeight: 700, color: "#15803d" }}>PRIMARY (KEEP)</div>
                      <div style={{ fontWeight: 700, marginTop: "2px" }}>{g.primary.fullName}</div>
                      <div style={{ fontSize: "12px", color: "#64748b" }}>{g.primary.phone || "—"} · {g.primary.email || "—"}</div>
                      <div style={{ fontSize: "12px", marginTop: "4px" }}>Orders: <b>{g.primary.ordersCount}</b> · City: {g.primary.city || "—"}</div>
                    </div>
                    {g.duplicates.map((d) => (
                      <div key={d.id} style={{ background: "#fff", padding: "10px", borderRadius: "8px", border: "1px solid #e2e8f0" }}>
                        <div style={{ fontSize: "11px", fontWeight: 700, color: "#b45309" }}>DUPLICATE (MERGE &amp; REMOVE)</div>
                        <div style={{ fontWeight: 700, marginTop: "2px" }}>{d.fullName}</div>
                        <div style={{ fontSize: "12px", color: "#64748b" }}>{d.phone || "—"} · {d.email || "—"}</div>
                        <div style={{ fontSize: "12px", marginTop: "4px" }}>Orders: <b>{d.ordersCount}</b> · City: {d.city || "—"}</div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* TAB 4: SUBSCRIBERS */}
      {subTab === "subscribers" && (
        <section className="adminCard" style={{ padding: "18px", display: "grid", gap: "12px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <h2 style={{ margin: 0, fontSize: "17px" }}>Newsletter Subscribers ({subscribers.length})</h2>
            <button
              type="button"
              className="shopifyRowBtn"
              onClick={() =>
                downloadCsvFile(
                  "newsletter-subscribers.csv",
                  ["Email", "Source", "Status", "Subscribed At"],
                  subscribers.map((s) => [s.email, s.source || "storefront", s.status || "subscribed", s.createdAt]),
                )
              }
            >
              <Download size={13} /> Export CSV
            </button>
          </div>
          <div className="adminTableWrap">
            <table className="adminTable">
              <thead>
                <tr><th>Email</th><th>Source</th><th>Status</th><th>Date</th><th>Actions</th></tr>
              </thead>
              <tbody>
                {subscribers.length === 0 ? (
                  <tr><td colSpan={5} style={{ textAlign: "center", padding: "24px", color: "#64748b" }}>No newsletter subscribers yet.</td></tr>
                ) : (
                  subscribers.map((s) => (
                    <tr key={s.id}>
                      <td><b>{s.email}</b></td>
                      <td>{s.source || "storefront"}</td>
                      <td><span className="statusBadge activeStatus">{s.status || "subscribed"}</span></td>
                      <td>{new Date(s.createdAt).toLocaleDateString()}</td>
                      <td>
                        <button type="button" className="shopifyRowBtn danger" disabled={busy} onClick={() => handleDeleteSubscriber(s.id)}>
                          <Trash2 size={12} /> Remove
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* ADD CUSTOMER MODAL */}
      {showAddModal && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,0.5)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }}>
          <form onSubmit={handleCreateCustomer} className="adminCard" style={{ width: "100%", maxWidth: "480px", padding: "20px", display: "grid", gap: "12px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h3 style={{ margin: 0 }}>New Customer Profile</h3>
              <button type="button" className="shopifyRowBtn" onClick={() => setShowAddModal(false)}><X size={14} /></button>
            </div>
            <label className="shopifyFieldLabel">Full Name *
              <input className="shopifyInput" required value={newForm.fullName} onChange={(e) => setNewForm((p) => ({ ...p, fullName: e.target.value }))} />
            </label>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
              <label className="shopifyFieldLabel">Phone
                <input className="shopifyInput" value={newForm.phone} onChange={(e) => setNewForm((p) => ({ ...p, phone: e.target.value }))} />
              </label>
              <label className="shopifyFieldLabel">Email
                <input className="shopifyInput" type="email" value={newForm.email} onChange={(e) => setNewForm((p) => ({ ...p, email: e.target.value }))} />
              </label>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
              <label className="shopifyFieldLabel">City
                <input className="shopifyInput" value={newForm.city} onChange={(e) => setNewForm((p) => ({ ...p, city: e.target.value }))} />
              </label>
              <label className="shopifyFieldLabel">Tags (comma separated)
                <input className="shopifyInput" placeholder="vip, wholesale" value={newForm.tags} onChange={(e) => setNewForm((p) => ({ ...p, tags: e.target.value }))} />
              </label>
            </div>
            <label className="shopifyFieldLabel">Internal Notes
              <textarea className="shopifyInput" rows={2} value={newForm.notes} onChange={(e) => setNewForm((p) => ({ ...p, notes: e.target.value }))} />
            </label>
            <label style={{ display: "flex", gap: "8px", alignItems: "center", fontSize: "13px" }}>
              <input type="checkbox" checked={newForm.marketingOptIn} onChange={(e) => setNewForm((p) => ({ ...p, marketingOptIn: e.target.checked }))} />
              Marketing / WhatsApp Opt-In
            </label>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
              <button type="button" className="shopifyRowBtn" onClick={() => setShowAddModal(false)}>Cancel</button>
              <button type="submit" className="shopifyBtnPrimary" disabled={busy}>{busy ? "Saving..." : "Create Customer"}</button>
            </div>
          </form>
        </div>
      )}

      {/* CUSTOM SEGMENT MODAL */}
      {showSegModal && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,0.5)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }}>
          <form onSubmit={handleSaveSegment} className="adminCard" style={{ width: "100%", maxWidth: "460px", padding: "20px", display: "grid", gap: "12px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h3 style={{ margin: 0 }}>Create Custom Customer Segment</h3>
              <button type="button" className="shopifyRowBtn" onClick={() => setShowSegModal(false)}><X size={14} /></button>
            </div>
            <label className="shopifyFieldLabel">Segment Name *
              <input className="shopifyInput" required placeholder="e.g. High Value Lahore" value={segForm.name} onChange={(e) => setSegForm((p) => ({ ...p, name: e.target.value }))} />
            </label>
            <label className="shopifyFieldLabel">Description
              <input className="shopifyInput" value={segForm.description} onChange={(e) => setSegForm((p) => ({ ...p, description: e.target.value }))} />
            </label>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
              <label className="shopifyFieldLabel">Min Orders
                <input className="shopifyInput" type="number" min="0" value={segForm.minOrders} onChange={(e) => setSegForm((p) => ({ ...p, minOrders: e.target.value }))} />
              </label>
              <label className="shopifyFieldLabel">Min LTV ({cur})
                <input className="shopifyInput" type="number" min="0" value={segForm.minLtv} onChange={(e) => setSegForm((p) => ({ ...p, minLtv: e.target.value }))} />
              </label>
              <label className="shopifyFieldLabel">Max COD Reliability %
                <input className="shopifyInput" type="number" min="0" max="100" value={segForm.maxCodReliability} onChange={(e) => setSegForm((p) => ({ ...p, maxCodReliability: e.target.value }))} />
              </label>
              <label className="shopifyFieldLabel">Min Days Inactive
                <input className="shopifyInput" type="number" min="0" value={segForm.minDaysInactive} onChange={(e) => setSegForm((p) => ({ ...p, minDaysInactive: e.target.value }))} />
              </label>
            </div>
            <label className="shopifyFieldLabel">Required Tag (optional)
              <input className="shopifyInput" placeholder="e.g. wholesale" value={segForm.requiredTag} onChange={(e) => setSegForm((p) => ({ ...p, requiredTag: e.target.value }))} />
            </label>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
              <button type="button" className="shopifyRowBtn" onClick={() => setShowSegModal(false)}>Cancel</button>
              <button type="submit" className="shopifyBtnPrimary" disabled={busy}>{busy ? "Saving..." : "Save Segment"}</button>
            </div>
          </form>
        </div>
      )}

      {/* CUSTOMER 360 SLIDE-OVER DRAWER */}
      {drawerOpen && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,0.45)", zIndex: 1050, display: "flex", justifyContent: "flex-end" }}>
          <div style={{ width: "100%", maxWidth: "680px", background: "#fff", height: "100%", overflowY: "auto", padding: "22px", display: "grid", alignContent: "start", gap: "16px", boxShadow: "-8px 0 30px rgba(15,23,42,0.18)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "start", gap: "10px", borderBottom: "1px solid #e2e8f0", paddingBottom: "12px" }}>
              <div>
                <h2 style={{ margin: 0, fontSize: "20px", display: "flex", alignItems: "center", gap: "8px" }}>
                  {profileData?.customer?.fullName || "Customer 360"}
                  {profileData?.customer && (
                    <RiskBadge score={profileData.customer.computedRiskScore} blocked={profileData.customer.isBlocked} />
                  )}
                </h2>
                {profileData?.customer && (
                  <div style={{ display: "flex", gap: "12px", flexWrap: "wrap", marginTop: "6px", fontSize: "12.5px", color: "#475569" }}>
                    {profileData.customer.phone && (
                      <a href={`tel:${profileData.customer.phone}`} style={{ color: "#1d4ed8", textDecoration: "none", display: "inline-flex", alignItems: "center", gap: "4px" }}>
                        <Phone size={12} /> {profileData.customer.phone}
                      </a>
                    )}
                    {profileData.customer.email && (
                      <a href={`mailto:${profileData.customer.email}`} style={{ color: "#1d4ed8", textDecoration: "none", display: "inline-flex", alignItems: "center", gap: "4px" }}>
                        <Mail size={12} /> {profileData.customer.email}
                      </a>
                    )}
                    <span><MapPin size={12} style={{ display: "inline" }} /> {profileData.customer.city || "No city"}</span>
                  </div>
                )}
              </div>
              <div style={{ display: "flex", gap: "6px" }}>
                {profileData?.customer && (
                  <>
                    <button type="button" className="shopifyRowBtn" disabled={busy} onClick={() => handleToggleBlock(profileData.customer)}>
                      {profileData.customer.isBlocked ? "Unblock" : "Block COD"}
                    </button>
                    <button type="button" className="shopifyRowBtn danger" disabled={busy} onClick={() => handleDeleteCustomer(profileData.customer)}>
                      <Trash2 size={13} />
                    </button>
                  </>
                )}
                <button type="button" className="shopifyRowBtn" onClick={() => setDrawerOpen(false)}><X size={15} /></button>
              </div>
            </div>

            {drawerLoading || !profileData ? (
              <div style={{ padding: "40px", textAlign: "center", color: "#64748b" }}>Loading Customer 360 intelligence...</div>
            ) : (
              <>
                {/* 360 Financial & Reliability Strip */}
                <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "10px" }}>
                  {[
                    { label: "Orders", val: profileData.customer.ordersCount },
                    { label: "Net LTV", val: formatTenantMoney(profileData.customer.netLtv, profileData.customer.currencyCode || cur) },
                    { label: "COD Reliability", val: `${profileData.customer.codReliabilityPct}%` },
                    { label: "Refunded", val: formatTenantMoney(profileData.customer.totalRefunded, profileData.customer.currencyCode || cur) },
                  ].map((s) => (
                    <div key={s.label} style={{ background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: "8px", padding: "10px" }}>
                      <div style={{ fontSize: "11px", color: "#64748b" }}>{s.label}</div>
                      <div style={{ fontSize: "16px", fontWeight: 800, color: "#0f172a" }}>{s.val}</div>
                    </div>
                  ))}
                </div>

                {/* Drawer Tabs */}
                <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", borderBottom: "1px solid #e2e8f0", paddingBottom: "8px" }}>
                  {[
                    { id: "profile", label: "Profile & Risk" },
                    { id: "addresses", label: `Addresses (${profileData.addresses?.length || 0})` },
                    { id: "orders", label: `Orders (${profileData.orders?.length || 0}) & Returns (${profileData.returns?.length || 0})` },
                    { id: "comms", label: `Comms Log (${profileData.communications?.length || 0})` },
                  ].map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setDrawerTab(t.id)}
                      style={{
                        padding: "6px 12px",
                        borderRadius: "7px",
                        fontSize: "12.5px",
                        fontWeight: drawerTab === t.id ? 700 : 600,
                        border: drawerTab === t.id ? "1px solid #4f46e5" : "1px solid #e2e8f0",
                        background: drawerTab === t.id ? "#eef2ff" : "#fff",
                        color: drawerTab === t.id ? "#3730a3" : "#475569",
                        cursor: "pointer",
                      }}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>

                {/* Drawer Tab: Profile */}
                {drawerTab === "profile" && (
                  <form onSubmit={handleSaveProfile} style={{ display: "grid", gap: "12px" }}>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
                      <label className="shopifyFieldLabel">Full Name
                        <input className="shopifyInput" required value={editProfile.fullName} onChange={(e) => setEditProfile((p) => ({ ...p, fullName: e.target.value }))} />
                      </label>
                      <label className="shopifyFieldLabel">Phone
                        <input className="shopifyInput" value={editProfile.phone} onChange={(e) => setEditProfile((p) => ({ ...p, phone: e.target.value }))} />
                      </label>
                      <label className="shopifyFieldLabel">Email
                        <input className="shopifyInput" type="email" value={editProfile.email} onChange={(e) => setEditProfile((p) => ({ ...p, email: e.target.value }))} />
                      </label>
                      <label className="shopifyFieldLabel">Primary City
                        <input className="shopifyInput" value={editProfile.city} onChange={(e) => setEditProfile((p) => ({ ...p, city: e.target.value }))} />
                      </label>
                      <label className="shopifyFieldLabel">Manual Risk Override (0-100)
                        <input className="shopifyInput" type="number" min="0" max="100" value={editProfile.riskScore} onChange={(e) => setEditProfile((p) => ({ ...p, riskScore: Number(e.target.value) }))} />
                      </label>
                      <label className="shopifyFieldLabel">Segment Override
                        <select className="shopifyInput" value={editProfile.segmentOverride} onChange={(e) => setEditProfile((p) => ({ ...p, segmentOverride: e.target.value }))}>
                          <option value="">Auto (Rule Based)</option>
                          <option value="VIP">VIP</option>
                          <option value="Wholesale">Wholesale</option>
                          <option value="Priority">Priority</option>
                          <option value="High Risk">High Risk</option>
                        </select>
                      </label>
                    </div>
                    <label className="shopifyFieldLabel">Tags (comma separated)
                      <input className="shopifyInput" value={editProfile.tagsText} onChange={(e) => setEditProfile((p) => ({ ...p, tagsText: e.target.value }))} />
                    </label>
                    <label className="shopifyFieldLabel">CRM Notes
                      <textarea className="shopifyInput" rows={3} value={editProfile.notes} onChange={(e) => setEditProfile((p) => ({ ...p, notes: e.target.value }))} />
                    </label>
                    <div style={{ display: "flex", gap: "16px", flexWrap: "wrap" }}>
                      <label style={{ display: "flex", gap: "6px", alignItems: "center", fontSize: "13px" }}>
                        <input type="checkbox" checked={editProfile.marketingOptIn} onChange={(e) => setEditProfile((p) => ({ ...p, marketingOptIn: e.target.checked }))} />
                        Marketing Opt-In
                      </label>
                      <label style={{ display: "flex", gap: "6px", alignItems: "center", fontSize: "13px", color: "#b91c1c", fontWeight: 600 }}>
                        <input type="checkbox" checked={editProfile.isBlocked} onChange={(e) => setEditProfile((p) => ({ ...p, isBlocked: e.target.checked }))} />
                        Block from COD Checkout
                      </label>
                    </div>
                    <div>
                      <button type="submit" className="shopifyBtnPrimary" disabled={busy}>{busy ? "Saving..." : "Save Profile Changes"}</button>
                    </div>
                  </form>
                )}

                {/* Drawer Tab: Multi-Address Book */}
                {drawerTab === "addresses" && (
                  <div style={{ display: "grid", gap: "14px" }}>
                    <div style={{ display: "grid", gap: "8px" }}>
                      {(profileData.addresses || []).length === 0 ? (
                        <div style={{ padding: "14px", background: "#f8fafc", borderRadius: "8px", color: "#64748b", fontSize: "13px" }}>
                          No saved addresses yet. Add a shipping or billing address below.
                        </div>
                      ) : (
                        profileData.addresses.map((addr) => (
                          <div key={addr.id} style={{ padding: "12px", border: addr.isDefault ? "1.5px solid #4f46e5" : "1px solid #e2e8f0", borderRadius: "8px", display: "flex", justifyContent: "space-between", alignItems: "start", gap: "10px" }}>
                            <div>
                              <div style={{ fontWeight: 700, fontSize: "13.5px" }}>
                                {addr.label} — {addr.fullName}
                                {addr.isDefault && <span className="statusBadge activeStatus" style={{ marginLeft: "6px" }}>Default</span>}
                              </div>
                              <div style={{ fontSize: "12.5px", color: "#334155", marginTop: "2px" }}>
                                {addr.line1}{addr.line2 ? `, ${addr.line2}` : ""}, {addr.city} {addr.state} {addr.postalCode}
                              </div>
                              <div style={{ fontSize: "11.5px", color: "#64748b" }}>{addr.phone}</div>
                            </div>
                            <div style={{ display: "flex", gap: "6px" }}>
                              {!addr.isDefault && (
                                <button type="button" className="shopifyRowBtn" disabled={busy} onClick={() => handleSetDefaultAddress(addr.id)}>
                                  Set Default
                                </button>
                              )}
                              <button type="button" className="shopifyRowBtn danger" disabled={busy} onClick={() => handleDeleteAddress(addr.id)}>
                                <Trash2 size={12} />
                              </button>
                            </div>
                          </div>
                        ))
                      )}
                    </div>

                    <form onSubmit={handleAddAddress} style={{ borderTop: "1px solid #e2e8f0", paddingTop: "12px", display: "grid", gap: "10px" }}>
                      <h4 style={{ margin: 0, fontSize: "14px" }}>Add Address</h4>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "8px" }}>
                        <input className="shopifyInput" required placeholder="Label (Home/Office)" value={addrForm.label} onChange={(e) => setAddrForm((p) => ({ ...p, label: e.target.value }))} />
                        <input className="shopifyInput" required placeholder="Recipient Name" value={addrForm.fullName} onChange={(e) => setAddrForm((p) => ({ ...p, fullName: e.target.value }))} />
                        <input className="shopifyInput" placeholder="Phone" value={addrForm.phone} onChange={(e) => setAddrForm((p) => ({ ...p, phone: e.target.value }))} />
                      </div>
                      <input className="shopifyInput" required placeholder="Street Address *" value={addrForm.line1} onChange={(e) => setAddrForm((p) => ({ ...p, line1: e.target.value }))} />
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "8px" }}>
                        <input className="shopifyInput" required placeholder="City *" value={addrForm.city} onChange={(e) => setAddrForm((p) => ({ ...p, city: e.target.value }))} />
                        <input className="shopifyInput" placeholder="State/Province" value={addrForm.state} onChange={(e) => setAddrForm((p) => ({ ...p, state: e.target.value }))} />
                        <input className="shopifyInput" placeholder="Postal Code" value={addrForm.postalCode} onChange={(e) => setAddrForm((p) => ({ ...p, postalCode: e.target.value }))} />
                      </div>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <label style={{ fontSize: "12.5px", display: "flex", gap: "6px", alignItems: "center" }}>
                          <input type="checkbox" checked={addrForm.isDefault} onChange={(e) => setAddrForm((p) => ({ ...p, isDefault: e.target.checked }))} /> Default shipping address
                        </label>
                        <button type="submit" className="shopifyBtnPrimary" disabled={busy}>+ Save Address</button>
                      </div>
                    </form>
                  </div>
                )}

                {/* Drawer Tab: Orders & Returns */}
                {drawerTab === "orders" && (
                  <div style={{ display: "grid", gap: "14px" }}>
                    <h4 style={{ margin: 0, fontSize: "14px" }}>Orders ({profileData.orders?.length || 0})</h4>
                    {(profileData.orders || []).length === 0 ? (
                      <div style={{ fontSize: "13px", color: "#64748b" }}>No orders linked to this customer yet.</div>
                    ) : (
                      <div style={{ display: "grid", gap: "8px" }}>
                        {profileData.orders.map((o) => (
                          <div key={o.id} style={{ padding: "10px 12px", border: "1px solid #e2e8f0", borderRadius: "8px" }}>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                              <div>
                                <b>#{o.orderNumber}</b>{" "}
                                <span className="statusBadge">{o.orderStatus}</span>
                                <span style={{ fontSize: "11.5px", color: "#64748b", marginLeft: "6px" }}>
                                  {new Date(o.createdAt).toLocaleDateString()} · {o.paymentMethod}
                                </span>
                              </div>
                              <b>{formatTenantMoney(o.total, o.currencyCode || cur)}</b>
                            </div>
                            {o.items?.length > 0 && (
                              <div style={{ fontSize: "12px", color: "#475569", marginTop: "4px" }}>
                                {o.items.map((it) => `${it.title} ×${it.quantity}`).join(", ")}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    {(profileData.returns || []).length > 0 && (
                      <>
                        <h4 style={{ margin: "6px 0 0", fontSize: "14px" }}>Returns &amp; Refunds</h4>
                        {profileData.returns.map((r) => (
                          <div key={r.id} style={{ padding: "10px 12px", border: "1px solid #fecaca", background: "#fef2f2", borderRadius: "8px", fontSize: "12.5px" }}>
                            <b>{r.rmaNumber || "RMA"}</b> · Status: <b>{r.returnStatus}</b> · Refund: <b>{formatTenantMoney(r.refundAmount, cur)}</b>
                            {r.returnReason && <div style={{ color: "#64748b" }}>{r.returnReason}</div>}
                          </div>
                        ))}
                      </>
                    )}
                  </div>
                )}

                {/* Drawer Tab: Communications Log */}
                {drawerTab === "comms" && (
                  <div style={{ display: "grid", gap: "14px" }}>
                    <form onSubmit={handleLogCommunication} style={{ background: "#f8fafc", padding: "12px", borderRadius: "8px", border: "1px solid #e2e8f0", display: "grid", gap: "8px" }}>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "8px" }}>
                        <select className="shopifyInput" value={commForm.channel} onChange={(e) => setCommForm((p) => ({ ...p, channel: e.target.value }))}>
                          <option value="whatsapp">WhatsApp</option>
                          <option value="call">Phone Call</option>
                          <option value="sms">SMS</option>
                          <option value="email">Email</option>
                          <option value="note">Internal Note</option>
                        </select>
                        <select className="shopifyInput" value={commForm.direction} onChange={(e) => setCommForm((p) => ({ ...p, direction: e.target.value }))}>
                          <option value="outbound">Outbound</option>
                          <option value="inbound">Inbound</option>
                          <option value="internal">Internal</option>
                        </select>
                        <select className="shopifyInput" value={commForm.outcome} onChange={(e) => setCommForm((p) => ({ ...p, outcome: e.target.value }))}>
                          <option value="info">Info / Follow-up</option>
                          <option value="confirmed">Confirmed</option>
                          <option value="no_answer">No Answer</option>
                          <option value="callback">Callback Requested</option>
                          <option value="rejected">Rejected</option>
                        </select>
                      </div>
                      <div style={{ display: "flex", gap: "8px" }}>
                        <input className="shopifyInput" required placeholder="Log summary of call, WhatsApp chat, or support note..." value={commForm.summary} onChange={(e) => setCommForm((p) => ({ ...p, summary: e.target.value }))} />
                        <button type="submit" className="shopifyBtnPrimary" disabled={busy}><MessageSquare size={13} /> Log</button>
                      </div>
                    </form>

                    <div style={{ display: "grid", gap: "8px" }}>
                      {(profileData.communications || []).length === 0 ? (
                        <div style={{ fontSize: "13px", color: "#64748b" }}>No logged interactions yet.</div>
                      ) : (
                        profileData.communications.map((cm) => (
                          <div key={cm.id} style={{ padding: "10px 12px", border: "1px solid #e2e8f0", borderRadius: "8px" }}>
                            <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11.5px", color: "#64748b" }}>
                              <span><b style={{ textTransform: "uppercase", color: "#3730a3" }}>{cm.channel}</b> · {cm.direction} · {cm.outcome}</span>
                              <span>{new Date(cm.createdAt).toLocaleString()}</span>
                            </div>
                            <div style={{ fontSize: "13px", marginTop: "4px", color: "#0f172a" }}>{cm.summary}</div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
