"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Check,
  Copy,
  ExternalLink,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Store,
  Tag,
  Trash2,
} from "lucide-react";
import { apiFetch, extractApiError } from "../../lib/apiClient";
import { formatTenantMoney } from "../../lib/formatCurrency";

function money(minor, currency = "USD") {
  return formatTenantMoney(Number(minor || 0) / 100, currency);
}

export default function StorefrontHubPanel() {
  const [info, setInfo] = useState(null);
  const [coupons, setCoupons] = useState([]);
  const [links, setLinks] = useState([]);
  const [catalogProducts, setCatalogProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [copiedId, setCopiedId] = useState("");

  // Coupon form
  const [couponForm, setCouponForm] = useState({
    code: "",
    title: "",
    discountType: "percentage",
    discountValue: "10",
    minOrderMajor: "0",
    usageLimit: "",
  });

  // Checkout link form
  const [linkForm, setLinkForm] = useState({
    title: "WhatsApp Express Order",
    selectedProductId: "",
    customTitle: "",
    customPriceMajor: "",
    quantity: "1",
    shippingMajor: "0",
    couponCode: "",
    customerName: "",
    customerPhone: "",
    customerCity: "",
    maxUses: "1",
  });

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [infoRes, coupRes, linksRes, catRes] = await Promise.all([
        apiFetch("/api/v1/storefront/info", { cache: "no-store" }),
        apiFetch("/api/v1/storefront/coupons", { cache: "no-store" }),
        apiFetch("/api/v1/storefront/checkout-links", { cache: "no-store" }),
        apiFetch("/api/v1/catalog", { cache: "no-store" }),
      ]);
      const [infoJ, coupJ, linksJ, catJ] = await Promise.all([
        infoRes.json().catch(() => ({})),
        coupRes.json().catch(() => ({})),
        linksRes.json().catch(() => ({})),
        catRes.json().catch(() => ({})),
      ]);
      if (infoRes.ok) setInfo(infoJ.storefront || null);
      if (coupRes.ok) setCoupons(coupJ.coupons || []);
      if (linksRes.ok) setLinks(linksJ.links || []);
      if (catRes.ok) setCatalogProducts(catJ.products || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  function copyAbsolute(id, relativePath) {
    const url = typeof window !== "undefined" ? `${window.location.origin}${relativePath}` : relativePath;
    navigator.clipboard?.writeText(url);
    setCopiedId(id);
    setTimeout(() => setCopiedId(""), 1800);
  }

  async function handleCreateCoupon(e) {
    e.preventDefault();
    if (!couponForm.code.trim() || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const isFixed = couponForm.discountType === "fixed";
      const discountValue = isFixed
        ? Math.round(Number(couponForm.discountValue || 0) * 100)
        : Math.round(Number(couponForm.discountValue || 0));
      const res = await apiFetch("/api/v1/storefront/coupons", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: couponForm.code.trim().toUpperCase(),
          title: couponForm.title.trim(),
          discountType: couponForm.discountType,
          discountValue,
          minOrderMinor: Math.round(Number(couponForm.minOrderMajor || 0) * 100),
          usageLimit: couponForm.usageLimit ? Number(couponForm.usageLimit) : null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(data, "Unable to create coupon."));
      setCouponForm({ code: "", title: "", discountType: "percentage", discountValue: "10", minOrderMajor: "0", usageLimit: "" });
      setNotice(`Coupon "${data.coupon.code}" created and active on your storefront.`);
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleCoupon(coupon) {
    const res = await apiFetch(`/api/v1/storefront/coupons/${coupon.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isActive: !coupon.isActive }),
    });
    if (res.ok) await loadAll();
  }

  async function handleDeleteCoupon(id) {
    const res = await apiFetch(`/api/v1/storefront/coupons/${id}`, { method: "DELETE" });
    if (res.ok) await loadAll();
  }

  async function handleCreateLink(e) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const prod = catalogProducts.find((p) => p.id === linkForm.selectedProductId);
      const firstVar = prod?.variants?.[0];
      const itemTitle = prod ? prod.name || prod.title : linkForm.customTitle.trim();
      const unitPriceMinor = prod
        ? Math.round(Number(prod.price || 0) * 100)
        : Math.round(Number(linkForm.customPriceMajor || 0) * 100);

      if (!itemTitle) throw new Error("Select a product or enter a custom item name.");

      const res = await apiFetch("/api/v1/storefront/checkout-links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: linkForm.title.trim() || "Express Order Link",
          items: [
            {
              ...(prod?.id ? { productId: prod.id } : {}),
              ...(firstVar?.id ? { variantId: firstVar.id } : {}),
              title: itemTitle,
              sku: firstVar?.sku || prod?.sku || "",
              variantLabel: firstVar?.title || "Standard",
              quantity: Math.max(1, Number(linkForm.quantity || 1)),
              unitPriceMinor,
              imageUrl: prod?.image || prod?.images?.[0] || null,
            },
          ],
          shippingMinor: Math.round(Number(linkForm.shippingMajor || 0) * 100),
          couponCode: linkForm.couponCode.trim() || null,
          customerName: linkForm.customerName.trim(),
          customerPhone: linkForm.customerPhone.trim(),
          customerCity: linkForm.customerCity.trim(),
          maxUses: Math.max(1, Number(linkForm.maxUses || 1)),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(data, "Unable to create checkout link."));
      setNotice(`Shareable checkout link created: ${data.link.sharePath}`);
      setLinkForm((prev) => ({ ...prev, customTitle: "", customPriceMajor: "", customerName: "", customerPhone: "", customerCity: "" }));
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleLink(link) {
    const nextStatus = link.status === "active" ? "disabled" : "active";
    const res = await apiFetch(`/api/v1/storefront/checkout-links/${link.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: nextStatus }),
    });
    if (res.ok) await loadAll();
  }

  if (loading && !info) {
    return (
      <div style={{ padding: "28px", textAlign: "center", color: "#5a6376", background: "#ffffff", borderRadius: "12px", border: "1px solid #e5e8f0" }}>
        <Loader2 size={18} style={{ verticalAlign: "middle", marginRight: "8px" }} /> Loading storefront hub...
      </div>
    );
  }

  const currency = info?.currencyCode || "USD";

  return (
    <div style={{ display: "grid", gap: "20px" }}>
      {error && <div className="adminErrorBanner">{error}</div>}
      {notice && (
        <div style={{ background: "#eef2ff", border: "1px solid #ccd7ff", color: "#1c39a3", padding: "11px 14px", borderRadius: "10px", fontSize: "13px", fontWeight: 600 }}>
          {notice}
        </div>
      )}

      {/* Hosted Storefront & Tracking Portal Links */}
      <section style={{ background: "#ffffff", border: "1px solid #e5e8f0", borderRadius: "12px", padding: "20px 22px", display: "grid", gap: "14px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
          <div>
            <h2 style={{ margin: 0, fontSize: "17px", fontWeight: 750, color: "#11141c", display: "flex", alignItems: "center", gap: "8px" }}>
              <Store size={17} color="#2447c5" /> Hosted Storefront &amp; Branded Tracking
            </h2>
            <p style={{ margin: "4px 0 0", fontSize: "12.5px", color: "#5a6376" }}>
              Your active store <strong>{info?.storeName}</strong> has a live public storefront with real-time stock, coupons, and self-service tracking.
            </p>
          </div>
          <button type="button" className="shopifyBtnSecondary" onClick={loadAll}>
            <RefreshCw size={13} /> Refresh
          </button>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: "12px" }}>
          <div style={{ padding: "14px", borderRadius: "10px", background: "#f4f6fb", border: "1px solid #e5e8f0", display: "grid", gap: "8px" }}>
            <span style={{ fontSize: "11.5px", fontWeight: 700, textTransform: "uppercase", color: "#2447c5" }}>Live Storefront URL</span>
            <code style={{ fontSize: "13px", color: "#11141c", wordBreak: "break-all" }}>{info?.storefrontPath || "/store/..."}</code>
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              <button type="button" className="shopifyRowBtn" onClick={() => copyAbsolute("sf", info?.storefrontPath || "/")}>
                {copiedId === "sf" ? <Check size={13} /> : <Copy size={13} />} {copiedId === "sf" ? "Copied" : "Copy Link"}
              </button>
              <a href={info?.storefrontPath || "/"} target="_blank" rel="noreferrer" className="shopifyBtnPrimary" style={{ padding: "6px 12px", fontSize: "12px" }}>
                <ExternalLink size={12} /> Open Storefront
              </a>
            </div>
          </div>

          <div style={{ padding: "14px", borderRadius: "10px", background: "#f4f6fb", border: "1px solid #e5e8f0", display: "grid", gap: "8px" }}>
            <span style={{ fontSize: "11.5px", fontWeight: 700, textTransform: "uppercase", color: "#2447c5" }}>Public Order Tracking Portal</span>
            <code style={{ fontSize: "13px", color: "#11141c" }}>{info?.trackingPath || "/track"}</code>
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              <button type="button" className="shopifyRowBtn" onClick={() => copyAbsolute("tr", "/track")}>
                {copiedId === "tr" ? <Check size={13} /> : <Copy size={13} />} {copiedId === "tr" ? "Copied" : "Copy Link"}
              </button>
              <a href="/track" target="_blank" rel="noreferrer" className="shopifyBtnSecondary" style={{ padding: "6px 12px", fontSize: "12px" }}>
                <ExternalLink size={12} /> Open Tracking Portal
              </a>
            </div>
          </div>
        </div>
      </section>

      {/* 1-Click Shareable Checkout Links */}
      <section style={{ background: "#ffffff", border: "1px solid #e5e8f0", borderRadius: "12px", padding: "20px 22px", display: "grid", gap: "16px" }}>
        <div>
          <h3 style={{ margin: 0, fontSize: "16px", fontWeight: 700, color: "#11141c", display: "flex", alignItems: "center", gap: "8px" }}>
            <Link2 size={16} color="#2447c5" /> Shareable 1-Click Checkout Links (WhatsApp &amp; Instagram DM)
          </h3>
          <p style={{ margin: "4px 0 0", fontSize: "12.5px", color: "#5a6376" }}>
            Generate an express order link to close chat sales immediately with automatic stock reservation.
          </p>
        </div>

        <form onSubmit={handleCreateLink} style={{ display: "grid", gap: "10px", padding: "14px", background: "#fafafc", border: "1px solid #e5e8f0", borderRadius: "10px" }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "10px" }}>
            <label style={{ display: "grid", gap: "4px", fontSize: "12px", fontWeight: 600 }}>
              Link Title
              <input className="shopifyInput" value={linkForm.title} onChange={(e) => setLinkForm((f) => ({ ...f, title: e.target.value }))} required />
            </label>
            <label style={{ display: "grid", gap: "4px", fontSize: "12px", fontWeight: 600 }}>
              Catalog Product (or leave blank for custom)
              <select className="shopifySelect" value={linkForm.selectedProductId} onChange={(e) => setLinkForm((f) => ({ ...f, selectedProductId: e.target.value }))}>
                <option value="">— Custom Item —</option>
                {catalogProducts.map((p) => (
                  <option key={p.id} value={p.id}>{p.name || p.title} ({formatTenantMoney(p.price || 0, currency)})</option>
                ))}
              </select>
            </label>
            {!linkForm.selectedProductId && (
              <>
                <label style={{ display: "grid", gap: "4px", fontSize: "12px", fontWeight: 600 }}>
                  Custom Item Name
                  <input className="shopifyInput" value={linkForm.customTitle} onChange={(e) => setLinkForm((f) => ({ ...f, customTitle: e.target.value }))} placeholder="Custom Suit Bundle" />
                </label>
                <label style={{ display: "grid", gap: "4px", fontSize: "12px", fontWeight: 600 }}>
                  Unit Price ({currency})
                  <input type="number" min="0" step="0.01" className="shopifyInput" value={linkForm.customPriceMajor} onChange={(e) => setLinkForm((f) => ({ ...f, customPriceMajor: e.target.value }))} placeholder="4500" />
                </label>
              </>
            )}
            <label style={{ display: "grid", gap: "4px", fontSize: "12px", fontWeight: 600 }}>
              Quantity
              <input type="number" min="1" className="shopifyInput" value={linkForm.quantity} onChange={(e) => setLinkForm((f) => ({ ...f, quantity: e.target.value }))} />
            </label>
            <label style={{ display: "grid", gap: "4px", fontSize: "12px", fontWeight: 600 }}>
              Shipping Fee ({currency})
              <input type="number" min="0" step="0.01" className="shopifyInput" value={linkForm.shippingMajor} onChange={(e) => setLinkForm((f) => ({ ...f, shippingMajor: e.target.value }))} />
            </label>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: "10px" }}>
            <input className="shopifyInput" placeholder="Prefill Customer Name (opt)" value={linkForm.customerName} onChange={(e) => setLinkForm((f) => ({ ...f, customerName: e.target.value }))} />
            <input className="shopifyInput" placeholder="Prefill Phone (opt)" value={linkForm.customerPhone} onChange={(e) => setLinkForm((f) => ({ ...f, customerPhone: e.target.value }))} />
            <input className="shopifyInput" placeholder="Prefill City (opt)" value={linkForm.customerCity} onChange={(e) => setLinkForm((f) => ({ ...f, customerCity: e.target.value }))} />
            <input className="shopifyInput" placeholder="Coupon Code (opt)" value={linkForm.couponCode} onChange={(e) => setLinkForm((f) => ({ ...f, couponCode: e.target.value.toUpperCase() }))} />
          </div>

          <div>
            <button type="submit" className="shopifyBtnPrimary" disabled={busy}>
              <Plus size={14} /> {busy ? "Generating..." : "Generate Shareable Link"}
            </button>
          </div>
        </form>

        {links.length > 0 && (
          <div style={{ display: "grid", gap: "8px" }}>
            {links.map((l) => (
              <div key={l.id} style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "10px", padding: "10px 12px", borderRadius: "8px", border: "1px solid #e5e8f0" }}>
                <div>
                  <strong style={{ fontSize: "13.5px", color: "#11141c" }}>{l.title}</strong>{" "}
                  <span style={{ fontSize: "11.5px", padding: "2px 7px", borderRadius: "999px", background: l.status === "active" ? "#eef2ff" : "#f4f6fb", color: l.status === "active" ? "#2447c5" : "#5a6376", fontWeight: 650 }}>
                    {l.status} · {l.usedCount}/{l.maxUses} used
                  </span>
                  <div style={{ fontSize: "12px", color: "#5a6376", marginTop: "2px" }}>
                    <code>{l.sharePath}</code>
                  </div>
                </div>
                <div style={{ display: "flex", gap: "6px" }}>
                  <button type="button" className="shopifyRowBtn" onClick={() => copyAbsolute(l.id, l.sharePath)}>
                    {copiedId === l.id ? <Check size={13} /> : <Copy size={13} />} {copiedId === l.id ? "Copied" : "Copy"}
                  </button>
                  <a href={l.sharePath} target="_blank" rel="noreferrer" className="shopifyRowBtn">Open</a>
                  <button type="button" className="shopifyRowBtn" onClick={() => handleToggleLink(l)}>
                    {l.status === "active" ? "Disable" : "Enable"}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Discount Coupons Manager */}
      <section style={{ background: "#ffffff", border: "1px solid #e5e8f0", borderRadius: "12px", padding: "20px 22px", display: "grid", gap: "16px" }}>
        <div>
          <h3 style={{ margin: 0, fontSize: "16px", fontWeight: 700, color: "#11141c", display: "flex", alignItems: "center", gap: "8px" }}>
            <Tag size={16} color="#2447c5" /> Storefront Discount Coupons ({coupons.length})
          </h3>
        </div>

        <form onSubmit={handleCreateCoupon} style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "10px", alignItems: "end", padding: "14px", background: "#fafafc", border: "1px solid #e5e8f0", borderRadius: "10px" }}>
          <label style={{ display: "grid", gap: "4px", fontSize: "12px", fontWeight: 600 }}>
            Code
            <input className="shopifyInput" required value={couponForm.code} onChange={(e) => setCouponForm((f) => ({ ...f, code: e.target.value.toUpperCase() }))} placeholder="WELCOME10" />
          </label>
          <label style={{ display: "grid", gap: "4px", fontSize: "12px", fontWeight: 600 }}>
            Type
            <select className="shopifySelect" value={couponForm.discountType} onChange={(e) => setCouponForm((f) => ({ ...f, discountType: e.target.value }))}>
              <option value="percentage">Percentage (%)</option>
              <option value="fixed">Fixed ({currency})</option>
            </select>
          </label>
          <label style={{ display: "grid", gap: "4px", fontSize: "12px", fontWeight: 600 }}>
            Value
            <input type="number" min="1" required className="shopifyInput" value={couponForm.discountValue} onChange={(e) => setCouponForm((f) => ({ ...f, discountValue: e.target.value }))} />
          </label>
          <label style={{ display: "grid", gap: "4px", fontSize: "12px", fontWeight: 600 }}>
            Min Order ({currency})
            <input type="number" min="0" className="shopifyInput" value={couponForm.minOrderMajor} onChange={(e) => setCouponForm((f) => ({ ...f, minOrderMajor: e.target.value }))} />
          </label>
          <label style={{ display: "grid", gap: "4px", fontSize: "12px", fontWeight: 600 }}>
            Usage Limit (opt)
            <input type="number" min="1" className="shopifyInput" value={couponForm.usageLimit} onChange={(e) => setCouponForm((f) => ({ ...f, usageLimit: e.target.value }))} placeholder="Unlimited" />
          </label>
          <button type="submit" className="shopifyBtnPrimary" disabled={busy}>
            <Plus size={14} /> Add Coupon
          </button>
        </form>

        {coupons.length > 0 && (
          <div style={{ display: "grid", gap: "8px" }}>
            {coupons.map((c) => (
              <div key={c.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", padding: "10px 12px", borderRadius: "8px", border: "1px solid #e5e8f0" }}>
                <div>
                  <strong style={{ fontFamily: "monospace", color: "#2447c5", fontSize: "13.5px" }}>{c.code}</strong>{" "}
                  <span style={{ fontSize: "12.5px", color: "#2d3444", fontWeight: 600 }}>
                    {c.discountType === "percentage" ? `${c.discountValue}% off` : `${money(c.discountValue, currency)} off`}
                  </span>
                  <div style={{ fontSize: "11.5px", color: "#5a6376" }}>
                    Used {c.usedCount}{c.usageLimit ? ` / ${c.usageLimit}` : ""} · Min order {money(c.minOrderMinor, currency)} · {c.isActive ? "Active" : "Paused"}
                  </div>
                </div>
                <div style={{ display: "flex", gap: "6px" }}>
                  <button type="button" className="shopifyRowBtn" onClick={() => handleToggleCoupon(c)}>
                    {c.isActive ? "Pause" : "Activate"}
                  </button>
                  <button type="button" className="shopifyRowBtn danger" onClick={() => handleDeleteCoupon(c.id)} aria-label="Delete coupon">
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
