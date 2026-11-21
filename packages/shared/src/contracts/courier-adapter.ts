export const NORMALIZED_TRACKING_STATUSES = [
  "unassigned",
  "pending_booking",
  "booked",
  "picked_up",
  "in_transit",
  "out_for_delivery",
  "delivered",
  "attempted",
  "on_hold",
  "out_for_return",
  "returned",
  "cancelled",
  "exception",
  "manual_delivery",
] as const;

export type NormalizedTrackingStatus = (typeof NORMALIZED_TRACKING_STATUSES)[number];

export const COURIER_PROVIDER_TYPES = [
  "postex",
  "leopards",
  "tcs",
  "mnp",
  "trax",
  "callcourier",
  "blueex",
  "shippo",
  "easypost",
  "manual",
  "custom",
] as const;

export type CourierProviderType = (typeof COURIER_PROVIDER_TYPES)[number];

export interface CourierContext {
  workspaceId: string;
  courierAccountId: string;
  provider: CourierProviderType;
  apiBaseUrl?: string | null;
  merchantId?: string | null;
  pickupAddressCode?: string | null;
  credentials: Record<string, string>;
  settings: Record<string, unknown>;
}

export interface CanonicalShipmentRequest {
  orderNumber: string;
  invoiceAmountMinor: number;
  currencyCode: string;
  serviceType: "COD" | "PREPAID";
  itemCount: number;
  itemSummary: string;
  recipientName: string;
  recipientPhone: string;
  deliveryAddress: string;
  destinationCity: string;
  pickupAddressCode?: string;
  returnAddressCode?: string;
  notes?: string;
}

export interface ShipmentBookingResult {
  trackingNumber: string;
  rawStatus: string;
  normalizedStatus: NormalizedTrackingStatus;
  trackingUrl?: string;
  rawResponse: Record<string, unknown>;
}

export interface ShipmentTrackingResult {
  trackingNumber: string;
  rawStatus: string;
  normalizedStatus: NormalizedTrackingStatus;
  deliveredAt?: string | null;
  returnedAt?: string | null;
  rawResponse: Record<string, unknown>;
}

export interface CourierSettlementRecord {
  trackingNumber: string;
  invoiceAmountMinor: number;
  feeMinor: number;
  taxMinor: number;
  reversalFeeMinor: number;
  reversalTaxMinor: number;
  settled: boolean;
  settlementDate?: string | null;
  batchReference?: string | null;
  rawResponse: Record<string, unknown>;
}

export interface CourierPickupAddress {
  addressCode: string;
  cityName: string;
  address: string;
  contactName?: string;
  phone?: string;
  addressType?: string;
  isDefault?: boolean;
}

export interface CourierProviderAdapter {
  readonly provider: CourierProviderType;
  readonly displayName: string;
  readonly capabilities: {
    booking: boolean;
    tracking: boolean;
    settlements: boolean;
    cities: boolean;
    webhooks: boolean;
  };

  bookShipment(ctx: CourierContext, request: CanonicalShipmentRequest): Promise<ShipmentBookingResult>;
  trackShipment(ctx: CourierContext, trackingNumber: string): Promise<ShipmentTrackingResult>;
  fetchPaymentStatus?(ctx: CourierContext, trackingNumber: string): Promise<CourierSettlementRecord>;
  listCities?(ctx: CourierContext): Promise<string[]>;
  listPickupAddresses?(ctx: CourierContext): Promise<CourierPickupAddress[]>;
}

export function normalizeCourierStatusText(rawStatus = "", hasTracking = false): NormalizedTrackingStatus {
  const s = String(rawStatus || "")
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!s) return hasTracking ? "booked" : "unassigned";
  if (s.includes("cancel") || s.includes("expired") || s.includes("void")) return "cancelled";
  if (s.includes("manual")) return "manual_delivery";
  if (s.includes("out for return") || s.includes("en route to merchant")) return "out_for_return";
  if (s.includes("return")) return "returned";
  if (s.includes("out for delivery") || s.includes("enroute for delivery")) return "out_for_delivery";
  if (s.includes("deliver") || s.includes("complete")) return "delivered";
  if (s.includes("attempt")) return "attempted";
  if (s.includes("hold") || s.includes("under review")) return "on_hold";
  if (s.includes("transit") || s.includes("departed") || s.includes("arrived")) return "in_transit";
  if (s.includes("picked") || s.includes("warehouse")) return "picked_up";
  if (s.includes("book") || hasTracking) return "booked";
  return "unassigned";
}
