import { Injectable } from "@nestjs/common";
import {
  CanonicalShipmentRequest,
  CourierContext,
  CourierProviderAdapter,
  fromMinorUnits,
  normalizeCourierStatusText,
  ShipmentBookingResult,
  ShipmentTrackingResult,
} from "@commerce-os/shared";

const TRAX_DEFAULT_BASE_URL = "https://sonic.pk/api";

const TRAX_MAJOR_CITIES = [
  "Karachi",
  "Lahore",
  "Islamabad",
  "Rawalpindi",
  "Faisalabad",
  "Multan",
  "Peshawar",
  "Quetta",
  "Gujranwala",
  "Sialkot",
  "Hyderabad",
  "Bahawalpur",
  "Sargodha",
  "Abbottabad",
  "Mardan",
  "Gujrat",
  "Sahiwal",
  "Sheikhupura",
  "Kasur",
  "Wah Cantt",
];

function isSandboxMode(ctx: CourierContext): boolean {
  const flag: unknown = ctx.credentials?.sandbox ?? ctx.settings?.sandbox;
  return flag === true || String(flag || "").toLowerCase() === "true";
}

function resolveTraxBaseUrl(ctx: CourierContext): string {
  const raw = String(ctx.apiBaseUrl || "").trim();
  if (!raw) return TRAX_DEFAULT_BASE_URL;
  const parsed = new URL(raw);
  if (parsed.protocol !== "https:") {
    throw new Error("Trax API base URL must use HTTPS.");
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host.endsWith(".local") ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^169\.254\./.test(host)
  ) {
    throw new Error("Trax API base URL cannot target internal or private network addresses.");
  }
  return raw.replace(/\/+$/, "");
}

/**
 * Multi-tenant Trax Logistics (Sonic API) Adapter.
 * Uses per-workspace encrypted `apiToken` (Authorization header) and supports sandbox mode.
 */
@Injectable()
export class TraxCourierAdapter implements CourierProviderAdapter {
  readonly provider = "trax" as const;
  readonly displayName = "Trax Logistics";
  readonly capabilities = {
    booking: true,
    tracking: true,
    settlements: false,
    cities: true,
    webhooks: false,
  };

  async bookShipment(
    ctx: CourierContext,
    req: CanonicalShipmentRequest,
  ): Promise<ShipmentBookingResult> {
    const codAmount =
      req.serviceType === "PREPAID"
        ? 0
        : Math.max(0, Math.round(fromMinorUnits(req.invoiceAmountMinor, req.currencyCode)));

    if (isSandboxMode(ctx)) {
      const suffix = req.orderNumber.replace(/[^A-Z0-9]/gi, "").slice(-6) || "ORD";
      const trackingNumber = `TRX-${suffix}-${Date.now().toString().slice(-6)}`;
      return {
        trackingNumber,
        rawStatus: "Booked (Trax Sandbox)",
        normalizedStatus: "booked",
        trackingUrl: `https://trax.pk/tracking/?tracking_number=${encodeURIComponent(trackingNumber)}`,
        rawResponse: {
          sandbox: true,
          provider: "trax",
          orderNumber: req.orderNumber,
          destinationCity: req.destinationCity,
          codAmount,
        },
      };
    }

    const token = String(ctx.credentials.apiToken || ctx.credentials.apiKey || "").trim();
    if (!token) {
      throw new Error("Trax Logistics Authorization Token is not configured for this workspace.");
    }

    const baseUrl = resolveTraxBaseUrl(ctx);
    const payload = {
      service_type_id: 1,
      pickup_address_id: Number(ctx.pickupAddressCode || 0) || undefined,
      information_display: 1,
      consignee_city_id: req.destinationCity,
      consignee_name: req.recipientName,
      consignee_address: req.deliveryAddress,
      consignee_phone_number_1: req.recipientPhone,
      order_id: req.orderNumber,
      item_product_type_id: 24,
      item_description: req.itemSummary.slice(0, 250),
      item_quantity: Math.max(1, req.itemCount),
      item_insurance: 0,
      pickup_date: new Date().toISOString().slice(0, 10),
      special_instructions: (req.notes || "").slice(0, 250),
      estimated_weight: Math.max(0.5, Math.max(1, req.itemCount) * 0.5),
      shipping_mode_id: 1,
      amount: codAmount,
      payment_mode_id: req.serviceType === "PREPAID" ? 2 : 1,
      charges_mode_id: 4,
    };

    const response = await fetch(`${baseUrl}/shipment/book`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: token,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });

    const result = (await response.json().catch(() => null)) as Record<string, any> | null;
    const trackingNumber = String(result?.tracking_number || "").trim();
    if (!response.ok || Number(result?.status) !== 0 || !trackingNumber) {
      const msg = result?.message || result?.errors || `Trax HTTP ${response.status}`;
      throw new Error(`Trax Logistics: ${typeof msg === "string" ? msg : JSON.stringify(msg)}`);
    }

    const rawStatus = "Booked";
    return {
      trackingNumber,
      rawStatus,
      normalizedStatus: normalizeCourierStatusText(rawStatus, true),
      trackingUrl: `https://trax.pk/tracking/?tracking_number=${encodeURIComponent(trackingNumber)}`,
      rawResponse: (result || {}) as Record<string, unknown>,
    };
  }

  async trackShipment(
    ctx: CourierContext,
    trackingNumber: string,
  ): Promise<ShipmentTrackingResult> {
    if (isSandboxMode(ctx)) {
      return {
        trackingNumber,
        rawStatus: "In Transit (Trax Sandbox)",
        normalizedStatus: "in_transit",
        rawResponse: { sandbox: true, provider: "trax", trackingNumber },
      };
    }

    const token = String(ctx.credentials.apiToken || ctx.credentials.apiKey || "").trim();
    if (!token) {
      throw new Error("Trax Logistics Authorization Token is not configured for this workspace.");
    }

    const baseUrl = resolveTraxBaseUrl(ctx);
    const response = await fetch(
      `${baseUrl}/shipment/track?tracking_number=${encodeURIComponent(trackingNumber)}&type=0`,
      {
        headers: {
          "Content-Type": "application/json",
          Authorization: token,
        },
        signal: AbortSignal.timeout(15000),
      },
    );

    const result = (await response.json().catch(() => null)) as Record<string, any> | null;
    if (!response.ok) {
      throw new Error(`Trax Logistics tracking failed (HTTP ${response.status})`);
    }
    const history = Array.isArray(result?.details?.tracking_history)
      ? result.details.tracking_history
      : [];
    const latest = history[0] || {};
    const rawStatus = String(latest.status || result?.details?.current_status || "Booked");
    const normalizedStatus = normalizeCourierStatusText(rawStatus, true);

    return {
      trackingNumber,
      rawStatus,
      normalizedStatus,
      deliveredAt: normalizedStatus === "delivered" ? new Date().toISOString() : null,
      returnedAt: normalizedStatus === "returned" ? new Date().toISOString() : null,
      rawResponse: (result || {}) as Record<string, unknown>,
    };
  }

  async listCities(_ctx: CourierContext): Promise<string[]> {
    return [...TRAX_MAJOR_CITIES].sort((a, b) => a.localeCompare(b));
  }
}
