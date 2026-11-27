"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  Boxes,
  Calculator,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  FileText,
  Loader2,
  Package,
  Plus,
  Search,
  Sparkles,
  Star,
  Tags,
  Trash2,
  TrendingUp,
  UploadCloud,
  X,
} from "lucide-react";
import {
  DEFAULT_COORD_BOTTOM_OPTIONS,
  DEFAULT_KURTI_BOTTOM_OPTIONS,
  DEFAULT_SUIT_3PC_OPTIONS,
  normalizeCategory,
} from "../../data/store";
import { apparelSizes, detectColorsFromText, getColorHex } from "../../data/variantOptions";
import { apiFetch, extractApiError } from "../../lib/apiClient";
import { getCurrencySymbol } from "../../lib/formatCurrency";
import ProductColorPicker from "../ProductColorPicker";
import VariantInventoryDrawer from "../inventory/VariantInventoryDrawer";
import {
  CSVImportModal,
  EmptyState,
  escapeCsvCell,
  getUnifiedProductDetails,
  parseCSVRows,
  productCollection,
  productStatus,
  productVariants,
  TableDensityToggle,
  VisualBars,
  VisualDonut,
} from "../shared/AdminSharedUi";

const STANDARD_APPAREL_SIZES = ["XS", "S", "M", "L", "XL", "XXL", "Custom"];

function isOrderRevenueValid(order) {
  const status = String(order?.postexStatus || order?.status || "").toLowerCase();
  return !status.includes("cancel") && !status.includes("fail") && !status.includes("void");
}

function extractOrderItems(order) {
  const rawItems =
    Array.isArray(order?.items) && order.items.length
      ? order.items
      : Array.isArray(order?.order_items) && order.order_items.length
        ? order.order_items
        : Array.isArray(order?.raw?.items) && order.raw.items.length
          ? order.raw.items
          : Array.isArray(order?.raw?.order_items) && order.raw.order_items.length
            ? order.raw.order_items
            : [];
  return rawItems.map((item) => ({
    productId: item.product_id || item.productId || "",
    quantity: Math.max(1, Number(item.quantity || item.qty || 1)),
  }));
}

export default function ProductsWorkspace({
  products,
  allProducts = [],
  categories = [],
  orders = [],
  search,
  setSearch,
  onAdd,
  onEdit,
  onDelete,
  onDuplicate,
  onQuickUpdate,
  onAdjustStock,
  onOpenCalculator,
  onNavigateToInventory,
  onNavigateToCategories,
  onRefreshCatalog,
  onDeliveryChange,
  loading,
  initialView,
  tableDensity = "comfortable",
  setTableDensity,
}) {
  const [tab, setTab] = useState(
    initialView === "missing-cost"
      ? "Missing cost"
      : initialView === "low-stock"
        ? "Low stock"
        : "All"
  );
  const [categoryFilter, setCategoryFilter] = useState("ALL");
  const [sortBy, setSortBy] = useState("newest");
  const [variantProduct, setVariantProduct] = useState(null);
  const [selectedProductIds, setSelectedProductIds] = useState([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkFeedback, setBulkFeedback] = useState("");
  const [duplicatingId, setDuplicatingId] = useState("");

  useEffect(() => {
    if (initialView === "missing-cost") setTab("Missing cost");
    else if (initialView === "low-stock") setTab("Low stock");
  }, [initialView]);

  const baseList = allProducts.length ? allProducts : products;
  const nonArchivedProducts = baseList.filter((product) => productStatus(product) !== "Archived");
  const collections = [...new Set(nonArchivedProducts.map((p) => p.category || productCollection(p)))].filter(Boolean);
  const outOfStockCount = nonArchivedProducts.filter((product) => Number(product.stock || 0) <= 0).length;
  const lowStockCount = nonArchivedProducts.filter((product) => {
    const s = Number(product.stock || 0);
    return s > 0 && s <= Number(product.lowStockThreshold || 5);
  }).length;
  const missingCostCount = nonArchivedProducts.filter((product) => !Number(product.costTotalPkr || 0)).length;
  const activeCount = nonArchivedProducts.filter((p) => productStatus(p) === "Active").length;
  const draftCount = nonArchivedProducts.filter((p) => productStatus(p) === "Draft").length;
  const archivedCount = baseList.filter((p) => productStatus(p) === "Archived").length;
  const totalStockUnits = nonArchivedProducts.reduce((sum, p) => sum + Number(p.stock || 0), 0);
  const totalRetailValue = nonArchivedProducts.reduce((sum, p) => sum + Number(p.price || 0) * Number(p.stock || 0), 0);

  // Calculate units sold per product from active/delivered orders
  const soldByProductId = useMemo(() => {
    const map = {};
    (orders || []).forEach((order) => {
      if (!isOrderRevenueValid(order)) return;
      const items = extractOrderItems(order.raw || order);
      items.forEach((item) => {
        const pid = String(item.productId || "");
        if (pid) map[pid] = (map[pid] || 0) + Number(item.quantity || 0);
      });
    });
    return map;
  }, [orders]);

  const visibleProducts = useMemo(() => {
    const filtered = products.filter((product) => {
      const status = productStatus(product);
      if (tab === "Archived") return status === "Archived";
      if (status === "Archived") return false;

      if (categoryFilter !== "ALL") {
        const prodCats = [
          product.category,
          ...(Array.isArray(product.categories) ? product.categories : []),
          productCollection(product),
        ]
          .filter(Boolean)
          .map((c) => String(c).toLowerCase());
        if (!prodCats.includes(categoryFilter.toLowerCase())) return false;
      }

      if (tab === "All") return true;
      if (tab === "Active") return status === "Active";
      if (tab === "Draft") return status === "Draft";
      if (tab === "Out of stock") return Number(product.stock || 0) <= 0;
      if (tab === "Low stock") {
        const s = Number(product.stock || 0);
        return s <= Number(product.lowStockThreshold || 5);
      }
      if (tab === "Missing cost") return !Number(product.costTotalPkr || 0);
      return status === tab;
    });

    return [...filtered].sort((a, b) => {
      if (sortBy === "price-desc") return Number(b.price || 0) - Number(a.price || 0);
      if (sortBy === "price-asc") return Number(a.price || 0) - Number(b.price || 0);
      if (sortBy === "stock-asc") return Number(a.stock || 0) - Number(b.stock || 0);
      if (sortBy === "stock-desc") return Number(b.stock || 0) - Number(a.stock || 0);
      if (sortBy === "margin-desc") {
        const mA = Number(a.price || 0) > 0 && Number(a.costTotalPkr || 0) > 0 ? (a.price - a.costTotalPkr) / a.price : -1;
        const mB = Number(b.price || 0) > 0 && Number(b.costTotalPkr || 0) > 0 ? (b.price - b.costTotalPkr) / b.price : -1;
        return mB - mA;
      }
      return Number(b.id || 0) - Number(a.id || 0);
    });
  }, [products, tab, categoryFilter, sortBy]);

  const productStatusVisual = [
    { label: "Active", value: activeCount, color: "#2447c5" },
    { label: "Low / Out of stock", value: lowStockCount + outOfStockCount, color: "#d08a18" },
    { label: "Missing cost", value: missingCostCount, color: "#b73543" },
    { label: "Draft / Archived", value: draftCount + archivedCount, color: "#8aa08f" },
  ].filter((item) => item.value > 0);

  const collectionVisual = collections.slice(0, 6).map((collection, index) => ({
    label: collection,
    value: nonArchivedProducts.filter((product) => (product.category || productCollection(product)) === collection).length,
    color: ["#2447c5", "#4777a8", "#c78b2b", "#8d2449", "#6c7b43", "#7d5ba6"][index] || "#2447c5",
  }));

  function exportProducts() {
    const csv = [
      [
        "Title",
        "SKU",
        "Category",
        "Collection",
        "Status",
        "Price",
        "Compare at Price",
        "Unit Cost",
        "Gross Margin %",
        "Stock",
        "Low Stock Threshold",
        "Sizes",
        "Colors",
        "Images",
      ],
      ...baseList.map((product) => {
        const price = Number(product.price || 0);
        const cost = Number(product.costTotalPkr || 0);
        const margin = price > 0 && cost > 0 ? (((price - cost) / price) * 100).toFixed(1) : "";
        return [
          product.name,
          product.sku || product.articleNumber || "",
          product.category || "",
          productCollection(product),
          productStatus(product),
          price,
          product.compareAtPrice || product.compare_at_price || "",
          cost || "",
          margin,
          product.stock || 0,
          product.lowStockThreshold || 5,
          (product.sizes || []).join(" | "),
          (product.colors || []).join(" | "),
          (product.images || [product.image]).filter(Boolean).join(" | "),
        ];
      }),
    ]
      .map((row) => row.map(escapeCsvCell).join(","))
      .join("\n");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    link.download = `commerceos-products-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  const [csvImportState, setCsvImportState] = useState({ isOpen: false, file: null, rows: [], csvText: "", importing: false, error: "" });

  function handleImportFileSelect(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (e) => {
      const text = String(e.target?.result || "");
      const parsedRows = parseCSVRows(text);
      setCsvImportState({ isOpen: true, file, rows: parsedRows, csvText: text, importing: false, error: "" });
    };
    reader.readAsText(file);
  }

  async function handleCommitCSVImport() {
    if (!csvImportState.csvText || csvImportState.importing) return;
    setCsvImportState((curr) => ({ ...curr, importing: true, error: "" }));
    try {
      const res = await apiFetch("/api/v1/catalog/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ csvText: csvImportState.csvText }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(extractApiError(data, "CSV product import failed."));
      const errNote = Array.isArray(data.errors) && data.errors.length ? ` (${data.errors.length} error(s))` : "";
      setBulkFeedback(`Imported ${data.createdCount || 0} new and updated ${data.updatedCount || 0} product(s)${errNote}.`);
      setCsvImportState({ isOpen: false, file: null, rows: [], csvText: "", importing: false, error: "" });
      await onRefreshCatalog?.();
    } catch (err) {
      setCsvImportState((curr) => ({ ...curr, importing: false, error: err.message || "CSV import failed." }));
    }
  }

  const allVisibleProductsSelected = visibleProducts.length > 0 && visibleProducts.every((p) => selectedProductIds.includes(p.id));

  function toggleSelectAllProducts() {
    if (allVisibleProductsSelected) {
      const visibleSet = new Set(visibleProducts.map((p) => p.id));
      setSelectedProductIds((curr) => curr.filter((id) => !visibleSet.has(id)));
    } else {
      setSelectedProductIds((curr) => [...new Set([...curr, ...visibleProducts.map((p) => p.id)])]);
    }
  }

  function toggleSelectProduct(productId) {
    setSelectedProductIds((curr) => (curr.includes(productId) ? curr.filter((id) => id !== productId) : [...curr, productId]));
  }

  async function runBulkProductAction(action, extra = {}) {
    if (!selectedProductIds.length || bulkBusy) return;
    setBulkBusy(true);
    setBulkFeedback("");
    try {
      const res = await apiFetch("/api/v1/catalog/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ productIds: selectedProductIds, action, ...extra }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(extractApiError(data, "Bulk catalog update failed."));
      setBulkFeedback(`Updated ${data.updatedCount || 0} product(s).`);
      setSelectedProductIds([]);
      await onRefreshCatalog?.();
    } catch (err) {
      setBulkFeedback(err.message || "Bulk update failed.");
    } finally {
      setBulkBusy(false);
    }
  }

  async function handleBulkPriceAdjust() {
    const raw = window.prompt("Enter % price adjustment (e.g. 10 for +10%, -15 for -15%):", "10");
    if (raw === null) return;
    const pct = Number(raw);
    if (!Number.isFinite(pct) || pct === 0) return;
    await runBulkProductAction("price_percent", { percent: pct });
  }

  const tabCounts = {
    All: nonArchivedProducts.length,
    Active: activeCount,
    Draft: draftCount,
    "Low stock": lowStockCount + outOfStockCount,
    "Out of stock": outOfStockCount,
    "Missing cost": missingCostCount,
    Archived: archivedCount,
  };

  return (
    <div className="wsScreenStack">
      <div className="wsPageHeader">
        <div>
          <h1>Products</h1>
          <p>Manage catalog items, variants, pricing, collections, and unit costs.</p>
        </div>
        <div className="wsPageActions">
          {onNavigateToInventory && (
            <button
              type="button"
              className="shopifyBtnSecondary"
              onClick={() => onNavigateToInventory("stock")}
            >
              <Boxes size={14} /> Inventory
            </button>
          )}
          <button type="button" className="shopifyBtnPrimary" onClick={onAdd} disabled={loading} aria-busy={loading}>
            <Plus size={15} /> Add product
          </button>
        </div>
      </div>

      {/* Minimalist Unified Metric Strip */}
      <div className="wsMetricStrip wsMetricCols5">
        <div className="wsMetricCell isClickable" onClick={() => setTab("All")}>
          <span className="wsMetricLabel">Active Catalog</span>
          <strong className="wsMetricValue">{nonArchivedProducts.length}</strong>
          <span className="wsMetricSub">{activeCount} live{draftCount ? ` · ${draftCount} draft` : ""}</span>
        </div>
        <div
          className={`wsMetricCell ${onNavigateToInventory ? "isClickable" : ""}`}
          onClick={() => onNavigateToInventory && onNavigateToInventory("stock")}
        >
          <span className="wsMetricLabel">Stock on Hand</span>
          <strong className="wsMetricValue">{totalStockUnits.toLocaleString()}</strong>
          <span className="wsMetricSub">{getCurrencySymbol()}{totalRetailValue.toLocaleString()} retail value</span>
        </div>
        <div
          className={`wsMetricCell ${onNavigateToCategories ? "isClickable" : ""}`}
          onClick={() => onNavigateToCategories && onNavigateToCategories()}
        >
          <span className="wsMetricLabel">Collections</span>
          <strong className="wsMetricValue">{collections.length}</strong>
          <span className="wsMetricSub">Active categories</span>
        </div>
        <div className="wsMetricCell isClickable" onClick={() => setTab("Low stock")}>
          <span className="wsMetricLabel">Low / Out of Stock</span>
          <strong className={`wsMetricValue ${lowStockCount + outOfStockCount ? "isAlert" : ""}`}>
            {lowStockCount + outOfStockCount}
          </strong>
          <span className="wsMetricSub">{outOfStockCount} out of stock</span>
        </div>
        <div className="wsMetricCell isClickable" onClick={() => setTab("Missing cost")}>
          <span className="wsMetricLabel">Unit Cost (COGS)</span>
          <strong className={`wsMetricValue ${missingCostCount ? "isAlert" : "isAccent"}`}>
            {missingCostCount || "All set"}
          </strong>
          <span className="wsMetricSub">{missingCostCount ? "Missing cost setup" : "100% configured"}</span>
        </div>
      </div>

      {/* Missing Cost / Low Stock Quick Action Banner */}
      {(missingCostCount > 0 || outOfStockCount > 0) && (
        <div
          className="inventoryAlert"
          style={{
            marginBottom: "16px",
            background: missingCostCount > 0 ? "#fffbeb" : "#fef2f2",
            borderColor: missingCostCount > 0 ? "#fde68a" : "#fecaca",
          }}
        >
          <AlertTriangle color={missingCostCount > 0 ? "#d97706" : "#dc2626"} />
          <div style={{ flex: 1 }}>
            <b>
              {missingCostCount > 0
                ? `${missingCostCount} product${missingCostCount === 1 ? " is" : "s are"} missing unit production cost (COGS)`
                : `${outOfStockCount} product${outOfStockCount === 1 ? " is" : "s are"} currently out of stock`}
            </b>
            <span>
              {missingCostCount > 0
                ? "Accurate unit costs ensure Finance P&L and Overview net profit margins are 100% accurate. Use the Price Calculator or Edit to set costs."
                : "Out-of-stock items cannot be purchased by customers. Restock via Inventory or create a Production Batch."}
            </span>
          </div>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            {missingCostCount > 0 && (
              <button type="button" onClick={() => setTab("Missing cost")}>
                Filter Missing Cost ({missingCostCount})
              </button>
            )}
            {outOfStockCount > 0 && (
              <button
                type="button"
                onClick={() => (onNavigateToInventory ? onNavigateToInventory("low-stock") : setTab("Out of stock"))}
              >
                Restock in Inventory
              </button>
            )}
          </div>
        </div>
      )}

      <div className="adminVisualGrid">
        <VisualDonut
          title="Catalog health"
          subtitle="Active vs draft, stock alerts and unit cost readiness."
          centerValue={activeCount}
          centerLabel="active"
          items={productStatusVisual}
        />
        <VisualBars
          title="Collection breakdown"
          subtitle="Product distribution across your main collections."
          items={collectionVisual}
        />
      </div>

      <section className="adminCard managementCard">
        <div className="catalogToolbar" style={{ flexWrap: "wrap", gap: "12px" }}>
          <div className="orderTabs">
            {["All", "Active", "Draft", "Low stock", "Out of stock", "Missing cost", "Archived"].map((item) => (
              <button key={item} className={tab === item ? "active" : ""} onClick={() => setTab(item)}>
                {item}
                {tabCounts[item] !== undefined && (
                  <span
                    style={{
                      marginLeft: "6px",
                      fontSize: "11px",
                      opacity: 0.85,
                      padding: "1px 6px",
                      borderRadius: "999px",
                      background: tab === item ? "rgba(255,255,255,0.22)" : "rgba(18,42,30,0.08)",
                    }}
                  >
                    {tabCounts[item]}
                  </span>
                )}
              </button>
            ))}
          </div>

          <div className="catalogActions" style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              style={{
                padding: "7px 11px",
                borderRadius: "8px",
                border: "1px solid #d1d6e2",
                fontSize: "12.5px",
                fontWeight: 600,
                color: "#163022",
                background: "#fff",
              }}
              aria-label="Filter by category"
            >
              <option value="ALL">All Categories ({collections.length})</option>
              {collections.map((col) => (
                <option key={col} value={col}>
                  {col}
                </option>
              ))}
            </select>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              style={{
                padding: "7px 11px",
                borderRadius: "8px",
                border: "1px solid #d1d6e2",
                fontSize: "12.5px",
                fontWeight: 600,
                color: "#163022",
                background: "#fff",
              }}
              aria-label="Sort products"
            >
              <option value="newest">Sort: Newest First</option>
              <option value="price-desc">Price: High to Low</option>
              <option value="price-asc">Price: Low to High</option>
              <option value="stock-asc">Stock: Low to High</option>
              <option value="stock-desc">Stock: High to Low</option>
              <option value="margin-desc">Margin %: High to Low</option>
            </select>

            <TableDensityToggle density={tableDensity} onChange={setTableDensity} />
            <div className="inlineSearch">
              <Search />
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search title, SKU, category..." aria-label="Search products" />
            </div>
            <label className="editProductButton" style={{ cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
              Import CSV
              <input type="file" accept=".csv" onChange={handleImportFileSelect} style={{ display: "none" }} />
            </label>
            <button type="button" onClick={exportProducts}>
              Export CSV
            </button>
          </div>
        </div>

        {/* Interactive Category Pills Strip */}
        <div className="collectionStrip" style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginBottom: "12px" }}>
          <span
            onClick={() => setCategoryFilter("ALL")}
            style={{
              cursor: "pointer",
              background: categoryFilter === "ALL" ? "#2447c5" : undefined,
              color: categoryFilter === "ALL" ? "#fff" : undefined,
              fontWeight: categoryFilter === "ALL" ? 700 : 500,
            }}
          >
            All ({nonArchivedProducts.length})
          </span>
          {collections.map((collection) => {
            const count = nonArchivedProducts.filter((p) => (p.category || productCollection(p)) === collection).length;
            const activeCol = categoryFilter.toLowerCase() === collection.toLowerCase();
            return (
              <span
                key={collection}
                onClick={() => setCategoryFilter(activeCol ? "ALL" : collection)}
                style={{
                  cursor: "pointer",
                  background: activeCol ? "#2447c5" : undefined,
                  color: activeCol ? "#fff" : undefined,
                  fontWeight: activeCol ? 700 : 500,
                }}
              >
                {collection} ({count})
              </span>
            );
          })}
        </div>

        {bulkFeedback && (
          <div style={{ background: "#f0fdf4", border: "1px solid #bbf7d0", color: "#166534", padding: "8px 14px", borderRadius: "8px", fontSize: "12.5px", fontWeight: 600, display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "10px" }}>
            <span>{bulkFeedback}</span>
            <button type="button" onClick={() => setBulkFeedback("")} style={{ border: "none", background: "transparent", cursor: "pointer", color: "#166534" }}><X size={14} /></button>
          </div>
        )}

        {selectedProductIds.length > 0 && (
          <div className="shopifyBulkBar" style={{ marginBottom: "10px" }}>
            <div className="shopifyBulkSummary">
              <span className="shopifyBulkCheck"><Check size={13} /></span>
              <span>{selectedProductIds.length} selected</span>
            </div>
            <div className="shopifyBulkActions">
              <button type="button" className="shopifyBulkBtn" disabled={bulkBusy} onClick={() => runBulkProductAction("set_status", { status: "active" })}>
                <CheckCircle2 size={13} /> Set Active
              </button>
              <button type="button" className="shopifyBulkBtn" disabled={bulkBusy} onClick={() => runBulkProductAction("set_status", { status: "draft" })}>
                <FileText size={13} /> Set Draft
              </button>
              <button type="button" className="shopifyBulkBtn" disabled={bulkBusy} onClick={() => runBulkProductAction("set_status", { status: "archived" })}>
                <Archive size={13} /> Archive
              </button>
              <button type="button" className="shopifyBulkBtn" disabled={bulkBusy} onClick={handleBulkPriceAdjust}>
                <TrendingUp size={13} /> Adjust Price %
              </button>
              <button type="button" className="shopifyBulkClearBtn" onClick={() => setSelectedProductIds([])}>Clear</button>
            </div>
          </div>
        )}

        <div className={`adminTableWrap ${tableDensity === "compact" ? "compactTable" : ""}`}>
          <table className="adminTable productAdminTable">
            <thead>
              <tr>
                <th style={{ width: "36px" }}>
                  <input type="checkbox" checked={allVisibleProductsSelected} onChange={toggleSelectAllProducts} aria-label="Select all visible products" />
                </th>
                <th>Product</th>
                <th>Status</th>
                <th>Inventory &amp; Demand</th>
                <th>Category &amp; Collection</th>
                <th>Retail Price</th>
                <th>Unit Cost &amp; Margin</th>
                <th style={{ textAlign: "right" }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {visibleProducts.map((product) => {
                const variants = productVariants(product);
                const status = productStatus(product);
                const price = Number(product.price || 0);
                const compareAt = Number(product.compareAtPrice || product.compare_at_price || 0);
                const cost = Number(product.costTotalPkr || 0);
                const profit = price - cost;
                const marginPct = price > 0 && cost > 0 ? Math.round((profit / price) * 100) : null;
                const stock = Number(product.stock || 0);
                const threshold = Number(product.lowStockThreshold || 5);
                const soldUnits = soldByProductId[String(product.id)] || 0;
                const skuLabel = product.sku || product.articleNumber || `SKU-${String(product.id).slice(0, 6).toUpperCase()}`;

                return (
                  <tr key={product.id}>
                    <td>
                      <input
                        type="checkbox"
                        checked={selectedProductIds.includes(product.id)}
                        onChange={() => toggleSelectProduct(product.id)}
                        aria-label={`Select ${product.name}`}
                      />
                    </td>
                    <td>
                      <div className="tableProduct">
                        <span style={{ backgroundImage: `url(${product.image})` }} />
                        <div>
                          <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                            <b>{product.name}</b>
                            {product.isNew && (
                              <span style={{ fontSize: "10px", fontWeight: 700, padding: "1px 6px", borderRadius: "4px", background: "#dcfce7", color: "#166534" }}>
                                NEW
                              </span>
                            )}
                            {product.isBestseller && (
                              <span style={{ fontSize: "10px", fontWeight: 700, padding: "1px 6px", borderRadius: "4px", background: "#fef3c7", color: "#92400e" }}>
                                BESTSELLER
                              </span>
                            )}
                            <a
                              href={`/product/${product.id}`}
                              target="_blank"
                              rel="noreferrer"
                              title="View on live storefront"
                              style={{ color: "#64748b", display: "inline-flex", alignItems: "center" }}
                            >
                              <ExternalLink size={12} />
                            </a>
                          </div>
                          <small className="trackingNumber">
                            SKU: <b>{skuLabel}</b>
                            {product.enableBottomOptions && Array.isArray(product.bottomOptions) && product.bottomOptions.length > 0
                              ? ` · ${product.bottomOptions.length} pairing options`
                              : ""}
                          </small>
                        </div>
                      </div>
                    </td>

                    <td>
                      <div style={{ display: "flex", flexDirection: "column", gap: "4px", alignItems: "flex-start" }}>
                        <span className={`statusBadge ${status.toLowerCase().replace(/\s+/g, "-")}`}>{status}</span>
                        {onQuickUpdate && (
                          <select
                            value={product.status || (status === "Archived" ? "Archived" : status === "Draft" ? "Draft" : "Active")}
                            onChange={(e) => onQuickUpdate(product.id, { status: e.target.value })}
                            disabled={loading}
                            style={{
                              fontSize: "11px",
                              padding: "2px 6px",
                              borderRadius: "6px",
                              border: "1px solid #d1d6e2",
                              background: "#fafafc",
                              color: "#334155",
                              cursor: "pointer",
                            }}
                            title="Quick change product status"
                          >
                            <option value="Active">Active</option>
                            <option value="Draft">Draft</option>
                            <option value="Archived">Archived</option>
                          </select>
                        )}
                      </div>
                    </td>

                    <td>
                      <div style={{ display: "flex", flexDirection: "column", gap: "4px", alignItems: "flex-start" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                          <b className={stock <= threshold ? "stockLow" : ""} style={{ fontSize: "13.5px" }}>
                            {stock} in stock
                          </b>
                          <button
                            type="button"
                            className="editProductButton"
                            style={{ padding: "2px 8px", fontSize: "11px" }}
                            onClick={() => setVariantProduct(product)}
                            disabled={loading}
                            title="Manage variant stock & threshold"
                          >
                            {variants.length} variant{variants.length === 1 ? "" : "s"}
                          </button>
                        </div>
                        <small className="trackingNumber" style={{ fontSize: "11px" }}>
                          {(product.sizes || []).length ? `Sizes: ${(product.sizes || []).join(", ")}` : "Standard sizes"}
                          {soldUnits > 0 ? ` · ${soldUnits} sold` : ""}
                        </small>
                      </div>
                    </td>

                    <td>
                      <div style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
                        <b style={{ fontSize: "13px", color: "#132a1e" }}>{product.category || productCollection(product)}</b>
                        {product.subcategory && (
                          <small className="trackingNumber" style={{ fontSize: "11px" }}>
                            Sub: {product.subcategory}
                          </small>
                        )}
                        {Array.isArray(product.categories) && product.categories.length > 1 && (
                          <small style={{ fontSize: "11px", color: "#2447c5", fontWeight: 600 }}>
                            +{product.categories.length - 1} more collection{product.categories.length > 2 ? "s" : ""}
                          </small>
                        )}
                      </div>
                    </td>

                    <td>
                      <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
                        <b style={{ fontSize: "14px", color: "#0f172a" }}>
                          {getCurrencySymbol()}
                          {price.toLocaleString()}
                        </b>
                        {compareAt > price && (
                          <small style={{ fontSize: "11px", color: "#64748b" }}>
                            <span style={{ textDecoration: "line-through" }}>
                              {getCurrencySymbol()}
                              {compareAt.toLocaleString()}
                            </span>{" "}
                            <span style={{ color: "#15803d", fontWeight: 700 }}>
                              (-{Math.round(((compareAt - price) / compareAt) * 100)}%)
                            </span>
                          </small>
                        )}
                      </div>
                    </td>

                    <td>
                      {cost > 0 ? (
                        <div style={{ display: "flex", flexDirection: "column", gap: "3px", alignItems: "flex-start" }}>
                          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                            <b style={{ fontSize: "13px", color: "#1e293b" }}>
                              {getCurrencySymbol()}
                              {cost.toLocaleString()}
                            </b>
                            {marginPct !== null && (
                              <span
                                style={{
                                  fontSize: "11px",
                                  fontWeight: 700,
                                  padding: "1px 7px",
                                  borderRadius: "999px",
                                  background: marginPct >= 30 ? "#dcfce7" : marginPct >= 18 ? "#fef3c7" : "#fee2e2",
                                  color: marginPct >= 30 ? "#166534" : marginPct >= 18 ? "#92400e" : "#991b1b",
                                }}
                              >
                                {marginPct}% margin
                              </span>
                            )}
                          </div>
                          <small style={{ fontSize: "11px", color: profit >= 0 ? "#15803d" : "#dc2626", fontWeight: 600 }}>
                            {profit >= 0
                              ? `+${getCurrencySymbol()}${profit.toLocaleString()} profit/unit`
                              : `-${getCurrencySymbol()}${Math.abs(profit).toLocaleString()} loss/unit`}
                          </small>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => (onOpenCalculator ? onOpenCalculator(product) : onEdit(product))}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "5px",
                            padding: "5px 10px",
                            borderRadius: "7px",
                            border: "1px dashed #dc2626",
                            background: "#fef2f2",
                            color: "#b91c1c",
                            fontSize: "11.5px",
                            fontWeight: 700,
                            cursor: "pointer",
                          }}
                          title="Calculate & save unit production cost for Finance COGS"
                        >
                          <Calculator size={12} /> Set Cost
                        </button>
                      )}
                    </td>

                    <td style={{ textAlign: "right" }}>
                      <div className="productRowActions" style={{ justifyContent: "flex-end" }}>
                        <button
                          type="button"
                          className="editProductButton"
                          onClick={() => onEdit(product)}
                          disabled={loading}
                          aria-busy={loading}
                        >
                          Edit
                        </button>
                        {onDuplicate && (
                          <button
                            type="button"
                            className="editProductButton"
                            disabled={loading || duplicatingId === product.id}
                            title="Duplicate product"
                            style={{ padding: "6px 9px" }}
                            onClick={async () => {
                              setDuplicatingId(product.id);
                              try {
                                await onDuplicate(product);
                                setBulkFeedback(`Duplicated "${product.name}" as Draft.`);
                              } catch (err) {
                                setBulkFeedback(err.message || "Unable to duplicate product.");
                              } finally {
                                setDuplicatingId("");
                              }
                            }}
                          >
                            <Copy size={13} />
                          </button>
                        )}
                        {onOpenCalculator && (
                          <button
                            type="button"
                            className="editProductButton"
                            onClick={() => onOpenCalculator(product)}
                            disabled={loading}
                            title="Open Price & Cost Calculator for this product"
                            style={{ padding: "6px 9px" }}
                          >
                            <Calculator size={13} />
                          </button>
                        )}
                        <button
                          type="button"
                          className="editProductButton"
                          onClick={() => setVariantProduct(product)}
                          disabled={loading}
                          title="Adjust stock & variants"
                          style={{ padding: "6px 9px" }}
                        >
                          <Boxes size={13} />
                        </button>
                        <button
                          type="button"
                          className="removeProductButton"
                          onClick={() => onDelete(product)}
                          disabled={loading}
                          aria-busy={loading}
                        >
                          <X /> Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!visibleProducts.length && (
            <EmptyState
              icon={Package}
              title="No products found"
              description="No products match your current search or filter criteria."
              actionText="Add Product"
              onAction={onAdd}
            />
          )}
        </div>
      </section>

      {variantProduct && (
        <VariantInventoryDrawer
          product={products.find((p) => String(p.id) === String(variantProduct.id)) || variantProduct}
          onClose={() => setVariantProduct(null)}
          onSaveVariants={async ({ productId, totalStock, lowStockThreshold, variants, status, collection }) => {
            if (onAdjustStock) {
              await onAdjustStock(productId, 0, "Variant & stock plan updated", {
                setStock: totalStock,
                lowStockThreshold,
                variants,
              });
            }
            if (onQuickUpdate && (status || collection !== undefined)) {
              await onQuickUpdate(productId, {
                ...(status ? { status } : {}),
                ...(collection !== undefined ? { collection } : {}),
                variants,
              });
            }
            setVariantProduct(null);
          }}
        />
      )}

      <CSVImportModal
        isOpen={csvImportState.isOpen}
        file={csvImportState.file}
        rows={csvImportState.rows}
        importing={csvImportState.importing}
        error={csvImportState.error}
        onConfirmImport={handleCommitCSVImport}
        onClose={() => !csvImportState.importing && setCsvImportState({ isOpen: false, file: null, rows: [], csvText: "", importing: false, error: "" })}
      />
    </div>
  );
}

export function ProductEditorModal({
  isOpen,
  editingProduct,
  productStatus,
  setProductStatus,
  productSaving,
  closeProductForm,
  addProduct,
  detectedColorsHint,
  setDetectedColorsHint,
  selectedColors,
  setSelectedColors,
  colorHexMap,
  setColorHexMap,
  productAiDetecting = false,
  productAiResult = null,
  onRunProductAiDetection,
  insertProductDetailsFormat,
  productDetailsEditorRef,
  productMedia,
  setProductMedia,
  fileInputRef,
  addProductFiles,
  isDraggingMedia,
  setIsDraggingMedia,
  showUrlInput,
  setShowUrlInput,
  productImageUrl,
  setProductImageUrl,
  addProductImageUrl,
  mediaError,
  setMainCoverImage,
  removeProductMedia,
  manufacturingEnabled,
  setShowPriceCalcModal,
  productPrice,
  setProductPrice,
  costPerItem,
  setCostPerItem,
  selectedSizes,
  setSelectedSizes,
  showExtendedSizes,
  setShowExtendedSizes,
  sizeSearch,
  setSizeSearch,
  productCategory,
  setProductCategory,
  enableBottomOptions,
  setEnableBottomOptions,
  bottomOptions,
  setBottomOptions,
  newBottomName,
  setNewBottomName,
  newBottomDelta,
  setNewBottomDelta,
  mainCategoryOptions = [],
  additionalCategories = [],
  setAdditionalCategories,
  categoryPrices = {},
  setCategoryPrices,
  productSubcategoryOptions = [],
  isNewProduct,
  setIsNewProduct,
  isBestsellerProduct,
  setIsBestsellerProduct,
}) {
  if (!isOpen) return null;

  return (
    <div className="shopifyProductModalOverlay">
      <div className="shopifyProductModalContainer" role="dialog" aria-modal="true" aria-label={editingProduct ? "Edit product" : "Add product"}>
        {/* Top Sticky Bar */}
        <header className="shopifyProductTopBar">
          <div className="shopifyTopBarLeft">
            <button
              type="button"
              className="shopifyBackBtn"
              onClick={closeProductForm}
              aria-label="Back to products"
            >
              <ArrowLeft size={18} />
            </button>
            <div className="shopifyTopBarTitleWrap">
              <div className="shopifyBreadcrumb">Products / {editingProduct ? "Edit" : "New"}</div>
              <h1 className="shopifyTopBarTitle">
                {editingProduct ? editingProduct.name || "Edit product" : "Add product"}
              </h1>
            </div>
            <span className={`shopifyStatusBadge ${productStatus === "Active" ? "active" : "draft"}`}>
              <span className="statusDot" />
              {productStatus}
            </span>
          </div>
          <div className="shopifyTopBarRight">
            <button
              type="button"
              className="shopifyBtnSecondary"
              onClick={closeProductForm}
              disabled={productSaving}
            >
              Discard
            </button>
            <button
              type="button"
              className="shopifyBtnPrimary"
              onClick={() => {
                const formElement = document.getElementById("shopify-product-form");
                if (formElement) formElement.requestSubmit();
              }}
              disabled={productSaving}
            >
              {productSaving ? (
                <>
                  <Loader2 size={15} className="animate-spin" />
                  <span>Saving...</span>
                </>
              ) : editingProduct ? (
                "Save changes"
              ) : (
                "Save product"
              )}
            </button>
          </div>
        </header>

        {/* Main Form Body */}
        <form id="shopify-product-form" onSubmit={addProduct} key={editingProduct?.id || "new-product"}>
          <div className="shopifyProductGrid">
            {/* LEFT COLUMN: Main Product Details */}
            <div className="shopifyMainCol">
              {/* Card 1: Title & Description */}
              <div className="shopifyCard">
                <div className="shopifyField">
                  <label className="shopifyLabel">Title</label>
                  <input
                    className="shopifyInput shopifyTitleInput"
                    name="name"
                    required
                    defaultValue={editingProduct?.name || ""}
                    placeholder="Short sleeve t-shirt, co-ord set, etc."
                    onChange={(e) => {
                      const val = e.target.value;
                      const detected = detectColorsFromText(val);
                      setDetectedColorsHint(detected);
                      if (detected.length > 0) {
                        setSelectedColors((prev) => {
                          const merged = Array.from(new Set([...prev, ...detected]));
                          const newMap = { ...colorHexMap };
                          merged.forEach((c) => {
                            if (!newMap[c]) newMap[c] = getColorHex(c);
                          });
                          setColorHexMap(newMap);
                          return merged;
                        });
                      }
                    }}
                  />
                  {detectedColorsHint.length > 0 && (
                    <div style={{ marginTop: "6px", display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", fontSize: "12px", color: "#166534" }}>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: "4px", fontWeight: 600 }}>
                        <Sparkles size={13} color="#16a34a" /> Auto-detected color{detectedColorsHint.length > 1 ? "s" : ""}:
                      </span>
                      {detectedColorsHint.map((c) => (
                        <span
                          key={c}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "5px",
                            background: "#dcfce7",
                            color: "#15803d",
                            border: "1px solid #86efac",
                            padding: "2px 8px",
                            borderRadius: "12px",
                            fontWeight: 500,
                          }}
                        >
                          <span style={{ width: 8, height: 8, borderRadius: "50%", background: getColorHex(c) }} />
                          {c} ✓
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                <div className="shopifyField">
                  <div className="shopifyToolbarHeader">
                    <label className="shopifyLabel">Description</label>
                    <div className="shopifyFormattingToolbar">
                      <button type="button" onClick={() => insertProductDetailsFormat("heading")}>
                        Heading
                      </button>
                      <button type="button" onClick={() => insertProductDetailsFormat("bullet")}>
                        • Bullet
                      </button>
                    </div>
                  </div>
                  <textarea
                    id="product-details-editor"
                    ref={productDetailsEditorRef}
                    name="description"
                    className="shopifyTextarea"
                    rows="7"
                    defaultValue={getUnifiedProductDetails(editingProduct)}
                    placeholder="Describe the materials, fit, specifications, and care instructions..."
                  />
                </div>
              </div>

              {/* Card 2: Media */}
              <div className="shopifyCard">
                <div className="shopifyCardHeader" style={{ gap: "10px", flexWrap: "wrap" }}>
                  <div>
                    <h3 className="shopifyCardTitle">Media</h3>
                    <p className="shopifyCardSubtitle">Add photos — TypeSafe Jev AI auto-detects garment colors</p>
                  </div>
                  <div style={{ display: "inline-flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                    {typeof onRunProductAiDetection === "function" && (
                      <button
                        type="button"
                        onClick={onRunProductAiDetection}
                        disabled={productAiDetecting}
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "6px",
                          height: "30px",
                          padding: "0 11px",
                          borderRadius: "7px",
                          border: "1px solid #c7d2fe",
                          background: productAiDetecting ? "#eef2ff" : "#f5f7ff",
                          color: "#2447c5",
                          fontSize: "12px",
                          fontWeight: 600,
                          cursor: productAiDetecting ? "wait" : "pointer",
                        }}
                        title="Detect product color & category with TypeSafe Jev AI"
                      >
                        {productAiDetecting ? (
                          <>
                            <Loader2 size={13} className="animate-spin" />
                            <span>Scanning with Jev...</span>
                          </>
                        ) : (
                          <>
                            <Sparkles size={13} />
                            <span>Detect Colors (Jev AI)</span>
                          </>
                        )}
                      </button>
                    )}
                    <span className="shopifyBadgeCount">{productMedia.length} / 8 photos</span>
                  </div>
                </div>

                {(productAiDetecting || productAiResult) && (
                  <div
                    style={{
                      marginBottom: "12px",
                      padding: "10px 12px",
                      borderRadius: "8px",
                      border: productAiDetecting
                        ? "1px solid #c7d2fe"
                        : productAiResult?.ok
                          ? "1px solid #bbf7d0"
                          : productAiResult?.configured === false
                            ? "1px solid #fde68a"
                            : "1px solid #fecaca",
                      background: productAiDetecting
                        ? "#f8faff"
                        : productAiResult?.ok
                          ? "#f0fdf4"
                          : productAiResult?.configured === false
                            ? "#fffbeb"
                            : "#fef2f2",
                      fontSize: "12.5px",
                      display: "grid",
                      gap: "6px",
                    }}
                  >
                    {productAiDetecting ? (
                      <div style={{ display: "flex", alignItems: "center", gap: "8px", color: "#1e3a8a", fontWeight: 600 }}>
                        <Loader2 size={14} className="animate-spin" />
                        <span>TypeSafe Jev is analyzing product shade &amp; category...</span>
                      </div>
                    ) : productAiResult?.ok ? (
                      <>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }}>
                          <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", color: "#166534", fontWeight: 650 }}>
                            <Sparkles size={13} color="#16a34a" />
                            Jev AI detected:{" "}
                            <span
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: "5px",
                                padding: "2px 8px",
                                borderRadius: "999px",
                                background: "#ffffff",
                                border: "1px solid #86efac",
                                color: "#14532d",
                              }}
                            >
                              <span
                                style={{
                                  width: "9px",
                                  height: "9px",
                                  borderRadius: "50%",
                                  border: "1px solid rgba(15,23,42,0.18)",
                                  background: productAiResult.primaryHex || getColorHex(productAiResult.primaryColor),
                                }}
                              />
                              {productAiResult.primaryColor}
                            </span>
                            {typeof productAiResult.confidence === "number" && (
                              <span style={{ fontSize: "11.5px", fontWeight: 500, color: "#15803d" }}>
                                ({Math.round(productAiResult.confidence * 100)}% confidence)
                              </span>
                            )}
                          </span>
                          <span style={{ fontSize: "11px", color: "#4b5563" }}>
                            Auto-added to Color Variants
                          </span>
                        </div>

                        {Array.isArray(productAiResult.suggestedColors) && productAiResult.suggestedColors.length > 0 && (
                          <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                            <span style={{ fontSize: "11.5px", color: "#374151", fontWeight: 500 }}>Secondary shades:</span>
                            {productAiResult.suggestedColors
                              .filter((s) => !selectedColors.includes(s.name))
                              .map((s) => (
                                <button
                                  key={s.name}
                                  type="button"
                                  onClick={() => {
                                    setColorHexMap((prev) => ({ ...prev, [s.name]: s.hex || getColorHex(s.name) }));
                                    setSelectedColors((prev) => (prev.includes(s.name) ? prev : [...prev, s.name]));
                                  }}
                                  style={{
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: "5px",
                                    padding: "2px 8px",
                                    borderRadius: "999px",
                                    border: "1px solid #cbd5e1",
                                    background: "#ffffff",
                                    color: "#1e293b",
                                    fontSize: "11.5px",
                                    fontWeight: 600,
                                    cursor: "pointer",
                                  }}
                                >
                                  <span
                                    style={{
                                      width: "8px",
                                      height: "8px",
                                      borderRadius: "50%",
                                      background: s.hex || getColorHex(s.name),
                                      border: "1px solid rgba(15,23,42,0.18)",
                                    }}
                                  />
                                  + {s.name} ({Math.round((s.probability || 0) * 100)}%)
                                </button>
                              ))}
                          </div>
                        )}

                        {productAiResult.suggestedCategory &&
                          normalizeCategory(productAiResult.suggestedCategory).toLowerCase() !==
                            normalizeCategory(productCategory).toLowerCase() && (
                            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                              <span style={{ fontSize: "11.5px", color: "#374151" }}>
                                Suggested category: <b>{productAiResult.suggestedCategory}</b>
                              </span>
                              <button
                                type="button"
                                onClick={() => setProductCategory(productAiResult.suggestedCategory)}
                                style={{
                                  padding: "2px 8px",
                                  borderRadius: "6px",
                                  border: "1px solid #93c5fd",
                                  background: "#eff6ff",
                                  color: "#1d4ed8",
                                  fontSize: "11.5px",
                                  fontWeight: 600,
                                  cursor: "pointer",
                                }}
                              >
                                Apply category
                              </button>
                            </div>
                          )}
                      </>
                    ) : productAiResult?.configured === false ? (
                      <div style={{ color: "#92400e", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }}>
                        <span>
                          <b>Jev AI ready:</b> Add <code>TYPESAFE_API_KEY=...</code> to your <code>.env</code> file, then click <b>Detect Colors (Jev AI)</b>.
                        </span>
                      </div>
                    ) : (
                      <div style={{ color: "#b91c1c" }}>
                        {productAiResult?.error || productAiResult?.message || "Unable to run Jev AI color detection."}
                      </div>
                    )}
                  </div>
                )}

                {/* Hidden file input */}
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept="image/png,image/jpeg,image/webp,image/avif"
                  onChange={addProductFiles}
                  style={{ display: "none" }}
                />

                {/* Drag & drop upload area */}
                <div
                  className={`shopifyDropzone ${isDraggingMedia ? "dragging" : ""}`}
                  onClick={() => fileInputRef.current?.click()}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDraggingMedia(true);
                  }}
                  onDragLeave={() => setIsDraggingMedia(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDraggingMedia(false);
                    addProductFiles({ target: { files: e.dataTransfer.files, value: "" } });
                  }}
                >
                  <UploadCloud size={28} className="shopifyUploadIcon" />
                  <div className="shopifyDropzoneText">
                    <b>Click to upload</b> or drag and drop images
                  </div>
                  <span className="shopifyDropzoneHint">PNG, JPG, WEBP, AVIF up to 10MB each</span>
                </div>

                {/* URL toggle button */}
                <div className="shopifyMediaUrlAction">
                  <button
                    type="button"
                    className="shopifyTextLinkBtn"
                    onClick={() => setShowUrlInput(!showUrlInput)}
                  >
                    {showUrlInput ? "− Hide image URL input" : "+ Add image from direct URL / CDN link"}
                  </button>
                </div>

                {showUrlInput && (
                  <div className="shopifyUrlRow">
                    <input
                      className="shopifyInput"
                      value={productImageUrl}
                      onChange={(e) => setProductImageUrl(e.target.value)}
                      placeholder="https://cdn.example.com/products/photo.jpg"
                    />
                    <button type="button" className="shopifyBtnSecondary" onClick={addProductImageUrl}>
                      Add URL
                    </button>
                  </div>
                )}

                {mediaError && <div className="shopifyErrorBanner">{mediaError}</div>}

                {/* Image preview grid */}
                {productMedia.length > 0 && (
                  <div className="shopifyMediaList">
                    {productMedia.map((item, idx) => (
                      <div className={`shopifyMediaCard ${idx === 0 ? "isCover" : ""}`} key={item.id}>
                        <img src={item.src} alt={item.name} />
                        {idx === 0 && (
                          <span className="shopifyCoverPill">
                            <Star size={10} fill="#ffffff" /> Cover photo
                          </span>
                        )}
                        <div className="shopifyMediaOverlay">
                          {idx !== 0 && (
                            <button
                              type="button"
                              className="shopifySetCoverBtn"
                              onClick={(e) => {
                                e.stopPropagation();
                                setMainCoverImage(idx);
                              }}
                              title="Set as main cover photo"
                            >
                              Make cover
                            </button>
                          )}
                          <button
                            type="button"
                            className="shopifyDeletePhotoBtn"
                            onClick={(e) => {
                              e.stopPropagation();
                              removeProductMedia(item.id);
                            }}
                            title="Remove photo"
                            aria-label="Remove photo"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                        {selectedColors.length > 1 && (
                          <div className="shopifyMediaColorSelect">
                            <select
                              value={item.colorTag || ""}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => {
                                const val = e.target.value;
                                setProductMedia((prev) =>
                                  prev.map((m) => (m.id === item.id ? { ...m, colorTag: val } : m))
                                );
                              }}
                              title="Assign photo to color"
                            >
                              <option value="">All / Shared</option>
                              {selectedColors.map((c) => (
                                <option key={c} value={c}>
                                  {c}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Card 3: Pricing */}
              <div className="shopifyCard">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "4px" }}>
                  <h3 className="shopifyCardTitle">Pricing</h3>
                  {manufacturingEnabled && (
                    <button
                      type="button"
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "6px",
                        padding: "5px 12px",
                        borderRadius: "7px",
                        border: "1px solid #2447c5",
                        background: "#f0fdf4",
                        color: "#2447c5",
                        fontSize: "12px",
                        fontWeight: "750",
                        cursor: "pointer",
                      }}
                      onClick={() => setShowPriceCalcModal(true)}
                      title="Calculate selling price, compare-at MSRP, and profit breakdown"
                    >
                      <Calculator size={13} />
                      <span>Price Calculator</span>
                    </button>
                  )}
                </div>
                <div className="shopifyGrid2">
                  <div className="shopifyField">
                    <label className="shopifyLabel">Price ({getCurrencySymbol()})</label>
                    <div className="shopifyCurrencyInput">
                      <span className="currencyPrefix">{getCurrencySymbol()}</span>
                      <input
                        name="price"
                        required
                        type="number"
                        min="0"
                        value={productPrice || ""}
                        onChange={(e) => setProductPrice(e.target.value)}
                        placeholder="49.90"
                      />
                    </div>
                  </div>
                  <div className="shopifyField">
                    <label className="shopifyLabel">
                      Compare-at price ({getCurrencySymbol()})
                      <span className="shopifyLabelHint">Optional original price</span>
                    </label>
                    <div className="shopifyCurrencyInput">
                      <span className="currencyPrefix">{getCurrencySymbol()}</span>
                      <input
                        name="comparePrice"
                        type="number"
                        min="0"
                        defaultValue={editingProduct?.compareAtPrice || editingProduct?.compare_at_price || ""}
                        placeholder="59.90"
                      />
                    </div>
                  </div>
                </div>

                <div className="shopifyField" style={{ marginTop: "6px" }}>
                  <label className="shopifyLabel">
                    Cost per item ({getCurrencySymbol()})
                    <span className="shopifyLabelHint">Customers won&apos;t see this</span>
                  </label>
                  <div className="shopifyCurrencyInput" style={{ maxWidth: "260px" }}>
                    <span className="currencyPrefix">{getCurrencySymbol()}</span>
                    <input
                      name="costPerItem"
                      type="number"
                      min="0"
                      value={costPerItem || ""}
                      onChange={(e) => setCostPerItem(e.target.value)}
                      placeholder="25.00"
                    />
                  </div>
                </div>

                {/* Live Profit & Margin Widget */}
                {Number(productPrice || 0) > 0 && Number(costPerItem || 0) > 0 && (
                  <div className="shopifyProfitBanner">
                    <div className="profitStat">
                      <span className="statLabel">Estimated Profit</span>
                      <b className="statValue">
                        {getCurrencySymbol()}
                        {(Number(productPrice) - Number(costPerItem)).toLocaleString()}
                      </b>
                    </div>
                    <div className="statDivider" />
                    <div className="profitStat">
                      <span className="statLabel">Margin</span>
                      <b className="statValue">
                        {(((Number(productPrice) - Number(costPerItem)) / Number(productPrice)) * 100).toFixed(1)}%
                      </b>
                    </div>
                  </div>
                )}
              </div>

              {/* Card 4: Inventory & Logistics */}
              <div className="shopifyCard">
                <h3 className="shopifyCardTitle">Inventory &amp; Shipping Specs</h3>
                <div className="shopifyGrid2">
                  <div className="shopifyField">
                    <label className="shopifyLabel">Available stock quantity</label>
                    <input
                      name="stock"
                      required
                      type="number"
                      min="0"
                      defaultValue={editingProduct?.stock ?? 10}
                      placeholder="10"
                    />
                  </div>
                  <div className="shopifyField">
                    <label className="shopifyLabel">
                      SKU (Stock Keeping Unit)
                      <span className="shopifyLabelHint">Auto-created if empty</span>
                    </label>
                    <input
                      name="sku"
                      defaultValue={editingProduct?.sku || editingProduct?.articleNumber || ""}
                      placeholder="SKU-001"
                    />
                  </div>
                </div>
                <div className="shopifyGrid2" style={{ marginTop: "10px" }}>
                  <div className="shopifyField">
                    <label className="shopifyLabel">Product Type</label>
                    <select name="productType" className="shopifySelect" defaultValue={editingProduct?.productType || "simple"}>
                      <option value="simple">Simple Product</option>
                      <option value="variable">Variable (Sizes / Colors / Options)</option>
                      <option value="digital">Digital Download / License</option>
                      <option value="bundle">Bundle / Kit</option>
                    </select>
                  </div>
                  <div className="shopifyField">
                    <label className="shopifyLabel">Brand / Manufacturer</label>
                    <input
                      name="brand"
                      defaultValue={editingProduct?.brand || ""}
                      placeholder="e.g. Acme Studio"
                    />
                  </div>
                </div>
                <div className="shopifyGrid2" style={{ marginTop: "10px" }}>
                  <div className="shopifyField">
                    <label className="shopifyLabel">Barcode (UPC / EAN / GTIN)</label>
                    <input
                      name="barcode"
                      defaultValue={editingProduct?.barcode || ""}
                      placeholder="Optional barcode"
                    />
                  </div>
                  <div className="shopifyField">
                    <label className="shopifyLabel">Weight (grams)</label>
                    <input
                      name="weightGrams"
                      type="number"
                      min="0"
                      defaultValue={editingProduct?.weightGrams ?? ""}
                      placeholder="250"
                    />
                  </div>
                </div>
              </div>

              {/* Card 5: Variants (Sizes & Colors) */}
              <div className="shopifyCard">
                <div className="shopifyCardHeader">
                  <div>
                    <h3 className="shopifyCardTitle">Variants</h3>
                    <p className="shopifyCardSubtitle">Select available sizes and colors for this product</p>
                  </div>
                  <span className="shopifyBadgeCount">
                    {selectedSizes.length * selectedColors.length} combinations
                  </span>
                </div>

                {/* Sizes Section */}
                <div className="shopifyVariantSection">
                  <div className="shopifyVariantHeader">
                    <b>Sizes</b>
                    <span className="shopifySelectedPill">{selectedSizes.length} selected</span>
                  </div>
                  <div className="shopifyChipsGrid">
                    {STANDARD_APPAREL_SIZES.map((size) => {
                      const isSelected = selectedSizes.includes(size);
                      return (
                        <button
                          type="button"
                          key={size}
                          className={`shopifyChip ${isSelected ? "selected" : ""}`}
                          onClick={() => {
                            setSelectedSizes((curr) =>
                              curr.includes(size) ? curr.filter((s) => s !== size) : [...curr, size]
                            );
                          }}
                        >
                          {isSelected && <Check size={13} />} {size}
                        </button>
                      );
                    })}
                  </div>

                  {/* Extended sizes dropdown */}
                  <div style={{ marginTop: "8px" }}>
                    <button
                      type="button"
                      className="shopifyTextLinkBtn"
                      onClick={() => setShowExtendedSizes(!showExtendedSizes)}
                    >
                      {showExtendedSizes ? "− Hide extra sizes" : "+ Add other sizes (UK, EU, Waist)"}
                    </button>
                  </div>

                  {showExtendedSizes && (
                    <div className="shopifyExtendedSizesBox">
                      <input
                        className="shopifyInput shopifySearchInput"
                        value={sizeSearch}
                        onChange={(e) => setSizeSearch(e.target.value)}
                        placeholder="Filter sizes (e.g. UK 12, Waist 30)..."
                      />
                      <div className="shopifyChipsScroll">
                        {apparelSizes
                          .filter((s) => !STANDARD_APPAREL_SIZES.includes(s) && s.toLowerCase().includes(sizeSearch.toLowerCase()))
                          .map((size) => {
                            const isSelected = selectedSizes.includes(size);
                            return (
                              <button
                                type="button"
                                key={size}
                                className={`shopifyChip small ${isSelected ? "selected" : ""}`}
                                onClick={() => {
                                  setSelectedSizes((curr) =>
                                    curr.includes(size) ? curr.filter((s) => s !== size) : [...curr, size]
                                  );
                                }}
                              >
                                {size}
                              </button>
                            );
                          })}
                      </div>
                    </div>
                  )}
                </div>

                {/* Outfit, Bottom & Style Pairing Options (Adaptive by Category) */}
                {(() => {
                  const isCoordCategory = (productCategory || "").toLowerCase().includes("coord") || (productCategory || "").toLowerCase().includes("co-ord");
                  const isSuit3pcCategory = (productCategory || "").toLowerCase().includes("3 piece") || (productCategory || "").toLowerCase().includes("suit");
                  const currentPresets = isCoordCategory
                    ? [
                        { name: "Complete 2-Piece Set", priceDelta: 0 },
                        { name: "Shirt / Top Only", priceDelta: -2500 },
                        { name: "With Matching Dupatta", priceDelta: 1500 },
                        { name: "With Organza Dupatta", priceDelta: 1800 },
                      ]
                    : isSuit3pcCategory
                      ? [
                          { name: "Complete 3-Piece Suit", priceDelta: 0 },
                          { name: "2-Piece (Shirt + Trouser)", priceDelta: -1500 },
                          { name: "Shirt Only", priceDelta: -3500 },
                          { name: "With Organza Dupatta", priceDelta: 0 },
                        ]
                      : [
                          { name: "Shirt Only", priceDelta: 0 },
                          { name: "With Plazo", priceDelta: 1500 },
                          { name: "With Shalwar", priceDelta: 1500 },
                          { name: "With Trouser", priceDelta: 1500 },
                          { name: "With Tulip Shalwar", priceDelta: 1800 },
                          { name: "With Straight Pants", priceDelta: 1500 },
                          { name: "With Dupatta", priceDelta: 1200 },
                        ];

                  return (
                    <div className="shopifyVariantSection" style={{ marginTop: "24px", paddingTop: "20px", borderTop: "1px solid #e5e7eb" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px", flexWrap: "wrap", gap: "10px" }}>
                        <div>
                          <h4 style={{ margin: 0, fontSize: "14px", fontWeight: 600, color: "#111827" }}>
                            {isCoordCategory ? "Outfit & Piece Options (Co-ord Sets)" : isSuit3pcCategory ? "Outfit & Piece Options (3-Piece Suits)" : "Bottom & Pairing Options"}
                          </h4>
                          <p style={{ margin: "2px 0 0", fontSize: "12px", color: "#6b7280" }}>
                            {isCoordCategory
                              ? "Sell as Complete 2-Piece Set or let customers buy Shirt / Top Only (with deduction) or add matching Dupatta."
                              : isSuit3pcCategory
                                ? "Sell as Complete 3-Piece Suit or offer 2-Piece (Shirt + Trouser) / Shirt Only options."
                                : "Offer optional add-ons or pairing variations with price deltas."}
                          </p>
                        </div>
                        <label style={{ display: "inline-flex", alignItems: "center", gap: "8px", cursor: "pointer", fontSize: "13px", fontWeight: 600, color: "#1f2937", background: "#f3f4f6", padding: "6px 12px", borderRadius: "6px" }}>
                          <input
                            type="checkbox"
                            checked={enableBottomOptions}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setEnableBottomOptions(checked);
                              if (checked && (!bottomOptions || !bottomOptions.length)) {
                                setBottomOptions(isCoordCategory ? DEFAULT_COORD_BOTTOM_OPTIONS : isSuit3pcCategory ? DEFAULT_SUIT_3PC_OPTIONS : DEFAULT_KURTI_BOTTOM_OPTIONS);
                              }
                            }}
                            style={{ width: "16px", height: "16px", accentcolor: "#2447c5" }}
                          />
                          Enable pairing options
                        </label>
                      </div>

                      {enableBottomOptions && (
                        <div style={{ background: "#f9fafb", borderRadius: "8px", padding: "16px", border: "1px solid #e5e7eb" }}>
                          {/* Quick Preset Buttons */}
                          <div style={{ marginBottom: "14px" }}>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
                              <div style={{ fontSize: "12px", fontWeight: 600, color: "#374151" }}>
                                ⚡ Quick Add Presets:
                              </div>
                              <button
                                type="button"
                                onClick={() => setBottomOptions(isCoordCategory ? DEFAULT_COORD_BOTTOM_OPTIONS : isSuit3pcCategory ? DEFAULT_SUIT_3PC_OPTIONS : DEFAULT_KURTI_BOTTOM_OPTIONS)}
                                style={{ fontSize: "11px", color: "#2447c5", background: "none", border: "none", cursor: "pointer", textDecoration: "underline", fontWeight: 600 }}
                              >
                                Reset to Category Defaults
                              </button>
                            </div>
                            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                              {currentPresets.map((preset) => {
                                const exists = bottomOptions.some((o) => o.name.toLowerCase() === preset.name.toLowerCase());
                                const isNeg = Number(preset.priceDelta || 0) < 0;
                                const isPos = Number(preset.priceDelta || 0) > 0;
                                return (
                                  <button
                                    key={preset.name}
                                    type="button"
                                    onClick={() => {
                                      if (exists) {
                                        setBottomOptions(bottomOptions.filter((o) => o.name.toLowerCase() !== preset.name.toLowerCase()));
                                      } else {
                                        setBottomOptions([...bottomOptions, preset]);
                                      }
                                    }}
                                    style={{
                                      fontSize: "12px",
                                      padding: "5px 11px",
                                      borderRadius: "6px",
                                      border: exists ? "1.5px solid #2447c5" : "1px solid #d1d5db",
                                      background: exists ? "#e8f5e9" : "#fff",
                                      color: exists ? "#2447c5" : "#374151",
                                      fontWeight: exists ? 600 : 400,
                                      cursor: "pointer",
                                    }}
                                  >
                                    {exists ? "✓ " : "+ "}
                                    {preset.name} {isPos ? `(+${getCurrencySymbol()}${preset.priceDelta.toLocaleString()})` : isNeg ? `(-${getCurrencySymbol()}${Math.abs(preset.priceDelta).toLocaleString()})` : "(Base)"}
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          {/* List of Configured Bottom Options */}
                          <div style={{ display: "flex", flexDirection: "column", gap: "8px", marginBottom: "14px" }}>
                            {bottomOptions.map((opt, idx) => {
                              const delta = Number(opt.priceDelta || 0);
                              const effectivePrice = Math.max(0, Number(productPrice || 0) + delta);
                              return (
                                <div
                                  key={idx}
                                  style={{
                                    display: "flex",
                                    alignItems: "center",
                                    gap: "10px",
                                    background: "#fff",
                                    padding: "8px 12px",
                                    borderRadius: "6px",
                                    border: "1px solid #e5e7eb",
                                    flexWrap: "wrap",
                                  }}
                                >
                                  <span style={{ fontSize: "12px", color: "#9ca3af", fontWeight: 600, width: "20px" }}>
                                    #{idx + 1}
                                  </span>
                                  <input
                                    type="text"
                                    value={opt.name}
                                    placeholder="Option name (e.g. Complete Set, Base Item Only)"
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setBottomOptions(bottomOptions.map((o, i) => (i === idx ? { ...o, name: val } : o)));
                                    }}
                                    style={{
                                      flex: 2,
                                      minWidth: "160px",
                                      padding: "6px 10px",
                                      border: "1px solid #d1d5db",
                                      borderRadius: "4px",
                                      fontSize: "13px",
                                    }}
                                  />
                                  <div style={{ display: "flex", alignItems: "center", gap: "4px", flex: 1.2, minWidth: "130px" }}>
                                    <span style={{ fontSize: "12px", color: delta < 0 ? "#16a34a" : "#6b7280", fontWeight: 600 }}>
                                      {delta > 0 ? `+${getCurrencySymbol()}` : delta < 0 ? `-${getCurrencySymbol()}` : `±${getCurrencySymbol()}`}
                                    </span>
                                    <input
                                      type="number"
                                      step="50"
                                      value={delta}
                                      placeholder="0"
                                      onChange={(e) => {
                                        const val = Number(e.target.value) || 0;
                                        setBottomOptions(bottomOptions.map((o, i) => (i === idx ? { ...o, priceDelta: val } : o)));
                                      }}
                                      style={{
                                        width: "100%",
                                        padding: "6px 8px",
                                        border: "1px solid #d1d5db",
                                        borderRadius: "4px",
                                        fontSize: "13px",
                                      }}
                                    />
                                  </div>
                                  <div style={{ fontSize: "11px", color: "#166534", fontWeight: 600, minWidth: "110px", background: "#f0fdf4", padding: "4px 8px", borderRadius: "4px" }}>
                                    Price: {getCurrencySymbol()}
                                    {effectivePrice.toLocaleString()}
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => setBottomOptions(bottomOptions.filter((_, i) => i !== idx))}
                                    style={{
                                      background: "none",
                                      border: "none",
                                      color: "#ef4444",
                                      cursor: "pointer",
                                      padding: "4px 8px",
                                      fontSize: "16px",
                                      fontWeight: "bold",
                                    }}
                                    title="Remove option"
                                  >
                                    ✕
                                  </button>
                                </div>
                              );
                            })}
                            {!bottomOptions.length && (
                              <p style={{ margin: "4px 0", fontSize: "12px", color: "#9ca3af", fontStyle: "italic" }}>
                                No pairing options added yet. Click a preset above or add a custom option below.
                              </p>
                            )}
                          </div>

                          {/* Add Custom Option Row */}
                          <div style={{ display: "flex", alignItems: "center", gap: "10px", borderTop: "1px dashed #d1d5db", paddingTop: "12px", flexWrap: "wrap" }}>
                            <input
                              type="text"
                              value={newBottomName}
                              onChange={(e) => setNewBottomName(e.target.value)}
                              placeholder="Add custom option"
                              style={{ flex: 2, minWidth: "160px", padding: "6px 10px", border: "1px solid #d1d5db", borderRadius: "4px", fontSize: "13px" }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" && newBottomName.trim()) {
                                  e.preventDefault();
                                  setBottomOptions([...bottomOptions, { name: newBottomName.trim(), priceDelta: Number(newBottomDelta) || 0 }]);
                                  setNewBottomName("");
                                  setNewBottomDelta(0);
                                }
                              }}
                            />
                            <div style={{ display: "flex", alignItems: "center", gap: "4px", flex: 1.2, minWidth: "110px" }}>
                              <span style={{ fontSize: "12px", color: Number(newBottomDelta) < 0 ? "#16a34a" : "#6b7280", fontWeight: 600 }}>
                                {Number(newBottomDelta) > 0 ? `+${getCurrencySymbol()}` : Number(newBottomDelta) < 0 ? `-${getCurrencySymbol()}` : `±${getCurrencySymbol()}`}
                              </span>
                              <input
                                type="number"
                                step="50"
                                value={newBottomDelta}
                                onChange={(e) => setNewBottomDelta(Number(e.target.value) || 0)}
                                placeholder="0"
                                style={{ width: "100%", padding: "6px 8px", border: "1px solid #d1d5db", borderRadius: "4px", fontSize: "13px" }}
                              />
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                if (newBottomName.trim()) {
                                  setBottomOptions([...bottomOptions, { name: newBottomName.trim(), priceDelta: Number(newBottomDelta) || 0 }]);
                                  setNewBottomName("");
                                  setNewBottomDelta(0);
                                }
                              }}
                              disabled={!newBottomName.trim()}
                              style={{
                                padding: "6px 14px",
                                background: newBottomName.trim() ? "#2447c5" : "#d1d5db",
                                color: "#fff",
                                border: "none",
                                borderRadius: "4px",
                                fontSize: "12px",
                                fontWeight: 600,
                                cursor: newBottomName.trim() ? "pointer" : "not-allowed",
                                whiteSpace: "nowrap",
                              }}
                            >
                              + Add Option
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* Colors & Variants Section */}
                <div className="shopifyVariantSection" style={{ marginTop: "18px" }}>
                  <ProductColorPicker
                    selectedColors={selectedColors}
                    colorHexMap={colorHexMap}
                    onChange={(newColors, newMap) => {
                      setSelectedColors(newColors);
                      if (newMap) setColorHexMap(newMap);
                    }}
                  />
                </div>
              </div>
            </div>

            {/* RIGHT COLUMN: Sidebar (Status, Organization, Merchandising) */}
            <div className="shopifySideCol">
              {/* Sidebar Card 1: Status */}
              <div className="shopifyCard">
                <h3 className="shopifyCardTitle">Status</h3>
                <select
                  name="status"
                  className="shopifySelect"
                  value={productStatus}
                  onChange={(e) => setProductStatus(e.target.value)}
                >
                  <option value="Active">Active (Visible on store)</option>
                  <option value="Draft">Draft (Hidden from store)</option>
                  <option value="Archived">Archived</option>
                </select>
                <p className="shopifyFieldHint">
                  {productStatus === "Active"
                    ? "This product is published and available for purchase."
                    : "This product is hidden from customers in your catalog."}
                </p>
              </div>

              {/* Sidebar Card 2: Organization */}
              <div className="shopifyCard">
                <h3 className="shopifyCardTitle">Product organization</h3>
                <div className="shopifyField">
                  <label className="shopifyLabel">Primary Category</label>
                  <select
                    name="category"
                    className="shopifySelect"
                    value={productCategory}
                    onChange={(e) => {
                      const newPrimary = e.target.value;
                      setProductCategory(newPrimary);
                      setAdditionalCategories((prev) => prev.filter((c) => normalizeCategory(c).toLowerCase() !== normalizeCategory(newPrimary).toLowerCase()));
                      const isCoord = newPrimary.toLowerCase().includes("coord") || newPrimary.toLowerCase().includes("co-ord");
                      const isKurti = newPrimary.toLowerCase().includes("kurti");
                      const isSuit3pc = newPrimary.toLowerCase().includes("3 piece") || newPrimary.toLowerCase().includes("suit");
                      if (isCoord && (!bottomOptions.length || bottomOptions.some((o) => o.name === "Shirt Only" || o.name === "With Plazo"))) {
                        setBottomOptions(DEFAULT_COORD_BOTTOM_OPTIONS);
                        setEnableBottomOptions(true);
                      } else if (isKurti && (!bottomOptions.length || bottomOptions.some((o) => o.name === "Complete 2-Piece Set"))) {
                        setBottomOptions(DEFAULT_KURTI_BOTTOM_OPTIONS);
                        setEnableBottomOptions(true);
                      } else if (isSuit3pc && (!bottomOptions.length || bottomOptions.some((o) => o.name === "Shirt Only" || o.name === "Complete 2-Piece Set"))) {
                        setBottomOptions(DEFAULT_SUIT_3PC_OPTIONS);
                        setEnableBottomOptions(true);
                      }
                    }}
                  >
                    {mainCategoryOptions.map((cat) => (
                      <option key={cat.slug} value={cat.name}>
                        {cat.name}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Multi-Category Selection & Category Pricing */}
                <div className="shopifyField" style={{ marginTop: "14px", paddingTop: "12px", borderTop: "1px solid #edf2ee" }}>
                  <label className="shopifyLabel">
                    Also Show In (Multiple Categories)
                    <span className="shopifyLabelHint">Show this product in other categories simultaneously</span>
                  </label>
                  <div style={{ display: "flex", flexDirection: "column", gap: "8px", marginTop: "8px" }}>
                    {mainCategoryOptions
                      .filter((cat) => normalizeCategory(cat.name).toLowerCase() !== normalizeCategory(productCategory).toLowerCase())
                      .map((cat) => {
                        const isChecked = additionalCategories.some((c) => normalizeCategory(c).toLowerCase() === normalizeCategory(cat.name).toLowerCase());
                        const overridePrice = categoryPrices[cat.name] ?? "";
                        return (
                          <div key={cat.slug} style={{ background: isChecked ? "#f0fdf4" : "#f9fafb", border: isChecked ? "1.5px solid #16a34a" : "1px solid #e5e7eb", borderRadius: "8px", padding: "10px 12px" }}>
                            <label style={{ display: "flex", alignItems: "center", gap: "8px", cursor: "pointer", fontSize: "13px", fontWeight: isChecked ? 650 : 500, color: "#111827", margin: 0 }}>
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setAdditionalCategories((prev) => [...prev, cat.name]);
                                  } else {
                                    setAdditionalCategories((prev) => prev.filter((c) => normalizeCategory(c).toLowerCase() !== normalizeCategory(cat.name).toLowerCase()));
                                    setCategoryPrices((prev) => {
                                      const copy = { ...prev };
                                      delete copy[cat.name];
                                      return copy;
                                    });
                                  }
                                }}
                                style={{ width: "16px", height: "16px", accentColor: "#16a34a" }}
                              />
                              <span>{cat.name}</span>
                            </label>
                            {isChecked && (
                              <div style={{ marginTop: "8px", paddingLeft: "24px" }}>
                                <label style={{ fontSize: "11.5px", color: "#4b5563", display: "block", marginBottom: "4px" }}>
                                  Display Price in {cat.name} ({getCurrencySymbol()}):
                                </label>
                                <input
                                  type="number"
                                  className="shopifyInput"
                                  style={{ padding: "6px 10px", fontSize: "12.5px", width: "100%", maxWidth: "220px", background: "#fff" }}
                                  value={overridePrice}
                                  placeholder={`Base: ${getCurrencySymbol()}${Number(productPrice || 0).toLocaleString()}`}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setCategoryPrices((prev) => ({
                                      ...prev,
                                      [cat.name]: val === "" ? "" : Math.max(0, Number(val)),
                                    }));
                                  }}
                                />
                                <p style={{ margin: "4px 0 0", fontSize: "11px", color: "#6b7280" }}>
                                  Leave empty to use base price ({getCurrencySymbol()}
                                  {Number(productPrice || 0).toLocaleString()}).
                                </p>
                              </div>
                            )}
                          </div>
                        );
                      })}
                  </div>
                </div>

                {!!productSubcategoryOptions.length && (
                  <div className="shopifyField">
                    <label className="shopifyLabel">Subcategory</label>
                    <select
                      name="subcategory"
                      className="shopifySelect"
                      defaultValue={editingProduct?.subcategory || productSubcategoryOptions[0]?.slug}
                    >
                      {productSubcategoryOptions.map((cat) => (
                        <option key={cat.slug} value={cat.slug}>
                          {cat.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="shopifyField">
                  <label className="shopifyLabel">
                    Collection
                    <span className="shopifyLabelHint">e.g. Summer &apos;26</span>
                  </label>
                  <input
                    name="collection"
                    className="shopifyInput"
                    defaultValue={editingProduct?.collection || ""}
                    placeholder="Summer Drop, Essentials..."
                  />
                </div>

                <div className="shopifyField">
                  <label className="shopifyLabel">
                    Tags
                    <span className="shopifyLabelHint">Comma-separated</span>
                  </label>
                  <input
                    name="tags"
                    className="shopifyInput"
                    defaultValue={Array.isArray(editingProduct?.tags) ? editingProduct.tags.join(", ") : ""}
                    placeholder="cotton, printed, seasonal"
                  />
                </div>
              </div>

              {/* Sidebar Card 3: Badges */}
              <div className="shopifyCard">
                <h3 className="shopifyCardTitle">Store Badges</h3>
                <div className="shopifyCheckboxList">
                  <label className="shopifyCheckboxLabel">
                    <input
                      type="checkbox"
                      checked={isNewProduct}
                      onChange={(e) => setIsNewProduct(e.target.checked)}
                    />
                    <div>
                      <b>New Arrival</b>
                      <span>Shows &quot;New&quot; tag on product card</span>
                    </div>
                  </label>
                  <label className="shopifyCheckboxLabel">
                    <input
                      type="checkbox"
                      checked={isBestsellerProduct}
                      onChange={(e) => setIsBestsellerProduct(e.target.checked)}
                    />
                    <div>
                      <b>Bestseller</b>
                      <span>Shows &quot;Bestseller&quot; highlight badge</span>
                    </div>
                  </label>
                </div>
              </div>

              {/* Sidebar Card 4: Video Showcase */}
              <div className="shopifyCard">
                <h3 className="shopifyCardTitle">Showcase Video / Reel (Optional)</h3>
                <p className="shopifyCardSubtitle">Embed a showcase video on the product page</p>
                <input
                  name="instagramVideoUrl"
                  type="url"
                  className="shopifyInput"
                  defaultValue={editingProduct?.instagramVideoUrl || editingProduct?.cost_breakdown?.metadata?.instagramVideoUrl || ""}
                  placeholder="https://www.instagram.com/reel/..."
                />
              </div>

              {/* Sidebar Card 5: Search engine listing */}
              <div className="shopifyCard">
                <h3 className="shopifyCardTitle">Search Engine (SEO)</h3>
                <div className="shopifySeoPreview">
                  <span className="seoUrl">https://store.example.com › product › ...</span>
                  <b className="seoTitle">{editingProduct?.name || "Product Title — CommerceOS"}</b>
                  <p className="seoDesc">
                    {editingProduct?.seoDescription || "Manage multi-channel catalog listings across your CommerceOS store."}
                  </p>
                </div>
                <div className="shopifyField">
                  <label className="shopifyLabel">Page Title</label>
                  <input
                    name="seoTitle"
                    maxLength="70"
                    className="shopifyInput"
                    defaultValue={editingProduct?.seoTitle || ""}
                    placeholder="Leave blank to auto-use product title"
                  />
                </div>
                <div className="shopifyField">
                  <label className="shopifyLabel">Meta Description</label>
                  <textarea
                    name="seoDescription"
                    rows="2"
                    maxLength="160"
                    className="shopifyTextarea"
                    defaultValue={editingProduct?.seoDescription || ""}
                    placeholder="Brief summary for Google search..."
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Bottom Sticky Action Bar on mobile/scroll */}
          <div className="shopifyBottomBar">
            <button
              type="button"
              className="shopifyBtnSecondary"
              onClick={closeProductForm}
              disabled={productSaving}
            >
              Discard
            </button>
            <button
              type="submit"
              className="shopifyBtnPrimary"
              disabled={productSaving}
            >
              {productSaving ? (
                <>
                  <Loader2 size={16} className="animate-spin" />
                  <span>Saving Product...</span>
                </>
              ) : editingProduct ? (
                "Update Product"
              ) : (
                "Save Product"
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
