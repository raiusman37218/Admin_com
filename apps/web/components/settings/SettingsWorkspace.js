"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  Building2,
  Check,
  Copy,
  CreditCard,
  History,
  KeyRound,
  Loader2,
  Mail,
  Palette,
  Plus,
  RefreshCw,
  Shield,
  Sliders,
  Store,
  Target,
  Trash2,
  Truck,
  UserPlus,
  Users,
} from "lucide-react";
import { apiFetch, extractApiError } from "../../lib/apiClient";
import { useTenant } from "../../lib/tenantContext";
import { DEFAULT_STORE_SETTINGS } from "../../data/storeSettings";
import BackendHealthPanel from "./BackendHealthPanel";
import BillingSettingsPanel from "./BillingSettingsPanel";
import StorefrontHubPanel from "./StorefrontHubPanel";
import BrandingWhiteLabelPanel from "./BrandingWhiteLabelPanel";

const CURRENCIES = ["USD", "EUR", "GBP", "PKR", "AED", "SAR", "INR", "CAD", "AUD"];
const TIMEZONES = ["UTC", "America/New_York", "America/Los_Angeles", "Europe/London", "Europe/Berlin", "Asia/Dubai", "Asia/Karachi", "Asia/Kolkata", "Asia/Singapore"];

export default function SettingsWorkspace({ initialTab = "", onConfirmAction }) {
  const tenant = useTenant();
  const [activeTab, setActiveTab] = useState(() => {
    const map = { Store: "store", Tracking: "tracking", Users: "team", System: "health", Billing: "billing" };
    if (typeof window !== "undefined") {
      const urlTab = new URLSearchParams(window.location.search).get("tab");
      if (urlTab) return map[urlTab] || urlTab;
    }
    return map[initialTab] || initialTab || "workspace";
  });

  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  // Workspace Settings
  const [wsName, setWsName] = useState(tenant?.activeWorkspace?.name || "");
  const [wsCurrency, setWsCurrency] = useState(tenant?.activeWorkspace?.defaultCurrency || "USD");
  const [wsTimezone, setWsTimezone] = useState(tenant?.activeWorkspace?.timezone || "UTC");
  const [featureFlags, setFeatureFlags] = useState({
    manufacturingEnabled: Boolean(tenant?.activeWorkspace?.featureFlags?.manufacturingEnabled),
    codSettlementsEnabled: tenant?.activeWorkspace?.featureFlags?.codSettlementsEnabled !== false,
    pixelEventsEnabled: tenant?.activeWorkspace?.featureFlags?.pixelEventsEnabled !== false,
    pluginsEnabled: tenant?.activeWorkspace?.featureFlags?.pluginsEnabled !== false,
  });
  const [savingWs, setSavingWs] = useState(false);

  // Store Settings
  const [storeRecord, setStoreRecord] = useState(null);
  const [storeName, setStoreName] = useState("");
  const [storeCurrency, setStoreCurrency] = useState("USD");
  const [storeCountry, setStoreCountry] = useState("US");
  const [storeDomain, setStoreDomain] = useState("");
  const [storeStatus, setStoreStatus] = useState("active");
  const [storeSettings, setStoreSettings] = useState(DEFAULT_STORE_SETTINGS);
  const [loadingStore, setLoadingStore] = useState(false);
  const [savingStore, setSavingStore] = useState(false);

  // Team, Roles, Store Scoping & Invitations
  const [members, setMembers] = useState([]);
  const [rolesList, setRolesList] = useState([]);
  const [allPermissions, setAllPermissions] = useState([]);
  const [invitations, setInvitations] = useState([]);
  const [teamLoading, setTeamLoading] = useState(false);
  const [inviteUrlCopied, setInviteUrlCopied] = useState("");
  const [lastCreatedInviteUrl, setLastCreatedInviteUrl] = useState("");
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteName, setInviteName] = useState("");
  const [inviteRoleSlug, setInviteRoleSlug] = useState("staff");
  const [inviteStoreIds, setInviteStoreIds] = useState([]);
  const [inviting, setInviting] = useState(false);

  // Direct Add Member
  const [directName, setDirectName] = useState("");
  const [directEmail, setDirectEmail] = useState("");
  const [directPassword, setDirectPassword] = useState("");
  const [directRoleSlug, setDirectRoleSlug] = useState("staff");
  const [addingDirect, setAddingDirect] = useState(false);

  // Custom Roles
  const [newRoleName, setNewRoleName] = useState("");
  const [newRolePerms, setNewRolePerms] = useState(["dashboard:read", "orders:read", "products:read"]);
  const [savingRole, setSavingRole] = useState(false);

  // Audit Logs
  const [auditLogs, setAuditLogs] = useState([]);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditEntityFilter, setAuditEntityFilter] = useState("all");
  const [auditSearch, setAuditSearch] = useState("");

  // Scoped API Keys
  const [apiKeys, setApiKeys] = useState([]);
  const [apiKeysLoading, setApiKeysLoading] = useState(false);
  const [newKeyName, setNewKeyName] = useState("");
  const [newKeyStoreId, setNewKeyStoreId] = useState("");
  const [newKeyScopes, setNewKeyScopes] = useState(["orders:read", "orders:write", "products:read", "inventory:read"]);
  const [creatingKey, setCreatingKey] = useState(false);
  const [createdKeySecret, setCreatedKeySecret] = useState("");
  const [keyCopied, setKeyCopied] = useState(false);

  useEffect(() => {
    if (tenant?.activeWorkspace) {
      setWsName(tenant.activeWorkspace.name || "");
      setWsCurrency(tenant.activeWorkspace.defaultCurrency || "USD");
      setWsTimezone(tenant.activeWorkspace.timezone || "UTC");
      setFeatureFlags({
        manufacturingEnabled: Boolean(tenant.activeWorkspace.featureFlags?.manufacturingEnabled),
        codSettlementsEnabled: tenant.activeWorkspace.featureFlags?.codSettlementsEnabled !== false,
        pixelEventsEnabled: tenant.activeWorkspace.featureFlags?.pixelEventsEnabled !== false,
        pluginsEnabled: tenant.activeWorkspace.featureFlags?.pluginsEnabled !== false,
      });
    }
  }, [tenant?.activeWorkspace]);

  const loadStoreConfig = useCallback(async () => {
    setLoadingStore(true);
    try {
      const res = await apiFetch("/api/v1/settings", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      if (data.store) {
        setStoreRecord(data.store);
        setStoreName(data.store.name || "");
        setStoreCurrency(data.store.currencyCode || "USD");
        setStoreCountry(data.store.countryCode || "US");
        setStoreDomain(data.store.domain || "");
        setStoreStatus(data.store.status || "active");
      }
      setStoreSettings({ ...DEFAULT_STORE_SETTINGS, ...(data.settings || {}) });
    } finally {
      setLoadingStore(false);
    }
  }, []);

  const loadTeamAndRoles = useCallback(async () => {
    setTeamLoading(true);
    try {
      const [teamRes, invRes] = await Promise.all([
        apiFetch("/api/v1/team", { cache: "no-store" }),
        apiFetch("/api/v1/team/invitations", { cache: "no-store" }),
      ]);
      if (teamRes.ok) {
        const d = await teamRes.json();
        setMembers(d.users || []);
        setRolesList(d.roles || []);
        setAllPermissions(d.permissions || []);
      }
      if (invRes.ok) {
        const inv = await invRes.json();
        setInvitations(inv.invitations || []);
      }
    } finally {
      setTeamLoading(false);
    }
  }, []);

  const loadAuditLogs = useCallback(async () => {
    setAuditLoading(true);
    try {
      const qs = new URLSearchParams();
      if (auditEntityFilter !== "all") qs.set("entityType", auditEntityFilter);
      if (auditSearch.trim()) qs.set("search", auditSearch.trim());
      const res = await apiFetch(`/api/v1/audit-logs?${qs}`, { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        setAuditLogs(data.logs || []);
      }
    } finally {
      setAuditLoading(false);
    }
  }, [auditEntityFilter, auditSearch]);

  const loadApiKeys = useCallback(async () => {
    setApiKeysLoading(true);
    try {
      const [keysRes, teamRes] = await Promise.all([
        apiFetch("/api/v1/api-keys", { cache: "no-store" }),
        allPermissions.length === 0 ? apiFetch("/api/v1/team", { cache: "no-store" }) : Promise.resolve(null),
      ]);
      if (keysRes.ok) {
        const d = await keysRes.json();
        setApiKeys(d.apiKeys || []);
      }
      if (teamRes && teamRes.ok) {
        const td = await teamRes.json();
        setAllPermissions(td.permissions || []);
      }
    } finally {
      setApiKeysLoading(false);
    }
  }, [allPermissions.length]);

  useEffect(() => {
    if (["store", "payments", "shipping", "tracking"].includes(activeTab)) {
      loadStoreConfig();
    } else if (activeTab === "team" || activeTab === "roles") {
      loadTeamAndRoles();
    } else if (activeTab === "api-keys") {
      loadApiKeys();
    } else if (activeTab === "audit") {
      loadAuditLogs();
    }
  }, [activeTab, loadStoreConfig, loadTeamAndRoles, loadApiKeys, loadAuditLogs]);

  async function handleSaveWorkspace(e) {
    e.preventDefault();
    setSavingWs(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch("/api/v1/workspaces/current", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: wsName,
          defaultCurrency: wsCurrency,
          timezone: wsTimezone,
          featureFlags,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(data, "Unable to update workspace settings."));
      await tenant.refreshContext();
      setNotice("Workspace settings and feature modules saved.");
    } catch (err) {
      setError(err.message);
    } finally {
      setSavingWs(false);
    }
  }

  async function handleSaveStore(e) {
    if (e?.preventDefault) e.preventDefault();
    setSavingStore(true);
    setError("");
    setNotice("");
    try {
      if (storeRecord?.id && activeTab === "store") {
        const sRes = await apiFetch(`/api/v1/stores/${storeRecord.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: storeName,
            currencyCode: storeCurrency,
            countryCode: storeCountry,
            domain: storeDomain || null,
            status: storeStatus,
          }),
        });
        if (!sRes.ok) {
          const sErr = await sRes.json().catch(() => ({}));
          throw new Error(extractApiError(sErr, "Unable to update store metadata."));
        }
      }

      const res = await apiFetch("/api/v1/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settings: storeSettings }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(data, "Unable to save store preferences."));
      await tenant.refreshContext();
      setNotice("Store configuration saved.");
    } catch (err) {
      setError(err.message);
    } finally {
      setSavingStore(false);
    }
  }

  async function handleSendInvite(e) {
    e.preventDefault();
    setInviting(true);
    setError("");
    setNotice("");
    setLastCreatedInviteUrl("");
    try {
      const res = await apiFetch("/api/v1/team/invitations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: inviteEmail,
          name: inviteName,
          roleSlug: inviteRoleSlug,
          storeIds: inviteStoreIds,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(data, "Unable to create invitation."));
      setInviteEmail("");
      setInviteName("");
      setInviteStoreIds([]);
      if (data.invitation?.inviteUrl) {
        setLastCreatedInviteUrl(data.invitation.inviteUrl);
      }
      setNotice("Invitation created. Copy and share the invitation link below.");
      await loadTeamAndRoles();
    } catch (err) {
      setError(err.message);
    } finally {
      setInviting(false);
    }
  }

  async function handleDirectAddMember(e) {
    e.preventDefault();
    setAddingDirect(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch("/api/v1/team", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: directName,
          email: directEmail,
          password: directPassword,
          roleSlug: directRoleSlug,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(data, "Unable to create member."));
      setDirectName("");
      setDirectEmail("");
      setDirectPassword("");
      setNotice("Team member added cleanly.");
      await loadTeamAndRoles();
    } catch (err) {
      setError(err.message);
    } finally {
      setAddingDirect(false);
    }
  }

  async function handleUpdateMember(memberId, patch) {
    setError("");
    setNotice("");
    try {
      const res = await apiFetch(`/api/v1/team/${memberId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(data, "Unable to update team member."));
      setNotice("Member access updated.");
      await loadTeamAndRoles();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleRemoveMember(member) {
    const run = async () => {
      const res = await apiFetch(`/api/v1/team/${member.id}`, { method: "DELETE" });
      if (res.ok) {
        setNotice(`Removed ${member.name}.`);
        await loadTeamAndRoles();
      }
    };
    if (onConfirmAction) {
      onConfirmAction({
        title: "Remove Team Member",
        message: `Remove "${member.name}" from this workspace? Their active sessions will be revoked immediately.`,
        confirmLabel: "Remove Member",
        danger: true,
        onConfirm: run,
      });
    } else {
      await run();
    }
  }

  async function handleRevokeInvite(inviteId) {
    const res = await apiFetch(`/api/v1/team/invitations/${inviteId}`, { method: "DELETE" });
    if (res.ok) {
      setNotice("Invitation revoked.");
      await loadTeamAndRoles();
    }
  }

  async function handleCreateRole(e) {
    e.preventDefault();
    if (!newRoleName.trim() || !newRolePerms.length) return;
    setSavingRole(true);
    setError("");
    try {
      const res = await apiFetch("/api/v1/team/roles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newRoleName.trim(), permissions: newRolePerms }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(data, "Unable to create custom role."));
      setNewRoleName("");
      setNotice(`Custom role "${data.role.name}" created.`);
      await loadTeamAndRoles();
    } catch (err) {
      setError(err.message);
    } finally {
      setSavingRole(false);
    }
  }

  async function handleDeleteRole(roleId) {
    const res = await apiFetch(`/api/v1/team/roles/${roleId}`, { method: "DELETE" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(extractApiError(data, "Unable to delete role."));
      return;
    }
    setNotice("Custom role deleted.");
    await loadTeamAndRoles();
  }

  async function handleCreateApiKey(e) {
    e.preventDefault();
    if (!newKeyName.trim() || creatingKey) return;
    setCreatingKey(true);
    setError("");
    setNotice("");
    setCreatedKeySecret("");
    try {
      const res = await apiFetch("/api/v1/api-keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: newKeyName.trim(),
          storeId: newKeyStoreId || undefined,
          scopes: newKeyScopes,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Unable to create API key.");
      setNewKeyName("");
      if (data.apiKey?.secretKeyOnce) {
        setCreatedKeySecret(data.apiKey.secretKeyOnce);
      }
      setNotice(`API key "${data.apiKey?.name || "Key"}" created. Copy the secret token now — it will not be shown again.`);
      await loadApiKeys();
    } catch (err) {
      setError(err.message);
    } finally {
      setCreatingKey(false);
    }
  }

  async function handleRevokeApiKey(keyRow) {
    const run = async () => {
      setError("");
      setNotice("");
      const res = await apiFetch(`/api/v1/api-keys/${keyRow.id}`, { method: "DELETE" });
      if (res.ok) {
        setNotice(`Revoked API key "${keyRow.name}".`);
        await loadApiKeys();
      } else {
        const d = await res.json().catch(() => ({}));
        setError(d.error || "Unable to revoke API key.");
      }
    };
    if (onConfirmAction) {
      onConfirmAction({
        title: "Revoke API Key",
        message: `Revoke API key "${keyRow.name}" (${keyRow.keyPrefix}...)? Any scripts or integrations using this key will immediately stop authenticating.`,
        confirmLabel: "Revoke Key",
        danger: true,
        onConfirm: run,
      });
    } else {
      await run();
    }
  }

  const tabGroups = [
    {
      label: "General",
      items: [
        { id: "workspace", label: "Workspace", icon: Building2 },
        { id: "store", label: "Active Store", icon: Store },
        { id: "branding", label: "Brand & White-Label", icon: Palette },
      ],
    },
    {
      label: "Commerce",
      items: [
        { id: "storefront", label: "Storefront & Links", icon: Store },
        { id: "billing", label: "Billing & Plan", icon: CreditCard },
        { id: "payments", label: "Payments & COD", icon: CreditCard },
        { id: "shipping", label: "Shipping Defaults", icon: Truck },
        { id: "tracking", label: "Meta Pixel & CAPI", icon: Target },
      ],
    },
    {
      label: "Organization",
      items: [
        { id: "team", label: "Team & Invites", icon: Users },
        { id: "roles", label: "Roles & RBAC", icon: Shield },
        { id: "api-keys", label: "API Keys", icon: KeyRound },
      ],
    },
    {
      label: "System",
      items: [
        { id: "audit", label: "Audit Logs", icon: History },
        { id: "health", label: "System Health", icon: Activity },
      ],
    },
  ];

  const domainSettings = storeSettings.domainSettings || {};
  const paymentSettings = storeSettings.paymentSettings || {};
  const deliverySettings = storeSettings.deliverySettings || {};

  return (
    <div className="wsScreenStack">
      <div className="wsPageHeader">
        <div>
          <h1>Settings</h1>
          <p>Manage workspace defaults, branding, billing, team access, and store operations.</p>
        </div>
      </div>

      <div className="wsSettingsShell">
        {/* Clean Sticky Vertical Settings Rail (Shopify / Linear style) */}
        <aside className="wsSettingsRail" aria-label="Settings sections">
          {tabGroups.map((group) => (
            <div className="wsSettingsGroup" key={group.label}>
              <div className="wsSettingsGroupLabel">{group.label}</div>
              {group.items.map((t) => {
                const Icon = t.icon;
                const active = activeTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    className={`wsSettingsNavBtn ${active ? "isActive" : ""}`}
                    onClick={() => {
                      setError("");
                      setNotice("");
                      setActiveTab(t.id);
                    }}
                  >
                    <Icon size={15} />
                    <span>{t.label}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </aside>

        {/* Focused Settings Canvas */}
        <div className="wsSettingsCanvas">
          {error && <div className="adminErrorBanner">{error}</div>}
          {notice && <div className="wsNoticeBanner">{notice}</div>}

      {/* 1. WORKSPACE SETTINGS + FEATURE FLAGS */}
      {activeTab === "workspace" && (
        <form onSubmit={handleSaveWorkspace} className="adminCard" style={{ padding: "22px", display: "grid", gap: "18px" }}>
          <div>
            <h2 style={{ margin: 0, fontSize: "17px" }}>Workspace Identity &amp; Defaults</h2>
            <p style={{ margin: "4px 0 0", fontSize: "12.5px", color: "#64748b" }}>
              Organization-wide settings shared across all connected stores in {tenant?.activeWorkspace?.name}.
            </p>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "14px" }}>
            <label className="shopifyFieldLabel">
              Workspace Name
              <input className="shopifyInput" value={wsName} onChange={(e) => setWsName(e.target.value)} required />
            </label>
            <label className="shopifyFieldLabel">
              Default Reporting Currency
              <select className="shopifySelect" value={wsCurrency} onChange={(e) => setWsCurrency(e.target.value)}>
                {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
            <label className="shopifyFieldLabel">
              Workspace Timezone
              <select className="shopifySelect" value={wsTimezone} onChange={(e) => setWsTimezone(e.target.value)}>
                {TIMEZONES.map((tz) => <option key={tz} value={tz}>{tz}</option>)}
              </select>
            </label>
          </div>

          <div style={{ borderTop: "1px solid #e6e9f2", paddingTop: "16px" }}>
            <h3 style={{ margin: "0 0 8px", fontSize: "15px", display: "flex", alignItems: "center", gap: "7px" }}>
              <Sliders size={16} color="#2447c5" /> Optional SaaS Modules (Feature Flags)
            </h3>
            <p style={{ margin: "0 0 12px", fontSize: "12.5px", color: "#5b6478" }}>
              Tailor the platform to your business vertical. Disabled modules stay cleanly hidden from navigation without deleting data.
            </p>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: "12px" }}>
              <label style={{ display: "flex", alignItems: "flex-start", gap: "10px", padding: "12px", border: "1px solid #e6e9f2", borderRadius: "10px", background: "#f8f9fc", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={featureFlags.manufacturingEnabled}
                  onChange={(e) => setFeatureFlags((f) => ({ ...f, manufacturingEnabled: e.target.checked }))}
                  style={{ marginTop: "3px" }}
                />
                <div>
                  <b style={{ fontSize: "13px", display: "block" }}>Manufacturing &amp; Margin Calculator</b>
                  <small style={{ color: "#64748b" }}>Enables Apparel Cost Margin Calculator &amp; Production Batches inside Inventory for maker brands.</small>
                </div>
              </label>

              <label style={{ display: "flex", alignItems: "flex-start", gap: "10px", padding: "12px", border: "1px solid #e5e8f0", borderRadius: "10px", background: "#f8f9fc", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={featureFlags.codSettlementsEnabled}
                  onChange={(e) => setFeatureFlags((f) => ({ ...f, codSettlementsEnabled: e.target.checked }))}
                  style={{ marginTop: "3px" }}
                />
                <div>
                  <b style={{ fontSize: "13px", display: "block" }}>COD Remittance &amp; Settlements</b>
                  <small style={{ color: "#64748b" }}>Tracks Cash on Delivery carrier receivables and payout reconciliation batches.</small>
                </div>
              </label>

              <label style={{ display: "flex", alignItems: "flex-start", gap: "10px", padding: "12px", border: "1px solid #e5e8f0", borderRadius: "10px", background: "#f8f9fc", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={featureFlags.pixelEventsEnabled}
                  onChange={(e) => setFeatureFlags((f) => ({ ...f, pixelEventsEnabled: e.target.checked }))}
                  style={{ marginTop: "3px" }}
                />
                <div>
                  <b style={{ fontSize: "13px", display: "block" }}>Pixel &amp; CAPI Diagnostics</b>
                  <small style={{ color: "#64748b" }}>Server-side Meta Conversions API tracking &amp; storefront funnel telemetry.</small>
                </div>
              </label>
            </div>
          </div>

          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button type="submit" className="shopifyBtnPrimary" disabled={savingWs}>
              {savingWs ? "Saving Workspace..." : "Save Workspace Settings"}
            </button>
          </div>
        </form>
      )}

      {/* 2. ACTIVE STORE SETTINGS */}
      {activeTab === "store" && (
        <form onSubmit={handleSaveStore} className="adminCard" style={{ padding: "22px", display: "grid", gap: "16px" }}>
          <div>
            <h2 style={{ margin: 0, fontSize: "17px" }}>Active Store Details</h2>
            <p style={{ margin: "4px 0 0", fontSize: "12.5px", color: "#64748b" }}>
              {storeRecord ? `Editing store: ${storeRecord.name} (${storeRecord.platformType})` : "Select a store from the top bar or configure your primary store."}
            </p>
          </div>
          {loadingStore ? (
            <div style={{ padding: "20px", color: "#64748b" }}>Loading store details...</div>
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "14px" }}>
              <label className="shopifyFieldLabel">
                Store Name
                <input className="shopifyInput" value={storeName} onChange={(e) => setStoreName(e.target.value)} required />
              </label>
              <label className="shopifyFieldLabel">
                Store Currency
                <select className="shopifySelect" value={storeCurrency} onChange={(e) => setStoreCurrency(e.target.value)}>
                  {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </label>
              <label className="shopifyFieldLabel">
                Country Code (ISO-2)
                <input className="shopifyInput" maxLength={2} value={storeCountry} onChange={(e) => setStoreCountry(e.target.value.toUpperCase())} />
              </label>
              <label className="shopifyFieldLabel">
                Storefront Domain
                <input className="shopifyInput" placeholder="https://shop.example.com" value={storeDomain} onChange={(e) => setStoreDomain(e.target.value)} />
              </label>
              <label className="shopifyFieldLabel">
                Store Status
                <select className="shopifySelect" value={storeStatus} onChange={(e) => setStoreStatus(e.target.value)}>
                  <option value="active">Active</option>
                  <option value="paused">Paused</option>
                  <option value="archived">Archived</option>
                </select>
              </label>
            </div>
          )}
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button type="submit" className="shopifyBtnPrimary" disabled={savingStore}>
              {savingStore ? "Saving..." : "Save Store Settings"}
            </button>
          </div>
        </form>
      )}

      {/* 3. PAYMENTS & COD RULES */}
      {activeTab === "payments" && (
        <form onSubmit={handleSaveStore} className="adminCard" style={{ padding: "22px", display: "grid", gap: "16px" }}>
          <h2 style={{ margin: 0, fontSize: "17px" }}>Payment Methods &amp; COD Rules</h2>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "14px" }}>
            <label className="switchLabel">
              <input
                type="checkbox"
                checked={paymentSettings.codEnabled !== false}
                onChange={(e) =>
                  setStoreSettings((s) => ({ ...s, paymentSettings: { ...(s.paymentSettings || {}), codEnabled: e.target.checked } }))
                }
              /> Enable Cash on Delivery (COD)
            </label>
            <label className="switchLabel">
              <input
                type="checkbox"
                checked={Boolean(paymentSettings.requireAdvanceForHighValue)}
                onChange={(e) =>
                  setStoreSettings((s) => ({ ...s, paymentSettings: { ...(s.paymentSettings || {}), requireAdvanceForHighValue: e.target.checked } }))
                }
              /> Require Advance Above Threshold
            </label>
            <label className="shopifyFieldLabel">
              High-Value COD Threshold
              <input
                type="number"
                className="shopifyInput"
                value={paymentSettings.highValueThreshold || 0}
                onChange={(e) =>
                  setStoreSettings((s) => ({ ...s, paymentSettings: { ...(s.paymentSettings || {}), highValueThreshold: Number(e.target.value) } }))
                }
              />
            </label>
            <label className="shopifyFieldLabel">
              Bank Transfer Instructions
              <input
                className="shopifyInput"
                placeholder="Account title / IBAN / reference instructions"
                value={paymentSettings.bankInstructions || ""}
                onChange={(e) =>
                  setStoreSettings((s) => ({ ...s, paymentSettings: { ...(s.paymentSettings || {}), bankInstructions: e.target.value } }))
                }
              />
            </label>
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button type="submit" className="shopifyBtnPrimary" disabled={savingStore}>
              {savingStore ? "Saving..." : "Save Payment Settings"}
            </button>
          </div>
        </form>
      )}

      {/* 4. SHIPPING DEFAULTS */}
      {activeTab === "shipping" && (
        <form onSubmit={handleSaveStore} className="adminCard" style={{ padding: "22px", display: "grid", gap: "16px" }}>
          <h2 style={{ margin: 0, fontSize: "17px" }}>Store Shipping Rates &amp; Handling</h2>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "14px" }}>
            <label className="shopifyFieldLabel">
              Flat Shipping Fee
              <input
                type="number"
                className="shopifyInput"
                value={deliverySettings.standardFee ?? 0}
                onChange={(e) =>
                  setStoreSettings((s) => ({ ...s, deliverySettings: { ...(s.deliverySettings || {}), standardFee: Number(e.target.value) } }))
                }
              />
            </label>
            <label className="shopifyFieldLabel">
              Free Shipping Above
              <input
                type="number"
                className="shopifyInput"
                value={deliverySettings.freeShippingThreshold ?? 0}
                onChange={(e) =>
                  setStoreSettings((s) => ({ ...s, deliverySettings: { ...(s.deliverySettings || {}), freeShippingThreshold: Number(e.target.value) } }))
                }
              />
            </label>
            <label className="shopifyFieldLabel">
              Dispatch SLA (Days)
              <input
                className="shopifyInput"
                placeholder="e.g. 1-2 business days"
                value={deliverySettings.estimatedDispatch || ""}
                onChange={(e) =>
                  setStoreSettings((s) => ({ ...s, deliverySettings: { ...(s.deliverySettings || {}), estimatedDispatch: e.target.value } }))
                }
              />
            </label>
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button type="submit" className="shopifyBtnPrimary" disabled={savingStore}>
              {savingStore ? "Saving..." : "Save Shipping Settings"}
            </button>
          </div>
        </form>
      )}

      {/* 5. META PIXEL & CAPI */}
      {activeTab === "tracking" && (
        <form onSubmit={handleSaveStore} className="adminCard" style={{ padding: "22px", display: "grid", gap: "16px" }}>
          <h2 style={{ margin: 0, fontSize: "17px" }}>Meta Pixel &amp; Conversions API (Encrypted)</h2>
          <p style={{ margin: 0, fontSize: "12.5px", color: "#64748b" }}>
            Access tokens are AES-256-GCM envelope-encrypted at rest and never returned in plaintext.
          </p>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: "14px" }}>
            <label className="shopifyFieldLabel">
              Meta Pixel ID
              <input
                className="shopifyInput"
                placeholder="e.g. 123456789012345"
                value={domainSettings.metaPixelId || ""}
                onChange={(e) =>
                  setStoreSettings((s) => ({ ...s, domainSettings: { ...(s.domainSettings || {}), metaPixelId: e.target.value } }))
                }
              />
            </label>
            <label className="shopifyFieldLabel">
              Meta CAPI Access Token (leave blank to keep existing)
              <input
                type="password"
                className="shopifyInput"
                placeholder="EAAG..."
                value={domainSettings.metaCapiAccessToken || ""}
                onChange={(e) =>
                  setStoreSettings((s) => ({ ...s, domainSettings: { ...(s.domainSettings || {}), metaCapiAccessToken: e.target.value } }))
                }
              />
            </label>
            <label className="shopifyFieldLabel">
              Meta Test Event Code (Optional)
              <input
                className="shopifyInput"
                placeholder="TEST12345"
                value={domainSettings.metaTestEventCode || ""}
                onChange={(e) =>
                  setStoreSettings((s) => ({ ...s, domainSettings: { ...(s.domainSettings || {}), metaTestEventCode: e.target.value } }))
                }
              />
            </label>
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button type="submit" className="shopifyBtnPrimary" disabled={savingStore}>
              {savingStore ? "Saving..." : "Save Tracking Credentials"}
            </button>
          </div>
        </form>
      )}

      {/* 6. TEAM, STORE ACCESS & EMAIL INVITATIONS */}
      {activeTab === "team" && (
        <div style={{ display: "grid", gap: "18px" }}>
          <section className="adminCard" style={{ padding: "20px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "14px" }}>
              <div>
                <h2 style={{ margin: 0, fontSize: "17px" }}>Active Team Members &amp; Store Access</h2>
                <p style={{ margin: "4px 0 0", fontSize: "12.5px", color: "#64748b" }}>
                  Assign roles and restrict operators to specific stores (enforced across All Stores consolidated views).
                </p>
              </div>
              <button type="button" className="shopifyRowBtn" onClick={loadTeamAndRoles} disabled={teamLoading}>
                <RefreshCw size={13} /> Refresh
              </button>
            </div>

            <div className="adminTableWrap">
              <table className="adminTable">
                <thead>
                  <tr>
                    <th>Member</th>
                    <th>Role</th>
                    <th>Allowed Stores</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {members.map((m) => {
                    const isOwner = m.roleSlug === "owner";
                    const memberStores = Array.isArray(m.storeIds) ? m.storeIds : [];
                    return (
                      <tr key={m.id}>
                        <td>
                          <b>{m.name}</b>
                          <br />
                          <small style={{ color: "#64748b" }}>{m.email}</small>
                        </td>
                        <td>
                          {isOwner ? (
                            <span className="statusBadge activeStatus">Owner</span>
                          ) : (
                            <select
                              className="shopifySelect"
                              value={m.roleSlug}
                              onChange={(e) => handleUpdateMember(m.id, { roleSlug: e.target.value })}
                            >
                              {rolesList.filter((r) => !r.slug.startsWith("member_")).map((r) => (
                                <option key={r.id} value={r.slug}>{r.name}</option>
                              ))}
                            </select>
                          )}
                        </td>
                        <td>
                          {isOwner ? (
                            <small style={{ color: "#166534", fontWeight: 600 }}>All Stores (Owner)</small>
                          ) : (
                            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                              {(tenant?.stores || []).map((st) => {
                                const checked = memberStores.includes(st.id);
                                return (
                                  <label key={st.id} style={{ fontSize: "11.5px", display: "inline-flex", alignItems: "center", gap: "4px", padding: "2px 6px", border: "1px solid #e5e8f0", borderRadius: "6px" }}>
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={(e) => {
                                        const nextIds = e.target.checked
                                          ? [...memberStores, st.id]
                                          : memberStores.filter((id) => id !== st.id);
                                        handleUpdateMember(m.id, { storeIds: nextIds });
                                      }}
                                    />
                                    {st.name}
                                  </label>
                                );
                              })}
                              {memberStores.length === 0 && <small style={{ color: "#64748b" }}>All stores (unrestricted)</small>}
                            </div>
                          )}
                        </td>
                        <td>
                          <span className={`statusBadge ${m.status === "Active" ? "activeStatus" : "cancelled"}`}>
                            {m.status}
                          </span>
                        </td>
                        <td>
                          {!isOwner && (
                            <div style={{ display: "flex", gap: "6px" }}>
                              <button
                                type="button"
                                className="shopifyRowBtn"
                                onClick={() => handleUpdateMember(m.id, { status: m.status === "Active" ? "Disabled" : "Active" })}
                              >
                                {m.status === "Active" ? "Disable" : "Enable"}
                              </button>
                              <button type="button" className="shopifyRowBtn danger" onClick={() => handleRemoveMember(m)}>
                                Remove
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* Invite by Link */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))", gap: "18px" }}>
            <form onSubmit={handleSendInvite} className="adminCard" style={{ padding: "20px", display: "grid", gap: "12px" }}>
              <h3 style={{ margin: 0, fontSize: "15.5px", display: "flex", alignItems: "center", gap: "7px" }}>
                <Mail size={16} color="#166534" /> Invite Member via Token Link
              </h3>
              <label className="shopifyFieldLabel">
                Email Address
                <input type="email" className="shopifyInput" required value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} placeholder="colleague@company.com" />
              </label>
              <label className="shopifyFieldLabel">
                Full Name (Optional)
                <input className="shopifyInput" value={inviteName} onChange={(e) => setInviteName(e.target.value)} placeholder="e.g. Jordan Taylor" />
              </label>
              <label className="shopifyFieldLabel">
                Assigned Role
                <select className="shopifySelect" value={inviteRoleSlug} onChange={(e) => setInviteRoleSlug(e.target.value)}>
                  {rolesList.filter((r) => r.slug !== "owner" && !r.slug.startsWith("member_")).map((r) => (
                    <option key={r.id} value={r.slug}>{r.name}</option>
                  ))}
                </select>
              </label>
              {(tenant?.stores || []).length > 0 && (
                <div className="shopifyFieldLabel">
                  <span>Restrict to Stores (leave empty for all stores)</span>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginTop: "6px" }}>
                    {tenant.stores.map((st) => (
                      <label key={st.id} style={{ fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "4px" }}>
                        <input
                          type="checkbox"
                          checked={inviteStoreIds.includes(st.id)}
                          onChange={(e) =>
                            setInviteStoreIds((prev) => (e.target.checked ? [...prev, st.id] : prev.filter((id) => id !== st.id)))
                          }
                        />
                        {st.name}
                      </label>
                    ))}
                  </div>
                </div>
              )}
              <button type="submit" className="shopifyBtnPrimary" disabled={inviting}>
                <UserPlus size={14} /> {inviting ? "Creating Invite..." : "Create Invitation Link"}
              </button>

              {lastCreatedInviteUrl && (
                <div style={{ background: "#f0fdf4", border: "1px solid #bbf7d0", padding: "10px", borderRadius: "8px", fontSize: "12px" }}>
                  <div style={{ fontWeight: 700, color: "#166534", marginBottom: "4px" }}>Shareable Invite Link (valid 7 days):</div>
                  <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                    <input readOnly value={lastCreatedInviteUrl} className="shopifyInput" style={{ fontSize: "11.5px" }} />
                    <button
                      type="button"
                      className="shopifyRowBtn"
                      onClick={() => {
                        navigator.clipboard?.writeText(lastCreatedInviteUrl);
                        setInviteUrlCopied("copied");
                        setTimeout(() => setInviteUrlCopied(""), 2000);
                      }}
                    >
                      {inviteUrlCopied ? <Check size={13} /> : <Copy size={13} />}
                    </button>
                  </div>
                </div>
              )}
            </form>

            {/* Quick Direct Add User */}
            <form onSubmit={handleDirectAddMember} className="adminCard" style={{ padding: "20px", display: "grid", gap: "12px" }}>
              <h3 style={{ margin: 0, fontSize: "15.5px", display: "flex", alignItems: "center", gap: "7px" }}>
                <KeyRound size={16} color="#166534" /> Direct Create User (Immediate Password)
              </h3>
              <label className="shopifyFieldLabel">
                Full Name
                <input className="shopifyInput" required value={directName} onChange={(e) => setDirectName(e.target.value)} placeholder="e.g. Alex Morgan" />
              </label>
              <label className="shopifyFieldLabel">
                Login Email
                <input type="email" className="shopifyInput" required value={directEmail} onChange={(e) => setDirectEmail(e.target.value)} placeholder="alex@company.com" />
              </label>
              <label className="shopifyFieldLabel">
                Password (min 10 characters)
                <input type="password" minLength={10} className="shopifyInput" required value={directPassword} onChange={(e) => setDirectPassword(e.target.value)} />
              </label>
              <label className="shopifyFieldLabel">
                Role
                <select className="shopifySelect" value={directRoleSlug} onChange={(e) => setDirectRoleSlug(e.target.value)}>
                  {rolesList.filter((r) => !r.slug.startsWith("member_")).map((r) => (
                    <option key={r.id} value={r.slug}>{r.name}</option>
                  ))}
                </select>
              </label>
              <button type="submit" className="shopifyBtnSecondary" disabled={addingDirect}>
                {addingDirect ? "Adding..." : "Add Admin User"}
              </button>
            </form>
          </div>

          {invitations.length > 0 && (
            <section className="adminCard" style={{ padding: "20px" }}>
              <h3 style={{ margin: "0 0 12px", fontSize: "15.5px" }}>Invitations History</h3>
              <div className="adminTableWrap">
                <table className="adminTable">
                  <thead>
                    <tr><th>Email</th><th>Role</th><th>Status</th><th>Expires</th><th>Action</th></tr>
                  </thead>
                  <tbody>
                    {invitations.map((inv) => (
                      <tr key={inv.id}>
                        <td><b>{inv.email}</b></td>
                        <td>{inv.roleName}</td>
                        <td><span className={`statusBadge ${inv.status === "accepted" ? "activeStatus" : inv.status === "pending" ? "processing" : "cancelled"}`}>{inv.status}</span></td>
                        <td>{new Date(inv.expiresAt).toLocaleDateString()}</td>
                        <td>
                          {inv.status === "pending" && (
                            <button type="button" className="shopifyRowBtn danger" onClick={() => handleRevokeInvite(inv.id)}>
                              Revoke
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}

      {/* 7. ROLES & PERMISSIONS MATRIX */}
      {activeTab === "roles" && (
        <div style={{ display: "grid", gap: "18px" }}>
          <form onSubmit={handleCreateRole} className="adminCard" style={{ padding: "20px", display: "grid", gap: "14px" }}>
            <h2 style={{ margin: 0, fontSize: "17px" }}>Create Custom Role</h2>
            <div style={{ display: "flex", gap: "10px", flexWrap: "wrap", alignItems: "flex-end" }}>
              <label className="shopifyFieldLabel" style={{ flex: "1 1 240px" }}>
                Role Name
                <input className="shopifyInput" required value={newRoleName} onChange={(e) => setNewRoleName(e.target.value)} placeholder="e.g. Warehouse Supervisor, Finance Analyst" />
              </label>
              <button type="submit" className="shopifyBtnPrimary" disabled={savingRole}>
                <Plus size={14} /> {savingRole ? "Creating..." : "Create Role"}
              </button>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: "8px" }}>
              {allPermissions.map((perm) => (
                <label key={perm} style={{ fontSize: "12.5px", display: "flex", alignItems: "center", gap: "6px" }}>
                  <input
                    type="checkbox"
                    checked={newRolePerms.includes(perm)}
                    onChange={(e) =>
                      setNewRolePerms((prev) => (e.target.checked ? [...prev, perm] : prev.filter((p) => p !== perm)))
                    }
                  />
                  <code>{perm}</code>
                </label>
              ))}
            </div>
          </form>

          <section className="adminCard" style={{ padding: "20px" }}>
            <h3 style={{ margin: "0 0 12px", fontSize: "16px" }}>Workspace Roles</h3>
            <div className="adminTableWrap">
              <table className="adminTable">
                <thead>
                  <tr><th>Role</th><th>Type</th><th>Permissions</th><th>Actions</th></tr>
                </thead>
                <tbody>
                  {rolesList.filter((r) => !r.slug.startsWith("member_")).map((r) => (
                    <tr key={r.id}>
                      <td><b>{r.name}</b> <small style={{ color: "#64748b" }}>({r.slug})</small></td>
                      <td>{r.isSystem ? "System" : "Custom"}</td>
                      <td>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: "4px" }}>
                          {(r.permissions || []).slice(0, 8).map((p) => (
                            <span key={p} style={{ fontSize: "11px", padding: "2px 6px", background: "#f1f5f9", borderRadius: "4px" }}>{p}</span>
                          ))}
                          {(r.permissions || []).length > 8 && (
                            <span style={{ fontSize: "11px", color: "#64748b" }}>+{r.permissions.length - 8} more</span>
                          )}
                        </div>
                      </td>
                      <td>
                        {!r.isSystem && (
                          <button type="button" className="shopifyRowBtn danger" onClick={() => handleDeleteRole(r.id)}>
                            <Trash2 size={12} /> Delete
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* 8. SCOPED API KEYS */}
      {activeTab === "api-keys" && (
        <div style={{ display: "grid", gap: "18px" }}>
          <form onSubmit={handleCreateApiKey} className="adminCard" style={{ padding: "20px", display: "grid", gap: "14px" }}>
            <div>
              <h2 style={{ margin: 0, fontSize: "17px" }}>Create Scoped API Key</h2>
              <p style={{ margin: "4px 0 0", fontSize: "12.5px", color: "#64748b" }}>
                Generate least-privilege API keys (`cos_live_...`) for headless automation, ERP scripts, or custom storefronts.
              </p>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "12px", alignItems: "flex-end" }}>
              <label className="shopifyFieldLabel">
                Key Name
                <input
                  className="shopifyInput"
                  required
                  value={newKeyName}
                  onChange={(e) => setNewKeyName(e.target.value)}
                  placeholder="e.g. Warehouse ERP Sync, Custom Checkout"
                />
              </label>
              <label className="shopifyFieldLabel">
                Store Scope
                <select
                  className="shopifySelect"
                  value={newKeyStoreId}
                  onChange={(e) => setNewKeyStoreId(e.target.value)}
                >
                  <option value="">All Accessible Stores</option>
                  {(tenant?.stores || []).map((st) => (
                    <option key={st.id} value={st.id}>{st.name} ({st.currencyCode})</option>
                  ))}
                </select>
              </label>
              <div>
                <button type="submit" className="shopifyBtnPrimary" disabled={creatingKey}>
                  <KeyRound size={14} /> {creatingKey ? "Generating..." : "Generate API Key"}
                </button>
              </div>
            </div>

            {allPermissions.length > 0 && (
              <div>
                <div style={{ fontSize: "12.5px", fontWeight: 600, marginBottom: "8px", color: "#334155" }}>
                  Granted Scopes
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: "8px" }}>
                  {allPermissions.map((perm) => (
                    <label key={perm} style={{ fontSize: "12px", display: "flex", alignItems: "center", gap: "6px" }}>
                      <input
                        type="checkbox"
                        checked={newKeyScopes.includes(perm)}
                        onChange={(e) =>
                          setNewKeyScopes((prev) => (e.target.checked ? [...prev, perm] : prev.filter((p) => p !== perm)))
                        }
                      />
                      <code>{perm}</code>
                    </label>
                  ))}
                </div>
              </div>
            )}

            {createdKeySecret && (
              <div style={{ background: "#f0fdf4", border: "1px solid #86efac", padding: "12px 14px", borderRadius: "8px" }}>
                <div style={{ fontWeight: 700, fontSize: "12.5px", color: "#166534", marginBottom: "6px" }}>
                  One-Time Secret API Key (save now — never displayed again):
                </div>
                <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                  <input readOnly value={createdKeySecret} className="shopifyInput" style={{ fontFamily: "monospace", fontSize: "12.5px" }} />
                  <button
                    type="button"
                    className="shopifyRowBtn"
                    onClick={() => {
                      navigator.clipboard?.writeText(createdKeySecret);
                      setKeyCopied(true);
                      setTimeout(() => setKeyCopied(false), 2000);
                    }}
                  >
                    {keyCopied ? <Check size={14} /> : <Copy size={14} />} {keyCopied ? "Copied" : "Copy"}
                  </button>
                </div>
              </div>
            )}
          </form>

          <section className="adminCard" style={{ padding: "20px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px" }}>
              <h3 style={{ margin: 0, fontSize: "16px" }}>Active API Keys</h3>
              <button type="button" className="shopifyRowBtn" onClick={loadApiKeys} disabled={apiKeysLoading}>
                <RefreshCw size={13} /> Refresh
              </button>
            </div>
            <div className="adminTableWrap">
              <table className="adminTable">
                <thead>
                  <tr><th>Name</th><th>Prefix</th><th>Store Scope</th><th>Scopes</th><th>Created</th><th>Action</th></tr>
                </thead>
                <tbody>
                  {apiKeys.map((k) => {
                    const stName = k.storeId
                      ? (tenant?.stores || []).find((s) => s.id === k.storeId)?.name || k.storeId
                      : "All Stores";
                    return (
                      <tr key={k.id}>
                        <td><b>{k.name}</b></td>
                        <td><code>{k.keyPrefix}...</code></td>
                        <td>{stName}</td>
                        <td>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: "4px" }}>
                            {(k.scopes || []).slice(0, 5).map((s) => (
                              <span key={s} style={{ fontSize: "11px", padding: "2px 6px", background: "#f1f5f9", borderRadius: "4px" }}>{s}</span>
                            ))}
                            {(k.scopes || []).length > 5 && (
                              <span style={{ fontSize: "11px", color: "#64748b" }}>+{k.scopes.length - 5} more</span>
                            )}
                          </div>
                        </td>
                        <td style={{ fontSize: "12px" }}>{new Date(k.createdAt).toLocaleDateString()}</td>
                        <td>
                          <button type="button" className="shopifyRowBtn danger" onClick={() => handleRevokeApiKey(k)}>
                            <Trash2 size={12} /> Revoke
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {!apiKeys.length && (
                    <tr>
                      <td colSpan={6} style={{ textAlign: "center", padding: "24px", color: "#64748b" }}>
                        {apiKeysLoading ? "Loading API keys..." : "No active API keys created yet."}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* 9. IMMUTABLE AUDIT LOGS VIEWER */}
      {activeTab === "audit" && (
        <section className="adminCard" style={{ padding: "20px", display: "grid", gap: "14px" }}>
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "10px" }}>
            <div>
              <h2 style={{ margin: 0, fontSize: "17px" }}>Immutable Audit Trail</h2>
              <p style={{ margin: "4px 0 0", fontSize: "12.5px", color: "#64748b" }}>
                Append-only security &amp; operational activity log across orders, inventory, finance, stores, and team access.
              </p>
            </div>
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              <select className="shopifySelect" value={auditEntityFilter} onChange={(e) => setAuditEntityFilter(e.target.value)}>
                <option value="all">All Entities</option>
                <option value="order">Orders</option>
                <option value="product">Products</option>
                <option value="stock_transfer">Stock Transfers</option>
                <option value="purchase_order">Purchase Orders</option>
                <option value="finance_transaction">Finances</option>
                <option value="workspace_member">Team Members</option>
                <option value="store">Stores</option>
              </select>
              <input
                className="shopifyInput"
                style={{ width: "220px" }}
                placeholder="Filter action or actor..."
                value={auditSearch}
                onChange={(e) => setAuditSearch(e.target.value)}
              />
              <button type="button" className="shopifyRowBtn" onClick={loadAuditLogs} disabled={auditLoading}>
                <RefreshCw size={13} /> Refresh
              </button>
            </div>
          </div>

          <div className="adminTableWrap">
            <table className="adminTable">
              <thead>
                <tr><th>Time</th><th>Actor</th><th>Action</th><th>Entity</th><th>Details</th></tr>
              </thead>
              <tbody>
                {auditLogs.map((l) => (
                  <tr key={l.id}>
                    <td style={{ whiteSpace: "nowrap", fontSize: "12px" }}>{new Date(l.createdAt).toLocaleString()}</td>
                    <td>
                      <b>{l.actorName || "System"}</b>
                      {l.actorRole && <small style={{ display: "block", color: "#64748b" }}>{l.actorRole}</small>}
                    </td>
                    <td><code>{l.action}</code></td>
                    <td>{l.entityType}</td>
                    <td style={{ fontSize: "11.5px", maxWidth: "360px", overflow: "hidden", textOverflow: "ellipsis" }}>
                      <code>{JSON.stringify(l.newValue || {})}</code>
                    </td>
                  </tr>
                ))}
                {!auditLogs.length && (
                  <tr>
                    <td colSpan={5} style={{ textAlign: "center", padding: "24px", color: "#64748b" }}>
                      {auditLoading ? "Loading audit logs..." : "No matching audit records found."}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* 9. SYSTEM HEALTH */}
      {activeTab === "health" && <BackendHealthPanel />}

      {/* 10. BILLING & PLAN (CARD + BANK TRANSFER) */}
      {activeTab === "billing" && <BillingSettingsPanel />}

      {/* 11. HOSTED STOREFRONT, COUPONS & CHECKOUT LINKS */}
      {activeTab === "storefront" && <StorefrontHubPanel />}

      {/* 12. WHITE-LABEL BRANDING & CUSTOM DOMAIN */}
      {activeTab === "branding" && <BrandingWhiteLabelPanel />}
        </div>
      </div>
    </div>
  );
}
