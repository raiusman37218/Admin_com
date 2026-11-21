"use client";

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle, Archive, ArrowDown, ArrowLeft, BarChart3, Calendar, Check, CheckCircle2, ChevronDown, ChevronLeft, ChevronUp,
  Clock, Copy, CreditCard, ExternalLink, Eye, FileText, Loader2, MapPin, MessageSquare, Package, Phone, Plus, Printer,
  ReceiptText, RefreshCw, RotateCcw, Save, Scissors, Search, ShoppingBag, Tags, Trash2, TrendingUp, Truck, UploadCloud,
  User, Warehouse, X, XCircle
} from "lucide-react";
import { getAllowedNextStatuses, ORDER_STATUS_LABELS, normalizeOrderStatus } from "@commerce-os/shared";
import { apiFetch, extractApiError } from "../../lib/apiClient";
import { getCurrencySymbol } from "../../lib/formatCurrency";
import { generateBulkOrdersPdf, isCustomItemSize, normalizeOrderItems, orderMoney } from "../../lib/orderPrintTemplates";
import { EmptyState, TableDensityToggle, VisualBars, VisualDonut } from "../shared/AdminSharedUi";

function orderStatus(order) {
  return String(order.postexStatus || order.status || "").toLowerCase();
}

function orderCustomerIdentity(order) {
  const phone = String(order.phone || order.raw?.shipping_phone || order.raw?.guest_phone || "").replace(/\D/g, "");
  const email = String(order.raw?.shipping_email || order.raw?.guest_email || "").trim().toLowerCase();
  const id = String(order.raw?.customer_id || order.raw?.customerId || "").trim();
  const fallback = [order.customer || order.shipping_full_name, order.city || order.shipping_city]
    .map((value) => String(value || "").trim().toLowerCase())
    .filter(Boolean)
    .join("|");
  return phone || email || id || fallback;
}

export function formatOrderStatus(value = "") {
  return String(value || "pending")
    .replaceAll("_", " ")
    .replaceAll("-", " ")
    .trim()
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function isRevenueOrder(order) {
  const status = orderStatus(order);
  return !status.includes("cancel") && !status.includes("fail") && !status.includes("void");
}

export function isDeliveredOrder(order) {
  return ["delivered", "completed"].includes(orderStatus(order));
}

export function isReturnedOrder(order) {
  const cat = normalizePostexCategory(order.postexStatus || order.status);
  return cat === "Returned" || cat === "Out For Return";
}

const orderCategoryLabels = [
  "Total Orders",
  "Needs Verification",
  "Unbooked",
  "In Courier",
  "Out For Delivery",
  "Delivered",
  "Returned",
  "Cancelled",
];

const customOrderStatusOptions = [
  "Unbooked",
  "Booked",
  "PostEx Warehouse",
  "Out For Delivery",
  "Delivered",
  "Attempted",
  "Out For Return",
  "Returned",
  "Delivery Under Review",
  "Transferred",
  "Rider Assigned",
  "Ready For Pickup",
  "Customer Pickup",
  "Manual Delivery",
  "On Hold",
  "Cancelled",
  "Un-Assigned By Me",
];

const newOrderInitialStatusOptions = [
  "Unbooked",
  "On Hold",
  "Manual Delivery",
  "Customer Pickup",
  "Booked",
];

const returnWorkflowTransitions = {
  "No return": ["No return", "Return requested", "Exchange requested", "Refund requested"],
  "Return requested": ["Return requested", "Return approved"],
  "Return approved": ["Return approved", "Return received"],
  "Return received": ["Return received", "Exchange requested", "Refund requested", "Closed"],
  "Exchange requested": ["Exchange requested", "Exchange approved"],
  "Exchange approved": ["Exchange approved", "Closed"],
  "Refund requested": ["Refund requested", "Refund approved"],
  "Refund approved": ["Refund approved", "Refund processed"],
  "Refund processed": ["Refund processed", "Closed"],
  Closed: ["Closed"],
};

export function cleanUserNote(rawNote = "") {
  if (!rawNote || typeof rawNote !== "string") return "";
  const lines = rawNote.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const genuine = [];
  for (const line of lines) {
    const lower = line.toLowerCase();
    const isBoilerplate =
      lower.startsWith("payment option:") ||
      lower.startsWith("payment status:") ||
      lower.startsWith("advance received:") ||
      lower.startsWith("pay on delivery:") ||
      lower.startsWith("source:") ||
      lower.startsWith("delivery:") ||
      lower.startsWith("postex:") ||
      lower.startsWith("method:") ||
      lower.startsWith("product subtotal:") ||
      lower.startsWith("delivery charges:") ||
      lower.startsWith("pay now:") ||
      lower.includes("checkout payment verification pending") ||
      lower.includes("order confirmed; full advance payment verification") ||
      lower.includes("cash on delivery order placed and confirmed");
    if (!isBoilerplate) genuine.push(line);
  }
  return genuine.join("\n").trim();
}

export function formatPaymentStatus(value = "", { advance = 0, total = 0 } = {}) {
  const s = String(value || "").trim().toLowerCase();
  if (s.includes("reject") || s.includes("decline") || s.includes("fail")) return "Payment Rejected";
  if (s.includes("refund")) return "Refunded";
  const isExplicitPaid = s === "paid" || s.includes("full paid") || s.includes("fully paid");
  const isExplicitVerified = s.includes("verif") && !s.includes("unverif") && !s.includes("await") && !s.includes("due") && !s.includes("pending");
  if (isExplicitPaid || (isExplicitVerified && total > 0 && advance >= total && advance > 0)) return "Paid";
  if (isExplicitVerified) return "Payment Verified";
  if (s.includes("proof") || s.includes("submitted") || s.includes("due")) return "Proof Submitted";
  if (s.includes("advance") || advance > 0) return "Advance Pending";
  if (s.includes("cod")) return "COD Pending";
  if (s.includes("awaiting")) return advance > 0 ? "Advance Pending" : "COD Pending";
  return "COD Pending";
}

function normalizePostexCategory(value = "") {
  const normalized = String(value || "Unbooked")
    .toLowerCase()
    .replaceAll("_", " ")
    .replaceAll("-", " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!normalized) return "Unbooked";
  if (["all", "total", "total orders"].includes(normalized)) return "Total Orders";
  if (normalized.includes("cancel") || normalized.includes("expire") || normalized.includes("void")) return "Cancelled";
  if (normalized.includes("out for delivery")) return "Out For Delivery";
  if (normalized.includes("out for return")) return "Out For Return";
  if (normalized.includes("under review") || normalized.includes("review")) return "Delivery Under Review";
  if (normalized.includes("attempt")) return "Attempted";
  if (normalized.includes("return")) return "Returned";
  if (normalized.includes("deliver") || normalized.includes("complete")) return "Delivered";
  if (normalized.includes("warehouse")) return "PostEx Warehouse";
  if (normalized.includes("transit")) return "In-Transit";
  if (normalized.includes("transfer")) return "Transferred";
  if (normalized.includes("book")) return "Booked";
  if (normalized.includes("unbook") || normalized.includes("unassigned") || normalized.includes("un assigned") || normalized.includes("pending") || normalized.includes("draft")) return "Unbooked";
  return "Unbooked";
}

function orderMatchesCategory(order, tab) {
  const hasTracking = Boolean(order.tracking && !String(order.tracking).startsWith("MANUAL-"));
  const rawStatus = String(order.status || "").toLowerCase();
  const rawPostex = String(order.postexStatus || "").toLowerCase();
  const isUnbooked = !hasTracking && (
    rawStatus.includes("unbook") ||
    rawPostex.includes("unbook") ||
    rawStatus.includes("unassigned") ||
    rawPostex.includes("unassigned") ||
    rawStatus.includes("pending") ||
    rawStatus === ""
  );

  if (tab === "Total Orders") return true;
  if (tab === "Needs Verification") {
    const rawPay = String(order.paymentStatus || order.payment_status || order.paymentProofStatus || "").toLowerCase();
    const adv = Number(order.amountPayableInAdvance || order.amount_payable_in_advance_pkr || 0);
    const isCancelled = String(order.status || "").toLowerCase().includes("cancel");
    if (isCancelled) return false;
    const isVerified = (rawPay.includes("verif") && !rawPay.includes("unverif") && !rawPay.includes("await") && !rawPay.includes("due") && !rawPay.includes("pending")) || rawPay === "paid";
    const isRejected = rawPay.includes("reject") || rawPay.includes("fail") || rawPay.includes("decline") || rawPay.includes("refund");
    if (isVerified || isRejected) return false;
    return adv > 0 || rawPay.includes("proof") || rawPay.includes("submitted") || rawPay.includes("advance");
  }
  if (tab === "Advance Paid") return Number(order.amountPayableInAdvance || 0) > 0;
  if (tab === "Unbooked") return isUnbooked;

  // If order is explicitly unbooked, it NEVER matches In Courier or Delivered
  if (isUnbooked) return false;

  const category = normalizePostexCategory(order.postexStatus || order.status);

  if (tab === "In Courier") {
    return (
      ["Booked", "PostEx Warehouse", "Transferred", "Rider Assigned", "In-Transit"].includes(category) ||
      (hasTracking && !["Delivered", "Returned", "Out For Return", "Out For Delivery", "Attempted", "Cancelled"].includes(category))
    );
  }
  if (tab === "Out For Delivery") {
    return ["Out For Delivery", "Attempted"].includes(category);
  }
  if (tab === "Delivered") {
    return category === "Delivered";
  }
  if (tab === "Returned") {
    return ["Returned", "Out For Return"].includes(category);
  }
  if (tab === "Cancelled") {
    return category === "Cancelled";
  }

  return category === tab;
}

function isPendingCodOrder(order) {
  return [
    "Booked",
    "PostEx Warehouse",
    "Transferred",
    "Out For Delivery",
    "Attempted",
    "Delivery Under Review",
  ].includes(normalizePostexCategory(order.postexStatus || order.status));
}

function toOrderDate(order) {
  const date = new Date(order.createdAt || order.rawCreatedAt || order.date);
  return Number.isNaN(date.getTime()) ? null : date;
}

function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function startOfWeek(date) {
  const day = date.getDay() || 7;
  const start = startOfDay(date);
  start.setDate(start.getDate() - day + 1);
  return start;
}

function startOfMonth(date) {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function sameRange(date, start, end) {
  return date >= start && date < end;
}

function buildOrderPeriodSummary(rows) {
  const now = new Date();
  const todayStart = startOfDay(now);
  const tomorrowStart = new Date(todayStart);
  tomorrowStart.setDate(tomorrowStart.getDate() + 1);
  const weekStart = startOfWeek(now);
  const nextWeekStart = new Date(weekStart);
  nextWeekStart.setDate(nextWeekStart.getDate() + 7);
  const monthStart = startOfMonth(now);
  const nextMonthStart = new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 1);

  function summarize(start, end) {
    const periodOrders = rows.filter((order) => {
      const date = toOrderDate(order);
      return date && sameRange(date, start, end);
    });
    const revenueOrders = periodOrders.filter(isDeliveredOrder);
    const sales = revenueOrders.reduce((sum, order) => sum + Number(order.total || 0), 0);
    return {
      orders: periodOrders.length,
      sales,
      average: revenueOrders.length ? Math.round(sales / revenueOrders.length) : 0,
    };
  }

  return [
    { label: "Day wise", range: "Today", ...summarize(todayStart, tomorrowStart) },
    { label: "Week wise", range: "This week", ...summarize(weekStart, nextWeekStart) },
    { label: "Month wise", range: "This month", ...summarize(monthStart, nextMonthStart) },
  ];
}

function formatFinanceDate(value) {
  const date = new Date(value || Date.now());
  if (Number.isNaN(date.getTime())) return new Date().toLocaleDateString("en-PK", { day: "numeric", month: "short" });
  return date.toLocaleDateString("en-PK", { day: "numeric", month: "short" });
}

function legacyArticleNumber(id) {
  const numericId = Number(id);
  if (!Number.isInteger(numericId) || numericId <= 0) return "";
  return `BST-${String(numericId).padStart(4, "0")}`;
}

function createDraftOrderFromForm(form, products = []) {
  const customer = String(form.get("customer") || "").trim() || "Instagram customer";
  let submittedItems = [];
  try {
    submittedItems = JSON.parse(String(form.get("itemsJson") || "[]"));
  } catch {
    submittedItems = [];
  }
  const items = (Array.isArray(submittedItems) ? submittedItems : []).map((item, index) => {
    const selectedProduct = products.find((product) => String(product.id) === String(item.productId || item.product_id || item.id));
    const quantity = Math.max(1, Number(item.quantity) || 1);
    const price = Number(selectedProduct?.price ?? item.price ?? 0);
    return {
      id: selectedProduct?.id || item.id || `manual-${index + 1}`,
      product_id: selectedProduct?.id || item.product_id || "",
      name: selectedProduct?.name || String(item.name || "").trim() || "Manual DM order",
      sku: selectedProduct?.articleNumber || selectedProduct?.article_number || selectedProduct?.sku || item.sku || "CUSTOM-ORDER",
      articleNumber: selectedProduct?.articleNumber || selectedProduct?.article_number || item.articleNumber || "",
      productId: selectedProduct?.id || item.productId || "",
      quantity,
      price,
      size: String(item.size || "").trim(),
      color: String(item.color || "").trim(),
    };
  }).filter((item) => item.name);
  const productTotal = items.reduce((sum, item) => sum + item.quantity * item.price, 0);
  const paymentOption = String(form.get("paymentOption") || "cod").trim().toLowerCase();
  const isFullAdvance = paymentOption === "full_advance";
  const isDeliveryAdvance = paymentOption === "cod_delivery_advance";
  const deliveryFee = isFullAdvance ? 0 : Math.max(0, Number(form.get("deliveryCharges") || 250));
  const total = productTotal + deliveryFee;
  const requestedAdvance = Number(form.get("advancePaid"));
  const advancePaid = Math.min(
    total,
    Math.max(0, Number.isFinite(requestedAdvance)
      ? requestedAdvance
      : (isFullAdvance ? total : isDeliveryAdvance ? deliveryFee : 0))
  );
  const amountPayableOnDelivery = Math.max(0, total - advancePaid);
  const deliveryMethod = String(form.get("deliveryMethod") || "Rider / same city").trim();
  const pickupAddressCode = String(form.get("pickupAddressCode") || "001").trim();
  const pickupCity = String(form.get("pickupCity") || "").trim();
  const pickupAddress = String(form.get("pickupAddress") || "").trim();
  const returnAddressCode = String(form.get("returnAddressCode") || pickupAddressCode).trim();
  const returnCity = String(form.get("returnCity") || pickupCity).trim();
  const returnAddress = String(form.get("returnAddress") || pickupAddress).trim();
  const status = String(form.get("status") || "Unbooked").trim();
  const source = String(form.get("source") || "Manual").trim();
  const now = new Date();
  const notes = String(form.get("notes") || "").trim();
  return {
    rawId: `draft-${Date.now()}`,
    id: `#BST-${String(Date.now()).slice(-6)}`,
    order_number: `BST-${String(Date.now()).slice(-6)}`,
    customer,
    city: String(form.get("city") || "").trim() || "DM",
    total,
    productSubtotal: productTotal,
    deliveryCharges: deliveryFee,
    amountPayableInAdvance: advancePaid,
    amountPayableOnDelivery,
    paymentOption,
    paymentMethod: isFullAdvance ? "Full advance payment" : isDeliveryAdvance ? "COD — delivery advance" : "Cash on Delivery",
    status,
    postexStatus: status,
    paymentStatus: form.get("paymentStatus") || (advancePaid > 0 ? "Payment Verified" : "Awaiting Payment"),
    fulfillmentStatus: form.get("fulfillmentStatus") || "Manual delivery",
    deliveryMethod,
    pickupAddressCode,
    pickupCity,
    pickupAddress,
    returnAddressCode,
    returnCity,
    returnAddress,
    source,
    postexBooked: false,
    tracking: "",
    phone: String(form.get("phone") || "").trim(),
    address: String(form.get("address") || "").trim(),
    items,
    order_items: items,
    notes,
    internalNotes: notes,
    tags: ["Custom order", source, deliveryMethod, pickupCity ? `Ship From: ${pickupCity}` : null].filter(Boolean),
    tags: [
      "Custom order",
      source,
      deliveryMethod,
      pickupCity ? `Ship From: ${pickupCity}` : null,
      (returnCity && returnCity !== pickupCity) ? `Return To: ${returnCity}` : null,
    ].filter(Boolean),
    risk: "Standard COD",
    createdAt: now.toISOString(),
    date: now.toLocaleString("en-PK", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }),
  };
}

function formatSavedCustomOrder(order, fallback = {}) {
  if (!order?.order_number && !fallback?.order_number && !fallback?.id) return fallback;
  const totalOrderValue = Number(order?.total_order_value_pkr ?? order?.total_pkr ?? order?.total ?? fallback.total ?? 0);
  const productSubtotal = Number(order?.product_subtotal_pkr ?? order?.subtotal_pkr ?? fallback.productSubtotal ?? totalOrderValue ?? 0);
  const deliveryCharges = Number(order?.delivery_charges_pkr ?? order?.delivery_pkr ?? fallback.deliveryCharges ?? 0);
  const amountPayableInAdvance = Number(order?.amount_payable_in_advance_pkr ?? fallback.amountPayableInAdvance ?? 0);
  const amountPayableOnDelivery = Number(order?.amount_payable_on_delivery_pkr ?? fallback.amountPayableOnDelivery ?? Math.max(0, totalOrderValue - amountPayableInAdvance));
  const normalizedPaymentMethod = String(order?.payment_method || fallback.paymentOption || "cod").trim().toLowerCase();
  const paymentMethod = normalizedPaymentMethod === "full_advance" || normalizedPaymentMethod === "bank_deposit" || (totalOrderValue > 0 && amountPayableInAdvance >= totalOrderValue && deliveryCharges === 0)
    ? "Full advance payment"
    : amountPayableInAdvance > 0
      ? "COD — delivery advance"
      : "Cash on Delivery";
  const orderItems = (Array.isArray(order?.items) && order.items.length)
    ? order.items
    : (Array.isArray(order?.order_items) && order.order_items.length)
      ? order.order_items
      : (fallback.items || []);
  const notesText = order?.internal_notes || order?.notes || fallback.notes || fallback.internalNotes || "";
  const tagsList = Array.isArray(order?.tags) && order.tags.length ? order.tags : (fallback.tags || ["Custom order"]);
  const source = fallback.source || tagsList.find((t) => ["Instagram DM", "WhatsApp", "Phone call", "Walk-in", "Facebook", "Manual"].includes(t)) || "Manual";
  const deliveryMethod = fallback.deliveryMethod || order?.delivery_method || tagsList.find((t) => ["PostEx", "Rider / same city", "Customer pickup", "Staff delivery", "Manual courier"].includes(t)) || "Rider / same city";

  return {
    ...fallback,
    rawId: order?.id || fallback.rawId,
    raw: order,
    id: order?.order_number ? `#${order.order_number}` : (fallback.id || `#${Date.now()}`),
    order_number: order?.order_number || fallback.order_number || String(fallback.id || "").replace(/^#/, ""),
    customer: order?.shipping_full_name || order?.guest_name || fallback.customer,
    city: order?.shipping_city || fallback.city,
    total: totalOrderValue,
    productSubtotal,
    deliveryCharges,
    amountPayableInAdvance,
    amountPayableOnDelivery,
    paymentMethod,
    paymentOption: normalizedPaymentMethod,
    status: formatOrderStatus(order?.courier_status || order?.status || fallback.status || "Unbooked"),
    postexStatus: formatOrderStatus(order?.courier_status || order?.status || fallback.postexStatus || "Unbooked"),
    paymentStatus: order?.payment_proof_status || order?.payment_status || fallback.paymentStatus || "Awaiting Payment",
    confirmationStatus: "Confirmed",
    paymentReference: order?.payment_reference || fallback.paymentReference || "",
    fulfillmentStatus: order?.fulfillment_status || fallback.fulfillmentStatus || "Unfulfilled",
    tracking: (order?.courier_tracking_number && !String(order.courier_tracking_number).startsWith("MANUAL-")) ? order.courier_tracking_number : (fallback.tracking || ""),
    phone: order?.shipping_phone || order?.guest_phone || fallback.phone || "",
    address: [order?.shipping_address, order?.shipping_city, order?.shipping_postal_code].filter(Boolean).join(", ") || fallback.address || "",
    items: orderItems,
    order_items: orderItems,
    notes: notesText,
    internalNotes: order?.internal_notes || notesText,
    source,
    deliveryMethod,
    pickupAddressCode: order?.pickup_address_code || order?.pickupAddressCode || order?.courier_response?.pickupAddressCode || fallback.pickupAddressCode || "",
    pickupCity: order?.pickup_city || order?.pickupCity || order?.courier_response?.pickupCity || fallback.pickupCity || (tagsList.find((t) => typeof t === "string" && t.startsWith("Ship From: ")) || "").replace("Ship From: ", "") || "",
    pickupAddress: order?.pickup_address || order?.pickupAddress || order?.courier_response?.pickupAddress || fallback.pickupAddress || "",
    returnAddressCode: order?.return_address_code || order?.returnAddressCode || order?.courier_response?.returnAddressCode || fallback.returnAddressCode || order?.pickup_address_code || order?.pickupAddressCode || order?.courier_response?.pickupAddressCode || fallback.pickupAddressCode || "",
    returnCity: order?.return_city || order?.returnCity || order?.courier_response?.returnCity || fallback.returnCity || (tagsList.find((t) => typeof t === "string" && t.startsWith("Return To: ")) || "").replace("Return To: ", "") || order?.pickup_city || order?.pickupCity || order?.courier_response?.pickupCity || fallback.pickupCity || "",
    returnAddress: order?.return_address || order?.returnAddress || order?.courier_response?.returnAddress || fallback.returnAddress || order?.pickup_address || order?.pickupAddress || order?.courier_response?.pickupAddress || fallback.pickupAddress || "",
    tags: tagsList,
    risk: fallback.risk || "Standard COD",
    createdAt: order?.created_at || fallback.createdAt || new Date().toISOString(),
    date: order?.created_at ? new Date(order.created_at).toLocaleString("en-PK", {
      day: "numeric",
      month: "short",
      hour: "numeric",
      minute: "2-digit",
    }) : fallback.date,
  };
}

export default function OrdersWorkspace({ rows, products, pagination, canExport, currentAdminUser, connected, loading, error, onRetry, onPageChange, onApplyFilters, initialSelectedId, onInitialSelectionHandled, tableDensity = "comfortable", setTableDensity, onNavigateToEvents }) {
  const [localOrders, setLocalOrders] = useState([]);
  const [selectedId, setSelectedId] = useState("");
  const [selectedOrderIds, setSelectedOrderIds] = useState([]);
  const [activeTab, setActiveTab] = useState("Total Orders");
  const [orderSearch, setOrderSearch] = useState("");
  const [sourceFilter, setSourceFilter] = useState("");
  const [paymentFilter, setPaymentFilter] = useState("");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [savedViews, setSavedViews] = useState([]);
  const [savingView, setSavingView] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkFeedback, setBulkFeedback] = useState("");
  const [orderCsvImport, setOrderCsvImport] = useState({ isOpen: false, fileName: "", csvText: "", rowCount: 0, importing: false, error: "" });
  const [showDraft, setShowDraft] = useState(false);
  const [creatingDraft, setCreatingDraft] = useState(false);
  const [exportingOrders, setExportingOrders] = useState(false);
  const [orderEdits, setOrderEdits] = useState({});
  const [orderToDelete, setOrderToDelete] = useState(null);
  const [deletingOrder, setDeletingOrder] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [showCharts, setShowCharts] = useState(false);

  const loadSavedViews = useCallback(async () => {
    try {
      const res = await apiFetch("/api/v1/saved-views?module=orders", { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        setSavedViews(Array.isArray(data.views) ? data.views : []);
      }
    } catch {}
  }, []);

  useEffect(() => {
    if (connected) loadSavedViews();
  }, [connected, loadSavedViews]);

  function triggerServerFilters(next = {}) {
    const payload = {
      page: 1,
      search: next.search !== undefined ? next.search : orderSearch,
      source: next.source !== undefined ? next.source : sourceFilter,
      paymentStatus: next.paymentStatus !== undefined ? next.paymentStatus : paymentFilter,
      includeArchived: next.includeArchived !== undefined ? next.includeArchived : includeArchived,
    };
    onApplyFilters?.(payload);
  }

  async function saveCurrentView() {
    const name = window.prompt("Name this saved filter view (e.g. Unpaid COD, WhatsApp Today):");
    if (!name || !name.trim()) return;
    setSavingView(true);
    try {
      const res = await apiFetch("/api/v1/saved-views", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          module: "orders",
          name: name.trim(),
          filters: { activeTab, orderSearch, sourceFilter, paymentFilter, includeArchived },
        }),
      });
      if (res.ok) await loadSavedViews();
    } finally {
      setSavingView(false);
    }
  }

  function applySavedView(view) {
    const f = view?.filters || {};
    if (f.activeTab) setActiveTab(f.activeTab);
    const nextSearch = f.orderSearch ?? "";
    const nextSource = f.sourceFilter ?? "";
    const nextPay = f.paymentFilter ?? "";
    const nextArch = Boolean(f.includeArchived);
    setOrderSearch(nextSearch);
    setSourceFilter(nextSource);
    setPaymentFilter(nextPay);
    setIncludeArchived(nextArch);
    triggerServerFilters({ search: nextSearch, source: nextSource, paymentStatus: nextPay, includeArchived: nextArch });
  }

  async function deleteSavedView(viewId) {
    try {
      const res = await apiFetch(`/api/v1/saved-views/${encodeURIComponent(viewId)}`, { method: "DELETE" });
      if (res.ok) setSavedViews((curr) => curr.filter((v) => v.id !== viewId));
    } catch {}
  }
  const allRows = useMemo(() => {
    const localIds = new Set(localOrders.map((order) => order.id));
    return [
      ...localOrders,
      ...rows
        .filter((order) => !localIds.has(order.id))
        .map((order) => ({ ...order, ...(orderEdits[order.id] || {}) })),
    ];
  }, [localOrders, orderEdits, rows]);
  const periodSummary = buildOrderPeriodSummary(allRows);
  const unfulfilledCount = useMemo(() => allRows.filter((order) => orderMatchesCategory(order, "Unbooked")).length, [allRows]);
  const inTransitCount = useMemo(() => allRows.filter((order) => orderMatchesCategory(order, "In Courier")).length, [allRows]);
  const deliveredRevenue = useMemo(() => allRows.filter(isDeliveredOrder).reduce((sum, order) => sum + orderMoney(order).total, 0), [allRows]);
  const verifiedAdvanceTotal = useMemo(() => {
    return allRows
      .filter((order) => {
        const rawPay = String(order.paymentStatus || order.payment_status || order.paymentProofStatus || "").toLowerCase();
        const isVerified = (rawPay.includes("verif") && !rawPay.includes("unverif") && !rawPay.includes("await") && !rawPay.includes("due") && !rawPay.includes("pending")) || rawPay === "paid";
        return isVerified && Number(order.amountPayableInAdvance || order.amount_payable_in_advance_pkr || 0) > 0;
      })
      .reduce((sum, order) => sum + Number(order.amountPayableInAdvance || order.amount_payable_in_advance_pkr || 0), 0);
  }, [allRows]);
  const pendingVerificationCount = useMemo(() => {
    return allRows.filter((order) => orderMatchesCategory(order, "Needs Verification")).length;
  }, [allRows]);

  useEffect(() => {
    localStorage.removeItem("commerceos-custom-orders");
    if (connected) setLocalOrders([]);
  }, [connected, rows]);

  useEffect(() => {
    if (!connected) return;
    let isMounted = true;
    async function autoSyncPostex() {
      try {
        const res = await apiFetch("/api/v1/couriers/sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        });
        const data = await res.json();
        if (isMounted && data?.updatedCount > 0) {
          onRetry?.();
        }
      } catch {
        // Silently ignore background polling blips
      }
    }

    const initialTimer = setTimeout(autoSyncPostex, 3000);
    // Background courier sync runs via BullMQ Worker + SSE realtime stream
    const intervalTimer = null;

    function onFocus() {
      autoSyncPostex();
    }
    window.addEventListener("focus", onFocus);

    return () => {
      isMounted = false;
      clearTimeout(initialTimer);
      if (intervalTimer) clearInterval(intervalTimer);
      window.removeEventListener("focus", onFocus);
    };
  }, [connected, onRetry]);

  useEffect(() => {
    if (!initialSelectedId) return;
    const cleanTarget = String(initialSelectedId).trim().toLowerCase().replace(/^#/, "");
    const match = allRows.find((order) => {
      const id1 = String(order.id || "").trim().toLowerCase().replace(/^#/, "");
      const id2 = String(order.order_number || "").trim().toLowerCase().replace(/^#/, "");
      const id3 = String(order.rawId || "").trim().toLowerCase();
      return id1 === cleanTarget || id2 === cleanTarget || id3 === cleanTarget;
    });
    if (match) {
      setSelectedId(match.id);
      onInitialSelectionHandled?.();
    }
  }, [allRows, initialSelectedId, onInitialSelectionHandled]);

  const orderStatusCounts = useMemo(() => [
    ...orderCategoryLabels.map((label) => ({
      label,
      count: label === "Total Orders"
        ? allRows.length
        : allRows.filter((order) => orderMatchesCategory(order, label)).length,
    })),
    {
      label: "Advance Paid",
      count: allRows.filter((order) => Number(order.amountPayableInAdvance || 0) > 0).length,
    },
  ], [allRows]);
  useEffect(() => {
    const validTabs = [...orderCategoryLabels, "Advance Paid"];
    if (!validTabs.includes(activeTab)) setActiveTab("Total Orders");
  }, [activeTab]);
  const selectedOrder = allRows.find((order) => order.id === selectedId);
  const visibleRows = allRows.filter((order) => {
    const query = orderSearch.toLowerCase();
    const matchesTab = orderMatchesCategory(order, activeTab);
    const matchesSearch = [order.id, order.customer, order.city, order.tracking, order.phone, order.postexStatus, order.status, order.deliveryMethod, order.source]
      .filter(Boolean)
      .join(" ")
      .toLowerCase()
      .includes(query);
    return matchesTab && matchesSearch;
  });

  const allVisibleSelected = visibleRows.length > 0 && visibleRows.every((r) => selectedOrderIds.includes(r.id));

  function toggleSelectAll() {
    if (allVisibleSelected) {
      const visibleSet = new Set(visibleRows.map((r) => r.id));
      setSelectedOrderIds((prev) => prev.filter((id) => !visibleSet.has(id)));
    } else {
      setSelectedOrderIds((prev) => [...new Set([...prev, ...visibleRows.map((r) => r.id)])]);
    }
  }

  function toggleSelectOrder(orderId) {
    setSelectedOrderIds((prev) =>
      prev.includes(orderId) ? prev.filter((id) => id !== orderId) : [...prev, orderId]
    );
  }
  const orderStatusVisual = orderStatusCounts.filter((item) => item.label !== "Total Orders" && item.count > 0).map((item) => ({
    label: item.label,
    value: item.count,
    color: item.label === "Delivered" ? "#10b981" : item.label === "Booked" ? "#2563eb" : item.label === "Unbooked" ? "#f59e0b" : item.label === "Attempted" ? "#8b5cf6" : item.label === "Returned" ? "#ef4444" : item.label === "Cancelled" ? "#6b7280" : "#3b82f6",
  }));
  // Delivered only: the chart is labelled "delivered order value", and counting
  // cancelled and returned parcels here inflated every city's revenue.
  const cityVisual = Object.entries(allRows.filter(isDeliveredOrder).reduce((map, order) => {
    const city = order.city || "Unknown";
    map[city] = (map[city] || 0) + orderMoney(order).total;
    return map;
  }, {})).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([label, value], index) => ({
    label,
    value,
    color: ["#1d6840", "#4777a8", "#c78b2b", "#8d2449", "#6c7b43", "#7d5ba6"][index] || "#1d6840",
  }));

  function updateLocalOrder(orderId, changes) {
    setLocalOrders((current) => current.map((order) => order.id === orderId ? { ...order, ...changes } : order));
    setOrderEdits((current) => ({ ...current, [orderId]: { ...(current[orderId] || {}), ...changes } }));
  }

  async function persistOrderUpdate(order, changes) {
    const stage = changes.postexStatus || changes.status || "";
    const isUnbook = stage.toLowerCase().includes("unbook");
    const resolvedTracking = changes.tracking !== undefined ? changes.tracking : order.tracking;
    const targetOrderId = order.rawId || order.raw?.id || order.id || order.order_number;
    const response = await apiFetch(`/api/v1/orders/${encodeURIComponent(targetOrderId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        orderId: targetOrderId,
        orderStage: stage,
        status: stage,
        paymentStatus: changes.paymentStatus,
        paymentOption: changes.paymentOption,
        paymentMethod: changes.paymentMethod,
        paymentAccountId: changes.paymentAccountId,
        deliveryCharges: changes.deliveryCharges,
        paymentReference: changes.paymentReference,
        amountPayableInAdvance: changes.amountPayableInAdvance,
        confirmationStatus: changes.confirmationStatus,
        fulfillmentStatus: isUnbook ? "Unfulfilled" : changes.fulfillmentStatus,
        tracking: resolvedTracking,
        deliveryMethod: changes.deliveryMethod,
        notes: changes.notes,
        tags: changes.tags,
        items: changes.items,
        operation: changes.operation,
      }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(extractApiError(result, "Order changes could not be saved."));
    const nextChanges = {
      ...changes,
      ...(isUnbook ? { fulfillmentStatus: "Unfulfilled", status: "Unbooked", postexStatus: "Unbooked" } : {}),
      ...(result.operation ? { operation: result.operation } : {}),
      ...(result.operation ? { operationEvents: [{ event_type: "order_operation_updated", new_value: { operation: result.operation }, created_at: new Date().toISOString() }, ...(order.operationEvents || [])] } : {}),
      ...(result.operationPersistence !== "saved" && result.operationPersistence !== "not_requested" ? { operationStorageAvailable: false } : {}),
    };
    updateLocalOrder(order.id, nextChanges);
    onRetry?.();
    return nextChanges;
  }

  async function handleQuickVerify(order, accountId) {
    const total = Math.max(0, Number(order.total || order.total_pkr || order.total_order_value_pkr || 0) || 0);
    const advance = Math.max(0, Number(order.amountPayableInAdvance || order.amount_payable_in_advance_pkr || 0) || 0);
    const effectiveAdv = advance > 0 ? advance : total;
    const isFull = effectiveAdv >= total && total > 0;
    const nextPayStatus = isFull ? "Paid" : "Payment Verified";
    const nextFulfillment = ["On hold", "Unfulfilled", ""].includes(order.fulfillmentStatus || "") ? "Packing" : (order.fulfillmentStatus || "Packing");
    const nextStage = ["On Hold", "pending", "Unbooked", ""].includes(order.status || "") ? "Packing" : (order.status || "Packing");
    await persistOrderUpdate(order, {
      paymentStatus: nextPayStatus,
      paymentOption: isFull ? "full_advance" : "cod_delivery_advance",
      paymentAccountId: accountId,
      amountPayableInAdvance: effectiveAdv,
      fulfillmentStatus: nextFulfillment,
      status: nextStage,
      postexStatus: nextStage,
      orderStage: nextStage,
      confirmationStatus: "Confirmed",
    });
  }

  async function saveCustomOrderToPostgreSQL(order) {
    try {
      const shouldBookPostex = String(order.deliveryMethod || "").trim().toLowerCase() === "postex";
      const response = await apiFetch("/api/v1/orders", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          orderRef: order.id,
          total: order.total,
          paymentOption: order.paymentOption,
          advancePaid: order.amountPayableInAdvance,
          deliveryCharges: order.deliveryCharges,
          paymentStatus: order.paymentStatus,
          status: order.status,
          deliveryMethod: order.deliveryMethod,
          bookPostex: shouldBookPostex,
          pickupAddressCode: order.pickupAddressCode || "",
          pickupCity: order.pickupCity || "",
          pickupAddress: order.pickupAddress || "",
          returnAddressCode: order.returnAddressCode || order.pickupAddressCode || "",
          returnCity: order.returnCity || order.pickupCity || "",
          returnAddress: order.returnAddress || order.pickupAddress || "",
          source: order.source,
          notes: order.notes,
          customer: {
            name: order.customer,
            phone: order.phone,
            address: order.address,
            city: order.city,
          },
          items: order.items,
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(extractApiError(result, "Unable to save custom order."));
      const savedOrder = formatSavedCustomOrder(result.orderRecord, order);
      return {
        ...savedOrder,
        ...order,
        ...savedOrder,
        rawId: result.orderRecord?.id || order.rawId,
        id: result.orderRef ? `#${result.orderRef}` : order.id,
        tracking: result.trackingNumber,
        status: result.courierStatus || order.status,
        postexStatus: result.courierStatus || order.status,
        fulfillmentStatus: result.courierBooked ? "Booked with PostEx" : order.fulfillmentStatus,
        deliveryMethod: result.courierBooked ? "PostEx" : order.deliveryMethod,
        postexBooked: Boolean(result.courierBooked),
        notes: [order.notes, `${result.courierBooked ? "Courier" : "CommerceOS"} tracking: ${result.trackingNumber}`].filter(Boolean).join("\n"),
      };
    } catch (error) {
      window.alert(error.message || "Unable to save custom order.");
      return null;
    }
  }

  async function createDraft(event) {
    event.preventDefault();
    setCreatingDraft(true);
    try {
      const draftOrder = createDraftOrderFromForm(new FormData(event.currentTarget), products);
      const finalOrder = await saveCustomOrderToPostgreSQL(draftOrder);
      if (!finalOrder) return;
      setShowDraft(false);
      await onRetry();
      setSelectedId(finalOrder.id);
    } finally {
      setCreatingDraft(false);
    }
  }

  async function confirmDeleteOrder() {
    if (!orderToDelete) return;
    setDeletingOrder(true);
    setDeleteError("");
    try {
      const targetId = orderToDelete.rawId || orderToDelete.raw?.id || orderToDelete.id || orderToDelete.order_number;
      const isDraft = String(orderToDelete.status || orderToDelete.raw?.status || "").trim().toLowerCase() === "draft";

      const response = isDraft
        ? await apiFetch(`/api/v1/orders/${encodeURIComponent(targetId)}`, {
            method: "DELETE",
          })
        : await apiFetch(`/api/v1/orders/${encodeURIComponent(targetId)}/cancel`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              reason: "Cancelled by operator",
              archive: true,
            }),
          });

      const result = await response.json();
      if (!response.ok) {
        throw new Error(
          (typeof result?.error === "string" ? result.error : result?.error?.message) ||
            result?.message ||
            "Unable to process order action."
        );
      }

      setLocalOrders((current) => current.filter((o) => o.id !== orderToDelete.id && o.rawId !== orderToDelete.rawId));
      if (selectedId === orderToDelete.id) {
        setSelectedId("");
      }
      setOrderToDelete(null);
      await onRetry?.();
    } catch (err) {
      setDeleteError(err.message || "Unable to cancel or delete this order.");
    } finally {
      setDeletingOrder(false);
    }
  }

  async function runBulkOrderAction(action) {
    const rawIds = allRows
      .filter((order) => selectedOrderIds.includes(order.id))
      .map((order) => order.rawId || order.raw?.id)
      .filter(Boolean);
    if (!rawIds.length || bulkBusy) return;
    if (action === "cancel" && !window.confirm(`Cancel ${rawIds.length} selected order(s)?`)) return;
    if (action === "archive" && !window.confirm(`Archive ${rawIds.length} selected order(s)?`)) return;
    setBulkBusy(true);
    setBulkFeedback("");
    try {
      const res = await apiFetch("/api/v1/orders/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderIds: rawIds, action }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(extractApiError(data, "Bulk order update failed."));
      const skippedMsg = Array.isArray(data.skipped) && data.skipped.length
        ? ` (${data.skipped.length} skipped: ${data.skipped[0].reason})`
        : "";
      setBulkFeedback(`Updated ${data.updatedCount || 0} order(s)${skippedMsg}.`);
      setSelectedOrderIds([]);
      await onRetry?.();
    } catch (err) {
      setBulkFeedback(err.message || "Bulk operation failed.");
    } finally {
      setBulkBusy(false);
    }
  }

  async function duplicateOrder(order) {
    const targetId = order.rawId || order.raw?.id;
    if (!targetId) return;
    const res = await apiFetch(`/api/v1/orders/${encodeURIComponent(targetId)}/duplicate`, {
      method: "POST",
    });
    const data = await res.json();
    if (!res.ok) throw new Error(extractApiError(data, "Unable to duplicate order."));
    await onRetry?.();
    if (data.order?.order_number) {
      setSelectedId(`#${data.order.order_number}`);
    }
  }

  function handleOrderImportSelect(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
      const csvText = String(e.target?.result || "");
      const lines = csvText.trim().split(/\r?\n/).filter(Boolean);
      setOrderCsvImport({
        isOpen: true,
        fileName: file.name,
        csvText,
        rowCount: Math.max(0, lines.length - 1),
        importing: false,
        error: "",
      });
    };
    reader.readAsText(file);
  }

  async function handleConfirmOrdersImport() {
    if (!orderCsvImport.csvText || orderCsvImport.importing) return;
    setOrderCsvImport((curr) => ({ ...curr, importing: true, error: "" }));
    try {
      const res = await apiFetch("/api/v1/orders/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ csvText: orderCsvImport.csvText }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(extractApiError(data, "Order CSV import failed."));
      const errNote = Array.isArray(data.errors) && data.errors.length ? ` · ${data.errors.length} row error(s)` : "";
      setBulkFeedback(`Imported ${data.createdCount || 0} order(s) from ${orderCsvImport.fileName}${errNote}.`);
      setOrderCsvImport({ isOpen: false, fileName: "", csvText: "", rowCount: 0, importing: false, error: "" });
      await onRetry?.();
    } catch (err) {
      setOrderCsvImport((curr) => ({ ...curr, importing: false, error: err.message || "Import failed." }));
    }
  }

  async function exportOrders() {
    setExportingOrders(true);
    try {
      const response = await apiFetch("/api/v1/orders/export", { method: "POST" });
      if (!response.ok) throw new Error("Orders could not be exported.");
      const csv = await response.blob();
      const link = document.createElement("a");
      link.href = URL.createObjectURL(csv);
      link.download = `commerceos-orders-${new Date().toISOString().slice(0, 10)}.csv`;
      link.click();
      URL.revokeObjectURL(link.href);
    } catch (exportError) {
      window.alert(exportError.message || "Orders could not be exported.");
    } finally {
      setExportingOrders(false);
    }
  }
  // The workspace keeps its shape while a page is refetched. Blanking the whole
  // panel on every page change lost the toolbar, the filters and the scroll
  // position, which read as the screen "hanging" on each click.
  const showSkeleton = loading && !allRows.length;
  const isRefreshing = loading && allRows.length > 0;

  return (
    <div className="shopifyOrdersWorkspace">
      <div className="shopifyOrdersHeader">
        <div className="shopifyOrdersHeaderLeft">
          <h1>Orders</h1>
          <p>Track customer orders, manage PostEx shipments, and verify payments.</p>
        </div>
        <div className="shopifyOrdersHeaderActions">
          <button
            type="button"
            className={`shopifyHeaderActionBtn ${showCharts ? "active" : ""}`}
            onClick={() => setShowCharts((prev) => !prev)}
            title="Toggle visual pipeline and city revenue charts"
          >
            <BarChart3 size={15} />
            <span>{showCharts ? "Hide Analytics" : "View Analytics"}</span>
          </button>
          <label
            className="shopifyBtnSecondary"
            style={{ cursor: "pointer", display: "inline-flex", alignItems: "center", gap: "6px" }}
            title="Import orders from CSV"
          >
            <UploadCloud size={14} />
            <span>Import CSV</span>
            <input type="file" accept=".csv" onChange={handleOrderImportSelect} style={{ display: "none" }} />
          </label>
          <button
            type="button"
            className="shopifyBtnSecondary"
            onClick={exportOrders}
            disabled={loading || exportingOrders || !canExport || !connected || !allRows.length}
            aria-busy={exportingOrders}
          >
            <ArrowDown size={14} />
            <span>{exportingOrders ? "Exporting..." : "Export orders"}</span>
          </button>
          <button
            type="button"
            className="shopifyBtnPrimary"
            onClick={() => setShowDraft(true)}
          >
            <Plus size={16} />
            <span>Create custom order</span>
          </button>
        </div>
      </div>

      {!loading && error && (
        <div className="ordersConnect">
          <div><b>Orders could not be loaded.</b><span>{error}</span></div>
          <button onClick={onRetry}>Retry</button>
        </div>
      )}
      {!loading && !connected && !error && (
        <div className="ordersConnect">
          <div><b>Session expired</b><span>Please sign in again to view orders.</span></div>
        </div>
      )}

      {showSkeleton && <OrdersLoadingSkeleton />}

      {!showSkeleton && (connected || allRows.length > 0) && (
        <>
          {/* Executive KPI Summary Ribbon */}
          <div className="shopifyKpiGrid">
            <div className="shopifyKpiCard">
              <div className="shopifyKpiTop">
                <span className="shopifyKpiLabel">Total Orders</span>
                <span className="shopifyKpiIconBadge shopifyKpiTotal">
                  <Package size={17} />
                </span>
              </div>
              <div className="shopifyKpiValue">{allRows.length}</div>
              <span className="shopifyKpiSub">Store lifetime volume</span>
            </div>

            <div
              className="shopifyKpiCard"
              style={{ cursor: pendingVerificationCount > 0 ? "pointer" : "default" }}
              onClick={() => {
                if (pendingVerificationCount > 0) setActiveTab("Needs Verification");
              }}
              title={pendingVerificationCount > 0 ? "Click to view orders awaiting payment verification" : undefined}
            >
              <div className="shopifyKpiTop">
                <span className="shopifyKpiLabel">Needs Action</span>
                <span className="shopifyKpiIconBadge shopifyKpiPending">
                  <Clock size={17} />
                </span>
              </div>
              <div className={`shopifyKpiValue ${(unfulfilledCount > 0 || pendingVerificationCount > 0) ? "shopifyKpiAlert" : ""}`}>
                {unfulfilledCount} unbooked{pendingVerificationCount > 0 ? ` · ${pendingVerificationCount} verify` : ""}
              </div>
              <span className="shopifyKpiSub">
                {pendingVerificationCount > 0
                  ? `${pendingVerificationCount} payment${pendingVerificationCount === 1 ? "" : "s"} need verification`
                  : "Unfulfilled / Unbooked"}
              </span>
            </div>

            <div className="shopifyKpiCard">
              <div className="shopifyKpiTop">
                <span className="shopifyKpiLabel">In Transit</span>
                <span className="shopifyKpiIconBadge shopifyKpiTransit">
                  <Truck size={17} />
                </span>
              </div>
              <div className="shopifyKpiValue">{inTransitCount}</div>
              <span className="shopifyKpiSub">With PostEx courier</span>
            </div>

            <div className="shopifyKpiCard">
              <div className="shopifyKpiTop">
                <span className="shopifyKpiLabel">Revenue &amp; Advances</span>
                <span className="shopifyKpiIconBadge shopifyKpiDelivered">
                  <TrendingUp size={17} />
                </span>
              </div>
              <div className="shopifyKpiValue shopifyKpiSuccess">
                {getCurrencySymbol()}{Math.round(deliveredRevenue + verifiedAdvanceTotal).toLocaleString()}
              </div>
              <span className="shopifyKpiSub">
                Delivered {getCurrencySymbol()}{Math.round(deliveredRevenue).toLocaleString()}
                {verifiedAdvanceTotal > 0 ? ` · Adv ${getCurrencySymbol()}${Math.round(verifiedAdvanceTotal).toLocaleString()}` : ""}
              </span>
            </div>
          </div>

          {showCharts && (
            <div className="adminVisualGrid" style={{ marginTop: "4px", marginBottom: "6px" }}>
              <VisualDonut title="Order pipeline" subtitle="Live fulfilment health — booked, in-transit, delivered and returned." centerValue={allRows.length} centerLabel="total" items={orderStatusVisual} />
              <VisualBars title="Revenue by city" subtitle="Top shipping destinations ranked by delivered order value." format={(value) => `${getCurrencySymbol()}${Math.round(Number(value || 0)).toLocaleString()}`} items={cityVisual} />
            </div>
          )}

          {bulkFeedback && (
            <div style={{ background: "#f0fdf4", border: "1px solid #bbf7d0", color: "#166534", padding: "8px 14px", borderRadius: "8px", fontSize: "12.5px", fontWeight: 600, display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
              <span>{bulkFeedback}</span>
              <button type="button" onClick={() => setBulkFeedback("")} style={{ border: "none", background: "transparent", cursor: "pointer", color: "#166534" }}><X size={14} /></button>
            </div>
          )}

          {/* Main Shopify Orders Table Card */}
          <section className={`shopifyOrdersCard ${isRefreshing ? "isRefreshing" : ""}`}>
            {isRefreshing && <div className="ordersRefreshBar" role="status" aria-label="Refreshing orders" />}

            {/* Sticky Bulk Action Bar */}
            {selectedOrderIds.length > 0 && (
              <div className="shopifyBulkBar">
                <div className="shopifyBulkSummary">
                  <span className="shopifyBulkCheck"><Check size={13} /></span>
                  <span>{selectedOrderIds.length} {selectedOrderIds.length === 1 ? "order" : "orders"} selected</span>
                </div>
                <div className="shopifyBulkActions">
                  <button type="button" className="shopifyBulkBtn" disabled={bulkBusy} onClick={() => runBulkOrderAction("confirm")}>
                    <CheckCircle2 size={13} /> Confirm
                  </button>
                  <button type="button" className="shopifyBulkBtn" disabled={bulkBusy} onClick={() => runBulkOrderAction("mark_processing")}>
                    <Package size={13} /> Processing
                  </button>
                  <button type="button" className="shopifyBulkBtn" disabled={bulkBusy} onClick={() => runBulkOrderAction("mark_ready_to_ship")}>
                    <Truck size={13} /> Ready to Ship
                  </button>
                  <button type="button" className="shopifyBulkBtn" disabled={bulkBusy} onClick={() => runBulkOrderAction("cancel")} style={{ background: "#991b1b", borderColor: "#f87171", color: "#ffffff" }}>
                    <XCircle size={13} /> Cancel
                  </button>
                  <button type="button" className="shopifyBulkBtn" disabled={bulkBusy} onClick={() => runBulkOrderAction("archive")}>
                    <Archive size={13} /> Archive
                  </button>
                  <button type="button" className="shopifyBulkBtn" title="Print workshop tailor stitching slips" onClick={() => generateBulkOrdersPdf({ orders: allRows.filter((order) => selectedOrderIds.includes(order.id)), type: "stitching" })}>
                    <Scissors size={13} /> Stitching slips
                  </button>
                  <button type="button" className="shopifyBulkBtn" title="Print customer invoices" onClick={() => generateBulkOrdersPdf({ orders: allRows.filter((order) => selectedOrderIds.includes(order.id)), type: "invoice" })}>
                    <FileText size={13} /> Invoices
                  </button>
                  <button type="button" className="shopifyBulkBtn" title="Print courier manifest" onClick={() => generateBulkOrdersPdf({ orders: allRows.filter((order) => selectedOrderIds.includes(order.id)), type: "manifest" })}>
                    <Truck size={13} /> Manifest
                  </button>
                  <button type="button" className="shopifyBulkClearBtn" onClick={() => setSelectedOrderIds([])}>Clear</button>
                </div>
              </div>
            )}

            {/* Saved Views Strip */}
            <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", padding: "8px 16px 0", borderBottom: "1px solid #f1f5f3", paddingBottom: "8px" }}>
              <span style={{ fontSize: "11px", fontWeight: 700, color: "#64748b", textTransform: "uppercase" }}>Saved Views:</span>
              {savedViews.map((v) => (
                <span key={v.id} style={{ display: "inline-flex", alignItems: "center", gap: "4px", background: "#f0f5f1", border: "1px solid #d5e2d8", borderRadius: "999px", padding: "2px 9px", fontSize: "11.5px", fontWeight: 600 }}>
                  <button type="button" onClick={() => applySavedView(v)} style={{ border: "none", background: "transparent", cursor: "pointer", color: "#16452c", fontWeight: 600, padding: 0 }}>{v.name}</button>
                  <button type="button" onClick={() => deleteSavedView(v.id)} title="Remove saved view" style={{ border: "none", background: "transparent", cursor: "pointer", color: "#64748b", padding: 0, display: "inline-flex" }}><X size={11} /></button>
                </span>
              ))}
              <button
                type="button"
                onClick={saveCurrentView}
                disabled={savingView}
                style={{ fontSize: "11.5px", fontWeight: 600, padding: "3px 10px", borderRadius: "999px", border: "1px dashed #94a3b8", background: "#fff", color: "#334155", cursor: "pointer" }}
              >
                + Save Current View
              </button>
            </div>

            {/* Shopify Filter Tabs */}
            <div className="shopifyTabsWrap" role="tablist">
              {orderStatusCounts.map((category) => {
                const isActive = activeTab === category.label;
                const tabDisplayLabel = category.label === "Total Orders" ? "All" : category.label === "Unbooked" ? "Unfulfilled" : category.label;
                return (
                  <button
                    key={category.label}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    className={`shopifyTabBtn ${isActive ? "active" : ""}`}
                    onClick={() => setActiveTab(category.label)}
                  >
                    <span>{tabDisplayLabel}</span>
                    <span className="shopifyTabBadge">{category.count}</span>
                  </button>
                );
              })}
            </div>

            {/* Orders Toolbar */}
            <div className="shopifyOrdersToolbar">
              <div className="shopifySearchWrap">
                <Search size={15} color="#68796e" />
                <input
                  value={orderSearch}
                  onChange={(event) => setOrderSearch(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") triggerServerFilters({ search: event.currentTarget.value });
                  }}
                  placeholder="Filter orders by #, customer, phone, city, tracking (Enter = server search)..."
                  aria-label="Filter orders"
                />
                {orderSearch && (
                  <button type="button" className="shopifySearchClearBtn" onClick={() => { setOrderSearch(""); triggerServerFilters({ search: "" }); }} title="Clear search">✕</button>
                )}
              </div>

              <div className="shopifyToolbarRight" style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                <select
                  value={sourceFilter}
                  onChange={(e) => { setSourceFilter(e.target.value); triggerServerFilters({ source: e.target.value }); }}
                  style={{ padding: "5px 9px", borderRadius: "6px", border: "1px solid #d4e0d6", fontSize: "12px", background: "#fff" }}
                  aria-label="Filter by source"
                >
                  <option value="">All Channels</option>
                  <option value="storefront">Storefront</option>
                  <option value="manual">Manual / Custom</option>
                  <option value="shopify">Shopify</option>
                  <option value="woocommerce">WooCommerce</option>
                </select>
                <select
                  value={paymentFilter}
                  onChange={(e) => { setPaymentFilter(e.target.value); triggerServerFilters({ paymentStatus: e.target.value }); }}
                  style={{ padding: "5px 9px", borderRadius: "6px", border: "1px solid #d4e0d6", fontSize: "12px", background: "#fff" }}
                  aria-label="Filter by payment status"
                >
                  <option value="">All Payments</option>
                  <option value="paid">Paid</option>
                  <option value="awaiting_payment">Awaiting Payment</option>
                  <option value="verified">Verified</option>
                  <option value="failed">Rejected / Failed</option>
                </select>
                <label style={{ display: "inline-flex", alignItems: "center", gap: "4px", fontSize: "12px", color: "#475569", cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={includeArchived}
                    onChange={(e) => { setIncludeArchived(e.target.checked); triggerServerFilters({ includeArchived: e.target.checked }); }}
                  />
                  Archived
                </label>
                <span className="shopifyToolbarCount">
                  {isRefreshing ? "Refreshing…" : <>Showing <b>{visibleRows.length}</b> of {allRows.length} {allRows.length === 1 ? "order" : "orders"}{activeTab !== "Total Orders" ? ` · ${activeTab}` : ""}</>}
                </span>
                <TableDensityToggle density={tableDensity} onChange={setTableDensity} />
              </div>
            </div>

            {allRows.length === 0 ? (
              <EmptyState icon={ShoppingBag} title="No orders received" description="There are no orders in your store database yet." />
            ) : (
              <OrderTable
                rows={visibleRows}
                products={products}
                density={tableDensity}
                onSelect={(order) => setSelectedId(order.id)}
                selectedOrderIds={selectedOrderIds}
                onToggleSelectOrder={toggleSelectOrder}
                onToggleSelectAll={toggleSelectAll}
                onPrintStitchingOrder={(order) => generateBulkOrdersPdf({ orders: [order], type: "stitching" })}
                onPrintSingleOrder={(order) => generateBulkOrdersPdf({ orders: [order], type: "invoice" })}
                onDeleteOrder={(order) => {
                  setDeleteError("");
                  setOrderToDelete(order);
                }}
                onQuickVerify={handleQuickVerify}
              />
            )}

            {pagination?.totalPages > 1 && (
              <div className="ordersPagination">
                <button disabled={loading || pagination.page <= 1} aria-busy={loading} onClick={() => onPageChange(pagination.page - 1)}>Previous</button>
                <span>Page {pagination.page} of {pagination.totalPages}</span>
                <button disabled={loading || pagination.page >= pagination.totalPages} aria-busy={loading} onClick={() => onPageChange(pagination.page + 1)}>Next</button>
              </div>
            )}
          </section>
        </>
      )}

      {showDraft && <DraftOrderDialog products={products} onClose={() => setShowDraft(false)} onCreate={createDraft} saving={creatingDraft} />}
      {orderCsvImport.isOpen && (
        <div className="adminModalOverlay" onClick={() => !orderCsvImport.importing && setOrderCsvImport({ isOpen: false, fileName: "", csvText: "", rowCount: 0, importing: false, error: "" })}>
          <div className="csvModalCard" onClick={(e) => e.stopPropagation()}>
            <div className="confirmModalHead">
              <div>
                <h3>Import Orders from CSV</h3>
                <small className="trackingNumber">{orderCsvImport.fileName} · {orderCsvImport.rowCount} data row(s)</small>
              </div>
              <button type="button" onClick={() => !orderCsvImport.importing && setOrderCsvImport({ isOpen: false, fileName: "", csvText: "", rowCount: 0, importing: false, error: "" })}><X /></button>
            </div>
            <p style={{ fontSize: "12.5px", color: "#475569", margin: "8px 0" }}>
              Expected columns: <code>CustomerName, Phone, Email, Address, City, ItemTitle, SKU, Quantity, UnitPrice, PaymentMethod, Status</code>
            </p>
            {orderCsvImport.error && <div className="adminErrorBanner">{orderCsvImport.error}</div>}
            <div className="confirmModalActions">
              <button type="button" className="confirmCancelBtn" disabled={orderCsvImport.importing} onClick={() => setOrderCsvImport({ isOpen: false, fileName: "", csvText: "", rowCount: 0, importing: false, error: "" })}>Cancel</button>
              <button type="button" className="confirmPrimaryBtn" disabled={orderCsvImport.importing || orderCsvImport.rowCount === 0} onClick={handleConfirmOrdersImport}>
                {orderCsvImport.importing ? "Importing..." : `Import ${orderCsvImport.rowCount} Order(s)`}
              </button>
            </div>
          </div>
        </div>
      )}
      {selectedOrder && (
        <OrderDetailDrawer
          order={selectedOrder}
          catalogProducts={products}
          onClose={() => setSelectedId("")}
          onUpdate={persistOrderUpdate}
          onDuplicate={duplicateOrder}
          canRecordRefund={currentAdminUser?.role === "Owner"}
          onNavigateToEvents={onNavigateToEvents}
          onDelete={(order) => {
            setDeleteError("");
            setOrderToDelete(order);
          }}
        />
      )}

      {orderToDelete && (
        <>
          <div className="adminOverlay" style={{ zIndex: 10050 }} onClick={() => !deletingOrder && setOrderToDelete(null)} />
          <div
            role="dialog"
            aria-modal="true"
            style={{
              position: "fixed",
              top: "50%",
              left: "50%",
              transform: "translate(-50%, -50%)",
              zIndex: 10051,
              width: "min(520px, 92vw)",
              background: "#ffffff",
              borderRadius: "14px",
              boxShadow: "0 25px 50px -12px rgba(0, 0, 0, 0.25), 0 0 0 1px rgba(0, 0, 0, 0.08)",
              padding: "26px",
              display: "flex",
              flexDirection: "column",
              gap: "16px",
              fontFamily: "var(--font-sans, sans-serif)",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
              <div
                style={{
                  width: "46px",
                  height: "46px",
                  borderRadius: "50%",
                  background: "#fee2e2",
                  color: "#dc2626",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: "24px",
                  flexShrink: 0,
                }}
              >
                ⚠️
              </div>
              <div>
                <h3 style={{ margin: 0, fontSize: "19px", fontWeight: 800, color: "#111827" }}>
                  {String(orderToDelete.status || orderToDelete.raw?.status || "").trim().toLowerCase() === "draft"
                    ? "Delete Draft Order"
                    : "Cancel & Archive Order"}
                </h3>
                <span style={{ fontSize: "13px", color: "#6b7280" }}>
                  {String(orderToDelete.status || orderToDelete.raw?.status || "").trim().toLowerCase() === "draft"
                    ? "Permanently remove this unpublished draft order?"
                    : "Cancel this order, release reserved stock, and archive it safely?"}
                </span>
              </div>
            </div>

            <div
              style={{
                background: "#fef2f2",
                border: "1px solid #fecaca",
                borderRadius: "10px",
                padding: "16px",
                fontSize: "13px",
                color: "#991b1b",
                lineHeight: "1.5",
              }}
            >
              <p style={{ margin: "0 0 10px 0", fontWeight: 700, fontSize: "13.5px" }}>
                🚨 To prevent accidental deletion, please confirm:
              </p>
              <div style={{ background: "#ffffff", padding: "12px 14px", borderRadius: "8px", border: "1px solid #fee2e2", marginBottom: "10px", display: "grid", gap: "4px" }}>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span style={{ color: "#6b7280" }}>Order ID:</span>
                  <b style={{ color: "#111827" }}>{orderToDelete.id || orderToDelete.order_number}</b>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span style={{ color: "#6b7280" }}>Customer:</span>
                  <b style={{ color: "#111827" }}>{orderToDelete.customer}</b>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span style={{ color: "#6b7280" }}>City:</span>
                  <span style={{ color: "#111827" }}>{orderToDelete.city || "—"}</span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span style={{ color: "#6b7280" }}>Total Amount:</span>
                  <b style={{ color: "#059669" }}>{getCurrencySymbol()}{orderMoney(orderToDelete).total?.toLocaleString()}</b>
                </div>
              </div>
              <p style={{ margin: 0, fontSize: "12px", color: "#b91c1c", fontWeight: 500 }}>
                {String(orderToDelete.status || orderToDelete.raw?.status || "").trim().toLowerCase() === "draft"
                  ? "This draft order will be permanently deleted from the database."
                  : "Placed orders are safely cancelled and archived (never hard-deleted). Any reserved stock will be automatically released and logged in the audit trail."}
              </p>
            </div>

            {deleteError && (
              <div style={{ background: "#fef2f2", color: "#dc2626", padding: "10px 14px", borderRadius: "8px", fontSize: "12.5px", border: "1px solid #fca5a5" }}>
                {deleteError}
              </div>
            )}

            <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px", marginTop: "4px" }}>
              <button
                type="button"
                disabled={deletingOrder}
                onClick={() => setOrderToDelete(null)}
                style={{
                  background: "#f3f4f6",
                  color: "#374151",
                  border: "1px solid #d1d5db",
                  padding: "10px 18px",
                  borderRadius: "8px",
                  fontWeight: 600,
                  fontSize: "13px",
                  cursor: deletingOrder ? "not-allowed" : "pointer",
                }}
              >
                Keep Order
              </button>
              <button
                type="button"
                disabled={deletingOrder}
                onClick={confirmDeleteOrder}
                style={{
                  background: "#dc2626",
                  color: "#ffffff",
                  border: "none",
                  padding: "10px 20px",
                  borderRadius: "8px",
                  fontWeight: 700,
                  fontSize: "13px",
                  cursor: deletingOrder ? "not-allowed" : "pointer",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px",
                  boxShadow: "0 2px 10px rgba(220, 38, 38, 0.4)",
                }}
              >
                {deletingOrder ? (
                  <>
                    <Loader2 size={15} className="animate-spin" />
                    Processing...
                  </>
                ) : String(orderToDelete.status || orderToDelete.raw?.status || "").trim().toLowerCase() === "draft" ? (
                  "Delete Draft"
                ) : (
                  "Cancel & Archive Order"
                )}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function orderPillTone(label) {
  if (label === "Total Orders") return "neutral";
  if (label === "Advance Paid") return "money";
  if (label === "Delivered") return "delivered";
  if (label === "In Courier" || label === "Booked" || label === "Transferred") return "booked";
  if (label === "Unbooked" || label === "Un-Assigned By Me") return "unbooked";
  if (label === "Returned" || label === "Out For Return") return "returned";
  if (label === "Cancelled") return "cancelled";
  if (label === "Out For Delivery" || label === "Attempted" || label === "Delivery Under Review") return "attention";
  return "transit";
}

function OrdersLoadingSkeleton() {
  return (
    <div className="ordersSkeleton" aria-busy="true" aria-label="Loading orders">
      <div className="ordersSkeletonCards">
        {[1, 2, 3].map((card) => (
          <div className="ordersSkeletonCard" key={card}>
            <span className="adminSkeleton" style={{ width: "38%", height: "10px" }} />
            <span className="adminSkeleton" style={{ width: "52%", height: "26px" }} />
            <span className="adminSkeleton" style={{ width: "100%", height: "9px" }} />
            <span className="adminSkeleton" style={{ width: "80%", height: "9px" }} />
          </div>
        ))}
      </div>
      <div className="ordersSkeletonTable">
        <div className="ordersSkeletonToolbar">
          <span className="adminSkeleton" style={{ width: "200px", height: "14px" }} />
          <span className="adminSkeleton" style={{ width: "260px", height: "34px" }} />
        </div>
        {[1, 2, 3, 4, 5, 6].map((row) => (
          <span className="adminSkeleton ordersSkeletonRow" key={row} />
        ))}
      </div>
      <p className="adminLoadingStatus">Loading orders from PostgreSQL…</p>
    </div>
  );
}
function DialogHead({ title, onClose }) { return <div className="dialogHead"><h2>{title}</h2><button type="button" onClick={onClose}><X /></button></div>; }

function DraftOrderDialog({ products = [], onClose, onCreate, saving = false }) {
  const makeItem = () => ({ key: `${Date.now()}-${Math.random()}`, productId: products[0]?.id ? String(products[0].id) : "__custom__", quantity: 1, size: "", color: "", customName: "", unitPrice: "" });
  const [draftItems, setDraftItems] = useState(() => [makeItem()]);
  const [paymentOption, setPaymentOption] = useState("cod");
  const [paymentStatus, setPaymentStatus] = useState("Awaiting Payment");
  const [advanceAmount, setAdvanceAmount] = useState(0);
  const [postexCities, setPostexCities] = useState([]);
  const [citiesLoading, setCitiesLoading] = useState(false);
  const [citiesError, setCitiesError] = useState("");
  const [postexPickupAddresses, setPostexPickupAddresses] = useState([]);
  const [selectedPickupCode, setSelectedPickupCode] = useState("001");
  const [sameReturnAddress, setSameReturnAddress] = useState(true);
  const [selectedReturnCode, setSelectedReturnCode] = useState("001");
  const [pickupLoading, setPickupLoading] = useState(false);
  const preparedItems = draftItems.map((entry, index) => {
    const product = products.find((candidate) => String(candidate.id) === entry.productId);
    return {
      id: product?.id || `custom-${index + 1}`,
      productId: product?.id || "",
      product_id: product?.id || "",
      name: product?.name || entry.customName || "Custom item",
      sku: product?.articleNumber || product?.article_number || product?.sku || "CUSTOM-ORDER",
      articleNumber: product?.articleNumber || product?.article_number || "",
      quantity: Math.max(1, Number(entry.quantity) || 1),
      price: Number(product?.price ?? entry.unitPrice ?? 0),
      size: entry.size || "",
      color: entry.color || "",
    };
  });
  const productSubtotal = preparedItems.reduce((sum, item) => sum + item.quantity * item.price, 0);
  const deliveryFee = paymentOption === "full_advance" ? 0 : 250;
  const orderTotal = productSubtotal + deliveryFee;
  const amountPayableInAdvance = Math.min(orderTotal, Math.max(0, Number(advanceAmount) || 0));
  const amountPayableOnDelivery = Math.max(0, orderTotal - amountPayableInAdvance);
  const updateItem = (key, changes) => setDraftItems((items) => items.map((item) => item.key === key ? { ...item, ...changes } : item));

  useEffect(() => {
    const nextAdvance = paymentOption === "full_advance" ? orderTotal : paymentOption === "cod_delivery_advance" ? deliveryFee : 0;
    setAdvanceAmount(nextAdvance);
    setPaymentStatus(paymentOption === "cod" ? "Awaiting Payment" : "Payment Verified");
  }, [paymentOption, orderTotal, deliveryFee]);

  useEffect(() => {
    let active = true;
    setCitiesLoading(true);
    apiFetch("/api/v1/couriers/postex/cities")
      .then((response) => response.json().then((result) => ({ ok: response.ok, result })))
      .then(({ ok, result }) => {
        if (!active) return;
        if (!ok) throw new Error(result.error || "Unable to load courier cities.");
        setPostexCities(result.cities || []);
        setCitiesError("");
      })
      .catch((error) => {
        if (!active) return;
        setCitiesError(error.message);
      })
      .finally(() => {
        if (active) setCitiesLoading(false);
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    setPickupLoading(true);
    apiFetch("/api/v1/couriers/postex/pickup-addresses")
      .then((res) => res.json())
      .then((data) => {
        if (!active) return;
        if (data.success && Array.isArray(data.addresses) && data.addresses.length) {
          setPostexPickupAddresses(data.addresses);
          const defaultAddr = data.addresses.find((a) => a.addressCode === data.defaultAddressCode) || data.addresses[0];
          if (defaultAddr) setSelectedPickupCode(defaultAddr.addressCode);
        }
      })
      .catch((err) => {
        console.warn("Failed to load PostEx pickup addresses:", err);
      })
      .finally(() => {
        if (active) setPickupLoading(false);
      });
    return () => { active = false; };
  }, []);

  const selectedPickupObj = postexPickupAddresses.find((a) => a.addressCode === selectedPickupCode) || postexPickupAddresses[0] || null;
  const effectiveReturnCode = sameReturnAddress ? selectedPickupCode : selectedReturnCode;
  const selectedReturnObj = postexPickupAddresses.find((a) => a.addressCode === effectiveReturnCode) || selectedPickupObj;

  return (
    <>
      <div className="adminOverlay" onClick={onClose} />
      <form className="orderDialog" onSubmit={onCreate} style={{ maxWidth: "720px", width: "95%" }}>
        <DialogHead title="Create Custom Order" onClose={onClose} />

        <div className="formRow">
          <label>
            Customer Full Name
            <input name="customer" required placeholder="e.g. Ayesha Khan" />
          </label>
          <label>
            Phone Number
            <input name="phone" required placeholder="03XXXXXXXXX" />
          </label>
        </div>

        <div className="formRow">
          <label>
            PostEx City
            <input
              name="city"
              required
              list="postex-city-options"
              placeholder={citiesLoading ? "Loading PostEx cities..." : "Type city name (e.g. Lahore)"}
              autoComplete="off"
            />
            {postexCities.length > 0 && (
              <datalist id="postex-city-options">
                {postexCities.map((city) => <option key={city} value={city} />)}
              </datalist>
            )}
            {citiesError && <small className="trackingNumber">{citiesError}</small>}
          </label>
          <label>
            Order Source
            <select name="source">
              <option value="Instagram DM">Instagram DM</option>
              <option value="WhatsApp">WhatsApp</option>
              <option value="Phone call">Phone call</option>
              <option value="Walk-in">Walk-in</option>
              <option value="Manual">Manual</option>
            </select>
          </label>
        </div>

        <div className="formRow">
          <label>
            Payment Option
            <select name="paymentOption" value={paymentOption} onChange={(event) => setPaymentOption(event.target.value)}>
              <option value="cod">Cash on Delivery (COD) — no advance</option>
              <option value="cod_delivery_advance">COD — delivery advance received</option>
              <option value="full_advance">Full Advance — free delivery</option>
            </select>
          </label>
          <label>
            Payment Status
            <select name="paymentStatus" value={paymentStatus} onChange={(event) => setPaymentStatus(event.target.value)}>
              <option>COD Pending</option>
              <option>Advance Pending</option>
              <option>Proof Submitted</option>
              <option>Payment Verified</option>
              <option>Paid</option>
              <option>Payment Rejected</option>
            </select>
          </label>
        </div>

        <div className="formRow">
          <label>
            Advance Amount Received (PKR)
            <input
              name="advancePaid"
              type="number"
              min="0"
              max={orderTotal}
              step="0.01"
              value={amountPayableInAdvance}
              onChange={(event) => setAdvanceAmount(event.target.value)}
              readOnly={paymentOption !== "cod_delivery_advance"}
            />
          </label>
          <label>
            Delivery Charges (PKR)
            <input name="deliveryCharges" type="number" min="0" step="0.01" value={deliveryFee} readOnly />
          </label>
        </div>

        <div className="formRow">
          <label>
            Delivery Method
            <select name="deliveryMethod" defaultValue="PostEx later">
              <option value="PostEx later">PostEx later (Unbooked)</option>
              <option value="PostEx">PostEx (Book courier dispatch now)</option>
              <option value="Rider / same city">Rider / same city</option>
              <option value="Customer pickup">Customer pickup</option>
              <option value="Staff delivery">Staff delivery</option>
              <option value="Manual courier">Manual courier</option>
            </select>
          </label>
          <label>
            Order Status
            <select name="status" defaultValue="Unbooked">
              {newOrderInitialStatusOptions.map((status) => <option key={status} value={status}>{status}</option>)}
            </select>
          </label>
        </div>

        <div className="adminCard" style={{ padding: "12px 14px", marginBottom: "12px", background: "#f8fafc", border: "1px solid #e2e8f0" }}>
          <label style={{ margin: 0 }}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", marginBottom: "4px" }}>
              <Warehouse size={14} color="#0f766e" />
              <b>Ship From / Pickup Warehouse (PostEx Origin)</b>
              {pickupLoading && <span style={{ fontSize: "11px", color: "#64748b" }}>Loading saved addresses...</span>}
            </span>
            <select
              value={selectedPickupCode}
              onChange={(e) => {
                const newCode = e.target.value;
                setSelectedPickupCode(newCode);
                if (sameReturnAddress) setSelectedReturnCode(newCode);
              }}
              style={{ fontWeight: 600, color: "#0f172a", background: "#ffffff", border: "1px solid #cbd5e1" }}
            >
              {postexPickupAddresses.length > 0 ? (
                postexPickupAddresses.map((addr) => (
                  <option key={addr.addressCode} value={addr.addressCode}>
                    📍 {addr.cityName || addr.city} ({addr.addressCode}) — {addr.address ? (addr.address.length > 45 ? addr.address.slice(0, 45) + "..." : addr.address) : "Main Location"}
                  </option>
                ))
              ) : (
                <>
                  <option value="001">📍 Primary Warehouse (001)</option>
                </>
              )}
            </select>
            {selectedPickupObj?.address && (
              <small style={{ color: "#475569", marginTop: "3px", display: "block" }}>
                <b>Pickup Address:</b> {selectedPickupObj.address}
              </small>
            )}
          </label>

          <div style={{ marginTop: "10px", paddingTop: "8px", borderTop: "1px dashed #cbd5e1", display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "6px" }}>
            <label style={{ display: "inline-flex", alignItems: "center", gap: "7px", cursor: "pointer", fontSize: "12.5px", fontWeight: 600, color: "#334155", margin: 0 }}>
              <input
                type="checkbox"
                checked={sameReturnAddress}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setSameReturnAddress(checked);
                  if (checked) setSelectedReturnCode(selectedPickupCode);
                }}
                style={{ width: "16px", height: "16px", cursor: "pointer", accentColor: "#0f766e" }}
              />
              <span>Return address is same as pickup address</span>
            </label>
            {sameReturnAddress && (
              <span style={{ fontSize: "11px", color: "#059669", fontWeight: 600 }}>
                ✓ Return to: {selectedPickupObj?.cityName || "same origin"} ({selectedPickupCode})
              </span>
            )}
          </div>

          {!sameReturnAddress && (
            <div style={{ marginTop: "8px", padding: "8px 10px", background: "#fef3c7", borderRadius: "6px", border: "1px solid #fde68a" }}>
              <label style={{ margin: 0 }}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", color: "#92400e", marginBottom: "4px", fontSize: "12px", fontWeight: 700 }}>
                  <RotateCcw size={13} color="#b45309" />
                  <b>Return Address (RTO Warehouse in case parcel returns)</b>
                </span>
                <select
                  value={selectedReturnCode}
                  onChange={(e) => setSelectedReturnCode(e.target.value)}
                  style={{ fontWeight: 600, color: "#0f172a", background: "#ffffff", border: "1px solid #f59e0b" }}
                >
                  {postexPickupAddresses.length > 0 ? (
                    postexPickupAddresses.map((addr) => (
                      <option key={addr.addressCode} value={addr.addressCode}>
                        ↩️ {addr.cityName || addr.city} ({addr.addressCode}) — {addr.address ? (addr.address.length > 45 ? addr.address.slice(0, 45) + "..." : addr.address) : "Main Location"}
                      </option>
                    ))
                  ) : (
                    <>
                      <option value="001">↩️ Primary Return Warehouse (001)</option>
                    </>
                  )}
                </select>
                {selectedReturnObj?.address && (
                  <small style={{ color: "#78350f", marginTop: "3px", display: "block" }}>
                    <b>RTO Delivery Address:</b> {selectedReturnObj.address}
                  </small>
                )}
              </label>
            </div>
          )}
        </div>

        <input type="hidden" name="pickupAddressCode" value={selectedPickupObj?.addressCode || selectedPickupCode || "001"} />
        <input type="hidden" name="pickupCity" value={selectedPickupObj?.cityName || selectedPickupObj?.city || "Lahore"} />
        <input type="hidden" name="pickupAddress" value={selectedPickupObj?.address || ""} />

        <input type="hidden" name="returnAddressCode" value={selectedReturnObj?.addressCode || effectiveReturnCode || selectedPickupCode || "001"} />
        <input type="hidden" name="returnCity" value={selectedReturnObj?.cityName || selectedReturnObj?.city || selectedPickupObj?.cityName || "Lahore"} />
        <input type="hidden" name="returnAddress" value={selectedReturnObj?.address || selectedPickupObj?.address || ""} />

        <label>
          Full Shipping Address
          <textarea name="address" rows="2" required placeholder="House/Flat number, Street, Area, Landmark, City" />
        </label>

        <div className="inventoryListHead" style={{ marginTop: "12px" }}>
          <div>
            <h3>Order Items &amp; Products</h3>
            <span>Add catalog products or custom items</span>
          </div>
          <button type="button" onClick={() => setDraftItems((items) => [...items, makeItem()])}>+ Add another item</button>
        </div>

        {draftItems.map((entry, index) => {
          const selectedProduct = products.find((product) => String(product.id) === entry.productId);
          const rawSizes = selectedProduct?.sizes || selectedProduct?.size;
          const parsedSizes = Array.isArray(rawSizes) ? rawSizes : typeof rawSizes === "string" ? (() => { try { return JSON.parse(rawSizes); } catch { return [rawSizes]; } })() : [];
          const sizes = parsedSizes.length ? [...parsedSizes, "Custom"] : ["XS", "S", "M", "L", "XL", "XXL", "Free Size", "Custom"];
          const rawColors = selectedProduct?.colors || selectedProduct?.color;
          const parsedColors = Array.isArray(rawColors) ? rawColors : typeof rawColors === "string" ? (() => { try { return JSON.parse(rawColors); } catch { return [rawColors]; } })() : [];
          const colors = parsedColors.length ? [...parsedColors, "Custom"] : ["Default", "Custom"];
          const isCustomSize = entry.size === "Custom" || (entry.size && !sizes.filter((s) => s !== "Custom").includes(entry.size));

          return (
            <div className="adminCard" key={entry.key} style={{ padding: "14px", marginBottom: "10px", background: "#f8fafc", border: "1px solid #e2e8f0" }}>
              <div className="inventoryListHead">
                <b>Item {index + 1}</b>
                {draftItems.length > 1 && (
                  <button type="button" onClick={() => setDraftItems((items) => items.filter((item) => item.key !== entry.key))} style={{ color: "#ef4444" }}>
                    Remove
                  </button>
                )}
              </div>
              <label>
                Product
                <select value={entry.productId} onChange={(event) => updateItem(entry.key, { productId: event.target.value, size: "", color: "" })}>
                  {products.map((product) => (
                    <option key={product.id} value={product.id}>
                      {product.name} - {getCurrencySymbol()}{Number(product.price || 0).toLocaleString()}
                    </option>
                  ))}
                  <option value="__custom__">✏️ Custom / Other Suit Name</option>
                </select>
              </label>
              {selectedProduct ? (
                <div className="formRow">
                  <label>
                    Size
                    <select
                      value={sizes.includes(entry.size) ? entry.size : (entry.size ? "Custom" : "")}
                      onChange={(event) => updateItem(entry.key, { size: event.target.value })}
                    >
                      <option value="">Select Size</option>
                      {sizes.map((size) => <option key={size} value={size}>{size}</option>)}
                    </select>
                    {isCustomSize && (
                      <input
                        type="text"
                        value={entry.size === "Custom" ? "" : entry.size}
                        onChange={(event) => updateItem(entry.key, { size: event.target.value })}
                        placeholder="Type custom size (e.g. 38, M)"
                        style={{ marginTop: "4px" }}
                      />
                    )}
                  </label>
                  <label>
                    Color
                    <select value={entry.color} onChange={(event) => updateItem(entry.key, { color: event.target.value })}>
                      <option value="">Select Color</option>
                      {colors.map((color) => <option key={color} value={color}>{color}</option>)}
                    </select>
                    {entry.color === "Custom" && (
                      <input
                        type="text"
                        onChange={(event) => updateItem(entry.key, { color: event.target.value })}
                        placeholder="Type color name..."
                        style={{ marginTop: "4px" }}
                      />
                    )}
                  </label>
                </div>
              ) : (
                <div className="formRow">
                  <label>
                    Custom Item Name
                    <input required value={entry.customName} onChange={(event) => updateItem(entry.key, { customName: event.target.value })} placeholder="e.g. Lawn Embroidered 3-Piece" />
                  </label>
                  <label>
                    Variant / Size / Color
                    <input value={entry.size} onChange={(event) => updateItem(entry.key, { size: event.target.value })} placeholder="e.g. Medium / Maroon" />
                  </label>
                </div>
              )}
              <div className="formRow">
                <label>
                  Quantity
                  <input type="number" min="1" max="50" value={entry.quantity} onChange={(event) => updateItem(entry.key, { quantity: event.target.value })} />
                </label>
                <label>
                  Unit Price (PKR)
                  <input
                    type="number"
                    min="0"
                    value={selectedProduct ? Number(selectedProduct.price || 0) : entry.unitPrice}
                    onChange={(event) => updateItem(entry.key, { unitPrice: event.target.value })}
                    readOnly={!!selectedProduct}
                  />
                </label>
              </div>
            </div>
          );
        })}

        <input type="hidden" name="itemsJson" value={JSON.stringify(preparedItems)} />

        <div className="adminCard" style={{ padding: "14px", marginBottom: "12px", background: "#f0fdf4", border: "1px solid #bbf7d0" }}>
          <div className="formRow" style={{ marginBottom: "6px" }}>
            <span>Products Subtotal: <b>{getCurrencySymbol()}{productSubtotal.toLocaleString()}</b></span>
            <span>Delivery: <b>{deliveryFee ? `${getCurrencySymbol()}${deliveryFee.toLocaleString()}` : "Free"}</b></span>
          </div>
          <div className="formRow" style={{ marginBottom: "6px" }}>
            <span style={{ color: "#15803d" }}>Advance Received: <b>{getCurrencySymbol()}{amountPayableInAdvance.toLocaleString()}</b></span>
            <span style={{ color: amountPayableOnDelivery === 0 ? "#15803d" : "#1e40af" }}>
              Pay on Delivery (COD): <b>{getCurrencySymbol()}{amountPayableOnDelivery.toLocaleString()}</b>
            </span>
          </div>
          <div style={{ fontSize: "15px", fontWeight: 700, color: "#166534", borderTop: "1px solid #dcfce7", paddingTop: "6px" }}>
            Total Order Value: {getCurrencySymbol()}{orderTotal.toLocaleString()}
          </div>
        </div>

        <div className="adminCard" style={{ padding: "14px", marginBottom: "12px", background: "#fefce8", border: "1px solid #fde047" }}>
          <label style={{ margin: 0 }}>
            <b style={{ color: "#854d0e" }}>📝 Internal Notes &amp; Special Instructions</b>
            <textarea
              name="notes"
              rows="3"
              placeholder="Enter Instagram DM link, customer phone verification note, rider instructions, custom sizing remarks..."
              style={{ background: "#fff", border: "1px solid #facc15", marginTop: "6px" }}
            />
            <small style={{ color: "#a16207", display: "block", marginTop: "4px" }}>
              These internal notes will be saved and permanently shown on the order details card and list.
            </small>
          </label>
        </div>

        <button
          className="dialogSave"
          disabled={saving}
          aria-busy={saving}
          style={{
            width: "100%",
            padding: "12px",
            fontSize: "14px",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            gap: "8px",
            cursor: saving ? "not-allowed" : "pointer"
          }}
        >
          {saving ? (
            <>
              <Loader2 size={18} className="animate-spin" />
              <span>Saving &amp; Creating Order...</span>
            </>
          ) : (
            "Create Custom Order"
          )}
        </button>
      </form>
    </>
  );
}

function OrderDetailDrawer({ order, catalogProducts = [], onClose, onUpdate, canRecordRefund, onNavigateToEvents, onDelete, onDuplicate }) {
  const [drawerTab, setDrawerTab] = useState("order"); // "order" | "logistics" | "notes"
  const [isEditingItems, setIsEditingItems] = useState(false);
  const [tracking, setTracking] = useState(order.tracking || "");
  const [orderStage, setOrderStage] = useState(order.postexStatus || order.status || "Unbooked");
  const [paymentStatus, setPaymentStatus] = useState(order.paymentStatus || "COD pending");
  const [paymentReference, setPaymentReference] = useState(order.paymentReference || order.raw?.payment_reference || "");
  const [advancePaidAmount, setAdvancePaidAmount] = useState(Number(order.amountPayableInAdvance || 0));
  const [paymentAccountId, setPaymentAccountId] = useState("");
  const [fulfillmentStatus, setFulfillmentStatus] = useState(order.fulfillmentStatus || "Unfulfilled");
  const [deliveryMethod, setDeliveryMethod] = useState(order.deliveryMethod || (order.tracking ? "PostEx" : "Rider / same city"));
  const [risk, setRisk] = useState(order.risk || "Standard COD");
  const [tags, setTags] = useState((order.tags || []).join(", "));
  const [notes, setNotes] = useState(order.notes || order.internalNotes || "");
  const [returnStatus, setReturnStatus] = useState(order.operation?.returnStatus || "No return");
  const [returnReason, setReturnReason] = useState(order.operation?.returnReason || "");
  const [returnResolution, setReturnResolution] = useState(order.operation?.returnResolution || "");
  const [refundAmount, setRefundAmount] = useState(order.operation?.refundAmount || 0);
  const [refundMethod, setRefundMethod] = useState(order.operation?.refundMethod || "");
  const [saving, setSaving] = useState(false);
  const [duplicating, setDuplicating] = useState(false);
  const [auditTimeline, setAuditTimeline] = useState([]);
  const [bookingPostex, setBookingPostex] = useState(false);
  const [checkingPostex, setCheckingPostex] = useState(false);
  const [resyncingCapi, setResyncingCapi] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [saveMessage, setSaveMessage] = useState("");
  const [copiedTracking, setCopiedTracking] = useState(false);
  const [copiedAddress, setCopiedAddress] = useState(false);
  const [copiedOrderNumber, setCopiedOrderNumber] = useState(false);
  const [postexPickupAddresses, setPostexPickupAddresses] = useState([]);
  const [drawerPickupCode, setDrawerPickupCode] = useState(() => {
    return order.pickupAddressCode || order.courier_response?.pickupAddressCode || "001";
  });
  const [sameReturnAddress, setSameReturnAddress] = useState(() => {
    const pCode = order.pickupAddressCode || order.courier_response?.pickupAddressCode;
    const rCode = order.returnAddressCode || order.courier_response?.returnAddressCode;
    if (rCode && pCode && rCode !== pCode) return false;
    return true;
  });
  const [drawerReturnCode, setDrawerReturnCode] = useState(() => {
    return order.returnAddressCode || order.courier_response?.returnAddressCode || order.pickupAddressCode || order.courier_response?.pickupAddressCode || "001";
  });
  const [pickupLoading, setPickupLoading] = useState(false);
  const [orderItems, setOrderItems] = useState(() => normalizeOrderItems(order));
  const items = orderItems;
  const returnStatusOptions = returnWorkflowTransitions[order.operation?.returnStatus || "No return"] || [returnStatus];
  const restoringReturnedStock = order.operation?.returnStatus !== "Return received" && returnStatus === "Return received";

  useEffect(() => {
    const targetId = order.rawId || order.raw?.id;
    if (!targetId) return;
    let active = true;
    apiFetch(`/api/v1/orders/${encodeURIComponent(targetId)}`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (active && Array.isArray(data?.auditTimeline)) {
          setAuditTimeline(data.auditTimeline);
        }
      })
      .catch(() => {});
    return () => { active = false; };
  }, [order.rawId, order.raw?.id]);

  async function handleDuplicateCurrent() {
    if (!onDuplicate || duplicating) return;
    setDuplicating(true);
    setSaveError("");
    try {
      await onDuplicate(order);
    } catch (err) {
      setSaveError(err.message || "Unable to duplicate order.");
    } finally {
      setDuplicating(false);
    }
  }

  useEffect(() => {
    let active = true;
    setPickupLoading(true);
    apiFetch("/api/v1/couriers/postex/pickup-addresses")
      .then((res) => res.json())
      .then((data) => {
        if (!active) return;
        if (data.success && Array.isArray(data.addresses) && data.addresses.length) {
          setPostexPickupAddresses(data.addresses);
          const currentCode = order.pickupAddressCode || order.courier_response?.pickupAddressCode;
          if (currentCode) {
            setDrawerPickupCode(currentCode);
          } else {
            const defaultAddr = data.addresses.find((a) => a.addressCode === data.defaultAddressCode) || data.addresses[0];
            if (defaultAddr) setDrawerPickupCode(defaultAddr.addressCode);
          }
          const currentRetCode = order.returnAddressCode || order.courier_response?.returnAddressCode;
          if (currentRetCode) {
            setDrawerReturnCode(currentRetCode);
          }
        }
      })
      .catch((err) => {
        console.warn("Failed to load PostEx pickup addresses:", err);
      })
      .finally(() => {
        if (active) setPickupLoading(false);
      });
    return () => { active = false; };
  }, [order.pickupAddressCode, order.courier_response?.pickupAddressCode, order.returnAddressCode, order.courier_response?.returnAddressCode]);

  const selectedPickupObj = postexPickupAddresses.find((a) => a.addressCode === drawerPickupCode)
    || postexPickupAddresses[0]
    || { addressCode: drawerPickupCode || "001", cityName: order.pickupCity || "Primary Warehouse", address: order.pickupAddress || "" };

  const effectiveReturnCode = sameReturnAddress ? drawerPickupCode : drawerReturnCode;
  const selectedReturnObj = postexPickupAddresses.find((a) => a.addressCode === effectiveReturnCode)
    || selectedPickupObj;

  function handlePickupAddressChange(code) {
    setDrawerPickupCode(code);
    if (sameReturnAddress) setDrawerReturnCode(code);
    const chosen = postexPickupAddresses.find((a) => a.addressCode === code);
    if (chosen) {
      const city = chosen.cityName || chosen.city || "";
      const currentTags = tags.split(",").map((t) => t.trim()).filter((t) => Boolean(t) && !t.startsWith("Ship From:"));
      if (city) currentTags.push(`Ship From: ${city}`);
      setTags(currentTags.join(", "));
      saveChanges({
        pickupAddressCode: code,
        pickupCity: city,
        pickupAddress: chosen.address || "",
        ...(sameReturnAddress ? {
          returnAddressCode: code,
          returnCity: city,
          returnAddress: chosen.address || "",
        } : {}),
        tags: currentTags,
      });
    }
  }

  function handleReturnAddressChange(code) {
    setDrawerReturnCode(code);
    const chosen = postexPickupAddresses.find((a) => a.addressCode === code);
    if (chosen) {
      const city = chosen.cityName || chosen.city || "";
      const currentTags = tags.split(",").map((t) => t.trim()).filter((t) => Boolean(t) && !t.startsWith("Return To:"));
      if (city && city !== selectedPickupObj?.cityName) currentTags.push(`Return To: ${city}`);
      setTags(currentTags.join(", "));
      saveChanges({
        returnAddressCode: code,
        returnCity: city,
        returnAddress: chosen.address || "",
        tags: currentTags,
      });
    }
  }

  useEffect(() => {
    setTracking(order.tracking || "");
    const initialStage = order.status || order.postexStatus || "Unbooked";
    setOrderStage(initialStage);
    setOrderItems(normalizeOrderItems(order));
  }, [order.id, order.rawId, order.order_number, order.tracking, order.status, order.postexStatus, JSON.stringify(order.items), JSON.stringify(order.order_items)]);

  function updateItemField(index, field, value) {
    setOrderItems((prev) => {
      const copy = [...prev];
      copy[index] = { ...copy[index], [field]: value };
      if (field === "name") copy[index].title = value;
      if (field === "title") copy[index].name = value;
      return copy;
    });
  }

  function handleSelectProduct(index, productName) {
    const foundProduct = catalogProducts.find((p) => p.name === productName);
    if (foundProduct) {
      const parsedSizes = Array.isArray(foundProduct.size) ? foundProduct.size : typeof foundProduct.size === "string" ? (() => { try { return JSON.parse(foundProduct.size); } catch { return [foundProduct.size]; } })() : [];
      const parsedColors = Array.isArray(foundProduct.color) ? foundProduct.color : typeof foundProduct.color === "string" ? (() => { try { return JSON.parse(foundProduct.color); } catch { return [foundProduct.color]; } })() : [];

      setOrderItems((prev) => {
        const copy = [...prev];
        copy[index] = {
          ...copy[index],
          name: foundProduct.name,
          title: foundProduct.name,
          sku: foundProduct.article_number || foundProduct.stock_id || copy[index].sku || "",
          price: Number(foundProduct.price || copy[index].price || 0),
          imageUrl: foundProduct.img || foundProduct.images?.[0] || copy[index].imageUrl || "",
          size: parsedSizes[0] || copy[index].size || "M",
          color: parsedColors[0] || copy[index].color || "",
          productId: foundProduct.id || null,
          product_id: foundProduct.id || null,
        };
        return copy;
      });
    } else if (productName === "__custom__") {
      setOrderItems((prev) => {
        const copy = [...prev];
        const existingName = copy[index].name || copy[index].title || "";
        const customTitle = existingName && existingName !== "Custom Product" && !catalogProducts.some((p) => p.name === existingName) ? existingName : "Custom Product";
        copy[index] = {
          ...copy[index],
          name: customTitle,
          title: customTitle,
          productId: null,
          product_id: null,
        };
        return copy;
      });
    }
  }

  function handleAddProductItem() {
    const defaultProduct = catalogProducts[0];
    const newItem = {
      id: `manual-${Date.now()}`,
      name: defaultProduct ? defaultProduct.name : "Custom Product",
      title: defaultProduct ? defaultProduct.name : "Custom Product",
      sku: defaultProduct ? (defaultProduct.article_number || defaultProduct.stock_id || "") : "",
      price: defaultProduct ? Number(defaultProduct.price || 0) : 3000,
      quantity: 1,
      size: "M",
      color: "",
      imageUrl: defaultProduct?.img || defaultProduct?.images?.[0] || "",
      productId: defaultProduct?.id || null,
    };
    setOrderItems((prev) => [...prev, newItem]);
    setIsEditingItems(true);
  }

  function handleRemoveProductItem(index) {
    if (orderItems.length <= 1) {
      alert("An order must have at least one product.");
      return;
    }
    setOrderItems((prev) => prev.filter((_, i) => i !== index));
  }

  const rawPhoneDigits = String(order.phone || "").replace(/\D/g, "");
  const waPhone = rawPhoneDigits.startsWith("0") ? `92${rawPhoneDigits.slice(1)}` : rawPhoneDigits.startsWith("92") ? rawPhoneDigits : `92${rawPhoneDigits}`;

  async function resyncOrderMetaPurchase() {
    if (resyncingCapi || saving) return;
    setResyncingCapi(true);
    setSaveError("");
    setSaveMessage("");
    try {
      const orderRef = order.order_number || String(order.id).replace(/^#/, "");
      const response = await apiFetch("/api/v1/events/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "sync_order_purchase",
          orderId: orderRef,
          orderData: order,
        }),
      });
      const result = await response.json();
      if (!response.ok || result.success === false) {
        throw new Error(result.error || result.capiResult?.error || "Meta CAPI dispatch was not accepted.");
      }
      setSaveMessage(`✅ Meta Purchase event dispatched successfully for order ${orderRef}!`);
    } catch (err) {
      setSaveError(`Meta CAPI error: ${err.message}`);
    } finally {
      setResyncingCapi(false);
    }
  }

  const savedMoney = orderMoney(order);
  const preview = orderMoney(order, { items: orderItems, advance: Number(advancePaidAmount || 0) });
  const calculatedItemsTotal = preview.subtotal;
  const deliveryChargeVal = preview.delivery;
  const calculatedOrderTotal = preview.total;
  const currentAdvance = preview.advance;
  const currentCod = preview.cod;
  const unsavedTotalChange = Math.abs(preview.total - savedMoney.total) >= 1 || Math.abs(preview.advance - savedMoney.advance) >= 1;

  function changes(overrides = {}) {
    const adv = Number(advancePaidAmount || 0);
    const tot = calculatedOrderTotal;
    const isPrepaid = adv >= tot && tot > 0;
    const option = isPrepaid ? "full_advance" : (adv > 0 ? "cod_delivery_advance" : "cod");
    return {
      ...(order.raw?.version !== undefined ? { expectedVersion: order.raw.version } : {}),
      tracking,
      status: orderStage,
      postexStatus: orderStage,
      paymentStatus,
      paymentOption: option,
      paymentMethod: isPrepaid ? "full_advance" : "cod",
      paymentAccountId: paymentAccountId || undefined,
      paymentReference,
      amountPayableInAdvance: adv,
      confirmationStatus: order.confirmationStatus,
      fulfillmentStatus,
      deliveryMethod,
      pickupAddressCode: drawerPickupCode,
      pickupCity: selectedPickupObj?.cityName || selectedPickupObj?.city || "",
      pickupAddress: selectedPickupObj?.address || "",
      returnAddressCode: effectiveReturnCode,
      returnCity: selectedReturnObj?.cityName || selectedReturnObj?.city || "",
      returnAddress: selectedReturnObj?.address || "",
      risk,
      tags: tags.split(",").map((tag) => tag.trim()).filter(Boolean),
      notes,
      items: orderItems,
      operation: {
        returnStatus,
        returnReason,
        returnResolution,
        refundAmount: Number(refundAmount || 0),
        refundMethod,
      },
      ...overrides,
    };
  }

  async function saveChanges(overrides = {}) {
    setSaving(true);
    setSaveError("");
    setSaveMessage("");
    try {
      const payload = changes(overrides);
      const saved = await onUpdate(order, payload);
      if (saved) {
        if (saved.items) {
          setOrderItems(normalizeOrderItems({ ...order, items: saved.items, order_items: saved.items }));
        }
        if (saved?.inventoryRestore?.restored) {
          setSaveMessage(`Order saved. ${saved.inventoryRestore.restoredItems} item(s) restored to stock.`);
        } else if (saved?.operationPersistence === "unavailable" || saved?.operationPersistence === "failed") {
          setSaveMessage(saved.operationError || "Core details saved, but return/refund workflow was not saved.");
        } else {
          setSaveMessage("✅ Order changes saved successfully!");
        }
      }
      return saved;
    } catch (error) {
      setSaveError(error.message || "Order changes could not be saved.");
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function bookWithPostex() {
    if (bookingPostex || saving) return;
    setBookingPostex(true);
    setSaving(true);
    setSaveError("");
    setSaveMessage("");
    try {
      const targetOrderId = order.rawId || order.raw?.id || String(order.id).replace(/^#/, "");
      const response = await apiFetch(`/api/v1/couriers/book/${encodeURIComponent(targetOrderId)}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          orderId: targetOrderId,
          orderRef: order.order_number || String(order.id).replace(/^#/, ""),
          total: savedMoney.total,
          paymentOption: savedMoney.isFullyAdvanced ? "full_advance" : savedMoney.hasAdvance ? "cod_delivery_advance" : "cod",
          deliveryCharges: savedMoney.delivery,
          advancePaid: savedMoney.advance,
          paymentStatus,
          bookPostex: true,
          deliveryMethod: "PostEx",
          pickupAddressCode: drawerPickupCode,
          pickupCity: selectedPickupObj?.cityName || selectedPickupObj?.city || "",
          pickupAddress: selectedPickupObj?.address || "",
          returnAddressCode: effectiveReturnCode,
          returnCity: selectedReturnObj?.cityName || selectedReturnObj?.city || "",
          returnAddress: selectedReturnObj?.address || "",
          source: order.source,
          notes,
          customer: {
            name: order.customer,
            phone: order.phone,
            address: order.address,
            city: order.city,
          },
          items,
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Unable to book PostEx order.");
      const trackingNumber = result.trackingNumber || result.tracking;
      setTracking(trackingNumber);
      setOrderStage(result.courierStatus || "booked");
      setFulfillmentStatus("Booked with PostEx");
      setDeliveryMethod("PostEx");
      const originCity = selectedPickupObj?.cityName || selectedPickupObj?.city || "";
      const returnCity = selectedReturnObj?.cityName || selectedReturnObj?.city || "";
      const updatedTags = [...new Set([
        ...tags.split(",").map((t) => t.trim()).filter((t) => Boolean(t) && !t.startsWith("Ship From:") && !t.startsWith("Return To:")),
        originCity ? `Ship From: ${originCity}` : null,
        (returnCity && returnCity !== originCity) ? `Return To: ${returnCity}` : null,
      ].filter(Boolean))];
      setTags(updatedTags.join(", "));

      await saveChanges({
        tracking: trackingNumber,
        status: result.courierStatus || "booked",
        postexStatus: result.courierStatus || "booked",
        fulfillmentStatus: "Booked with PostEx",
        pickupAddressCode: drawerPickupCode,
        pickupCity: originCity,
        pickupAddress: selectedPickupObj?.address || "",
        returnAddressCode: effectiveReturnCode,
        returnCity: returnCity,
        returnAddress: selectedReturnObj?.address || "",
        tags: updatedTags,
      });
      setSaveMessage(`✅ Successfully booked with PostEx! Tracking: ${trackingNumber}`);
    } catch (error) {
      setSaveError(error.message || "Unable to create PostEx booking.");
    } finally {
      setBookingPostex(false);
      setSaving(false);
    }
  }

  function copyTrackingToClipboard() {
    if (!tracking) return;
    navigator.clipboard?.writeText(tracking);
    setCopiedTracking(true);
    setTimeout(() => setCopiedTracking(false), 2000);
  }

  function copyAddressToClipboard() {
    const fullAddr = [
      order.customer,
      order.phone,
      order.address || order.city,
      order.city ? `City: ${order.city}` : ""
    ].filter(Boolean).join("\n");
    if (!fullAddr) return;
    navigator.clipboard?.writeText(fullAddr);
    setCopiedAddress(true);
    setTimeout(() => setCopiedAddress(false), 2000);
  }

  function copyOrderNumberToClipboard() {
    const num = order.order_number || String(order.id).replace(/^#/, "");
    if (!num) return;
    navigator.clipboard?.writeText(num);
    setCopiedOrderNumber(true);
    setTimeout(() => setCopiedOrderNumber(false), 2000);
  }

  async function checkLivePostexStatus() {
    if (!tracking || tracking.startsWith("MANUAL-")) return;
    setCheckingPostex(true);
    setSaveError("");
    setSaveMessage("");
    try {
      const res = await apiFetch("/api/v1/couriers/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId: order.rawId || order.raw?.id || order.id }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not check PostEx status");
      if (data.rawStatus) {
        setOrderStage(data.rawStatus);
        setSaveMessage(`✅ Live PostEx status: ${data.rawStatus}`);
        await onUpdate(order, { postexStatus: data.rawStatus, status: data.rawStatus });
      }
    } catch (err) {
      setSaveError(err.message || "Failed to check live PostEx status");
    } finally {
      setCheckingPostex(false);
    }
  }

  async function unbookOrder() {
    if (!window.confirm(`Are you sure you want to mark order ${order.id} status as Unbooked?`)) return;
    setOrderStage("Unbooked");
    setFulfillmentStatus("Unfulfilled");
    await saveChanges({
      status: "Unbooked",
      postexStatus: "Unbooked",
      orderStage: "Unbooked",
      fulfillmentStatus: "Unfulfilled",
    });
  }

  function escapePrintText(value = "") {
    return String(value || "").replace(/[&<>"]/g, (char) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      "\"": "&quot;",
    }[char]));
  }

  function printDocument({ title, subtitle, compact = false }) {
    const total = preview.total;
    const rows = items.map((item) => {
      const quantity = Number(item.quantity || 0);
      const unitPrice = Number(item.price || 0);
      const lineTotal = quantity * unitPrice;
      return `<tr>
        <td><b>${escapePrintText(item.name || item.title)}</b><small>${escapePrintText([item.sku, item.size, item.color].filter(Boolean).join(" / "))}</small></td>
        <td>${quantity}</td>
        ${compact ? "" : `<td>${getCurrencySymbol()}${unitPrice.toLocaleString()}</td><td>${getCurrencySymbol()}${lineTotal.toLocaleString()}</td>`}
      </tr>`;
    }).join("");
    const slip = window.open("", "_blank", "width=760,height=900");
    if (!slip) return;
    slip.document.write(`<!doctype html><html><head><title>${escapePrintText(title)} ${escapePrintText(order.id)}</title><style>
      body{font-family:Arial,sans-serif;margin:0;color:#173d29;background:#fff}
      main{padding:32px}
      header{display:flex;justify-content:space-between;gap:24px;border-bottom:2px solid #173d29;padding-bottom:18px;margin-bottom:22px}
      h1{margin:0;font-size:28px;letter-spacing:.02em}
      p{margin:4px 0;color:#59675d;line-height:1.45}
      .box{border:1px solid #dfe7df;border-radius:10px;padding:16px;margin:14px 0}
      .grid{display:grid;grid-template-columns:1fr 1fr;gap:14px}
      table{width:100%;border-collapse:collapse;margin-top:18px}
      th{text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:#59675d;border-bottom:1px solid #dfe7df;padding:10px}
      td{border-bottom:1px solid #eef2ee;padding:12px 10px;vertical-align:top}
      td small{display:block;color:#6b766e;margin-top:4px}
      .total{margin-left:auto;max-width:320px}
      .total div{display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid #eef2ee}
      .total b{font-size:18px}
      @media print{button{display:none} main{padding:20px}}
    </style></head><body><main>
      <header><div><h1>CommerceOS</h1><p>${escapePrintText(subtitle)}</p></div><div><p><b>Order</b> ${escapePrintText(order.id)}</p><p><b>Date</b> ${escapePrintText(order.date || "")}</p><p><b>Status</b> ${escapePrintText(orderStage)}</p></div></header>
      <section class="grid">
        <div class="box"><b>Customer</b><p>${escapePrintText(order.customer)}</p><p>${escapePrintText(order.phone || "No phone saved")}</p></div>
        <div class="box"><b>Delivery</b><p>${escapePrintText(order.address || order.city || "No address saved")}</p><p>${escapePrintText(deliveryMethod)}${tracking ? ` — ${escapePrintText(tracking)}` : ""}</p></div>
      </section>
      <table><thead><tr><th>Item</th><th>Qty</th>${compact ? "" : "<th>Unit price</th><th>Total</th>"}</tr></thead><tbody>${rows}</tbody></table>
      ${compact ? `<div class="box"><b>Packing note</b><p>${escapePrintText(notes || "Check product, size, colour and packaging before dispatch.")}</p></div>` : `<section class="total"><div><span>Items</span><span>${items.reduce((sum, item) => sum + Number(item.quantity || 0), 0)}</span></div><div><span>Payment</span><span>${escapePrintText(paymentStatus)}</span></div><div><b>Total</b><b>${getCurrencySymbol()}${total.toLocaleString()}</b></div></section>`}
    </main><script>window.onload=()=>{window.print();}</script></body></html>`);
    slip.document.close();
  }

  function printInvoice() {
    printDocument({
      title: "Invoice",
      subtitle: "Customer invoice / order receipt",
      compact: false,
    });
  }

  function printPackingSlip() {
    printDocument({
      title: "Packing Slip",
      subtitle: "Warehouse packing slip — prices hidden",
      compact: true,
    });
  }

  const rawStatusLower = String(orderStage || "").toLowerCase();
  const isDelivered = rawStatusLower.includes("deliver") && !rawStatusLower.includes("out for delivery");
  const isReturned = rawStatusLower.includes("return");
  const isCancelled = rawStatusLower.includes("cancel") || rawStatusLower.includes("void");
  const isOutForDelivery = rawStatusLower.includes("out for delivery") || rawStatusLower.includes("attempt");
  const isInTransit = rawStatusLower.includes("transit") || rawStatusLower.includes("warehouse") || rawStatusLower.includes("transfer") || rawStatusLower.includes("rider");
  const isBooked = Boolean(tracking && !tracking.startsWith("MANUAL-")) || rawStatusLower.includes("book");
  const isPacking = fulfillmentStatus === "Packing" || rawStatusLower.includes("pack");
  const isConfirmed = order.confirmationStatus === "Confirmed" || paymentStatus === "Payment Verified" || paymentStatus === "Paid";

  const advNum = Number(advancePaidAmount || 0);
  const isPaymentPaidOrVerified = paymentStatus === "Payment Verified" || paymentStatus === "Paid";
  const isPaymentProofSubmitted = paymentStatus === "Proof Submitted" || paymentStatus === "Advance Pending";
  const isPaymentRejected = paymentStatus === "Payment Rejected";
  const isCodOrder = advNum === 0 && (paymentStatus === "COD pending" || !isPaymentPaidOrVerified);
  const isPendingVerification = (advNum > 0 || isPaymentProofSubmitted) && !isPaymentPaidOrVerified && !isPaymentRejected;

  let currentStepIndex = 0;
  if (isDelivered) currentStepIndex = 4;
  else if (isOutForDelivery || isInTransit) currentStepIndex = 3;
  else if (isBooked) currentStepIndex = 2;
  else if (isPacking || isConfirmed) currentStepIndex = 1;
  else currentStepIndex = 0;

  const waOrderRef = order.order_number || order.id || "";
  const waItemsText = (orderItems || []).map((it) => `${it.name || it.title || "Item"}${it.size ? ` (${it.size})` : ""}`).join(", ");
  const waPrefilledText = encodeURIComponent(
    `Hello ${order.customer || ""},\nThis is an order confirmation for #${waOrderRef}.\n\nItems: ${waItemsText}\nTotal: ${getCurrencySymbol()}${calculatedOrderTotal.toLocaleString()}\nCity: ${order.city || "—"}\nAddress: ${order.address || ""}\n\nPlease reply to confirm your delivery details so we can dispatch your order.`
  );
  const waLink = `https://wa.me/${waPhone}?text=${waPrefilledText}`;

  const stepperSteps = [
    { label: "1. Verification", sub: "Customer Confirm", icon: "💬" },
    { label: "2. Packing", sub: "Order Prep", icon: "📦" },
    { label: "3. Booked", sub: "Carrier Label", icon: "🏷️" },
    { label: "4. Dispatched", sub: "In Transit", icon: "🚚" },
    { label: "5. Delivered", sub: "Completed", icon: "✅" },
  ];

  const customerInitials = String(order.customer || "GC")
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((n) => n[0].toUpperCase())
    .join("") || "C";

  let nextStepInfo = {
    step: "Step 1: Contact & Verify",
    actionEng: "Contact customer via WhatsApp or phone to confirm delivery address and order details",
    badge: "Verification Needed",
    bg: "#fffbeb",
    border: "#fde68a",
    text: "#92400e",
    ctaText: "💬 WhatsApp Customer",
    ctaType: "link",
    ctaHref: waLink,
    icon: "💬"
  };

  if (isDelivered) {
    nextStepInfo = {
      step: "Completed",
      actionEng: `Order delivered and payment (${getCurrencySymbol()}${currentCod.toLocaleString()} COD) settled`,
      badge: "Delivered",
      bg: "#f0fdf4",
      border: "#bbf7d0",
      text: "#166534",
      ctaText: "📄 View Invoice",
      ctaType: "invoice",
      icon: "✅"
    };
  } else if (isReturned) {
    nextStepInfo = {
      step: "Returned",
      actionEng: "Shipment returned to warehouse. Inspect items for restocking and refund processing",
      badge: "Returned",
      bg: "#fef2f2",
      border: "#fecaca",
      text: "#991b1b",
      ctaText: "📝 Open Notes & Returns",
      ctaType: "tab_notes",
      icon: "↩️"
    };
  } else if (isCancelled) {
    nextStepInfo = {
      step: "Cancelled",
      actionEng: "Order is cancelled and reserved inventory has been released",
      badge: "Cancelled",
      bg: "#f8fafc",
      border: "#cbd5e1",
      text: "#475569",
      icon: "❌"
    };
  } else if (isOutForDelivery) {
    nextStepInfo = {
      step: "Step 4: Out For Delivery",
      actionEng: `Courier out for delivery. COD due: ${getCurrencySymbol()}${currentCod.toLocaleString()}`,
      badge: "Out for Delivery",
      bg: "#faf5ff",
      border: "#e9d5ff",
      text: "#6b21a8",
      ctaText: "🔄 Check Live Status",
      ctaType: "check_status",
      icon: "🛵"
    };
  } else if (isInTransit) {
    nextStepInfo = {
      step: "Step 4: In Transit",
      actionEng: "Shipment is in transit with the carrier. Refresh tracking for live updates",
      badge: "In Transit",
      bg: "#eff6ff",
      border: "#bfdbfe",
      text: "#1e40af",
      ctaText: "🔄 Check Live Status",
      ctaType: "check_status",
      icon: "🚚"
    };
  } else if (isBooked) {
    nextStepInfo = {
      step: "Step 3: Ready for Handover",
      actionEng: `Booked with carrier (Tracking: ${tracking}). Print packing slip and hand over to courier`,
      badge: "Booked with Courier",
      bg: "#f0fdf4",
      border: "#bbf7d0",
      text: "#166534",
      ctaText: "📦 Print Packing Slip",
      ctaType: "packing_slip",
      icon: "🏷️"
    };
  } else if (isConfirmed || isPacking) {
    nextStepInfo = {
      step: "Step 3: Carrier Booking",
      actionEng: "Order verified and packed. Book shipment with an active carrier to generate tracking",
      badge: "Ready for Courier",
      bg: "#f0fdf4",
      border: "#86efac",
      text: "#166534",
      ctaText: "⚡ Book Shipment",
      ctaType: "book_postex",
      icon: "⚡"
    };
  }

  return (
    <div
      className="shopifyOrderModalOverlay"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <div className="shopifyOrderModalContainer">
        {/* Shopify Sticky Top Bar */}
        <header className="shopifyOrderTopBar">
          <div className="shopifyOrderTopLeft">
            <button
              type="button"
              className="shopifyBackBtn"
              onClick={onClose}
              title="Back to orders list"
              aria-label="Back to orders"
            >
              <ChevronLeft size={18} />
            </button>
            <div className="shopifyOrderTopInfo">
              <div className="shopifyOrderTopTitleRow">
                <h2 className="shopifyOrderTopTitle">Order {order.id}</h2>
                <button
                  type="button"
                  className="shopifyOrderCopyBtn"
                  onClick={copyOrderNumberToClipboard}
                  title="Copy order number"
                >
                  <Copy size={11} />
                  <span>{copiedOrderNumber ? "Copied" : "Copy"}</span>
                </button>
                {/* Payment pill */}
                {paymentStatus === "Paid" || (isPaymentPaidOrVerified && advNum >= calculatedOrderTotal && calculatedOrderTotal > 0) ? (
                  <span className="shopifyPill paid"><span className="pillDot" /> 100% Prepaid</span>
                ) : isPaymentPaidOrVerified && advNum > 0 ? (
                  <span className="shopifyPill partially_paid"><span className="pillDot" /> Adv Verified ({getCurrencySymbol()}{advNum.toLocaleString()})</span>
                ) : isPaymentRejected ? (
                  <span className="shopifyPill returned"><span className="pillDot" /> Payment Rejected</span>
                ) : isPaymentProofSubmitted || (advNum > 0 && !isPaymentPaidOrVerified) ? (
                  <span className="shopifyPill pending" style={{ background: "#fffbeb", color: "#b45309", borderColor: "#fde68a" }}>
                    <span className="pillDot" style={{ background: "#d97706" }} /> Adv Pending ({getCurrencySymbol()}{advNum.toLocaleString()})
                  </span>
                ) : isDelivered ? (
                  <span className="shopifyPill paid"><span className="pillDot" /> COD Collected</span>
                ) : (
                  <span className="shopifyPill pending"><span className="pillDot" /> COD Pending</span>
                )}
                {/* Fulfillment pill */}
                {isDelivered ? (
                  <span className="shopifyPill delivered"><span className="pillDot" /> Delivered</span>
                ) : isReturned ? (
                  <span className="shopifyPill returned"><span className="pillDot" /> Returned</span>
                ) : isCancelled ? (
                  <span className="shopifyPill" style={{ background: "#f1f5f9", color: "#475569", borderColor: "#cbd5e1" }}><span className="pillDot" style={{ background: "#64748b" }} /> Cancelled</span>
                ) : isOutForDelivery || isInTransit ? (
                  <span className="shopifyPill in_transit"><span className="pillDot" /> In transit</span>
                ) : isBooked ? (
                  <span className="shopifyPill in_transit"><span className="pillDot" /> Booked with Carrier</span>
                ) : isPacking ? (
                  <span className="shopifyPill pending" style={{ background: "#fffbeb", color: "#b45309", borderColor: "#fde68a" }}><span className="pillDot" style={{ background: "#d97706" }} /> Packing &amp; Prep</span>
                ) : (
                  <span className="shopifyPill unfulfilled"><span className="pillDot" /> Unfulfilled</span>
                )}
              </div>
              <div className="shopifyOrderTopSub" style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", fontSize: "12px" }}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
                  <Calendar size={12} color="#6b7280" /> {order.date}
                </span>
                <span style={{ color: "#d1d5db" }}>•</span>
                <span style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
                  <User size={12} color="#6b7280" /> {order.customer || "Guest Customer"}
                </span>
                <span style={{ color: "#d1d5db" }}>•</span>
                <span style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
                  <MapPin size={12} color="#6b7280" /> {order.city || "—"}
                </span>
                <span style={{ color: "#d1d5db" }}>•</span>
                <span style={{ display: "inline-flex", alignItems: "center", gap: "4px", background: "#f3f4f6", padding: "1px 7px", borderRadius: "4px", fontSize: "11px", fontWeight: 600, color: "#374151" }}>
                  {orderSourceBadge(order.source).label}
                </span>
              </div>
            </div>
          </div>

          <div className="shopifyOrderTopRight">
            {/* Print Document Group */}
            <div className="shopifyButtonGroup">
              <button
                type="button"
                onClick={printInvoice}
                title="Print Customer Invoice Receipt"
              >
                <Printer size={13} />
                <span>Invoice</span>
              </button>
              <button
                type="button"
                onClick={printPackingSlip}
                title="Print Warehouse Packing Slip"
              >
                <Package size={13} />
                <span>Packing slip</span>
              </button>
              {onDuplicate && (
                <button
                  type="button"
                  onClick={handleDuplicateCurrent}
                  disabled={duplicating || saving}
                  title="Duplicate this order as a new Draft order"
                >
                  <Copy size={13} />
                  <span>{duplicating ? "Cloning..." : "Duplicate"}</span>
                </button>
              )}
            </div>

            {onDelete && (
              <button
                type="button"
                className="shopifyBtnTertiaryDanger"
                onClick={() => onDelete(order)}
                title={
                  String(order.status || order.raw?.status || "").trim().toLowerCase() === "draft"
                    ? "Delete draft order permanently"
                    : "Cancel and archive this order"
                }
              >
                {String(order.status || order.raw?.status || "").trim().toLowerCase() === "draft" ? (
                  <>
                    <Trash2 size={13} />
                    <span>Delete Draft</span>
                  </>
                ) : (
                  <>
                    <XCircle size={13} />
                    <span>Cancel &amp; Archive</span>
                  </>
                )}
              </button>
            )}

            <button
              type="button"
              className="shopifyBtnPrimary"
              onClick={() => saveChanges()}
              disabled={saving}
              style={{ padding: "8px 18px", fontSize: "13px", fontWeight: 700, display: "inline-flex", alignItems: "center", gap: "6px" }}
            >
              {saving ? (
                <>
                  <Loader2 size={15} className="animate-spin" />
                  <span>Saving...</span>
                </>
              ) : (
                <>
                  <Check size={14} />
                  <span>Save Changes</span>
                </>
              )}
            </button>

            <button
              type="button"
              className="shopifyBackBtn"
              onClick={onClose}
              title="Close"
              aria-label="Close"
            >
              <X size={18} />
            </button>
          </div>
        </header>

        {/* Alerts & Messages */}
        <div style={{ maxWidth: "1140px", width: "100%", margin: "16px auto 0", padding: "0 20px" }}>
          {saveError && (
            <div style={{ background: "#fef2f2", border: "1.5px solid #fca5a5", color: "#991b1b", padding: "10px 16px", borderRadius: "8px", fontSize: "13px", fontWeight: 600, marginBottom: "12px", display: "flex", alignItems: "center", gap: "8px" }}>
              <span>⚠️</span> {saveError}
            </div>
          )}
          {saveMessage && (
            <div style={{ background: "#f0fdf4", border: "1.5px solid #86efac", color: "#166534", padding: "10px 16px", borderRadius: "8px", fontSize: "13px", fontWeight: 600, marginBottom: "12px", display: "flex", alignItems: "center", gap: "8px" }}>
              <span>✅</span> {saveMessage}
            </div>
          )}
          {unsavedTotalChange && (
            <div style={{ background: "#eff6ff", border: "1.5px solid #93c5fd", color: "#1e40af", padding: "10px 16px", borderRadius: "8px", fontSize: "13px", fontWeight: 600, marginBottom: "12px", display: "flex", alignItems: "center", gap: "8px" }}>
              <span>ℹ️</span> Edits pending: Subtotal or advance modified. Press <b>Save Changes</b> in the top bar to persist.
            </div>
          )}
          {savedMoney.codMismatch && (
            <div style={{ background: "#fffbeb", border: "1.5px solid #fcd34d", color: "#92400e", padding: "10px 16px", borderRadius: "8px", fontSize: "13px", fontWeight: 600, marginBottom: "12px", display: "flex", alignItems: "center", gap: "8px" }}>
              <span>⚠️</span> PostEx booking COD mismatch: PostEx is set to collect {getCurrencySymbol()}{savedMoney.bookedCod?.toLocaleString()}. Due amount is {getCurrencySymbol()}{savedMoney.cod?.toLocaleString()}.
            </div>
          )}

          {/* Visual 5-Step Order Stepper & Smart Next Action Hub */}
          <div className="shopifyOrderStepperCard">
            {/* Visual Stepper */}
            <div className="shopifyOrderStepper">
              {stepperSteps.map((step, idx) => {
                const isCompleted = idx < currentStepIndex;
                const isActive = idx === currentStepIndex;
                return (
                  <Fragment key={step.label}>
                    <div className={`shopifyStepperStep ${isCompleted ? "completed" : ""} ${isActive ? "active" : ""}`}>
                      <div className="shopifyStepperCircle">
                        {isCompleted ? <Check size={16} /> : <span>{step.icon}</span>}
                      </div>
                      <div className="shopifyStepperText">
                        <span className="shopifyStepperLabel">{step.label}</span>
                        <span className="shopifyStepperSub">{step.sub}</span>
                      </div>
                    </div>
                    {idx < stepperSteps.length - 1 && (
                      <div className={`shopifyStepperLine ${idx < currentStepIndex ? "completed" : ""}`} />
                    )}
                  </Fragment>
                );
              })}
            </div>

            {/* Smart Next Step Action Ribbon */}
            <div
              className="shopifyNextStepBanner"
              style={{
                background: nextStepInfo.bg,
                borderColor: nextStepInfo.border,
                color: nextStepInfo.text,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap", flex: 1 }}>
                <span style={{ fontSize: "20px" }}>{nextStepInfo.icon}</span>
                <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                    <span style={{ fontSize: "11px", fontWeight: 800, textTransform: "uppercase", letterSpacing: "0.04em", background: "rgba(0,0,0,0.06)", padding: "2px 8px", borderRadius: "4px" }}>
                      {nextStepInfo.badge}
                    </span>
                    <b style={{ fontSize: "13.5px", color: nextStepInfo.text }}>{nextStepInfo.step}</b>
                  </div>
                  <div style={{ fontSize: "13px", color: nextStepInfo.text, fontWeight: 550, marginTop: "2px" }}>
                    {nextStepInfo.actionEng}
                  </div>
                </div>
              </div>

              {nextStepInfo.ctaText && (
                <div style={{ flexShrink: 0 }}>
                  {nextStepInfo.ctaType === "link" ? (
                    <a
                      href={nextStepInfo.ctaHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="shopifyBtnPrimary"
                      style={{ background: "#16a34a", borderColor: "#15803d", color: "#fff", display: "inline-flex", alignItems: "center", gap: "6px", textDecoration: "none", padding: "8px 16px", fontSize: "12.5px" }}
                    >
                      <MessageSquare size={14} />
                      <span>{nextStepInfo.ctaText}</span>
                    </a>
                  ) : nextStepInfo.ctaType === "book_postex" ? (
                    <button
                      type="button"
                      className="shopifyBtnPrimary"
                      onClick={bookWithPostex}
                      disabled={saving || bookingPostex}
                      style={{ display: "inline-flex", alignItems: "center", gap: "6px", padding: "8px 16px", fontSize: "12.5px" }}
                    >
                      <Truck size={14} />
                      <span>{bookingPostex ? "Booking..." : nextStepInfo.ctaText}</span>
                    </button>
                  ) : nextStepInfo.ctaType === "check_status" ? (
                    <button
                      type="button"
                      className="shopifyBtnPrimary"
                      onClick={checkLivePostexStatus}
                      disabled={saving || checkingPostex}
                      style={{ display: "inline-flex", alignItems: "center", gap: "6px", padding: "8px 16px", fontSize: "12.5px" }}
                    >
                      <RefreshCw size={14} className={checkingPostex ? "animate-spin" : ""} />
                      <span>{checkingPostex ? "Checking..." : nextStepInfo.ctaText}</span>
                    </button>
                  ) : nextStepInfo.ctaType === "packing_slip" ? (
                    <button
                      type="button"
                      className="shopifyBtnSecondary"
                      onClick={printPackingSlip}
                      style={{ display: "inline-flex", alignItems: "center", gap: "6px", padding: "8px 16px", fontSize: "12.5px" }}
                    >
                      <Package size={14} />
                      <span>{nextStepInfo.ctaText}</span>
                    </button>
                  ) : nextStepInfo.ctaType === "invoice" ? (
                    <button
                      type="button"
                      className="shopifyBtnSecondary"
                      onClick={printInvoice}
                      style={{ display: "inline-flex", alignItems: "center", gap: "6px", padding: "8px 16px", fontSize: "12.5px" }}
                    >
                      <Printer size={14} />
                      <span>{nextStepInfo.ctaText}</span>
                    </button>
                  ) : null}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 2-Column Shopify Grid */}
        <div className="shopifyOrderGrid">
          {/* LEFT MAIN COLUMN (65%) */}
          <div className="shopifyOrderMainCol">
            {/* 1. FULFILLMENT & ITEMS CARD */}
            <div className="shopifySectionCard">
              <div className="shopifySectionHeader">
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <Package size={17} color="#4b5563" />
                  <h3 style={{ margin: 0, fontSize: "14.5px", fontWeight: 700, color: "#111827" }}>
                    {isDelivered ? "Fulfilled" : isBooked ? "Ready for Courier Handover" : "Unfulfilled"} ({orderItems.length})
                  </h3>
                  <span style={{ fontSize: "12px", color: "#6b7280" }}>• CommerceOS Warehouse</span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <button
                    type="button"
                    className="shopifyRowBtn"
                    onClick={() => setIsEditingItems((prev) => !prev)}
                    style={{ padding: "5px 12px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "5px" }}
                  >
                    <Scissors size={12} />
                    <span>{isEditingItems ? "Done Editing" : "Edit items"}</span>
                  </button>
                  {isEditingItems && (
                    <button
                      type="button"
                      className="shopifyRowBtn"
                      onClick={handleAddProductItem}
                      style={{ padding: "5px 12px", fontSize: "12px", background: "#f0fdf4", color: "#166534", borderColor: "#86efac", display: "inline-flex", alignItems: "center", gap: "4px" }}
                    >
                      <Plus size={12} />
                      <span>Add Item</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="shopifySectionBody">
                {/* Clean, Professional Fulfillment Status Banner */}
                <div className={`shopifyFulfillmentAlert ${isDelivered ? "delivered" : isBooked ? "booked" : "unfulfilled"}`}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                    {isDelivered ? (
                      <CheckCircle2 size={16} color="#15803d" />
                    ) : isBooked ? (
                      <Truck size={16} color="#166534" />
                    ) : (
                      <Package size={16} color="#854d0e" />
                    )}
                    <b style={{ fontSize: "13.5px" }}>
                      {isDelivered ? "Fulfilled & Delivered" : isBooked ? "Ready for Carrier Handover" : isPacking ? "In Packing & Fulfillment" : "Unfulfilled (Ready for Shipment Booking)"}
                    </b>
                    <span style={{ fontSize: "12.5px", color: isDelivered ? "#15803d" : isBooked ? "#166534" : "#854d0e" }}>
                      {isDelivered
                        ? `· Delivery complete. Total ${getCurrencySymbol()}${currentCod.toLocaleString()} collected`
                        : isBooked
                          ? `· Booked with Carrier (Tracking: ${tracking}). Dispatched from ${order.pickupCity || selectedPickupObj?.cityName || "Primary Warehouse"}${order.returnCity && order.returnCity !== (order.pickupCity || selectedPickupObj?.cityName) ? `, Returns to ${order.returnCity}` : ""}.`
                          : `· Create a shipment booking to generate a carrier tracking number.`}
                    </span>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                    {!tracking ? (
                      <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                        <select
                          value={drawerPickupCode}
                          onChange={(e) => handlePickupAddressChange(e.target.value)}
                          disabled={saving || bookingPostex}
                          style={{
                            padding: "6px 8px",
                            fontSize: "12px",
                            fontWeight: 600,
                            borderRadius: "6px",
                            border: "1px solid #d1d5db",
                            background: "#ffffff",
                            color: "#1e293b",
                            cursor: "pointer",
                            maxWidth: "180px",
                          }}
                          title="Select warehouse/city to dispatch order from"
                        >
                          {postexPickupAddresses.length > 0 ? (
                            postexPickupAddresses.map((addr) => (
                              <option key={addr.addressCode} value={addr.addressCode}>
                                📍 {addr.cityName || addr.city} ({addr.addressCode})
                              </option>
                            ))
                          ) : (
                            <>
                              <option value="001">📍 Primary Warehouse (001)</option>
                            </>
                          )}
                        </select>
                        <button
                          type="button"
                          className="shopifyBtnPrimary"
                          onClick={bookWithPostex}
                          disabled={saving || bookingPostex}
                          style={{ padding: "6px 14px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "6px" }}
                        >
                          <Truck size={13} />
                          <span>{bookingPostex ? "Booking..." : "Book Shipment"}</span>
                        </button>
                      </div>
                    ) : (
                      <>
                        <a
                          href={`https://postex.pk/tracking?cn=${tracking}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="shopifyTrackingLink"
                          style={{ margin: 0, padding: "5px 10px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "4px" }}
                        >
                          <ExternalLink size={12} />
                          <span>Track Shipment</span>
                        </a>
                        <button
                          type="button"
                          className="shopifyBtnSecondary"
                          onClick={printPackingSlip}
                          style={{ padding: "5px 12px", fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "4px" }}
                        >
                          <FileText size={12} />
                          <span>Packing Slip</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Items View List */}
                {!isEditingItems ? (
                  <div style={{ display: "flex", flexDirection: "column" }}>
                    {orderItems.map((item, index) => {
                      const qty = Number(item.quantity || 1);
                      const price = Number(item.price || 0);
                      const lineTotal = qty * price;
                      const rawSize = String(item.size || "").trim();
                      const isCustomSize = !rawSize || rawSize.toLowerCase().includes("custom") || isCustomItemSize(rawSize);

                      // Image resolver
                      let imgSource = item.imageUrl || item.image_url || "";
                      if (!imgSource && catalogProducts.length > 0) {
                        const match = catalogProducts.find((p) => p.name === (item.name || item.title) || p.id === item.productId);
                        if (match) imgSource = match.img || match.images?.[0] || "";
                      }

                      return (
                        <div key={item.id || index} className="shopifyItemRow">
                          <div className="shopifyItemRowLeft">
                            {imgSource ? (
                              <img src={imgSource} alt={item.name} className="shopifyItemThumb" />
                            ) : (
                              <div className="shopifyItemThumb"><ShoppingBag size={20} color="#9ca3af" /></div>
                            )}
                            <div className="shopifyItemDetails">
                              <span className="itemTitle">{item.name || item.title || "Suit"}</span>
                              <div className="itemVariant">
                                {isCustomSize ? (
                                  <span className="shopifyCustomBadge">
                                    <Scissors size={10} />
                                    <span>Custom: {item.size || "Measurements"}</span>
                                  </span>
                                ) : (
                                  <span className="shopifySizeBadge">
                                    Size: {item.size || "Standard"}
                                  </span>
                                )}
                                {item.color && (
                                  <span className="shopifyColorBadge">
                                    Color: {item.color}
                                  </span>
                                )}
                                {item.sku && (
                                  <span style={{ fontSize: "11px", color: "#6b7280" }}>
                                    SKU: {item.sku}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="shopifyItemRowRight">
                            <span className="priceTotal">{getCurrencySymbol()}{lineTotal.toLocaleString()}</span>
                            <span className="priceCalculation">
                              {qty} × {getCurrencySymbol()}{price.toLocaleString()}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  /* Editable Mode */
                  <div className="shopifyTableWrap">
                    <table className="shopifyOrderTable">
                      <thead>
                        <tr>
                          <th>Suit / Product</th>
                          <th style={{ width: "130px" }}>Size</th>
                          <th style={{ width: "100px" }}>Color</th>
                          <th style={{ width: "60px" }}>Qty</th>
                          <th style={{ width: "100px" }}>Price</th>
                          <th>Total</th>
                          <th style={{ width: "36px" }}></th>
                        </tr>
                      </thead>
                      <tbody>
                        {orderItems.map((item, index) => {
                          const standardSizes = ["XS", "S", "M", "L", "XL", "XXL", "Free Size"];
                          const isCustom = item.size && !standardSizes.includes(item.size);

                          return (
                            <tr key={item.id || index}>
                              <td>
                                <select
                                  value={catalogProducts.some((p) => p.name === (item.name || item.title)) ? (item.name || item.title) : "__custom__"}
                                  onChange={(e) => handleSelectProduct(index, e.target.value)}
                                  style={{ padding: "6px 8px", fontSize: "12px", borderRadius: "6px", border: "1px solid #cbd5e1", width: "100%" }}
                                >
                                  <optgroup label="Store Catalog Products">
                                    {catalogProducts.map((p) => (
                                      <option key={p.id || p.name} value={p.name}>
                                        {p.name} ({getCurrencySymbol()}{Number(p.price || 0).toLocaleString()})
                                      </option>
                                    ))}
                                  </optgroup>
                                  <option value="__custom__">✏️ Custom Suit Name</option>
                                </select>
                                {(!catalogProducts.some((p) => p.name === (item.name || item.title)) || item.name === "Custom Product") && (
                                  <input
                                    type="text"
                                    value={item.name || item.title || ""}
                                    onChange={(e) => updateItemField(index, "name", e.target.value)}
                                    placeholder="Enter suit name..."
                                    style={{ padding: "5px 8px", fontSize: "12px", borderRadius: "5px", border: "1px solid #173d29", marginTop: "4px", width: "100%" }}
                                  />
                                )}
                              </td>
                              <td>
                                <select
                                  value={standardSizes.includes(item.size) ? item.size : "Custom"}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    updateItemField(index, "size", val === "Custom" ? (item.size || "Custom") : val);
                                  }}
                                  style={{ padding: "5px", fontSize: "11.5px", borderRadius: "5px", width: "100%" }}
                                >
                                  {standardSizes.map((s) => <option key={s} value={s}>{s}</option>)}
                                  <option value="Custom">Custom...</option>
                                </select>
                                {(isCustom || item.size === "Custom") && (
                                  <input
                                    type="text"
                                    value={item.size || ""}
                                    onChange={(e) => updateItemField(index, "size", e.target.value)}
                                    placeholder="Custom size..."
                                    style={{ padding: "4px", fontSize: "11px", marginTop: "3px", width: "100%" }}
                                  />
                                )}
                              </td>
                              <td>
                                <input
                                  type="text"
                                  value={item.color || ""}
                                  onChange={(e) => updateItemField(index, "color", e.target.value)}
                                  placeholder="Color"
                                  style={{ padding: "5px", fontSize: "11.5px", width: "100%" }}
                                />
                              </td>
                              <td>
                                <input
                                  type="number"
                                  min="1"
                                  value={item.quantity || 1}
                                  onChange={(e) => updateItemField(index, "quantity", Math.max(1, Number(e.target.value) || 1))}
                                  style={{ width: "50px", padding: "5px", fontSize: "11.5px", textAlign: "center" }}
                                />
                              </td>
                              <td>
                                <input
                                  type="number"
                                  min="0"
                                  value={item.price || 0}
                                  onChange={(e) => updateItemField(index, "price", Math.max(0, Number(e.target.value) || 0))}
                                  style={{ width: "90px", padding: "5px", fontSize: "11.5px" }}
                                />
                              </td>
                              <td style={{ fontSize: "12px", fontWeight: 750 }}>
                                {getCurrencySymbol()}{(Number(item.price || 0) * Number(item.quantity || 1)).toLocaleString()}
                              </td>
                              <td>
                                {orderItems.length > 1 && (
                                  <button
                                    type="button"
                                    onClick={() => handleRemoveProductItem(index)}
                                    style={{ background: "none", border: "none", color: "#dc2626", cursor: "pointer", fontSize: "14px" }}
                                    title="Remove item"
                                  >
                                    🗑️
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>

            {/* 2. PAYMENT & ADVANCE SUMMARY CARD */}
            <div className="shopifySectionCard">
              <div className="shopifySectionHeader">
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <CreditCard size={17} color="#4b5563" />
                  <h3 style={{ margin: 0, fontSize: "14.5px", fontWeight: 700, color: "#111827" }}>
                    Payment &amp; Financial Accounting
                  </h3>
                </div>
                {paymentStatus === "Paid" || (isPaymentPaidOrVerified && advNum >= calculatedOrderTotal && calculatedOrderTotal > 0) ? (
                  <span className="shopifyPill paid"><span className="pillDot" /> 100% Prepaid</span>
                ) : isPaymentPaidOrVerified && advNum > 0 ? (
                  <span className="shopifyPill partially_paid"><span className="pillDot" /> Adv Verified ({getCurrencySymbol()}{advNum.toLocaleString()})</span>
                ) : isPaymentRejected ? (
                  <span className="shopifyPill returned"><span className="pillDot" /> Payment Rejected</span>
                ) : isPaymentProofSubmitted || (advNum > 0 && !isPaymentPaidOrVerified) ? (
                  <span className="shopifyPill pending" style={{ background: "#fffbeb", color: "#b45309", borderColor: "#fde68a" }}>
                    <span className="pillDot" style={{ background: "#d97706" }} /> Adv Pending ({getCurrencySymbol()}{advNum.toLocaleString()})
                  </span>
                ) : isDelivered ? (
                  <span className="shopifyPill paid"><span className="pillDot" /> COD Collected</span>
                ) : (
                  <span className="shopifyPill pending"><span className="pillDot" /> COD Pending</span>
                )}
              </div>

              <div className="shopifySectionBody">
                {/* Net Cash to Collect Box */}
                <div className={`shopifyCodDueCard ${currentCod === 0 ? "prepaid" : "cod"}`}>
                  <div>
                    <div className="shopifyCodLabel">
                      {currentCod === 0
                        ? "Payment Settled (100% Prepaid)"
                        : Number(advancePaidAmount || 0) > 0
                          ? `COD Balance Due (After ${getCurrencySymbol()}${Number(advancePaidAmount || 0).toLocaleString()} Advance)`
                          : "Cash on Delivery (COD Due)"}
                    </div>
                    <div className="shopifyCodValue">
                      {currentCod === 0 ? "Rs. 0 (Fully Paid)" : `${getCurrencySymbol()}${currentCod.toLocaleString()}`}
                    </div>
                  </div>
                  <span className={`shopifyCodBadge ${currentCod === 0 ? "prepaid" : ""}`}>
                    {currentCod === 0 ? "Paid in full" : `Collect ${getCurrencySymbol()}${currentCod.toLocaleString()} from customer`}
                  </span>
                </div>

                {/* Financial Breakdown Table */}
                <div className="shopifyFinancialBreakdown">
                  <div className="shopifyFinancialRow">
                    <span>Items subtotal ({orderItems.length} items)</span>
                    <b>{getCurrencySymbol()}{calculatedItemsTotal.toLocaleString()}</b>
                  </div>
                  <div className="shopifyFinancialRow">
                    <span>Shipping / Delivery charges</span>
                    <b>{getCurrencySymbol()}{deliveryChargeVal.toLocaleString()}</b>
                  </div>
                  {Number(advancePaidAmount || 0) > 0 && (
                    <div className="shopifyFinancialRow">
                      <span>Advance payment received</span>
                      <b style={{ color: "#15803d" }}>
                        − {getCurrencySymbol()}{Number(advancePaidAmount || 0).toLocaleString()}
                      </b>
                    </div>
                  )}
                  <div className="shopifyFinancialRow total">
                    <span>Total Order Value</span>
                    <b>{getCurrencySymbol()}{calculatedOrderTotal.toLocaleString()}</b>
                  </div>
                  <div className="shopifyFinancialRow" style={{ fontWeight: 750, color: currentCod === 0 ? "#15803d" : "#1e40af", paddingTop: "4px", borderTop: "1px dashed #e2e8f0" }}>
                    <span>Net Balance Due (COD Collection)</span>
                    <b style={{ color: currentCod === 0 ? "#15803d" : "#1d4ed8" }}>
                      {currentCod === 0 ? "Rs. 0 (Paid in Full)" : `${getCurrencySymbol()}${currentCod.toLocaleString()}`}
                    </b>
                  </div>
                </div>

                {/* 1-Click Accounting Shortcuts via Modern Segmented Control */}
                <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span style={{ fontSize: "11.5px", fontWeight: 700, color: "#4b5563", textTransform: "uppercase", letterSpacing: "0.04em" }}>
                      Payment Terms &amp; Settlement
                    </span>
                    <span style={{ fontSize: "11.5px", color: "#6b7280" }}>
                      {advancePaidAmount == calculatedOrderTotal && calculatedOrderTotal > 0 ? "100% Prepaid Settlement" : advancePaidAmount == (deliveryChargeVal || 250) ? "Delivery Advance Collected" : "Standard Cash on Delivery"}
                    </span>
                  </div>
                  <div className="shopifySegmentedGroup">
                    <button
                      type="button"
                      className={`shopifySegmentBtn ${advancePaidAmount == calculatedOrderTotal && calculatedOrderTotal > 0 ? "active" : ""}`}
                      onClick={() => { setAdvancePaidAmount(calculatedOrderTotal); setPaymentStatus("Payment Verified"); }}
                    >
                      <CheckCircle2 size={13} />
                      <span>100% Prepaid</span>
                    </button>
                    <button
                      type="button"
                      className={`shopifySegmentBtn advance ${advancePaidAmount == (deliveryChargeVal || 250) ? "active" : ""}`}
                      onClick={() => { setAdvancePaidAmount(deliveryChargeVal || 250); setPaymentStatus("Payment Verified"); }}
                    >
                      <ReceiptText size={13} />
                      <span>Delivery Advance ({getCurrencySymbol()}{(deliveryChargeVal || 250).toLocaleString()})</span>
                    </button>
                    <button
                      type="button"
                      className={`shopifySegmentBtn fullCod ${advancePaidAmount == 0 ? "active" : ""}`}
                      onClick={() => { setAdvancePaidAmount(0); setPaymentStatus("COD pending"); }}
                    >
                      <Clock size={13} />
                      <span>Full COD</span>
                    </button>
                  </div>
                </div>

                {/* Payment Form Fields */}
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "12px", borderTop: "1px solid #edf1ee", paddingTop: "14px" }}>
                  <label style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                    <span style={{ fontSize: "11.5px", fontWeight: 700, color: "#495a4f" }}>Advance Received</span>
                    <input
                      type="number"
                      min="0"
                      max={calculatedOrderTotal}
                      value={advancePaidAmount}
                      onChange={(event) => setAdvancePaidAmount(event.target.value)}
                      placeholder="0"
                      style={{ padding: "8px 10px", fontSize: "13px", borderRadius: "6px", border: "1px solid #d5dfd6" }}
                    />
                  </label>

                  <label style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                    <span style={{ fontSize: "11.5px", fontWeight: 700, color: "#495a4f" }}>Transaction TID / Ref</span>
                    <input
                      value={paymentReference}
                      onChange={(event) => setPaymentReference(event.target.value)}
                      placeholder="Bank transfer, card, or payment reference..."
                      style={{ padding: "8px 10px", fontSize: "13px", borderRadius: "6px", border: "1px solid #d5dfd6" }}
                    />
                  </label>

                  <label style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                    <span style={{ fontSize: "11.5px", fontWeight: 700, color: "#495a4f" }}>Payment Status</span>
                    <select
                      value={paymentStatus}
                      onChange={(event) => setPaymentStatus(event.target.value)}
                      style={{ padding: "8px 10px", fontSize: "13px", borderRadius: "6px", border: "1px solid #d5dfd6" }}
                    >
                      <option>COD pending</option>
                      <option>Advance Pending</option>
                      <option>Proof Submitted</option>
                      <option>Payment Verified</option>
                      <option>Paid</option>
                      <option>Payment Rejected</option>
                      <option>Refunded</option>
                    </select>
                  </label>

                  <label style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                    <span style={{ fontSize: "11.5px", fontWeight: 700, color: "#495a4f" }}>Receiving Account (Finance)</span>
                    <select
                      value={paymentAccountId}
                      onChange={(event) => setPaymentAccountId(event.target.value)}
                      style={{ padding: "8px 10px", fontSize: "13px", borderRadius: "6px", border: "1px solid #d5dfd6" }}
                    >
                      <option value="">Default Operating Account</option>
                      <option value="operating_bank">Operating Bank Account</option>
                      <option value="cod_wallet">Courier COD Receivable Wallet</option>
                      <option value="petty_cash">Petty Cash</option>
                    </select>
                  </label>
                </div>

                {/* Dynamic Context-Aware Payment & Fulfillment Action Area */}
                <div style={{ display: "flex", gap: "12px", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", borderTop: "1px solid #edf1ee", paddingTop: "14px" }}>
                  {/* Status Note on the Left */}
                  <div style={{ fontSize: "12.5px" }}>
                    {isCodOrder ? (
                      <span style={{ color: "#4b5563", display: "inline-flex", alignItems: "center", gap: "6px" }}>
                        <Clock size={14} color="#6b7280" />
                        <span><b>Cash on Delivery:</b> No advance payment required. Full {getCurrencySymbol()}{currentCod.toLocaleString()} to be collected by rider.</span>
                      </span>
                    ) : isPaymentPaidOrVerified ? (
                      <span style={{ color: "#166534", display: "inline-flex", alignItems: "center", gap: "6px", fontWeight: 600 }}>
                        <CheckCircle2 size={15} color="#16a34a" />
                        <span>Payment Verified: {getCurrencySymbol()}{Number(advancePaidAmount || calculatedOrderTotal).toLocaleString()} received {paymentReference ? `(TID: ${paymentReference})` : ""}</span>
                      </span>
                    ) : isPaymentRejected ? (
                      <span style={{ color: "#991b1b", display: "inline-flex", alignItems: "center", gap: "6px", fontWeight: 600 }}>
                        <AlertCircle size={15} color="#dc2626" />
                        <span>Payment proof rejected. Awaiting revised payment or COD conversion.</span>
                      </span>
                    ) : (
                      <span style={{ color: "#b45309", display: "inline-flex", alignItems: "center", gap: "6px", fontWeight: 600 }}>
                        <AlertCircle size={15} color="#d97706" />
                        <span>Advance payment of {getCurrencySymbol()}{advNum.toLocaleString()} received — verify transaction to approve.</span>
                      </span>
                    )}
                  </div>

                  {/* Contextual Action Buttons on the Right */}
                  <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                    {/* CASE 1: Customer sent advance / proof that needs verification */}
                    {isPendingVerification && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            const isFull = advNum >= calculatedOrderTotal && calculatedOrderTotal > 0;
                            const nextPay = isFull ? "Paid" : "Payment Verified";
                            setPaymentStatus(nextPay);
                            setFulfillmentStatus("Packing");
                            setOrderStage("Packing");
                            saveChanges({
                              paymentStatus: nextPay,
                              paymentOption: isFull ? "full_advance" : (advNum > 0 ? "cod_delivery_advance" : "cod"),
                              paymentAccountId: paymentAccountId || undefined,
                              paymentReference,
                              amountPayableInAdvance: advNum,
                              fulfillmentStatus: "Packing",
                              confirmationStatus: "Confirmed",
                              status: "Packing",
                              orderStage: "Packing",
                            });
                          }}
                          disabled={saving}
                          className="shopifyBtnPrimary"
                          style={{ fontSize: "12px", padding: "7px 16px", display: "inline-flex", alignItems: "center", gap: "6px" }}
                        >
                          <Check size={14} />
                          <span>Verify {getCurrencySymbol()}{advNum.toLocaleString()} &amp; Move to Packing</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setPaymentStatus("Payment Rejected");
                            saveChanges({
                              paymentStatus: "Payment Rejected",
                              paymentReference,
                              confirmationStatus: "Confirmed",
                            });
                          }}
                          disabled={saving}
                          className="shopifyRowBtn danger"
                          style={{ fontSize: "12px", padding: "7px 14px", display: "inline-flex", alignItems: "center", gap: "5px" }}
                        >
                          <X size={13} />
                          <span>Reject Proof</span>
                        </button>
                      </>
                    )}

                    {/* Reversible Payment Control: Unverify if already verified */}
                    {isPaymentPaidOrVerified && (
                      <button
                        type="button"
                        onClick={() => {
                          const nextPay = advNum > 0 ? "Advance Pending" : "COD pending";
                          setPaymentStatus(nextPay);
                          saveChanges({
                            paymentStatus: nextPay,
                            amountPayableInAdvance: advNum,
                            confirmationStatus: "Confirmed",
                          });
                        }}
                        disabled={saving}
                        className="shopifyRowBtn"
                        style={{ fontSize: "12px", padding: "7px 12px", color: "#b45309", borderColor: "#fde68a", background: "#fffbeb" }}
                        title="Reset payment to unverified (voids finance entry)"
                      >
                        Unverify Payment
                      </button>
                    )}

                    {/* CASE 2: COD Order - not yet moved to packing */}
                    {isCodOrder && fulfillmentStatus === "Unfulfilled" && !isBooked && (
                      <button
                        type="button"
                        onClick={() => {
                          setFulfillmentStatus("Packing");
                          setOrderStage("Packing");
                          saveChanges({
                            fulfillmentStatus: "Packing",
                            confirmationStatus: "Confirmed",
                            status: "Packing",
                            orderStage: "Packing",
                          });
                        }}
                        disabled={saving}
                        className="shopifyBtnPrimary"
                        style={{ fontSize: "12px", padding: "7px 16px", display: "inline-flex", alignItems: "center", gap: "6px" }}
                      >
                        <Package size={14} />
                        <span>Confirm Order &amp; Move to Packing</span>
                      </button>
                    )}

                    {/* CASE 3: Payment is ALREADY Verified, but order is still Unfulfilled */}
                    {isPaymentPaidOrVerified && fulfillmentStatus === "Unfulfilled" && !isBooked && (
                      <button
                        type="button"
                        onClick={() => {
                          setFulfillmentStatus("Packing");
                          setOrderStage("Packing");
                          saveChanges({
                            fulfillmentStatus: "Packing",
                            confirmationStatus: "Confirmed",
                            status: "Packing",
                            orderStage: "Packing",
                          });
                        }}
                        disabled={saving}
                        className="shopifyBtnPrimary"
                        style={{ fontSize: "12px", padding: "7px 16px", display: "inline-flex", alignItems: "center", gap: "6px" }}
                      >
                        <Package size={14} />
                        <span>Move to Packing</span>
                      </button>
                    )}

                    {/* CASE 4: Payment was Rejected - option to convert to Full COD */}
                    {isPaymentRejected && (
                      <button
                        type="button"
                        onClick={() => {
                          setAdvancePaidAmount(0);
                          setPaymentStatus("COD pending");
                          saveChanges({
                            amountPayableInAdvance: 0,
                            paymentStatus: "COD pending",
                          });
                        }}
                        disabled={saving}
                        className="shopifyBtnSecondary"
                        style={{ fontSize: "12px", padding: "7px 14px", display: "inline-flex", alignItems: "center", gap: "5px" }}
                      >
                        <Clock size={13} />
                        <span>Switch to Cash on Delivery</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* 3. ACTIVITY TIMELINE & INTERNAL NOTES CARD */}
            <div className="shopifySectionCard">
              <div className="shopifySectionHeader">
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <FileText size={17} color="#4b5563" />
                  <h3 style={{ margin: 0, fontSize: "14.5px", fontWeight: 700, color: "#111827" }}>
                    Notes &amp; Activity Timeline
                  </h3>
                </div>
              </div>

              <div className="shopifySectionBody">
                <div>
                  <span style={{ fontSize: "12.5px", fontWeight: 600, color: "#374151" }}>Internal Notes &amp; Fulfillment Instructions:</span>
                  <textarea
                    value={notes}
                    onChange={(event) => setNotes(event.target.value)}
                    rows="3"
                    placeholder="Add internal notes, packing preferences, or delivery instructions..."
                    style={{ width: "100%", padding: "10px", fontSize: "13px", borderRadius: "8px", border: "1px solid #d5ded6", marginTop: "6px" }}
                  />
                  <div style={{ display: "flex", justifyContent: "flex-end", marginTop: "8px" }}>
                    <button
                      type="button"
                      className="shopifyBtnSecondary"
                      onClick={() => saveChanges({ notes })}
                      disabled={saving}
                      style={{ fontSize: "12px", padding: "6px 14px", display: "inline-flex", alignItems: "center", gap: "5px" }}
                    >
                      <Save size={13} />
                      <span>Save Note</span>
                    </button>
                  </div>
                </div>

                {/* Collapsible Returns Workflow */}
                <details style={{ background: "#f8faf8", border: "1px solid #dce4dd", borderRadius: "8px", padding: "12px 16px" }}>
                  <summary style={{ fontSize: "13px", fontWeight: 700, color: "#243b2e", cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                      <RefreshCw size={13} />
                      <span>Returns &amp; Exchanges Workflow {returnStatus !== "No return" ? `(${returnStatus})` : ""}</span>
                    </span>
                    <span style={{ fontSize: "11px", color: "#6a7c70" }}>Expand ▼</span>
                  </summary>
                  <div style={{ marginTop: "12px", borderTop: "1px solid #e2ece4", paddingTop: "12px", display: "flex", flexDirection: "column", gap: "10px" }}>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
                      <label style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
                        <span style={{ fontSize: "11.5px", fontWeight: 700, color: "#495a4f" }}>Return Status</span>
                        <select value={returnStatus} onChange={(event) => setReturnStatus(event.target.value)} style={{ padding: "6px", fontSize: "12px" }}>
                          {returnStatusOptions.map((status) => <option key={status}>{status}</option>)}
                        </select>
                      </label>
                      <label style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
                        <span style={{ fontSize: "11.5px", fontWeight: 700, color: "#495a4f" }}>Return Reason</span>
                        <input value={returnReason} onChange={(event) => setReturnReason(event.target.value)} placeholder="Size issue, defect..." style={{ padding: "6px", fontSize: "12px" }} />
                      </label>
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
                      <label style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
                        <span style={{ fontSize: "11.5px", fontWeight: 700, color: "#495a4f" }}>Resolution Notes</span>
                        <input value={returnResolution} onChange={(event) => setReturnResolution(event.target.value)} placeholder="Replacement dispatched..." style={{ padding: "6px", fontSize: "12px" }} />
                      </label>
                      <label style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
                        <span style={{ fontSize: "11.5px", fontWeight: 700, color: "#495a4f" }}>Refund Amount ({getCurrencySymbol()})</span>
                        <input type="number" min="0" max={calculatedOrderTotal} value={refundAmount} onChange={(event) => setRefundAmount(event.target.value)} disabled={!canRecordRefund} style={{ padding: "6px", fontSize: "12px" }} />
                      </label>
                    </div>
                    <button
                      type="button"
                      className="shopifyBtnPrimary"
                      onClick={() => saveChanges()}
                      disabled={saving}
                      style={{ fontSize: "12px", padding: "6px 14px", alignSelf: "flex-end" }}
                    >
                      Save Return Status
                    </button>
                  </div>
                </details>

                {/* Order Activity & Audit Timeline */}
                <div style={{ borderTop: "1px solid #edf1ee", paddingTop: "14px" }}>
                  <span style={{ fontSize: "13px", fontWeight: 750, color: "#122a1e", marginBottom: "10px", display: "block" }}>Order Audit Timeline</span>
                  <div className="shopifyTimeline">
                    <div className="shopifyTimelineItem">
                      <div className="shopifyTimelineDot" />
                      <span className="shopifyTimelineText">Order Placed</span>
                      <span className="shopifyTimelineTime">{order.date}</span>
                    </div>
                    {order.tracking && (
                      <div className="shopifyTimelineItem">
                        <div className="shopifyTimelineDot" />
                        <span className="shopifyTimelineText">Courier Tracking Assigned: {order.tracking}</span>
                        <span className="shopifyTimelineTime">Carrier Consignment</span>
                      </div>
                    )}
                    {auditTimeline.map((entry, index) => (
                      <div key={entry.id || `audit-${index}`} className="shopifyTimelineItem">
                        <div className="shopifyTimelineDot" style={{ background: "#16452c" }} />
                        <span className="shopifyTimelineText">
                          <b>{entry.action}</b>
                          {entry.actorRole ? ` · ${entry.actorRole}` : ""}
                          {entry.newValue?.status ? ` → ${ORDER_STATUS_LABELS[entry.newValue.status] || entry.newValue.status}` : ""}
                        </span>
                        <span className="shopifyTimelineTime">
                          {entry.createdAt ? new Date(entry.createdAt).toLocaleString() : ""}
                        </span>
                      </div>
                    ))}
                    {(order.operationEvents || []).map((event, index) => (
                      <div key={`${event.created_at || "event"}-${index}`} className="shopifyTimelineItem">
                        <div className="shopifyTimelineDot" />
                        <span className="shopifyTimelineText">
                          {event.event_type === "order_operation_updated" ? "Return / refund workflow updated" : formatOrderStatus(event.event_type)}
                        </span>
                        <span className="shopifyTimelineTime">
                          {event.created_at ? new Date(event.created_at).toLocaleString() : "Just now"}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* RIGHT SIDEBAR COLUMN (35%) */}
          <div className="shopifyOrderSideCol">
            {/* 1. CUSTOMER PROFILE CARD */}
            <div className="shopifySectionCard">
              <div className="shopifySectionHeader">
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <User size={17} color="#4b5563" />
                  <h3 style={{ margin: 0, fontSize: "14.5px", fontWeight: 700, color: "#111827" }}>Customer</h3>
                </div>
                <span className="shopifyCityPill" style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
                  <MapPin size={11} /> {order.city || "Pakistan"}
                </span>
              </div>

              <div className="shopifySectionBody">
                <div className="shopifyCustomerProfile">
                  <div className="shopifyCustomerAvatar">{customerInitials}</div>
                  <div>
                    <div className="shopifyCustomerNameLarge">{order.customer || "Guest Customer"}</div>
                    <div style={{ fontSize: "12px", color: "#6a7c70" }}>Customer since {order.date}</div>
                  </div>
                </div>

                {/* Contact Actions */}
                <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                  {rawPhoneDigits && (
                    <a
                      href={waLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{
                        padding: "8px 14px",
                        fontSize: "12.5px",
                        fontWeight: 700,
                        flex: 1,
                        justifyContent: "center",
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "6px",
                        background: "#16a34a",
                        color: "#ffffff",
                        borderRadius: "6px",
                        border: "1px solid #15803d",
                        textDecoration: "none",
                        boxShadow: "0 1px 2px rgba(22, 163, 74, 0.2)",
                      }}
                      title="Open WhatsApp with pre-filled confirmation message"
                    >
                      <MessageSquare size={14} />
                      <span>WhatsApp Customer</span>
                    </a>
                  )}
                  {rawPhoneDigits && (
                    <a
                      href={`tel:${order.phone}`}
                      className="shopifyBtnSecondary"
                      style={{ padding: "8px 14px", fontSize: "12.5px", display: "inline-flex", alignItems: "center", gap: "6px" }}
                    >
                      <Phone size={13} />
                      <span>{order.phone}</span>
                    </a>
                  )}
                </div>

                {/* Shipping Address */}
                <div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "5px" }}>
                    <span style={{ fontSize: "11.5px", fontWeight: 700, color: "#63756a", textTransform: "uppercase" }}>Delivery Address</span>
                    <button
                      type="button"
                      className="shopifyOrderCopyBtn"
                      onClick={copyAddressToClipboard}
                    >
                      <Copy size={11} />
                      <span>{copiedAddress ? "Copied" : "Copy"}</span>
                    </button>
                  </div>
                  <div className="shopifyAddressBlock">
                    <div>{order.address || order.city || "No street address provided"}</div>
                    {order.city && (
                      <div style={{ fontSize: "12px", color: "#55675c" }}>City: <b style={{ color: "#173d29" }}>{order.city}</b></div>
                    )}
                    {order.email && (
                      <div style={{ fontSize: "12px", color: "#6a7c70" }}>✉️ {order.email}</div>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* 2. LOGISTICS & POSTEX DISPATCH CARD */}
            <div className="shopifySectionCard">
              <div className="shopifySectionHeader">
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <Truck size={17} color="#4b5563" />
                  <h3 style={{ margin: 0, fontSize: "14.5px", fontWeight: 700, color: "#111827" }}>Logistics &amp; Fulfillment</h3>
                </div>
                <span className={`shopifyPill ${tracking ? "in_transit" : "unfulfilled"}`}>
                  <span className="pillDot" /> {tracking ? "Booked" : "Unbooked"}
                </span>
              </div>

              <div className="shopifySectionBody">
                {/* Ship From & Return Address (PostEx Warehouse Locations) */}
                <div style={{ marginBottom: "12px", padding: "10px 12px", background: tracking ? "#f0fdf4" : "#f8fafc", borderRadius: "8px", border: tracking ? "1px solid #bbf7d0" : "1px solid #e2e8f0" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "4px" }}>
                    <span style={{ fontSize: "11px", fontWeight: 700, color: tracking ? "#166534" : "#475569", textTransform: "uppercase", display: "inline-flex", alignItems: "center", gap: "5px" }}>
                      <Warehouse size={13} color={tracking ? "#166534" : "#0f766e"} />
                      {tracking ? "Courier Warehouses" : "Ship From & Return Address"}
                    </span>
                    {!tracking && pickupLoading && <span style={{ fontSize: "10.5px", color: "#64748b" }}>Loading...</span>}
                  </div>

                  {!tracking ? (
                    <div>
                      {/* Pickup Address Selector */}
                      <label style={{ display: "flex", flexDirection: "column", gap: "3px", margin: 0 }}>
                        <span style={{ fontSize: "11px", fontWeight: 700, color: "#334155" }}>Ship From (Pickup Origin)</span>
                        <select
                          value={drawerPickupCode}
                          onChange={(e) => handlePickupAddressChange(e.target.value)}
                          disabled={saving || bookingPostex}
                          style={{ width: "100%", padding: "7px 10px", fontSize: "12.5px", borderRadius: "6px", border: "1px solid #cbd5e1", background: "#ffffff", fontWeight: 600, color: "#0f172a" }}
                        >
                          {postexPickupAddresses.length > 0 ? (
                            postexPickupAddresses.map((addr) => (
                              <option key={addr.addressCode} value={addr.addressCode}>
                                📍 {addr.cityName || addr.city} ({addr.addressCode}) — {addr.address ? (addr.address.length > 38 ? addr.address.slice(0, 38) + "..." : addr.address) : "Main Location"}
                              </option>
                            ))
                          ) : (
                            <>
                              <option value="001">📍 Primary Warehouse (001)</option>
                            </>
                          )}
                        </select>
                      </label>
                      {selectedPickupObj?.address && (
                        <div style={{ fontSize: "11px", color: "#475569", marginTop: "3px", lineHeight: 1.35 }}>
                          <b>Pickup:</b> {selectedPickupObj.address}
                        </div>
                      )}

                      {/* Same Return Address Toggle */}
                      <div style={{ marginTop: "8px", paddingTop: "6px", borderTop: "1px dashed #cbd5e1", display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "4px" }}>
                        <label style={{ display: "inline-flex", alignItems: "center", gap: "6px", cursor: "pointer", fontSize: "11.5px", fontWeight: 600, color: "#334155", margin: 0 }}>
                          <input
                            type="checkbox"
                            checked={sameReturnAddress}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setSameReturnAddress(checked);
                              if (checked) handleReturnAddressChange(drawerPickupCode);
                            }}
                            style={{ width: "15px", height: "15px", cursor: "pointer", accentColor: "#0f766e" }}
                          />
                          <span>Return address same as pickup</span>
                        </label>
                        {sameReturnAddress && (
                          <span style={{ fontSize: "10.5px", color: "#059669", fontWeight: 600 }}>
                            ✓ Return: {selectedPickupObj?.cityName || "same"}
                          </span>
                        )}
                      </div>

                      {/* Different Return Address Dropdown */}
                      {!sameReturnAddress && (
                        <div style={{ marginTop: "6px", padding: "6px 8px", background: "#fef3c7", borderRadius: "6px", border: "1px solid #fde68a" }}>
                          <label style={{ display: "flex", flexDirection: "column", gap: "3px", margin: 0 }}>
                            <span style={{ fontSize: "11px", fontWeight: 700, color: "#92400e", display: "inline-flex", alignItems: "center", gap: "4px" }}>
                              <RotateCcw size={11} color="#b45309" /> Return Address (RTO Warehouse)
                            </span>
                            <select
                              value={drawerReturnCode}
                              onChange={(e) => handleReturnAddressChange(e.target.value)}
                              disabled={saving || bookingPostex}
                              style={{ width: "100%", padding: "6px 8px", fontSize: "12px", borderRadius: "5px", border: "1px solid #f59e0b", background: "#ffffff", fontWeight: 600, color: "#0f172a" }}
                            >
                              {postexPickupAddresses.length > 0 ? (
                                postexPickupAddresses.map((addr) => (
                                  <option key={addr.addressCode} value={addr.addressCode}>
                                    ↩️ {addr.cityName || addr.city} ({addr.addressCode}) — {addr.address ? (addr.address.length > 35 ? addr.address.slice(0, 35) + "..." : addr.address) : "Main Location"}
                                  </option>
                                ))
                              ) : (
                                <>
                                  <option value="001">↩️ Primary Return Warehouse (001)</option>
                                </>
                              )}
                            </select>
                          </label>
                          {selectedReturnObj?.address && (
                            <div style={{ fontSize: "10.5px", color: "#78350f", marginTop: "3px", lineHeight: 1.3 }}>
                              <b>Return To:</b> {selectedReturnObj.address}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
                      <div style={{ color: "#166534", fontWeight: 600, display: "flex", alignItems: "center", gap: "5px" }}>
                        <span>📍 Shipped From: <b>{order.pickupCity || selectedPickupObj?.cityName || "Warehouse"}</b></span>
                        <span style={{ fontSize: "11px", color: "#15803d", fontWeight: 400 }}>({order.pickupAddressCode || drawerPickupCode || "001"})</span>
                      </div>
                      <div style={{ color: "#065f46", fontWeight: 600, display: "flex", alignItems: "center", gap: "5px" }}>
                        <span>↩️ Return Warehouse: <b>{order.returnCity || selectedReturnObj?.cityName || order.pickupCity || "Same origin"}</b></span>
                        <span style={{ fontSize: "11px", color: "#047857", fontWeight: 400 }}>({order.returnAddressCode || effectiveReturnCode || "001"})</span>
                      </div>
                    </div>
                  )}
                </div>

                <div>
                  <span style={{ fontSize: "11.5px", fontWeight: 700, color: "#63756a", textTransform: "uppercase" }}>Tracking Number</span>
                  {!tracking ? (
                    <div style={{ marginTop: "6px" }}>
                      <div style={{ fontSize: "13px", color: "#b45309", fontWeight: 600 }}>
                        Consignment unbooked with courier
                      </div>
                      <button
                        type="button"
                        className="shopifyBtnPrimary"
                        onClick={bookWithPostex}
                        disabled={saving || bookingPostex}
                        style={{ marginTop: "8px", width: "100%", justifyContent: "center", display: "inline-flex", alignItems: "center", gap: "6px" }}
                      >
                        <Truck size={14} />
                        <span>{bookingPostex ? "Booking with PostEx..." : "Book PostEx Courier (1-Click)"}</span>
                      </button>
                    </div>
                  ) : (
                    <div style={{ marginTop: "6px", display: "flex", flexDirection: "column", gap: "8px" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                        <code style={{ fontSize: "14px", fontWeight: 800, color: "#166534", background: "#f0fdf4", border: "1px solid #bbf7d0", padding: "4px 8px", borderRadius: "5px", flex: 1 }}>
                          {tracking}
                        </code>
                        <button
                          type="button"
                          className="shopifyOrderCopyBtn"
                          onClick={copyTrackingToClipboard}
                        >
                          <Copy size={11} />
                          <span>{copiedTracking ? "Copied" : "Copy"}</span>
                        </button>
                      </div>

                      <div style={{ display: "flex", gap: "6px" }}>
                        <a
                          href={`https://postex.pk/tracking?cn=${tracking}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="shopifyTrackingLink"
                          style={{ margin: 0, flex: 1, justifyContent: "center", padding: "6px", display: "inline-flex", alignItems: "center", gap: "5px" }}
                        >
                          <ExternalLink size={12} />
                          <span>Track Shipment</span>
                        </a>
                        <button
                          type="button"
                          className="shopifyRowBtn"
                          onClick={checkLivePostexStatus}
                          disabled={saving || checkingPostex}
                          style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}
                        >
                          <RefreshCw size={12} className={checkingPostex ? "animate-spin" : ""} />
                          <span>Status</span>
                        </button>
                      </div>

                      {!orderStage.toLowerCase().includes("deliver") && (
                        <button
                          type="button"
                          onClick={unbookOrder}
                          disabled={saving || checkingPostex}
                          className="shopifyRowBtn danger"
                          style={{ fontSize: "11.5px", justifyContent: "center", marginTop: "4px", display: "inline-flex", alignItems: "center", gap: "5px" }}
                        >
                          <ArrowLeft size={12} />
                          <span>Mark as Unbooked (Return to Warehouse)</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Clean Status & Delivery Selectors */}
                <div style={{ display: "flex", flexDirection: "column", gap: "10px", borderTop: "1px solid #edf1ee", paddingTop: "12px" }}>
                  <label style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
                    <span style={{ fontSize: "11.5px", fontWeight: 700, color: "#495a4f" }}>Fulfillment &amp; Courier Stage</span>
                    {(() => {
                      const currentNorm = normalizeOrderStatus(orderStage);
                      const allowedNext = getAllowedNextStatuses(currentNorm);
                      const stageOptions = [
                        { value: "Unbooked", label: "Unfulfilled (Pending / Unbooked)" },
                        { value: "Packing", label: "Packing & Processing" },
                        { value: "Booked", label: "Booked with Carrier (Ready to Ship)" },
                        { value: "In Transit", label: "In Transit (Carrier Hub)" },
                        { value: "Out For Delivery", label: "Out For Delivery" },
                        { value: "Delivered", label: "Delivered (Completed)" },
                        { value: "Returned", label: "Returned" },
                        { value: "Cancelled", label: "Cancelled" },
                      ];
                      return (
                        <>
                          <select
                            value={orderStage}
                            onChange={(e) => {
                              const val = e.target.value;
                              setOrderStage(val);
                              const isUnbook = val.toLowerCase().includes("unbook");
                              const isDeliv = val.toLowerCase().includes("deliver");
                              const isCancel = val.toLowerCase().includes("cancel");
                              const isReturn = val.toLowerCase().includes("return");
                              const newFulfillment = isDeliv ? "Delivered" : isCancel ? "Cancelled" : isReturn ? "Returned" : isUnbook ? "Unfulfilled" : "Booked with PostEx";
                              setFulfillmentStatus(newFulfillment);
                              saveChanges({
                                postexStatus: val,
                                status: val,
                                orderStage: val,
                                fulfillmentStatus: newFulfillment
                              });
                            }}
                            style={{ padding: "7px 10px", fontSize: "12.5px", borderRadius: "6px", border: "1px solid #d5ded6" }}
                          >
                            {stageOptions.map((opt) => {
                              const optNorm = normalizeOrderStatus(opt.value);
                              const isValid = optNorm === currentNorm || allowedNext.includes(optNorm);
                              return (
                                <option key={opt.value} value={opt.value} disabled={!isValid}>
                                  {opt.label}{!isValid ? " (locked)" : ""}
                                </option>
                              );
                            })}
                          </select>
                          <small style={{ fontSize: "11px", color: "#64748b" }}>
                            State: {ORDER_STATUS_LABELS[currentNorm] || currentNorm}
                            {allowedNext.length ? ` · Next: ${allowedNext.map((s) => ORDER_STATUS_LABELS[s] || s).join(", ")}` : " · Terminal state"}
                          </small>
                        </>
                      );
                    })()}
                  </label>

                  <label style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
                    <span style={{ fontSize: "11.5px", fontWeight: 700, color: "#495a4f" }}>Delivery Method</span>
                    <select
                      value={deliveryMethod}
                      onChange={(e) => {
                        setDeliveryMethod(e.target.value);
                        saveChanges({ deliveryMethod: e.target.value });
                      }}
                      style={{ padding: "7px 10px", fontSize: "12.5px", borderRadius: "6px", border: "1px solid #d5ded6" }}
                    >
                      <option>PostEx</option>
                      <option>Rider / same city</option>
                      <option>Customer pickup</option>
                      <option>Staff delivery</option>
                      <option>Manual courier</option>
                    </select>
                  </label>
                </div>
              </div>
            </div>

            {/* 3. CHANNEL & TAGS CARD */}
            <div className="shopifySectionCard">
              <div className="shopifySectionHeader">
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <Tags size={17} color="#4b5563" />
                  <h3 style={{ margin: 0, fontSize: "14.5px", fontWeight: 700, color: "#111827" }}>Channel &amp; Tags</h3>
                </div>
              </div>

              <div className="shopifySectionBody">
                <div>
                  <span style={{ fontSize: "11.5px", fontWeight: 700, color: "#63756a", textTransform: "uppercase" }}>Order Channel</span>
                  <div style={{ marginTop: "4px" }}>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: "5px", background: "#f1f5f2", border: "1px solid #d4ded6", padding: "4px 10px", borderRadius: "6px", fontSize: "12.5px", fontWeight: 600, color: "#173d29" }}>
                      {orderSourceBadge(order.source).label}
                    </span>
                  </div>
                </div>

                <div>
                  <span style={{ fontSize: "11.5px", fontWeight: 700, color: "#63756a", textTransform: "uppercase" }}>Order Tags</span>
                  <input
                    value={tags}
                    onChange={(event) => setTags(event.target.value)}
                    placeholder="e.g. VIP, Urgent, Stitching"
                    style={{ width: "100%", padding: "7px 10px", fontSize: "12.5px", borderRadius: "6px", border: "1px solid #d5ded6", marginTop: "4px" }}
                  />
                  <div style={{ display: "flex", gap: "4px", flexWrap: "wrap", marginTop: "6px" }}>
                    {tags.split(",").map((t) => t.trim()).filter(Boolean).map((tag) => (
                      <span key={tag} style={{ background: "#edf4ef", border: "1px solid #c8d9cc", color: "#173d29", padding: "2px 7px", borderRadius: "4px", fontSize: "11px", fontWeight: 600 }}>
                        {tag}
                      </span>
                    ))}
                  </div>
                </div>

                {/* Meta Pixel & Events Log Link */}
                <div style={{ borderTop: "1px solid #edf1ee", paddingTop: "10px", fontSize: "12px", color: "#6a7c70" }}>
                  <div>Shared Event ID: <code style={{ color: "#173d29" }}>{order.order_number || String(order.id).replace(/^#/, "")}</code></div>
                  <div style={{ marginTop: "6px", display: "flex", gap: "6px" }}>
                    {onNavigateToEvents && (
                      <button
                        type="button"
                        onClick={() => onNavigateToEvents(order.order_number || order.id)}
                        className="shopifyRowBtn"
                        style={{ fontSize: "11px", padding: "4px 8px", display: "inline-flex", alignItems: "center", gap: "4px" }}
                      >
                        <ExternalLink size={11} />
                        <span>Events Log</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={resyncOrderMetaPurchase}
                      disabled={resyncingCapi || saving}
                      className="shopifyRowBtn"
                      style={{ fontSize: "11px", padding: "4px 8px", display: "inline-flex", alignItems: "center", gap: "4px" }}
                    >
                      <RefreshCw size={11} className={resyncingCapi ? "animate-spin" : ""} />
                      <span>Sync Meta</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

const ORDER_SOURCE_BADGES = [
  { match: "instagram", label: "Instagram DM", icon: "📸", tone: "pink" },
  { match: "whatsapp", label: "WhatsApp", icon: "💬", tone: "green" },
  { match: "walk-in", label: "Walk-in", icon: "🏬", tone: "amber" },
  { match: "manual", label: "Manual", icon: "🏬", tone: "amber" },
  { match: "phone", label: "Phone call", icon: "📞", tone: "violet" },
  { match: "facebook", label: "Facebook", icon: "🔵", tone: "blue" },
];

function orderSourceBadge(source = "") {
  const value = String(source || "").toLowerCase();
  return ORDER_SOURCE_BADGES.find((badge) => value.includes(badge.match))
    || { label: "Storefront", icon: "🌐", tone: "slate" };
}

function whatsappNumber(phone = "") {
  const digits = String(phone || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("92")) return digits;
  if (digits.startsWith("0")) return `92${digits.slice(1)}`;
  return `92${digits}`;
}

function WhatsAppIcon({ size = 13, className = "" }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} style={{ display: "inline-block", verticalAlign: "middle" }}>
      <path d="M.057 24l1.687-6.163c-1.041-1.804-1.588-3.849-1.587-5.946.003-6.556 5.338-11.891 11.893-11.891 3.181.001 6.167 1.24 8.413 3.488 2.245 2.248 3.481 5.236 3.48 8.414-.003 6.557-5.338 11.892-11.893 11.892-1.99-.001-3.951-.5-5.688-1.448l-6.305 1.654zm6.597-3.807c1.676.995 3.276 1.591 5.392 1.592 5.448 0 9.886-4.434 9.889-9.885.002-5.462-4.415-9.89-9.881-9.892-5.452 0-9.887 4.434-9.889 9.884-.001 2.225.651 3.891 1.746 5.634l-.999 3.648 3.742-.981zm11.387-5.464c-.074-.124-.272-.198-.57-.347-.297-.149-1.758-.868-2.031-.967-.272-.099-.47-.149-.669.149-.198.297-.768.967-.941 1.165-.173.198-.347.223-.644.074-.297-.149-1.255-.462-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.297-.347.446-.521.151-.172.2-.296.3-.495.099-.198.05-.372-.025-.521-.075-.148-.669-1.611-.916-2.206-.242-.579-.487-.501-.669-.51l-.57-.01c-.198 0-.52.074-.792.372s-1.04 1.016-1.04 2.479 1.065 2.876 1.213 3.074c.149.198 2.095 3.2 5.076 4.487.709.306 1.263.489 1.694.626.712.226 1.36.194 1.872.118.571-.085 1.758-.719 2.006-1.413.248-.695.248-1.29.173-1.414z" />
    </svg>
  );
}

function OrderTable({
  rows,
  products = [],
  onSelect,
  density = "comfortable",
  selectedOrderIds = [],
  onToggleSelectOrder,
  onToggleSelectAll,
  onPrintStitchingOrder,
  onPrintSingleOrder,
  onDeleteOrder,
  onQuickVerify,
}) {
  const [expandedId, setExpandedId] = useState(null);
  const selectable = Boolean(onToggleSelectOrder);
  const columnCount = selectable ? 8 : 7;

  return (
    <div className={`shopifyTableWrap ${density === "compact" ? "compactTable" : ""}`}>
      <table className="shopifyOrderTable">
        <thead>
          <tr>
            {selectable && (
              <th style={{ width: "38px", textAlign: "center" }}>
                <input
                  type="checkbox"
                  aria-label="Select all orders"
                  checked={rows.length > 0 && rows.every((row) => selectedOrderIds.includes(row.id))}
                  onChange={onToggleSelectAll}
                  style={{ accentColor: "#173d29", width: "16px", height: "16px", cursor: "pointer" }}
                />
              </th>
            )}
            <th>Order</th>
            <th>Customer</th>
            <th>Items</th>
            <th>Payment</th>
            <th>Fulfillment</th>
            <th>Total</th>
            <th style={{ textAlign: "right" }}>Actions</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((order) => {
            const orderItems = normalizeOrderItems(order);
            const money = orderMoney(order);
            const isSelected = selectedOrderIds.includes(order.id);
            const isExpanded = expandedId === order.id;
            const waPhone = whatsappNumber(order.phone);
            const note = order.notes || order.internalNotes || "";
            const source = orderSourceBadge(order.source);
            const statusLabel = order.postexStatus || order.status || "Unbooked";

            // Determine image thumbnail from items or catalog products
            const firstItem = orderItems[0] || {};
            let thumbUrl = firstItem.imageUrl || firstItem.image_url || "";
            if (!thumbUrl && products.length > 0) {
              const matchedCatalog = products.find((p) => p.name === (firstItem.name || firstItem.title) || p.id === firstItem.productId);
              if (matchedCatalog) thumbUrl = matchedCatalog.img || matchedCatalog.images?.[0] || "";
            }

            // Accurate Payment pill breakdown
            const rawPay = String(order.paymentStatus || order.payment_status || order.paymentProofStatus || "").toLowerCase();
            const orderTotal = Math.max(0, Number(order.total || order.total_pkr || order.total_order_value_pkr || money.total || 0) || 0);
            const orderAdv = Math.max(0, Number(order.amountPayableInAdvance || order.amount_payable_in_advance_pkr || money.advance || 0) || 0);
            const orderCod = Math.max(0, orderTotal - orderAdv);

            const isVerifiedPayment = (rawPay.includes("verif") && !rawPay.includes("unverif") && !rawPay.includes("await") && !rawPay.includes("due") && !rawPay.includes("pending")) || rawPay === "paid";
            const isProofSubmitted = rawPay.includes("proof") || rawPay.includes("submitted");
            const isRejectedPayment = rawPay.includes("reject") || rawPay.includes("fail") || rawPay.includes("decline");
            const isFullPrepaid = orderTotal > 0 && orderAdv >= orderTotal;
            const isDeliveryAdv = orderAdv > 0 && orderAdv < orderTotal;
            const needsQuickVerify = (orderAdv > 0 || isProofSubmitted) && !isVerifiedPayment && !isRejectedPayment;

            // Fulfillment status pill classes
            const rawStatusLower = String(statusLabel || "").toLowerCase();
            const isDelivered = rawStatusLower.includes("deliver");
            const isReturned = rawStatusLower.includes("return");
            const isOutForDelivery = rawStatusLower.includes("out for delivery") || rawStatusLower.includes("attempt");
            const isBooked = Boolean(order.tracking && !String(order.tracking).startsWith("MANUAL-")) || rawStatusLower.includes("book") || rawStatusLower.includes("transit") || rawStatusLower.includes("warehouse");

            const rowClass = [
              "shopifyOrderRow",
              isSelected ? "isSelected" : "",
            ].filter(Boolean).join(" ");

            return (
              <Fragment key={order.id}>
                <tr className={rowClass} onClick={() => onSelect && onSelect(order)}>
                  {selectable && (
                    <td onClick={(e) => e.stopPropagation()} style={{ textAlign: "center" }}>
                      <input
                        type="checkbox"
                        aria-label={`Select order ${order.id}`}
                        checked={isSelected}
                        onChange={() => onToggleSelectOrder(order.id)}
                        style={{ accentColor: "#173d29", width: "16px", height: "16px", cursor: "pointer" }}
                      />
                    </td>
                  )}

                  {/* 1. Order ID & Date */}
                  <td>
                    <button
                      type="button"
                      className="shopifyOrderNumLink"
                      onClick={(e) => { e.stopPropagation(); onSelect && onSelect(order); }}
                    >
                      {order.id}
                    </button>
                    <div className="shopifyOrderDate">{order.date}</div>
                    {source.label !== "Storefront" && (
                      <span className={`shopifySourceTag shopifySource_${source.tone}`}>
                        {source.icon} {source.label}
                      </span>
                    )}
                  </td>

                  {/* 2. Customer & Phone */}
                  <td>
                    <div className="shopifyCustomerCell">
                      <span className="shopifyCustomerName">{order.customer || "Guest Customer"}</span>
                      <div className="shopifyCustomerMeta">
                        {order.city && (
                          <span className="shopifyCityPill">
                            <MapPin size={10} />
                            <span>{order.city}</span>
                          </span>
                        )}
                        {waPhone && (
                          <a
                            className="shopifyWaBtn"
                            href={`https://wa.me/${waPhone}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            title={`Chat with ${order.customer} on WhatsApp`}
                          >
                            <WhatsAppIcon size={12} />
                            <span>WhatsApp</span>
                          </a>
                        )}
                      </div>
                    </div>
                  </td>

                  {/* 3. Items Summary */}
                  <td>
                    {orderItems.length > 0 ? (
                      <div className="shopifyItemSummaryCell">
                        {thumbUrl ? (
                          <img src={thumbUrl} alt={firstItem.name} className="shopifyItemThumbSmall" />
                        ) : (
                          <div className="shopifyItemThumbSmall fallback">
                            <ShoppingBag size={16} />
                          </div>
                        )}
                        <div className="shopifyItemInfo">
                          <span className="shopifyItemTitle" title={firstItem.name || firstItem.title}>
                            {firstItem.name || firstItem.title}
                            {Number(firstItem.quantity || 1) > 1 && ` × ${firstItem.quantity}`}
                          </span>
                          <div className="shopifyItemMetaChips">
                            {firstItem.size && (
                              <span className={isCustomItemSize(firstItem.size) ? "shopifyCustomSizeTag" : "shopifySizeTag"}>
                                {isCustomItemSize(firstItem.size) ? "Custom" : firstItem.size}
                              </span>
                            )}
                            {orderItems.length > 1 && (
                              <span className="shopifyMoreItemsTag">
                                +{orderItems.length - 1} more
                              </span>
                            )}
                            {note && (
                              <span className="shopifyNoteChip" title={`Note: ${note}`}>
                                <FileText size={10} />
                                <span>Note</span>
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    ) : (
                      <span style={{ color: "#8c9c91" }}>No items</span>
                    )}
                  </td>

                  {/* 4. Payment Status */}
                  <td onClick={(e) => e.stopPropagation()}>
                    <div style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
                      {isVerifiedPayment && isFullPrepaid ? (
                        <span className="shopifyPill paid" title="100% Prepaid · Payment Verified">
                          <span className="pillDot" /> 100% Prepaid
                        </span>
                      ) : isVerifiedPayment && isDeliveryAdv ? (
                        <span className="shopifyPill partially_paid" title={`Advance ${getCurrencySymbol()}${orderAdv.toLocaleString()} Verified · COD ${getCurrencySymbol()}${orderCod.toLocaleString()} Due`}>
                          <span className="pillDot" /> Adv {getCurrencySymbol()}{orderAdv.toLocaleString()} · COD {getCurrencySymbol()}{orderCod.toLocaleString()}
                        </span>
                      ) : isVerifiedPayment && isDelivered ? (
                        <span className="shopifyPill paid" title="Delivered & Full Paid">
                          <span className="pillDot" /> Paid (Delivered)
                        </span>
                      ) : isRejectedPayment ? (
                        <span className="shopifyPill returned" title="Payment proof rejected">
                          <span className="pillDot" /> Rejected
                        </span>
                      ) : isProofSubmitted ? (
                        <span className="shopifyPill pending" style={{ background: "#fef3c7", color: "#92400e", borderColor: "#fde68a" }} title="Payment proof submitted — verify required">
                          <span className="pillDot" style={{ background: "#d97706" }} /> Proof Submitted
                        </span>
                      ) : orderAdv > 0 ? (
                        <span className="shopifyPill pending" style={{ background: "#fffbeb", color: "#b45309", borderColor: "#fde68a" }} title={`Advance ${getCurrencySymbol()}${orderAdv.toLocaleString()} verification pending`}>
                          <span className="pillDot" style={{ background: "#d97706" }} /> Adv Pending ({getCurrencySymbol()}{orderAdv.toLocaleString()})
                        </span>
                      ) : isDelivered ? (
                        <span className="shopifyPill paid" title="Delivered COD collected">
                          <span className="pillDot" /> COD Collected
                        </span>
                      ) : (
                        <span className="shopifyPill pending" title={`COD ${getCurrencySymbol()}${orderTotal.toLocaleString()} due on delivery`}>
                          <span className="pillDot" /> COD {getCurrencySymbol()}{orderTotal.toLocaleString()}
                        </span>
                      )}

                      {needsQuickVerify && onQuickVerify && (
                        <button
                          type="button"
                          className="shopifyPrimaryButton"
                          style={{
                            padding: "2px 8px",
                            fontSize: "11px",
                            alignSelf: "flex-start",
                            borderRadius: "4px",
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "3px",
                            marginTop: "2px",
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            onQuickVerify(order);
                          }}
                          title="1-Click: Verify payment, move to Packing & post to Finance"
                        >
                          <Check size={11} /> Verify
                        </button>
                      )}
                    </div>
                  </td>

                  {/* 5. Fulfillment / Courier */}
                  <td>
                    {isDelivered ? (
                      <span className="shopifyPill delivered">
                        <span className="pillDot" /> Fulfilled
                      </span>
                    ) : isReturned ? (
                      <span className="shopifyPill returned">
                        <span className="pillDot" /> Returned
                      </span>
                    ) : isOutForDelivery ? (
                      <span className="shopifyPill out_for_delivery">
                        <span className="pillDot" /> Out for delivery
                      </span>
                    ) : isBooked ? (
                      <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: "2px" }}>
                        <span className="shopifyPill in_transit">
                          <span className="pillDot" /> In transit
                        </span>
                        {order.tracking && (
                          <a
                            href={`https://postex.pk/tracking?cn=${order.tracking}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="shopifyTrackingLink"
                            onClick={(e) => e.stopPropagation()}
                            title="Open live tracking on PostEx.pk"
                          >
                            <Truck size={11} />
                            <span>{order.tracking}</span>
                          </a>
                        )}
                      </div>
                    ) : (
                      <span className="shopifyPill unfulfilled">
                        <span className="pillDot" /> Unfulfilled
                      </span>
                    )}
                  </td>

                  {/* 6. Total PKR */}
                  <td>
                    <div className="shopifyTotalCell">
                      <span className="shopifyTotalValue">{getCurrencySymbol()}{orderTotal.toLocaleString()}</span>
                      <span className="shopifyTotalSub">
                        {isFullPrepaid && isVerifiedPayment
                          ? "100% Prepaid"
                          : isFullPrepaid && !isVerifiedPayment
                            ? "Prepaid (Pending)"
                            : orderAdv > 0
                              ? `Adv: ${getCurrencySymbol()}${orderAdv.toLocaleString()} · COD: ${getCurrencySymbol()}${orderCod.toLocaleString()}`
                              : `COD: ${getCurrencySymbol()}${orderCod.toLocaleString()}`}
                      </span>
                    </div>
                  </td>

                  {/* 7. Actions */}
                  <td style={{ textAlign: "right" }} onClick={(e) => e.stopPropagation()}>
                    <div className="shopifyRowActions" style={{ justifyContent: "flex-end" }}>
                      {onSelect && (
                        <button
                          type="button"
                          className="shopifyRowBtn primary"
                          onClick={() => onSelect(order)}
                          title="Open full order details"
                        >
                          <Eye size={12} />
                          <span>View</span>
                        </button>
                      )}
                      {onPrintSingleOrder && (
                        <button
                          type="button"
                          className="shopifyRowBtn iconOnly"
                          onClick={() => onPrintSingleOrder(order)}
                          title="Print customer invoice"
                        >
                          <Printer size={13} />
                        </button>
                      )}
                      {onDeleteOrder && (
                        <button
                          type="button"
                          className="shopifyRowBtn iconOnly danger"
                          onClick={() => onDeleteOrder(order)}
                          title={
                            String(order.status || order.raw?.status || "").trim().toLowerCase() === "draft"
                              ? "Delete draft order permanently"
                              : "Cancel and archive order"
                          }
                        >
                          {String(order.status || order.raw?.status || "").trim().toLowerCase() === "draft" ? (
                            <Trash2 size={13} />
                          ) : (
                            <XCircle size={13} />
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        className="shopifyRowBtn iconOnly expandToggle"
                        onClick={() => setExpandedId(isExpanded ? null : order.id)}
                        aria-expanded={isExpanded}
                        title={isExpanded ? "Collapse inline preview" : "Expand inline summary"}
                      >
                        {isExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                      </button>
                    </div>
                  </td>
                </tr>

                {/* Inline Quick Expanded Drawer */}
                {isExpanded && (
                  <tr className="orderExpandedRow">
                    <td colSpan={columnCount}>
                      <div className="orderExpandedGrid">
                        <section className="orderExpandedCard">
                          <h4><MapPin size={12} /> Delivery Destination</h4>
                          <p><b>{order.customer}</b></p>
                          <p>{order.address || order.city || "No address saved"}</p>
                          {order.phone && (
                            <p className="orderExpandedPhone">
                              <Phone size={12} />
                              <span>{order.phone}</span>
                            </p>
                          )}
                          {waPhone && (
                            <a className="orderWhatsappLink" href={`https://wa.me/${waPhone}`} target="_blank" rel="noopener noreferrer">
                              <WhatsAppIcon size={13} />
                              <span>Chat on WhatsApp · {order.phone}</span>
                            </a>
                          )}
                        </section>

                        <section className="orderExpandedCard">
                          <h4><ShoppingBag size={12} /> Ordered Items ({orderItems.length})</h4>
                          <ul className="orderExpandedItems">
                            {orderItems.map((item, index) => (
                              <li key={item.id || index}>
                                <div style={{ display: "flex", justifyContent: "space-between", gap: "8px" }}>
                                  <b>{item.name || item.title}</b>
                                  <span style={{ fontWeight: 700 }}>× {item.quantity || 1}</span>
                                </div>
                                <span>Size: {item.size || "Standard"}{item.color ? ` · Color: ${item.color}` : ""}{item.price ? ` · ${getCurrencySymbol()}${Number(item.price).toLocaleString()}` : ""}</span>
                              </li>
                            ))}
                          </ul>
                        </section>

                        <section className="orderExpandedCard orderExpandedNotes">
                          <h4><FileText size={12} /> Workshop Notes &amp; Instructions</h4>
                          {note ? (
                            <div className="orderExpandedNoteBox">{note}</div>
                          ) : (
                            <p style={{ color: "#94a3b8", fontStyle: "italic" }}>No special instructions or internal notes.</p>
                          )}
                          {onSelect && (
                            <button
                              type="button"
                              className="orderOpenDrawerBtn"
                              onClick={() => onSelect(order)}
                            >
                              Open full order details →
                            </button>
                          )}
                        </section>

                        <section className="orderExpandedCard">
                          <h4><ReceiptText size={12} /> Financial Breakdown</h4>
                          <dl className="orderExpandedMoney">
                            <div><dt>Subtotal</dt><dd>{getCurrencySymbol()}{money.subtotal.toLocaleString()}</dd></div>
                            <div><dt>Delivery</dt><dd>{getCurrencySymbol()}{money.delivery.toLocaleString()}</dd></div>
                            <div><dt>Total</dt><dd><b>{getCurrencySymbol()}{money.total.toLocaleString()}</b></dd></div>
                            <div><dt>Advance received</dt><dd className="isPaid">{getCurrencySymbol()}{money.advance.toLocaleString()}</dd></div>
                            <div className="isTotalRow">
                              <dt>PostEx COD to collect</dt>
                              <dd className={money.isPrepaid ? "isPrepaid" : "isDue"}>{getCurrencySymbol()}{money.cod.toLocaleString()}</dd>
                            </div>
                          </dl>
                          {order.tracking && (
                            <div style={{ marginTop: "8px", paddingTop: "8px", borderTop: "1px solid #e2e8f0", fontSize: "12px", display: "flex", alignItems: "center", gap: "6px" }}>
                              <Truck size={13} color="#4338ca" />
                              <span>Tracking: <b>{order.tracking}</b></span>
                            </div>
                          )}
                        </section>
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      {!rows.length && (
        <EmptyState
          icon={ShoppingBag}
          title="No orders found"
          description="There are no orders matching this status or search filter."
        />
      )}
    </div>
  );
}