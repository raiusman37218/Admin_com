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

const LEOPARDS_DEFAULT_BASE_URL = "https://merchantapi.leopardscourier.com/api";

const LEOPARDS_MAJOR_CITIES = [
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
  "Sukkur",
  "Larkana",
  "Mirpur",
];

function isSandboxMode(ctx: CourierContext): boolean {
  const flag: unknown = ctx.credentials?.sandbox ?? ctx.settings?.sandbox;
  return flag === true || String(flag || "").toLowerCase() === "true";
}

function resolveLeopardsBaseUrl(ctx: CourierContext): string {
  const raw = String(ctx.apiBaseUrl || "").trim();
  if (!raw) return LEOPARDS_DEFAULT_BASE_URL;
  const parsed = new URL(raw);
  if (parsed.protocol !== "https:") {
    throw new Error("Leopards API base URL must use HTTPS.");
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
    throw new Error("Leopards API base URL cannot target internal or private network addresses.");
  }
  return raw.replace(/\/+$/, "");
}

/**
 * Multi-tenant Leopards Courier (Merchant API) Adapter.
 * Uses per-workspace encrypted `apiKey` + `apiSecret` (api_password) and supports sandbox mode.
 */
@Injectable()
export class LeopardsCourierAdapter implements CourierProviderAdapter {
  readonly provider = "leopards" as const;
  readonly displayName = "Leopards Courier";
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
      const trackingNumber = `LEO-${suffix}-${Date.now().toString().slice(-6)}`;
      return {
        trackingNumber,
        rawStatus: "Booked (Leopards Sandbox)",
        normalizedStatus: "booked",
        trackingUrl: `https://www.leopardscourier.com/leopards-tracking?track=${encodeURIComponent(trackingNumber)}`,
        rawResponse: {
          sandbox: true,
          provider: "leopards",
          orderNumber: req.orderNumber,
          destinationCity: req.destinationCity,
          codAmount,
        },
      };
    }

    const apiKey = String(ctx.credentials.apiKey || ctx.credentials.apiToken || "").trim();
    const apiPassword = String(ctx.credentials.apiSecret || ctx.credentials.password || "").trim();
    if (!apiKey || !apiPassword) {
      throw new Error(
        "Leopards Courier API Key and API Password (Secret) are required for live booking.",
      );
    }

    const baseUrl = resolveLeopardsBaseUrl(ctx);
    const payload = {
      api_key: apiKey,
      api_password: apiPassword,
      booked_packet_weight: Math.max(500, Math.max(1, req.itemCount) * 500),
      booked_packet_no_piece: Math.max(1, req.itemCount),
      booked_packet_collect_amount: codAmount,
      booked_packet_order_id: req.orderNumber,
      origin_city: String(ctx.settings?.originCity || "self"),
      destination_city: req.destinationCity,
      shipment_name_eng: String(ctx.settings?.shipperName || "CommerceOS Merchant"),
      shipment_email: String(ctx.settings?.shipperEmail || ""),
      shipment_phone: String(ctx.settings?.shipperPhone || ""),
      shipment_address: String(ctx.pickupAddressCode || ctx.settings?.shipperAddress || ""),
      consignment_name_eng: req.recipientName,
      consignment_phone: req.recipientPhone,
      consignment_address: req.deliveryAddress,
      special_instructions: (req.notes || req.itemSummary).slice(0, 250),
    };

    const response = await fetch(`${baseUrl}/bookPacket/format/json/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });

    const result = (await response.json().catch(() => null)) as Record<string, any> | null;
    const trackingNumber = String(result?.track_number || result?.tracking_number || "").trim();
    if (!response.ok || Number(result?.status) === 0 || !trackingNumber) {
      const msg = result?.error || result?.message || `Leopards HTTP ${response.status}`;
      throw new Error(`Leopards Courier: ${String(msg)}`);
    }

    const rawStatus = "Booked";
    return {
      trackingNumber,
      rawStatus,
      normalizedStatus: normalizeCourierStatusText(rawStatus, true),
      trackingUrl: `https://www.leopardscourier.com/leopards-tracking?track=${encodeURIComponent(trackingNumber)}`,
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
        rawStatus: "Dispatched (Leopards Sandbox)",
        normalizedStatus: "in_transit",
        rawResponse: { sandbox: true, provider: "leopards", trackingNumber },
      };
    }

    const apiKey = String(ctx.credentials.apiKey || ctx.credentials.apiToken || "").trim();
    const apiPassword = String(ctx.credentials.apiSecret || ctx.credentials.password || "").trim();
    if (!apiKey || !apiPassword) {
      throw new Error("Leopards Courier API Key and Secret are required for live tracking.");
    }

    const baseUrl = resolveLeopardsBaseUrl(ctx);
    const response = await fetch(`${baseUrl}/trackBookedPacket/format/json/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: apiKey,
        api_password: apiPassword,
        track_numbers: trackingNumber,
      }),
      signal: AbortSignal.timeout(15000),
    });

    const result = (await response.json().catch(() => null)) as Record<string, any> | null;
    if (!response.ok) {
      throw new Error(`Leopards Courier tracking failed (HTTP ${response.status})`);
    }
    const packet = Array.isArray(result?.packet_list) ? result.packet_list[0] : {};
    const rawStatus = String(packet?.booked_packet_status || "Booked");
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

  async listCities(ctx: CourierContext): Promise<string[]> {
    if (isSandboxMode(ctx)) {
      return [...LEOPARDS_MAJOR_CITIES].sort((a, b) => a.localeCompare(b));
    }
    const apiKey = String(ctx.credentials.apiKey || ctx.credentials.apiToken || "").trim();
    const apiPassword = String(ctx.credentials.apiSecret || ctx.credentials.password || "").trim();
    if (!apiKey || !apiPassword) {
      return [...LEOPARDS_MAJOR_CITIES].sort((a, b) => a.localeCompare(b));
    }
    try {
      const baseUrl = resolveLeopardsBaseUrl(ctx);
      const response = await fetch(`${baseUrl}/getAllCities/format/json/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ api_key: apiKey, api_password: apiPassword }),
        signal: AbortSignal.timeout(12000),
      });
      const result = (await response.json().catch(() => null)) as {
        city_list?: Array<{ name?: string }>;
      } | null;
      const list = (result?.city_list || [])
        .map((c) => String(c.name || "").trim())
        .filter(Boolean);
      return list.length > 0
        ? [...new Set(list)].sort((a, b) => a.localeCompare(b))
        : [...LEOPARDS_MAJOR_CITIES].sort((a, b) => a.localeCompare(b));
    } catch {
      return [...LEOPARDS_MAJOR_CITIES].sort((a, b) => a.localeCompare(b));
    }
  }
}
