"use client";

import { Info, Package, X } from "lucide-react";
import { getCurrencySymbol } from "../../lib/formatCurrency";

export function escapeCsvCell(value) {
  let text = String(value ?? "");
  if (/^[\s]*[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export function HelpHint({ text }) {
  return (
    <span className="helpHint" tabIndex="0" role="note" aria-label={text} data-tooltip={text}>
      <Info />
    </span>
  );
}

export function clampPercent(value) {
  const number = Number(value || 0);
  return Math.max(0, Math.min(100, Number.isFinite(number) ? number : 0));
}

export function getUnifiedProductDetails(product) {
  const description = String(product?.description || "").trim();
  const fabricDetails = String(product?.fabricDetails || product?.cost_breakdown?.metadata?.fabricDetails || "").trim();
  const careInstructions = String(product?.careInstructions || product?.cost_breakdown?.metadata?.careInstructions || "").trim();
  const sections = [description];

  if (fabricDetails && !description.includes(fabricDetails)) sections.push(`## Fabric & material\n${fabricDetails}`);
  if (careInstructions && !description.includes(careInstructions)) sections.push(`## Care instructions\n${careInstructions}`);

  return sections.filter(Boolean).join("\n\n");
}

export function productCollection(product) {
  return product?.collection || product?.rawCollection || product?.subcategory || "Online Store";
}

export function productStatus(product) {
  if (String(product?.status || "").toLowerCase().includes("archived")) return "Archived";
  if (String(product?.status || "").toLowerCase().includes("draft")) return "Draft";
  if (Number(product?.stock || 0) <= 0) return "Out of stock";
  return product?.unlisted ? "Unlisted" : "Active";
}

export function productVariants(product) {
  const sizes = Array.isArray(product?.sizes) && product.sizes.length ? product.sizes : ["S", "M", "L"];
  const colors = Array.isArray(product?.colors) && product.colors.length ? product.colors : ["Default"];
  const totalStock = Number(product?.stock || 0);
  const count = Math.max(1, sizes.length * colors.length);
  const savedVariants = Array.isArray(product?.variants) ? product.variants : [];
  const savedSum = savedVariants.reduce((sum, v) => sum + Number(v?.stock || 0), 0);
  const useSavedStock = savedVariants.length > 0 && savedSum === totalStock;

  return sizes.flatMap((size, sizeIndex) =>
    colors.map((color, colorIndex) => {
      const matched = savedVariants.find(
        (v) =>
          String(v?.size || "").toLowerCase() === String(size).toLowerCase() &&
          String(v?.color || "").toLowerCase() === String(color).toLowerCase()
      );
      const defaultStock = Math.max(
        0,
        Math.floor(totalStock / count) + (sizeIndex === 0 && colorIndex === 0 ? totalStock % count : 0)
      );
      return {
        id: `${product?.id}-${size}-${color}`,
        size,
        color,
        sku:
          matched?.sku ||
          `${product?.sku || product?.articleNumber || `BST-${product?.id}`}-${size}-${color}`
            .replace(/\s+/g, "-")
            .toUpperCase(),
        stock: useSavedStock && matched ? Math.max(0, Number(matched.stock || 0)) : defaultStock,
        low: Number(matched?.low ?? product?.lowStockThreshold ?? 5),
        image: matched?.image || product?.colorImages?.[color]?.[0] || product?.image || "",
      };
    })
  );
}

export function VisualBars({ title, subtitle, items = [], format = (value) => value, compact = false }) {
  const max = Math.max(1, ...items.map((item) => Math.abs(Number(item.value || 0))));
  const total = items.reduce((sum, item) => sum + Math.abs(Number(item.value || 0)), 0);

  return (
    <section className={`adminVisualCard ${compact ? "compact" : ""}`}>
      <div className="adminVisualHead">
        <div>
          <h3>{title}</h3>
          {subtitle && <p>{subtitle}</p>}
        </div>
      </div>
      <div className="visualBarList">
        {items.map((item, index) => {
          const val = Math.abs(Number(item.value || 0));
          const width = clampPercent((val / max) * 100);
          const percent = total > 0 ? Math.round((val / total) * 100) : 0;
          return (
            <div className="visualBarRow" key={`${item.label}-${index}`}>
              <div className="barInfo">
                <div className="barLabelGroup">
                  <i className="barDot" style={{ background: item.color || "#1d6840" }} />
                  <span className="barLabel">{item.label}</span>
                </div>
                <div className="barValues">
                  <span className="barPercent">{percent}%</span>
                  <b className="barVal">{format(item.value)}</b>
                </div>
              </div>
              <div className="barTrack">
                <i style={{ "--bar-width": `${width}%`, "--bar-color": item.color || "#1d6840" }} />
              </div>
            </div>
          );
        })}
        {!items.length && <p className="visualEmpty">No data yet.</p>}
      </div>
    </section>
  );
}

export function VisualDonut({ title, subtitle, items = [], centerLabel = "", centerValue = "" }) {
  const validItems = items.filter((item) => Number(item.value || 0) > 0);
  const total = validItems.reduce((sum, item) => sum + Number(item.value || 0), 0);

  const size = 180;
  const strokeWidth = 20;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const gapDeg = validItems.length > 1 ? 3 : 0;
  const gapFraction = gapDeg / 360;
  const totalGap = gapFraction * validItems.length;
  const usable = Math.max(0, 1 - totalGap);
  let cursor = 0;

  return (
    <section className="adminVisualCard">
      <div className="adminVisualHead">
        <div>
          <h3>{title}</h3>
          {subtitle && <p>{subtitle}</p>}
        </div>
      </div>
      <div className="visualDonutWrap">
        <div className="svgDonutContainer">
          <div className="donutGlow" />
          <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="svgDonut">
            <circle
              cx={size / 2}
              cy={size / 2}
              r={radius}
              fill="none"
              stroke="#edf2ed"
              strokeWidth={strokeWidth}
            />
            {total > 0 &&
              validItems.map((item, index) => {
                const val = Number(item.value || 0);
                const fraction = (val / total) * usable;
                const dashLen = fraction * circumference;
                const gapLen = circumference - dashLen;
                const offset = -(cursor * circumference) - gapFraction * circumference * index;
                cursor += fraction;

                return (
                  <circle
                    key={index}
                    cx={size / 2}
                    cy={size / 2}
                    r={radius}
                    fill="none"
                    stroke={item.color || "#1d6840"}
                    strokeWidth={strokeWidth}
                    strokeDasharray={`${dashLen} ${gapLen}`}
                    strokeDashoffset={offset}
                    strokeLinecap="butt"
                    className="donutSegment"
                  />
                );
              })}
          </svg>
          <div className="donutCenterContent">
            <span className="donutCenterValue">{centerValue}</span>
            <small className="donutCenterLabel">{centerLabel}</small>
          </div>
        </div>
        <div className="visualLegend">
          {validItems.map((item, index) => {
            const val = Number(item.value || 0);
            const percent = total > 0 ? Math.round((val / total) * 100) : 0;
            return (
              <div key={`${item.label}-${index}`} className="legendItem">
                <div className="legendLabelGroup">
                  <i style={{ background: item.color || "#1d6840" }} />
                  <span>{item.label}</span>
                </div>
                <div className="legendValueGroup">
                  <span className="legendPercent">{percent}%</span>
                  <b>{item.value}</b>
                </div>
                <div className="legendMiniTrack">
                  <div className="legendMiniFill" style={{ width: `${percent}%`, background: item.color || "#1d6840" }} />
                </div>
              </div>
            );
          })}
          {!validItems.length && <p className="visualEmpty">No data yet.</p>}
        </div>
      </div>
    </section>
  );
}

export function VisualProgress({ label, value, helper, color = "#1d6840" }) {
  return (
    <div className="visualProgress">
      <div>
        <span>{label}</span>
        <b>{clampPercent(value)}%</b>
      </div>
      <i>
        <em style={{ width: `${clampPercent(value)}%`, background: color }} />
      </i>
      {helper && <small>{helper}</small>}
    </div>
  );
}

export function EmptyState({
  icon: Icon = Package,
  title = "No items found",
  description = "There are no records matching your current filter criteria.",
  actionText,
  onAction,
}) {
  return (
    <div className="unifiedEmptyState">
      <div className="emptyStateIcon">
        <Icon />
      </div>
      <h3>{title}</h3>
      {description && <p>{description}</p>}
      {actionText && onAction && (
        <button type="button" className="emptyStateAction" onClick={onAction}>
          {actionText}
        </button>
      )}
    </div>
  );
}

export function TableDensityToggle({ density, onChange }) {
  return (
    <div className="tableDensityToggle" title="Table Row Density">
      <button
        type="button"
        className={density === "comfortable" ? "active" : ""}
        onClick={() => onChange("comfortable")}
      >
        Comfortable
      </button>
      <button type="button" className={density === "compact" ? "active" : ""} onClick={() => onChange("compact")}>
        Compact
      </button>
    </div>
  );
}

export function ConfirmModal({
  isOpen,
  title = "Confirm Action",
  message,
  confirmText = "Confirm",
  cancelText = "Cancel",
  isDanger = false,
  onConfirm,
  onClose,
}) {
  if (!isOpen) return null;
  return (
    <div className="confirmModalOverlay" onClick={onClose}>
      <div className="confirmModalCard" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={title}>
        <div className="confirmModalHead">
          <h3>{title}</h3>
          <button type="button" onClick={onClose} aria-label="Close modal">
            <X />
          </button>
        </div>
        <p className="confirmModalMessage">{message}</p>
        <div className="confirmModalActions">
          <button type="button" className="confirmCancelBtn" onClick={onClose}>
            {cancelText}
          </button>
          <button
            type="button"
            className={isDanger ? "confirmDangerBtn" : "confirmPrimaryBtn"}
            onClick={() => {
              if (onConfirm) onConfirm();
              onClose();
            }}
          >
            {confirmText}
          </button>
        </div>
      </div>
    </div>
  );
}

export function parseCSVRows(text) {
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  if (lines.length < 2) return [];
  const headers = lines[0].split(",").map((h) => h.replace(/^"|"$/g, "").trim().toLowerCase());

  return lines.slice(1).map((line) => {
    const cells = [];
    let current = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      if (char === '"') inQuotes = !inQuotes;
      else if (char === "," && !inQuotes) {
        cells.push(current.trim().replace(/^"|"$/g, ""));
        current = "";
      } else {
        current += char;
      }
    }
    cells.push(current.trim().replace(/^"|"$/g, ""));

    const getVal = (possibleHeaders) => {
      const index = headers.findIndex((h) => possibleHeaders.includes(h));
      return index !== -1 ? cells[index] : "";
    };

    const name = getVal(["title", "name", "product name", "product"]);
    const priceStr = getVal(["price", "retail price", "unit price"]);
    const price = Math.max(0, Number(priceStr) || 0);
    const stockStr = getVal(["stock", "inventory", "qty", "quantity"]);
    const stock = Math.max(0, Number(stockStr) || 0);
    const sku = getVal(["sku", "article number", "code"]);
    const category = getVal(["category", "collection"]) || "General";

    let isValid = true;
    let error = "";

    if (!name) {
      isValid = false;
      error = "Missing product title";
    } else if (!priceStr || price <= 0) {
      isValid = false;
      error = "Invalid/Zero price";
    } else if (Number(stockStr) < 0) {
      isValid = false;
      error = "Negative stock value";
    }

    return { name, price, stock, sku, category, isValid, error };
  });
}

export function CSVImportModal({ isOpen, file, rows = [], onConfirmImport, onClose, importing = false, error = "" }) {
  if (!isOpen || !file) return null;

  const validRows = rows.filter((r) => r.isValid);
  const invalidRows = rows.filter((r) => !r.isValid);

  return (
    <div className="adminModalOverlay" onClick={() => !importing && onClose()}>
      <div className="csvModalCard" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="CSV Batch Import Report">
        <div className="confirmModalHead">
          <div>
            <h3>CSV Batch Import Report</h3>
            <small className="trackingNumber">
              {file.name} · {rows.length} rows parsed
            </small>
          </div>
          <button type="button" disabled={importing} onClick={onClose} aria-label="Close CSV import">
            <X />
          </button>
        </div>

        <div className="csvSummaryStrip">
          <div className="statusBadge active">
            <b>{validRows.length}</b> Ready to import
          </div>
          {invalidRows.length > 0 && (
            <div className="statusBadge cancelled">
              <b>{invalidRows.length}</b> Validation errors
            </div>
          )}
        </div>
        {error && (
          <div className="adminErrorBanner" style={{ marginBottom: "10px" }}>
            {error}
          </div>
        )}

        <div className="adminTableWrap csvPreviewTable">
          <table className="adminTable">
            <thead>
              <tr>
                <th>Row</th>
                <th>Product</th>
                <th>SKU</th>
                <th>Price</th>
                <th>Stock</th>
                <th>Validation</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={index} className={row.isValid ? "" : "invalidCsvRow"}>
                  <td>
                    <b>#{index + 1}</b>
                  </td>
                  <td>
                    <b>{row.name || "—"}</b>
                  </td>
                  <td>{row.sku || "—"}</td>
                  <td>
                    {row.price ? (
                      `${getCurrencySymbol()}${Number(row.price).toLocaleString()}`
                    ) : (
                      <span className="expenseAmount">Invalid price</span>
                    )}
                  </td>
                  <td>{row.stock ?? 0} units</td>
                  <td>
                    {row.isValid ? (
                      <span className="statusBadge active">Valid</span>
                    ) : (
                      <span className="statusBadge cancelled">{row.error}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="confirmModalActions">
          <button type="button" className="confirmCancelBtn" disabled={importing} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="confirmPrimaryBtn"
            disabled={validRows.length === 0 || importing}
            onClick={() => onConfirmImport(validRows)}
          >
            {importing ? "Importing..." : `Import ${validRows.length} Valid Product${validRows.length === 1 ? "" : "s"}`}
          </button>
        </div>
      </div>
    </div>
  );
}
