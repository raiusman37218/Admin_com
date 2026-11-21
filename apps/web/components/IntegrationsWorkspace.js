"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, KeyRound, Plug, RefreshCw, Shield, Trash2 } from "lucide-react";
import { apiFetch, extractApiError } from "../lib/apiClient";
import { useTenant } from "../lib/tenantContext";

export default function IntegrationsWorkspace() {
  const tenant = useTenant();
  const [integrations, setIntegrations] = useState([]);
  const [apiKeys, setApiKeys] = useState([]);
  const [platform, setPlatform] = useState("shopify");
  const [externalDomain, setExternalDomain] = useState("");
  const [accessToken, setAccessToken] = useState("");
  const [apiSecret, setApiSecret] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [keyName, setKeyName] = useState("");
  const [revealedKey, setRevealedKey] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const loadAll = useCallback(async () => {
    try {
      const [intRes, keysRes] = await Promise.all([
        apiFetch("/api/v1/integrations"),
        apiFetch("/api/v1/api-keys"),
      ]);
      if (intRes.ok) {
        const d = await intRes.json();
        setIntegrations(d.integrations || []);
      }
      if (keysRes.ok) {
        const d = await keysRes.json();
        setApiKeys(d.apiKeys || []);
      }
    } catch {}
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  async function handleConnect(e) {
    e.preventDefault();
    setBusy(true);
    setStatusMessage("");
    try {
      const credentials =
        platform === "woocommerce"
          ? { consumerKey: accessToken, consumerSecret: apiSecret, webhookSecret }
          : { accessToken, webhookSecret };

      const res = await apiFetch("/api/v1/integrations/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storeId: tenant?.activeStore?.id,
          platform,
          externalDomain,
          credentials,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(extractApiError(data, "Failed to connect integration."));
      setStatusMessage(
        data.verified
          ? `Connected ${platform} (${data.shopName || externalDomain}). Credentials encrypted with AES-256-GCM.`
          : `Saved ${platform}, verification warning: ${extractApiError(data, "Check credentials")}`,
      );
      setAccessToken("");
      setApiSecret("");
      setWebhookSecret("");
      await loadAll();
    } catch (err) {
      setStatusMessage(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSync(id) {
    setBusy(true);
    try {
      const res = await apiFetch(`/api/v1/integrations/${id}/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entities: ["products", "orders", "customers"] }),
      });
      const data = await res.json();
      setStatusMessage(res.ok ? `Sync job #${data.jobId} queued in BullMQ worker.` : extractApiError(data, "Sync request failed."));
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateApiKey(e) {
    e.preventDefault();
    if (!keyName.trim()) return;
    setBusy(true);
    setStatusMessage("");
    try {
      const res = await apiFetch("/api/v1/api-keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: keyName.trim(), storeId: tenant?.activeStore?.id || null }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatusMessage(extractApiError(data, "Unable to create API key."));
        return;
      }
      if (data.apiKey?.secretKeyOnce) {
        setRevealedKey(data.apiKey.secretKeyOnce);
        setKeyName("");
        await loadAll();
      }
    } catch (err) {
      setStatusMessage(err?.message || "Unable to create API key.");
    } finally {
      setBusy(false);
    }
  }

  async function handleRevokeKey(id) {
    await apiFetch(`/api/v1/api-keys/${id}`, { method: "DELETE" });
    await loadAll();
  }

  const cardStyle = {
    background: "#fff",
    border: "1px solid #e2e8f0",
    borderRadius: "10px",
    padding: "18px",
    marginBottom: "18px",
  };

  return (
    <div>
      {statusMessage && (
        <div style={{ padding: "10px 14px", borderRadius: "8px", background: "#ecfdf5", border: "1px solid #a7f3d0", color: "#065f46", marginBottom: "16px", fontSize: "13px" }}>
          {statusMessage}
        </div>
      )}

      {/* Connect Platform Adapter */}
      <div style={cardStyle}>
        <h3 style={{ marginTop: 0, display: "flex", alignItems: "center", gap: "8px" }}>
          <Plug size={17} /> Connect E-Commerce Platform Adapter
        </h3>
        <p style={{ fontSize: "13px", color: "#475569", marginTop: 0 }}>
          Connect Shopify, WooCommerce, Custom Headless websites, or operate directly via Native Direct Store. All tokens are encrypted at rest with AES-256-GCM.
        </p>

        <form onSubmit={handleConnect} style={{ display: "grid", gap: "10px" }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
            <label style={{ fontSize: "12px", display: "flex", flexDirection: "column", gap: "4px" }}>
              Platform Adapter
              <select
                value={platform}
                onChange={(e) => setPlatform(e.target.value)}
                style={{ padding: "8px", borderRadius: "6px", border: "1px solid #cbd5e1" }}
              >
                <option value="shopify">Shopify (GraphQL Admin API)</option>
                <option value="woocommerce">WooCommerce (REST v3)</option>
                <option value="custom_headless">Custom / Headless Storefront</option>
                <option value="native">Native Direct Store</option>
              </select>
            </label>
            <label style={{ fontSize: "12px", display: "flex", flexDirection: "column", gap: "4px" }}>
              Store Domain / URL
              <input
                value={externalDomain}
                onChange={(e) => setExternalDomain(e.target.value)}
                placeholder={platform === "shopify" ? "brand.myshopify.com" : "https://shop.example.com"}
                style={{ padding: "8px", borderRadius: "6px", border: "1px solid #cbd5e1" }}
              />
            </label>
          </div>

          {platform !== "native" && (
            <div style={{ display: "grid", gridTemplateColumns: platform === "woocommerce" ? "1fr 1fr 1fr" : "1fr 1fr", gap: "10px" }}>
              <label style={{ fontSize: "12px", display: "flex", flexDirection: "column", gap: "4px" }}>
                {platform === "woocommerce" ? "Consumer Key" : "Admin Access Token"}
                <input
                  type="password"
                  value={accessToken}
                  onChange={(e) => setAccessToken(e.target.value)}
                  placeholder="Encrypted on save"
                  style={{ padding: "8px", borderRadius: "6px", border: "1px solid #cbd5e1" }}
                />
              </label>
              {platform === "woocommerce" && (
                <label style={{ fontSize: "12px", display: "flex", flexDirection: "column", gap: "4px" }}>
                  Consumer Secret
                  <input
                    type="password"
                    value={apiSecret}
                    onChange={(e) => setApiSecret(e.target.value)}
                    placeholder="cs_..."
                    style={{ padding: "8px", borderRadius: "6px", border: "1px solid #cbd5e1" }}
                  />
                </label>
              )}
              <label style={{ fontSize: "12px", display: "flex", flexDirection: "column", gap: "4px" }}>
                Webhook Signing Secret (HMAC)
                <input
                  type="password"
                  value={webhookSecret}
                  onChange={(e) => setWebhookSecret(e.target.value)}
                  placeholder="whsec_..."
                  style={{ padding: "8px", borderRadius: "6px", border: "1px solid #cbd5e1" }}
                />
              </label>
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            style={{
              justifySelf: "start",
              padding: "8px 16px",
              borderRadius: "7px",
              border: "none",
              background: "#173d29",
              color: "#fff",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            {busy ? "Verifying..." : "Verify & Connect Adapter"}
          </button>
        </form>
      </div>

      {/* Connected Integrations */}
      <div style={cardStyle}>
        <h3 style={{ marginTop: 0 }}>Connected Store Channels ({integrations.length})</h3>
        {integrations.length === 0 ? (
          <p style={{ fontSize: "13px", color: "#64748b" }}>
            No external channel connected yet. Your store is operating in <strong>Native Direct Mode</strong>.
          </p>
        ) : (
          <div style={{ display: "grid", gap: "10px" }}>
            {integrations.map((intg) => (
              <div
                key={intg.id}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  padding: "12px",
                  borderRadius: "8px",
                  background: "#f8fafc",
                  border: "1px solid #e2e8f0",
                }}
              >
                <div>
                  <strong style={{ textTransform: "capitalize" }}>{intg.platform}</strong>{" "}
                  <span style={{ fontSize: "12px", color: "#64748b" }}>{intg.externalDomain || "Direct"}</span>
                  <div style={{ fontSize: "11px", color: "#0f766e", marginTop: "3px" }}>
                    <CheckCircle2 size={11} style={{ verticalAlign: "middle" }} /> Status: {intg.status} · Webhook URL:{" "}
                    <code>/api/v1/webhooks/commerce/{intg.platform}/{intg.storeId}</code>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleSync(intg.id)}
                  disabled={busy}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "5px",
                    padding: "6px 12px",
                    borderRadius: "6px",
                    border: "1px solid #cbd5e1",
                    background: "#fff",
                    cursor: "pointer",
                    fontSize: "12px",
                  }}
                >
                  <RefreshCw size={13} /> Sync Now
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Scoped API Keys for Custom / Headless Storefronts */}
      <div style={cardStyle}>
        <h3 style={{ marginTop: 0, display: "flex", alignItems: "center", gap: "8px" }}>
          <KeyRound size={17} /> Scoped Headless Storefront API Keys
        </h3>
        <p style={{ fontSize: "13px", color: "#475569", marginTop: 0 }}>
          Generate tenant- and store-scoped Bearer keys (<code>Authorization: Bearer cos_live_...</code>) for custom websites or mobile apps to push orders and pull inventory.
        </p>

        {revealedKey && (
          <div style={{ padding: "12px", borderRadius: "8px", background: "#fefce8", border: "1px solid #fde047", marginBottom: "12px", fontSize: "12px" }}>
            <strong>Copy this key now — it will never be shown again:</strong>
            <div style={{ marginTop: "6px", fontFamily: "monospace", wordBreak: "break-all" }}>{revealedKey}</div>
          </div>
        )}

        <form onSubmit={handleCreateApiKey} style={{ display: "flex", gap: "8px", marginBottom: "14px" }}>
          <input
            value={keyName}
            onChange={(e) => setKeyName(e.target.value)}
            placeholder="e.g. Custom Next.js Storefront Key"
            style={{ flex: 1, padding: "8px 10px", borderRadius: "6px", border: "1px solid #cbd5e1" }}
          />
          <button
            type="submit"
            disabled={busy}
            style={{ padding: "8px 14px", borderRadius: "6px", border: "none", background: "#173d29", color: "#fff", fontWeight: 600, cursor: "pointer" }}
          >
            Generate Key
          </button>
        </form>

        {apiKeys.map((k) => (
          <div
            key={k.id}
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              padding: "8px 12px",
              borderBottom: "1px solid #f1f5f9",
              fontSize: "13px",
            }}
          >
            <div>
              <strong>{k.name}</strong> · <code>{k.keyPrefix}...</code>
              <span style={{ marginLeft: "8px", fontSize: "11px", color: "#64748b" }}>
                <Shield size={11} style={{ verticalAlign: "middle" }} /> {(k.scopes || []).join(", ")}
              </span>
            </div>
            <button
              type="button"
              onClick={() => handleRevokeKey(k.id)}
              style={{ background: "none", border: "none", color: "#dc2626", cursor: "pointer" }}
              title="Revoke API Key"
            >
              <Trash2 size={15} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
