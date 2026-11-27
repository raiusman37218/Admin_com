"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertOctagon,
  Barcode,
  CheckCircle2,
  Clock,
  MapPin,
  Package,
  Plus,
  Printer,
  RefreshCw,
  Route,
  Search,
  Sparkles,
  Truck,
  X,
} from "lucide-react";
import { apiFetch } from "../../lib/apiClient";
import { formatTenantMoney } from "../../lib/formatCurrency";
import DispatchDeskPanel from "./DispatchDeskPanel";

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function openPrintableLabel(shipment) {
  const win = window.open("", "_blank", "width=520,height=700");
  if (!win) return;
  const itemsHtml = (shipment.items || [])
    .map((it) => `<li>${escapeHtml(it.title)} ${it.sku ? `(${escapeHtml(it.sku)})` : ""} × <b>${escapeHtml(it.quantity)}</b></li>`)
    .join("");
  win.document.write(`<!doctype html><html><head><title>AWB Label — ${escapeHtml(shipment.order_number)}</title>
  <style>
    body{font-family:system-ui,-apple-system,sans-serif;padding:24px;color:#0f172a;margin:0}
    .label{border:2px solid #0f172a;padding:18px;max-width:440px;margin:auto}
    .row{display:flex;justify-content:space-between;align-items:center;border-bottom:1px dashed #94a3b8;padding:10px 0}
    .track{font-family:monospace;font-size:20px;font-weight:800;letter-spacing:1.5px;text-align:center;padding:12px;background:#f8fafc;border:1px solid #cbd5e1;margin:10px 0}
    .cod{font-size:18px;font-weight:800}
    ul{margin:6px 0 0;padding-left:18px;font-size:13px}
    @media print { .no-print { display: none; } }
  </style></head><body>
  <div class="label">
    <div class="row">
      <div><b style="font-size:17px">DISPATCH AWB SLIP</b><div style="font-size:12px;color:#475569">${escapeHtml(shipment.courierName || shipment.provider)}</div></div>
      <div style="text-align:right"><b>#${escapeHtml(shipment.order_number)}</b><div style="font-size:11px;color:#64748b">${escapeHtml(new Date(shipment.created_at).toLocaleDateString())}</div></div>
    </div>
    <div class="track">${escapeHtml(shipment.courier_tracking_number || shipment.order_number)}</div>
    <div class="row">
      <div>
        <div style="font-size:11px;color:#64748b;font-weight:700">CONSIGNEE</div>
        <div style="font-weight:700;font-size:15px">${escapeHtml(shipment.shipping_full_name)}</div>
        <div style="font-size:13px">${escapeHtml(shipment.shipping_phone || "—")}</div>
        <div style="font-size:13px;margin-top:4px">${escapeHtml(shipment.shipping_address || "")}, <b>${escapeHtml(shipment.shipping_city || "")}</b></div>
      </div>
    </div>
    <div class="row">
      <div style="font-size:12px;color:#475569">AMOUNT TO COLLECT (COD)</div>
      <div class="cod">${escapeHtml(formatTenantMoney(shipment.cod_amount || 0, shipment.currency_code || "USD"))}</div>
    </div>
    <div style="padding-top:10px">
      <div style="font-size:11px;color:#64748b;font-weight:700">CONTENTS</div>
      <ul>${itemsHtml || "<li>Order items</li>"}</ul>
    </div>
  </div>
  <div class="no-print" style="text-align:center;margin-top:16px">
    <button onclick="window.print()" style="padding:10px 20px;background:#0f172a;color:#fff;border:none;border-radius:6px;cursor:pointer;font-weight:700">Print Shipping Label</button>
  </div>
  </body></html>`);
  win.document.close();
}

export default function ShippingHubWorkspace({ initialTab = "awaiting" }) {
  const [subTab, setSubTab] = useState(initialTab);
  const [couriers, setCouriers] = useState([]);
  const [shipments, setShipments] = useState([]);
  const [awaitingBooking, setAwaitingBooking] = useState([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Selected carrier override per awaiting orderId
  const [selectedCarrierByOrder, setSelectedCarrierByOrder] = useState({});

  // Partial fulfillment booking modal
  const [bookModalOrder, setBookModalOrder] = useState(null);
  const [bookModalCarrierId, setBookModalCarrierId] = useState("");
  const [bookModalQtys, setBookModalQtys] = useState({});

  // Timeline drawer
  const [timelineShipment, setTimelineShipment] = useState(null);

  // NDR resolution modal
  const [ndrOrder, setNdrOrder] = useState(null);
  const [ndrAction, setNdrAction] = useState("reattempt");
  const [ndrNote, setNdrNote] = useState("");
  const [ndrAddress, setNdrAddress] = useState("");
  const [ndrCity, setNdrCity] = useState("");
  const [ndrPhone, setNdrPhone] = useState("");

  // Add / Edit Carrier Routing modal
  const [carrierModalOpen, setCarrierModalOpen] = useState(false);
  const [carrierForm, setCarrierForm] = useState({
    id: "",
    name: "",
    provider: "postex",
    status: "active",
    isDefault: false,
    apiBaseUrl: "",
    token: "",
    apiSecret: "",
    sandbox: false,
    coveredCities: "",
    estimatedCostPkr: "",
    priority: "10",
    codEnabled: true,
    prepaidEnabled: true,
  });

  const loadHub = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await apiFetch("/api/v1/couriers/operations", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || data?.error || "Unable to load Shipping Hub.");
      setCouriers(data.couriers || []);
      setShipments(data.shipments || []);
      setAwaitingBooking(data.awaitingBooking || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadHub();
  }, [loadHub]);

  useEffect(() => {
    if (!carrierModalOpen && !ndrOrder && !timelineShipment) return undefined;
    function handleEsc(event) {
      if (event.key !== "Escape") return;
      if (carrierModalOpen) setCarrierModalOpen(false);
      else if (ndrOrder) setNdrOrder(null);
      else if (timelineShipment) setTimelineShipment(null);
    }
    window.addEventListener("keydown", handleEsc);
    return () => window.removeEventListener("keydown", handleEsc);
  }, [carrierModalOpen, ndrOrder, timelineShipment]);

  async function handleQuickBook(order) {
    const carrierId = selectedCarrierByOrder[order.id] || order.recommendedCarrier?.id || couriers.find((c) => c.status === "active")?.id || "";
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch(`/api/v1/couriers/book/${order.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ courierAccountId: carrierId || undefined }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || data?.error || "Booking failed.");
      setNotice(`Booked #${order.order_number} -> Tracking ${data.booking?.trackingNumber || "assigned"}`);
      await loadHub();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function openPartialBookModal(order) {
    setBookModalOrder(order);
    setBookModalCarrierId(selectedCarrierByOrder[order.id] || order.recommendedCarrier?.id || couriers[0]?.id || "");
    const qtys = {};
    for (const it of order.items || []) {
      qtys[it.id] = it.remainingQty > 0 ? it.remainingQty : it.quantity;
    }
    setBookModalQtys(qtys);
  }

  async function handleConfirmModalBook(e) {
    e.preventDefault();
    if (!bookModalOrder) return;
    setBusy(true);
    setError("");
    try {
      const items = (bookModalOrder.items || [])
        .map((it) => ({ orderItemId: it.id, quantity: Number(bookModalQtys[it.id] || 0) }))
        .filter((it) => it.quantity > 0);
      const res = await apiFetch(`/api/v1/couriers/book/${bookModalOrder.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          courierAccountId: bookModalCarrierId || undefined,
          ...(items.length > 0 ? { items } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || data?.error || "Booking failed.");
      setNotice(`Shipment booked for #${bookModalOrder.order_number} -> ${data.booking?.trackingNumber || ""}`);
      setBookModalOrder(null);
      await loadHub();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSyncTracking(orderId = null) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = orderId
        ? await apiFetch("/api/v1/couriers/sync", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ orderId }),
          })
        : await apiFetch("/api/v1/couriers/operations", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "sync_all" }),
          });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || data?.error || "Tracking sync failed.");
      setNotice(orderId ? `Synced tracking status for order.` : `Synced ${data.synced ?? 0} shipment(s).`);
      await loadHub();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function openNdrModal(shipment) {
    setNdrOrder(shipment);
    setNdrAction("reattempt");
    setNdrNote("");
    setNdrAddress(shipment.shipping_address || "");
    setNdrCity(shipment.shipping_city || "");
    setNdrPhone(shipment.shipping_phone || "");
  }

  async function handleResolveNdr(e) {
    e.preventDefault();
    if (!ndrOrder) return;
    setBusy(true);
    setError("");
    try {
      const res = await apiFetch(`/api/v1/couriers/shipments/${ndrOrder.id}/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: ndrAction,
          note: ndrNote,
          ...(ndrAction === "update_address" ? { newAddress: ndrAddress, newCity: ndrCity, newPhone: ndrPhone } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || data?.error || "Resolution failed.");
      setNotice(`Shipment #${ndrOrder.order_number} resolved -> ${data.status}`);
      setNdrOrder(null);
      await loadHub();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function openEditCarrier(c = null) {
    if (!c) {
      setCarrierForm({
        id: "",
        name: "",
        provider: "postex",
        status: "active",
        isDefault: couriers.length === 0,
        apiBaseUrl: "",
        token: "",
        apiSecret: "",
        sandbox: false,
        coveredCities: "Karachi, Lahore, Islamabad",
        estimatedCostPkr: "250",
        priority: "10",
        codEnabled: true,
        prepaidEnabled: true,
      });
    } else {
      const s = c.settings || {};
      setCarrierForm({
        id: c.id,
        name: c.name || "",
        provider: c.provider || "manual",
        status: c.status || "active",
        isDefault: Boolean(c.isDefault),
        apiBaseUrl: c.apiBaseUrl || "",
        token: "",
        apiSecret: "",
        sandbox: Boolean(s.sandbox),
        coveredCities: Array.isArray(s.coveredCities) ? s.coveredCities.join(", ") : "",
        estimatedCostPkr: s.estimatedCostPkr !== undefined ? String(s.estimatedCostPkr) : "",
        priority: s.priority !== undefined ? String(s.priority) : "10",
        codEnabled: s.codEnabled !== false,
        prepaidEnabled: s.prepaidEnabled !== false,
      });
    }
    setCarrierModalOpen(true);
  }

  async function handleSaveCarrier(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const cities = carrierForm.coveredCities
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
      const settings = {
        coveredCities: cities,
        estimatedCostPkr: carrierForm.estimatedCostPkr !== "" ? Number(carrierForm.estimatedCostPkr) : undefined,
        priority: Number(carrierForm.priority || 0),
        codEnabled: carrierForm.codEnabled,
        prepaidEnabled: carrierForm.prepaidEnabled,
        sandbox: Boolean(carrierForm.sandbox),
      };
      const credentials = {};
      if (carrierForm.token.trim()) {
        credentials.apiToken = carrierForm.token.trim();
        credentials.apiKey = carrierForm.token.trim();
      }
      if (carrierForm.apiSecret.trim()) {
        credentials.apiSecret = carrierForm.apiSecret.trim();
      }
      if (carrierForm.sandbox) {
        credentials.sandbox = "true";
      }
      const payload = {
        ...(carrierForm.id ? { id: carrierForm.id } : {}),
        name: carrierForm.name,
        provider: carrierForm.provider,
        status: carrierForm.status,
        isDefault: carrierForm.isDefault,
        apiBaseUrl: carrierForm.apiBaseUrl || null,
        ...(Object.keys(credentials).length > 0 ? { credentials } : {}),
        settings,
      };
      const res = await apiFetch("/api/v1/couriers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message || data?.error || "Unable to save carrier.");
      setCarrierModalOpen(false);
      setNotice(`Carrier "${carrierForm.name}" routing & configuration saved.`);
      await loadHub();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const ndrQueue = useMemo(() => shipments.filter((s) => s.isNdr || s.isDelayed), [shipments]);
  const deliveredCount = useMemo(() => shipments.filter((s) => s.courier_normalized_status === "delivered").length, [shipments]);

  const filterBySearch = (rows) => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) =>
      `${r.order_number} ${r.shipping_full_name} ${r.shipping_city} ${r.courier_tracking_number || ""} ${r.courierName || ""}`
        .toLowerCase()
        .includes(q),
    );
  };

  return (
    <div style={{ display: "grid", gap: "18px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "12px" }}>
        <div>
          <h1 style={{ margin: 0, fontSize: "22px", fontWeight: 700, color: "#0f172a" }}>Unified Shipping Hub</h1>
          <p style={{ margin: "2px 0 0", fontSize: "13px", color: "#64748b" }}>
            Smart carrier rate &amp; city routing, partial/full AWB dispatch labels, live tracking timelines, and NDR exception resolution
          </p>
        </div>
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          <button type="button" className="shopifyRowBtn" disabled={busy} onClick={() => handleSyncTracking(null)}>
            <RefreshCw size={13} /> Sync All Tracking
          </button>
          <button type="button" className="shopifyBtnPrimary" onClick={() => openEditCarrier(null)}>
            <Plus size={14} /> Connect Carrier
          </button>
        </div>
      </div>

      {error && <div className="adminErrorBanner">{error}</div>}
      {notice && (
        <div style={{ background: "#eef2ff", border: "1px solid #ccd7ff", color: "#1c39a3", padding: "10px 14px", borderRadius: "8px", fontSize: "13px", fontWeight: 600 }}>
          {notice}
        </div>
      )}

      {/* Minimalist Unified Metric Strip */}
      <div className="wsMetricStrip wsMetricCols4">
        {[
          { label: "Awaiting Booking", value: awaitingBooking.length, sub: "Ready for AWB dispatch" },
          { label: "Booked & In Transit", value: shipments.length, sub: `${deliveredCount} delivered`, accent: true },
          { label: "NDR & Delayed", value: ndrQueue.length, sub: "Needs reattempt or RTO", alert: ndrQueue.length > 0 },
          { label: "Active Carriers", value: couriers.filter((c) => c.status === "active").length, sub: `${couriers.length} configured` },
        ].map((k) => (
          <div key={k.label} className="wsMetricCell">
            <span className="wsMetricLabel">{k.label}</span>
            <strong className={`wsMetricValue ${k.alert ? "isAlert" : k.accent ? "isAccent" : ""}`}>{k.value}</strong>
            <span className="wsMetricSub">{k.sub}</span>
          </div>
        ))}
      </div>

      {/* Sub-navigation Tabs */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
        <div className="wsSubTabBar" style={{ flex: 1 }}>
          {[
            { id: "awaiting", label: `Ready to Book (${awaitingBooking.length})`, icon: Package },
            { id: "shipments", label: `Shipments (${shipments.length})`, icon: Truck },
            { id: "dispatch", label: "Scan-to-Pack & Load-Sheets", icon: Barcode },
            { id: "routing", label: "Smart Routing", icon: Sparkles },
            { id: "ndr", label: `NDR (${ndrQueue.length})`, icon: AlertOctagon },
            { id: "carriers", label: `Carriers (${couriers.length})`, icon: Route },
          ].map((t) => {
            const Icon = t.icon;
            const active = subTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                className={`wsSubTab ${active ? "isActive" : ""}`}
                onClick={() => setSubTab(t.id)}
              >
                <Icon size={14} /> {t.label}
              </button>
            );
          })}
        </div>

        <div style={{ position: "relative" }}>
          <Search size={14} style={{ position: "absolute", left: "10px", top: "50%", transform: "translateY(-50%)", color: "#94a3b8" }} />
          <input
            className="shopifyInput"
            style={{ paddingLeft: "30px", width: "220px" }}
            placeholder="Search order #, AWB, city..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>
      </div>

      {/* TAB 1: AWAITING BOOKING */}
      {subTab === "awaiting" && (
        <section className="adminCard" style={{ padding: "16px" }}>
          <div className="adminTableWrap">
            <table className="adminTable">
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Destination</th>
                  <th>Payment / COD</th>
                  <th>Smart Recommended Carrier</th>
                  <th>Select Carrier &amp; Dispatch</th>
                </tr>
              </thead>
              <tbody>
                {filterBySearch(awaitingBooking).length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ textAlign: "center", padding: "28px", color: "#64748b" }}>
                      {loading ? "Loading booking queue..." : "All confirmed orders have shipments booked."}
                    </td>
                  </tr>
                ) : (
                  filterBySearch(awaitingBooking).map((o) => {
                    const selectedId = selectedCarrierByOrder[o.id] || o.recommendedCarrier?.id || couriers.find((c) => c.status === "active")?.id || "";
                    return (
                      <tr key={o.id}>
                        <td>
                          <b>#{o.order_number}</b>
                          <div style={{ fontSize: "11px", color: "#64748b" }}>{o.order_status} · COD: {o.cod_confirmation_status}</div>
                          <div style={{ fontSize: "11.5px", color: "#475569" }}>{(o.items || []).map((i) => `${i.title} ×${i.remainingQty || i.quantity}`).join(", ")}</div>
                        </td>
                        <td>
                          <b>{o.shipping_full_name}</b>
                          <div style={{ fontSize: "12px", color: "#475569" }}><MapPin size={11} style={{ display: "inline" }} /> {o.shipping_city || "—"}</div>
                        </td>
                        <td>
                          <b>{o.payment_method}</b>
                          <div style={{ fontSize: "12px", color: "#475569" }}>COD: {formatTenantMoney(o.cod_amount, o.currency_code)}</div>
                        </td>
                        <td>
                          {o.recommendedCarrier ? (
                            <div>
                              <span style={{ display: "inline-flex", alignItems: "center", gap: "4px", padding: "3px 8px", borderRadius: "6px", background: "#eef2ff", color: "#3730a3", fontWeight: 700, fontSize: "12px" }}>
                                <Sparkles size={12} /> {o.recommendedCarrier.name}
                              </span>
                              <div style={{ fontSize: "11px", color: "#64748b", marginTop: "2px" }}>
                                {o.recommendedCarrier.reason} {o.recommendedCarrier.estimatedCostPkr ? `· Est Rs. ${o.recommendedCarrier.estimatedCostPkr}` : ""}
                              </div>
                            </div>
                          ) : (
                            <span style={{ fontSize: "12px", color: "#64748b" }}>Manual / No carrier</span>
                          )}
                        </td>
                        <td>
                          <div style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" }}>
                            <select
                              className="shopifyInput"
                              style={{ width: "160px" }}
                              value={selectedId}
                              onChange={(e) => setSelectedCarrierByOrder((p) => ({ ...p, [o.id]: e.target.value }))}
                            >
                              {couriers.map((c) => (
                                <option key={c.id} value={c.id}>{c.name} ({c.provider})</option>
                              ))}
                              {couriers.length === 0 && <option value="">Manual Dispatch</option>}
                            </select>
                            <button type="button" className="shopifyBtnPrimary" disabled={busy} onClick={() => handleQuickBook(o)}>
                              Book AWB
                            </button>
                            <button type="button" className="shopifyRowBtn" disabled={busy} onClick={() => openPartialBookModal(o)}>
                              Split / Items
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* TAB 2: ACTIVE SHIPMENTS & TRACKING */}
      {subTab === "shipments" && (
        <section className="adminCard" style={{ padding: "16px" }}>
          <div className="adminTableWrap">
            <table className="adminTable">
              <thead>
                <tr>
                  <th>Order &amp; AWB</th>
                  <th>Consignee &amp; City</th>
                  <th>Carrier</th>
                  <th>COD</th>
                  <th>Tracking Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filterBySearch(shipments).length === 0 ? (
                  <tr>
                    <td colSpan={6} style={{ textAlign: "center", padding: "28px", color: "#64748b" }}>
                      {loading ? "Loading shipments..." : "No shipments booked yet."}
                    </td>
                  </tr>
                ) : (
                  filterBySearch(shipments).map((s) => (
                    <tr key={s.id}>
                      <td>
                        <b>#{s.order_number}</b>
                        <div style={{ fontFamily: "monospace", fontSize: "12px", color: "#1d4ed8", fontWeight: 700 }}>{s.courier_tracking_number || "—"}</div>
                      </td>
                      <td>
                        <b>{s.shipping_full_name}</b>
                        <div style={{ fontSize: "12px", color: "#64748b" }}>{s.shipping_city || "—"}</div>
                      </td>
                      <td>{s.courierName}</td>
                      <td><b>{formatTenantMoney(s.cod_amount, s.currency_code)}</b></td>
                      <td>
                        <span className={`statusBadge ${s.courier_normalized_status === "delivered" ? "activeStatus" : s.isNdr ? "cancelled" : "processing"}`}>
                          {s.courier_raw_status || s.courier_normalized_status}
                        </span>
                        {s.isDelayed && (
                          <div style={{ fontSize: "11px", color: "#b91c1c", fontWeight: 700, marginTop: "2px" }}>
                            <Clock size={10} style={{ display: "inline" }} /> SLA Delayed &gt;5d
                          </div>
                        )}
                      </td>
                      <td>
                        <div style={{ display: "flex", gap: "5px", flexWrap: "wrap" }}>
                          <button type="button" className="shopifyRowBtn" onClick={() => setTimelineShipment(s)}>
                            Timeline ({s.events?.length || 0})
                          </button>
                          <button type="button" className="shopifyRowBtn" onClick={() => openPrintableLabel(s)}>
                            <Printer size={12} /> Print AWB
                          </button>
                          <button type="button" className="shopifyRowBtn" disabled={busy} onClick={() => handleSyncTracking(s.id)}>
                            <RefreshCw size={12} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* TAB 3: NDR & EXCEPTIONS */}
      {subTab === "ndr" && (
        <section className="adminCard" style={{ padding: "16px" }}>
          <div className="adminTableWrap">
            <table className="adminTable">
              <thead>
                <tr>
                  <th>Order / Tracking</th>
                  <th>Customer &amp; Phone</th>
                  <th>City &amp; Address</th>
                  <th>Status / Issue</th>
                  <th>Resolution</th>
                </tr>
              </thead>
              <tbody>
                {filterBySearch(ndrQueue).length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ textAlign: "center", padding: "28px", color: "#15803d", fontWeight: 600 }}>
                      <CheckCircle2 size={18} style={{ display: "inline", marginRight: "6px", verticalAlign: "middle" }} />
                      Zero NDR exceptions or delayed shipments right now.
                    </td>
                  </tr>
                ) : (
                  filterBySearch(ndrQueue).map((s) => (
                    <tr key={s.id}>
                      <td>
                        <b>#{s.order_number}</b>
                        <div style={{ fontFamily: "monospace", fontSize: "12px" }}>{s.courier_tracking_number}</div>
                      </td>
                      <td>
                        <b>{s.shipping_full_name}</b>
                        <div style={{ fontSize: "12px", color: "#1d4ed8" }}>{s.shipping_phone || "No phone"}</div>
                      </td>
                      <td style={{ fontSize: "12px", maxWidth: "240px" }}>
                        <b>{s.shipping_city}</b> — {s.shipping_address || "—"}
                      </td>
                      <td>
                        <span className="statusBadge cancelled">{s.courier_raw_status || s.courier_normalized_status}</span>
                        {s.isDelayed && <div style={{ fontSize: "11px", color: "#b91c1c" }}>Delayed &gt; 5 days</div>}
                      </td>
                      <td>
                        <button type="button" className="shopifyBtnPrimary" onClick={() => openNdrModal(s)}>
                          Resolve NDR
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* TAB 4: CARRIERS & SMART ROUTING */}
      {subTab === "carriers" && (
        <section className="adminCard" style={{ padding: "18px", display: "grid", gap: "14px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div>
              <h2 style={{ margin: 0, fontSize: "17px" }}>Connected Carriers &amp; Smart Routing Rules</h2>
              <small style={{ color: "#64748b" }}>Configure city coverage, COD/Prepaid eligibility, priority weight, and base shipping cost</small>
            </div>
            <button type="button" className="shopifyBtnPrimary" onClick={() => openEditCarrier(null)}>
              <Plus size={14} /> Add Carrier
            </button>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(290px, 1fr))", gap: "12px" }}>
            {couriers.map((c) => {
              const s = c.settings || {};
              const cities = Array.isArray(s.coveredCities) && s.coveredCities.length ? s.coveredCities.join(", ") : "All Cities";
              return (
                <div key={c.id} className="adminCard" style={{ padding: "14px", border: "1px solid #e2e8f0", display: "grid", gap: "8px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <div>
                      <b style={{ fontSize: "15px" }}>{c.name}</b> <code style={{ fontSize: "11px" }}>({c.provider})</code>
                    </div>
                    <span className={`statusBadge ${c.status === "active" ? "activeStatus" : "pending"}`}>{c.status}</span>
                  </div>
                  <div style={{ fontSize: "12px", color: "#475569" }}>
                    <div><b>Cities:</b> {cities}</div>
                    <div><b>Est. Cost:</b> {s.estimatedCostPkr ? `Rs. ${s.estimatedCostPkr}` : "Auto"} · <b>Priority:</b> {s.priority ?? 0}</div>
                    <div><b>Modes:</b> {s.codEnabled !== false ? "COD" : ""} {s.prepaidEnabled !== false ? "Prepaid" : ""}</div>
                  </div>
                  <div style={{ display: "flex", justifyContent: "flex-end" }}>
                    <button type="button" className="shopifyRowBtn primary" onClick={() => openEditCarrier(c)}>Edit Routing &amp; API</button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* TAB 5 & 6: SMART ROUTING RULES & WAREHOUSE DISPATCH DESK */}
      {(subTab === "routing" || subTab === "dispatch") && (
        <DispatchDeskPanel
          mode={subTab}
          couriers={couriers}
          shipments={shipments}
          awaitingBooking={awaitingBooking}
          onRefreshHub={loadHub}
        />
      )}

      {/* PARTIAL / SPLIT FULFILLMENT BOOKING MODAL */}
      {bookModalOrder && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,0.5)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }}>
          <form onSubmit={handleConfirmModalBook} className="adminCard" style={{ width: "100%", maxWidth: "500px", padding: "20px", display: "grid", gap: "12px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h3 style={{ margin: 0 }}>Split / Item Fulfillment — #{bookModalOrder.order_number}</h3>
              <button type="button" className="shopifyRowBtn" onClick={() => setBookModalOrder(null)}><X size={14} /></button>
            </div>
            <label className="shopifyFieldLabel">Courier Account
              <select className="shopifyInput" value={bookModalCarrierId} onChange={(e) => setBookModalCarrierId(e.target.value)}>
                {couriers.map((c) => (
                  <option key={c.id} value={c.id}>{c.name} ({c.provider})</option>
                ))}
              </select>
            </label>
            <div style={{ display: "grid", gap: "6px" }}>
              <div style={{ fontSize: "12px", fontWeight: 700 }}>Quantities to Include in This Shipment</div>
              {(bookModalOrder.items || []).map((it) => (
                <div key={it.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: "13px", border: "1px solid #e2e8f0", padding: "8px", borderRadius: "6px" }}>
                  <div>{it.title} <small style={{ color: "#64748b" }}>(Remaining: {it.remainingQty ?? it.quantity})</small></div>
                  <input
                    className="shopifyInput"
                    type="number"
                    min="0"
                    max={it.remainingQty > 0 ? it.remainingQty : it.quantity}
                    style={{ width: "70px" }}
                    value={bookModalQtys[it.id] ?? 0}
                    onChange={(e) => setBookModalQtys((p) => ({ ...p, [it.id]: Number(e.target.value) }))}
                  />
                </div>
              ))}
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
              <button type="button" className="shopifyRowBtn" onClick={() => setBookModalOrder(null)}>Cancel</button>
              <button type="submit" className="shopifyBtnPrimary" disabled={busy}>{busy ? "Booking..." : "Confirm & Book AWB"}</button>
            </div>
          </form>
        </div>
      )}

      {/* SHIPMENT TIMELINE DRAWER */}
      {timelineShipment && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,0.45)", zIndex: 1050, display: "flex", justifyContent: "flex-end" }}>
          <div style={{ width: "100%", maxWidth: "520px", background: "#fff", height: "100%", overflowY: "auto", padding: "22px", display: "grid", alignContent: "start", gap: "14px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: "1px solid #e2e8f0", paddingBottom: "10px" }}>
              <div>
                <h2 style={{ margin: 0, fontSize: "18px" }}>Tracking #{timelineShipment.order_number}</h2>
                <div style={{ fontSize: "12.5px", color: "#1d4ed8", fontFamily: "monospace" }}>{timelineShipment.courier_tracking_number}</div>
              </div>
              <button type="button" className="shopifyRowBtn" onClick={() => setTimelineShipment(null)}><X size={15} /></button>
            </div>

            <div style={{ background: "#f8fafc", padding: "12px", borderRadius: "8px", border: "1px solid #e2e8f0", fontSize: "12.5px" }}>
              <div><b>Consignee:</b> {timelineShipment.shipping_full_name} ({timelineShipment.shipping_phone || "—"})</div>
              <div><b>Destination:</b> {timelineShipment.shipping_address} · <b>{timelineShipment.shipping_city}</b></div>
              <div><b>Status:</b> {timelineShipment.courier_raw_status}</div>
            </div>

            <h4 style={{ margin: "4px 0 0", fontSize: "14px" }}>Shipment Events</h4>
            {(timelineShipment.events || []).length === 0 ? (
              <div style={{ fontSize: "13px", color: "#64748b" }}>No tracking scan events logged yet.</div>
            ) : (
              <div style={{ display: "grid", gap: "8px" }}>
                {timelineShipment.events.map((ev) => (
                  <div key={ev.id} style={{ padding: "10px", borderLeft: "3px solid #4f46e5", background: "#f8fafc", borderRadius: "4px" }}>
                    <div style={{ fontSize: "12px", fontWeight: 700 }}>{ev.rawStatus || ev.status}</div>
                    <div style={{ fontSize: "12px", color: "#334155" }}>{ev.description}</div>
                    <div style={{ fontSize: "11px", color: "#64748b", marginTop: "2px" }}>
                      {ev.location ? `${ev.location} · ` : ""}{new Date(ev.occurredAt).toLocaleString()}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div style={{ display: "flex", gap: "8px" }}>
              <button type="button" className="shopifyRowBtn" onClick={() => openPrintableLabel(timelineShipment)}>
                <Printer size={13} /> Print AWB Label
              </button>
              <button type="button" className="shopifyRowBtn primary" onClick={() => { openNdrModal(timelineShipment); setTimelineShipment(null); }}>
                Resolve / Update Status
              </button>
            </div>
          </div>
        </div>
      )}

      {/* NDR RESOLUTION MODAL */}
      {ndrOrder && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,0.5)", zIndex: 1060, display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }}>
          <form onSubmit={handleResolveNdr} className="adminCard" style={{ width: "100%", maxWidth: "480px", padding: "20px", display: "grid", gap: "12px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h3 style={{ margin: 0 }}>Resolve NDR — #{ndrOrder.order_number}</h3>
              <button type="button" className="shopifyRowBtn" onClick={() => setNdrOrder(null)}><X size={14} /></button>
            </div>
            <label className="shopifyFieldLabel">Resolution Action
              <select className="shopifyInput" value={ndrAction} onChange={(e) => setNdrAction(e.target.value)}>
                <option value="reattempt">Schedule Delivery Reattempt</option>
                <option value="update_address">Update Address &amp; Reattempt</option>
                <option value="mark_delivered">Mark as Delivered</option>
                <option value="initiate_rto">Initiate Return to Origin (RTO)</option>
              </select>
            </label>
            {ndrAction === "update_address" && (
              <>
                <label className="shopifyFieldLabel">Updated Street Address
                  <input className="shopifyInput" required value={ndrAddress} onChange={(e) => setNdrAddress(e.target.value)} />
                </label>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                  <label className="shopifyFieldLabel">City
                    <input className="shopifyInput" required value={ndrCity} onChange={(e) => setNdrCity(e.target.value)} />
                  </label>
                  <label className="shopifyFieldLabel">Phone
                    <input className="shopifyInput" value={ndrPhone} onChange={(e) => setNdrPhone(e.target.value)} />
                  </label>
                </div>
              </>
            )}
            <label className="shopifyFieldLabel">Resolution Notes
              <textarea className="shopifyInput" rows={2} placeholder="Customer reached on phone, confirmed delivery tomorrow..." value={ndrNote} onChange={(e) => setNdrNote(e.target.value)} />
            </label>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
              <button type="button" className="shopifyRowBtn" onClick={() => setNdrOrder(null)}>Cancel</button>
              <button type="submit" className="shopifyBtnPrimary" disabled={busy}>{busy ? "Saving..." : "Apply Resolution"}</button>
            </div>
          </form>
        </div>
      )}

      {/* CARRIER ROUTING & CREDENTIALS MODAL */}
      {carrierModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Connect Carrier"
          onClick={(e) => { if (e.target === e.currentTarget) setCarrierModalOpen(false); }}
          onKeyDown={(e) => { if (e.key === "Escape") setCarrierModalOpen(false); }}
          style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,0.5)", zIndex: 1060, display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }}
        >
          <form onSubmit={handleSaveCarrier} className="adminCard" style={{ width: "100%", maxWidth: "540px", maxHeight: "90vh", overflowY: "auto", padding: "20px", display: "grid", gap: "12px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h3 style={{ margin: 0 }}>{carrierForm.id ? "Edit Carrier & Smart Routing" : "Connect Carrier"}</h3>
              <button type="button" className="shopifyRowBtn" aria-label="Close modal" onClick={() => setCarrierModalOpen(false)}><X size={14} /></button>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
              <label className="shopifyFieldLabel">Display Name *
                <input className="shopifyInput" required placeholder="e.g. PostEx Express" value={carrierForm.name} onChange={(e) => setCarrierForm((p) => ({ ...p, name: e.target.value }))} />
              </label>
              <label className="shopifyFieldLabel">Adapter Provider
                <select className="shopifyInput" value={carrierForm.provider} onChange={(e) => setCarrierForm((p) => ({ ...p, provider: e.target.value }))}>
                  <option value="postex">PostEx</option>
                  <option value="tcs">TCS Express</option>
                  <option value="leopards">Leopards Courier</option>
                  <option value="trax">Trax Logistics</option>
                  <option value="manual">Manual / Custom Rider</option>
                </select>
              </label>
              <label className="shopifyFieldLabel">Status
                <select className="shopifyInput" value={carrierForm.status} onChange={(e) => setCarrierForm((p) => ({ ...p, status: e.target.value }))}>
                  <option value="active">Active</option>
                  <option value="paused">Paused</option>
                </select>
              </label>
              <label className="shopifyFieldLabel">API Key / Token
                <input className="shopifyInput" type="password" placeholder="Leave blank to keep existing" value={carrierForm.token} onChange={(e) => setCarrierForm((p) => ({ ...p, token: e.target.value }))} />
              </label>
              <label className="shopifyFieldLabel">API Secret / Password (TCS / Leopards)
                <input className="shopifyInput" type="password" placeholder="Optional" value={carrierForm.apiSecret} onChange={(e) => setCarrierForm((p) => ({ ...p, apiSecret: e.target.value }))} />
              </label>
            </div>
            <label style={{ display: "flex", gap: "6px", alignItems: "center", fontSize: "13px", color: "#2d3444" }}>
              <input type="checkbox" checked={carrierForm.sandbox} onChange={(e) => setCarrierForm((p) => ({ ...p, sandbox: e.target.checked }))} /> Enable Sandbox Mode (test AWB booking without calling live courier API)
            </label>
            <label className="shopifyFieldLabel">Covered Cities (comma-separated, leave empty for all)
              <input className="shopifyInput" placeholder="Karachi, Lahore, Islamabad" value={carrierForm.coveredCities} onChange={(e) => setCarrierForm((p) => ({ ...p, coveredCities: e.target.value }))} />
            </label>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
              <label className="shopifyFieldLabel">Est. Cost / Parcel (PKR)
                <input className="shopifyInput" type="number" min="0" value={carrierForm.estimatedCostPkr} onChange={(e) => setCarrierForm((p) => ({ ...p, estimatedCostPkr: e.target.value }))} />
              </label>
              <label className="shopifyFieldLabel">Routing Priority (higher = preferred)
                <input className="shopifyInput" type="number" value={carrierForm.priority} onChange={(e) => setCarrierForm((p) => ({ ...p, priority: e.target.value }))} />
              </label>
            </div>
            <div style={{ display: "flex", gap: "16px", flexWrap: "wrap", fontSize: "13px" }}>
              <label style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                <input type="checkbox" checked={carrierForm.codEnabled} onChange={(e) => setCarrierForm((p) => ({ ...p, codEnabled: e.target.checked }))} /> COD Enabled
              </label>
              <label style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                <input type="checkbox" checked={carrierForm.prepaidEnabled} onChange={(e) => setCarrierForm((p) => ({ ...p, prepaidEnabled: e.target.checked }))} /> Prepaid Enabled
              </label>
              <label style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                <input type="checkbox" checked={carrierForm.isDefault} onChange={(e) => setCarrierForm((p) => ({ ...p, isDefault: e.target.checked }))} /> Default Carrier
              </label>
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
              <button type="button" className="shopifyRowBtn" onClick={() => setCarrierModalOpen(false)}>Cancel</button>
              <button type="submit" className="shopifyBtnPrimary" disabled={busy}>{busy ? "Saving..." : "Save Carrier"}</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
