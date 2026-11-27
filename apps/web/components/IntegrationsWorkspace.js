"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, KeyRound, Plug, RefreshCw, Shield, Trash2 } from "lucide-react";
import { apiFetch, extractApiError } from "../lib/apiClient";
import { useTenant } from "../lib/tenantContext";

export default function IntegrationsWorkspace() {
  const tenant = useTenant();
  const [integrations, setIntegrations] = useState([]);
  const [apiKeys, setApiKeys] = useState([]);
  const [platform, setPlatform] = useState("custom_headless");
  const [externalDomain, setExternalDomain] = useState("");
  const [accessToken, setAccessToken] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [keyName, setKeyName] = useState("");
  const [revealedKey, setRevealedKey] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [statusTone, setStatusTone] = useState("info");
  const [busy, setBusy] = useState(false);

  const loadAll = useCallback(async () => {
    try {
      const [intRes, keysRes] = await Promise.all([
        apiFetch("/api/v1/integrations"),
        apiFetch("/api/v1/api-keys"),
      ]);
      if (intRes.ok) {
        const d = await intRes.json().catch(() => ({}));
        setIntegrations(d.integrations || []);
      }
      if (keysRes.ok) {
        const d = await keysRes.json().catch(() => ({}));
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
    setStatusTone("info");
    try {
      const credentials = { accessToken, webhookSecret };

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
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(data, "Failed to connect channel."));
      setStatusTone("success");
      setStatusMessage(
        data.verified
          ? `Connected ${platform === "native" ? "Native Direct Store" : "Custom Headless Storefront"} (${data.shopName || externalDomain || "Direct"}). Credentials encrypted with AES-256-GCM.`
          : `Saved channel configuration${data?.error ? `: ${extractApiError(data, "Verify credentials")}` : "."}`,
      );
      setAccessToken("");
      setWebhookSecret("");
      await loadAll();
    } catch (err) {
      setStatusTone("error");
      setStatusMessage(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSync(id) {
    setBusy(true);
    setStatusMessage("");
    try {
      const res = await apiFetch(`/api/v1/integrations/${id}/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entities: ["products", "orders", "customers"] }),
      });
      const data = await res.json().catch(() => ({}));
      setStatusTone(res.ok ? "success" : "error");
      setStatusMessage(res.ok ? `Sync job #${data.jobId} queued in worker.` : extractApiError(data, "Sync request failed."));
    } catch (err) {
      setStatusTone("error");
      setStatusMessage(err?.message || "Sync request failed.");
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
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setStatusTone("error");
        setStatusMessage(extractApiError(data, "Unable to create API key."));
        return;
      }
      if (data.apiKey?.secretKeyOnce) {
        setRevealedKey(data.apiKey.secretKeyOnce);
        setKeyName("");
        setStatusTone("success");
        setStatusMessage("Scoped API key generated. Copy it below — it is shown once.");
        await loadAll();
      }
    } catch (err) {
      setStatusTone("error");
      setStatusMessage(err?.message || "Unable to create API key.");
    } finally {
      setBusy(false);
    }
  }

  async function handleRevokeKey(id) {
    try {
      const res = await apiFetch(`/api/v1/api-keys/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setStatusTone("error");
        setStatusMessage(extractApiError(data, "Unable to revoke API key."));
        return;
      }
      await loadAll();
    } catch (err) {
      setStatusTone("error");
      setStatusMessage(err?.message || "Unable to revoke API key.");
    }
  }

  const cardStyle = {
    background: "#ffffff",
    border: "1px solid #e5e8f0",
    borderRadius: "12px",
    padding: "20px",
    marginBottom: "16px",
    boxShadow: "0 1px 2px rgba(17, 20, 28, 0.03)",
  };

  return (
    <div>
      {statusMessage && (
        <div
          style={{
            padding: "10px 14px",
            borderRadius: "10px",
            background: statusTone === "error" ? "#fef2f2" : "#eef2ff",
            border: statusTone === "error" ? "1px solid #fecaca" : "1px solid #ccd7ff",
            color: statusTone === "error" ? "#b91c1c" : "#1c39a3",
            marginBottom: "16px",
            fontSize: "13px",
            fontWeight: 550,
          }}
        >
          {statusMessage}
        </div>
      )}

      {/* Connect Storefront Channel */}
      <div style={cardStyle}>
        <h3 style={{ marginTop: 0, marginBottom: "6px", display: "flex", alignItems: "center", gap: "8px", fontSize: "15.5px", color: "#11141c" }}>
          <Plug size={16} color="#2447c5" /> Connect Direct or Headless Storefront
        </h3>
        <p style={{ fontSize: "13px", color: "#5a6376", marginTop: 0, marginBottom: "14px", lineHeight: 1.5 }}>
          Operate directly via CommerceOS Native Storefront or connect a custom headless website / mobile app over REST &amp; signed webhooks. All credentials are encrypted at rest with AES-256-GCM.
        </p>

        <form onSubmit={handleConnect} style={{ display: "grid", gap: "12px" }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
            <label style={{ fontSize: "12px", fontWeight: 600, color: "#2d3444", display: "flex", flexDirection: "column", gap: "5px" }}>
              Channel Mode
              <select
                value={platform}
                onChange={(e) => setPlatform(e.target.value)}
                className="shopifySelect"
                style={{ padding: "8px 10px" }}
              >
                <option value="custom_headless">Custom / Headless Storefront (REST + Webhooks)</option>
                <option value="native">Native Direct Store</option>
              </select>
            </label>
            <label style={{ fontSize: "12px", fontWeight: 600, color: "#2d3444", display: "flex", flexDirection: "column", gap: "5px" }}>
              Storefront Domain / URL
              <input
                value={externalDomain}
                onChange={(e) => setExternalDomain(e.target.value)}
                placeholder="https://shop.yourbrand.com"
                className="shopifyInput"
                style={{ padding: "8px 10px" }}
              />
            </label>
          </div>

          {platform !== "native" && (
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
              <label style={{ fontSize: "12px", fontWeight: 600, color: "#2d3444", display: "flex", flexDirection: "column", gap: "5px" }}>
                Storefront Access Token
                <input
                  type="password"
                  value={accessToken}
                  onChange={(e) => setAccessToken(e.target.value)}
                  placeholder="Encrypted on save"
                  className="shopifyInput"
                  style={{ padding: "8px 10px" }}
                />
              </label>
              <label style={{ fontSize: "12px", fontWeight: 600, color: "#2d3444", display: "flex", flexDirection: "column", gap: "5px" }}>
                Webhook Signing Secret (HMAC)
                <input
                  type="password"
                  value={webhookSecret}
                  onChange={(e) => setWebhookSecret(e.target.value)}
                  placeholder="whsec_..."
                  className="shopifyInput"
                  style={{ padding: "8px 10px" }}
                />
              </label>
            </div>
          )}

          <button type="submit" disabled={busy} className="shopifyBtnPrimary" style={{ justifySelf: "start" }}>
            {busy ? "Verifying..." : "Verify & Save Channel"}
          </button>
        </form>
      </div>

      {/* Connected Channels */}
      <div style={cardStyle}>
        <h3 style={{ marginTop: 0, marginBottom: "10px", fontSize: "15.5px", color: "#11141c" }}>
          Connected Store Channels ({integrations.length})
        </h3>
        {integrations.length === 0 ? (
          <p style={{ fontSize: "13px", color: "#5a6376", margin: 0 }}>
            No external channel configured yet. Your store is operating cleanly in <strong>Native Direct Mode</strong>.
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
                  gap: "10px",
                  padding: "12px",
                  borderRadius: "10px",
                  background: "#f4f6fb",
                  border: "1px solid #e5e8f0",
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <strong style={{ textTransform: "capitalize", color: "#11141c" }}>{String(intg.platform || "native").replaceAll("_", " ")}</strong>{" "}
                  <span style={{ fontSize: "12px", color: "#5a6376" }}>{intg.externalDomain || "Direct"}</span>
                  <div style={{ fontSize: "11.5px", color: "#2447c5", marginTop: "3px", wordBreak: "break-all" }}>
                    <CheckCircle2 size={11} style={{ verticalAlign: "middle" }} /> Status: {intg.status} · Webhook:{" "}
                    <code>/api/v1/webhooks/commerce/{intg.platform}/{intg.storeId}</code>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleSync(intg.id)}
                  disabled={busy}
                  className="shopifyRowBtn"
                  style={{ display: "inline-flex", alignItems: "center", gap: "5px", whiteSpace: "nowrap" }}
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
        <h3 style={{ marginTop: 0, marginBottom: "6px", display: "flex", alignItems: "center", gap: "8px", fontSize: "15.5px", color: "#11141c" }}>
          <KeyRound size={16} color="#2447c5" /> Scoped Headless Storefront API Keys
        </h3>
        <p style={{ fontSize: "13px", color: "#5a6376", marginTop: 0, marginBottom: "14px", lineHeight: 1.5 }}>
          Generate tenant- and store-scoped Bearer keys (<code>Authorization: Bearer cos_live_...</code>) for custom websites or mobile apps to push orders and read inventory.
        </p>

        {revealedKey && (
          <div style={{ padding: "12px", borderRadius: "8px", background: "#fffbeb", border: "1px solid #fde68a", marginBottom: "12px", fontSize: "12px", color: "#92400e" }}>
            <strong>Copy this key now — it will never be shown again:</strong>
            <div style={{ marginTop: "6px", fontFamily: "monospace", wordBreak: "break-all", color: "#11141c", fontWeight: 600 }}>{revealedKey}</div>
          </div>
        )}

        <form onSubmit={handleCreateApiKey} style={{ display: "flex", gap: "8px", marginBottom: "14px" }}>
          <input
            value={keyName}
            onChange={(e) => setKeyName(e.target.value)}
            placeholder="e.g. Custom Next.js Storefront Key"
            className="shopifyInput"
            style={{ flex: 1, padding: "8px 10px" }}
          />
          <button type="submit" disabled={busy} className="shopifyBtnPrimary">
            Generate Key
          </button>
        </form>

        {apiKeys.length === 0 ? (
          <p style={{ fontSize: "12.5px", color: "#8a93a6", margin: 0 }}>No active API keys issued yet.</p>
        ) : (
          apiKeys.map((k) => (
            <div
              key={k.id}
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                padding: "9px 12px",
                borderBottom: "1px solid #e5e8f0",
                fontSize: "13px",
              }}
            >
              <div>
                <strong style={{ color: "#11141c" }}>{k.name}</strong> · <code>{k.keyPrefix}...</code>
                <span style={{ marginLeft: "8px", fontSize: "11px", color: "#5a6376" }}>
                  <Shield size={11} style={{ verticalAlign: "middle" }} /> {(k.scopes || []).join(", ")}
                </span>
              </div>
              <button
                type="button"
                onClick={() => handleRevokeKey(k.id)}
                style={{ background: "none", border: "none", color: "#dc2626", cursor: "pointer", padding: "4px" }}
                title="Revoke API Key"
              >
                <Trash2 size={15} />
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
