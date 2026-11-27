"use client";

import { useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  CheckCircle2,
  Loader2,
  Package,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { extractApiError } from "../../lib/apiClient";
import { formatTenantMoney } from "../../lib/formatCurrency";

function money(minor, currency = "USD") {
  return formatTenantMoney(Number(minor || 0) / 100, currency);
}

const RESOLUTION_OPTIONS = [
  {
    id: "store_credit",
    label: "Instant Store Credit",
    desc: "Fastest option — credited directly to your customer wallet once approved.",
    icon: Wallet,
  },
  {
    id: "exchange",
    label: "Exchange Replacement",
    desc: "Swap for another size, color, or replacement unit.",
    icon: RefreshCw,
  },
  {
    id: "refund",
    label: "Refund to Bank / Payment Method",
    desc: "Refund processed after warehouse quality inspection.",
    icon: RotateCcw,
  },
];

export default function SelfServiceReturnsPortal() {
  const [step, setStep] = useState("lookup"); // "lookup" | "select" | "submitted"
  const [orderNumber, setOrderNumber] = useState("");
  const [contact, setContact] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const [lookupData, setLookupData] = useState(null);
  const [selectedQtyByItem, setSelectedQtyByItem] = useState({});
  const [resolutionType, setResolutionType] = useState("store_credit");
  const [reason, setReason] = useState("");
  const [submittedRma, setSubmittedRma] = useState(null);

  const accentColor = lookupData?.store?.accentColor || "#2447C5";

  async function handleLookup(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/v1/public/returns/lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderNumber: orderNumber.trim(),
          contact: contact.trim(),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(json, "Could not find a matching order."));

      setLookupData(json);
      const initialQtys = {};
      for (const it of json.items || []) {
        initialQtys[it.id] = it.quantity;
      }
      setSelectedQtyByItem(initialQtys);
      setStep("select");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmitReturn(e) {
    e.preventDefault();
    const chosenItems = Object.entries(selectedQtyByItem)
      .filter(([, qty]) => Number(qty) > 0)
      .map(([orderItemId, quantity]) => ({ orderItemId, quantity: Number(quantity) }));

    if (chosenItems.length === 0) {
      setError("Please select at least one item to return or exchange.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/v1/public/returns/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderNumber: lookupData.order.orderNumber,
          contact: contact.trim(),
          resolutionType,
          reason: reason.trim(),
          items: chosenItems,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(json, "Unable to submit return request."));
      setSubmittedRma(json.rma);
      setStep("submitted");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      style={{
        minHeight: "100vh",
        background: "#fafafc",
        color: "#11141c",
        fontFamily: "var(--font-sans, system-ui, -apple-system, sans-serif)",
        padding: "32px 16px 64px",
      }}
    >
      <div style={{ maxWidth: "740px", margin: "0 auto", display: "grid", gap: "20px" }}>
        {/* Header */}
        <header
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: "12px",
            background: "#ffffff",
            border: "1px solid #e5e8f0",
            borderRadius: "14px",
            padding: "16px 20px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            <div
              style={{
                width: "40px",
                height: "40px",
                borderRadius: "10px",
                background: "#eef2ff",
                border: "1px solid #ccd7ff",
                display: "grid",
                placeItems: "center",
                color: accentColor,
              }}
            >
              <RotateCcw size={18} />
            </div>
            <div>
              <h1 style={{ margin: 0, fontSize: "18px", fontWeight: 800 }}>
                {lookupData?.store?.name ? `${lookupData.store.name} — Returns & Exchanges` : "Self-Service Returns & Exchanges"}
              </h1>
              <p style={{ margin: "2px 0 0", fontSize: "12.5px", color: "#5a6376" }}>
                Start a return, swap for an exchange, or claim instant store credit in seconds
              </p>
            </div>
          </div>
          <Link
            href="/track"
            style={{
              fontSize: "13px",
              fontWeight: 600,
              color: accentColor,
              textDecoration: "none",
              padding: "7px 12px",
              borderRadius: "8px",
              border: "1px solid #d1d6e2",
              background: "#ffffff",
            }}
          >
            Track Order
          </Link>
        </header>

        {error && (
          <div
            style={{
              background: "#fef2f2",
              border: "1px solid #fecaca",
              color: "#b91c1c",
              padding: "12px 16px",
              borderRadius: "10px",
              fontSize: "13.5px",
              fontWeight: 600,
            }}
          >
            {error}
          </div>
        )}

        {/* STEP 1: ORDER OWNERSHIP LOOKUP */}
        {step === "lookup" && (
          <form
            onSubmit={handleLookup}
            style={{
              background: "#ffffff",
              border: "1px solid #e5e8f0",
              borderRadius: "16px",
              padding: "28px",
              display: "grid",
              gap: "16px",
            }}
          >
            <div>
              <h2 style={{ margin: 0, fontSize: "17px", fontWeight: 800 }}>Find Your Order</h2>
              <p style={{ margin: "4px 0 0", fontSize: "13px", color: "#5a6376" }}>
                Enter your Order Number and the phone number or email address used at checkout.
              </p>
            </div>

            <div style={{ display: "grid", gap: "12px" }}>
              <label style={{ display: "grid", gap: "6px", fontSize: "13px", fontWeight: 600, color: "#2d3444" }}>
                Order Number *
                <input
                  required
                  placeholder="e.g. ORD-2026-1001"
                  value={orderNumber}
                  onChange={(e) => setOrderNumber(e.target.value)}
                  style={{
                    height: "42px",
                    padding: "0 12px",
                    borderRadius: "9px",
                    border: "1px solid #d1d6e2",
                    fontSize: "14px",
                  }}
                />
              </label>
              <label style={{ display: "grid", gap: "6px", fontSize: "13px", fontWeight: 600, color: "#2d3444" }}>
                Phone Number or Email Address *
                <input
                  required
                  placeholder="e.g. +923001234567 or you@example.com"
                  value={contact}
                  onChange={(e) => setContact(e.target.value)}
                  style={{
                    height: "42px",
                    padding: "0 12px",
                    borderRadius: "9px",
                    border: "1px solid #d1d6e2",
                    fontSize: "14px",
                  }}
                />
              </label>
            </div>

            <button
              type="submit"
              disabled={busy}
              style={{
                height: "44px",
                borderRadius: "10px",
                border: "none",
                background: accentColor,
                color: "#ffffff",
                fontWeight: 700,
                fontSize: "14px",
                cursor: busy ? "not-allowed" : "pointer",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "8px",
              }}
            >
              {busy ? <Loader2 size={16} className="spin" /> : <ShieldCheck size={16} />}
              {busy ? "Verifying Order..." : "Verify & Continue"}
            </button>
          </form>
        )}

        {/* STEP 2: SELECT ITEMS & RESOLUTION */}
        {step === "select" && lookupData && (
          <div style={{ display: "grid", gap: "16px" }}>
            <div
              style={{
                background: "#ffffff",
                border: "1px solid #e5e8f0",
                borderRadius: "14px",
                padding: "18px 20px",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: "12px",
              }}
            >
              <div>
                <div style={{ fontSize: "12px", color: "#5a6376", fontWeight: 600 }}>
                  Verified Order · {lookupData.order.customerMaskedName} ({lookupData.order.city || "Verified"})
                </div>
                <div style={{ fontSize: "18px", fontWeight: 800, marginTop: "2px" }}>
                  #{lookupData.order.orderNumber}
                </div>
                <div style={{ fontSize: "12.5px", color: lookupData.eligibility?.eligible ? accentColor : "#b91c1c", fontWeight: 600, marginTop: "4px" }}>
                  {lookupData.eligibility?.reason}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setStep("lookup");
                  setError("");
                }}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px",
                  padding: "7px 12px",
                  borderRadius: "8px",
                  border: "1px solid #d1d6e2",
                  background: "#ffffff",
                  color: "#2d3444",
                  fontWeight: 600,
                  fontSize: "12.5px",
                  cursor: "pointer",
                }}
              >
                <ArrowLeft size={14} /> Check Another Order
              </button>
            </div>

            {/* Existing RMA requests if any */}
            {(lookupData.existingReturns || []).length > 0 && (
              <div
                style={{
                  background: "#eef2ff",
                  border: "1px solid #ccd7ff",
                  borderRadius: "12px",
                  padding: "16px 18px",
                  display: "grid",
                  gap: "8px",
                }}
              >
                <div style={{ fontWeight: 800, fontSize: "14px", color: "#1c39a3" }}>
                  Existing Return Requests for #{lookupData.order.orderNumber}
                </div>
                {lookupData.existingReturns.map((r) => (
                  <div
                    key={r.id}
                    style={{
                      background: "#ffffff",
                      border: "1px solid #ccd7ff",
                      borderRadius: "8px",
                      padding: "10px 12px",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: "8px",
                      fontSize: "13px",
                    }}
                  >
                    <div>
                      <b style={{ fontFamily: "monospace", color: accentColor }}>{r.rmaNumber}</b> ·{" "}
                      <span>{r.resolutionType.replace("_", " ")}</span>
                      <div style={{ fontSize: "12px", color: "#5a6376" }}>{r.returnReason}</div>
                    </div>
                    <span
                      style={{
                        padding: "3px 10px",
                        borderRadius: "999px",
                        background: "#eef2ff",
                        color: "#1c39a3",
                        fontWeight: 700,
                        fontSize: "12px",
                      }}
                    >
                      {r.returnStatus}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {lookupData.eligibility?.eligible && (
              <form
                onSubmit={handleSubmitReturn}
                style={{
                  background: "#ffffff",
                  border: "1px solid #e5e8f0",
                  borderRadius: "16px",
                  padding: "24px",
                  display: "grid",
                  gap: "18px",
                }}
              >
                <div>
                  <h3 style={{ margin: "0 0 10px", fontSize: "15px", fontWeight: 800 }}>
                    1. Select Items to Return
                  </h3>
                  <div style={{ display: "grid", gap: "8px" }}>
                    {(lookupData.items || []).map((it) => {
                      const chosenQty = selectedQtyByItem[it.id] ?? 0;
                      return (
                        <div
                          key={it.id}
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            gap: "12px",
                            padding: "12px",
                            borderRadius: "10px",
                            border: chosenQty > 0 ? `1.5px solid ${accentColor}` : "1px solid #e5e8f0",
                            background: chosenQty > 0 ? "#f4f6fb" : "#ffffff",
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                            <Package size={16} color="#5a6376" />
                            <div>
                              <div style={{ fontWeight: 700, fontSize: "13.5px" }}>{it.title}</div>
                              <div style={{ fontSize: "12px", color: "#5a6376" }}>
                                {it.sku ? `SKU: ${it.sku} · ` : ""}
                                Ordered: {it.quantity} · {money(it.unitPriceMinor, lookupData.order.currencyCode)}
                              </div>
                            </div>
                          </div>
                          <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "12.5px", fontWeight: 600 }}>
                            Qty:
                            <input
                              type="number"
                              min="0"
                              max={it.quantity}
                              value={chosenQty}
                              onChange={(e) =>
                                setSelectedQtyByItem((prev) => ({
                                  ...prev,
                                  [it.id]: Math.max(0, Math.min(it.quantity, Number(e.target.value || 0))),
                                }))
                              }
                              style={{
                                width: "64px",
                                height: "34px",
                                padding: "0 8px",
                                borderRadius: "8px",
                                border: "1px solid #d1d6e2",
                              }}
                            />
                          </label>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <h3 style={{ margin: "0 0 10px", fontSize: "15px", fontWeight: 800 }}>
                    2. Preferred Resolution
                  </h3>
                  <div style={{ display: "grid", gap: "8px" }}>
                    {RESOLUTION_OPTIONS.map((opt) => {
                      const Icon = opt.icon;
                      const active = resolutionType === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setResolutionType(opt.id)}
                          style={{
                            textAlign: "left",
                            padding: "12px 14px",
                            borderRadius: "10px",
                            border: active ? `1.5px solid ${accentColor}` : "1px solid #e5e8f0",
                            background: active ? "#eef2ff" : "#ffffff",
                            cursor: "pointer",
                            display: "flex",
                            alignItems: "flex-start",
                            gap: "10px",
                          }}
                        >
                          <Icon size={17} color={active ? accentColor : "#5a6376"} style={{ marginTop: "2px" }} />
                          <div>
                            <div style={{ fontWeight: 700, fontSize: "13.5px", color: "#11141c" }}>{opt.label}</div>
                            <div style={{ fontSize: "12px", color: "#5a6376", marginTop: "2px" }}>{opt.desc}</div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <label style={{ display: "grid", gap: "6px", fontSize: "13px", fontWeight: 700, color: "#2d3444" }}>
                  3. Reason for Return / Exchange *
                  <textarea
                    required
                    rows={3}
                    placeholder="e.g. Size runs small — would like to exchange for Medium or receive store credit..."
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    style={{
                      padding: "10px 12px",
                      borderRadius: "9px",
                      border: "1px solid #d1d6e2",
                      fontSize: "13.5px",
                      fontFamily: "inherit",
                    }}
                  />
                </label>

                <button
                  type="submit"
                  disabled={busy}
                  style={{
                    height: "44px",
                    borderRadius: "10px",
                    border: "none",
                    background: accentColor,
                    color: "#ffffff",
                    fontWeight: 700,
                    fontSize: "14px",
                    cursor: busy ? "not-allowed" : "pointer",
                  }}
                >
                  {busy ? "Submitting Request..." : "Submit Return / Exchange Request"}
                </button>
              </form>
            )}
          </div>
        )}

        {/* STEP 3: SUBMITTED CONFIRMATION */}
        {step === "submitted" && submittedRma && (
          <div
            style={{
              background: "#ffffff",
              border: "1px solid #ccd7ff",
              borderRadius: "16px",
              padding: "32px 24px",
              textAlign: "center",
              display: "grid",
              gap: "12px",
              justifyItems: "center",
            }}
          >
            <div
              style={{
                width: "52px",
                height: "52px",
                borderRadius: "999px",
                background: "#eef2ff",
                color: accentColor,
                display: "grid",
                placeItems: "center",
              }}
            >
              <CheckCircle2 size={28} />
            </div>
            <h2 style={{ margin: 0, fontSize: "20px", fontWeight: 800 }}>Return Request Submitted</h2>
            <div
              style={{
                fontFamily: "monospace",
                fontSize: "18px",
                fontWeight: 800,
                color: accentColor,
                background: "#f4f6fb",
                padding: "8px 16px",
                borderRadius: "8px",
                border: "1px solid #ccd7ff",
              }}
            >
              {submittedRma.rmaNumber}
            </div>
            <p style={{ margin: 0, fontSize: "13.5px", color: "#5a6376", maxWidth: "460px" }}>
              Your <b>{submittedRma.resolutionType.replace("_", " ")}</b> request has been logged with the brand&apos;s operations desk. You can re-enter your order details here anytime to check inspection and approval status.
            </p>
            <button
              type="button"
              onClick={() => {
                setStep("lookup");
                setSubmittedRma(null);
                setReason("");
              }}
              style={{
                marginTop: "8px",
                padding: "9px 18px",
                borderRadius: "9px",
                border: "1px solid #d1d6e2",
                background: "#ffffff",
                color: "#11141c",
                fontWeight: 700,
                fontSize: "13px",
                cursor: "pointer",
              }}
            >
              Return to Portal Home
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
