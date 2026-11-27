"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, CheckCircle2, Clock, Copy, MapPin, Package, Search, Truck } from "lucide-react";
import { extractApiError } from "../../lib/apiClient";
import { formatTenantMoney } from "../../lib/formatCurrency";

const MILESTONES = [
  { key: "placed", label: "Order Placed" },
  { key: "confirmed", label: "Confirmed" },
  { key: "shipped", label: "Shipped" },
  { key: "out_for_delivery", label: "Out for Delivery" },
  { key: "delivered", label: "Delivered" },
];

function getStepIndex(orderStatus, courierStatus) {
  const s = `${orderStatus || ""} ${courierStatus || ""}`.toLowerCase();
  if (s.includes("deliver") && !s.includes("out for") && !s.includes("failed")) return 4;
  if (s.includes("out_for_delivery") || s.includes("out for delivery")) return 3;
  if (s.includes("shipped") || s.includes("booked") || s.includes("transit")) return 2;
  if (s.includes("confirm") || s.includes("process") || s.includes("ready")) return 1;
  return 0;
}

export default function OrderTrackingPortal({ initialOrderRef = "" }) {
  const [query, setQuery] = useState(initialOrderRef);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(Boolean(initialOrderRef));
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  const lookupOrder = useCallback(async (ref) => {
    const clean = String(ref || "").trim();
    if (!clean) return;
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`/api/v1/public/track/${encodeURIComponent(clean)}`, { cache: "no-store" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(json, "Order not found."));
      setResult(json);
    } catch (err) {
      setResult(null);
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialOrderRef) lookupOrder(initialOrderRef);
  }, [initialOrderRef, lookupOrder]);

  function handleSearch(e) {
    e.preventDefault();
    lookupOrder(query);
  }

  const brand = result?.brand;
  const order = result?.order;
  const currentStep = order ? getStepIndex(order.orderStatus, order.courierNormalizedStatus) : 0;

  return (
    <main style={{ minHeight: "100vh", background: "#fafafc", color: "#11141c", padding: "36px 20px 72px", fontFamily: '"Segoe UI Variable Text", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif' }}>
      <div style={{ maxWidth: "780px", margin: "0 auto", display: "grid", gap: "20px" }}>
        {/* Header */}
        <div style={{ textAlign: "center", display: "grid", gap: "8px" }}>
          <img src={brand?.logoUrl || "/brand-mark.svg"} alt={brand?.name || "CommerceOS"} style={{ width: 38, height: 38, borderRadius: 10, margin: "0 auto" }} />
          <h1 style={{ margin: 0, fontSize: "26px", fontWeight: 800, letterSpacing: "-0.025em" }}>
            {brand ? `${brand.name} Order Tracking` : "Track Your Order"}
          </h1>
          <p style={{ margin: 0, fontSize: "14px", color: "#5a6376" }}>
            Enter your Order Number (e.g. ORD-...) or Courier Tracking Number for live delivery milestones.
          </p>
        </div>

        {/* Search Box */}
        <form
          onSubmit={handleSearch}
          style={{
            background: "#ffffff",
            border: "1px solid #e5e8f0",
            borderRadius: "12px",
            padding: "12px",
            display: "flex",
            gap: "10px",
            boxShadow: "0 4px 14px rgba(17, 20, 28, 0.04)",
          }}
        >
          <div style={{ flex: 1, display: "flex", alignItems: "center", gap: "8px", paddingLeft: "8px" }}>
            <Search size={16} color="#5a6376" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Enter Order # or Courier Tracking #"
              style={{ flex: 1, border: "none", outline: "none", fontSize: "14px", background: "transparent" }}
            />
          </div>
          <button type="submit" className="shopifyBtnPrimary" disabled={loading}>
            {loading ? "Searching..." : "Track Order"}
          </button>
        </form>

        {error && <div className="adminErrorBanner">{error}</div>}

        {order && (
          <div style={{ display: "grid", gap: "16px" }}>
            {/* Status & Stepper Card */}
            <section style={{ background: "#ffffff", border: "1px solid #e5e8f0", borderRadius: "14px", padding: "24px", display: "grid", gap: "18px" }}>
              <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "flex-start", gap: "12px" }}>
                <div>
                  <span style={{ fontSize: "11.5px", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.08em", color: "#2447c5" }}>
                    Order {order.orderNumber}
                  </span>
                  <h2 style={{ margin: "4px 0 0", fontSize: "20px", fontWeight: 750, textTransform: "capitalize" }}>
                    {String(order.orderStatus || "pending").replaceAll("_", " ")}
                  </h2>
                  <div style={{ fontSize: "12.5px", color: "#5a6376", marginTop: "3px" }}>
                    Recipient: {order.customerFirstName} · Destination: {order.destinationCity || "—"}
                  </div>
                </div>
                <div style={{ textAlign: "right" }}>
                  <div style={{ fontSize: "18px", fontWeight: 800, color: "#11141c" }}>
                    {formatTenantMoney(Number(order.totalMinor || 0) / 100, order.currencyCode)}
                  </div>
                  <div style={{ fontSize: "12px", color: "#5a6376", textTransform: "uppercase" }}>
                    {order.paymentMethod} · {String(order.paymentStatus || "").replaceAll("_", " ")}
                  </div>
                </div>
              </div>

              {/* 5-step Milestone Stepper */}
              <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: "8px", paddingTop: "6px" }}>
                {MILESTONES.map((step, idx) => {
                  const done = idx <= currentStep;
                  return (
                    <div key={step.key} style={{ textAlign: "center", display: "grid", gap: "6px", justifyItems: "center" }}>
                      <div
                        style={{
                          width: "28px",
                          height: "28px",
                          borderRadius: "999px",
                          background: done ? "#2447c5" : "#eef1f7",
                          color: done ? "#ffffff" : "#8a93a6",
                          display: "grid",
                          placeItems: "center",
                          fontSize: "12px",
                          fontWeight: 700,
                        }}
                      >
                        {done ? <Check size={14} /> : idx + 1}
                      </div>
                      <span style={{ fontSize: "11.5px", fontWeight: done ? 700 : 500, color: done ? "#11141c" : "#8a93a6" }}>
                        {step.label}
                      </span>
                    </div>
                  );
                })}
              </div>

              {order.courierTrackingNumber && (
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 14px", borderRadius: "10px", background: "#f4f6fb", border: "1px solid #e5e8f0", fontSize: "13px" }}>
                  <div>
                    <Truck size={14} color="#2447c5" style={{ verticalAlign: "middle", marginRight: "6px" }} />
                    <strong>{order.courierProvider || "Courier"}</strong> · Tracking:{" "}
                    <code>{order.courierTrackingNumber}</code>
                  </div>
                  <button
                    type="button"
                    className="shopifyRowBtn"
                    onClick={() => {
                      navigator.clipboard?.writeText(order.courierTrackingNumber);
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1800);
                    }}
                  >
                    {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? "Copied" : "Copy"}
                  </button>
                </div>
              )}
            </section>

            {/* Shipment Timeline + Items */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(290px, 1fr))", gap: "16px" }}>
              <section style={{ background: "#ffffff", border: "1px solid #e5e8f0", borderRadius: "14px", padding: "20px", display: "grid", gap: "12px" }}>
                <h3 style={{ margin: 0, fontSize: "15px", fontWeight: 700, display: "flex", alignItems: "center", gap: "7px" }}>
                  <Clock size={15} color="#2447c5" /> Live Shipment Timeline
                </h3>
                <div style={{ display: "grid", gap: "12px" }}>
                  {(order.timeline || []).map((ev, i) => (
                    <div key={ev.id || i} style={{ display: "flex", gap: "10px", alignItems: "flex-start" }}>
                      <CheckCircle2 size={15} color="#2447c5" style={{ marginTop: "2px", flexShrink: 0 }} />
                      <div>
                        <div style={{ fontSize: "13px", fontWeight: 650, color: "#11141c" }}>
                          {ev.rawStatus || ev.status}
                          {ev.location ? <span style={{ color: "#5a6376", fontWeight: 500 }}> · {ev.location}</span> : null}
                        </div>
                        {ev.description && <div style={{ fontSize: "12px", color: "#5a6376" }}>{ev.description}</div>}
                        <div style={{ fontSize: "11px", color: "#8a93a6", marginTop: "2px" }}>
                          {ev.occurredAt ? new Date(ev.occurredAt).toLocaleString() : ""}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              <section style={{ background: "#ffffff", border: "1px solid #e5e8f0", borderRadius: "14px", padding: "20px", display: "grid", gap: "12px", alignContent: "start" }}>
                <h3 style={{ margin: 0, fontSize: "15px", fontWeight: 700, display: "flex", alignItems: "center", gap: "7px" }}>
                  <Package size={15} color="#2447c5" /> Items ({(order.items || []).length})
                </h3>
                <div style={{ display: "grid", gap: "8px" }}>
                  {(order.items || []).map((it, idx) => (
                    <div key={idx} style={{ display: "flex", justifyContent: "space-between", fontSize: "13px", paddingBottom: "8px", borderBottom: "1px solid #eef1f7" }}>
                      <div>
                        <div style={{ fontWeight: 600 }}>{it.title}</div>
                        <div style={{ fontSize: "11.5px", color: "#5a6376" }}>{it.variantLabel || "Standard"} × {it.quantity}</div>
                      </div>
                      <strong>{formatTenantMoney(Number(it.lineTotalMinor || 0) / 100, order.currencyCode)}</strong>
                    </div>
                  ))}
                </div>
                {brand?.publicSlug && (
                  <a href={`/store/${brand.publicSlug}`} className="shopifyBtnSecondary" style={{ justifyContent: "center", marginTop: "4px" }}>
                    <MapPin size={14} /> Back to {brand.name} Store
                  </a>
                )}
              </section>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
