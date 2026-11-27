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

const TCS_DEFAULT_BASE_URL = "https://api.tcscourier.com/production/v1/cod";

const TCS_MAJOR_CITIES = [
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
  "Rahim Yar Khan",
  "Sukkur",
  "Jhang",
];

function isSandboxMode(ctx: CourierContext): boolean {
  const flag: unknown = ctx.credentials?.sandbox ?? ctx.settings?.sandbox;
  return flag === true || String(flag || "").toLowerCase() === "true";
}

function resolveTcsBaseUrl(ctx: CourierContext): string {
  const raw = String(ctx.apiBaseUrl || "").trim();
  if (!raw) return TCS_DEFAULT_BASE_URL;
  const parsed = new URL(raw);
  if (parsed.protocol !== "https:") {
    throw new Error("TCS API base URL must use HTTPS.");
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
    throw new Error("TCS API base URL cannot target internal or private network addresses.");
  }
  return raw.replace(/\/+$/, "");
}

/**
 * Multi-tenant TCS Express (TCS Connect COD API) Adapter.
 * Supports live TCS Connect bookings/tracking via per-workspace encrypted credentials
 * (`apiKey` / `apiToken`, `userName`, `password`, `costCenterCode`) and sandbox mode.
 */
@Injectable()
export class TcsCourierAdapter implements CourierProviderAdapter {
  readonly provider = "tcs" as const;
  readonly displayName = "TCS Express";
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
      const trackingNumber = `TCS-${suffix}-${Date.now().toString().slice(-6)}`;
      return {
        trackingNumber,
        rawStatus: "Booked (TCS Sandbox)",
        normalizedStatus: "booked",
        trackingUrl: `https://www.tcsexpress.com/track/${encodeURIComponent(trackingNumber)}`,
        rawResponse: {
          sandbox: true,
          provider: "tcs",
          orderNumber: req.orderNumber,
          destinationCity: req.destinationCity,
          codAmount,
        },
      };
    }

    const clientId = String(ctx.credentials.apiKey || ctx.credentials.apiToken || "").trim();
    const userName = String(ctx.credentials.userName || ctx.merchantId || "").trim();
    const password = String(ctx.credentials.apiSecret || ctx.credentials.password || "").trim();
    if (!clientId) {
      throw new Error("TCS Express X-IBM-Client-Id (API Key) is not configured for this workspace.");
    }

    const baseUrl = resolveTcsBaseUrl(ctx);
    const payload = {
      userName,
      password,
      costCenterCode: String(ctx.pickupAddressCode || ctx.credentials.costCenterCode || ""),
      consigneeName: req.recipientName,
      consigneeAddress: req.deliveryAddress,
      consigneeMobNo: req.recipientPhone,
      consigneeEmail: "",
      originCityName: String(ctx.settings?.originCity || "Lahore"),
      destinationCityName: req.destinationCity,
      weight: String(Math.max(0.5, Math.max(1, req.itemCount) * 0.5)),
      pieces: Math.max(1, req.itemCount),
      codAmount: String(codAmount),
      customerReferenceNo: req.orderNumber,
      services: req.serviceType === "PREPAID" ? "O" : "O",
      productDetails: req.itemSummary.slice(0, 250),
      fragile: "No",
      remarks: (req.notes || "").slice(0, 250),
      insuranceValue: 0,
    };

    const response = await fetch(`${baseUrl}/create-order`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-IBM-Client-Id": clientId,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });

    const result = (await response.json().catch(() => null)) as Record<string, any> | null;
    const rawCn = String(
      result?.bookingReply?.result ||
        result?.cn ||
        result?.consignmentNo ||
        result?.trackingNumber ||
        "",
    ).trim();
    // TCS often returns "CN Generated Successfully. Your CN is 7791234567"
    const extractedCn = rawCn.match(/([A-Z0-9-]{7,24})$/i)?.[1] || rawCn;

    if (!response.ok || !extractedCn) {
      const msg =
        result?.returnStatus?.message ||
        result?.message ||
        result?.error ||
        `TCS Express HTTP ${response.status}`;
      throw new Error(`TCS Express: ${String(msg)}`);
    }

    const rawStatus = "Booked";
    return {
      trackingNumber: extractedCn,
      rawStatus,
      normalizedStatus: normalizeCourierStatusText(rawStatus, true),
      trackingUrl: `https://www.tcsexpress.com/track/${encodeURIComponent(extractedCn)}`,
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
        rawStatus: "In Transit (TCS Sandbox)",
        normalizedStatus: "in_transit",
        rawResponse: { sandbox: true, provider: "tcs", trackingNumber },
      };
    }

    const clientId = String(ctx.credentials.apiKey || ctx.credentials.apiToken || "").trim();
    if (!clientId) {
      throw new Error("TCS Express API Key is not configured for this workspace.");
    }

    const baseUrl = resolveTcsBaseUrl(ctx);
    const response = await fetch(
      `${baseUrl}/track-order?consignmentNo=${encodeURIComponent(trackingNumber)}`,
      {
        headers: {
          "Content-Type": "application/json",
          "X-IBM-Client-Id": clientId,
        },
        signal: AbortSignal.timeout(15000),
      },
    );

    const result = (await response.json().catch(() => null)) as Record<string, any> | null;
    if (!response.ok) {
      throw new Error(`TCS Express tracking failed (HTTP ${response.status})`);
    }
    const checkpoints = Array.isArray(result?.TrackDetailReply?.Checkpoints)
      ? result.TrackDetailReply.Checkpoints
      : [];
    const latest = checkpoints[0] || {};
    const rawStatus = String(latest.status || result?.status || "Booked");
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
    return [...TCS_MAJOR_CITIES].sort((a, b) => a.localeCompare(b));
  }
}
