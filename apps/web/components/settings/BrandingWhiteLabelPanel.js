"use client";

import { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Copy,
  ExternalLink,
  Globe,
  Loader2,
  Palette,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import { apiFetch, extractApiError } from "../../lib/apiClient";

const ACCENT_PRESETS = [
  { name: "Royal Cobalt", hex: "#2447C5" },
  { name: "Obsidian Ink", hex: "#11141C" },
  { name: "Indigo Studio", hex: "#4338CA" },
  { name: "Ocean Slate", hex: "#0369A1" },
  { name: "Crimson Atelier", hex: "#BE123C" },
  { name: "Warm Amber", hex: "#B45309" },
];

export default function BrandingWhiteLabelPanel() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [copiedKey, setCopiedKey] = useState("");

  const [portalLinks, setPortalLinks] = useState({
    storefrontPath: "",
    returnsPath: "/returns",
    trackingPath: "/track",
  });
  const [domainMeta, setDomainMeta] = useState({
    domainVerificationToken: "",
    domainVerified: false,
    cnameTarget: "shops.commerceos.app",
  });
  const [form, setForm] = useState({
    brandName: "",
    tagline: "",
    logoUrl: "",
    faviconUrl: "",
    accentColor: "#2447C5",
    customDomain: "",
    emailSenderName: "",
    replyToEmail: "",
    invoiceFooter: "Thank you for shopping with us.",
    hidePoweredBy: false,
  });

  const loadBranding = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await apiFetch("/api/v1/branding", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(extractApiError(data, "Unable to load white-label branding settings."));
      const b = data.branding || {};
      setForm({
        brandName: b.brandName || "",
        tagline: b.tagline || "",
        logoUrl: b.logoUrl || "",
        faviconUrl: b.faviconUrl || "",
        accentColor: b.accentColor || "#2447C5",
        customDomain: b.customDomain || "",
        emailSenderName: b.emailSenderName || "",
        replyToEmail: b.replyToEmail || "",
        invoiceFooter: b.invoiceFooter || "",
        hidePoweredBy: Boolean(b.hidePoweredBy),
      });
      setDomainMeta({
        domainVerificationToken: b.domainVerificationToken || "",
        domainVerified: Boolean(b.domainVerified),
        cnameTarget: b.cnameTarget || "shops.commerceos.app",
      });
      if (data.portalLinks) setPortalLinks(data.portalLinks);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadBranding();
  }, [loadBranding]);

  async function handleSave(e) {
    e.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch("/api/v1/branding", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(extractApiError(data, "Unable to save white-label branding."));
      const b = data.branding || {};
      setDomainMeta({
        domainVerificationToken: b.domainVerificationToken || "",
        domainVerified: Boolean(b.domainVerified),
        cnameTarget: b.cnameTarget || "shops.commerceos.app",
      });
      setNotice("White-label branding & custom domain settings saved.");
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function handleVerifyDns() {
    setVerifying(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch("/api/v1/branding/verify-domain", { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(extractApiError(data, "Domain verification failed."));
      setDomainMeta((prev) => ({ ...prev, domainVerified: Boolean(data.verified) }));
      setNotice(data.message);
    } catch (err) {
      setError(err.message);
    } finally {
      setVerifying(false);
    }
  }

  function copyValue(key, text) {
    if (!text) return;
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(""), 1800);
  }

  const origin = typeof window !== "undefined" ? window.location.origin : "";

  if (loading) {
    return (
      <div className="adminCard" style={{ padding: "28px", textAlign: "center", color: "#5a6376" }}>
        <Loader2 size={18} style={{ verticalAlign: "middle", marginRight: "8px" }} />
        Loading white-label brand studio...
      </div>
    );
  }

  return (
    <div style={{ display: "grid", gap: "18px" }}>
      {error && <div className="adminErrorBanner">{error}</div>}
      {notice && (
        <div
          style={{
            background: "#eef2ff",
            border: "1px solid #ccd7ff",
            color: "#1c39a3",
            padding: "10px 14px",
            borderRadius: "8px",
            fontSize: "13px",
            fontWeight: 600,
          }}
        >
          {notice}
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))", gap: "18px" }}>
        {/* Main Branding Form */}
        <form onSubmit={handleSave} className="adminCard" style={{ padding: "20px", display: "grid", gap: "14px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <Palette size={17} color="#2447c5" />
            <div>
              <h2 style={{ margin: 0, fontSize: "16px", color: "#11141c" }}>White-Label Brand Identity</h2>
              <p style={{ margin: "2px 0 0", fontSize: "12.5px", color: "#5a6376" }}>
                Applies dynamically across your hosted Storefront, Express Checkout Links, Tracking, and Self-Service Returns Portal.
              </p>
            </div>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
            <label className="shopifyFieldLabel">
              Public Brand Name *
              <input
                className="shopifyInput"
                required
                value={form.brandName}
                onChange={(e) => setForm((p) => ({ ...p, brandName: e.target.value }))}
              />
            </label>
            <label className="shopifyFieldLabel">
              Storefront Tagline
              <input
                className="shopifyInput"
                placeholder="e.g. Modern Craft Essentials"
                value={form.tagline}
                onChange={(e) => setForm((p) => ({ ...p, tagline: e.target.value }))}
              />
            </label>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
            <label className="shopifyFieldLabel">
              Brand Logo URL
              <input
                className="shopifyInput"
                placeholder="https://cdn.yourbrand.com/logo.png"
                value={form.logoUrl}
                onChange={(e) => setForm((p) => ({ ...p, logoUrl: e.target.value }))}
              />
            </label>
            <label className="shopifyFieldLabel">
              Favicon URL (optional)
              <input
                className="shopifyInput"
                placeholder="https://cdn.yourbrand.com/favicon.ico"
                value={form.faviconUrl}
                onChange={(e) => setForm((p) => ({ ...p, faviconUrl: e.target.value }))}
              />
            </label>
          </div>

          {/* Accent Color Picker */}
          <div style={{ display: "grid", gap: "8px" }}>
            <label className="shopifyFieldLabel">
              Signature Accent Color (Hex)
              <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
                <input
                  type="color"
                  value={/^#[0-9a-fA-F]{6}$/.test(form.accentColor) ? form.accentColor : "#2447C5"}
                  onChange={(e) => setForm((p) => ({ ...p, accentColor: e.target.value.toUpperCase() }))}
                  style={{ width: "42px", height: "36px", padding: "2px", border: "1px solid #d1d6e2", borderRadius: "8px", background: "#fff", cursor: "pointer" }}
                />
                <input
                  className="shopifyInput"
                  style={{ width: "120px", fontFamily: "monospace" }}
                  value={form.accentColor}
                  onChange={(e) => setForm((p) => ({ ...p, accentColor: e.target.value }))}
                />
                {ACCENT_PRESETS.map((preset) => (
                  <button
                    key={preset.hex}
                    type="button"
                    title={preset.name}
                    onClick={() => setForm((p) => ({ ...p, accentColor: preset.hex }))}
                    style={{
                      width: "24px",
                      height: "24px",
                      borderRadius: "999px",
                      background: preset.hex,
                      border: form.accentColor.toUpperCase() === preset.hex ? "2px solid #11141c" : "1px solid #d1d6e2",
                      cursor: "pointer",
                    }}
                  />
                ))}
              </div>
            </label>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
            <label className="shopifyFieldLabel">
              Email Sender Name
              <input
                className="shopifyInput"
                value={form.emailSenderName}
                onChange={(e) => setForm((p) => ({ ...p, emailSenderName: e.target.value }))}
              />
            </label>
            <label className="shopifyFieldLabel">
              Reply-To Support Email
              <input
                className="shopifyInput"
                type="email"
                placeholder="care@yourbrand.com"
                value={form.replyToEmail}
                onChange={(e) => setForm((p) => ({ ...p, replyToEmail: e.target.value }))}
              />
            </label>
          </div>

          <label className="shopifyFieldLabel">
            Invoice &amp; Packing Slip Footer Note
            <input
              className="shopifyInput"
              value={form.invoiceFooter}
              onChange={(e) => setForm((p) => ({ ...p, invoiceFooter: e.target.value }))}
            />
          </label>

          <label className="shopifyFieldLabel">
            Custom White-Label Domain (e.g. shop.yourbrand.com)
            <input
              className="shopifyInput"
              placeholder="shop.yourbrand.com"
              value={form.customDomain}
              onChange={(e) => setForm((p) => ({ ...p, customDomain: e.target.value }))}
            />
          </label>

          <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "13px", color: "#2d3444" }}>
            <input
              type="checkbox"
              checked={form.hidePoweredBy}
              onChange={(e) => setForm((p) => ({ ...p, hidePoweredBy: e.target.checked }))}
            />
            Hide &quot;Powered by CommerceOS&quot; badge on customer-facing portals (White-Label mode)
          </label>

          <div style={{ display: "flex", gap: "10px", alignItems: "center" }}>
            <button type="submit" className="shopifyBtnPrimary" disabled={saving}>
              {saving ? "Saving..." : "Save White-Label Branding"}
            </button>
          </div>
        </form>

        {/* Right Column: Live Preview + Custom Domain DNS Verification + Public Portal URLs */}
        <div style={{ display: "grid", gap: "16px", alignContent: "start" }}>
          {/* Live Brand Preview */}
          <section className="adminCard" style={{ padding: "18px", display: "grid", gap: "12px" }}>
            <div style={{ fontSize: "12px", fontWeight: 700, color: "#5a6376", textTransform: "uppercase" }}>
              Live Customer Portal Preview
            </div>
            <div style={{ border: "1px solid #e5e8f0", borderRadius: "12px", overflow: "hidden", background: "#fafafc" }}>
              <div
                style={{
                  background: "#ffffff",
                  borderBottom: "1px solid #e5e8f0",
                  padding: "12px 16px",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                  <img
                    src={form.logoUrl || "/brand-mark.svg"}
                    alt={form.brandName || "Brand"}
                    style={{ width: "28px", height: "28px", borderRadius: "7px", objectFit: "cover" }}
                  />
                  <div>
                    <div style={{ fontWeight: 800, fontSize: "14px", color: "#11141c" }}>
                      {form.brandName || "Your Brand"}
                    </div>
                    <div style={{ fontSize: "11px", color: "#5a6376" }}>
                      {form.tagline || "Official Storefront"}
                    </div>
                  </div>
                </div>
                <span
                  style={{
                    background: form.accentColor || "#2447C5",
                    color: "#ffffff",
                    padding: "6px 12px",
                    borderRadius: "8px",
                    fontSize: "12px",
                    fontWeight: 700,
                  }}
                >
                  Shop Now
                </span>
              </div>
              <div style={{ padding: "14px 16px", fontSize: "12px", color: "#5a6376" }}>
                {form.invoiceFooter || "Thank you for shopping with us."}
              </div>
            </div>
          </section>

          {/* Custom Domain DNS Setup */}
          <section className="adminCard" style={{ padding: "18px", display: "grid", gap: "12px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <Globe size={16} color="#2447c5" />
                <h3 style={{ margin: 0, fontSize: "15px", color: "#11141c" }}>Custom Domain DNS</h3>
              </div>
              {form.customDomain && (
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "4px",
                    padding: "3px 10px",
                    borderRadius: "999px",
                    fontSize: "11.5px",
                    fontWeight: 700,
                    background: domainMeta.domainVerified ? "#eef2ff" : "#fffbeb",
                    color: domainMeta.domainVerified ? "#1c39a3" : "#b45309",
                    border: `1px solid ${domainMeta.domainVerified ? "#ccd7ff" : "#fde68a"}`,
                  }}
                >
                  <ShieldCheck size={12} /> {domainMeta.domainVerified ? "Verified" : "Pending DNS"}
                </span>
              )}
            </div>

            {!form.customDomain ? (
              <p style={{ margin: 0, fontSize: "12.5px", color: "#5a6376" }}>
                Enter and save a custom domain (e.g. <code>shop.yourbrand.com</code>) on the left to generate your DNS CNAME and TXT verification records.
              </p>
            ) : (
              <div style={{ display: "grid", gap: "10px", fontSize: "12.5px" }}>
                <div style={{ background: "#f4f6fb", border: "1px solid #e5e8f0", borderRadius: "8px", padding: "10px 12px" }}>
                  <div style={{ fontWeight: 700, color: "#11141c" }}>1. CNAME Record</div>
                  <div style={{ fontFamily: "monospace", marginTop: "4px", color: "#2d3444" }}>
                    Host: <b>{form.customDomain}</b> &rarr; Target: <b>{domainMeta.cnameTarget}</b>
                  </div>
                </div>
                {domainMeta.domainVerificationToken && (
                  <div style={{ background: "#f4f6fb", border: "1px solid #e5e8f0", borderRadius: "8px", padding: "10px 12px" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <b style={{ color: "#11141c" }}>2. TXT Verification Record</b>
                      <button
                        type="button"
                        className="shopifyRowBtn"
                        style={{ padding: "2px 8px", fontSize: "11px" }}
                        onClick={() => copyValue("txt", domainMeta.domainVerificationToken)}
                      >
                        <Copy size={11} /> {copiedKey === "txt" ? "Copied" : "Copy"}
                      </button>
                    </div>
                    <div style={{ fontFamily: "monospace", marginTop: "4px", wordBreak: "break-all", color: "#2d3444" }}>
                      Host: <b>_commerceos.{form.customDomain}</b><br />
                      Value: <b>{domainMeta.domainVerificationToken}</b>
                    </div>
                  </div>
                )}
                <button
                  type="button"
                  className="shopifyRowBtn primary"
                  disabled={verifying}
                  onClick={handleVerifyDns}
                  style={{ justifySelf: "start" }}
                >
                  {verifying ? <Loader2 size={13} /> : <RefreshCw size={13} />}
                  {verifying ? "Checking DNS..." : "Verify Custom Domain DNS"}
                </button>
              </div>
            )}
          </section>

          {/* Customer-Facing Portal Links */}
          <section className="adminCard" style={{ padding: "18px", display: "grid", gap: "10px" }}>
            <h3 style={{ margin: 0, fontSize: "15px", color: "#11141c" }}>Customer-Facing White-Label Portals</h3>
            {[
              { key: "store", label: "Hosted Brand Storefront", path: portalLinks.storefrontPath },
              { key: "returns", label: "Self-Service Returns & Exchanges Portal", path: portalLinks.returnsPath },
              { key: "track", label: "Public Order Tracking Portal", path: portalLinks.trackingPath },
            ].map((item) => {
              const fullUrl = item.path ? `${origin}${item.path}` : "";
              return (
                <div
                  key={item.key}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: "8px",
                    padding: "10px 12px",
                    border: "1px solid #e5e8f0",
                    borderRadius: "8px",
                    background: "#fafafc",
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: "12.5px", fontWeight: 700, color: "#11141c" }}>{item.label}</div>
                    <div style={{ fontSize: "11.5px", fontFamily: "monospace", color: "#2447c5", overflow: "hidden", textOverflow: "ellipsis" }}>
                      {item.path}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: "6px" }}>
                    <button
                      type="button"
                      className="shopifyRowBtn"
                      onClick={() => copyValue(item.key, fullUrl)}
                    >
                      {copiedKey === item.key ? <CheckCircle2 size={12} /> : <Copy size={12} />}
                    </button>
                    {item.path && (
                      <a
                        href={item.path}
                        target="_blank"
                        rel="noreferrer"
                        className="shopifyRowBtn primary"
                        style={{ textDecoration: "none" }}
                      >
                        <ExternalLink size={12} />
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
          </section>
        </div>
      </div>
    </div>
  );
}
