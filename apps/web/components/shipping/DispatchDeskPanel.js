"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Barcode,
  CheckCircle2,
  ClipboardCheck,
  FileSpreadsheet,
  Plus,
  Printer,
  Route,
  Sparkles,
  Trash2,
  Truck,
} from "lucide-react";
import { apiFetch, extractApiError } from "../../lib/apiClient";
import { formatTenantMoney } from "../../lib/formatCurrency";

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function openBulkThermalLabels(selectedShipments) {
  if (!selectedShipments.length) return;
  const win = window.open("", "_blank", "width=560,height=760");
  if (!win) return;

  const pagesHtml = selectedShipments
    .map((s) => {
      const itemsHtml = (s.items || [])
        .map(
          (it) =>
            `<li>${escapeHtml(it.title)} ${it.sku ? `(${escapeHtml(it.sku)})` : ""} &times; <b>${escapeHtml(it.quantity)}</b></li>`,
        )
        .join("");
      const tracking = s.courier_tracking_number || s.order_number;
      return `<section class="thermal-page">
        <div class="head">
          <div>
            <div class="carrier">${escapeHtml(s.courierName || s.provider || "COURIER")}</div>
            <div class="sub">4&times;6 THERMAL DISPATCH AWB</div>
          </div>
          <div style="text-align:right">
            <div class="ord">#${escapeHtml(s.order_number)}</div>
            <div class="sub">${escapeHtml(new Date(s.created_at || Date.now()).toLocaleDateString())}</div>
          </div>
        </div>
        <div class="awb-box">
          <div class="awb-code">${escapeHtml(tracking)}</div>
          <div class="bars">|||| || ||| |||| | ||| || |||| ||| | ||||</div>
        </div>
        <div class="sec">
          <div class="lbl">CONSIGNEE</div>
          <div class="val-lg">${escapeHtml(s.shipping_full_name || "Customer")}</div>
          <div class="val">${escapeHtml(s.shipping_phone || "—")}</div>
          <div class="val">${escapeHtml(s.shipping_address || "")}, <b>${escapeHtml(s.shipping_city || "")}</b></div>
        </div>
        <div class="cod-row">
          <span>COD TO COLLECT</span>
          <b>${escapeHtml(formatTenantMoney(s.cod_amount || 0, s.currency_code || "USD"))}</b>
        </div>
        <div class="sec" style="border-bottom:none">
          <div class="lbl">ITEMS</div>
          <ul>${itemsHtml || "<li>Order items</li>"}</ul>
        </div>
      </section>`;
    })
    .join("");

  win.document.write(`<!doctype html><html><head><title>Bulk 4x6 Thermal AWB Labels (${selectedShipments.length})</title>
  <style>
    @page { size: 4in 6in; margin: 0; }
    * { box-sizing: border-box; }
    body { font-family: system-ui, -apple-system, sans-serif; margin: 0; padding: 14px; background: #f4f6fb; color: #11141c; }
    .toolbar { max-width: 4in; margin: 0 auto 12px; display: flex; justify-content: space-between; align-items: center; }
    .btn { background: #2447c5; color: #fff; border: none; border-radius: 8px; padding: 8px 14px; font-weight: 700; cursor: pointer; }
    .thermal-page { width: 4in; min-height: 5.75in; background: #fff; border: 2px solid #11141c; padding: 14px; margin: 0 auto 16px; page-break-after: always; display: flex; flex-direction: column; gap: 10px; }
    .head { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #11141c; padding-bottom: 8px; }
    .carrier { font-size: 16px; font-weight: 800; text-transform: uppercase; }
    .ord { font-size: 14px; font-weight: 800; }
    .sub { font-size: 10px; color: #5a6376; font-weight: 600; }
    .awb-box { border: 1.5px solid #11141c; padding: 10px; text-align: center; background: #fafafc; }
    .awb-code { font-family: monospace; font-size: 18px; font-weight: 800; letter-spacing: 1.5px; }
    .bars { font-family: monospace; font-size: 14px; letter-spacing: 2px; margin-top: 4px; color: #11141c; }
    .sec { border-bottom: 1px dashed #8a94a6; padding-bottom: 8px; }
    .lbl { font-size: 10px; font-weight: 800; color: #5a6376; letter-spacing: 0.5px; }
    .val-lg { font-size: 15px; font-weight: 800; margin-top: 2px; }
    .val { font-size: 12px; margin-top: 2px; line-height: 1.35; }
    .cod-row { display: flex; justify-content: space-between; align-items: center; background: #11141c; color: #fff; padding: 8px 10px; font-size: 13px; }
    .cod-row b { font-size: 16px; }
    ul { margin: 4px 0 0; padding-left: 16px; font-size: 11.5px; }
    @media print {
      body { padding: 0; background: #fff; }
      .toolbar { display: none; }
      .thermal-page { border: 1.5px solid #000; margin: 0; width: 4in; height: 6in; }
    }
  </style></head><body>
    <div class="toolbar">
      <b>${selectedShipments.length} Thermal Labels Ready</b>
      <button class="btn" onclick="window.print()">Print 4&times;6 Labels</button>
    </div>
    ${pagesHtml}
  </body></html>`);
  win.document.close();
}

function openPrintableManifest(manifest, manifestOrders = []) {
  const win = window.open("", "_blank", "width=900,height=720");
  if (!win) return;

  const rowsHtml = manifestOrders.length
    ? manifestOrders
        .map(
          (o, idx) => `<tr>
            <td>${idx + 1}</td>
            <td><b>#${escapeHtml(o.orderNumber)}</b></td>
            <td style="font-family:monospace">${escapeHtml(o.trackingNumber || "—")}</td>
            <td>${escapeHtml(o.recipientName)}<br/><small>${escapeHtml(o.recipientPhone || "")}</small></td>
            <td>${escapeHtml(o.city || "—")}</td>
            <td style="text-align:right;font-weight:700">${escapeHtml(formatTenantMoney(o.codDueMinor || 0, o.currencyCode || manifest.currencyCode || "USD"))}</td>
          </tr>`,
        )
        .join("")
    : (manifest.trackingNumbers || [])
        .map(
          (tn, idx) => `<tr>
            <td>${idx + 1}</td>
            <td>—</td>
            <td style="font-family:monospace">${escapeHtml(tn)}</td>
            <td colspan="3">Parcel included in load-sheet</td>
          </tr>`,
        )
        .join("");

  win.document.write(`<!doctype html><html><head><title>Courier Handover Load-Sheet — ${escapeHtml(manifest.manifestNumber)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; padding: 28px; color: #11141c; margin: 0; }
    .hdr { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #11141c; padding-bottom: 14px; margin-bottom: 18px; }
    .meta { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; background: #f4f6fb; border: 1px solid #d1d6e2; border-radius: 8px; padding: 12px; margin-bottom: 18px; font-size: 13px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { border: 1px solid #d1d6e2; padding: 8px 10px; text-align: left; }
    th { background: #fafafc; font-size: 11px; text-transform: uppercase; letter-spacing: 0.4px; color: #5a6376; }
    .sigs { display: grid; grid-template-columns: 1fr 1fr; gap: 36px; margin-top: 44px; font-size: 13px; }
    .sig-line { border-top: 1px solid #11141c; padding-top: 6px; margin-top: 38px; }
    .no-print { margin-top: 22px; text-align: right; }
    .btn { background: #2447c5; color: #fff; border: none; border-radius: 8px; padding: 10px 18px; font-weight: 700; cursor: pointer; }
    @media print { .no-print { display: none; } }
  </style></head><body>
    <div class="hdr">
      <div>
        <div style="font-size:11px;font-weight:700;color:#2447c5;letter-spacing:0.6px">WAREHOUSE COURIER HANDOVER LOAD-SHEET</div>
        <h1 style="margin:4px 0 0;font-size:22px">${escapeHtml(manifest.manifestNumber)}</h1>
      </div>
      <div style="text-align:right;font-size:13px">
        <div><b>Carrier:</b> ${escapeHtml(manifest.courierName)} (${escapeHtml(manifest.provider)})</div>
        <div><b>Date:</b> ${escapeHtml(new Date(manifest.handedOverAt || manifest.createdAt || Date.now()).toLocaleString())}</div>
      </div>
    </div>
    <div class="meta">
      <div><small style="color:#5a6376">TOTAL PARCELS</small><br/><b style="font-size:18px">${escapeHtml(manifest.parcelsCount)}</b></div>
      <div><small style="color:#5a6376">TOTAL COD VALUE</small><br/><b style="font-size:18px">${escapeHtml(formatTenantMoney(manifest.totalCodMinor || 0, manifest.currencyCode || "USD"))}</b></div>
      <div><small style="color:#5a6376">PICKUP RIDER</small><br/><b>${escapeHtml(manifest.riderName || "Assigned Rider")}</b></div>
      <div><small style="color:#5a6376">RIDER PHONE</small><br/><b>${escapeHtml(manifest.riderPhone || "—")}</b></div>
    </div>
    <table>
      <thead>
        <tr><th>#</th><th>Order #</th><th>Tracking / AWB</th><th>Consignee</th><th>City</th><th style="text-align:right">COD Due</th></tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
    ${manifest.notes ? `<p style="margin-top:14px;font-size:12.5px"><b>Dispatch Notes:</b> ${escapeHtml(manifest.notes)}</p>` : ""}
    <div class="sigs">
      <div><div class="sig-line"><b>Warehouse Dispatcher Signature &amp; Stamp</b></div></div>
      <div><div class="sig-line"><b>Courier Rider Signature &amp; CNIC / ID</b></div></div>
    </div>
    <div class="no-print">
      <button class="btn" onclick="window.print()">Print Handover Load-Sheet</button>
    </div>
  </body></html>`);
  win.document.close();
}

export default function DispatchDeskPanel({
  mode = "dispatch", // "routing" | "dispatch"
  couriers = [],
  shipments = [],
  awaitingBooking = [],
  onRefreshHub,
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Smart Routing Rules state
  const [rules, setRules] = useState([]);
  const [ruleForm, setRuleForm] = useState({
    name: "",
    priority: "10",
    targetCourierAccountId: "",
    cities: "Lahore, Islamabad",
    paymentMethod: "any",
    minCod: "",
    maxCod: "",
  });

  // Routing Simulator state
  const [simForm, setSimForm] = useState({
    city: "Lahore",
    paymentMethod: "cod",
    codMajor: "4500",
    itemCount: "1",
  });
  const [simResult, setSimResult] = useState(null);

  // Scan-to-Pack state
  const [scanOrderRef, setScanOrderRef] = useState("");
  const [scanSkuCode, setScanSkuCode] = useState("");
  const [scanResult, setScanResult] = useState(null);

  // Bulk Thermal Labels & Handover Load-Sheets state
  const [selectedOrderIds, setSelectedOrderIds] = useState([]);
  const [manifestRiderName, setManifestRiderName] = useState("");
  const [manifestRiderPhone, setManifestRiderPhone] = useState("");
  const [manifestNotes, setManifestNotes] = useState("");
  const [manifests, setManifests] = useState([]);

  const loadRoutingAndManifests = useCallback(async () => {
    try {
      const [rulesRes, manifestsRes] = await Promise.all([
        apiFetch("/api/v1/shipping/routing-rules", { cache: "no-store" }),
        apiFetch("/api/v1/shipping/manifests", { cache: "no-store" }),
      ]);
      if (rulesRes.ok) {
        const d = await rulesRes.json();
        setRules(d.rules || []);
      }
      if (manifestsRes.ok) {
        const d = await manifestsRes.json();
        setManifests(d.manifests || []);
      }
    } catch (err) {
      setError(err.message);
    }
  }, []);

  useEffect(() => {
    loadRoutingAndManifests();
  }, [loadRoutingAndManifests]);

  useEffect(() => {
    if (!ruleForm.targetCourierAccountId && couriers.length > 0) {
      setRuleForm((prev) => ({ ...prev, targetCourierAccountId: couriers[0].id }));
    }
  }, [couriers, ruleForm.targetCourierAccountId]);

  const dispatchableShipments = useMemo(() => {
    return shipments.filter((s) => s.courier_tracking_number);
  }, [shipments]);

  async function handleCreateRule(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const cities = ruleForm.cities
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean);
      const payload = {
        name: ruleForm.name.trim(),
        priority: Math.max(1, Number(ruleForm.priority || 10)),
        targetCourierAccountId: ruleForm.targetCourierAccountId,
        isActive: true,
        conditions: {
          cities,
          paymentMethod: ruleForm.paymentMethod,
          minCodMinor: ruleForm.minCod !== "" ? Math.round(Number(ruleForm.minCod) * 100) : null,
          maxCodMinor: ruleForm.maxCod !== "" ? Math.round(Number(ruleForm.maxCod) * 100) : null,
        },
      };
      const res = await apiFetch("/api/v1/shipping/routing-rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(extractApiError(data, "Unable to create routing rule."));
      setRuleForm((p) => ({ ...p, name: "", minCod: "", maxCod: "" }));
      setNotice(`Routing rule "${data.rule?.name}" saved.`);
      await loadRoutingAndManifests();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleRule(rule) {
    setBusy(true);
    setError("");
    try {
      const res = await apiFetch(`/api/v1/shipping/routing-rules/${rule.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: !rule.isActive }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(extractApiError(data, "Failed to update routing rule."));
      await loadRoutingAndManifests();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteRule(ruleId) {
    setBusy(true);
    setError("");
    try {
      const res = await apiFetch(`/api/v1/shipping/routing-rules/${ruleId}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok) throw new Error(extractApiError(data, "Failed to delete routing rule."));
      setNotice("Routing rule removed.");
      await loadRoutingAndManifests();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSimulateRouting(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await apiFetch("/api/v1/shipping/routing-rules/recommend", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          city: simForm.city,
          paymentMethod: simForm.paymentMethod,
          codAmountMinor: Math.round(Number(simForm.codMajor || 0) * 100),
          itemCount: Math.max(1, Number(simForm.itemCount || 1)),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(extractApiError(data, "Unable to evaluate routing rules."));
      setSimResult(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleScanToPack(e, markReady = false) {
    if (e) e.preventDefault();
    if (!scanOrderRef.trim()) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch("/api/v1/shipping/scan-pack", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderRef: scanOrderRef.trim(),
          scannedCode: scanSkuCode.trim() || undefined,
          markReady,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(extractApiError(data, "Scan-to-pack verification failed."));
      setScanResult(data);
      if (markReady) {
        setNotice(`Order #${data.order?.orderNumber} verified & marked Ready to Ship.`);
        if (onRefreshHub) await onRefreshHub();
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function toggleOrderSelection(orderId) {
    setSelectedOrderIds((prev) =>
      prev.includes(orderId) ? prev.filter((id) => id !== orderId) : [...prev, orderId],
    );
  }

  function toggleSelectAll() {
    if (selectedOrderIds.length === dispatchableShipments.length) {
      setSelectedOrderIds([]);
    } else {
      setSelectedOrderIds(dispatchableShipments.map((s) => s.id));
    }
  }

  async function handleCreateManifest(e) {
    e.preventDefault();
    if (selectedOrderIds.length === 0) {
      setError("Select at least one booked shipment to generate a Courier Handover Load-Sheet.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch("/api/v1/shipping/manifests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderIds: selectedOrderIds,
          riderName: manifestRiderName.trim(),
          riderPhone: manifestRiderPhone.trim(),
          notes: manifestNotes.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(extractApiError(data, "Failed to generate handover load-sheet."));
      setNotice(
        `Handover Load-Sheet ${data.manifest.manifestNumber} generated for ${data.manifest.parcelsCount} parcel(s).`,
      );
      setSelectedOrderIds([]);
      setManifestRiderName("");
      setManifestRiderPhone("");
      setManifestNotes("");
      await loadRoutingAndManifests();
      openPrintableManifest(data.manifest, data.orders || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const selectedShipments = useMemo(
    () => dispatchableShipments.filter((s) => selectedOrderIds.includes(s.id)),
    [dispatchableShipments, selectedOrderIds],
  );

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

      {/* MODE A: SMART COURIER ROUTING RULES */}
      {mode === "routing" && (
        <div style={{ display: "grid", gap: "18px" }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))", gap: "16px" }}>
            <form
              onSubmit={handleCreateRule}
              className="adminCard"
              style={{ padding: "18px", display: "grid", gap: "12px", alignContent: "start" }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <Route size={16} color="#2447c5" />
                <h3 style={{ margin: 0, fontSize: "15px", color: "#11141c" }}>Add Smart Routing Rule</h3>
              </div>
              <p style={{ margin: 0, fontSize: "12.5px", color: "#5a6376" }}>
                Auto-select TCS, Leopards, Trax, or PostEx by destination city, payment type, and COD value. Lower priority runs first.
              </p>

              <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: "10px" }}>
                <label className="shopifyFieldLabel">
                  Rule Name *
                  <input
                    className="shopifyInput"
                    required
                    placeholder="e.g. High-Value Lahore COD -> TCS"
                    value={ruleForm.name}
                    onChange={(e) => setRuleForm((p) => ({ ...p, name: e.target.value }))}
                  />
                </label>
                <label className="shopifyFieldLabel">
                  Priority (1 = top)
                  <input
                    className="shopifyInput"
                    type="number"
                    min="1"
                    max="999"
                    value={ruleForm.priority}
                    onChange={(e) => setRuleForm((p) => ({ ...p, priority: e.target.value }))}
                  />
                </label>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
                <label className="shopifyFieldLabel">
                  Target Courier *
                  <select
                    className="shopifyInput"
                    required
                    value={ruleForm.targetCourierAccountId}
                    onChange={(e) => setRuleForm((p) => ({ ...p, targetCourierAccountId: e.target.value }))}
                  >
                    {couriers.length === 0 && <option value="">Connect a carrier first</option>}
                    {couriers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.provider})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="shopifyFieldLabel">
                  Payment Method
                  <select
                    className="shopifyInput"
                    value={ruleForm.paymentMethod}
                    onChange={(e) => setRuleForm((p) => ({ ...p, paymentMethod: e.target.value }))}
                  >
                    <option value="any">Any (COD &amp; Prepaid)</option>
                    <option value="cod">Cash on Delivery (COD)</option>
                    <option value="prepaid">Prepaid / Card / Bank</option>
                  </select>
                </label>
              </div>

              <label className="shopifyFieldLabel">
                Destination Cities (comma-separated, leave blank for all cities)
                <input
                  className="shopifyInput"
                  placeholder="Lahore, Islamabad, Rawalpindi"
                  value={ruleForm.cities}
                  onChange={(e) => setRuleForm((p) => ({ ...p, cities: e.target.value }))}
                />
              </label>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
                <label className="shopifyFieldLabel">
                  Min COD Value (major units)
                  <input
                    className="shopifyInput"
                    type="number"
                    min="0"
                    placeholder="e.g. 3000"
                    value={ruleForm.minCod}
                    onChange={(e) => setRuleForm((p) => ({ ...p, minCod: e.target.value }))}
                  />
                </label>
                <label className="shopifyFieldLabel">
                  Max COD Value (major units)
                  <input
                    className="shopifyInput"
                    type="number"
                    min="0"
                    placeholder="Optional"
                    value={ruleForm.maxCod}
                    onChange={(e) => setRuleForm((p) => ({ ...p, maxCod: e.target.value }))}
                  />
                </label>
              </div>

              <button
                type="submit"
                className="shopifyBtnPrimary"
                disabled={busy || couriers.length === 0}
                style={{ justifySelf: "start" }}
              >
                <Plus size={14} /> Save Routing Rule
              </button>
            </form>

            {/* Live Routing Simulator */}
            <form
              onSubmit={handleSimulateRouting}
              className="adminCard"
              style={{ padding: "18px", display: "grid", gap: "12px", alignContent: "start" }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <Sparkles size={16} color="#2447c5" />
                <h3 style={{ margin: 0, fontSize: "15px", color: "#11141c" }}>Live Routing Simulator</h3>
              </div>
              <p style={{ margin: 0, fontSize: "12.5px", color: "#5a6376" }}>
                Test which courier the rules engine selects for any destination city, payment type, and COD value.
              </p>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
                <label className="shopifyFieldLabel">
                  City
                  <input
                    className="shopifyInput"
                    value={simForm.city}
                    onChange={(e) => setSimForm((p) => ({ ...p, city: e.target.value }))}
                  />
                </label>
                <label className="shopifyFieldLabel">
                  Payment
                  <select
                    className="shopifyInput"
                    value={simForm.paymentMethod}
                    onChange={(e) => setSimForm((p) => ({ ...p, paymentMethod: e.target.value }))}
                  >
                    <option value="cod">COD</option>
                    <option value="prepaid">Prepaid</option>
                  </select>
                </label>
                <label className="shopifyFieldLabel">
                  COD Value (major units)
                  <input
                    className="shopifyInput"
                    type="number"
                    min="0"
                    value={simForm.codMajor}
                    onChange={(e) => setSimForm((p) => ({ ...p, codMajor: e.target.value }))}
                  />
                </label>
                <label className="shopifyFieldLabel">
                  Item Count
                  <input
                    className="shopifyInput"
                    type="number"
                    min="1"
                    value={simForm.itemCount}
                    onChange={(e) => setSimForm((p) => ({ ...p, itemCount: e.target.value }))}
                  />
                </label>
              </div>
              <button type="submit" className="shopifyRowBtn primary" disabled={busy} style={{ justifySelf: "start" }}>
                Run Routing Test
              </button>

              {simResult && (
                <div
                  style={{
                    background: "#f4f6fb",
                    border: "1px solid #ccd7ff",
                    borderRadius: "10px",
                    padding: "12px 14px",
                    fontSize: "13px",
                  }}
                >
                  <div style={{ fontSize: "11px", fontWeight: 700, color: "#2447c5", textTransform: "uppercase" }}>
                    Recommended Carrier
                  </div>
                  <div style={{ fontSize: "16px", fontWeight: 800, color: "#11141c", marginTop: "2px" }}>
                    {simResult.recommendedCourier
                      ? `${simResult.recommendedCourier.name} (${simResult.recommendedCourier.provider.toUpperCase()})`
                      : "No active carrier available"}
                  </div>
                  <div style={{ fontSize: "12.5px", color: "#5a6376", marginTop: "4px" }}>
                    {simResult.reason}
                  </div>
                </div>
              )}
            </form>
          </div>

          {/* Active Rules Table */}
          <section className="adminCard" style={{ padding: "16px" }}>
            <h3 style={{ margin: "0 0 12px", fontSize: "15px", color: "#11141c" }}>
              Configured Routing Rules ({rules.length})
            </h3>
            <div className="adminTableWrap">
              <table className="adminTable">
                <thead>
                  <tr>
                    <th>Priority</th>
                    <th>Rule</th>
                    <th>Conditions</th>
                    <th>Target Courier</th>
                    <th>Matches</th>
                    <th>Status &amp; Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rules.length === 0 ? (
                    <tr>
                      <td colSpan={6} style={{ textAlign: "center", padding: "24px", color: "#5a6376" }}>
                        No custom routing rules yet. Add a rule above to automate carrier selection.
                      </td>
                    </tr>
                  ) : (
                    rules.map((r) => (
                      <tr key={r.id}>
                        <td>
                          <span
                            style={{
                              background: "#eef2ff",
                              color: "#2447c5",
                              fontWeight: 800,
                              padding: "3px 8px",
                              borderRadius: "6px",
                              fontSize: "12px",
                            }}
                          >
                            #{r.priority}
                          </span>
                        </td>
                        <td>
                          <b>{r.name}</b>
                        </td>
                        <td style={{ fontSize: "12px", color: "#5a6376" }}>
                          <div>
                            <b>Cities:</b>{" "}
                            {r.conditions?.cities?.length ? r.conditions.cities.join(", ") : "All Cities"}
                          </div>
                          <div>
                            <b>Payment:</b> {(r.conditions?.paymentMethod || "any").toUpperCase()}
                            {r.conditions?.minCodMinor ? ` · Min COD: ${r.conditions.minCodMinor / 100}` : ""}
                            {r.conditions?.maxCodMinor ? ` · Max COD: ${r.conditions.maxCodMinor / 100}` : ""}
                          </div>
                        </td>
                        <td>
                          <b>{r.targetCourier?.name || "Unknown"}</b>
                          <div style={{ fontSize: "11.5px", color: "#5a6376" }}>
                            {r.targetCourier?.provider?.toUpperCase() || ""}
                          </div>
                        </td>
                        <td>{r.matchedCount || 0}</td>
                        <td>
                          <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                            <button
                              type="button"
                              className="shopifyRowBtn"
                              disabled={busy}
                              onClick={() => handleToggleRule(r)}
                            >
                              {r.isActive ? "Active" : "Paused"}
                            </button>
                            <button
                              type="button"
                              className="shopifyRowBtn"
                              disabled={busy}
                              onClick={() => handleDeleteRule(r.id)}
                              title="Delete rule"
                            >
                              <Trash2 size={13} />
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
        </div>
      )}

      {/* MODE B: WAREHOUSE SCAN-TO-PACK & LOAD-SHEETS */}
      {mode === "dispatch" && (
        <div style={{ display: "grid", gap: "18px" }}>
          {/* Section 1: Scan-to-Pack Station */}
          <section className="adminCard" style={{ padding: "18px", display: "grid", gap: "14px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <Barcode size={18} color="#2447c5" />
                <div>
                  <h3 style={{ margin: 0, fontSize: "15px", color: "#11141c" }}>Warehouse Scan-to-Pack Station</h3>
                  <div style={{ fontSize: "12px", color: "#5a6376" }}>
                    Scan an Order # or Tracking AWB and verify item SKU barcodes before marking the parcel Ready to Ship
                  </div>
                </div>
              </div>
              {awaitingBooking.length > 0 && (
                <div style={{ fontSize: "12px", color: "#5a6376" }}>
                  Quick pick:{" "}
                  {awaitingBooking.slice(0, 3).map((o) => (
                    <button
                      key={o.id}
                      type="button"
                      className="shopifyRowBtn"
                      style={{ marginLeft: "6px", padding: "3px 8px", fontSize: "11.5px" }}
                      onClick={() => setScanOrderRef(o.order_number)}
                    >
                      #{o.order_number}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <form
              onSubmit={(e) => handleScanToPack(e, false)}
              style={{ display: "grid", gridTemplateColumns: "1.4fr 1.2fr auto auto", gap: "10px", alignItems: "end" }}
            >
              <label className="shopifyFieldLabel">
                Order # or Tracking AWB *
                <input
                  className="shopifyInput"
                  required
                  placeholder="Scan or enter Order # (e.g. ORD-1001) or AWB"
                  value={scanOrderRef}
                  onChange={(e) => setScanOrderRef(e.target.value)}
                />
              </label>
              <label className="shopifyFieldLabel">
                Item SKU / Barcode (optional verification)
                <input
                  className="shopifyInput"
                  placeholder="Scan item SKU to verify contents"
                  value={scanSkuCode}
                  onChange={(e) => setScanSkuCode(e.target.value)}
                />
              </label>
              <button type="submit" className="shopifyRowBtn primary" disabled={busy}>
                <ClipboardCheck size={14} /> Verify Scan
              </button>
              <button
                type="button"
                className="shopifyBtnPrimary"
                disabled={busy || !scanOrderRef.trim()}
                onClick={() => handleScanToPack(null, true)}
              >
                <CheckCircle2 size={14} /> Mark Ready to Ship
              </button>
            </form>

            {scanResult?.order && (
              <div
                style={{
                  background: "#fafafc",
                  border: `1px solid ${scanResult.scanMatched ? "#ccd7ff" : "#fecaca"}`,
                  borderRadius: "10px",
                  padding: "14px",
                  display: "grid",
                  gap: "10px",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
                  <div>
                    <b style={{ fontSize: "14px", color: "#11141c" }}>Order #{scanResult.order.orderNumber}</b>{" "}
                    <span
                      style={{
                        marginLeft: "6px",
                        padding: "2px 8px",
                        borderRadius: "999px",
                        fontSize: "11px",
                        fontWeight: 700,
                        background: "#eef2ff",
                        color: "#2447c5",
                      }}
                    >
                      {scanResult.order.orderStatus}
                    </span>
                  </div>
                  <div
                    style={{
                      fontSize: "12.5px",
                      fontWeight: 700,
                      color: scanResult.scanMatched ? "#2447c5" : "#b91c1c",
                    }}
                  >
                    {scanResult.scanMatched
                      ? "Scan Verified — Item matches order packing list"
                      : "Mismatch — Scanned SKU not found in this order!"}
                  </div>
                </div>
                <div style={{ display: "grid", gap: "6px" }}>
                  {(scanResult.items || []).map((it) => (
                    <div
                      key={it.id}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        padding: "8px 10px",
                        borderRadius: "8px",
                        background: it.matched ? "#eef2ff" : "#ffffff",
                        border: `1px solid ${it.matched ? "#2447c5" : "#e5e8f0"}`,
                        fontSize: "13px",
                      }}
                    >
                      <div>
                        <b>{it.title}</b>{" "}
                        {it.sku && <span style={{ fontFamily: "monospace", color: "#5a6376" }}>[{it.sku}]</span>}
                      </div>
                      <div style={{ fontWeight: 700 }}>
                        Qty: {it.quantity} {it.matched && "✓ Verified"}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* Section 2: Bulk 4x6 Thermal AWB & Courier Handover Load-Sheet Generator */}
          <section className="adminCard" style={{ padding: "18px", display: "grid", gap: "14px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <Truck size={18} color="#2447c5" />
                <div>
                  <h3 style={{ margin: 0, fontSize: "15px", color: "#11141c" }}>
                    Bulk 4&times;6 Thermal Labels &amp; Handover Load-Sheets
                  </h3>
                  <div style={{ fontSize: "12px", color: "#5a6376" }}>
                    Select booked shipments to print thermal AWB labels in one batch or generate a signed courier rider handover sheet
                  </div>
                </div>
              </div>
              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="shopifyRowBtn primary"
                  disabled={selectedShipments.length === 0}
                  onClick={() => openBulkThermalLabels(selectedShipments)}
                >
                  <Printer size={14} /> Print Bulk 4&times;6 Labels ({selectedShipments.length})
                </button>
              </div>
            </div>

            <div className="adminTableWrap">
              <table className="adminTable">
                <thead>
                  <tr>
                    <th style={{ width: "36px" }}>
                      <input
                        type="checkbox"
                        checked={
                          dispatchableShipments.length > 0 &&
                          selectedOrderIds.length === dispatchableShipments.length
                        }
                        onChange={toggleSelectAll}
                      />
                    </th>
                    <th>Order &amp; AWB</th>
                    <th>Consignee &amp; City</th>
                    <th>Carrier</th>
                    <th>COD Due</th>
                  </tr>
                </thead>
                <tbody>
                  {dispatchableShipments.length === 0 ? (
                    <tr>
                      <td colSpan={5} style={{ textAlign: "center", padding: "22px", color: "#5a6376" }}>
                        No booked shipments with tracking numbers yet. Book an order in Ready to Book first.
                      </td>
                    </tr>
                  ) : (
                    dispatchableShipments.map((s) => (
                      <tr key={s.id}>
                        <td>
                          <input
                            type="checkbox"
                            checked={selectedOrderIds.includes(s.id)}
                            onChange={() => toggleOrderSelection(s.id)}
                          />
                        </td>
                        <td>
                          <b>#{s.order_number}</b>
                          <div style={{ fontFamily: "monospace", fontSize: "12px", color: "#2447c5" }}>
                            {s.courier_tracking_number}
                          </div>
                        </td>
                        <td>
                          <b>{s.shipping_full_name}</b>
                          <div style={{ fontSize: "12px", color: "#5a6376" }}>{s.shipping_city || "—"}</div>
                        </td>
                        <td>{s.courierName || s.provider}</td>
                        <td style={{ fontWeight: 700 }}>
                          {formatTenantMoney(s.cod_amount || 0, s.currency_code || "USD")}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <form
              onSubmit={handleCreateManifest}
              style={{
                display: "grid",
                gridTemplateColumns: "1fr 1fr 1.4fr auto",
                gap: "10px",
                alignItems: "end",
                paddingTop: "10px",
                borderTop: "1px solid #e5e8f0",
              }}
            >
              <label className="shopifyFieldLabel">
                Pickup Rider Name
                <input
                  className="shopifyInput"
                  placeholder="e.g. Imran Khan"
                  value={manifestRiderName}
                  onChange={(e) => setManifestRiderName(e.target.value)}
                />
              </label>
              <label className="shopifyFieldLabel">
                Rider Phone
                <input
                  className="shopifyInput"
                  placeholder="+92 300 0000000"
                  value={manifestRiderPhone}
                  onChange={(e) => setManifestRiderPhone(e.target.value)}
                />
              </label>
              <label className="shopifyFieldLabel">
                Dispatch Notes
                <input
                  className="shopifyInput"
                  placeholder="Evening pickup batch #1"
                  value={manifestNotes}
                  onChange={(e) => setManifestNotes(e.target.value)}
                />
              </label>
              <button
                type="submit"
                className="shopifyBtnPrimary"
                disabled={busy || selectedOrderIds.length === 0}
              >
                <FileSpreadsheet size={14} /> Create Load-Sheet ({selectedOrderIds.length})
              </button>
            </form>
          </section>

          {/* Section 3: Recent Handover Manifests */}
          <section className="adminCard" style={{ padding: "16px" }}>
            <h3 style={{ margin: "0 0 12px", fontSize: "15px", color: "#11141c" }}>
              Recent Courier Handover Load-Sheets ({manifests.length})
            </h3>
            <div className="adminTableWrap">
              <table className="adminTable">
                <thead>
                  <tr>
                    <th>Manifest #</th>
                    <th>Carrier</th>
                    <th>Parcels</th>
                    <th>Total COD</th>
                    <th>Rider</th>
                    <th>Created</th>
                    <th>Print</th>
                  </tr>
                </thead>
                <tbody>
                  {manifests.length === 0 ? (
                    <tr>
                      <td colSpan={7} style={{ textAlign: "center", padding: "20px", color: "#5a6376" }}>
                        No handover load-sheets created yet.
                      </td>
                    </tr>
                  ) : (
                    manifests.map((m) => (
                      <tr key={m.id}>
                        <td style={{ fontFamily: "monospace", fontWeight: 700, color: "#2447c5" }}>
                          {m.manifestNumber}
                        </td>
                        <td>
                          <b>{m.courierName}</b>{" "}
                          <span style={{ fontSize: "11.5px", color: "#5a6376" }}>({m.provider})</span>
                        </td>
                        <td>{m.parcelsCount}</td>
                        <td style={{ fontWeight: 700 }}>
                          {formatTenantMoney(m.totalCodMinor || 0, m.currencyCode || "USD")}
                        </td>
                        <td>{m.riderName || "—"}</td>
                        <td style={{ fontSize: "12px", color: "#5a6376" }}>
                          {new Date(m.createdAt).toLocaleString()}
                        </td>
                        <td>
                          <button
                            type="button"
                            className="shopifyRowBtn"
                            onClick={() => openPrintableManifest(m, [])}
                          >
                            <Printer size={13} /> Reprint
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
