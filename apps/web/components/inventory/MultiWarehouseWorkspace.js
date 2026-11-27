"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeftRight, Building2, CheckCircle2, ClipboardList, Plus, RefreshCw, Trash2, Truck, XCircle } from "lucide-react";
import { apiFetch, extractApiError } from "../../lib/apiClient";
import { formatTenantMoney } from "../../lib/formatCurrency";

export default function MultiWarehouseWorkspace({ view = "locations", products = [], onInventoryChanged }) {
  const [locations, setLocations] = useState([]);
  const [transfers, setTransfers] = useState([]);
  const [purchaseOrders, setPurchaseOrders] = useState([]);
  const [movements, setMovements] = useState([]);
  const [vendors, setVendors] = useState([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Warehouse form
  const [whName, setWhName] = useState("");
  const [whCode, setWhCode] = useState("");
  const [whCity, setWhCity] = useState("");
  const [whAddress, setWhAddress] = useState("");
  const [whDefault, setWhDefault] = useState(false);

  // Transfer form
  const [trFrom, setTrFrom] = useState("");
  const [trTo, setTrTo] = useState("");
  const [trVariantId, setTrVariantId] = useState("");
  const [trQty, setTrQty] = useState(1);
  const [trImmediate, setTrImmediate] = useState(false);
  const [trNotes, setTrNotes] = useState("");

  // PO form
  const [poVendorId, setPoVendorId] = useState("");
  const [poLocId, setPoLocId] = useState("");
  const [poVariantId, setPoVariantId] = useState("");
  const [poQty, setPoQty] = useState(10);
  const [poCost, setPoCost] = useState(0);
  const [poNotes, setPoNotes] = useState("");

  // Movement filters
  const [mvLocation, setMvLocation] = useState("all");
  const [mvType, setMvType] = useState("all");

  const variantOptions = useMemo(() => {
    const out = [];
    for (const p of products) {
      const vars = Array.isArray(p.variants) && p.variants.length ? p.variants : [];
      for (const v of vars) {
        out.push({
          id: v.id,
          label: `${p.name || p.title} — ${v.title || v.sku} (${v.sku})`,
          cost: Number(v.cost ?? p.costTotal ?? 0),
        });
      }
    }
    return out;
  }, [products]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const needTransfers = view === "transfers";
      const needPos = view === "purchase-orders";
      const needMovements = view === "movements";
      const [locRes, trRes, poRes, mvRes, resRes] = await Promise.all([
        apiFetch("/api/v1/inventory/locations", { cache: "no-store" }),
        needTransfers ? apiFetch("/api/v1/inventory/transfers", { cache: "no-store" }) : Promise.resolve(null),
        needPos ? apiFetch("/api/v1/inventory/purchase-orders", { cache: "no-store" }) : Promise.resolve(null),
        needMovements
          ? apiFetch(`/api/v1/inventory/movements?locationId=${encodeURIComponent(mvLocation)}&referenceType=${encodeURIComponent(mvType)}`, { cache: "no-store" })
          : Promise.resolve(null),
        needPos ? apiFetch("/api/v1/inventory/resources", { cache: "no-store" }) : Promise.resolve(null),
      ]);
      if (locRes?.ok) {
        const d = await locRes.json();
        const locs = d.locations || [];
        setLocations(locs);
        if (!trFrom && locs[0]) setTrFrom(locs[0].id);
        if (!trTo && locs[1]) setTrTo(locs[1].id);
        if (!poLocId && locs[0]) setPoLocId(locs[0].id);
      } else if (locRes) {
        const errData = await locRes.json().catch(() => ({}));
        setError(errData?.error?.message || errData?.error || "Unable to load warehouse locations.");
      }
      if (trRes?.ok) setTransfers((await trRes.json()).transfers || []);
      if (poRes?.ok) setPurchaseOrders((await poRes.json()).purchaseOrders || []);
      if (mvRes?.ok) setMovements((await mvRes.json()).movements || []);
      if (resRes?.ok) setVendors((await resRes.json()).sources || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [view, mvLocation, mvType]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    if (!trVariantId && variantOptions[0]) setTrVariantId(variantOptions[0].id);
    if (!poVariantId && variantOptions[0]) {
      setPoVariantId(variantOptions[0].id);
      setPoCost(variantOptions[0].cost || 0);
    }
  }, [variantOptions, trVariantId, poVariantId]);

  async function handleCreateWarehouse(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch("/api/v1/inventory/locations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: whName, code: whCode, city: whCity, address: whAddress, isDefault: whDefault }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(data, "Unable to create warehouse."));
      setWhName(""); setWhCode(""); setWhCity(""); setWhAddress(""); setWhDefault(false);
      setNotice(`Warehouse "${data.location.name}" created.`);
      await loadData();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteWarehouse(id) {
    setError("");
    const res = await apiFetch(`/api/v1/inventory/locations/${id}`, { method: "DELETE" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(extractApiError(data, "Unable to delete warehouse."));
      return;
    }
    setNotice("Warehouse removed.");
    await loadData();
  }

  async function handleCreateTransfer(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch("/api/v1/inventory/transfers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fromLocationId: trFrom,
          toLocationId: trTo,
          receiveImmediately: trImmediate,
          notes: trNotes,
          items: [{ variantId: trVariantId, quantity: Number(trQty) }],
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(data, "Unable to create transfer."));
      setTrNotes("");
      setNotice(`Transfer ${data.transfer.transferNumber} created (${data.transfer.status}).`);
      await loadData();
      if (onInventoryChanged) onInventoryChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleTransferAction(id, action) {
    setBusy(true);
    setError("");
    try {
      const res = await apiFetch(`/api/v1/inventory/transfers/${id}/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(data, `Unable to ${action} transfer.`));
      setNotice(`Transfer ${action === "receive" ? "received at destination" : "cancelled"}.`);
      await loadData();
      if (onInventoryChanged) onInventoryChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleCreatePo(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await apiFetch("/api/v1/inventory/purchase-orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          vendorId: poVendorId || null,
          locationId: poLocId,
          notes: poNotes,
          items: [{ variantId: poVariantId, quantityOrdered: Number(poQty), unitCost: Number(poCost) }],
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(data, "Unable to create purchase order."));
      setPoNotes("");
      setNotice(`Purchase Order ${data.purchaseOrder.poNumber} created (+${poQty} incoming).`);
      await loadData();
      if (onInventoryChanged) onInventoryChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleReceivePo(id) {
    setBusy(true);
    setError("");
    try {
      const res = await apiFetch(`/api/v1/inventory/purchase-orders/${id}/receive`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(data, "Unable to receive PO."));
      setNotice("Purchase Order stock received into warehouse on-hand inventory.");
      await loadData();
      if (onInventoryChanged) onInventoryChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleCancelPo(id) {
    setBusy(true);
    setError("");
    try {
      const res = await apiFetch(`/api/v1/inventory/purchase-orders/${id}/cancel`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(extractApiError(data, "Unable to cancel PO."));
      setNotice("Purchase Order cancelled and incoming quantities cleared.");
      await loadData();
      if (onInventoryChanged) onInventoryChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "grid", gap: "18px" }}>
      {error && <div className="adminErrorBanner">{error}</div>}
      {notice && (
        <div style={{ background: "#f0fdf4", border: "1px solid #bbf7d0", color: "#166534", padding: "10px 14px", borderRadius: "8px", fontSize: "13px", fontWeight: 600 }}>
          {notice}
        </div>
      )}

      {/* WAREHOUSES */}
      {view === "locations" && (
        <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: "18px", alignItems: "start" }}>
          <section className="adminCard" style={{ padding: "18px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px" }}>
              <div>
                <h2 style={{ margin: 0, fontSize: "17px", display: "flex", alignItems: "center", gap: "7px" }}>
                  <Building2 size={17} /> Warehouses &amp; Storage Locations
                </h2>
                <small style={{ color: "#64748b" }}>{locations.length} configured locations</small>
              </div>
              <button type="button" className="shopifyRowBtn" onClick={loadData} disabled={loading}>
                <RefreshCw size={13} /> Refresh
              </button>
            </div>
            <div className="adminTableWrap">
              <table className="adminTable">
                <thead>
                  <tr><th>Warehouse</th><th>City</th><th>On Hand</th><th>Reserved</th><th>Available</th><th>Incoming</th><th>Actions</th></tr>
                </thead>
                <tbody>
                  {locations.map((loc) => (
                    <tr key={loc.id}>
                      <td>
                        <b>{loc.name}</b> <code style={{ fontSize: "11px" }}>({loc.code})</code>
                        {loc.isDefault && <span className="statusBadge activeStatus" style={{ marginLeft: "6px" }}>Default</span>}
                      </td>
                      <td>{loc.city || "—"}</td>
                      <td><b>{loc.onHand}</b></td>
                      <td>{loc.reserved}</td>
                      <td>{loc.available}</td>
                      <td>{loc.incoming}</td>
                      <td>
                        {!loc.isDefault && (
                          <button type="button" className="shopifyRowBtn danger" onClick={() => handleDeleteWarehouse(loc.id)}>
                            <Trash2 size={12} /> Remove
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <form onSubmit={handleCreateWarehouse} className="adminCard" style={{ padding: "18px", display: "grid", gap: "10px" }}>
            <h3 style={{ margin: 0, fontSize: "15.5px" }}>Add Warehouse</h3>
            <label className="shopifyFieldLabel">
              Name
              <input className="shopifyInput" required value={whName} onChange={(e) => setWhName(e.target.value)} placeholder="e.g. East Coast Hub" />
            </label>
            <label className="shopifyFieldLabel">
              Code
              <input className="shopifyInput" value={whCode} onChange={(e) => setWhCode(e.target.value.toUpperCase())} placeholder="e.g. NYC-01" />
            </label>
            <label className="shopifyFieldLabel">
              City
              <input className="shopifyInput" value={whCity} onChange={(e) => setWhCity(e.target.value)} placeholder="e.g. Newark, NJ" />
            </label>
            <label className="shopifyFieldLabel">
              Address
              <input className="shopifyInput" value={whAddress} onChange={(e) => setWhAddress(e.target.value)} placeholder="Street address" />
            </label>
            <label className="switchLabel" style={{ fontSize: "12.5px" }}>
              <input type="checkbox" checked={whDefault} onChange={(e) => setWhDefault(e.target.checked)} /> Set as default warehouse
            </label>
            <button type="submit" className="shopifyBtnPrimary" disabled={busy}>
              <Plus size={14} /> {busy ? "Saving..." : "Create Warehouse"}
            </button>
          </form>
        </div>
      )}

      {/* INTER-WAREHOUSE TRANSFERS */}
      {view === "transfers" && (
        <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: "18px", alignItems: "start" }}>
          <section className="adminCard" style={{ padding: "18px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px" }}>
              <h2 style={{ margin: 0, fontSize: "17px", display: "flex", alignItems: "center", gap: "7px" }}>
                <ArrowLeftRight size={17} /> Stock Transfers
              </h2>
              <button type="button" className="shopifyRowBtn" onClick={loadData} disabled={loading}>
                <RefreshCw size={13} /> Refresh
              </button>
            </div>
            <div className="adminTableWrap">
              <table className="adminTable">
                <thead>
                  <tr><th>Transfer #</th><th>Route</th><th>Items</th><th>Status</th><th>Actions</th></tr>
                </thead>
                <tbody>
                  {transfers.map((tr) => (
                    <tr key={tr.id}>
                      <td><b>{tr.transferNumber}</b><small style={{ display: "block", color: "#64748b" }}>{new Date(tr.createdAt).toLocaleDateString()}</small></td>
                      <td>{tr.fromLocationName} → <b>{tr.toLocationName}</b></td>
                      <td>
                        {(tr.items || []).map((i) => (
                          <div key={i.id} style={{ fontSize: "12px" }}>{i.title} × <b>{i.quantity}</b></div>
                        ))}
                      </td>
                      <td><span className={`statusBadge ${tr.status === "received" ? "activeStatus" : tr.status === "in_transit" ? "processing" : "cancelled"}`}>{tr.status}</span></td>
                      <td>
                        {tr.status === "in_transit" && (
                          <div style={{ display: "flex", gap: "6px" }}>
                            <button type="button" className="shopifyRowBtn primary" disabled={busy} onClick={() => handleTransferAction(tr.id, "receive")}>
                              <CheckCircle2 size={12} /> Receive
                            </button>
                            <button type="button" className="shopifyRowBtn danger" disabled={busy} onClick={() => handleTransferAction(tr.id, "cancel")}>
                              <XCircle size={12} /> Cancel
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                  {!transfers.length && (
                    <tr><td colSpan={5} style={{ textAlign: "center", padding: "24px", color: "#64748b" }}>No stock transfers recorded yet. Add a second warehouse to start transferring inventory.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <form onSubmit={handleCreateTransfer} className="adminCard" style={{ padding: "18px", display: "grid", gap: "10px" }}>
            <h3 style={{ margin: 0, fontSize: "15.5px" }}>New Stock Transfer</h3>
            <label className="shopifyFieldLabel">
              From Warehouse
              <select className="shopifySelect" value={trFrom} onChange={(e) => setTrFrom(e.target.value)} required>
                {locations.map((l) => <option key={l.id} value={l.id}>{l.name} ({l.code})</option>)}
              </select>
            </label>
            <label className="shopifyFieldLabel">
              To Warehouse
              <select className="shopifySelect" value={trTo} onChange={(e) => setTrTo(e.target.value)} required>
                {locations.map((l) => <option key={l.id} value={l.id}>{l.name} ({l.code})</option>)}
              </select>
            </label>
            <label className="shopifyFieldLabel">
              Product / SKU
              <select className="shopifySelect" value={trVariantId} onChange={(e) => setTrVariantId(e.target.value)} required>
                {variantOptions.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
              </select>
            </label>
            <label className="shopifyFieldLabel">
              Quantity
              <input type="number" min={1} className="shopifyInput" value={trQty} onChange={(e) => setTrQty(e.target.value)} required />
            </label>
            <label className="switchLabel" style={{ fontSize: "12.5px" }}>
              <input type="checkbox" checked={trImmediate} onChange={(e) => setTrImmediate(e.target.checked)} /> Receive immediately at destination
            </label>
            <label className="shopifyFieldLabel">
              Notes
              <input className="shopifyInput" value={trNotes} onChange={(e) => setTrNotes(e.target.value)} placeholder="Manifest or driver ref..." />
            </label>
            <button type="submit" className="shopifyBtnPrimary" disabled={busy || locations.length < 2}>
              {locations.length < 2 ? "Need >= 2 Warehouses" : busy ? "Submitting..." : "Create Transfer"}
            </button>
          </form>
        </div>
      )}

      {/* PURCHASE ORDERS */}
      {view === "purchase-orders" && (
        <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: "18px", alignItems: "start" }}>
          <section className="adminCard" style={{ padding: "18px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px" }}>
              <h2 style={{ margin: 0, fontSize: "17px", display: "flex", alignItems: "center", gap: "7px" }}>
                <Truck size={17} /> Purchase Orders (Incoming Stock)
              </h2>
              <button type="button" className="shopifyRowBtn" onClick={loadData} disabled={loading}>
                <RefreshCw size={13} /> Refresh
              </button>
            </div>
            <div className="adminTableWrap">
              <table className="adminTable">
                <thead>
                  <tr><th>PO #</th><th>Supplier &amp; Warehouse</th><th>Line Items</th><th>Total</th><th>Status</th><th>Actions</th></tr>
                </thead>
                <tbody>
                  {purchaseOrders.map((po) => (
                    <tr key={po.id}>
                      <td><b>{po.poNumber}</b><small style={{ display: "block", color: "#64748b" }}>{new Date(po.createdAt).toLocaleDateString()}</small></td>
                      <td><b>{po.vendorName}</b><small style={{ display: "block", color: "#64748b" }}>→ {po.locationName}</small></td>
                      <td>
                        {(po.items || []).map((i) => (
                          <div key={i.id} style={{ fontSize: "12px" }}>{i.title}: {i.quantityReceived}/{i.quantityOrdered} recv</div>
                        ))}
                      </td>
                      <td><b>{formatTenantMoney(po.totalCost, po.currencyCode)}</b></td>
                      <td><span className={`statusBadge ${po.status === "received" ? "activeStatus" : po.status === "cancelled" ? "cancelled" : "processing"}`}>{po.status}</span></td>
                      <td>
                        {(po.status === "ordered" || po.status === "partial") && (
                          <div style={{ display: "flex", gap: "6px" }}>
                            <button type="button" className="shopifyRowBtn primary" disabled={busy} onClick={() => handleReceivePo(po.id)}>
                              <CheckCircle2 size={12} /> Receive All
                            </button>
                            <button type="button" className="shopifyRowBtn danger" disabled={busy} onClick={() => handleCancelPo(po.id)}>
                              Cancel
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                  {!purchaseOrders.length && (
                    <tr><td colSpan={6} style={{ textAlign: "center", padding: "24px", color: "#64748b" }}>No purchase orders yet. Create a PO to track incoming supplier shipments.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <form onSubmit={handleCreatePo} className="adminCard" style={{ padding: "18px", display: "grid", gap: "10px" }}>
            <h3 style={{ margin: 0, fontSize: "15.5px" }}>Create Purchase Order</h3>
            <label className="shopifyFieldLabel">
              Supplier / Vendor
              <select className="shopifySelect" value={poVendorId} onChange={(e) => setPoVendorId(e.target.value)}>
                <option value="">Unspecified Supplier</option>
                {vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
              </select>
            </label>
            <label className="shopifyFieldLabel">
              Destination Warehouse
              <select className="shopifySelect" value={poLocId} onChange={(e) => setPoLocId(e.target.value)} required>
                {locations.map((l) => <option key={l.id} value={l.id}>{l.name} ({l.code})</option>)}
              </select>
            </label>
            <label className="shopifyFieldLabel">
              Product / SKU
              <select
                className="shopifySelect"
                value={poVariantId}
                onChange={(e) => {
                  setPoVariantId(e.target.value);
                  const found = variantOptions.find((x) => x.id === e.target.value);
                  if (found) setPoCost(found.cost || 0);
                }}
                required
              >
                {variantOptions.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
              </select>
            </label>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
              <label className="shopifyFieldLabel">
                Order Qty
                <input type="number" min={1} className="shopifyInput" value={poQty} onChange={(e) => setPoQty(e.target.value)} required />
              </label>
              <label className="shopifyFieldLabel">
                Unit Cost
                <input type="number" min={0} step="0.01" className="shopifyInput" value={poCost} onChange={(e) => setPoCost(e.target.value)} />
              </label>
            </div>
            <label className="shopifyFieldLabel">
              Notes
              <input className="shopifyInput" value={poNotes} onChange={(e) => setPoNotes(e.target.value)} placeholder="Supplier invoice / ETA..." />
            </label>
            <button type="submit" className="shopifyBtnPrimary" disabled={busy || !variantOptions.length}>
              {busy ? "Creating..." : "Create Purchase Order"}
            </button>
          </form>
        </div>
      )}

      {/* MOVEMENTS LEDGER */}
      {view === "movements" && (
        <section className="adminCard" style={{ padding: "18px", display: "grid", gap: "12px" }}>
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "10px" }}>
            <h2 style={{ margin: 0, fontSize: "17px", display: "flex", alignItems: "center", gap: "7px" }}>
              <ClipboardList size={17} /> Stock Movement Ledger
            </h2>
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              <select className="shopifySelect" value={mvLocation} onChange={(e) => setMvLocation(e.target.value)}>
                <option value="all">All Warehouses</option>
                {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
              <select className="shopifySelect" value={mvType} onChange={(e) => setMvType(e.target.value)}>
                <option value="all">All Types</option>
                <option value="order_reservation">Order Reservation</option>
                <option value="order_fulfillment">Order Fulfillment</option>
                <option value="order_release">Order Release</option>
                <option value="return">Return Restock</option>
                <option value="transfer">Warehouse Transfer</option>
                <option value="purchase_order">Purchase Order</option>
                <option value="manual">Manual Adjustment</option>
              </select>
            </div>
          </div>

          <div className="adminTableWrap">
            <table className="adminTable">
              <thead>
                <tr><th>Time</th><th>Product &amp; SKU</th><th>Warehouse</th><th>Change</th><th>Before → After</th><th>Reason</th></tr>
              </thead>
              <tbody>
                {movements.map((m) => (
                  <tr key={m.id}>
                    <td style={{ whiteSpace: "nowrap", fontSize: "12px" }}>{new Date(m.createdAt).toLocaleString()}</td>
                    <td><b>{m.productTitle}</b>{m.sku && <small style={{ display: "block", color: "#64748b" }}>{m.sku}</small>}</td>
                    <td>{m.locationName}</td>
                    <td><b style={{ color: m.quantityChange >= 0 ? "#166534" : "#b91c1c" }}>{m.quantityChange > 0 ? `+${m.quantityChange}` : m.quantityChange}</b></td>
                    <td>{m.stockBefore} → <b>{m.stockAfter}</b></td>
                    <td>{m.reason}</td>
                  </tr>
                ))}
                {!movements.length && (
                  <tr><td colSpan={6} style={{ textAlign: "center", padding: "24px", color: "#64748b" }}>No stock movements match the current filter.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
