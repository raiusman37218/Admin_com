"use client";

import { useMemo, useState } from "react";
import { Boxes, Loader2, Tags, TrendingUp, X } from "lucide-react";
import { getCurrencySymbol } from "../../lib/formatCurrency";
import { productCollection, productStatus, productVariants } from "../shared/AdminSharedUi";

export default function VariantInventoryDrawer({ product, onClose, onSaveVariants }) {
  const initialVariants = useMemo(() => productVariants(product), [product]);
  const [variantList, setVariantList] = useState(initialVariants);
  const [globalThreshold, setGlobalThreshold] = useState(Number(product.lowStockThreshold || 5));
  const [status, setStatus] = useState(productStatus(product));
  const [collection, setCollection] = useState(productCollection(product));
  const [saving, setSaving] = useState(false);
  const [distributeQty, setDistributeQty] = useState("");
  const [saveError, setSaveError] = useState("");

  const total = variantList.reduce((sum, v) => sum + Number(v.stock || 0), 0);
  const lowCount = variantList.filter((v) => Number(v.stock || 0) <= Number(v.low || globalThreshold)).length;
  const outCount = variantList.filter((v) => Number(v.stock || 0) === 0).length;

  function updateVariant(idx, patch) {
    setVariantList((curr) => curr.map((v, i) => (i === idx ? { ...v, ...patch } : v)));
  }

  function handleDistributeEqually() {
    const qty = Number(distributeQty);
    if (!Number.isFinite(qty) || qty < 0) return;
    const perVariant = Math.floor(qty / Math.max(1, variantList.length));
    const remainder = qty % Math.max(1, variantList.length);
    setVariantList((curr) =>
      curr.map((v, i) => ({
        ...v,
        stock: perVariant + (i < remainder ? 1 : 0),
      }))
    );
  }

  function applyThresholdToAll(val) {
    const num = Math.max(0, Number(val || 0));
    setGlobalThreshold(num);
    setVariantList((curr) => curr.map((v) => ({ ...v, low: num })));
  }

  async function handleSave() {
    setSaving(true);
    setSaveError("");
    try {
      if (typeof onSaveVariants === "function") {
        await onSaveVariants({
          productId: product.id,
          totalStock: total,
          lowStockThreshold: globalThreshold,
          variants: variantList.map((v) => ({
            size: v.size,
            color: v.color,
            sku: v.sku,
            stock: Math.max(0, Number(v.stock || 0)),
            low: Math.max(0, Number(v.low || globalThreshold)),
            image: v.image || "",
          })),
          status,
          collection,
        });
      }
      onClose();
    } catch (err) {
      setSaveError(err?.message || "Unable to save variant inventory.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="adminOverlay" onClick={onClose} />
      <aside className="orderDetailDrawer" style={{ maxWidth: "680px", width: "100%" }} role="dialog" aria-modal="true" aria-label={`Variant inventory for ${product.name}`}>
        <header>
          <div>
            <p>VARIANT INVENTORY</p>
            <h2>{product.name}</h2>
            <span>
              {variantList.length} variant combination{variantList.length === 1 ? "" : "s"} · {total} units in stock
            </span>
          </div>
          <button type="button" onClick={onClose} aria-label="Close variant inventory">
            <X />
          </button>
        </header>

        <div className="orderDetailBody">
          {saveError && <div className="adminErrorBanner">{saveError}</div>}
          <div className="miniMetricGrid productMetrics" style={{ gridTemplateColumns: "repeat(4, 1fr)" }}>
            <article>
              <Boxes />
              <span>
                <b>{total}</b>Total stock units
              </span>
            </article>
            <article className={outCount > 0 ? "alertMetric" : ""}>
              <TrendingUp />
              <span>
                <b>{outCount}</b>Out of stock
              </span>
            </article>
            <article className={lowCount > 0 ? "alertMetric" : ""}>
              <TrendingUp />
              <span>
                <b>{lowCount}</b>Low variants
              </span>
            </article>
            <article>
              <Tags />
              <span>
                <b>
                  {getCurrencySymbol()}
                  {(total * Number(product.price || 0)).toLocaleString()}
                </b>
                Retail value
              </span>
            </article>
          </div>

          {/* Quick Distribution Helper */}
          <section
            className="adminCard"
            style={{
              padding: "12px 16px",
              background: "#f8faf9",
              border: "1px solid #dbe6de",
              borderRadius: "10px",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <span style={{ fontSize: "12.5px", fontWeight: 600, color: "#163022" }}>Bulk distribute total stock:</span>
                <input
                  type="number"
                  min="0"
                  placeholder="Total units (e.g. 100)"
                  value={distributeQty}
                  onChange={(e) => setDistributeQty(e.target.value)}
                  style={{ width: "120px", padding: "5px 9px", fontSize: "12.5px", borderRadius: "6px", border: "1px solid #c9d8ce" }}
                />
                <button
                  type="button"
                  onClick={handleDistributeEqually}
                  className="editProductButton"
                  style={{ padding: "5px 11px", fontSize: "12px" }}
                >
                  Distribute evenly
                </button>
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <span style={{ fontSize: "12.5px", fontWeight: 600, color: "#163022" }}>All variants alert threshold:</span>
                <input
                  type="number"
                  min="0"
                  value={globalThreshold}
                  onChange={(e) => applyThresholdToAll(e.target.value)}
                  style={{ width: "70px", padding: "5px 9px", fontSize: "12.5px", borderRadius: "6px", border: "1px solid #c9d8ce" }}
                />
              </div>
            </div>
          </section>

          {/* Variants Table */}
          <section className="adminCard orderItemsCard">
            <div className="inventoryListHead">
              <div>
                <h2>Variant stock breakdown</h2>
                <span>Set available inventory and reorder alert levels per size &amp; color.</span>
              </div>
            </div>
            <div className="adminTableWrap">
              <table className="adminTable">
                <thead>
                  <tr>
                    <th>Size</th>
                    <th>Color</th>
                    <th>SKU</th>
                    <th style={{ width: "95px" }}>Available</th>
                    <th style={{ width: "85px" }}>Low alert</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {variantList.map((variant, idx) => {
                    const st = Number(variant.stock || 0);
                    const lt = Number(variant.low ?? globalThreshold);
                    const isOut = st === 0;
                    const isLow = !isOut && st <= lt;
                    return (
                      <tr key={variant.id || `${variant.size}-${variant.color}-${idx}`}>
                        <td>
                          <b>{variant.size || "Standard"}</b>
                        </td>
                        <td>
                          <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                            {variant.colorHex && (
                              <span
                                style={{
                                  width: 10,
                                  height: 10,
                                  borderRadius: "50%",
                                  background: variant.colorHex,
                                  border: "1px solid rgba(0,0,0,0.15)",
                                }}
                              />
                            )}
                            {variant.color || "Standard"}
                          </span>
                        </td>
                        <td>
                          <small style={{ fontFamily: "monospace", color: "#546e5f" }}>{variant.sku}</small>
                        </td>
                        <td>
                          <input
                            className="variantStockInput"
                            type="number"
                            min="0"
                            value={variant.stock ?? 0}
                            onChange={(e) =>
                              updateVariant(idx, { stock: Math.max(0, parseInt(e.target.value, 10) || 0) })
                            }
                            style={{
                              width: "70px",
                              padding: "4px 8px",
                              borderRadius: "6px",
                              border: isOut ? "1.5px solid #d9534f" : isLow ? "1.5px solid #e09f3e" : "1px solid #c9d8ce",
                              background: isOut ? "#fff5f5" : isLow ? "#fffaf0" : "#fff",
                              fontWeight: 700,
                              textAlign: "center",
                            }}
                          />
                        </td>
                        <td>
                          <input
                            className="variantStockInput"
                            type="number"
                            min="0"
                            value={variant.low ?? globalThreshold}
                            onChange={(e) =>
                              updateVariant(idx, { low: Math.max(0, parseInt(e.target.value, 10) || 0) })
                            }
                            style={{ width: "60px", padding: "4px 6px", borderRadius: "6px", border: "1px solid #c9d8ce", textAlign: "center" }}
                          />
                        </td>
                        <td>
                          <span className={`statusBadge ${isOut ? "cancelled" : isLow ? "processing" : "activeStatus"}`}>
                            {isOut ? "Out of stock" : isLow ? "Low stock" : "In stock"}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* Product publishing options */}
          <section className="adminCard orderOpsCard">
            <h3>Publishing &amp; collection</h3>
            <div className="formRow">
              <label>
                Status
                <select value={status} onChange={(e) => setStatus(e.target.value)}>
                  <option value="Active">Active</option>
                  <option value="Draft">Draft</option>
                  <option value="Archived">Archived</option>
                </select>
              </label>
              <label>
                Collection
                <input
                  value={collection}
                  onChange={(e) => setCollection(e.target.value)}
                  placeholder="e.g. Summer Lawn 2026"
                />
              </label>
            </div>
            <button
              type="button"
              className="shopifyBtnPrimary"
              onClick={handleSave}
              disabled={saving}
              style={{
                marginTop: "12px",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "8px",
                width: "100%",
                padding: "10px",
                borderRadius: "8px",
                background: "#164e32",
                color: "#fff",
                fontWeight: 700,
                border: "none",
                cursor: saving ? "wait" : "pointer",
              }}
            >
              {saving ? (
                <>
                  <Loader2 size={16} className="spinIcon" />
                  <span>Saving variant inventory...</span>
                </>
              ) : (
                `Save variant inventory (${total} total units)`
              )}
            </button>
          </section>
        </div>
      </aside>
    </>
  );
}
