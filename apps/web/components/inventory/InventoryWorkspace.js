"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle, Bell, Boxes, Calculator, CircleDollarSign, ExternalLink, Loader2, Minus, Plus, Scissors, Search, Sparkles, Store, TrendingUp, WalletCards, X
} from "lucide-react";
import { apiFetch, extractApiError } from "../../lib/apiClient";
import { getCurrencySymbol } from "../../lib/formatCurrency";
import { normalizeOrderItems } from "../../lib/orderPrintTemplates";
import { isDeliveredOrder, isReturnedOrder } from "../orders/OrdersWorkspace";
import { HelpHint, VisualBars, VisualDonut } from "../shared/AdminSharedUi";
import MultiWarehouseWorkspace from "./MultiWarehouseWorkspace";
import VariantInventoryDrawer from "./VariantInventoryDrawer";

function postexRawTracking(payment) {
  return payment?.raw_response?.tracking?.dist || payment?.rawResponse?.tracking?.dist || {};
}

function postexRawPayment(payment) {
  return payment?.raw_response?.payment?.dist || payment?.rawResponse?.payment?.dist || {};
}

function firstPostexValue(source, keys, fallback = "") {
  for (const key of keys) {
    const value = source?.[key];
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return fallback;
}

function postexNumber(source, keys, fallback = 0) {
  const value = Number(firstPostexValue(source, keys, fallback));
  return Number.isFinite(value) ? value : Number(fallback || 0);
}

function postexSettlementAmounts(payment) {
  const tracking = postexRawTracking(payment);
  const invoice = Number(payment.invoice_payment_pkr || postexNumber(tracking, ["invoicePayment", "codAmount", "cod_amount", "amount"], 0));
  const shipping = postexNumber(tracking, ["shippingCharges", "shipping_charges", "deliveryCharges", "transactionFee"], Number(payment.transaction_fee_pkr || 0));
  const upfrontCharges = postexNumber(tracking, ["upfrontCharges", "upfront_charges", "upfrontCharge"], 0);
  const gst = postexNumber(tracking, ["gst", "gstAmount", "transactionTax"], Number(payment.transaction_tax_pkr || 0));
  const deduction4 = postexNumber(tracking, ["deduction", "deductionAmount", "deduction4", "transactionDeduction"], Math.round(invoice * 4) / 100);
  const returnFee = Number(payment.reversal_fee_pkr || 0) + Number(payment.reversal_tax_pkr || 0);
  const calculatedNet = Math.round((invoice - shipping - upfrontCharges - gst - deduction4 - returnFee) * 100) / 100;
  const rawNet = firstPostexValue(tracking, ["netAmount", "net_amount", "payableAmount"], "");
  const net = rawNet !== "" ? Number(rawNet) : calculatedNet;
  return { invoice, shipping, upfrontCharges, gst, deduction4, returnFee, net: Number.isFinite(net) ? net : calculatedNet };
}

function postexAllocationMap(items = []) {
  return items.reduce((map, item) => {
    const key = String(item.order_payment_id);
    map.set(key, Number(map.get(key) || 0) + Number(item.allocated_received_pkr || 0));
    return map;
  }, new Map());
}

function isVoidedPostexBatch(batch = {}) {
  return batch.status === "voided" || String(batch.notes || "").startsWith("[VOIDED]");
}

function postexCalculatedSummary(snapshot = {}) {
  const payments = Array.isArray(snapshot?.payments) ? snapshot.payments : [];
  const allocations = postexAllocationMap(Array.isArray(snapshot?.items) ? snapshot.items : []);
  const deliveredPayments = payments.filter((payment) => String(payment.courier_status || "").toLowerCase().includes("deliver"));
  const returnedPayments = payments.filter((payment) => String(payment.courier_status || "").toLowerCase().includes("return"));
  const deliveredAmounts = deliveredPayments.map(postexSettlementAmounts);
  const returnedAmounts = returnedPayments.map(postexSettlementAmounts);
  const sumAmounts = (items, key) => Math.round(items.reduce((sum, item) => sum + Number(item[key] || 0), 0) * 100) / 100;
  const deliveredPostexDeductionsPkr = Math.round(deliveredAmounts.reduce((sum, item) =>
    sum + Number(item.shipping || 0) + Number(item.upfrontCharges || 0) + Number(item.gst || 0) + Number(item.deduction4 || 0) + Number(item.returnFee || 0), 0) * 100) / 100;
  const returnedPostexLossPkr = Math.round(returnedAmounts.reduce((sum, item) =>
    sum + Number(item.shipping || 0) + Number(item.upfrontCharges || 0) + Number(item.gst || 0) + Number(item.deduction4 || 0) + Number(item.returnFee || 0) + Math.max(0, -Number(item.net || 0)), 0) * 100) / 100;
  const totalExpectedNetPkr = Math.round(deliveredAmounts.reduce((sum, item) => sum + Number(item.net || 0), 0) * 100) / 100;
  const outstandingPkr = Math.round(deliveredPayments.reduce((sum, payment) => {
    const net = Number(postexSettlementAmounts(payment).net || 0);
    return sum + Math.max(0, net - Number(allocations.get(String(payment.id)) || 0));
  }, 0) * 100) / 100;
  return {
    totalExpectedNetPkr,
    outstandingPkr,
    allocations,
    deliveredPostexDeductionsPkr,
    returnedPostexLossPkr,
    postexShippingPkr: sumAmounts(deliveredAmounts, "shipping") + sumAmounts(returnedAmounts, "shipping"),
    postexGstPkr: sumAmounts(deliveredAmounts, "gst") + sumAmounts(returnedAmounts, "gst"),
    postexDeduction4Pkr: sumAmounts(deliveredAmounts, "deduction4") + sumAmounts(returnedAmounts, "deduction4"),
    deliveredPostexGstPkr: sumAmounts(deliveredAmounts, "gst"),
    deliveredPostexDeduction4Pkr: sumAmounts(deliveredAmounts, "deduction4"),
  };
}
function ProductionBatchModal({ isOpen, onClose, onSubmit, products = [], saving }) {
  const [mode, setMode] = useState("single"); // "single" | "multi"
  const [productId, setProductId] = useState("");
  const [quantity, setQuantity] = useState(25);
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [note, setNote] = useState("");

  // New design fields if productId === "__new__"
  const [newSku, setNewSku] = useState("");
  const [newName, setNewName] = useState("");
  const [newPrice, setNewPrice] = useState("");
  const [newCategory, setNewCategory] = useState("Kurtis");
  const [newImage, setNewImage] = useState("");

  // Costs for single batch
  const [costs, setCosts] = useState({
    fabric: 0,
    stitching: 0,
    stitchingMaterial: 0,
    packaging: 0,
    travel: 0,
    other: 0,
  });

  // Multi-item batch state
  const emptyCosts = () => ({ fabric: 0, stitching: 0, stitchingMaterial: 0, packaging: 0, travel: 0, other: 0 });
  const newMultiItem = () => ({
    key: `batch-item-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    productId: "",
    quantity: 25,
    newProductName: "",
    newProductArticleNumber: "",
    newProductPrice: "",
    newProductCategory: "Kurtis",
    newProductImage: "",
    directCostBreakdown: emptyCosts(),
  });
  const [multiItems, setMultiItems] = useState(() => [newMultiItem()]);
  const [sharedCosts, setSharedCosts] = useState(emptyCosts());

  if (!isOpen) return null;

  const totalSingleCost = Object.values(costs).reduce((sum, v) => sum + Number(v || 0), 0);
  const singleQty = Math.max(1, Number(quantity || 1));
  const singleUnitCost = Math.round(totalSingleCost / singleQty);

  const totalMultiSharedCost = Object.values(sharedCosts).reduce((sum, v) => sum + Number(v || 0), 0);
  const totalMultiDirectCost = multiItems.reduce(
    (sum, item) => sum + Object.values(item.directCostBreakdown).reduce((s, v) => s + Number(v || 0), 0),
    0
  );
  const totalMultiCost = totalMultiSharedCost + totalMultiDirectCost;
  const totalMultiQty = multiItems.reduce((sum, item) => sum + Math.max(1, Number(item.quantity || 1)), 0);
  const multiAvgUnitCost = Math.round(totalMultiCost / Math.max(1, totalMultiQty));

  function updateCost(key, val) {
    setCosts((prev) => ({ ...prev, [key]: Math.max(0, Number(val || 0)) }));
  }

  function updateSharedCost(key, val) {
    setSharedCosts((prev) => ({ ...prev, [key]: Math.max(0, Number(val || 0)) }));
  }

  function updateMultiItem(key, patch) {
    setMultiItems((curr) => curr.map((it) => (it.key === key ? { ...it, ...patch } : it)));
  }

  function updateMultiItemCost(key, costKey, val) {
    setMultiItems((curr) =>
      curr.map((it) =>
        it.key === key
          ? { ...it, directCostBreakdown: { ...it.directCostBreakdown, [costKey]: Math.max(0, Number(val || 0)) } }
          : it
      )
    );
  }

  async function handleSubmit(e) {
    e.preventDefault();
    if (mode === "single") {
      if (!productId) {
        window.alert("Please select a product or choose to create a new design.");
        return;
      }
      if (productId === "__new__" && !newName.trim() && !newSku.trim()) {
        window.alert("Please provide at least a Product Name or Design Code / SKU.");
        return;
      }
      if (totalSingleCost <= 0) {
        window.alert("Please enter production costs for this batch.");
        return;
      }

      const payload = {
        productId,
        quantity: singleQty,
        date,
        note,
        costBreakdown: costs,
        ...(productId === "__new__"
          ? {
              newProductName: newName.trim(),
              newProductArticleNumber: newSku.trim(),
              newProductPrice: Math.max(0, Number(newPrice || 0)),
              newProductCategory: newCategory.trim() || "Kurtis",
              newProductImage: newImage.trim(),
            }
          : {}),
      };
      await onSubmit(payload);
    } else {
      if (totalMultiCost <= 0) {
        window.alert("Please enter production costs before saving the batch.");
        return;
      }
      for (const item of multiItems) {
        if (!item.productId) {
          window.alert("Please select a product for every design in this production run.");
          return;
        }
        if (item.productId === "__new__" && !item.newProductName.trim() && !item.newProductArticleNumber.trim()) {
          window.alert("Please provide a name or SKU for all new designs.");
          return;
        }
      }

      const payload = {
        items: multiItems.map(({ key, ...it }) => ({
          ...it,
          quantity: Math.max(1, Number(it.quantity || 1)),
          directCostBreakdown: it.directCostBreakdown,
        })),
        sharedCostBreakdown: sharedCosts,
        date,
        note,
      };
      await onSubmit(payload);
    }
  }

  return (
    <>
      <div className="adminOverlay" onClick={onClose} />
      <div className="inventoryDialog" style={{ maxWidth: "760px", maxHeight: "90vh", overflowY: "auto" }}>
        <DialogHead title="Create Production Batch" onClose={onClose} />
        <p className="trackingNumber" style={{ margin: "4px 0 16px", color: "#546e5f", fontSize: "13px" }}>
          Record finished production runs. Stock is automatically added to inventory, unit cost COGS is updated in the catalog, and linked expenses are logged in Finance Cashbook.
        </p>

        <div style={{ display: "flex", gap: "8px", marginBottom: "16px", background: "#f0f4f1", padding: "4px", borderRadius: "8px" }}>
          <button
            type="button"
            onClick={() => setMode("single")}
            style={{
              flex: 1,
              padding: "7px 12px",
              borderRadius: "6px",
              border: "none",
              fontSize: "13px",
              fontWeight: 700,
              cursor: "pointer",
              background: mode === "single" ? "#164e32" : "transparent",
              color: mode === "single" ? "#fff" : "#4a6353",
            }}
          >
            Single Design Batch
          </button>
          <button
            type="button"
            onClick={() => setMode("multi")}
            style={{
              flex: 1,
              padding: "7px 12px",
              borderRadius: "6px",
              border: "none",
              fontSize: "13px",
              fontWeight: 700,
              cursor: "pointer",
              background: mode === "multi" ? "#164e32" : "transparent",
              color: mode === "multi" ? "#fff" : "#4a6353",
            }}
          >
            Multi-Design Production Run
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          {mode === "single" ? (
            <>
              <label>
                Design / Product
                <select
                  name="productId"
                  required
                  value={productId}
                  onChange={(e) => setProductId(e.target.value)}
                  style={{ fontWeight: 600 }}
                >
                  <option value="">Select product from catalog...</option>
                  <option value="__new__">+ Create new product / design</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} {p.sku || p.articleNumber ? `(${p.sku || p.articleNumber})` : ""} · Current Stock: {p.stock || 0}
                    </option>
                  ))}
                </select>
              </label>

              {productId === "__new__" && (
                <section
                  className="adminCard"
                  style={{
                    padding: "16px",
                    margin: "12px 0",
                    background: "#f8fbf9",
                    border: "1.5px dashed #2d8a57",
                    borderRadius: "10px",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: "6px", marginBottom: "8px" }}>
                    <Sparkles size={16} color="#166534" />
                    <b style={{ fontSize: "13px", color: "#166534" }}>New Product &amp; Design Details</b>
                  </div>
                  <div className="formRow">
                    <label>
                      Design Code / SKU (e.g. BST-301)
                      <input
                        value={newSku}
                        onChange={(e) => setNewSku(e.target.value)}
                        placeholder="e.g. BST-301"
                      />
                      <small style={{ color: "#546e5f", fontSize: "11px", display: "block", marginTop: "2px" }}>
                        Entering an existing SKU updates its stock &amp; cost without creating duplicate products.
                      </small>
                    </label>
                    <label>
                      Product / Design Name
                      <input
                        value={newName}
                        onChange={(e) => setNewName(e.target.value)}
                        placeholder="e.g. Aqua Co-Ord Set"
                      />
                    </label>
                  </div>
                  <div className="formRow">
                    <label>
                      Selling Price (PKR)
                      <input
                        type="number"
                        min="0"
                        value={newPrice}
                        onChange={(e) => setNewPrice(e.target.value)}
                        placeholder="0"
                      />
                    </label>
                    <label>
                      Category
                      <input
                        value={newCategory}
                        onChange={(e) => setNewCategory(e.target.value)}
                        placeholder="Kurtis, Co-ord Sets, etc."
                      />
                    </label>
                  </div>
                  <label>
                    Image URL (Optional)
                    <input
                      value={newImage}
                      onChange={(e) => setNewImage(e.target.value)}
                      placeholder="https://... or Cloudinary link"
                    />
                  </label>
                </section>
              )}

              <div className="formRow">
                <label>
                  Finished Suits (Quantity)
                  <input
                    type="number"
                    min="1"
                    required
                    value={quantity}
                    onChange={(e) => setQuantity(Math.max(1, parseInt(e.target.value, 10) || 1))}
                    placeholder="25"
                  />
                </label>
                <label>
                  Production Date
                  <input
                    type="date"
                    required
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                  />
                </label>
              </div>

              <div style={{ marginTop: "16px", marginBottom: "8px" }}>
                <b style={{ fontSize: "13px", color: "#163022" }}>Production Costs for this Batch (PKR)</b>
                <p style={{ margin: "2px 0 0", fontSize: "12px", color: "#657e6f" }}>
                  All costs are summed into Total Batch Cost and divided by finished quantity to calculate unit cost COGS.
                </p>
              </div>

              <div className="formRow">
                <label>
                  Fabric Cost (PKR)
                  <input
                    type="number"
                    min="0"
                    value={costs.fabric || ""}
                    onChange={(e) => updateCost("fabric", e.target.value)}
                    placeholder="0"
                  />
                </label>
                <label>
                  Stitching / Tailoring (PKR)
                  <input
                    type="number"
                    min="0"
                    value={costs.stitching || ""}
                    onChange={(e) => updateCost("stitching", e.target.value)}
                    placeholder="0"
                  />
                </label>
              </div>

              <div className="formRow">
                <label>
                  Laces, Buttons &amp; Trims (PKR)
                  <input
                    type="number"
                    min="0"
                    value={costs.stitchingMaterial || ""}
                    onChange={(e) => updateCost("stitchingMaterial", e.target.value)}
                    placeholder="0"
                  />
                </label>
                <label>
                  Packaging &amp; Tags (PKR)
                  <input
                    type="number"
                    min="0"
                    value={costs.packaging || ""}
                    onChange={(e) => updateCost("packaging", e.target.value)}
                    placeholder="0"
                  />
                </label>
              </div>

              <div className="formRow">
                <label>
                  Travel &amp; Transport (PKR)
                  <input
                    type="number"
                    min="0"
                    value={costs.travel || ""}
                    onChange={(e) => updateCost("travel", e.target.value)}
                    placeholder="0"
                  />
                </label>
                <label>
                  Other Production Expenses (PKR)
                  <input
                    type="number"
                    min="0"
                    value={costs.other || ""}
                    onChange={(e) => updateCost("other", e.target.value)}
                    placeholder="0"
                  />
                </label>
              </div>

              <div
                style={{
                  padding: "14px 18px",
                  margin: "16px 0",
                  background: "linear-gradient(135deg, #133924, #1d5a39)",
                  color: "#fff",
                  borderRadius: "12px",
                  boxShadow: "0 4px 12px rgba(22, 78, 50, 0.15)",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
                  <span style={{ fontSize: "12.5px", opacity: 0.9 }}>Finished Suits Quantity:</span>
                  <b style={{ fontSize: "15px" }}>{singleQty.toLocaleString()} units</b>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
                  <span style={{ fontSize: "12.5px", opacity: 0.9 }}>Total Batch Investment:</span>
                  <b style={{ fontSize: "16px" }}>{getCurrencySymbol()}{totalSingleCost.toLocaleString()}</b>
                </div>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    borderTop: "1px solid rgba(255,255,255,0.2)",
                    paddingTop: "8px",
                    marginTop: "6px",
                  }}
                >
                  <span style={{ fontSize: "13.5px", fontWeight: 700 }}>Unit Cost per Suit (COGS):</span>
                  <b style={{ fontSize: "19px", color: "#aef3c7" }}>{getCurrencySymbol()}{singleUnitCost.toLocaleString()} / suit</b>
                </div>
              </div>

              <label>
                Batch Notes &amp; Workshop Reference
                <textarea
                  rows="2"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="e.g. Amina Stitching Unit, Summer Lawn Lot 1"
                />
              </label>
            </>
          ) : (
            <>
              <p className="trackingNumber" style={{ marginBottom: "14px", color: "#546e5f" }}>
                Add every design in this production run. Shared costs (such as transport or lot fabric) are divided across suits by quantity; direct costs remain with their selected design.
              </p>

              {multiItems.map((item, index) => {
                const itemDirectCost = Object.values(item.directCostBreakdown).reduce((s, v) => s + Number(v || 0), 0);
                const itemQty = Math.max(1, Number(item.quantity || 1));
                const itemSharedShare = totalMultiQty > 0 ? (totalMultiSharedCost * itemQty) / totalMultiQty : 0;
                const itemTotalCost = itemDirectCost + itemSharedShare;
                const itemUnitCost = Math.round(itemTotalCost / itemQty);

                return (
                  <section
                    key={item.key}
                    className="adminCard"
                    style={{
                      padding: "14px",
                      marginBottom: "14px",
                      background: "#fafcfb",
                      border: "1px solid #d8e5dc",
                      borderRadius: "10px",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "10px" }}>
                      <b style={{ fontSize: "13.5px", color: "#163022" }}>Design #{index + 1}</b>
                      {multiItems.length > 1 && (
                        <button
                          type="button"
                          className="removeProductButton"
                          onClick={() => setMultiItems((curr) => curr.filter((it) => it.key !== item.key))}
                          style={{ padding: "3px 8px", fontSize: "11px" }}
                        >
                          Remove design
                        </button>
                      )}
                    </div>

                    <label>
                      Design / Product
                      <select
                        required
                        value={item.productId}
                        onChange={(e) => updateMultiItem(item.key, { productId: e.target.value })}
                      >
                        <option value="">Select product...</option>
                        <option value="__new__">+ Create new product / design</option>
                        {products.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} {p.sku || p.articleNumber ? `(${p.sku || p.articleNumber})` : ""}
                          </option>
                        ))}
                      </select>
                    </label>

                    {item.productId === "__new__" && (
                      <div style={{ background: "#fff", padding: "10px", borderRadius: "8px", border: "1px solid #d4e2d7", margin: "8px 0" }}>
                        <div className="formRow">
                          <label>
                            Design Code / SKU
                            <input
                              value={item.newProductArticleNumber}
                              onChange={(e) => updateMultiItem(item.key, { newProductArticleNumber: e.target.value })}
                              placeholder="e.g. BST-302"
                            />
                          </label>
                          <label>
                            Product Name
                            <input
                              value={item.newProductName}
                              onChange={(e) => updateMultiItem(item.key, { newProductName: e.target.value })}
                              placeholder="e.g. Emerald Co-Ord"
                            />
                          </label>
                        </div>
                        <div className="formRow">
                          <label>
                            Selling Price
                            <input
                              type="number"
                              min="0"
                              value={item.newProductPrice}
                              onChange={(e) => updateMultiItem(item.key, { newProductPrice: e.target.value })}
                              placeholder="0"
                            />
                          </label>
                          <label>
                            Category
                            <input
                              value={item.newProductCategory}
                              onChange={(e) => updateMultiItem(item.key, { newProductCategory: e.target.value })}
                              placeholder="Kurtis"
                            />
                          </label>
                        </div>
                      </div>
                    )}

                    <div className="formRow">
                      <label>
                        Finished Suits for this Design
                        <input
                          type="number"
                          min="1"
                          required
                          value={item.quantity}
                          onChange={(e) => updateMultiItem(item.key, { quantity: Math.max(1, parseInt(e.target.value, 10) || 1) })}
                          placeholder="25"
                        />
                      </label>
                      <div style={{ display: "flex", flexDirection: "column", justifyContent: "center" }}>
                        <span style={{ fontSize: "11.5px", color: "#657e6f" }}>Est. Unit Cost (with shared):</span>
                        <b style={{ fontSize: "15px", color: "#166534" }}>{getCurrencySymbol()}{itemUnitCost.toLocaleString()} / suit</b>
                      </div>
                    </div>

                    <div style={{ fontSize: "12px", fontWeight: 600, color: "#163022", marginTop: "8px", marginBottom: "4px" }}>
                      Direct Costs for this Design (PKR)
                    </div>
                    <div className="formRow">
                      <label>
                        Fabric
                        <input
                          type="number"
                          min="0"
                          value={item.directCostBreakdown.fabric || ""}
                          onChange={(e) => updateMultiItemCost(item.key, "fabric", e.target.value)}
                          placeholder="0"
                        />
                      </label>
                      <label>
                        Stitching
                        <input
                          type="number"
                          min="0"
                          value={item.directCostBreakdown.stitching || ""}
                          onChange={(e) => updateMultiItemCost(item.key, "stitching", e.target.value)}
                          placeholder="0"
                        />
                      </label>
                    </div>
                    <div className="formRow">
                      <label>
                        Trims / Buttons
                        <input
                          type="number"
                          min="0"
                          value={item.directCostBreakdown.stitchingMaterial || ""}
                          onChange={(e) => updateMultiItemCost(item.key, "stitchingMaterial", e.target.value)}
                          placeholder="0"
                        />
                      </label>
                      <label>
                        Packaging
                        <input
                          type="number"
                          min="0"
                          value={item.directCostBreakdown.packaging || ""}
                          onChange={(e) => updateMultiItemCost(item.key, "packaging", e.target.value)}
                          placeholder="0"
                        />
                      </label>
                    </div>
                  </section>
                );
              })}

              <button
                type="button"
                onClick={() => setMultiItems((curr) => [...curr, newMultiItem()])}
                className="editProductButton"
                style={{ marginBottom: "16px", display: "inline-flex", alignItems: "center", gap: "6px" }}
              >
                <Plus size={14} /> Add another design to this run
              </button>

              <section
                className="adminCard"
                style={{
                  padding: "14px",
                  marginBottom: "16px",
                  background: "#fdf8ee",
                  border: "1px solid #ebd9b5",
                  borderRadius: "10px",
                }}
              >
                <div style={{ fontSize: "13px", fontWeight: 700, color: "#8a5814", marginBottom: "4px" }}>
                  Shared Costs for All Designs (PKR)
                </div>
                <p style={{ margin: "0 0 10px", fontSize: "11.5px", color: "#8a6d3b" }}>
                  These expenses are divided proportionally across every suit by quantity.
                </p>
                <div className="formRow">
                  <label>
                    Shared Fabric
                    <input
                      type="number"
                      min="0"
                      value={sharedCosts.fabric || ""}
                      onChange={(e) => updateSharedCost("fabric", e.target.value)}
                      placeholder="0"
                    />
                  </label>
                  <label>
                    Shared Stitching
                    <input
                      type="number"
                      min="0"
                      value={sharedCosts.stitching || ""}
                      onChange={(e) => updateSharedCost("stitching", e.target.value)}
                      placeholder="0"
                    />
                  </label>
                </div>
                <div className="formRow">
                  <label>
                    Shared Packaging
                    <input
                      type="number"
                      min="0"
                      value={sharedCosts.packaging || ""}
                      onChange={(e) => updateSharedCost("packaging", e.target.value)}
                      placeholder="0"
                    />
                  </label>
                  <label>
                    Shared Travel &amp; Transport
                    <input
                      type="number"
                      min="0"
                      value={sharedCosts.travel || ""}
                      onChange={(e) => updateSharedCost("travel", e.target.value)}
                      placeholder="0"
                    />
                  </label>
                </div>
              </section>

              <div
                style={{
                  padding: "14px 18px",
                  marginBottom: "16px",
                  background: "linear-gradient(135deg, #133924, #1d5a39)",
                  color: "#fff",
                  borderRadius: "12px",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
                  <span style={{ fontSize: "12.5px", opacity: 0.9 }}>Total Finished Suits ({multiItems.length} designs):</span>
                  <b style={{ fontSize: "15px" }}>{totalMultiQty.toLocaleString()} units</b>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
                  <span style={{ fontSize: "12.5px", opacity: 0.9 }}>Total Run Investment:</span>
                  <b style={{ fontSize: "16px" }}>{getCurrencySymbol()}{totalMultiCost.toLocaleString()}</b>
                </div>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    borderTop: "1px solid rgba(255,255,255,0.2)",
                    paddingTop: "8px",
                    marginTop: "6px",
                  }}
                >
                  <span style={{ fontSize: "13.5px", fontWeight: 700 }}>Weighted Avg Unit Cost:</span>
                  <b style={{ fontSize: "19px", color: "#aef3c7" }}>{getCurrencySymbol()}{multiAvgUnitCost.toLocaleString()} / suit</b>
                </div>
              </div>

              <div className="formRow">
                <label>
                  Production Date
                  <input
                    type="date"
                    required
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                  />
                </label>
                <label>
                  Batch Note
                  <input
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="e.g. Master run with Amina Tailors"
                  />
                </label>
              </div>
            </>
          )}

          <button
            type="submit"
            className="dialogSave"
            disabled={saving}
            style={{
              marginTop: "16px",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              gap: "8px",
              width: "100%",
              padding: "12px",
              fontSize: "14px",
              fontWeight: 700,
              background: "#164e32",
              color: "#fff",
              borderRadius: "8px",
              cursor: saving ? "not-allowed" : "pointer",
            }}
          >
            {saving ? (
              <>
                <Loader2 size={16} className="animate-spin" />
                <span>Saving batch, updating stock &amp; recording cost...</span>
              </>
            ) : (
              "Save Production Batch & Update Inventory"
            )}
          </button>
        </form>
      </div>
    </>
  );
}

export default function InventoryWorkspace({
  products = [],
  movements = [],
  orders = [],
  connected,
  currentAdminUser,
  manufacturingEnabled = false,
  onAdjust,
  onQuickUpdateProduct,
  onAddProduct,
  onEditProduct,
  onOpenCalculator,
  onNavigateToProducts,
  onNavigateToFinances,
  onCreateCustomInventory,
  onCreateProductionBatch,
  onRefreshCatalog,
  onOpenOrder,
  initialView,
}) {
  const inventoryMoney = (value) => `${getCurrencySymbol()}${Number(value || 0).toLocaleString()}`;

  const [tab, setTab] = useState(() => (initialView === "batches" ? "Batches" : initialView === "sources" ? "Sources" : "Stock"));
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogProductId, setDialogProductId] = useState("");
  const [productionOpen, setProductionOpen] = useState(false);
  const [productionSaving, setProductionSaving] = useState(false);
  const [variantDrawerProduct, setVariantDrawerProduct] = useState(null);

  const [productionBatches, setProductionBatches] = useState([]);
  const [productionBatchesLoading, setProductionBatchesLoading] = useState(true);
  const [voidingBatchId, setVoidingBatchId] = useState("");
  const [voidBatch, setVoidBatch] = useState(null);
  const [voidConfirmation, setVoidConfirmation] = useState("");
  const [batchCostBatch, setBatchCostBatch] = useState(null);
  const [batchCostSaving, setBatchCostSaving] = useState(false);

  const [inventoryView, setInventoryView] = useState(() => (initialView === "low-stock" ? "Low stock" : initialView === "missing-cost" ? "Missing cost" : "All"));
  const [inventorySearch, setInventorySearch] = useState("");
  const [sortBy, setSortBy] = useState("newest");
  const [localHistory, setLocalHistory] = useState([]);
  const [sourceSearch, setSourceSearch] = useState("");
  const [resourcesSaving, setResourcesSaving] = useState(false);

  const [profitProjectionView, setProfitProjectionView] = useState("product");
  const [expectedItemsPerOrder, setExpectedItemsPerOrder] = useState("");
  const [projectionTransactions, setProjectionTransactions] = useState([]);
  const [projectionPostex, setProjectionPostex] = useState({ setupAvailable: false, payments: [], batches: [], items: [], summary: {} });
  const [projectionFinanceLoaded, setProjectionFinanceLoaded] = useState(false);
  const [projectionFinanceAvailable, setProjectionFinanceAvailable] = useState(false);

  const [inventorySources, setInventorySources] = useState([]);
  const [materials, setMaterials] = useState([]);

  useEffect(() => {
    if (initialView === "returns-inspection") {
      const timer = window.setTimeout(() => document.getElementById("returned-order-inspection")?.scrollIntoView({ behavior: "smooth", block: "start" }), 120);
      return () => window.clearTimeout(timer);
    }
  }, [initialView]);

  async function handleCreateBatch(batchPayload) {
    setProductionSaving(true);
    try {
      await onCreateProductionBatch(batchPayload);
      await loadProductionBatches();
      setProductionOpen(false);
    } catch (error) {
      window.alert(error.message || "Unable to save production batch.");
    } finally {
      setProductionSaving(false);
    }
  }

  async function loadProductionBatches() {
    setProductionBatchesLoading(true);
    try {
      const response = await apiFetch("/api/v1/inventory/production-batches", { cache: "no-store" });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(extractApiError(result, "Unable to load production batches."));
      setProductionBatches(result.batches || []);
    } catch {
      setProductionBatches([]);
    } finally {
      setProductionBatchesLoading(false);
    }
  }

  function requestVoidBatch(batch) {
    setVoidBatch(batch);
    setVoidConfirmation("");
  }

  function closeVoidBatch() {
    if (voidingBatchId) return;
    setVoidBatch(null);
    setVoidConfirmation("");
  }

  async function voidProductionBatch(event) {
    if (event?.id) {
      const roleSlug = String(currentAdminUser?.roleSlug || currentAdminUser?.role || "").trim().toLowerCase();
      if (roleSlug !== "owner" && roleSlug !== "super_admin") {
        window.alert("Only an Owner can void a production batch.");
        return;
      }
      requestVoidBatch(event);
      return;
    }
    if (event?.preventDefault) event.preventDefault();
    const batch = voidBatch;
    if (!batch || voidConfirmation.trim() !== `VOID ${batch.id}`) return;
    setVoidingBatchId(batch.id);
    try {
      const response = await apiFetch("/api/v1/inventory/production-batches", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "void", batchId: batch.id, confirmation: voidConfirmation.trim() }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(extractApiError(result, "Unable to void production batch."));
      setProductionBatches(result.batches || []);
      setVoidBatch(null);
      setVoidConfirmation("");
      if (typeof onRefreshCatalog === "function") await onRefreshCatalog();
      window.alert("Production batch voided. Its Finance production expense has been removed.");
    } catch (error) {
      window.alert(error.message || "Unable to void production batch.");
    } finally {
      setVoidingBatchId("");
    }
  }

  async function addProductionBatchCost(event) {
    event.preventDefault();
    if (!batchCostBatch) return;
    const form = new FormData(event.currentTarget);
    const amount = Number(form.get("amount") || 0);
    if (!amount) return;
    setBatchCostSaving(true);
    try {
      const response = await apiFetch("/api/v1/inventory/production-batches", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "add_cost",
          batchId: batchCostBatch.id,
          entryId: `batch-cost-${Date.now()}`,
          costKey: form.get("costKey"),
          amount,
          date: form.get("date"),
          counterparty: form.get("counterparty"),
          reference: form.get("reference"),
          note: form.get("note"),
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(extractApiError(result, "Unable to add production cost."));
      setProductionBatches(result.batches || []);
      setBatchCostBatch(null);
      if (typeof onRefreshCatalog === "function") await onRefreshCatalog();
    } catch (error) {
      window.alert(error.message || "Unable to add production cost.");
    } finally {
      setBatchCostSaving(false);
    }
  }

  useEffect(() => {
    loadProductionBatches();
  }, []);

  useEffect(() => {
    let active = true;
    apiFetch("/api/v1/inventory/projection", { cache: "no-store" })
      .then((response) => response.json().then((result) => ({ ok: response.ok, result })))
      .then(({ ok, result }) => {
        if (!ok) throw new Error(extractApiError(result, "Unable to load finance assumptions."));
        if (active) {
          setProjectionTransactions(result.transactions || []);
          setProjectionPostex(result.postex || { setupAvailable: false, payments: [], batches: [], items: [], summary: {} });
          setProjectionFinanceAvailable(true);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setProjectionFinanceLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  async function saveInventoryResources(nextSources, nextMaterials) {
    setInventorySources(nextSources);
    setMaterials(nextMaterials);
    setResourcesSaving(true);
    try {
      const response = await apiFetch("/api/v1/inventory/resources", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sources: nextSources, materials: nextMaterials }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(extractApiError(result, "Unable to save sources and materials."));
      setInventorySources(result.sources || nextSources);
      setMaterials(result.materials || nextMaterials);
      localStorage.removeItem("commerceos-inventory-sources");
    } catch (error) {
      window.alert(error.message || "Unable to save sources and materials.");
    } finally {
      setResourcesSaving(false);
    }
  }

  useEffect(() => {
    let active = true;
    const localFallback = (() => {
      try {
        return JSON.parse(localStorage.getItem("commerceos-inventory-sources") || "{}");
      } catch {
        return {};
      }
    })();
    apiFetch("/api/v1/inventory/resources", { cache: "no-store" })
      .then((response) => response.json().then((result) => ({ ok: response.ok, result })))
      .then(({ ok, result }) => {
        if (!ok) throw new Error(extractApiError(result, "Unable to load sources and materials."));
        const remoteSources = result.sources || [];
        const remoteMaterials = result.materials || [];
        const fallbackSources = Array.isArray(localFallback.sources) ? localFallback.sources : [];
        const fallbackMaterials = Array.isArray(localFallback.materials) ? localFallback.materials : [];
        if (!active) return;
        if (remoteSources.length || remoteMaterials.length) {
          setInventorySources(remoteSources);
          setMaterials(remoteMaterials);
          localStorage.removeItem("commerceos-inventory-sources");
        } else {
          saveInventoryResources(
            fallbackSources.length ? fallbackSources : inventorySources,
            fallbackMaterials.length ? fallbackMaterials : materials
          );
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const history = useMemo(() => {
    const remoteHistory = (movements || []).map((entry) => {
      const product = products.find((item) => String(item.id) === String(entry.product_id));
      return {
        id: entry.id,
        product: product?.name || entry.product_id,
        change: Number(entry.quantity_change || 0),
        reason: entry.reason || "Stock count correction",
        date: entry.created_at ? new Date(entry.created_at).toLocaleString("en-PK") : "",
        user: "Admin",
      };
    });
    return [...localHistory, ...remoteHistory];
  }, [localHistory, movements, products]);

  // Aggregate metrics
  const total = products.reduce((sum, p) => sum + Number(p.stock || 0), 0);
  const out = products.filter((p) => Number(p.stock || 0) === 0).length;
  const low = products.filter((p) => {
    const stock = Number(p.stock || 0);
    return stock > 0 && stock <= Number(p.lowStockThreshold || 5);
  }).length;
  const inStockCount = products.filter((p) => Number(p.stock || 0) > Number(p.lowStockThreshold || 5)).length;
  const missingCostCount = products.filter((p) => !p.costTotalPkr || Number(p.costTotalPkr) <= 0).length;

  const value = products.reduce((sum, p) => sum + Number(p.price || 0) * Number(p.stock || 0), 0);
  const stockCostValue = products.reduce((sum, p) => sum + Number(p.costTotalPkr || 0) * Number(p.stock || 0), 0);
  const stockGrossProfit = value - stockCostValue;
  const stockMarginPct = value > 0 ? Math.round((stockGrossProfit / value) * 100) : 0;
  const stockSalesTax = Math.round(value * 0.05);
  const potentialStockProfit = value - stockCostValue - stockSalesTax;

  const historicalOrders = connected ? orders || [] : [];
  const deliveredHistoricalOrders = historicalOrders.filter(isDeliveredOrder);
  const returnedHistoricalOrders = historicalOrders.filter(isReturnedOrder);
  const historicalSoldUnits = deliveredHistoricalOrders.reduce(
    (sum, order) => sum + normalizeOrderItems(order.raw || order).reduce((t, i) => t + Number(i.quantity || 0), 0),
    0
  );
  const cogsSold = deliveredHistoricalOrders.reduce(
    (sum, order) =>
      sum +
      normalizeOrderItems(order.raw || order).reduce((itemsTotal, item) => {
        const product = products.find((entry) => String(entry.id) === String(item.productId));
        return itemsTotal + Number(item.quantity || 0) * Number(product?.costTotalPkr || 0);
      }, 0),
    0
  );

  const stockPurchaseCash = projectionTransactions
    .filter(
      (entry) =>
        entry.type === "business_expense" &&
        (entry.productionBatchId ||
          entry.category === "Inventory production" ||
          String(entry.title || "").startsWith("Production batch "))
    )
    .reduce((sum, entry) => sum + Number(entry.amount || 0), 0);

  const restockCashRequired = products.reduce((sum, product) => {
    const target = Math.max(Number(product.lowStockThreshold || 5) * 2, 10);
    return sum + Math.max(0, target - Number(product.stock || 0)) * Number(product.costTotalPkr || 0);
  }, 0);

  const inventoryStockVisual = [
    { label: "Healthy", value: inStockCount, color: "#2447c5" },
    { label: "Low stock", value: low, color: "#d08a18" },
    { label: "Out of stock", value: out, color: "#b73543" },
  ].filter((item) => item.value > 0);

  const inventoryValueVisual = [
    { label: "Stock cost value", value: stockCostValue, color: "#2447c5" },
    { label: "COGS sold", value: cogsSold, color: "#4777a8" },
    { label: "Stock purchase cash", value: stockPurchaseCash, color: "#c78b2b" },
    { label: "Restock cash required", value: restockCashRequired, color: "#b73543" },
  ].filter((item) => item.value > 0);

  // Sold count map for fast lookup
  const soldByProductId = useMemo(() => {
    const map = new Map();
    for (const order of deliveredHistoricalOrders) {
      for (const item of normalizeOrderItems(order.raw || order)) {
        const pid = String(item.productId || "");
        if (pid) map.set(pid, (map.get(pid) || 0) + Number(item.quantity || 0));
      }
    }
    return map;
  }, [deliveredHistoricalOrders]);

  const skuProfitRows = products
    .map((product) => {
      const soldItems = deliveredHistoricalOrders
        .flatMap((order) => normalizeOrderItems(order.raw || order))
        .filter((item) => String(item.productId) === String(product.id));
      const unitsSold = soldItems.reduce((sum, item) => sum + Number(item.quantity || 0), 0);
      const sales = soldItems.reduce(
        (sum, item) => sum + Number(item.quantity || 0) * Number(item.price || product.price || 0),
        0
      );
      const cost = unitsSold * Number(product.costTotalPkr || 0);
      const margin = sales ? Math.round(((sales - cost - Math.round(sales * 0.05)) / sales) * 100) : 0;
      return { product, unitsSold, sales, cost, margin };
    })
    .filter((row) => row.unitsSold > 0)
    .sort((a, b) => b.sales - a.sales);

  const stockAgeRows = products
    .map((product) => {
      const receipts = (movements || [])
        .filter(
          (m) =>
            String(m.product_id) === String(product.id) &&
            Number(m.quantity_change || 0) > 0 &&
            m.created_at
        )
        .map((m) => new Date(m.created_at))
        .filter((date) => !Number.isNaN(date.getTime()));
      const oldestReceipt = receipts.length ? new Date(Math.min(...receipts.map((d) => d.getTime()))) : null;
      const days = oldestReceipt ? Math.max(0, Math.floor((Date.now() - oldestReceipt.getTime()) / 86400000)) : null;
      return { product, days };
    })
    .filter((row) => Number(row.product.stock || 0) > 0);

  const stockAgeCounts = {
    fresh: stockAgeRows.filter((row) => row.days !== null && row.days <= 30).length,
    normal: stockAgeRows.filter((row) => row.days > 30 && row.days <= 60).length,
    slow: stockAgeRows.filter((row) => row.days > 60 && row.days <= 90).length,
    dead: stockAgeRows.filter((row) => row.days > 90).length,
    legacy: stockAgeRows.filter((row) => row.days === null).length,
  };

  const historicalItemsPerOrder = deliveredHistoricalOrders.length ? historicalSoldUnits / deliveredHistoricalOrders.length : 1;
  const projectionItemsPerOrder = Math.max(1, Number(expectedItemsPerOrder || historicalItemsPerOrder || 1));
  const projectedOrderCount = total ? Math.ceil(total / projectionItemsPerOrder) : 0;
  const historicalFulfilledOrderCount = deliveredHistoricalOrders.length + returnedHistoricalOrders.length;
  const returnRate = historicalFulfilledOrderCount ? returnedHistoricalOrders.length / historicalFulfilledOrderCount : 0;
  const projectionPostexSummary = postexCalculatedSummary(projectionPostex || {});
  const historicalReturnCourierLoss = Math.round(Number(projectionPostexSummary.returnedPostexLossPkr || 0));
  const estimatedReturnLossPerReturn = returnedHistoricalOrders.length && historicalReturnCourierLoss
    ? Math.round(historicalReturnCourierLoss / returnedHistoricalOrders.length)
    : 200;
  const projectedReturnCourierLoss = Math.round(projectedOrderCount * returnRate * estimatedReturnLossPerReturn);
  const marketingSpend = projectionTransactions
    .filter((entry) => entry.type === "business_expense" && String(entry.category || "").toLowerCase() === "marketing")
    .reduce((sum, entry) => sum + Number(entry.amount || 0), 0);
  const projectedMarketingCost = historicalSoldUnits ? Math.round((marketingSpend / historicalSoldUnits) * total) : 0;
  const allCostsProjectedProfit = potentialStockProfit - projectedReturnCourierLoss - projectedMarketingCost;

  const materialValue = materials.reduce((sum, item) => sum + Number(item.quantity || 0) * Number(item.unitCost || 0), 0);
  const lowMaterialCount = materials.filter((item) => Number(item.quantity || 0) <= Number(item.reorderAt || 0)).length;
  const activeBatchesCount = productionBatches.filter((b) => b.status !== "voided").length;

  // Filtered & sorted products
  const visibleInventoryRows = useMemo(() => {
    let result = products.filter((product) => {
      const stock = Number(product.stock || 0);
      const threshold = Number(product.lowStockThreshold || 5);
      const query = inventorySearch.toLowerCase();
      const matchesSearch =
        !query ||
        String(product.name || "").toLowerCase().includes(query) ||
        String(product.sku || product.articleNumber || "").toLowerCase().includes(query) ||
        String(product.category || "").toLowerCase().includes(query);

      const matchesView =
        inventoryView === "All" ||
        (inventoryView === "In stock" && stock > threshold) ||
        (inventoryView === "Low stock" && stock > 0 && stock <= threshold) ||
        (inventoryView === "Out of stock" && stock === 0) ||
        (inventoryView === "Missing cost" && (!product.costTotalPkr || Number(product.costTotalPkr) <= 0));

      return matchesSearch && matchesView;
    });

    result.sort((a, b) => {
      if (sortBy === "stock-asc") return Number(a.stock || 0) - Number(b.stock || 0);
      if (sortBy === "stock-desc") return Number(b.stock || 0) - Number(a.stock || 0);
      if (sortBy === "price-desc") return Number(b.price || 0) - Number(a.price || 0);
      if (sortBy === "value-desc") {
        return Number(b.price || 0) * Number(b.stock || 0) - Number(a.price || 0) * Number(a.stock || 0);
      }
      if (sortBy === "cost-desc") return Number(b.costTotalPkr || 0) - Number(a.costTotalPkr || 0);
      if (sortBy === "margin-desc") {
        const ma = a.price ? (Number(a.price) - Number(a.costTotalPkr || 0)) / Number(a.price) : 0;
        const mb = b.price ? (Number(b.price) - Number(b.costTotalPkr || 0)) / Number(b.price) : 0;
        return mb - ma;
      }
      return 0; // "newest" / default order preserved
    });

    return result;
  }, [products, inventorySearch, inventoryView, sortBy]);

  const filteredSources = inventorySources.filter((source) => {
    const query = sourceSearch.toLowerCase();
    return [source.name, source.type, source.contact, source.location, source.notes]
      .some((val) => String(val || "").toLowerCase().includes(query));
  });

  const filteredMaterials = materials.filter((item) => {
    const source = inventorySources.find((entry) => entry.id === item.sourceId);
    const query = sourceSearch.toLowerCase();
    return [item.item, item.category, item.unit, item.notes, source?.name]
      .some((val) => String(val || "").toLowerCase().includes(query));
  });

  function inventoryStatus(product) {
    const stock = Number(product.stock || 0);
    if (stock === 0) return { label: "Out of stock", className: "cancelled" };
    if (stock <= Number(product.lowStockThreshold || 5)) return { label: "Low stock", className: "processing" };
    return { label: "In stock", className: "delivered" };
  }

  function openAdjust(productId = "") {
    setDialogProductId(productId || products[0]?.id || "");
    setDialogOpen(true);
  }

  async function quickAdjustRowStock(productId, delta) {
    const prod = products.find((p) => String(p.id) === String(productId));
    if (!prod) return;
    const current = Number(prod.stock || 0);
    const next = current + delta;
    if (next < 0) return;
    try {
      await onAdjust(productId, delta, delta > 0 ? "Quick restock (+1)" : "Quick deduction (-1)");
    } catch (err) {
      window.alert(err.message || "Unable to adjust stock.");
    }
  }

  function addInventorySource(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const name = String(data.get("name") || "").trim();
    if (!name) return;
    const nextSources = [
      {
        id: `source-${Date.now()}`,
        name,
        type: data.get("type") || "Material supplier",
        contact: data.get("contact") || "",
        location: data.get("location") || "",
        notes: data.get("notes") || "",
        status: data.get("status") || "Active",
      },
      ...inventorySources,
    ];
    saveInventoryResources(nextSources, materials);
    event.currentTarget.reset();
  }

  function addMaterial(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const item = String(data.get("item") || "").trim();
    if (!item) return;
    const nextMaterials = [
      {
        id: `material-${Date.now()}`,
        item,
        category: data.get("category") || "Other material",
        sourceId: data.get("sourceId") || inventorySources[0]?.id || "",
        quantity: Number(data.get("quantity") || 0),
        unit: data.get("unit") || "pcs",
        unitCost: Number(data.get("unitCost") || 0),
        reorderAt: Number(data.get("reorderAt") || 0),
        notes: data.get("notes") || "",
        status: "Tracked",
      },
      ...materials,
    ];
    saveInventoryResources(inventorySources, nextMaterials);
    event.currentTarget.reset();
  }

  function updateMaterialQuantity(materialId, change) {
    const nextMaterials = materials.map((item) =>
      item.id === materialId
        ? { ...item, quantity: Math.max(0, Number(item.quantity || 0) + change) }
        : item
    );
    saveInventoryResources(inventorySources, nextMaterials);
  }

  return (
    <div className="inventorySystem">
      {/* Title & Primary Toolbar */}
      <div className="adminTitle">
        <div>
          <p>OPERATIONS &amp; LOGISTICS</p>
          <h1>Inventory Operations</h1>
          <span>Unified stock control, production runs, raw materials, and cross-channel inventory health.</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
          <button type="button" onClick={() => openAdjust()} style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
            <Plus size={15} /> Adjust stock
          </button>
          {manufacturingEnabled && (
            <button type="button" onClick={() => setProductionOpen(true)} style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
              <Scissors size={15} /> Production batch
            </button>
          )}
          <button
            type="button"
            onClick={onAddProduct}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              background: "#164e32",
              color: "#fff",
              fontWeight: 700,
            }}
          >
            <Plus size={15} /> Add product
          </button>
          {manufacturingEnabled && (
            <button
              type="button"
              onClick={() => onOpenCalculator?.()}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "6px",
                background: "#fff",
                border: "1px solid #c9d8ce",
                color: "#164e32",
                fontWeight: 600,
              }}
              title="Open Article Price Calculator"
            >
              <Calculator size={15} /> Price Calculator
            </button>
          )}
        </div>
      </div>

      {/* Executive KPI Strip */}
      <div className="miniMetricGrid" style={{ gridTemplateColumns: manufacturingEnabled ? "repeat(5, 1fr)" : "repeat(4, 1fr)" }}>
        <article>
          <Boxes />
          <span>
            <b>{total.toLocaleString()}</b>Available stock units
          </span>
        </article>
        <article>
          <WalletCards />
          <span>
            <b>{inventoryMoney(stockCostValue)}</b>Inventory cost (COGS)
          </span>
        </article>
        <article>
          <CircleDollarSign />
          <span>
            <b>{inventoryMoney(value)}</b>Retail value ({stockMarginPct}% margin)
          </span>
        </article>
        <article className={out + low > 0 ? "alertMetric" : ""}>
          <TrendingUp />
          <span>
            <b>{out + low}</b>{out > 0 ? `${out} Out / ${low} Low` : "Low stock"}
          </span>
        </article>
        {manufacturingEnabled && (
          <article>
            <Store />
            <span>
              <b>{activeBatchesCount}</b>Batches · {inventoryMoney(materialValue)} trims
            </span>
          </article>
        )}
      </div>

      {/* Actionable Alerts */}
      {out + low > 0 && (
        <div className="inventoryAlert">
          <Bell />
          <div>
            <b>{out + low} product{out + low === 1 ? " needs" : "s need"} attention</b>
            <span>
              {out > 0 ? `${out} product${out === 1 ? " is" : "s are"} out of stock and cannot be ordered. ` : ""}
              {low > 0 ? `${low} product${low === 1 ? " is" : "s are"} below low-stock alert threshold.` : ""}
            </span>
          </div>
          <div style={{ display: "flex", gap: "6px" }}>
            {out > 0 && (
              <button type="button" onClick={() => { setTab("Stock"); setInventoryView("Out of stock"); }}>
                Out of stock ({out})
              </button>
            )}
            {low > 0 && (
              <button type="button" onClick={() => { setTab("Stock"); setInventoryView("Low stock"); }}>
                Low stock ({low})
              </button>
            )}
            <button type="button" onClick={() => { setTab("Stock"); setInventoryView("All"); }}>
              View all
            </button>
          </div>
        </div>
      )}

      {missingCostCount > 0 && (
        <div className="inventoryAlert" style={{ background: "#fef8f0", borderColor: "#f6cf97" }}>
          <AlertCircle color="#d08a18" />
          <div>
            <b style={{ color: "#9a6108" }}>{missingCostCount} product{missingCostCount === 1 ? "" : "s"} missing unit cost (COGS)</b>
            <span>
              Accurate gross margins, inventory valuation, and net profit calculations require a unit cost for every product.
            </span>
          </div>
          <div style={{ display: "flex", gap: "6px" }}>
            <button
              type="button"
              onClick={() => { setTab("Stock"); setInventoryView("Missing cost"); }}
              style={{ background: "#9a6108", color: "#fff" }}
            >
              Filter missing cost ({missingCostCount})
            </button>
            <button
              type="button"
              onClick={() => onOpenCalculator?.()}
              style={{ background: "#fff", color: "#9a6108", border: "1px solid #f6cf97" }}
            >
              Open Calculator
            </button>
          </div>
        </div>
      )}

      {returnedHistoricalOrders.length > 0 && (
        <section id="returned-order-inspection" className="adminCard managementCard inventoryLedger">
          <div className="inventoryListHead">
            <div>
              <h2>Returned-order inspection queue</h2>
              <span>Inspect the physical parcel, then confirm stock restoration from its order workflow.</span>
            </div>
            <b>{returnedHistoricalOrders.length} pending inspection</b>
          </div>
          <div className="adminTableWrap">
            <table className="adminTable">
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Customer</th>
                  <th>Items</th>
                  <th>Finance impact</th>
                  <th>Required action</th>
                </tr>
              </thead>
              <tbody>
                {returnedHistoricalOrders.slice(0, 10).map((order) => (
                  <tr key={order.id}>
                    <td><b>{order.id}</b></td>
                    <td>{order.customer || "—"}</td>
                    <td>{normalizeOrderItems(order.raw || order).map((item) => `${item.name} × ${item.quantity}`).join(", ")}</td>
                    <td className="expenseAmount">Actual PostEx loss</td>
                    <td>
                      <button type="button" onClick={() => onOpenOrder?.(order)}>
                        Inspect &amp; restore stock
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="trackingNumber">
            Finance deducts the actual PostEx return, shipping, GST and tax loss from synced CPR/payment data. After inspection, select <b>Return received</b> and confirm stock restoration once; the system records a movement and prevents duplicate restores.
          </p>
        </section>
      )}

      {lowMaterialCount > 0 && (
        <div className="inventoryAlert materialAlert">
          <Bell />
          <div>
            <b>{lowMaterialCount} material item{lowMaterialCount === 1 ? "" : "s"} need reorder review</b>
            <span>Buttons, laces, trims and packaging materials are tracked separately from finished product stock.</span>
          </div>
          <button type="button" onClick={() => setTab("Sources")}>
            Review materials
          </button>
        </div>
      )}

      {/* Main Sub-Tabs */}
      <div className="inventoryTabs" style={{ marginTop: "20px", marginBottom: "16px" }}>
        {[
          { id: "Stock", label: `Stock Levels (${products.length})` },
          { id: "Warehouses", label: "Warehouses" },
          { id: "Transfers", label: "Stock Transfers" },
          { id: "PurchaseOrders", label: "Purchase Orders" },
          { id: "Movements", label: "Movements Ledger" },
          ...(manufacturingEnabled ? [{ id: "Batches", label: `Production Batches (${activeBatchesCount})` }] : []),
          { id: "Sources", label: "Sources & Materials" },
          { id: "Analytics", label: "Stock Analytics" },
          { id: "History", label: "Adjustment History" },
        ].map((item) => (
          <button
            key={item.id}
            type="button"
            className={tab === item.id ? "active" : ""}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === "Warehouses" && (
        <MultiWarehouseWorkspace view="locations" products={products} onInventoryChanged={onRefreshCatalog} />
      )}
      {tab === "Transfers" && (
        <MultiWarehouseWorkspace view="transfers" products={products} onInventoryChanged={onRefreshCatalog} />
      )}
      {tab === "PurchaseOrders" && (
        <MultiWarehouseWorkspace view="purchase-orders" products={products} onInventoryChanged={onRefreshCatalog} />
      )}
      {tab === "Movements" && (
        <MultiWarehouseWorkspace view="movements" products={products} onInventoryChanged={onRefreshCatalog} />
      )}

      {/* TAB 1: STOCK LEVELS */}
      {tab === "Stock" && (
        <section className="adminCard managementCard inventoryLedger">
          {/* Sub-filter tabs */}
          <div className="inventoryViewBar">
            {[
              { id: "All", label: `All (${products.length})` },
              { id: "In stock", label: `In stock (${inStockCount})` },
              { id: "Low stock", label: `Low stock (${low})` },
              { id: "Out of stock", label: `Out of stock (${out})` },
              { id: "Missing cost", label: `Missing cost (${missingCostCount})` },
            ].map((v) => (
              <button
                type="button"
                key={v.id}
                className={inventoryView === v.id ? "active" : ""}
                onClick={() => setInventoryView(v.id)}
              >
                {v.label}
              </button>
            ))}
          </div>

          {/* Search, Sort, and Action Bar */}
          <div className="inventoryControlBar simpleInventoryControls" style={{ display: "flex", gap: "10px", flexWrap: "wrap", alignItems: "center" }}>
            <div className="inlineSearch" style={{ flex: "1 1 240px" }}>
              <Search />
              <input
                value={inventorySearch}
                onChange={(e) => setInventorySearch(e.target.value)}
                placeholder="Search products by title, SKU, or category..."
              />
            </div>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              style={{
                padding: "8px 12px",
                borderRadius: "8px",
                border: "1px solid #d1d6e2",
                fontSize: "12.5px",
                fontWeight: 600,
                color: "#163022",
                background: "#fff",
              }}
            >
              <option value="newest">Sort: Default catalog order</option>
              <option value="stock-asc">Sort: Stock Low to High (Attention)</option>
              <option value="stock-desc">Sort: Stock High to Low</option>
              <option value="value-desc">Sort: Highest Retail Value</option>
              <option value="cost-desc">Sort: Highest Unit Cost</option>
              <option value="margin-desc">Sort: Highest Margin %</option>
            </select>

            <button type="button" onClick={() => openAdjust()}>
              <Plus size={14} /> Adjust stock
            </button>
            <button type="button" onClick={() => setProductionOpen(true)}>
              <Scissors size={14} /> Production batch
            </button>
            <button type="button" onClick={onAddProduct} style={{ background: "#164e32", color: "#fff" }}>
              <Plus size={14} /> New product
            </button>
          </div>

          {/* Shopify-Standard Inventory Table */}
          <div className="adminTableWrap">
            <table className="adminTable inventoryTable simpleInventoryTable">
              <thead>
                <tr>
                  <th>Product</th>
                  <th>SKU</th>
                  <th style={{ minWidth: "135px" }}>Available</th>
                  <th>Threshold</th>
                  <th>Sold</th>
                  <th>Unit Cost (COGS)</th>
                  <th>Retail Price &amp; Value</th>
                  <th>Gross Margin</th>
                  <th>Status</th>
                  <th style={{ textAlign: "right" }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {visibleInventoryRows.map((product) => {
                  const status = inventoryStatus(product);
                  const st = Number(product.stock || 0);
                  const th = Number(product.lowStockThreshold || 5);
                  const price = Number(product.price || 0);
                  const cost = Number(product.costTotalPkr || 0);
                  const totalVal = price * st;
                  const sold = soldByProductId.get(String(product.id)) || 0;
                  const marginPct = price > 0 && cost > 0 ? Math.round(((price - cost) / price) * 100) : null;
                  const hasVariants = (product.sizes && product.sizes.length > 0) || (product.colors && product.colors.length > 0);

                  return (
                    <tr key={product.id}>
                      {/* Product details */}
                      <td>
                        <div className="tableProduct">
                          <span style={{ backgroundImage: `url(${product.image || "/brand-mark.svg"})` }} />
                          <div>
                            <b style={{ color: "#163022" }}>{product.name}</b>
                            <div style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "11px", color: "#657e6f", marginTop: "2px" }}>
                              <span>{product.category || "Apparel"}</span>
                              <a
                                href={`/product/${product.id}`}
                                target="_blank"
                                rel="noreferrer"
                                title="View live on store"
                                style={{ color: "#166534", display: "inline-flex", alignItems: "center" }}
                              >
                                <ExternalLink size={11} />
                              </a>
                            </div>
                          </div>
                        </div>
                      </td>

                      {/* SKU */}
                      <td>
                        <small style={{ fontFamily: "monospace", color: "#476352", fontSize: "12px", fontWeight: 600 }}>
                          {product.sku || product.articleNumber || `BST-${String(product.id).padStart(4, "0")}`}
                        </small>
                      </td>

                      {/* Available with instant quick -1/+1 buttons */}
                      <td>
                        <div style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                          <button
                            type="button"
                            onClick={() => quickAdjustRowStock(product.id, -1)}
                            disabled={st <= 0}
                            style={{
                              width: "22px",
                              height: "22px",
                              borderRadius: "4px",
                              border: "1px solid #c9d8ce",
                              background: "#fff",
                              color: "#163022",
                              fontSize: "13px",
                              fontWeight: 700,
                              cursor: st <= 0 ? "not-allowed" : "pointer",
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              padding: 0,
                            }}
                            title="Quickly deduct 1 unit"
                          >
                            −
                          </button>
                          <b
                            style={{
                              fontSize: "14px",
                              minWidth: "28px",
                              textAlign: "center",
                              color: st === 0 ? "#d9534f" : st <= th ? "#e09f3e" : "#166534",
                            }}
                          >
                            {st}
                          </b>
                          <button
                            type="button"
                            onClick={() => quickAdjustRowStock(product.id, 1)}
                            style={{
                              width: "22px",
                              height: "22px",
                              borderRadius: "4px",
                              border: "1px solid #c9d8ce",
                              background: "#fff",
                              color: "#163022",
                              fontSize: "13px",
                              fontWeight: 700,
                              cursor: "pointer",
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              padding: 0,
                            }}
                            title="Quickly add 1 unit"
                          >
                            +
                          </button>
                        </div>
                      </td>

                      {/* Reorder Threshold */}
                      <td>
                        <span style={{ fontSize: "12px", color: "#657e6f" }}>{th}</span>
                      </td>

                      {/* Units sold */}
                      <td>
                        <span style={{ fontSize: "12px", fontWeight: sold > 0 ? 600 : 400, color: sold > 0 ? "#163022" : "#9ca3af" }}>
                          {sold}
                        </span>
                      </td>

                      {/* Unit Cost COGS */}
                      <td>
                        {cost > 0 ? (
                          <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                            <span style={{ fontSize: "12.5px", fontWeight: 600, color: "#163022" }}>
                              {getCurrencySymbol()}{cost.toLocaleString()}
                            </span>
                            <button
                              type="button"
                              onClick={() => onOpenCalculator?.(product)}
                              style={{ background: "none", border: "none", cursor: "pointer", padding: "2px", color: "#657e6f" }}
                              title="Recalculate unit cost in Price Calculator"
                            >
                              <Calculator size={13} />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            className="editProductButton"
                            onClick={() => onOpenCalculator?.(product)}
                            style={{
                              padding: "2px 7px",
                              fontSize: "11px",
                              color: "#b91c1c",
                              borderColor: "#fca5a5",
                              background: "#fff5f5",
                              fontWeight: 700,
                            }}
                            title="Open Price Calculator to set unit cost"
                          >
                            + Set Cost
                          </button>
                        )}
                      </td>

                      {/* Price & Potential Stock Value */}
                      <td>
                        <div style={{ fontSize: "12.5px", fontWeight: 600, color: "#163022" }}>
                          {getCurrencySymbol()}{price.toLocaleString()}
                        </div>
                        <small style={{ color: "#657e6f", fontSize: "11px" }}>
                          Total: {getCurrencySymbol()}{totalVal.toLocaleString()}
                        </small>
                      </td>

                      {/* Margin % badge */}
                      <td>
                        {marginPct !== null ? (
                          <span
                            className={`statusBadge ${
                              marginPct >= 35 ? "delivered" : marginPct >= 15 ? "processing" : "cancelled"
                            }`}
                            style={{ fontSize: "11px", padding: "2px 7px" }}
                          >
                            {marginPct}%
                          </span>
                        ) : (
                          <span style={{ color: "#9ca3af", fontSize: "12px" }}>—</span>
                        )}
                      </td>

                      {/* Status */}
                      <td>
                        <span className={`statusBadge ${status.className}`}>{status.label}</span>
                      </td>

                      {/* Row Actions */}
                      <td style={{ textAlign: "right" }}>
                        <div className="tableActionButtons" style={{ justifyContent: "flex-end" }}>
                          <button
                            type="button"
                            className="adjustStockButton"
                            onClick={() => openAdjust(product.id)}
                            title="Adjust quantity or set exact stock count"
                          >
                            Adjust
                          </button>
                          {hasVariants && (
                            <button
                              type="button"
                              className="editProductButton"
                              onClick={() => setVariantDrawerProduct(product)}
                              title="Manage variant-level stock by size & color"
                            >
                              Variants
                            </button>
                          )}
                          <button
                            type="button"
                            className="editProductButton"
                            onClick={() => onEditProduct?.(product)}
                            title="Edit product details in Shopify product editor"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className="editProductButton"
                            onClick={() => onOpenCalculator?.(product)}
                            title="Open Price Calculator for this product"
                            style={{ padding: "4px 8px" }}
                          >
                            <Calculator size={13} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {!visibleInventoryRows.length && (
              <div className="inventoryEmpty" style={{ padding: "32px", textAlign: "center" }}>
                <Boxes size={36} color="#8a9e91" style={{ margin: "0 auto 8px" }} />
                <b style={{ fontSize: "14px", color: "#163022", display: "block" }}>No products match this filter.</b>
                <span style={{ fontSize: "12.5px", color: "#657e6f" }}>
                  Try resetting your search or switching to "All" products.
                </span>
              </div>
            )}
          </div>
        </section>
      )}

      {/* TAB 2: PRODUCTION BATCHES */}
      {tab === "Batches" && (
        <section className="adminCard managementCard inventoryLedger">
          <div className="editorHeading" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
            <div>
              <h2>Production Batches</h2>
              <p>
                Start a batch with initial costs, then record stitching, lace, packaging, or travel expenses later. Every new cost automatically recalculates unit cost COGS and updates Finance Cashbook.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setProductionOpen(true)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "6px",
                background: "#164e32",
                color: "#fff",
                fontWeight: 700,
                padding: "8px 14px",
                borderRadius: "8px",
              }}
            >
              <Plus size={15} /> Create production batch
            </button>
          </div>

          <div className="adminTableWrap">
            <table className="adminTable">
              <thead>
                <tr>
                  <th>Batch ID</th>
                  <th>Product / Design</th>
                  <th>Quantity</th>
                  <th>Total Cost</th>
                  <th>Unit Cost (COGS)</th>
                  <th>Date</th>
                  <th>Status</th>
                  <th style={{ textAlign: "right" }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {productionBatches.map((batch) => (
                  <tr key={batch.id}>
                    <td>
                      <b>{batch.id}</b>
                      <small className="trackingNumber" style={{ display: "block" }}>
                        {Array.isArray(batch.costEntries) ? batch.costEntries.length : 0} cost entries
                      </small>
                    </td>
                    <td><b>{batch.productName}</b></td>
                    <td>{Number(batch.quantity || 0).toLocaleString()} suits</td>
                    <td><b>{getCurrencySymbol()}{Number(batch.totalCost || 0).toLocaleString()}</b></td>
                    <td>
                      <b style={{ color: "#166534" }}>{getCurrencySymbol()}{Number(batch.unitCost || 0).toLocaleString()} / suit</b>
                    </td>
                    <td>{batch.date || "—"}</td>
                    <td>
                      <span className={`statusBadge ${batch.status === "voided" ? "cancelled" : "delivered"}`}>
                        {batch.status === "voided" ? "Voided" : "Active"}
                      </span>
                    </td>
                    <td style={{ textAlign: "right" }}>
                      {batch.status !== "voided" && (
                        <div className="tableActionButtons" style={{ justifyContent: "flex-end" }}>
                          <button
                            className="editProductButton"
                            type="button"
                            onClick={() => setBatchCostBatch(batch)}
                            title="Add stitching, lace, or transport costs to this batch"
                          >
                            Add cost
                          </button>
                          <button
                            className="removeProductButton"
                            type="button"
                            disabled={voidingBatchId === batch.id}
                            onClick={() => voidProductionBatch(batch)}
                            title="Void test or erroneous batch (Owner only)"
                          >
                            {voidingBatchId === batch.id ? "Voiding..." : "Void batch"}
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
                {!productionBatchesLoading && !productionBatches.length && (
                  <tr>
                    <td colSpan="8">
                      <div className="inventoryEmpty">No production batches created yet. Click "+ Create production batch" above to begin.</div>
                    </td>
                  </tr>
                )}
                {productionBatchesLoading && (
                  <tr>
                    <td colSpan="8">
                      <div className="inventoryEmpty">Loading production batches...</div>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* TAB 3: SOURCES & MATERIALS */}
      {tab === "Sources" && (
        <InventorySourcesPanel
          sources={filteredSources}
          allSources={inventorySources}
          materials={filteredMaterials}
          sourceSearch={sourceSearch}
          setSourceSearch={setSourceSearch}
          onAddSource={addInventorySource}
          onAddMaterial={addMaterial}
          onUpdateMaterialQuantity={updateMaterialQuantity}
          saving={resourcesSaving}
        />
      )}

      {/* TAB 4: ANALYTICS & PROFIT PROJECTION */}
      {tab === "Analytics" && (
        <>
          <div className="adminVisualGrid" style={{ marginBottom: "16px" }}>
            <VisualDonut
              title="Stock Health"
              subtitle="Healthy, low and out-of-stock product split at a glance."
              centerValue={inStockCount}
              centerLabel="healthy"
              items={inventoryStockVisual}
            />
            <VisualBars
              title="Capital Allocation"
              subtitle="Stock cost value on hand, COGS sold, purchase cost and restock investment needed."
              format={(v) => inventoryMoney(v)}
              items={inventoryValueVisual}
            />
          </div>

          <section className="adminCard managementCard inventoryLedger" style={{ marginBottom: "16px" }}>
            <div className="inventoryListHead">
              <div>
                <h2>Inventory Profit Projection</h2>
                <span>Estimated potential profit from on-hand stock. Actual realized profit remains in Finance upon delivery.</span>
              </div>
            </div>
            <div className="inventoryViewBar">
              <button
                type="button"
                className={profitProjectionView === "product" ? "active" : ""}
                onClick={() => setProfitProjectionView("product")}
              >
                Product-only
              </button>
              <button
                type="button"
                className={profitProjectionView === "all" ? "active" : ""}
                onClick={() => setProfitProjectionView("all")}
              >
                All costs included
              </button>
              <HelpHint text="Estimated stock profit after expected return-courier loss and saved marketing spend. Actual profit remains in Finance." />
            </div>

            {profitProjectionView === "product" ? (
              <div className="inventoryAlert materialAlert">
                <CircleDollarSign />
                <div>
                  <b>Product-only stock profit: {getCurrencySymbol()}{potentialStockProfit.toLocaleString()}</b>
                  <span>
                    Potential retail sales minus saved per-item product cost and estimated 5% sales tax. Delivery fees, return losses, and marketing stay in the all-cost model.
                  </span>
                </div>
              </div>
            ) : (
              <>
                <div className="financeControls">
                  <label>
                    Expected items per order
                    <input
                      type="number"
                      min="1"
                      step="0.1"
                      value={expectedItemsPerOrder || historicalItemsPerOrder.toFixed(1)}
                      onChange={(e) => setExpectedItemsPerOrder(e.target.value)}
                    />
                  </label>
                  <label>
                    Projected orders
                    <input readOnly value={projectedOrderCount} />
                  </label>
                  <label>
                    Historical return rate
                    <input readOnly value={`${Math.round(returnRate * 100)}%`} />
                  </label>
                </div>
                <div className="financeStatement">
                  <div>
                    <span>Product-only stock profit</span>
                    <b>{inventoryMoney(potentialStockProfit)}</b>
                  </div>
                  <div>
                    <span>Customer delivery fee collected</span>
                    <b>Rs. 200 / order</b>
                  </div>
                  <div>
                    <span>Expected returned-order PostEx loss</span>
                    <b>- {inventoryMoney(projectedReturnCourierLoss)}</b>
                  </div>
                  <div>
                    <span>Actual marketing spend allocated per sold item</span>
                    <b>- {inventoryMoney(projectedMarketingCost)}</b>
                  </div>
                  <div className="statementTotal">
                    <span>All-cost projected inventory profit</span>
                    <b>{inventoryMoney(allCostsProjectedProfit)}</b>
                  </div>
                </div>
                <p className="trackingNumber">
                  {!projectionFinanceLoaded
                    ? "Loading Finance-linked assumptions..."
                    : projectionFinanceAvailable
                    ? "Marketing uses saved Cashbook entries in the Marketing category. Return loss uses actual synced PostEx history when available."
                    : "Finance marketing data is unavailable for this account, so marketing is shown as Rs. 0. Product-only calculation remains accurate."}
                </p>
              </>
            )}
          </section>

          <section className="financeGrid financeGridWide">
            <div className="adminCard managementCard">
              <div className="inventoryListHead">
                <div>
                  <h2>SKU Profitability</h2>
                  <span>Delivered sales less saved unit cost and synced courier deductions.</span>
                </div>
              </div>
              <div className="adminTableWrap">
                <table className="adminTable">
                  <thead>
                    <tr>
                      <th>Product / SKU</th>
                      <th>Units sold</th>
                      <th>Sales</th>
                      <th>COGS</th>
                      <th>Net margin</th>
                    </tr>
                  </thead>
                  <tbody>
                    {skuProfitRows.slice(0, 12).map((row) => (
                      <tr key={row.product.id}>
                        <td>
                          <b>{row.product.name}</b>
                          <br />
                          <small>{row.product.sku || row.product.articleNumber || "—"}</small>
                        </td>
                        <td>{row.unitsSold}</td>
                        <td>{getCurrencySymbol()}{row.sales.toLocaleString()}</td>
                        <td>{getCurrencySymbol()}{row.cost.toLocaleString()}</td>
                        <td className={row.margin < 15 ? "expenseAmount" : "incomeAmount"}>{row.margin}%</td>
                      </tr>
                    ))}
                    {!skuProfitRows.length && (
                      <tr>
                        <td colSpan="5" className="emptyFinanceCell">
                          No delivered SKU sales yet.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="adminCard financeSummaryCard">
              <div className="cardHeading">
                <div>
                  <h2>Stock Ageing</h2>
                  <p>Based on the oldest dated positive inventory receipt.</p>
                </div>
              </div>
              <div className="financeStatement">
                <div>
                  <span>Fresh stock (0–30 days)</span>
                  <b>{stockAgeCounts.fresh}</b>
                </div>
                <div>
                  <span>Normal stock (31–60 days)</span>
                  <b>{stockAgeCounts.normal}</b>
                </div>
                <div>
                  <span>Slow-moving (61–90 days)</span>
                  <b>{stockAgeCounts.slow}</b>
                </div>
                <div>
                  <span>Legacy stock — no dated receipt</span>
                  <b>{stockAgeCounts.legacy}</b>
                </div>
                <div className="statementTotal">
                  <span>Dead-stock risk (90+ days)</span>
                  <b>{stockAgeCounts.dead}</b>
                </div>
              </div>
            </div>
          </section>
        </>
      )}

      {/* TAB 5: ADJUSTMENT HISTORY */}
      {tab === "History" && (
        <InventoryList
          title="Stock Adjustment History"
          headers={["Product", "Change", "Reason", "Date", "User"]}
          rows={history.map((x) => [x.product, x.change > 0 ? `+${x.change}` : x.change, x.reason, x.date, x.user])}
          empty="No stock adjustments recorded yet."
        />
      )}

      {/* Inventory Adjust / Set Modal */}
      {dialogOpen && (
        <InventoryDialog
          products={products}
          productChoice={dialogProductId}
          setProductChoice={setDialogProductId}
          onClose={() => setDialogOpen(false)}
          onAdjust={async (id, delta, reason, opts) => {
            await onAdjust(id, delta, reason, opts);
            setLocalHistory((curr) => [
              {
                id: `local-${Date.now()}`,
                product: products.find((p) => String(p.id) === String(id))?.name || id,
                change: delta,
                reason,
                date: new Date().toLocaleString("en-PK"),
                user: "Admin",
              },
              ...curr,
            ]);
          }}
          onAddNewProduct={onAddProduct}
        />
      )}

      {/* Production Batch Modal */}
      <ProductionBatchModal
        isOpen={productionOpen}
        onClose={() => setProductionOpen(false)}
        onSubmit={handleCreateBatch}
        products={products}
        saving={productionSaving}
      />

      {/* Variant Inventory Drawer */}
      {variantDrawerProduct && (
        <VariantInventoryDrawer
          product={products.find((p) => String(p.id) === String(variantDrawerProduct.id)) || variantDrawerProduct}
          onClose={() => setVariantDrawerProduct(null)}
          onSaveVariants={async ({ productId, totalStock, lowStockThreshold, variants, status, collection }) => {
            if (onAdjust) {
              await onAdjust(productId, 0, "Variant inventory plan update", {
                setStock: totalStock,
                lowStockThreshold,
                variants,
              });
            }
            if (onQuickUpdateProduct && (status || collection)) {
              await onQuickUpdateProduct(productId, {
                ...(status ? { status } : {}),
                ...(collection ? { collection } : {}),
              });
            }
            setVariantDrawerProduct(null);
          }}
        />
      )}

      {/* Void Batch Confirmation Modal */}
      {voidBatch && (
        <>
          <div className="adminOverlay" onClick={closeVoidBatch} />
          <form className="inventoryDialog" onSubmit={voidProductionBatch}>
            <DialogHead title={`Void ${voidBatch.id}`} onClose={closeVoidBatch} />
            <p className="trackingNumber">
              Owner-only action. It reverses the batch stock, removes its linked Finance production expense and keeps a voided audit record. Do not void a batch that has customer orders.
            </p>
            <label>
              Type <b>{`VOID ${voidBatch.id}`}</b> exactly to confirm
              <input
                value={voidConfirmation}
                onChange={(event) => setVoidConfirmation(event.target.value)}
                autoComplete="off"
                autoFocus
              />
            </label>
            <button
              className="removeProductButton"
              type="submit"
              disabled={voidingBatchId === voidBatch.id || voidConfirmation.trim() !== `VOID ${voidBatch.id}`}
            >
              {voidingBatchId === voidBatch.id ? "Voiding batch..." : "Void batch permanently"}
            </button>
          </form>
        </>
      )}

      {/* Add Cost to Batch Modal (100% English) */}
      {batchCostBatch && (
        <>
          <div className="adminOverlay" onClick={() => !batchCostSaving && setBatchCostBatch(null)} />
          <form className="inventoryDialog" onSubmit={addProductionBatchCost}>
            <DialogHead title={`Add Cost to ${batchCostBatch.id}`} onClose={() => !batchCostSaving && setBatchCostBatch(null)} />
            <p className="trackingNumber">
              Batch: {batchCostBatch.productName} · {Number(batchCostBatch.quantity || 0)} suits. This amount will be added to this batch's total and per-suit unit cost; a linked expense will also be recorded in Finance Cashbook.
            </p>
            <div className="formRow">
              <label>
                Cost type
                <select name="costKey" defaultValue="stitching">
                  <option value="fabric">Fabric</option>
                  <option value="stitching">Stitching / tailor</option>
                  <option value="stitchingMaterial">Lace / embellishment</option>
                  <option value="packaging">Packaging</option>
                  <option value="travel">Travel / transport</option>
                  <option value="other">Other production cost</option>
                </select>
              </label>
              <label>
                Amount (PKR)
                <input name="amount" type="number" min="0.01" step="0.01" required autoFocus placeholder="0" />
              </label>
            </div>
            <div className="formRow">
              <label>
                Date
                <input name="date" type="date" defaultValue={new Date().toISOString().slice(0, 10)} />
              </label>
              <label>
                Tailor / supplier
                <input name="counterparty" placeholder="e.g. Amina Tailors" />
              </label>
            </div>
            <button
              type="submit"
              disabled={batchCostSaving}
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "8px",
                cursor: batchCostSaving ? "not-allowed" : "pointer",
                padding: "10px",
                background: "#164e32",
                color: "#fff",
                borderRadius: "8px",
                fontWeight: 700,
              }}
            >
              {batchCostSaving ? (
                <>
                  <Loader2 size={16} className="animate-spin" />
                  <span>Adding cost...</span>
                </>
              ) : (
                "Add to this batch & update COGS"
              )}
            </button>
          </form>
        </>
      )}
    </div>
  );
}

function InventorySourcesPanel({
  sources,
  allSources,
  materials,
  sourceSearch,
  setSourceSearch,
  onAddSource,
  onAddMaterial,
  onUpdateMaterialQuantity,
  saving,
}) {
  const sourceName = (sourceId) => allSources.find((source) => source.id === sourceId)?.name || "Unassigned";
  const materialValue = materials.reduce((sum, item) => sum + Number(item.quantity || 0) * Number(item.unitCost || 0), 0);

  return (
    <div className="inventorySourcesGrid">
      <section className="adminCard managementCard inventorySourcesMain">
        <div className="inventoryListHead">
          <div>
            <h2>Sources and Units</h2>
            <span>Stitching units, workshops and material suppliers</span>
          </div>
        </div>
        <div className="inventoryControlBar simpleInventoryControls sourceSearchBar">
          <div className="inlineSearch">
            <Search />
            <input
              value={sourceSearch}
              onChange={(event) => setSourceSearch(event.target.value)}
              placeholder="Search sources, materials, supplier, contact..."
            />
          </div>
        </div>
        <div className="adminTableWrap">
          <table className="adminTable">
            <thead>
              <tr>
                <th>Source</th>
                <th>Type</th>
                <th>Contact</th>
                <th>Location</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {sources.map((source) => (
                <tr key={source.id}>
                  <td>
                    <b>{source.name}</b>
                    <small className="trackingNumber">{source.notes || "No notes"}</small>
                  </td>
                  <td>{source.type}</td>
                  <td>{source.contact || "-"}</td>
                  <td>{source.location || "-"}</td>
                  <td>
                    <span className={`statusBadge ${source.status === "Active" ? "activeStatus" : "processing"}`}>
                      {source.status}
                    </span>
                  </td>
                </tr>
              ))}
              {!sources.length && (
                <tr>
                  <td colSpan="5">
                    <div className="inventoryEmpty">No sources match this search.</div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <form className="adminCard sourceFormCard" onSubmit={onAddSource}>
        <h2>Add Source</h2>
        <label>
          Name
          <input name="name" required placeholder="e.g. Primary Supplier / Fulfillment Partner" />
        </label>
        <div className="formRow">
          <label>
            Type
            <select name="type">
              <option>Stitching unit</option>
              <option>Fabric supplier</option>
              <option>Material supplier</option>
              <option>Embroidery unit</option>
              <option>Packaging supplier</option>
              <option>Other source</option>
            </select>
          </label>
          <label>
            Status
            <select name="status">
              <option>Active</option>
              <option>Paused</option>
            </select>
          </label>
        </div>
        <div className="formRow">
          <label>
            Contact
            <input name="contact" placeholder="Phone / WhatsApp" />
          </label>
          <label>
            Location
            <input name="location" placeholder="City or area" />
          </label>
        </div>
        <label>
          Notes
          <textarea name="notes" rows="3" placeholder="Capacity, rates, lead time..." />
        </label>
        <button disabled={saving}>{saving ? "Saving..." : "Add source"}</button>
      </form>

      <section className="adminCard managementCard inventoryMaterialsMain">
        <div className="inventoryListHead">
          <div>
            <h2>Materials &amp; Trims</h2>
            <span>Buttons, laces, fabric, trims and packaging. Total Value: {getCurrencySymbol()}{materialValue.toLocaleString()}</span>
          </div>
        </div>
        <div className="adminTableWrap">
          <table className="adminTable">
            <thead>
              <tr>
                <th>Material</th>
                <th>Category</th>
                <th>Source</th>
                <th>Qty</th>
                <th>Reorder</th>
                <th>Value</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {materials.map((item) => {
                const isLow = Number(item.quantity || 0) <= Number(item.reorderAt || 0);
                return (
                  <tr key={item.id}>
                    <td>
                      <b>{item.item}</b>
                      <small className="trackingNumber">{item.notes || item.unit}</small>
                    </td>
                    <td>{item.category}</td>
                    <td>{sourceName(item.sourceId)}</td>
                    <td>
                      <b className={isLow ? "stockLow" : ""}>
                        {Number(item.quantity || 0).toLocaleString()} {item.unit}
                      </b>
                    </td>
                    <td>
                      {Number(item.reorderAt || 0).toLocaleString()} {item.unit}
                    </td>
                    <td>{getCurrencySymbol()}{(Number(item.quantity || 0) * Number(item.unitCost || 0)).toLocaleString()}</td>
                    <td>
                      <div className="materialQtyActions">
                        <button
                          type="button"
                          disabled={saving}
                          aria-busy={saving}
                          onClick={() => onUpdateMaterialQuantity(item.id, -1)}
                        >
                          <Minus />
                        </button>
                        <button
                          type="button"
                          disabled={saving}
                          aria-busy={saving}
                          onClick={() => onUpdateMaterialQuantity(item.id, 1)}
                        >
                          <Plus />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {!materials.length && (
                <tr>
                  <td colSpan="7">
                    <div className="inventoryEmpty">No materials match this search.</div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <form className="adminCard sourceFormCard" onSubmit={onAddMaterial}>
        <h2>Add Material</h2>
        <label>
          Material item
          <input name="item" required placeholder="e.g. Pearl buttons, Cotton lace" />
        </label>
        <div className="formRow">
          <label>
            Category
            <select name="category">
              <option>Buttons</option>
              <option>Laces</option>
              <option>Fabric</option>
              <option>Thread</option>
              <option>Embroidery</option>
              <option>Labels</option>
              <option>Packaging</option>
              <option>Other material</option>
            </select>
          </label>
          <label>
            Source
            <select name="sourceId">
              {allSources.map((source) => (
                <option value={source.id} key={source.id}>
                  {source.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="formRow">
          <label>
            Quantity
            <input name="quantity" type="number" min="0" step="0.01" defaultValue="0" />
          </label>
          <label>
            Unit
            <select name="unit">
              <option>pcs</option>
              <option>meters</option>
              <option>yards</option>
              <option>rolls</option>
              <option>kg</option>
              <option>packs</option>
            </select>
          </label>
        </div>
        <div className="formRow">
          <label>
            Unit cost
            <input name="unitCost" type="number" min="0" step="0.01" defaultValue="0" />
          </label>
          <label>
            Reorder threshold
            <input name="reorderAt" type="number" min="0" step="0.01" defaultValue="0" />
          </label>
        </div>
        <label>
          Notes
          <textarea name="notes" rows="3" placeholder="Color, size, use in design, supplier rate..." />
        </label>
        <button disabled={saving}>{saving ? "Saving..." : "Add material"}</button>
      </form>
    </div>
  );
}

function InventoryList({ title, action, onAction, headers, rows, empty }) {
  return (
    <section className="adminCard managementCard">
      <div className="inventoryListHead">
        <div>
          <h2>{title}</h2>
          <span>{rows.length} records</span>
        </div>
        {action && (
          <button onClick={onAction}>
            <Plus />
            {action}
          </button>
        )}
      </div>
      <div className="adminTableWrap">
        <table className="adminTable">
          <thead>
            <tr>
              {headers.map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i}>
                {row.map((cell, j) => (
                  <td key={j}>{j === 0 ? <b>{cell}</b> : cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && <div className="inventoryEmpty">{empty || "No records found."}</div>}
      </div>
    </section>
  );
}
function InventoryDialog({ products = [], productChoice, setProductChoice, onClose, onAdjust, onAddNewProduct }) {
  const [mode, setMode] = useState("adjust"); // "adjust" | "set"
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("Physical stock count correction");
  const [saving, setSaving] = useState(false);

  const selectedProduct = useMemo(
    () => products.find((p) => String(p.id) === String(productChoice)) || products[0] || null,
    [products, productChoice]
  );

  const currentStock = Number(selectedProduct?.stock || 0);
  const currentThreshold = Number(selectedProduct?.lowStockThreshold || 5);
  const [threshold, setThreshold] = useState(currentThreshold);

  useEffect(() => {
    setThreshold(Number(selectedProduct?.lowStockThreshold || 5));
    setAmount("");
  }, [selectedProduct]);

  const numVal = parseInt(amount, 10);
  const validNum = Number.isFinite(numVal);
  const newStock = mode === "set" ? (validNum ? Math.max(0, numVal) : currentStock) : currentStock + (validNum ? numVal : 0);
  const changeDelta = mode === "set" ? newStock - currentStock : validNum ? numVal : 0;

  async function handleSubmit(e) {
    e.preventDefault();
    if (!selectedProduct) return;
    if (!validNum || (mode === "adjust" && numVal === 0)) {
      window.alert(
        mode === "set"
          ? "Please enter a valid stock quantity (e.g. 50)."
          : "Please enter a non-zero adjustment (e.g. +10 or -3)."
      );
      return;
    }
    if (newStock < 0) {
      window.alert("Resulting stock quantity cannot be negative.");
      return;
    }

    setSaving(true);
    try {
      await onAdjust(selectedProduct.id, changeDelta, reason, {
        ...(mode === "set" ? { setStock: newStock } : {}),
        lowStockThreshold: Math.max(0, Number(threshold || 0)),
      });
      onClose();
    } catch (err) {
      window.alert(err.message || "Unable to adjust inventory.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="adminOverlay" onClick={onClose} />
      <div className="inventoryDialog" style={{ maxWidth: "540px" }}>
        <DialogHead title="Adjust Inventory Stock" onClose={onClose} />
        <p className="trackingNumber" style={{ margin: "4px 0 16px", color: "#546e5f", fontSize: "13px" }}>
          Update physical stock count, set audited inventory, or change reorder alert thresholds.
        </p>

        <form onSubmit={handleSubmit}>
          <label>
            Select Product
            <select
              value={selectedProduct?.id || ""}
              onChange={(e) => setProductChoice(e.target.value)}
              style={{ fontWeight: 600 }}
            >
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} · Available: {p.stock || 0} units {p.sku ? `(${p.sku})` : ""}
                </option>
              ))}
            </select>
          </label>

          {selectedProduct && (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(3, 1fr)",
                gap: "8px",
                background: "#f6faf7",
                padding: "12px",
                borderRadius: "8px",
                border: "1px solid #d8e5dc",
                margin: "12px 0",
              }}
            >
              <div>
                <span style={{ fontSize: "11px", color: "#657e6f", display: "block" }}>Current Available:</span>
                <b style={{ fontSize: "15px", color: currentStock === 0 ? "#d9534f" : currentStock <= currentThreshold ? "#e09f3e" : "#166534" }}>
                  {currentStock} units
                </b>
              </div>
              <div>
                <span style={{ fontSize: "11px", color: "#657e6f", display: "block" }}>Alert Point:</span>
                <b style={{ fontSize: "15px", color: "#163022" }}>{currentThreshold} units</b>
              </div>
              <div>
                <span style={{ fontSize: "11px", color: "#657e6f", display: "block" }}>Unit Cost (COGS):</span>
                <b style={{ fontSize: "15px", color: "#163022" }}>
                  {selectedProduct.costTotalPkr ? `${getCurrencySymbol()}${Number(selectedProduct.costTotalPkr).toLocaleString()}` : "Not set"}
                </b>
              </div>
            </div>
          )}

          {/* Mode Switcher */}
          <div style={{ display: "flex", gap: "8px", margin: "14px 0 10px", background: "#eef2ff", padding: "3px", borderRadius: "8px" }}>
            <button
              type="button"
              onClick={() => setMode("adjust")}
              style={{
                flex: 1,
                padding: "6px 10px",
                borderRadius: "6px",
                border: "none",
                fontSize: "12.5px",
                fontWeight: 700,
                cursor: "pointer",
                background: mode === "adjust" ? "#164e32" : "transparent",
                color: mode === "adjust" ? "#fff" : "#4a6353",
              }}
            >
              Adjust Quantity (+ / −)
            </button>
            <button
              type="button"
              onClick={() => setMode("set")}
              style={{
                flex: 1,
                padding: "6px 10px",
                borderRadius: "6px",
                border: "none",
                fontSize: "12.5px",
                fontWeight: 700,
                cursor: "pointer",
                background: mode === "set" ? "#164e32" : "transparent",
                color: mode === "set" ? "#fff" : "#4a6353",
              }}
            >
              Set Exact Stock Count
            </button>
          </div>

          <div className="formRow">
            <label>
              {mode === "adjust" ? "Stock Change (+ or −)" : "New Exact Stock Count"}
              <input
                type="number"
                required
                autoFocus
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder={mode === "adjust" ? "e.g. +10 or -3" : "e.g. 45"}
                style={{ fontWeight: 700, fontSize: "15px" }}
              />
            </label>
            <label>
              Low-Stock Alert Threshold
              <input
                type="number"
                min="0"
                value={threshold}
                onChange={(e) => setThreshold(Math.max(0, parseInt(e.target.value, 10) || 0))}
                placeholder="5"
              />
            </label>
          </div>

          <label>
            Reason for Adjustment
            <select value={reason} onChange={(e) => setReason(e.target.value)}>
              <option value="Physical stock count correction">Physical stock count correction / audit</option>
              <option value="Restock received from workshop">Restock received from workshop</option>
              <option value="Damaged / defective item write-off">Damaged / defective item write-off</option>
              <option value="Customer return inspected & restocked">Customer return inspected &amp; restocked</option>
              <option value="Marketing / photoshoot sample">Marketing / photoshoot sample</option>
              <option value="Internal transfer">Internal transfer</option>
              <option value="Other adjustment">Other adjustment</option>
            </select>
          </label>

          <div
            style={{
              padding: "10px 14px",
              margin: "12px 0 16px",
              background: "#eef2ff",
              border: "1px solid #cce5d4",
              borderRadius: "8px",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
            }}
          >
            <span style={{ fontSize: "12.5px", color: "#164e32" }}>
              Stock level after update:
            </span>
            <span style={{ fontSize: "14px", fontWeight: 700, color: "#164e32" }}>
              {currentStock} units → <span style={{ textDecoration: "underline" }}>{newStock} units</span> ({changeDelta > 0 ? `+${changeDelta}` : changeDelta})
            </span>
          </div>

          {onAddNewProduct && (
            <div style={{ textAlign: "center", marginBottom: "12px" }}>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onAddNewProduct();
                }}
                className="shopifyTextLinkBtn"
                style={{ fontSize: "12px", color: "#166534" }}
              >
                + Need to add a new design instead? Create new product in catalog
              </button>
            </div>
          )}

          <button
            type="submit"
            className="dialogSave"
            disabled={saving}
            style={{
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              gap: "8px",
              width: "100%",
              padding: "10px",
              background: "#164e32",
              color: "#fff",
              borderRadius: "8px",
              fontWeight: 700,
              cursor: saving ? "not-allowed" : "pointer",
            }}
          >
            {saving ? (
              <>
                <Loader2 size={15} className="animate-spin" />
                <span>Saving stock adjustment...</span>
              </>
            ) : (
              `Save stock adjustment (${newStock} units)`
            )}
          </button>
        </form>
      </div>
    </>
  );
}

function DialogHead({ title, onClose }) { return <div className="dialogHead"><h2>{title}</h2><button type="button" onClick={onClose}><X /></button></div>; }