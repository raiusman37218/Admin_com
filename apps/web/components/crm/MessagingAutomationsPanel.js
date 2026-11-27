"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Bot,
  Check,
  Copy,
  Loader2,
  Megaphone,
  MessageSquare,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
  Zap,
} from "lucide-react";
import { apiFetch, extractApiError } from "../../lib/apiClient";

const TRIGGER_LABELS = {
  order_placed_cod: "COD Order Placed (Bot Confirm)",
  order_shipped: "Order Shipped (Tracking Alert)",
  out_for_delivery: "Out for Delivery",
  ndr_failed: "NDR / Delivery Failed",
  order_delivered: "Order Delivered (Retention)",
  abandoned_checkout: "Abandoned Checkout Recovery",
};

export default function MessagingAutomationsPanel() {
  const [view, setView] = useState("automations"); // "automations" | "campaigns" | "channels" | "log"
  const [accounts, setAccounts] = useState([]);
  const [automations, setAutomations] = useState([]);
  const [campaigns, setCampaigns] = useState([]);
  const [dispatches, setDispatches] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [copiedId, setCopiedId] = useState("");

  // Channel form
  const [chForm, setChForm] = useState({
    provider: "whatsapp_cloud",
    name: "Primary WhatsApp Business",
    sandbox: true,
    phoneNumberId: "",
    accessToken: "",
    verifyToken: "",
    appSecret: "",
    accountSid: "",
    authToken: "",
    fromNumber: "",
    webhookUrl: "",
    webhookSecret: "",
  });

  // Test message form
  const [testForm, setTestForm] = useState({ channel: "whatsapp", recipient: "", body: "Hello from CommerceOS!" });

  // Automation form
  const [autoForm, setAutoForm] = useState({
    name: "",
    triggerEvent: "order_placed_cod",
    channel: "whatsapp",
    templateBody:
      "Hi {{customer_name}}, order #{{order_number}} ({{total}}) received at {{store_name}}. Reply 1 to CONFIRM or 2 to CANCEL.",
  });

  // Campaign form
  const [campForm, setCampForm] = useState({
    name: "",
    channel: "whatsapp",
    segmentSlug: "all",
    subject: "",
    couponCode: "",
    messageBody: "Hi {{customer_name}}, enjoy an exclusive offer from {{store_name}}! Use code {{coupon_code}} at checkout.",
    sendNow: true,
  });

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [accRes, autoRes, campRes, dispRes] = await Promise.all([
        apiFetch("/api/v1/messaging/accounts", { cache: "no-store" }),
        apiFetch("/api/v1/messaging/automations", { cache: "no-store" }),
        apiFetch("/api/v1/messaging/campaigns", { cache: "no-store" }),
        apiFetch("/api/v1/messaging/dispatches", { cache: "no-store" }),
      ]);
      const [accJ, autoJ, campJ, dispJ] = await Promise.all([
        accRes.json().catch(() => ({})),
        autoRes.json().catch(() => ({})),
        campRes.json().catch(() => ({})),
        dispRes.json().catch(() => ({})),
      ]);
      if (accRes.ok) setAccounts(accJ.accounts || []);
      if (autoRes.ok) setAutomations(autoJ.automations || []);
      if (campRes.ok) setCampaigns(campJ.campaigns || []);
      if (dispRes.ok) setDispatches(dispJ.dispatches || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  function copyWebhook(id, relativePath) {
    const url = typeof window !== "undefined" ? `${window.location.origin}${relativePath}` : relativePath;
    navigator.clipboard?.writeText(url);
    setCopiedId(id);
    setTimeout(() => setCopiedId(""), 1800);
  }

  async function handleSaveChannel(e) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const credentials = {
        ...(chForm.sandbox ? { sandbox: "true" } : {}),
        ...(chForm.phoneNumberId ? { phoneNumberId: chForm.phoneNumberId } : {}),
        ...(chForm.accessToken ? { accessToken: chForm.accessToken } : {}),
        ...(chForm.verifyToken ? { verifyToken: chForm.verifyToken } : {}),
        ...(chForm.appSecret ? { appSecret: chForm.appSecret } : {}),
        ...(chForm.accountSid ? { accountSid: chForm.accountSid } : {}),
        ...(chForm.authToken ? { authToken: chForm.authToken } : {}),
        ...(chForm.fromNumber ? { fromNumber: chForm.fromNumber } : {}),
        ...(chForm.webhookUrl ? { webhookUrl: chForm.webhookUrl } : {}),
        ...(chForm.webhookSecret ? { webhookSecret: chForm.webhookSecret } : {}),
      };
      const res = await apiFetch("/api/v1/messaging/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: chForm.provider,
          name: chForm.name.trim(),
          status: "active",
          credentials,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(data, "Unable to save messaging channel."));
      setNotice(`Channel "${data.account.name}" connected with AES-256-GCM encryption.`);
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteAccount(id) {
    const res = await apiFetch(`/api/v1/messaging/accounts/${id}`, { method: "DELETE" });
    if (res.ok) await loadAll();
  }

  async function handleSeedDefaults() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch("/api/v1/messaging/automations/seed-defaults", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(data, "Unable to install default automations."));
      setNotice(`Installed ${data.added} lifecycle automation flow(s).`);
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateAutomation(e) {
    e.preventDefault();
    if (!autoForm.name.trim() || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch("/api/v1/messaging/automations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(autoForm),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(data, "Unable to create automation rule."));
      setAutoForm((p) => ({ ...p, name: "" }));
      setNotice(`Automation "${data.automation.name}" saved.`);
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleAutomation(rule) {
    const res = await apiFetch(`/api/v1/messaging/automations/${rule.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isActive: !rule.isActive }),
    });
    if (res.ok) await loadAll();
  }

  async function handleDeleteAutomation(id) {
    const res = await apiFetch(`/api/v1/messaging/automations/${id}`, { method: "DELETE" });
    if (res.ok) await loadAll();
  }

  async function handleCreateCampaign(e) {
    e.preventDefault();
    if (!campForm.name.trim() || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch("/api/v1/messaging/campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...campForm,
          couponCode: campForm.couponCode.trim() || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(data, "Unable to create campaign."));
      setCampForm((p) => ({ ...p, name: "" }));
      setNotice(
        campForm.sendNow
          ? `Campaign "${data.campaign.name}" dispatched to ${data.campaign.sentCount}/${data.campaign.recipientsCount} customer(s).`
          : `Draft campaign "${data.campaign.name}" saved.`,
      );
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSendCampaign(id) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch(`/api/v1/messaging/campaigns/${id}/send`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(data, "Unable to send campaign."));
      setNotice(`Campaign sent to ${data.campaign.sentCount}/${data.campaign.recipientsCount} recipient(s).`);
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleTestSend(e) {
    e.preventDefault();
    if (!testForm.recipient.trim() || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch("/api/v1/messaging/test-send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(testForm),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(data, "Test message failed."));
      setNotice(`Test ${testForm.channel.toUpperCase()} sent via ${data.result?.provider || "gateway"} (${data.result?.status}).`);
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (loading && !accounts.length && !automations.length) {
    return (
      <div style={{ padding: "28px", textAlign: "center", color: "#5a6376", background: "#ffffff", borderRadius: "12px", border: "1px solid #e5e8f0" }}>
        <Loader2 size={18} style={{ verticalAlign: "middle", marginRight: "8px" }} /> Loading WhatsApp, SMS &amp; CRM Automations...
      </div>
    );
  }

  return (
    <div style={{ display: "grid", gap: "18px" }}>
      {error && <div className="adminErrorBanner">{error}</div>}
      {notice && (
        <div style={{ background: "#eef2ff", border: "1px solid #ccd7ff", color: "#1c39a3", padding: "10px 14px", borderRadius: "10px", fontSize: "13px", fontWeight: 600 }}>
          {notice}
        </div>
      )}

      {/* Sub-Navigation */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          {[
            { id: "automations", label: `Automations & COD Bot (${automations.length})`, icon: Bot },
            { id: "campaigns", label: `Broadcast Campaigns (${campaigns.length})`, icon: Megaphone },
            { id: "channels", label: `WhatsApp & SMS Channels (${accounts.length})`, icon: Zap },
            { id: "log", label: `Delivery Log (${dispatches.length})`, icon: MessageSquare },
          ].map((t) => {
            const Icon = t.icon;
            const active = view === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setView(t.id)}
                className={active ? "shopifyBtnPrimary" : "shopifyBtnSecondary"}
                style={{ padding: "7px 12px", fontSize: "12.5px" }}
              >
                <Icon size={13} /> {t.label}
              </button>
            );
          })}
        </div>
        <button type="button" className="shopifyBtnSecondary" onClick={loadAll}>
          <RefreshCw size={13} /> Refresh
        </button>
      </div>

      {/* VIEW 1: LIFECYCLE AUTOMATIONS & COD BOT */}
      {view === "automations" && (
        <div style={{ display: "grid", gap: "16px" }}>
          <section style={{ background: "#ffffff", border: "1px solid #e5e8f0", borderRadius: "12px", padding: "20px", display: "grid", gap: "14px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
              <div>
                <h3 style={{ margin: 0, fontSize: "16px", fontWeight: 700, color: "#11141c" }}>Event-Driven WhatsApp / SMS Automations</h3>
                <p style={{ margin: "3px 0 0", fontSize: "12.5px", color: "#5a6376" }}>
                  Automatically verify COD orders (Reply 1 Confirm / 2 Cancel), notify tracking updates, and recover failed deliveries.
                </p>
              </div>
              <button type="button" className="shopifyBtnPrimary" disabled={busy} onClick={handleSeedDefaults}>
                <Sparkles size={14} /> Install 5 Default Flows
              </button>
            </div>

            {automations.length === 0 ? (
              <div style={{ padding: "24px", textAlign: "center", background: "#fafafc", borderRadius: "10px", color: "#5a6376", fontSize: "13px" }}>
                No automation rules configured yet. Click <strong>Install 5 Default Flows</strong> above or add a custom flow below.
              </div>
            ) : (
              <div style={{ display: "grid", gap: "10px" }}>
                {automations.map((rule) => (
                  <div key={rule.id} style={{ padding: "14px", borderRadius: "10px", border: "1px solid #e5e8f0", background: rule.isActive ? "#ffffff" : "#fafafc", display: "grid", gap: "8px" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
                      <div>
                        <strong style={{ fontSize: "14px", color: "#11141c" }}>{rule.name}</strong>{" "}
                        <span style={{ fontSize: "11px", fontWeight: 700, padding: "2px 8px", borderRadius: "999px", background: "#eef2ff", color: "#2447c5" }}>
                          {TRIGGER_LABELS[rule.triggerEvent] || rule.triggerEvent}
                        </span>{" "}
                        <span style={{ fontSize: "11px", fontWeight: 600, textTransform: "uppercase", color: "#5a6376" }}>
                          · {rule.channel} · {rule.sentCount || 0} sent
                        </span>
                      </div>
                      <div style={{ display: "flex", gap: "6px" }}>
                        <button type="button" className="shopifyRowBtn" onClick={() => handleToggleAutomation(rule)}>
                          {rule.isActive ? "Pause" : "Enable"}
                        </button>
                        <button type="button" className="shopifyRowBtn danger" onClick={() => handleDeleteAutomation(rule.id)}>
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                    <div style={{ fontSize: "12.5px", color: "#2d3444", background: "#f4f6fb", padding: "9px 12px", borderRadius: "8px" }}>
                      {rule.templateBody}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <form onSubmit={handleCreateAutomation} style={{ background: "#ffffff", border: "1px solid #e5e8f0", borderRadius: "12px", padding: "20px", display: "grid", gap: "12px" }}>
            <h4 style={{ margin: 0, fontSize: "15px", color: "#11141c" }}>Add Custom Automation Flow</h4>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "10px" }}>
              <label style={{ display: "grid", gap: "4px", fontSize: "12px", fontWeight: 600 }}>
                Flow Name
                <input className="shopifyInput" required value={autoForm.name} onChange={(e) => setAutoForm((f) => ({ ...f, name: e.target.value }))} placeholder="VIP Delivery Follow-up" />
              </label>
              <label style={{ display: "grid", gap: "4px", fontSize: "12px", fontWeight: 600 }}>
                Trigger Event
                <select className="shopifySelect" value={autoForm.triggerEvent} onChange={(e) => setAutoForm((f) => ({ ...f, triggerEvent: e.target.value }))}>
                  {Object.entries(TRIGGER_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>{v}</option>
                  ))}
                </select>
              </label>
              <label style={{ display: "grid", gap: "4px", fontSize: "12px", fontWeight: 600 }}>
                Channel
                <select className="shopifySelect" value={autoForm.channel} onChange={(e) => setAutoForm((f) => ({ ...f, channel: e.target.value }))}>
                  <option value="whatsapp">WhatsApp</option>
                  <option value="sms">SMS</option>
                  <option value="email">Email</option>
                </select>
              </label>
            </div>
            <label style={{ display: "grid", gap: "4px", fontSize: "12px", fontWeight: 600 }}>
              Message Template (variables: <code>{"{{customer_name}}"}</code>, <code>{"{{order_number}}"}</code>, <code>{"{{total}}"}</code>, <code>{"{{tracking_url}}"}</code>, <code>{"{{store_name}}"}</code>)
              <textarea rows={3} className="shopifyInput" required value={autoForm.templateBody} onChange={(e) => setAutoForm((f) => ({ ...f, templateBody: e.target.value }))} />
            </label>
            <div>
              <button type="submit" className="shopifyBtnPrimary" disabled={busy}><Plus size={14} /> Save Automation</button>
            </div>
          </form>
        </div>
      )}

      {/* VIEW 2: SEGMENTED BROADCAST CAMPAIGNS */}
      {view === "campaigns" && (
        <div style={{ display: "grid", gap: "16px" }}>
          <form onSubmit={handleCreateCampaign} style={{ background: "#ffffff", border: "1px solid #e5e8f0", borderRadius: "12px", padding: "20px", display: "grid", gap: "12px" }}>
            <h3 style={{ margin: 0, fontSize: "16px", fontWeight: 700, color: "#11141c" }}>Launch Segmented CRM Broadcast</h3>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: "10px" }}>
              <label style={{ display: "grid", gap: "4px", fontSize: "12px", fontWeight: 600 }}>
                Campaign Name
                <input className="shopifyInput" required value={campForm.name} onChange={(e) => setCampForm((f) => ({ ...f, name: e.target.value }))} placeholder="Eid VIP Early Access" />
              </label>
              <label style={{ display: "grid", gap: "4px", fontSize: "12px", fontWeight: 600 }}>
                Target Segment
                <select className="shopifySelect" value={campForm.segmentSlug} onChange={(e) => setCampForm((f) => ({ ...f, segmentSlug: e.target.value }))}>
                  <option value="all">All Active Customers</option>
                  <option value="vip">VIP Buyers (3+ Orders)</option>
                  <option value="returning">Returning Buyers (2+ Orders)</option>
                  <option value="new">New Buyers</option>
                  <option value="opted_in">Marketing Opt-In Only</option>
                  <option value="at_risk">At-Risk COD</option>
                </select>
              </label>
              <label style={{ display: "grid", gap: "4px", fontSize: "12px", fontWeight: 600 }}>
                Channel
                <select className="shopifySelect" value={campForm.channel} onChange={(e) => setCampForm((f) => ({ ...f, channel: e.target.value }))}>
                  <option value="whatsapp">WhatsApp</option>
                  <option value="sms">SMS</option>
                  <option value="email">Email</option>
                </select>
              </label>
              <label style={{ display: "grid", gap: "4px", fontSize: "12px", fontWeight: 600 }}>
                Coupon Code (optional)
                <input className="shopifyInput" value={campForm.couponCode} onChange={(e) => setCampForm((f) => ({ ...f, couponCode: e.target.value.toUpperCase() }))} placeholder="VIP15" />
              </label>
            </div>
            <label style={{ display: "grid", gap: "4px", fontSize: "12px", fontWeight: 600 }}>
              Message Body
              <textarea rows={3} className="shopifyInput" required value={campForm.messageBody} onChange={(e) => setCampForm((f) => ({ ...f, messageBody: e.target.value }))} />
            </label>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "10px" }}>
              <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "12.5px", fontWeight: 600 }}>
                <input type="checkbox" checked={campForm.sendNow} onChange={(e) => setCampForm((f) => ({ ...f, sendNow: e.target.checked }))} />
                Dispatch immediately on save
              </label>
              <button type="submit" className="shopifyBtnPrimary" disabled={busy}>
                <Send size={13} /> {campForm.sendNow ? "Send Broadcast Campaign" : "Save Draft"}
              </button>
            </div>
          </form>

          <section style={{ background: "#ffffff", border: "1px solid #e5e8f0", borderRadius: "12px", padding: "20px", display: "grid", gap: "10px" }}>
            <h4 style={{ margin: 0, fontSize: "15px", color: "#11141c" }}>Campaign History ({campaigns.length})</h4>
            {campaigns.length === 0 ? (
              <div style={{ padding: "20px", textAlign: "center", color: "#8a93a6", fontSize: "13px" }}>No campaigns created yet.</div>
            ) : (
              campaigns.map((c) => (
                <div key={c.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px", padding: "12px", borderRadius: "9px", border: "1px solid #e5e8f0" }}>
                  <div>
                    <strong style={{ fontSize: "13.5px" }}>{c.name}</strong>{" "}
                    <span style={{ fontSize: "11px", fontWeight: 700, padding: "2px 8px", borderRadius: "999px", background: "#eef2ff", color: "#2447c5", textTransform: "uppercase" }}>
                      {c.channel} · {c.segmentSlug}
                    </span>
                    <div style={{ fontSize: "12px", color: "#5a6376", marginTop: "3px" }}>
                      Status: <strong>{c.status}</strong> · Sent {c.sentCount}/{c.recipientsCount}
                      {c.failedCount ? ` (${c.failedCount} failed)` : ""}
                    </div>
                  </div>
                  {c.status === "draft" && (
                    <button type="button" className="shopifyBtnPrimary" disabled={busy} onClick={() => handleSendCampaign(c.id)}>
                      <Send size={12} /> Send Now
                    </button>
                  )}
                </div>
              ))
            )}
          </section>
        </div>
      )}

      {/* VIEW 3: WHATSAPP & SMS CHANNELS */}
      {view === "channels" && (
        <div style={{ display: "grid", gap: "16px" }}>
          <form onSubmit={handleSaveChannel} style={{ background: "#ffffff", border: "1px solid #e5e8f0", borderRadius: "12px", padding: "20px", display: "grid", gap: "12px" }}>
            <h3 style={{ margin: 0, fontSize: "16px", fontWeight: 700, color: "#11141c" }}>Connect WhatsApp Business Cloud API or SMS Gateway</h3>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
              <label style={{ display: "grid", gap: "4px", fontSize: "12px", fontWeight: 600 }}>
                Provider
                <select className="shopifySelect" value={chForm.provider} onChange={(e) => setChForm((f) => ({ ...f, provider: e.target.value }))}>
                  <option value="whatsapp_cloud">Meta WhatsApp Business Cloud API</option>
                  <option value="twilio_sms">Twilio Programmable SMS</option>
                  <option value="wati">WATI / Webhook Gateway</option>
                  <option value="custom_webhook">Custom SMS/WhatsApp Webhook</option>
                </select>
              </label>
              <label style={{ display: "grid", gap: "4px", fontSize: "12px", fontWeight: 600 }}>
                Channel Name
                <input className="shopifyInput" required value={chForm.name} onChange={(e) => setChForm((f) => ({ ...f, name: e.target.value }))} />
              </label>
            </div>

            <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12.5px", fontWeight: 600 }}>
              <input type="checkbox" checked={chForm.sandbox} onChange={(e) => setChForm((f) => ({ ...f, sandbox: e.target.checked }))} />
              Sandbox / Dry-Run Mode (log dispatches locally without calling live external API)
            </label>

            {chForm.provider === "whatsapp_cloud" && (
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
                <input className="shopifyInput" placeholder="Phone Number ID" value={chForm.phoneNumberId} onChange={(e) => setChForm((f) => ({ ...f, phoneNumberId: e.target.value }))} />
                <input className="shopifyInput" type="password" placeholder="Permanent Access Token" value={chForm.accessToken} onChange={(e) => setChForm((f) => ({ ...f, accessToken: e.target.value }))} />
                <input className="shopifyInput" placeholder="Webhook Verify Token" value={chForm.verifyToken} onChange={(e) => setChForm((f) => ({ ...f, verifyToken: e.target.value }))} />
                <input className="shopifyInput" type="password" placeholder="Meta App Secret (HMAC)" value={chForm.appSecret} onChange={(e) => setChForm((f) => ({ ...f, appSecret: e.target.value }))} />
              </div>
            )}

            {chForm.provider === "twilio_sms" && (
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "10px" }}>
                <input className="shopifyInput" placeholder="Account SID (AC...)" value={chForm.accountSid} onChange={(e) => setChForm((f) => ({ ...f, accountSid: e.target.value }))} />
                <input className="shopifyInput" type="password" placeholder="Auth Token" value={chForm.authToken} onChange={(e) => setChForm((f) => ({ ...f, authToken: e.target.value }))} />
                <input className="shopifyInput" placeholder="From Number (+1...)" value={chForm.fromNumber} onChange={(e) => setChForm((f) => ({ ...f, fromNumber: e.target.value }))} />
              </div>
            )}

            {(chForm.provider === "wati" || chForm.provider === "custom_webhook") && (
              <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: "10px" }}>
                <input className="shopifyInput" placeholder="https://gateway.example.com/send" value={chForm.webhookUrl} onChange={(e) => setChForm((f) => ({ ...f, webhookUrl: e.target.value }))} />
                <input className="shopifyInput" type="password" placeholder="Signing Secret" value={chForm.webhookSecret} onChange={(e) => setChForm((f) => ({ ...f, webhookSecret: e.target.value }))} />
              </div>
            )}

            <div>
              <button type="submit" className="shopifyBtnPrimary" disabled={busy}>
                <Plus size={14} /> Save Encrypted Channel
              </button>
            </div>
          </form>

          <section style={{ background: "#ffffff", border: "1px solid #e5e8f0", borderRadius: "12px", padding: "20px", display: "grid", gap: "10px" }}>
            <h4 style={{ margin: 0, fontSize: "15px" }}>Connected Channels ({accounts.length})</h4>
            {accounts.map((acc) => (
              <div key={acc.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px", padding: "12px", borderRadius: "9px", border: "1px solid #e5e8f0" }}>
                <div>
                  <strong>{acc.name}</strong> · <span style={{ fontSize: "12px", color: "#2447c5", fontWeight: 600 }}>{acc.provider}</span>
                  {acc.sandboxMode && <span style={{ marginLeft: "6px", fontSize: "11px", color: "#b45309" }}>(Sandbox)</span>}
                  <div style={{ fontSize: "11.5px", color: "#5a6376", marginTop: "3px" }}>
                    Inbound COD Bot Webhook: <code>{acc.webhookPath}</code>
                  </div>
                </div>
                <div style={{ display: "flex", gap: "6px" }}>
                  <button type="button" className="shopifyRowBtn" onClick={() => copyWebhook(acc.id, acc.webhookPath)}>
                    {copiedId === acc.id ? <Check size={12} /> : <Copy size={12} />} Copy Webhook
                  </button>
                  <button type="button" className="shopifyRowBtn danger" onClick={() => handleDeleteAccount(acc.id)}>
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            ))}
          </section>

          <form onSubmit={handleTestSend} style={{ background: "#ffffff", border: "1px solid #e5e8f0", borderRadius: "12px", padding: "18px", display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
            <select className="shopifySelect" value={testForm.channel} onChange={(e) => setTestForm((f) => ({ ...f, channel: e.target.value }))}>
              <option value="whatsapp">WhatsApp</option>
              <option value="sms">SMS</option>
              <option value="email">Email</option>
            </select>
            <input className="shopifyInput" required placeholder="Recipient phone or email" value={testForm.recipient} onChange={(e) => setTestForm((f) => ({ ...f, recipient: e.target.value }))} style={{ flex: "1 1 180px" }} />
            <input className="shopifyInput" required placeholder="Test message" value={testForm.body} onChange={(e) => setTestForm((f) => ({ ...f, body: e.target.value }))} style={{ flex: "2 1 240px" }} />
            <button type="submit" className="shopifyBtnPrimary" disabled={busy}><Send size={13} /> Send Test</button>
          </form>
        </div>
      )}

      {/* VIEW 4: DELIVERY & BOT DISPATCH LOG */}
      {view === "log" && (
        <section style={{ background: "#ffffff", border: "1px solid #e5e8f0", borderRadius: "12px", padding: "20px" }}>
          <div style={{ overflowX: "auto" }}>
            <table className="adminTable" style={{ width: "100%", borderCollapse: "collapse", fontSize: "12.5px" }}>
              <thead>
                <tr>
                  <th style={{ textAlign: "left", padding: "9px 10px" }}>Time</th>
                  <th style={{ textAlign: "left", padding: "9px 10px" }}>Direction &amp; Channel</th>
                  <th style={{ textAlign: "left", padding: "9px 10px" }}>Recipient</th>
                  <th style={{ textAlign: "left", padding: "9px 10px" }}>Message</th>
                  <th style={{ textAlign: "left", padding: "9px 10px" }}>Status</th>
                </tr>
              </thead>
              <tbody>
                {dispatches.map((d) => (
                  <tr key={d.id} style={{ borderBottom: "1px solid #eef1f7" }}>
                    <td style={{ padding: "9px 10px", whiteSpace: "nowrap", color: "#5a6376" }}>
                      {new Date(d.createdAt).toLocaleString()}
                    </td>
                    <td style={{ padding: "9px 10px", textTransform: "uppercase", fontWeight: 650, color: d.direction === "inbound" ? "#047857" : "#2447c5" }}>
                      {d.direction} · {d.channel}
                    </td>
                    <td style={{ padding: "9px 10px", fontFamily: "monospace" }}>{d.recipient}</td>
                    <td style={{ padding: "9px 10px", maxWidth: "360px" }}>{d.body}</td>
                    <td style={{ padding: "9px 10px", textTransform: "capitalize" }}>{d.status}</td>
                  </tr>
                ))}
                {dispatches.length === 0 && (
                  <tr>
                    <td colSpan={5} style={{ padding: "24px", textAlign: "center", color: "#8a93a6" }}>
                      No WhatsApp, SMS, or Email messages logged yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
