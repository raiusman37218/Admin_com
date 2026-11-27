"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, CreditCard, Landmark, Loader2, MapPin, ShieldCheck, Truck } from "lucide-react";
import { extractApiError } from "../../lib/apiClient";
import { formatTenantMoney } from "../../lib/formatCurrency";

function money(minor, currency = "USD") {
  return formatTenantMoney(Number(minor || 0) / 100, currency);
}

export default function CheckoutLinkPage({ token }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [confirmedOrder, setConfirmedOrder] = useState(null);

  const [form, setForm] = useState({
    customerName: "",
    customerPhone: "",
    customerEmail: "",
    addressLine1: "",
    city: "",
    postalCode: "",
    paymentMethod: "cod",
    paymentReference: "",
    notes: "",
  });

  useEffect(() => {
    fetch(`/api/v1/public/pay/${encodeURIComponent(token)}`, { cache: "no-store" })
      .then(async (res) => {
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(extractApiError(json, "Checkout link not found."));
        setData(json);
        const pre = json.link?.prefill || {};
        setForm((prev) => ({
          ...prev,
          customerName: pre.customerName || "",
          customerPhone: pre.customerPhone || "",
          customerEmail: pre.customerEmail || "",
          customerCity: pre.customerCity || "",
          city: pre.customerCity || "",
          paymentMethod: json.link?.paymentMethods?.[0] || "cod",
        }));
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, [token]);

  async function handleSubmit(e) {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError("");
    try {
      const res = await fetch(`/api/v1/public/pay/${encodeURIComponent(token)}/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(json, "Unable to complete checkout."));
      setConfirmedOrder(json.order);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", background: "#fafafc", color: "#5a6376" }}>
        <span><Loader2 size={18} style={{ verticalAlign: "middle", marginRight: "8px" }} /> Loading express checkout...</span>
      </main>
    );
  }

  if (!data?.link) {
    return (
      <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", background: "#fafafc", padding: "24px" }}>
        <div style={{ maxWidth: 440, width: "100%", background: "#ffffff", border: "1px solid #e5e8f0", borderRadius: 14, padding: 32, textAlign: "center" }}>
          <h1 style={{ margin: "0 0 8px", fontSize: 21, color: "#11141c" }}>Link Unavailable</h1>
          <p style={{ margin: 0, fontSize: 13.5, color: "#5a6376" }}>{error || "This checkout link does not exist."}</p>
        </div>
      </main>
    );
  }

  const { link, store } = data;
  const currency = link.currencyCode || store?.currencyCode || "USD";

  if (confirmedOrder) {
    return (
      <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", background: "#fafafc", padding: "24px" }}>
        <div style={{ maxWidth: 460, width: "100%", background: "#ffffff", border: "1px solid #e5e8f0", borderRadius: 14, padding: 32, textAlign: "center", display: "grid", gap: 14 }}>
          <CheckCircle2 size={44} color="#2447c5" style={{ margin: "0 auto" }} />
          <h1 style={{ margin: 0, fontSize: 22, color: "#11141c" }}>Order Confirmed</h1>
          <p style={{ margin: 0, fontSize: 13.5, color: "#5a6376" }}>
            Order <strong>{confirmedOrder.orderNumber}</strong> placed with <strong>{store?.name}</strong> for{" "}
            <strong>{money(confirmedOrder.totalMinor, confirmedOrder.currencyCode)}</strong>.
          </p>
          <a href={confirmedOrder.trackingUrl} className="shopifyBtnPrimary" style={{ justifyContent: "center", padding: "11px 16px" }}>
            <MapPin size={15} /> Track Order Status
          </a>
        </div>
      </main>
    );
  }

  return (
    <main style={{ minHeight: "100vh", background: "#fafafc", padding: "32px 20px", fontFamily: '"Segoe UI Variable Text", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif' }}>
      <div style={{ maxWidth: "960px", margin: "0 auto", display: "grid", gap: "20px" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "12px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <img src={store?.logoUrl || "/brand-mark.svg"} alt={store?.name} style={{ width: 32, height: 32, borderRadius: 8 }} />
            <div>
              <div style={{ fontSize: "16px", fontWeight: 750, color: "#11141c" }}>{store?.name}</div>
              <div style={{ fontSize: "12px", color: "#5a6376" }}>{link.title}</div>
            </div>
          </div>
          <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "12px", color: "#2447c5", fontWeight: 600 }}>
            <ShieldCheck size={15} /> Verified Express Checkout
          </span>
        </div>

        {link.status !== "active" ? (
          <div style={{ background: "#ffffff", border: "1px solid #e5e8f0", borderRadius: "14px", padding: "32px", textAlign: "center" }}>
            <h2 style={{ margin: "0 0 8px", color: "#11141c" }}>This checkout link is {link.status}</h2>
            <p style={{ margin: "0 0 16px", color: "#5a6376", fontSize: "13.5px" }}>
              Please contact {store?.name} for a new order link or browse the store directly.
            </p>
            {store?.publicSlug && (
              <a href={`/store/${store.publicSlug}`} className="shopifyBtnPrimary">Visit {store.name}</a>
            )}
          </div>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: "20px", alignItems: "start" }}>
            {/* Order Summary */}
            <section style={{ background: "#ffffff", border: "1px solid #e5e8f0", borderRadius: "14px", padding: "22px", display: "grid", gap: "14px" }}>
              <h2 style={{ margin: 0, fontSize: "16px", fontWeight: 700, color: "#11141c" }}>Order Summary</h2>
              <div style={{ display: "grid", gap: "10px" }}>
                {(link.items || []).map((it, idx) => (
                  <div key={idx} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", paddingBottom: "10px", borderBottom: "1px solid #eef1f7" }}>
                    <div>
                      <div style={{ fontSize: "13.5px", fontWeight: 650, color: "#11141c" }}>{it.title}</div>
                      <div style={{ fontSize: "12px", color: "#5a6376" }}>
                        {it.variantLabel || "Standard"} × {it.quantity}
                      </div>
                    </div>
                    <strong style={{ fontSize: "13.5px" }}>{money(it.unitPriceMinor * it.quantity, currency)}</strong>
                  </div>
                ))}
              </div>
              <div style={{ display: "grid", gap: "6px", fontSize: "13px", color: "#2d3444" }}>
                <div style={{ display: "flex", justifyContent: "space-between" }}><span>Subtotal</span><span>{money(link.subtotalMinor, currency)}</span></div>
                {link.discountMinor > 0 && (
                  <div style={{ display: "flex", justifyContent: "space-between", color: "#2447c5" }}>
                    <span>Coupon ({link.couponCode})</span><span>-{money(link.discountMinor, currency)}</span>
                  </div>
                )}
                <div style={{ display: "flex", justifyContent: "space-between" }}><span>Shipping</span><span>{link.shippingMinor === 0 ? "Free" : money(link.shippingMinor, currency)}</span></div>
                <div style={{ display: "flex", justifyContent: "space-between", borderTop: "1px solid #e5e8f0", paddingTop: "10px", fontSize: "16px", fontWeight: 800, color: "#11141c" }}>
                  <span>Total Due</span><span style={{ color: "#2447c5" }}>{money(link.totalMinor, currency)}</span>
                </div>
              </div>
            </section>

            {/* Buyer Details & Payment */}
            <form onSubmit={handleSubmit} style={{ background: "#ffffff", border: "1px solid #e5e8f0", borderRadius: "14px", padding: "22px", display: "grid", gap: "12px" }}>
              <h2 style={{ margin: 0, fontSize: "16px", fontWeight: 700, color: "#11141c" }}>Shipping &amp; Payment</h2>
              {error && <div className="adminErrorBanner">{error}</div>}
              <label style={{ display: "grid", gap: "4px", fontSize: "12.5px", fontWeight: 600 }}>
                Full Name *
                <input className="shopifyInput" required value={form.customerName} onChange={(e) => setForm((f) => ({ ...f, customerName: e.target.value }))} />
              </label>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
                <label style={{ display: "grid", gap: "4px", fontSize: "12.5px", fontWeight: 600 }}>
                  Phone *
                  <input className="shopifyInput" required value={form.customerPhone} onChange={(e) => setForm((f) => ({ ...f, customerPhone: e.target.value }))} />
                </label>
                <label style={{ display: "grid", gap: "4px", fontSize: "12.5px", fontWeight: 600 }}>
                  Email (optional)
                  <input className="shopifyInput" type="email" value={form.customerEmail} onChange={(e) => setForm((f) => ({ ...f, customerEmail: e.target.value }))} />
                </label>
              </div>
              <label style={{ display: "grid", gap: "4px", fontSize: "12.5px", fontWeight: 600 }}>
                Delivery Address *
                <input className="shopifyInput" required value={form.addressLine1} onChange={(e) => setForm((f) => ({ ...f, addressLine1: e.target.value }))} placeholder="House #, Street, Area" />
              </label>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
                <label style={{ display: "grid", gap: "4px", fontSize: "12.5px", fontWeight: 600 }}>
                  City *
                  <input className="shopifyInput" required value={form.city} onChange={(e) => setForm((f) => ({ ...f, city: e.target.value }))} />
                </label>
                <label style={{ display: "grid", gap: "4px", fontSize: "12.5px", fontWeight: 600 }}>
                  Postal Code
                  <input className="shopifyInput" value={form.postalCode} onChange={(e) => setForm((f) => ({ ...f, postalCode: e.target.value }))} />
                </label>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: `repeat(${(link.paymentMethods || ["cod"]).length}, 1fr)`, gap: "8px" }}>
                {(link.paymentMethods || ["cod"]).map((pm) => {
                  const Icon = pm === "cod" ? Truck : pm === "bank_transfer" ? Landmark : CreditCard;
                  const label = pm === "cod" ? "COD" : pm === "bank_transfer" ? "Bank Transfer" : "Card";
                  const active = form.paymentMethod === pm;
                  return (
                    <button
                      key={pm}
                      type="button"
                      onClick={() => setForm((f) => ({ ...f, paymentMethod: pm }))}
                      style={{
                        padding: "9px 8px",
                        borderRadius: "8px",
                        border: active ? "1.5px solid #2447c5" : "1px solid #e5e8f0",
                        background: active ? "#eef2ff" : "#ffffff",
                        color: active ? "#2447c5" : "#2d3444",
                        fontSize: "12px",
                        fontWeight: 650,
                        cursor: "pointer",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: "5px",
                      }}
                    >
                      <Icon size={14} /> {label}
                    </button>
                  );
                })}
              </div>

              <button type="submit" className="shopifyBtnPrimary" disabled={submitting} style={{ width: "100%", justifyContent: "center", padding: "11px 16px", marginTop: "4px" }}>
                {submitting ? "Confirming Order..." : `Confirm Order · ${money(link.totalMinor, currency)}`}
              </button>
            </form>
          </div>
        )}
      </div>
    </main>
  );
}
