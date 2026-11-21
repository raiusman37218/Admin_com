import { getCurrencySymbol } from "./formatCurrency";

const STANDARD_ITEM_SIZES = ["XS", "S", "M", "L", "XL", "XXL", "FREE SIZE", "STD", "STANDARD"];

export function isCustomItemSize(size = "") {
  const value = String(size || "").trim().toUpperCase();
  return !value || !STANDARD_ITEM_SIZES.includes(value);
}

export function normalizeOrderItems(order) {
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
  if (rawItems.length) {
    return rawItems.map((item, index) => {
      const itemTitle = item.title || item.name || item.product_name || `Item ${index + 1}`;
      return {
        id: item.id || item.product_id || `item-${index + 1}`,
        productId: item.product_id || item.productId || "",
        product_id: item.product_id || item.productId || "",
        name: itemTitle,
        title: itemTitle,
        sku: item.article_number || item.sku || item.articleNumber || "",
        quantity: Math.max(1, Number(item.quantity || item.qty || 1)),
        price: Number(
          item.unit_price_pkr ||
            item.price ||
            item.price_pkr ||
            (item.line_total_pkr && item.quantity ? item.line_total_pkr / item.quantity : item.total_pkr) ||
            0
        ),
        size: String(item.size || "").trim(),
        color: String(item.color || "").trim(),
        imageUrl: item.image_url || item.image || item.imageUrl || "",
      };
    });
  }
  return [
    {
      id: "fallback",
      name: "Order items",
      title: "Order items",
      sku: order?.id || "",
      quantity: 1,
      price: Number(order?.total || 0),
      size: "",
      color: "",
    },
  ];
}

export function orderMoney(order = {}, overrides = {}) {
  const amount = (value) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  };
  const raw = order.raw || {};
  const storedTotal = amount(order.total) ?? amount(raw.total_order_value_pkr) ?? amount(raw.total_pkr) ?? 0;
  const delivery =
    amount(overrides.delivery) ??
    amount(order.deliveryCharges) ??
    amount(raw.delivery_charges_pkr) ??
    amount(raw.delivery_pkr) ??
    0;

  const editedItems = Array.isArray(overrides.items) ? overrides.items : null;
  const editedSubtotal = editedItems
    ? editedItems.reduce((sum, item) => sum + Number(item.price || 0) * Math.max(1, Number(item.quantity || 1)), 0)
    : 0;
  const useEdited = Boolean(editedItems) && editedSubtotal > 0;

  const total = useEdited ? editedSubtotal + delivery : storedTotal;
  const subtotal = useEdited ? editedSubtotal : Math.max(0, storedTotal - delivery);
  const advance = Math.min(total, amount(overrides.advance) ?? amount(order.amountPayableInAdvance) ?? 0);
  const cod = Math.max(0, total - advance);

  const bookedCod = amount(order.amountPayableOnDelivery) ?? amount(raw.amount_payable_on_delivery_pkr);

  return {
    subtotal,
    delivery,
    total,
    advance,
    cod,
    bookedCod: bookedCod === null ? cod : bookedCod,
    codMismatch: bookedCod !== null && Math.abs(bookedCod - cod) >= 1,
    isPrepaid: total > 0 && cod === 0,
    isFullyAdvanced: total > 0 && advance >= total,
    hasAdvance: advance > 0,
  };
}

export function generateBulkOrdersPdf({ orders = [], type = "stitching" }) {
  if (!orders.length) return;
  const printWindow = window.open("", "_blank", "width=850,height=950");
  if (!printWindow) {
    alert("Please allow popups to generate and print PDF.");
    return;
  }

  const escapeHtml = (str = "") =>
    String(str || "").replace(/[&<>"]/g, (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
      })[char]
    );

  let htmlContent = "";

  if (type === "stitching") {
    htmlContent = orders
      .map((order, orderIndex) => {
        const items = normalizeOrderItems(order);
        const customNotes = (order.notes || order.internalNotes || "").trim();

        const itemsHtml = items
          .map((item, itIdx) => {
            const qty = Number(item.quantity || 1);
            const rawSize = String(item.size || "Standard").trim();
            const isCustom =
              !rawSize ||
              rawSize.toLowerCase().includes("custom") ||
              rawSize.toUpperCase() === "C" ||
              isCustomItemSize(rawSize);
            const displaySize = isCustom ? "C (Custom)" : rawSize;
            const articleNo =
              item.articleNumber ||
              item.article_number ||
              item.sku ||
              (item.id && !String(item.id).startsWith("manual") ? `BST-${item.id}` : "—");
            const colorText = item.color ? String(item.color).trim() : "";

            return `
          <div class="stitchingArticleRow">
            <div class="articleDetails">
              <div class="articleTitleRow">
                <span class="articleIndex">#${itIdx + 1}</span>
                <span class="articleName">${escapeHtml(item.name || item.title)}</span>
              </div>
              <div class="articleMetaRow">
                <span class="articleMetaItem"><b>Article No:</b> ${escapeHtml(articleNo)}</span>
                ${colorText ? `<span class="articleMetaItem"><b>Color:</b> ${escapeHtml(colorText)}</span>` : ""}
                ${qty > 1 ? `<span class="articleMetaItem"><b>Qty:</b> ${qty}</span>` : ""}
              </div>
            </div>
            <div class="articleSizeBox">
              <span class="sizeLabel">SIZE</span>
              <span class="sizeValue">${escapeHtml(displaySize)}</span>
            </div>
          </div>
        `;
          })
          .join("");

        const isCustomOrder =
          items.some((it) => {
            const s = String(it.size || "").trim();
            return !s || s.toLowerCase().includes("custom") || s.toUpperCase() === "C" || isCustomItemSize(s);
          }) || Boolean(customNotes);

        return `
        <div class="stitchingPage ${orderIndex < orders.length - 1 ? "pageBreak" : ""}">
          <div class="stitchingSlipCard">
            <div class="slipHeader">
              <div>
                <span class="brandName">COMMERCEOS</span>
                <span class="slipBadge">STITCHING SLIP</span>
              </div>
              <div class="orderIdBlock">
                <span class="orderIdText">${escapeHtml(order.id)}</span>
                <span class="orderDateText">${escapeHtml(order.date || "")}</span>
              </div>
            </div>

            <div class="slipCustomerBar">
              <div>
                <span class="barLabel">Customer Name</span>
                <b class="barValue">${escapeHtml(order.customer || "—")}</b>
                ${order.phone ? `<span class="barPhone">📞 ${escapeHtml(order.phone)}</span>` : ""}
              </div>
              <div style="text-align:right;">
                <span class="barLabel">Order ID</span>
                <b class="barValue" style="color:#166534;">${escapeHtml(order.id)}</b>
              </div>
            </div>

            <div class="slipArticlesList">
              ${itemsHtml}
            </div>

            ${
              isCustomOrder && customNotes
                ? `
              <div class="customInstructionsBox">
                <div class="customInstructionsHead">✂️ CUSTOM STITCHING INSTRUCTIONS:</div>
                <div class="customInstructionsBody">${escapeHtml(customNotes)}</div>
              </div>
            `
                : ""
            }

            <div class="slipFooter">
              <span>CommerceOS Production · ${escapeHtml(order.id)}</span>
              <span>Printed: ${new Date().toLocaleString("en-PK", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</span>
            </div>
          </div>
        </div>
      `;
      })
      .join("");
  } else if (type === "batch_sheet") {
    const totalSuits = orders.reduce((sum, o) => {
      const items = normalizeOrderItems(o);
      return sum + items.reduce((s, it) => s + Number(it.quantity || 1), 0);
    }, 0);

    const rowsHtml = orders
      .flatMap((o, orderIdx) => {
        const items = normalizeOrderItems(o);
        const notes = (o.notes || o.internalNotes || "").trim();

        return items.map((it, itIdx) => {
          const rawSize = String(it.size || "Custom").trim();
          const isCustom =
            !["XS", "S", "M", "L", "XL", "XXL", "Free Size"].includes(rawSize) || rawSize.toLowerCase().includes("custom");

          return `<tr>
          <td style="text-align:center;font-weight:bold;">${orderIdx + 1}.${itIdx + 1}</td>
          <td><b>${escapeHtml(o.id)}</b><br/><small style="color:#64748b;">${escapeHtml(o.date || "")}</small></td>
          <td><b>${escapeHtml(o.customer)}</b><br/><small style="color:#475569;">📍 ${escapeHtml(o.city || "—")}</small></td>
          <td>
            <b style="font-size:14px;color:#0f172a;">${escapeHtml(it.name)}</b>
            ${it.sku ? `<br/><code style="font-size:10px;color:#64748b;">${escapeHtml(it.sku)}</code>` : ""}
          </td>
          <td style="text-align:center;">
            <span class="batchSizeBadge ${isCustom ? "customBadge" : ""}">${escapeHtml(rawSize)}</span>
          </td>
          <td>${escapeHtml(it.color || "Standard")}</td>
          <td style="text-align:center;font-weight:bold;font-size:14px;">${Number(it.quantity || 1)}</td>
          <td style="font-size:12px;color:#713f12;background:#fefce8;max-width:240px;line-height:1.35;">
            ${notes ? `<b>⚠️</b> ${escapeHtml(notes)}` : `<span style="color:#94a3b8;">Standard stitch</span>`}
          </td>
          <td style="text-align:center;font-size:11px;">[ &nbsp; ] Cut<br/>[ &nbsp; ] Stitch</td>
        </tr>`;
        });
      })
      .join("");

    htmlContent = `
      <div class="manifestContainer">
        <header class="manifestHeader">
          <div>
            <h1>COMMERCEOS</h1>
            <p>🧵 DAILY PRODUCTION CUTTING &amp; STITCHING BATCH SHEET</p>
          </div>
          <div style="text-align:right;">
            <p><b>Batch Date:</b> ${new Date().toLocaleString("en-PK")}</p>
            <p><b>Total Orders:</b> ${orders.length} &nbsp;|&nbsp; <b>Total Suits to Stitch:</b> ${totalSuits}</p>
          </div>
        </header>

        <div class="manifestSummary" style="grid-template-columns: repeat(3, 1fr);">
          <div class="statBox"><span>Total Selected Orders</span><b>${orders.length} Orders</b></div>
          <div class="statBox" style="background:#ecfdf5;border-color:#a7f3d0;">
            <span style="color:#065f46;">Total Production Suits</span>
            <b style="color:#065f46;font-size:20px;">${totalSuits} Suits</b>
          </div>
          <div class="statBox">
            <span>Production Master</span>
            <b>Workshop Master Cut</b>
          </div>
        </div>

        <table class="manifestTable">
          <thead>
            <tr>
              <th style="width:35px;text-align:center;">#</th>
              <th style="width:90px;">Order Ref</th>
              <th style="width:120px;">Customer</th>
              <th>Suit / Article Title</th>
              <th style="width:75px;text-align:center;">Size</th>
              <th style="width:90px;">Color</th>
              <th style="width:45px;text-align:center;">Qty</th>
              <th>Master Tailor Customization Instructions</th>
              <th style="width:85px;text-align:center;">Workshop Sign</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>

        <div style="margin-top:40px;display:flex;justify-content:space-between;font-size:13px;color:#475569;border-top:1px dashed #cbd5e1;padding-top:20px;">
          <div>Master Cutter Signature: ___________________</div>
          <div>Stitching Incharge Signature: ___________________</div>
          <div>Final QA Approval: ___________________</div>
        </div>
      </div>
    `;
  } else if (type === "manifest") {
    const totalCod = orders.reduce((sum, o) => sum + orderMoney(o).cod, 0);
    const totalAdvance = orders.reduce((sum, o) => sum + orderMoney(o).advance, 0);
    const totalValue = orders.reduce((sum, o) => sum + orderMoney(o).total, 0);

    const rowsHtml = orders
      .map((o, idx) => {
        const items = normalizeOrderItems(o);
        const itemsText = items
          .map(
            (it) =>
              `${escapeHtml(it.name)} ${[it.size, it.color].filter(Boolean).length ? `(${escapeHtml([it.size, it.color].filter(Boolean).join("/"))})` : ""} × ${it.quantity}`
          )
          .join("<br/>");
        const { advance: adv, cod } = orderMoney(o);

        return `<tr>
        <td style="text-align:center;">${idx + 1}</td>
        <td><b>${escapeHtml(o.id)}</b><br/><small style="color:#64748b;">${escapeHtml(o.date || "")}</small></td>
        <td><b>${escapeHtml(o.customer)}</b><br/><small style="color:#2563eb;">📞 ${escapeHtml(o.phone || "")}</small></td>
        <td><b>${escapeHtml(o.city || "—")}</b><br/><small style="color:#475569;font-size:11px;">${escapeHtml(o.address || "")}</small></td>
        <td style="font-size:12px;">${itemsText}</td>
        <td><b>${escapeHtml(o.deliveryMethod || "PostEx")}</b>${o.tracking ? `<br/><code style="background:#f1f5f9;padding:2px 4px;border-radius:3px;font-size:11px;">${escapeHtml(o.tracking)}</code>` : ""}</td>
        <td style="text-align:right;">${getCurrencySymbol()}${adv.toLocaleString()}</td>
        <td style="text-align:right;font-weight:bold;color:#166534;">${getCurrencySymbol()}${cod.toLocaleString()}</td>
      </tr>`;
      })
      .join("");

    htmlContent = `
      <div class="manifestContainer">
        <header class="manifestHeader">
          <div>
            <h1>CommerceOS</h1>
            <p>Dispatch Manifest &amp; Courier Handover Sheet</p>
          </div>
          <div style="text-align:right;">
            <p><b>Date:</b> ${new Date().toLocaleString("en-PK")}</p>
            <p><b>Total Orders:</b> ${orders.length}</p>
          </div>
        </header>

        <div class="manifestSummary">
          <div class="statBox"><span>Selected Orders</span><b>${orders.length}</b></div>
          <div class="statBox"><span>Total Order Value</span><b>${getCurrencySymbol()}${totalValue.toLocaleString()}</b></div>
          <div class="statBox"><span>Advance Paid</span><b>${getCurrencySymbol()}${totalAdvance.toLocaleString()}</b></div>
          <div class="statBox" style="background:#ecfdf5;border-color:#a7f3d0;">
            <span style="color:#065f46;">Total COD To Collect</span>
            <b style="color:#065f46;font-size:18px;">${getCurrencySymbol()}${totalCod.toLocaleString()}</b>
          </div>
        </div>

        <table class="manifestTable">
          <thead>
            <tr>
              <th style="width:30px;">#</th>
              <th>Order Ref</th>
              <th>Customer</th>
              <th>Destination</th>
              <th>Ordered Items</th>
              <th>Courier &amp; Tracking</th>
              <th style="text-align:right;">Advance</th>
              <th style="text-align:right;">COD Collectible</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
          <tfoot>
            <tr style="background:#f8fafc;font-weight:bold;">
              <td colspan="6" style="text-align:right;">GRAND TOTAL:</td>
              <td style="text-align:right;">${getCurrencySymbol()}${totalAdvance.toLocaleString()}</td>
              <td style="text-align:right;color:#166534;font-size:15px;">${getCurrencySymbol()}${totalCod.toLocaleString()}</td>
            </tr>
          </tfoot>
        </table>

        <div style="margin-top:40px;display:flex;justify-content:space-between;font-size:13px;color:#475569;border-top:1px dashed #cbd5e1;padding-top:20px;">
          <div>Handed Over By: ___________________</div>
          <div>Courier Rider Signature: ___________________</div>
          <div>Rider Name &amp; Phone: ___________________</div>
        </div>
      </div>
    `;
  } else {
    const isCompact = type === "packing_slip";

    htmlContent = orders
      .map((order, orderIndex) => {
        const items = normalizeOrderItems(order);
        const { total, subtotal, delivery, advance, cod } = orderMoney(order);

        const itemsRows = items
          .map((item) => {
            const qty = Number(item.quantity || 1);
            const price = Number(item.price || 0);
            const lineTotal = qty * price;
            const variantDetails = [
              item.sku,
              item.size ? `Size: ${item.size}` : "",
              item.color ? `Color: ${item.color}` : "",
            ]
              .filter(Boolean)
              .join(" | ");

            return `<tr>
          <td>
            <b style="font-size:14px;">${escapeHtml(item.name)}</b>
            ${variantDetails ? `<small style="display:block;color:#64748b;font-size:12px;margin-top:3px;">${escapeHtml(variantDetails)}</small>` : ""}
          </td>
          <td style="text-align:center;font-weight:bold;font-size:14px;">${qty}</td>
          ${!isCompact ? `<td style="text-align:right;">${getCurrencySymbol()}${price.toLocaleString()}</td><td style="text-align:right;font-weight:bold;font-size:14px;">${getCurrencySymbol()}${lineTotal.toLocaleString()}</td>` : ""}
        </tr>`;
          })
          .join("");

        return `
        <div class="orderPage ${orderIndex < orders.length - 1 ? "pageBreak" : ""}">
          <header class="orderHeader">
            <div>
              <h1>CommerceOS</h1>
              <p style="margin:2px 0 0 0;font-size:12px;color:#64748b;">Official Store</p>
              <p style="margin:4px 0 0 0;font-size:12px;color:#166534;font-weight:bold;letter-spacing:0.05em;">${isCompact ? "📦 WAREHOUSE PACKING SLIP" : "📄 CUSTOMER INVOICE / ORDER RECEIPT"}</p>
            </div>
            <div style="text-align:right;">
              <h2 style="margin:0;color:#173d29;font-size:22px;">${escapeHtml(order.id)}</h2>
              <p style="margin:2px 0;font-size:12px;color:#64748b;">Date: ${escapeHtml(order.date || "")}</p>
              <p style="margin:2px 0;font-size:12px;color:#334155;"><b>Status:</b> ${escapeHtml(order.postexStatus || order.status || "Confirmed")}</p>
              <span style="display:inline-block;padding:2px 8px;border-radius:4px;font-size:11px;background:#f1f5f9;color:#334155;">
                ${escapeHtml(order.source || "Storefront")}
              </span>
            </div>
          </header>

          <div class="gridTwo">
            <div class="infoBox">
              <b>Customer Information</b>
              <p style="margin:6px 0 2px 0;font-size:14px;font-weight:bold;color:#0f172a;">${escapeHtml(order.customer)}</p>
              <p style="margin:2px 0;font-size:13px;color:#2563eb;">📞 ${escapeHtml(order.phone || "No phone")}</p>
              ${order.email ? `<p style="margin:2px 0;font-size:12px;color:#64748b;">✉️ ${escapeHtml(order.email)}</p>` : ""}
            </div>
            <div class="infoBox">
              <b>Shipping &amp; Delivery Details</b>
              <p style="margin:6px 0 2px 0;font-size:13px;color:#0f172a;"><b>📍 City:</b> ${escapeHtml(order.city || "—")}</p>
              <p style="margin:2px 0;font-size:12px;color:#475569;line-height:1.4;">${escapeHtml(order.address || "No address provided")}</p>
              <p style="margin:4px 0 0 0;font-size:12px;"><b>Delivery via:</b> ${escapeHtml(order.deliveryMethod || "PostEx")}</p>
              ${order.tracking ? `<p style="margin:2px 0 0 0;font-size:12px;color:#166534;font-weight:bold;">🚚 Tracking #: ${escapeHtml(order.tracking)}</p>` : ""}
            </div>
          </div>

          <table class="itemsTable">
            <thead>
              <tr>
                <th>Ordered Item &amp; Variants</th>
                <th style="width:60px;text-align:center;">Qty</th>
                ${!isCompact ? `<th style="width:120px;text-align:right;">Unit Price</th><th style="width:130px;text-align:right;">Total</th>` : ""}
              </tr>
            </thead>
            <tbody>
              ${itemsRows}
            </tbody>
          </table>

          ${
            !isCompact
              ? `
            <div class="financialSummary">
              <div class="totalsTable">
                <div><span>Products Subtotal:</span><span>${getCurrencySymbol()}${subtotal.toLocaleString()}</span></div>
                <div><span>Delivery Charges:</span><span>${delivery > 0 ? `${getCurrencySymbol()}${delivery.toLocaleString()}` : "Free Delivery"}</span></div>
                <div style="border-top:2px solid #cbd5e1;padding-top:6px;font-size:15px;font-weight:bold;color:#0f172a;">
                  <span>Total Order Value:</span><span>${getCurrencySymbol()}${total.toLocaleString()}</span>
                </div>
                ${
                  advance > 0
                    ? `
                  <div style="color:#166534;font-weight:600;">
                    <span>Advance Payment Received:</span><span>- ${getCurrencySymbol()}${advance.toLocaleString()}</span>
                  </div>
                `
                    : ""
                }
                <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:6px;padding:8px 10px;margin-top:8px;font-size:15px;font-weight:bold;color:#166534;">
                  <span>COD Amount to Pay:</span>
                  <span>${cod === 0 ? `PAID IN ADVANCE (${getCurrencySymbol()}0)` : `${getCurrencySymbol()}${cod.toLocaleString()}`}</span>
                </div>
              </div>
            </div>
          `
              : `
            <div style="margin-top:16px;padding:12px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
              <b style="font-size:12px;color:#334155;">Packaging Checklist:</b>
              <p style="margin:4px 0 0 0;font-size:12px;color:#475569;line-height:1.4;">
                ✓ Ensure items matching size and color are packed correctly.<br/>
                ✓ Include brand tags &amp; care instructions card.<br/>
                ✓ Seal parcel securely before handing over to courier rider.
              </p>
            </div>
          `
          }

          ${
            order.notes || order.internalNotes
              ? `
            <div class="notesBox">
              <b>📝 Special Remarks / Customer Request:</b>
              <p style="margin:4px 0 0 0;font-size:12px;line-height:1.4;white-space:pre-wrap;">${escapeHtml(order.notes || order.internalNotes)}</p>
            </div>
          `
              : ""
          }

          <footer class="orderFooter">
            <p>Thank you for choosing CommerceOS! For any support or inquiries, visit <b>store.example.com</b></p>
            <p style="font-size:10px;color:#94a3b8;margin-top:4px;">Invoice generated on ${new Date().toLocaleString("en-PK")}</p>
          </footer>
        </div>
      `;
      })
      .join("");
  }

  printWindow.document.write(`
    <!doctype html>
    <html>
      <head>
        <meta charset="utf-8" />
        <title>${type === "stitching" ? "Stitching Production Slips" : type === "batch_sheet" ? "Cutting Batch Sheet" : type === "manifest" ? "Dispatch Manifest" : "Invoices"} (${orders.length} Orders) - CommerceOS</title>
        <style>
          @page { size: A4; margin: 10mm 12mm; }
          * { box-sizing: border-box; }
          body {
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
            margin: 0;
            padding: 0;
            color: #0f172a;
            background: #fff;
            -webkit-print-color-adjust: exact;
            print-color-adjust: exact;
          }
          .pageBreak { page-break-after: always; break-after: page; }
          .stitchingPage { padding: 16px; max-width: 720px; margin: 0 auto; }
          .stitchingSlipCard { border: 2px solid #0f172a; border-radius: 8px; padding: 16px 20px; background: #fff; page-break-inside: avoid; }
          .slipHeader { display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #0f172a; padding-bottom: 10px; margin-bottom: 12px; }
          .brandName { font-size: 22px; font-weight: 900; letter-spacing: 0.08em; color: #0f172a; }
          .slipBadge { display: inline-block; margin-left: 10px; font-size: 11px; font-weight: 800; letter-spacing: 0.06em; text-transform: uppercase; background: #f1f5f9; color: #334155; border: 1px solid #cbd5e1; padding: 2px 8px; border-radius: 4px; vertical-align: middle; }
          .orderIdBlock { text-align: right; }
          .orderIdText { display: block; font-size: 20px; font-weight: 900; color: #0f172a; }
          .orderDateText { display: block; font-size: 11px; color: #64748b; }
          .slipCustomerBar { display: flex; justify-content: space-between; align-items: center; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 8px 14px; margin-bottom: 14px; }
          .barLabel { display: block; font-size: 10px; text-transform: uppercase; letter-spacing: 0.05em; color: #64748b; font-weight: 700; }
          .barValue { font-size: 15px; color: #0f172a; }
          .barPhone { display: inline-block; margin-left: 8px; font-size: 12px; color: #2563eb; font-weight: 600; }
          .slipArticlesList { display: flex; flex-direction: column; gap: 10px; margin-bottom: 14px; }
          .stitchingArticleRow { display: flex; justify-content: space-between; align-items: center; border: 1.5px solid #cbd5e1; border-radius: 6px; padding: 10px 14px; background: #fff; }
          .articleDetails { flex: 1; }
          .articleTitleRow { display: flex; align-items: center; gap: 8px; margin-bottom: 4px; }
          .articleIndex { font-size: 11px; font-weight: 800; background: #0f172a; color: #fff; padding: 1px 6px; border-radius: 3px; }
          .articleName { font-size: 16px; font-weight: 800; color: #0f172a; }
          .articleMetaRow { display: flex; gap: 12px; font-size: 12px; color: #475569; flex-wrap: wrap; }
          .articleMetaItem { background: #f1f5f9; padding: 2px 7px; border-radius: 4px; border: 1px solid #e2e8f0; }
          .articleSizeBox { text-align: center; background: #eaf1fb; border: 1px solid #bfdbfe; border-radius: 6px; padding: 6px 14px; min-width: 80px; }
          .sizeLabel { display: block; font-size: 9px; font-weight: 800; color: #1e40af; letter-spacing: 0.05em; }
          .sizeValue { display: block; font-size: 16px; font-weight: 900; color: #1e40af; }
          .customInstructionsBox { background: #fefce8; border: 1.5px solid #facc15; border-radius: 6px; padding: 10px 14px; margin-bottom: 14px; }
          .customInstructionsHead { font-size: 11px; font-weight: 800; color: #854d0e; letter-spacing: 0.04em; margin-bottom: 4px; }
          .customInstructionsBody { font-size: 13px; font-weight: 700; color: #713f12; line-height: 1.4; white-space: pre-wrap; }
          .slipFooter { display: flex; justify-content: space-between; font-size: 10px; color: #94a3b8; border-top: 1px dashed #cbd5e1; padding-top: 8px; }
          .batchSizeBadge { background: #dbeafe; color: #1e40af; font-weight: 900; padding: 3px 8px; border-radius: 4px; font-size: 12px; display: inline-block; }
          .batchSizeBadge.customBadge { background: #fef3c7 !important; color: #92400e !important; }
          .orderPage { padding: 24px 28px; max-width: 800px; margin: 0 auto; }
          .orderHeader { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #173d29; padding-bottom: 14px; margin-bottom: 16px; }
          .orderHeader h1 { margin: 0; font-size: 26px; font-weight: 800; letter-spacing: 0.04em; color: #173d29; }
          .gridTwo { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 16px; }
          .infoBox { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px 14px; }
          .infoBox b { font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: #64748b; }
          .itemsTable { width: 100%; border-collapse: collapse; margin: 16px 0; }
          .itemsTable th { text-align: left; font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: #475569; border-bottom: 2px solid #cbd5e1; padding: 8px 10px; background: #f1f5f9; }
          .itemsTable td { border-bottom: 1px solid #e2e8f0; padding: 10px; font-size: 13px; vertical-align: top; }
          .financialSummary { display: flex; justify-content: flex-end; margin-top: 10px; }
          .totalsTable { width: 330px; }
          .totalsTable div { display: flex; justify-content: space-between; padding: 4px 0; font-size: 13px; color: #334155; }
          .notesBox { margin-top: 14px; padding: 10px 14px; background: #fefce8; border: 1px solid #fef08a; border-radius: 8px; font-size: 12px; color: #713f12; }
          .orderFooter { margin-top: 24px; border-top: 1px solid #e2e8f0; padding-top: 12px; text-align: center; font-size: 11px; color: #64748b; }
          .manifestContainer { padding: 24px; max-width: 950px; margin: 0 auto; }
          .manifestHeader { display: flex; justify-content: space-between; border-bottom: 2px solid #173d29; padding-bottom: 12px; margin-bottom: 16px; }
          .manifestHeader h1 { margin: 0; font-size: 24px; color: #173d29; }
          .manifestHeader p { margin: 2px 0 0 0; color: #64748b; font-size: 13px; }
          .manifestSummary { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 16px; }
          .statBox { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px 12px; }
          .statBox span { display: block; font-size: 11px; color: #64748b; }
          .statBox b { font-size: 16px; color: #0f172a; }
          .manifestTable { width: 100%; border-collapse: collapse; font-size: 12px; }
          .manifestTable th { background: #f1f5f9; border: 1px solid #cbd5e1; padding: 8px; text-align: left; font-size: 11px; text-transform: uppercase; }
          .manifestTable td { border: 1px solid #e2e8f0; padding: 8px; vertical-align: top; }
          .printControls {
            position: fixed;
            bottom: 20px;
            right: 20px;
            display: flex;
            gap: 10px;
            background: #fff;
            padding: 10px 16px;
            border-radius: 30px;
            box-shadow: 0 10px 25px -5px rgba(0,0,0,0.2), 0 8px 10px -6px rgba(0,0,0,0.1);
            border: 1px solid #cbd5e1;
            z-index: 9999;
          }
          .printBtn { background: #166534; color: #fff; border: none; padding: 9px 20px; font-size: 13px; font-weight: bold; border-radius: 20px; cursor: pointer; }
          @media print {
            .printControls { display: none !important; }
            .stitchingPage, .orderPage, .manifestContainer { padding: 0; }
          }
        </style>
      </head>
      <body>
        <div class="printControls">
          <button class="printBtn" onclick="window.print()">🖨️ Print / Save as PDF</button>
        </div>
        ${htmlContent}
        <script>
          window.onload = function() {
            setTimeout(function() {
              window.print();
            }, 350);
          };
        </script>
      </body>
    </html>
  `);
  printWindow.document.close();
}
