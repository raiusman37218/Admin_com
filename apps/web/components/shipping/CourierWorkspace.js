"use client";

import { useEffect, useState } from "react";
import { CircleDollarSign, Landmark, Package, Plus, ReceiptText, RefreshCw, Truck } from "lucide-react";
import { apiFetch, extractApiError } from "../../lib/apiClient";
import { VisualBars, VisualDonut } from "../shared/AdminSharedUi";

const courierProviderOptions = [
  ["postex", "PostEx"],
  ["leopards", "Leopards Courier"],
  ["tcs", "TCS"],
  ["mnp", "M&P"],
  ["trax", "Trax"],
  ["callcourier", "Call Courier"],
  ["blueex", "BlueEx"],
  ["manual", "Manual / rider"],
  ["custom", "Custom API"],
];

export function CourierOperationsPanel() {
  const [snapshot, setSnapshot] = useState({ couriers: [], shipments: [] });
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState("");
  const [bulkSyncing, setBulkSyncing] = useState(false);
  const [error, setError] = useState("");
  const [filters, setFilters] = useState({ courier: "all", status: "all", queue: "all" });

  async function load() {
    setLoading(true);
    setError("");
    try {
      const response = await apiFetch("/api/v1/couriers/operations");
      const result = await response.json();
      if (!response.ok) throw new Error(extractApiError(result, "Unable to load courier operations."));
      setSnapshot(result);
    } catch (loadError) {
      setError(loadError.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function syncShipment(orderId) {
    setSyncing(orderId);
    setError("");
    try {
      const response = await apiFetch("/api/v1/couriers/operations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sync_shipment", orderId }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(extractApiError(result, "Sync failed."));
      setSnapshot({ couriers: result.couriers, shipments: result.shipments });
    } catch (syncError) {
      setError(syncError.message);
      await load();
    } finally {
      setSyncing("");
    }
  }

  const rows = snapshot.shipments.filter(
    (shipment) =>
      (filters.courier === "all" || shipment.provider === filters.courier) &&
      (filters.status === "all" || shipment.courier_normalized_status === filters.status) &&
      (filters.queue === "all" || (filters.queue === "delayed" ? shipment.isDelayed : Boolean(shipment.courier_sync_error)))
  );

  async function syncVisiblePostex() {
    const targets = rows.filter((shipment) => shipment.provider === "postex" && shipment.courier_tracking_number).slice(0, 25);
    if (!targets.length) return;
    setBulkSyncing(true);
    setError("");
    try {
      for (const shipment of targets) {
        setSyncing(shipment.id);
        const response = await apiFetch("/api/v1/couriers/operations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "sync_shipment", orderId: shipment.id }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(extractApiError(result, `Sync failed for ${shipment.order_number}.`));
        setSnapshot({ couriers: result.couriers, shipments: result.shipments });
      }
    } catch (syncError) {
      setError(syncError.message);
      await load();
    } finally {
      setSyncing("");
      setBulkSyncing(false);
    }
  }

  const delayed = snapshot.shipments.filter((shipment) => shipment.isDelayed).length;
  const failed = snapshot.shipments.filter((shipment) => shipment.courier_sync_error).length;
  const delivered = snapshot.shipments.filter((shipment) => shipment.courier_normalized_status === "delivered").length;
  const inTransit = snapshot.shipments.filter((shipment) =>
    ["booked", "picked_up", "in_transit", "out_for_delivery", "attempted", "on_hold"].includes(shipment.courier_normalized_status)
  ).length;
  const syncableRows = rows.filter((shipment) => shipment.provider === "postex" && shipment.courier_tracking_number).length;

  const courierStatusVisual = [
    { label: "In process", value: inTransit, color: "#4777a8" },
    { label: "Delivered", value: delivered, color: "#2447c5" },
    { label: "Delayed", value: delayed, color: "#d08a18" },
    { label: "Sync failed", value: failed, color: "#b73543" },
  ].filter((item) => item.value > 0);

  const courierProviderVisual = Object.entries(
    snapshot.shipments.reduce((map, shipment) => {
      const key = shipment.courierName || shipment.provider || "Manual";
      map[key] = (map[key] || 0) + 1;
      return map;
    }, {})
  ).map(([label, value], index) => ({ label, value, color: ["#2447c5", "#4777a8", "#c78b2b", "#8d2449"][index] || "#2447c5" }));

  const statusLabel = (status) => String(status || "unassigned").replaceAll("_", " ");

  return (
    <>
      <div className="adminTitle">
        <div>
          <p>COURIER HUB</p>
          <h1>Courier operations</h1>
          <span>Track every courier shipment, resolve exceptions and refresh live delivery status from one queue.</span>
        </div>
        <div className="moduleQuickLinks">
          <button type="button" onClick={syncVisiblePostex} disabled={bulkSyncing || loading || !syncableRows}>
            <RefreshCw className={bulkSyncing ? "spinIcon" : ""} />{" "}
            {bulkSyncing ? "Syncing..." : `Sync visible (${Math.min(syncableRows, 25)})`}
          </button>
          <button type="button" onClick={load} disabled={loading}>
            <RefreshCw className={loading ? "spinIcon" : ""} /> Refresh list
          </button>
        </div>
      </div>
      {error && <div className="adminErrorBanner">{error}</div>}
      <section className="financeMetricGrid courierMetricGrid">
        <article>
          <Truck />
          <span>
            <b>{snapshot.shipments.length}</b>Total tracked
          </span>
        </article>
        <article>
          <Package />
          <span>
            <b>{inTransit}</b>In process
          </span>
        </article>
        <article>
          <CircleDollarSign />
          <span>
            <b>{delivered}</b>Delivered
          </span>
        </article>
        <article className={delayed ? "alertMetric" : ""}>
          <ReceiptText />
          <span>
            <b>{delayed}</b>Delayed
          </span>
        </article>
        <article className={failed ? "alertMetric" : ""}>
          <RefreshCw />
          <span>
            <b>{failed}</b>Sync failures
          </span>
        </article>
      </section>
      <div className="adminVisualGrid">
        <VisualDonut
          title="Shipment status"
          subtitle="Active courier pipeline — in-transit, delivered, delayed and errors."
          centerValue={snapshot.shipments.length}
          centerLabel="tracked"
          items={courierStatusVisual}
        />
        <VisualBars
          title="Provider workload"
          subtitle="Shipment distribution across connected courier services."
          items={courierProviderVisual}
        />
      </div>
      <section className="adminCard courierCommandCard">
        <div className="inventoryListHead">
          <div>
            <h2>Courier workflow</h2>
            <span>Daily staff routine from booking to Finance settlement.</span>
          </div>
        </div>
        <div className="courierFlowSteps">
          <div>
            <b>1</b>
            <span>Book order</span>
          </div>
          <div>
            <b>2</b>
            <span>Tracking saved</span>
          </div>
          <div>
            <b>3</b>
            <span>Sync status</span>
          </div>
          <div>
            <b>4</b>
            <span>Delivered / returned</span>
          </div>
          <div>
            <b>5</b>
            <span>PostEx Wallet</span>
          </div>
        </div>
      </section>
      <section className="adminCard settingsForm settingsWideForm courierFilters">
        <div className="formRow">
          <label>
            Courier
            <select
              value={filters.courier}
              onChange={(event) => setFilters((current) => ({ ...current, courier: event.target.value }))}
            >
              <option value="all">All couriers</option>
              {snapshot.couriers.map((courier) => (
                <option key={courier.id} value={courier.provider}>
                  {courier.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Status
            <select
              value={filters.status}
              onChange={(event) => setFilters((current) => ({ ...current, status: event.target.value }))}
            >
              <option value="all">All statuses</option>
              {[
                "booked",
                "picked_up",
                "in_transit",
                "out_for_delivery",
                "delivered",
                "attempted",
                "on_hold",
                "returned",
                "cancelled",
                "manual_delivery",
              ].map((status) => (
                <option value={status} key={status}>
                  {statusLabel(status)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Queue
            <select
              value={filters.queue}
              onChange={(event) => setFilters((current) => ({ ...current, queue: event.target.value }))}
            >
              <option value="all">All shipments</option>
              <option value="delayed">Delayed only</option>
              <option value="failed">Failed sync only</option>
            </select>
          </label>
        </div>
        <div className="orderTabs courierQuickFilters">
          <button
            type="button"
            className={filters.queue === "all" && filters.status === "all" ? "active" : ""}
            onClick={() => setFilters((current) => ({ ...current, queue: "all", status: "all" }))}
          >
            All
          </button>
          <button
            type="button"
            className={filters.status === "out_for_delivery" ? "active" : ""}
            onClick={() => setFilters((current) => ({ ...current, status: "out_for_delivery", queue: "all" }))}
          >
            Out for delivery
          </button>
          <button
            type="button"
            className={filters.status === "delivered" ? "active" : ""}
            onClick={() => setFilters((current) => ({ ...current, status: "delivered", queue: "all" }))}
          >
            Delivered
          </button>
          <button
            type="button"
            className={filters.queue === "delayed" ? "active" : ""}
            onClick={() => setFilters((current) => ({ ...current, queue: "delayed", status: "all" }))}
          >
            Delayed
          </button>
          <button
            type="button"
            className={filters.queue === "failed" ? "active" : ""}
            onClick={() => setFilters((current) => ({ ...current, queue: "failed", status: "all" }))}
          >
            Needs retry
          </button>
        </div>
      </section>
      <section className="adminCard settingsForm settingsWideForm">
        <div className="inventoryListHead">
          <div>
            <h2>Shipment queue</h2>
            <span>
              {rows.length} shipment{rows.length === 1 ? "" : "s"} shown
            </span>
          </div>
        </div>
        <div className="adminTableWrap">
          <table className="adminTable">
            <thead>
              <tr>
                <th>Order / tracking</th>
                <th>Courier</th>
                <th>Service</th>
                <th>Live status</th>
                <th>Last sync</th>
                <th>Issue</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((shipment) => (
                <tr key={shipment.id}>
                  <td>
                    <b>#{shipment.order_number}</b>
                    <small className="trackingNumber">
                      <br />
                      {shipment.courier_tracking_number || "No tracking number"}
                    </small>
                  </td>
                  <td>{shipment.courierName}</td>
                  <td>{shipment.courier_service_type || "—"}</td>
                  <td>
                    <span className={`statusBadge ${shipment.courier_normalized_status}`}>
                      {String(shipment.courier_normalized_status || "unassigned").replaceAll("_", " ")}
                    </span>
                    <small className="trackingNumber">
                      <br />
                      {shipment.courier_raw_status || "—"}
                    </small>
                  </td>
                  <td>
                    {shipment.courier_last_synced_at
                      ? new Date(shipment.courier_last_synced_at).toLocaleString("en-PK")
                      : "Never"}
                  </td>
                  <td>
                    {shipment.courier_sync_error ? (
                      <small className="expenseAmount">{shipment.courier_sync_error}</small>
                    ) : shipment.isDelayed ? (
                      <small className="expenseAmount">Delayed</small>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td>
                    {shipment.provider === "postex" && shipment.courier_tracking_number && (
                      <button
                        type="button"
                        className="editProductButton"
                        onClick={() => syncShipment(shipment.id)}
                        disabled={syncing === shipment.id}
                      >
                        {syncing === shipment.id ? "Syncing..." : shipment.courier_sync_error ? "Retry" : "Sync"}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {!loading && !rows.length && (
                <tr>
                  <td colSpan="7" className="emptyFinanceCell">
                    No shipment matches these filters.
                  </td>
                </tr>
              )}
              {loading && (
                <tr>
                  <td colSpan="7" className="emptyFinanceCell">
                    Loading shipment queue...
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

export function CouriersPanel() {
  const [snapshot, setSnapshot] = useState({ setupAvailable: true, couriers: [] });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(null);
  const [selectedProvider, setSelectedProvider] = useState("postex");

  async function loadCouriers() {
    setLoading(true);
    setError("");
    try {
      const response = await apiFetch("/api/v1/couriers");
      const result = await response.json();
      if (!response.ok) throw new Error(extractApiError(result, "Unable to load couriers."));
      setSnapshot(result);
    } catch (loadError) {
      setError(loadError.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadCouriers();
  }, []);

  async function saveCourier(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const name = String(data.get("name") || "").trim();
    const provider = String(data.get("provider") || "custom");
    const code = String(data.get("code") || name)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    const isPostex = provider === "postex";
    setSaving(true);
    setError("");
    try {
      const response = await apiFetch("/api/v1/couriers", {
        method: editing?.id ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: editing?.id,
          name,
          code,
          provider,
          status: data.get("status"),
          isDefault: data.get("isDefault") === "on",
          apiBaseUrl: data.get("apiBaseUrl"),
          merchantId: data.get("merchantId"),
          pickupAddressCode: data.get("pickupAddressCode"),
          settings: {
            ...(editing?.settings || {}),
            coveredCities: String(data.get("coveredCities") || "")
              .split(",")
              .map((city) => city.trim())
              .filter(Boolean),
            estimatedCostPkr: Number(data.get("estimatedCostPkr") || 0),
            priority: Number(data.get("priority") || 0),
            codEnabled: data.get("codEnabled") === "on",
            prepaidEnabled: data.get("prepaidEnabled") === "on",
          },
          credentials: {
            apiToken: data.get("apiToken"),
            apiKey: data.get("apiKey"),
            apiSecret: data.get("apiSecret"),
            webhookSecret: data.get("webhookSecret"),
          },
          capabilities: isPostex
            ? { booking: true, tracking: true, settlements: true, cities: true, webhooks: false }
            : {
                booking: data.get("booking") === "on",
                tracking: data.get("tracking") === "on",
                settlements: data.get("settlements") === "on",
                cities: data.get("cities") === "on",
                webhooks: data.get("webhooks") === "on",
              },
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(extractApiError(result, "Unable to save courier."));
      setEditing(null);
      await loadCouriers();
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setSaving(false);
    }
  }

  const courier = editing || {
    provider: "postex",
    status: "active",
    capabilities: { booking: true, tracking: true, settlements: true, cities: true, webhooks: false },
  };
  const isPostex = selectedProvider === "postex";

  function openCourierForm(account = null) {
    setEditing(
      account || {
        provider: "postex",
        status: "active",
        capabilities: { booking: true, tracking: true, settlements: true, cities: true, webhooks: false },
      }
    );
    setSelectedProvider(account?.provider || "postex");
  }

  return (
    <>
      <div className="adminTitle">
        <div>
          <p>COURIER HUB</p>
          <h1>Couriers</h1>
          <span>Add delivery partners once and manage their API connection, capabilities and default routing from one place.</span>
        </div>
      </div>
      {error && <div className="adminErrorBanner">{error}</div>}
      {!snapshot.setupAvailable && (
        <div className="inventoryAlert materialAlert">
          <Truck />
          <div>
            <b>Courier database setup required</b>
            <span>
              Run <code>npm run db:migrate</code> to provision courier accounts.
            </span>
          </div>
        </div>
      )}
      <section className="financeMetricGrid">
        <article>
          <Truck />
          <span>
            <b>{snapshot.couriers.length}</b>Connected couriers
          </span>
        </article>
        <article>
          <RefreshCw />
          <span>
            <b>{snapshot.couriers.filter((item) => item.status === "active").length}</b>Active for operations
          </span>
        </article>
        <article>
          <Landmark />
          <span>
            <b>{snapshot.couriers.find((item) => item.isDefault)?.name || "Not set"}</b>Default courier
          </span>
        </article>
      </section>
      <section className="adminCard courierCommandCard">
        <div className="inventoryListHead">
          <div>
            <h2>Courier setup checklist</h2>
            <span>Configure once, then staff can book/sync orders without touching credentials.</span>
          </div>
        </div>
        <div className="courierFlowSteps">
          <div>
            <b>1</b>
            <span>Add PostEx API token</span>
          </div>
          <div>
            <b>2</b>
            <span>Set as default courier</span>
          </div>
          <div>
            <b>3</b>
            <span>Create custom orders with PostEx</span>
          </div>
          <div>
            <b>4</b>
            <span>Sync delivery status</span>
          </div>
          <div>
            <b>5</b>
            <span>Receive COD in Finance</span>
          </div>
        </div>
      </section>
      <section className="adminCard settingsForm settingsWideForm">
        <div className="inventoryListHead">
          <div>
            <h2>Courier accounts</h2>
            <span>Credentials stay server-side and are never returned to the browser.</span>
          </div>
          <button type="button" onClick={() => openCourierForm()}>
            <Plus /> Add courier
          </button>
        </div>
        <div className="adminTableWrap">
          <table className="adminTable">
            <thead>
              <tr>
                <th>Courier</th>
                <th>Provider</th>
                <th>Capabilities</th>
                <th>Status</th>
                <th>API credentials</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {snapshot.couriers.map((item) => (
                <tr key={item.id}>
                  <td>
                    <b>{item.name}</b>
                    {item.isDefault && (
                      <small className="trackingNumber">
                        <br />
                        Default routing
                      </small>
                    )}
                  </td>
                  <td>{courierProviderOptions.find(([id]) => id === item.provider)?.[1] || item.provider}</td>
                  <td>
                    <div className="tagList">
                      {Object.entries(item.capabilities || {})
                        .filter(([, active]) => active)
                        .map(([capability]) => (
                          <span key={capability}>{capability}</span>
                        )) || "—"}
                    </div>
                  </td>
                  <td>
                    <span className={`statusBadge ${item.status}`}>{item.status}</span>
                  </td>
                  <td>{item.credentialState?.apiToken || item.credentialState?.apiKey ? "Saved" : "Not added"}</td>
                  <td>
                    <button type="button" className="editProductButton" onClick={() => setEditing(item)}>
                      Edit
                    </button>
                  </td>
                </tr>
              ))}
              {!loading && !snapshot.couriers.length && (
                <tr>
                  <td colSpan="6" className="emptyFinanceCell">
                    No courier has been configured yet.
                  </td>
                </tr>
              )}
              {loading && (
                <tr>
                  <td colSpan="6" className="emptyFinanceCell">
                    Loading courier accounts...
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
      {editing && (
        <form className="adminCard settingsForm settingsWideForm" onSubmit={saveCourier}>
          <div className="inventoryListHead">
            <div>
              <h2>{editing.id ? "Edit courier" : "Add courier"}</h2>
              <span>
                {isPostex
                  ? "For PostEx, only your API token is needed. Its endpoints and features are already configured."
                  : "Enable only features supported by this courier's API."}
              </span>
            </div>
            <button type="button" onClick={() => setEditing(null)}>
              Cancel
            </button>
          </div>
          <div className="formRow">
            <label>
              Provider
              <select
                name="provider"
                value={selectedProvider}
                onChange={(event) => setSelectedProvider(event.target.value)}
              >
                {courierProviderOptions.map(([id, label]) => (
                  <option value={id} key={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {!isPostex && (
              <label>
                Courier name
                <input name="name" required defaultValue={courier.name || ""} placeholder="e.g. Leopards COD" />
              </label>
            )}
          </div>
          {isPostex && (
            <>
              <input type="hidden" name="name" value={courier.name || "PostEx"} />
              <input type="hidden" name="code" value={courier.code || "postex"} />
              <input type="hidden" name="status" value="active" />
              <div className="inventoryAlert">
                <Truck />
                <div>
                  <b>What to add for PostEx</b>
                  <span>
                    Paste the API token from your PostEx merchant portal. Pickup address code is optional and only needed if PostEx gave you one for booking orders.
                  </span>
                </div>
              </div>
              <div className="formRow">
                <label>
                  PostEx API token
                  <input
                    name="apiToken"
                    type="password"
                    autoComplete="new-password"
                    required={!courier.credentialState?.apiToken}
                    placeholder={courier.credentialPreview?.apiToken || "Paste PostEx API token"}
                  />
                </label>
                <label>
                  Pickup address code <small>(optional)</small>
                  <input
                    name="pickupAddressCode"
                    defaultValue={courier.pickupAddressCode || ""}
                    placeholder="Only if PostEx provided it"
                  />
                </label>
              </div>
              <label className="switchLabel">
                <input name="isDefault" type="checkbox" defaultChecked={Boolean(courier.isDefault)} /> Use PostEx as default courier
              </label>
            </>
          )}
          {!isPostex && (
            <>
              <div className="formRow">
                <label>
                  Internal code
                  <input
                    name="code"
                    required
                    defaultValue={courier.code || ""}
                    placeholder="postex-cod"
                    pattern="[A-Za-z0-9_-]+"
                  />
                </label>
                <label>
                  Status
                  <select name="status" defaultValue={courier.status || "active"}>
                    <option value="active">Active</option>
                    <option value="paused">Paused</option>
                    <option value="disconnected">Disconnected</option>
                  </select>
                </label>
              </div>
              <div className="formRow">
                <label>
                  API base URL
                  <input
                    name="apiBaseUrl"
                    type="url"
                    defaultValue={courier.apiBaseUrl || ""}
                    placeholder="https://api.courier.pk/..."
                  />
                </label>
                <label>
                  Merchant / account ID
                  <input name="merchantId" defaultValue={courier.merchantId || ""} />
                </label>
              </div>
              <div className="formRow">
                <label>
                  Pickup address code
                  <input name="pickupAddressCode" defaultValue={courier.pickupAddressCode || ""} />
                </label>
                <label className="switchLabel">
                  <input name="isDefault" type="checkbox" defaultChecked={Boolean(courier.isDefault)} /> Use as default courier
                </label>
              </div>
              <h3>Routing rules</h3>
              <p className="trackingNumber">Used to recommend the lowest-cost eligible courier when an order is booked.</p>
              <div className="formRow">
                <label>
                  Covered cities
                  <input
                    name="coveredCities"
                    defaultValue={
                      Array.isArray(courier.settings?.coveredCities) ? courier.settings.coveredCities.join(", ") : ""
                    }
                    placeholder="Lahore, Karachi, Islamabad (blank = all)"
                  />
                </label>
                <label>
                  Estimated cost (PKR)
                  <input
                    name="estimatedCostPkr"
                    type="number"
                    min="0"
                    defaultValue={courier.settings?.estimatedCostPkr || 0}
                  />
                </label>
              </div>
              <div className="formRow">
                <label>
                  Priority
                  <input
                    name="priority"
                    type="number"
                    min="0"
                    defaultValue={courier.settings?.priority || 0}
                    placeholder="Higher wins after cost"
                  />
                </label>
                <div className="settingsPermissionGrid">
                  <label className="switchLabel">
                    <input
                      name="codEnabled"
                      type="checkbox"
                      defaultChecked={courier.settings?.codEnabled !== false}
                    />{" "}
                    COD supported
                  </label>
                  <label className="switchLabel">
                    <input
                      name="prepaidEnabled"
                      type="checkbox"
                      defaultChecked={courier.settings?.prepaidEnabled !== false}
                    />{" "}
                    Prepaid supported
                  </label>
                </div>
              </div>
              <h3>Secure API credentials</h3>
              <p className="trackingNumber">
                Leave a credential blank to retain its saved value. These values are accepted by the server but never displayed again.
              </p>
              <div className="formRow">
                <label>
                  API token
                  <input
                    name="apiToken"
                    type="password"
                    autoComplete="new-password"
                    placeholder={courier.credentialPreview?.apiToken || "Paste API token"}
                  />
                </label>
                <label>
                  API key
                  <input
                    name="apiKey"
                    type="password"
                    autoComplete="new-password"
                    placeholder={courier.credentialPreview?.apiKey || "Paste API key"}
                  />
                </label>
              </div>
              <div className="formRow">
                <label>
                  API secret
                  <input
                    name="apiSecret"
                    type="password"
                    autoComplete="new-password"
                    placeholder={
                      courier.credentialState?.apiSecret
                        ? "Saved — enter a new value to replace"
                        : "Optional API secret"
                    }
                  />
                </label>
                <label>
                  Webhook secret
                  <input
                    name="webhookSecret"
                    type="password"
                    autoComplete="new-password"
                    placeholder={
                      courier.credentialState?.webhookSecret
                        ? "Saved — enter a new value to replace"
                        : "Optional webhook secret"
                    }
                  />
                </label>
              </div>
              <h3>Supported features</h3>
              <div className="settingsPermissionGrid">
                {[
                  ["booking", "Create shipment"],
                  ["tracking", "Tracking sync"],
                  ["settlements", "COD settlements"],
                  ["cities", "City lookup"],
                  ["webhooks", "Webhook updates"],
                ].map(([key, label]) => (
                  <label className="switchLabel" key={key}>
                    <input name={key} type="checkbox" defaultChecked={Boolean(courier.capabilities?.[key])} /> {label}
                  </label>
                ))}
              </div>
            </>
          )}
          <button disabled={saving || !snapshot.setupAvailable}>
            {saving ? "Saving..." : isPostex ? "Save PostEx API" : "Save courier connection"}
          </button>
        </form>
      )}
    </>
  );
}
