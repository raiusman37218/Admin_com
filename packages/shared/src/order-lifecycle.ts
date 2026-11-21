/**
 * Canonical Order Lifecycle State Machine & Helpers.
 *
 * Decision #3: Hard DELETE is strictly limited to `draft` orders.
 * All placed orders must follow Cancel + Archive (preserving stock ledger and audit logs).
 */

export const CANONICAL_ORDER_STATUSES = [
  "draft",
  "pending",
  "awaiting_confirmation",
  "confirmed",
  "processing",
  "ready_to_ship",
  "shipped",
  "out_for_delivery",
  "delivered",
  "delivery_failed",
  "return_requested",
  "return_in_transit",
  "returned",
  "cancelled",
] as const;

export type CanonicalOrderStatus = (typeof CANONICAL_ORDER_STATUSES)[number];

export const ORDER_STATUS_TRANSITIONS: Record<CanonicalOrderStatus, readonly CanonicalOrderStatus[]> = {
  draft: ["pending", "awaiting_confirmation", "confirmed", "cancelled"],
  pending: ["awaiting_confirmation", "confirmed", "processing", "cancelled"],
  awaiting_confirmation: ["confirmed", "processing", "cancelled"],
  confirmed: ["processing", "ready_to_ship", "shipped", "cancelled"],
  processing: ["ready_to_ship", "shipped", "delivered", "cancelled"],
  ready_to_ship: ["shipped", "out_for_delivery", "delivered", "cancelled"],
  shipped: ["out_for_delivery", "delivered", "delivery_failed", "return_in_transit", "returned", "cancelled"],
  out_for_delivery: ["delivered", "delivery_failed", "return_in_transit", "returned"],
  delivery_failed: ["out_for_delivery", "delivered", "return_in_transit", "returned", "cancelled"],
  delivered: ["return_requested", "return_in_transit", "returned"],
  return_requested: ["return_in_transit", "returned", "delivered"],
  return_in_transit: ["returned"],
  returned: [],
  cancelled: [],
};

const STATUS_ALIASES: Record<string, CanonicalOrderStatus> = {
  draft: "draft",
  new: "pending",
  pending: "pending",
  placed: "pending",
  unconfirmed: "awaiting_confirmation",
  awaiting_confirmation: "awaiting_confirmation",
  "awaiting confirmation": "awaiting_confirmation",
  confirmed: "confirmed",
  packing: "processing",
  processing: "processing",
  packed: "ready_to_ship",
  ready_to_ship: "ready_to_ship",
  "ready to ship": "ready_to_ship",
  booked: "ready_to_ship",
  dispatched: "shipped",
  shipped: "shipped",
  in_transit: "shipped",
  "in transit": "shipped",
  out_for_delivery: "out_for_delivery",
  "out for delivery": "out_for_delivery",
  delivered: "delivered",
  completed: "delivered",
  failed_delivery: "delivery_failed",
  delivery_failed: "delivery_failed",
  "failed delivery": "delivery_failed",
  attempted: "delivery_failed",
  return_requested: "return_requested",
  "return requested": "return_requested",
  return_in_transit: "return_in_transit",
  "return in transit": "return_in_transit",
  out_for_return: "return_in_transit",
  returned: "returned",
  rto: "returned",
  cancelled: "cancelled",
  canceled: "cancelled",
  void: "cancelled",
  voided: "cancelled",
};

export function normalizeOrderStatus(raw?: string | null): CanonicalOrderStatus {
  const key = String(raw || "pending")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  if (key in STATUS_ALIASES) {
    return STATUS_ALIASES[key];
  }
  const spaceKey = String(raw || "pending").trim().toLowerCase();
  if (spaceKey in STATUS_ALIASES) {
    return STATUS_ALIASES[spaceKey];
  }
  if (key.includes("cancel") || key.includes("void")) return "cancelled";
  if (key.includes("out_for_delivery")) return "out_for_delivery";
  if (key.includes("return_requested")) return "return_requested";
  if (key.includes("out_for_return") || key.includes("return_in_transit")) return "return_in_transit";
  if (key.includes("return") || key.includes("rto")) return "returned";
  if (key.includes("deliver") && key.includes("fail")) return "delivery_failed";
  if (key.includes("deliver")) return "delivered";
  if (key.includes("ship") || key.includes("dispatch") || key.includes("transit")) return "shipped";
  if (key.includes("ready")) return "ready_to_ship";
  if (key.includes("pack") || key.includes("process")) return "processing";
  if (key.includes("confirm") && key.includes("await")) return "awaiting_confirmation";
  if (key.includes("confirm")) return "confirmed";
  return "pending";
}

export function isDeliveredOrderStatus(status?: string | null, courierNormalized?: string | null): boolean {
  const norm = normalizeOrderStatus(status);
  if (norm === "delivered") return true;
  return String(courierNormalized || "").toLowerCase() === "delivered";
}

export function isCancelledOrderStatus(status?: string | null): boolean {
  return normalizeOrderStatus(status) === "cancelled";
}

export function isReturnedOrderStatus(status?: string | null, courierNormalized?: string | null): boolean {
  const norm = normalizeOrderStatus(status);
  if (norm === "returned") return true;
  return String(courierNormalized || "").toLowerCase() === "returned";
}

export function isShippedOrBeyond(status?: string | null): boolean {
  const norm = normalizeOrderStatus(status);
  return (
    norm === "shipped" ||
    norm === "out_for_delivery" ||
    norm === "delivered" ||
    norm === "delivery_failed" ||
    norm === "return_requested" ||
    norm === "return_in_transit" ||
    norm === "returned"
  );
}

/**
 * Only `draft` orders may be permanently deleted.
 * Placed orders must be cancelled and optionally archived to preserve stock & audit trails.
 */
export function canHardDeleteOrder(status?: string | null): boolean {
  return normalizeOrderStatus(status) === "draft";
}

export function canEditOrderItems(status?: string | null): boolean {
  const norm = normalizeOrderStatus(status);
  return (
    norm === "draft" ||
    norm === "pending" ||
    norm === "awaiting_confirmation" ||
    norm === "confirmed" ||
    norm === "processing" ||
    norm === "ready_to_ship"
  );
}

export function canTransitionOrderStatus(
  fromStatus: string | null | undefined,
  toStatus: string | null | undefined,
): boolean {
  const from = normalizeOrderStatus(fromStatus);
  const to = normalizeOrderStatus(toStatus);
  if (from === to) return true;
  return ORDER_STATUS_TRANSITIONS[from].includes(to);
}

export const ORDER_STATUS_LABELS: Record<CanonicalOrderStatus, string> = {
  draft: "Draft",
  pending: "New / Pending",
  awaiting_confirmation: "Awaiting Confirmation",
  confirmed: "Confirmed",
  processing: "Processing",
  ready_to_ship: "Ready to Ship",
  shipped: "Shipped",
  out_for_delivery: "Out for Delivery",
  delivered: "Delivered",
  delivery_failed: "Delivery Failed",
  return_requested: "Return Requested",
  return_in_transit: "Return in Transit",
  returned: "Returned",
  cancelled: "Cancelled",
};

export function getAllowedNextStatuses(status: string | null | undefined): CanonicalOrderStatus[] {
  const norm = normalizeOrderStatus(status);
  return [norm, ...ORDER_STATUS_TRANSITIONS[norm]];
}
