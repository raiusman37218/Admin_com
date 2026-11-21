"use client";

import { useState } from "react";
import { Building2, Plug, Plus, Radio, Store, X } from "lucide-react";
import { useTenant } from "../lib/tenantContext";
import { apiFetch } from "../lib/apiClient";
import IntegrationsWorkspace from "./IntegrationsWorkspace";
import NotificationsAndSecurityDrawer from "./shell/NotificationsAndSecurityDrawer";

export default function WorkspaceBar() {
  const tenant = useTenant();
  const [showIntegrations, setShowIntegrations] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(null); // "workspace" | "store" | null
  const [name, setName] = useState("");
  const [currencyCode, setCurrencyCode] = useState("USD");
  const [platformType, setPlatformType] = useState("native");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  if (!tenant?.authenticated || !tenant.activeWorkspace) return null;

  async function handleCreate(e) {
    e.preventDefault();
    if (!name.trim() || saving) return;
    setSaving(true);
    setError("");
    try {
      const endpoint = showCreateModal === "workspace" ? "/api/v1/workspaces" : "/api/v1/stores";
      const payload =
        showCreateModal === "workspace"
          ? { name: name.trim(), defaultCurrency: currencyCode }
          : { name: name.trim(), platformType, currencyCode };
      const res = await apiFetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Unable to create.");
      setShowCreateModal(null);
      setName("");
      if (showCreateModal === "workspace" && data.workspace?.id) {
        await tenant.switchWorkspace(data.workspace.id);
      } else if (showCreateModal === "store" && data.store?.id) {
        await tenant.switchStore(data.store.id);
      } else {
        await tenant.refreshContext();
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div
        className="commerceOsWorkspaceBar"
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
          minHeight: "46px",
          padding: "8px 18px",
          background: "#132f22",
          color: "#f4f7f2",
          fontSize: "13px",
          borderBottom: "1px solid rgba(255,255,255,0.12)",
          position: "sticky",
          top: 0,
          zIndex: 200,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontWeight: 700, letterSpacing: "0.02em" }}>
            <img src="/brand-mark.svg" alt="CommerceOS" style={{ width: 20, height: 20, borderRadius: 5 }} />
            CommerceOS
          </span>

          <span style={{ opacity: 0.35 }}>/</span>

          {/* Workspace Switcher */}
          <label style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
            <Building2 size={14} style={{ opacity: 0.75 }} />
            <select
              aria-label="Switch Workspace"
              value={tenant.activeWorkspace.id}
              onChange={(e) => tenant.switchWorkspace(e.target.value)}
              style={{
                background: "rgba(255,255,255,0.1)",
                color: "#fff",
                border: "1px solid rgba(255,255,255,0.2)",
                borderRadius: "6px",
                padding: "4px 8px",
                fontSize: "12px",
                fontWeight: 600,
              }}
            >
              {tenant.workspaces.map((ws) => (
                <option key={ws.id} value={ws.id} style={{ color: "#111" }}>
                  {ws.name} ({ws.defaultCurrency})
                </option>
              ))}
            </select>
          </label>

          {/* Store Switcher */}
          <label style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
            <Store size={14} style={{ opacity: 0.75 }} />
            <select
              aria-label="Switch Store"
              value={tenant.activeStore?.id || "all"}
              onChange={(e) => tenant.switchStore(e.target.value)}
              style={{
                background: "rgba(255,255,255,0.1)",
                color: "#fff",
                border: "1px solid rgba(255,255,255,0.2)",
                borderRadius: "6px",
                padding: "4px 8px",
                fontSize: "12px",
              }}
            >
              <option value="all" style={{ color: "#111" }}>
                All Stores (Consolidated)
              </option>
              {tenant.stores.map((s) => (
                <option key={s.id} value={s.id} style={{ color: "#111" }}>
                  {s.name} [{s.platformType}] — {s.currencyCode}
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            onClick={() => { setError(""); setShowCreateModal("store"); }}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "4px",
              background: "rgba(220,255,184,0.16)",
              color: "#dcffb8",
              border: "1px solid rgba(220,255,184,0.3)",
              borderRadius: "6px",
              padding: "4px 9px",
              fontSize: "12px",
              cursor: "pointer",
            }}
          >
            <Plus size={13} /> Store
          </button>

          <button
            type="button"
            onClick={() => { setError(""); setShowCreateModal("workspace"); }}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "4px",
              background: "transparent",
              color: "#d7e3dc",
              border: "1px solid rgba(255,255,255,0.2)",
              borderRadius: "6px",
              padding: "4px 9px",
              fontSize: "12px",
              cursor: "pointer",
            }}
          >
            <Plus size={13} /> Workspace
          </button>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <NotificationsAndSecurityDrawer />

          <button
            type="button"
            onClick={() => setShowIntegrations(true)}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              background: "#dcffb8",
              color: "#132f22",
              border: "none",
              borderRadius: "6px",
              padding: "5px 11px",
              fontSize: "12px",
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            <Plug size={13} /> Channels &amp; API Keys
          </button>

          <span
            title={tenant.sseConnected ? "Realtime SSE connected" : "Realtime SSE reconnecting"}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "5px",
              fontSize: "11px",
              padding: "3px 8px",
              borderRadius: "999px",
              background: tenant.sseConnected ? "rgba(34,197,94,0.18)" : "rgba(251,191,36,0.18)",
              color: tenant.sseConnected ? "#86efac" : "#fde68a",
            }}
          >
            <Radio size={12} /> {tenant.sseConnected ? "Live" : "Syncing"}
          </span>
        </div>
      </div>

      {/* Multi-Platform Integrations & API Keys Drawer */}
      {showIntegrations && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(10, 20, 15, 0.55)",
            zIndex: 1000,
            display: "flex",
            justifyContent: "flex-end",
          }}
        >
          <div
            style={{
              width: "min(760px, 100vw)",
              height: "100%",
              background: "#f8faf8",
              overflowY: "auto",
              boxShadow: "-8px 0 32px rgba(0,0,0,0.2)",
              padding: "24px",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "16px" }}>
              <h2 style={{ margin: 0, fontSize: "20px", color: "#132f22" }}>
                Store Integrations, Adapters &amp; API Keys
              </h2>
              <button
                type="button"
                onClick={() => setShowIntegrations(false)}
                style={{ background: "none", border: "none", cursor: "pointer", padding: "6px" }}
              >
                <X size={20} />
              </button>
            </div>
            <IntegrationsWorkspace />
          </div>
        </div>
      )}

      {/* Create Store / Workspace Modal */}
      {showCreateModal && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(10, 20, 15, 0.55)",
            zIndex: 1000,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "16px",
          }}
        >
          <form
            onSubmit={handleCreate}
            style={{
              width: "min(440px, 100%)",
              background: "#fff",
              borderRadius: "12px",
              padding: "24px",
              display: "flex",
              flexDirection: "column",
              gap: "14px",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h3 style={{ margin: 0 }}>
                {showCreateModal === "workspace" ? "Create New Business Workspace" : "Add E-commerce Store"}
              </h3>
              <button type="button" onClick={() => setShowCreateModal(null)} style={{ background: "none", border: "none", cursor: "pointer" }}>
                <X size={18} />
              </button>
            </div>

            <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "13px" }}>
              Name
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={showCreateModal === "workspace" ? "Acme Commerce LLC" : "US Shopify Store"}
                style={{ padding: "8px 10px", borderRadius: "6px", border: "1px solid #cbd5e1" }}
              />
            </label>

            {showCreateModal === "store" && (
              <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "13px" }}>
                Platform Type
                <select
                  value={platformType}
                  onChange={(e) => setPlatformType(e.target.value)}
                  style={{ padding: "8px 10px", borderRadius: "6px", border: "1px solid #cbd5e1" }}
                >
                  <option value="native">Native Direct Store (Manage Directly Here)</option>
                  <option value="shopify">Shopify</option>
                  <option value="woocommerce">WooCommerce</option>
                  <option value="custom_headless">Custom / Headless Storefront</option>
                </select>
              </label>
            )}

            <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "13px" }}>
              Currency
              <select
                value={currencyCode}
                onChange={(e) => setCurrencyCode(e.target.value)}
                style={{ padding: "8px 10px", borderRadius: "6px", border: "1px solid #cbd5e1" }}
              >
                {["USD", "EUR", "GBP", "PKR", "AED", "SAR", "CAD", "AUD", "INR"].map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </label>

            {error && <p style={{ color: "#b91c1c", margin: 0, fontSize: "12px" }}>{error}</p>}

            <button
              type="submit"
              disabled={saving}
              style={{
                padding: "10px",
                borderRadius: "8px",
                border: "none",
                background: "#173d29",
                color: "#fff",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              {saving ? "Creating..." : showCreateModal === "workspace" ? "Create Workspace" : "Create Store"}
            </button>
          </form>
        </div>
      )}
    </>
  );
}
