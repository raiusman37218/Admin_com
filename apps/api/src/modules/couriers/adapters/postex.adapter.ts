import { Injectable } from "@nestjs/common";
import {
  CanonicalShipmentRequest,
  CourierContext,
  CourierPickupAddress,
  CourierProviderAdapter,
  CourierSettlementRecord,
  fromMinorUnits,
  normalizeCourierStatusText,
  ShipmentBookingResult,
  ShipmentTrackingResult,
  toMinorUnits,
} from "@commerce-os/shared";

const POSTEX_URLS = {
  createOrder: "https://api.postex.pk/services/integration/api/order/v3/create-order",
  cities: "https://api.postex.pk/services/integration/api/order/v2/get-operational-city",
  pickupAddresses: "https://api.postex.pk/services/integration/api/order/v1/get-merchant-address",
  track: "https://api.postex.pk/services/integration/api/order/v1/track-order",
  paymentStatus: "https://api.postex.pk/services/integration/api/order/v1/payment-status",
};

/**
 * Multi-tenant PostEx Courier Adapter.
 * Uses strictly encrypted per-workspace credentials from `courier_accounts` —
 * ZERO hardcoded business addresses or personal phone numbers.
 */
@Injectable()
export class PostExCourierAdapter implements CourierProviderAdapter {
  readonly provider = "postex" as const;
  readonly displayName = "PostEx";
  readonly capabilities = {
    booking: true,
    tracking: true,
    settlements: true,
    cities: true,
    webhooks: true,
  };

  private async postexFetch<T>(
    ctx: CourierContext,
    url: string,
    init: RequestInit = {},
    timeoutMs = 15000,
  ): Promise<T> {
    const token = ctx.credentials.apiToken;
    if (!token) {
      throw new Error("PostEx API token is not configured for this workspace.");
    }
    const response = await fetch(url, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        token,
        ...(init.headers || {}),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const result = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    const statusCode = Number(result?.statusCode || response.status);
    if (!response.ok || statusCode !== 200) {
      const msg =
        result?.statusMessage ||
        result?.message ||
        result?.error ||
        `PostEx HTTP ${response.status}`;
      throw new Error(`PostEx: ${String(msg)}`);
    }
    return result as T;
  }

  async bookShipment(
    ctx: CourierContext,
    req: CanonicalShipmentRequest,
  ): Promise<ShipmentBookingResult> {
    const invoicePayment =
      req.serviceType === "PREPAID"
        ? 0
        : Math.max(0, Math.round(fromMinorUnits(req.invoiceAmountMinor, req.currencyCode)));

    const payload: Record<string, unknown> = {
      orderRefNumber: req.orderNumber,
      invoicePayment,
      orderDetail: req.itemSummary.slice(0, 500),
      customerName: req.recipientName,
      customerPhone: req.recipientPhone,
      deliveryAddress: req.deliveryAddress,
      transactionNotes: (req.notes || "").slice(0, 500),
      cityName: req.destinationCity,
      invoiceDivision: 1,
      items: Math.max(1, req.itemCount),
      orderType: "Normal",
    };

    const pickupCode = req.pickupAddressCode || ctx.pickupAddressCode;
    const returnCode = req.returnAddressCode || pickupCode;
    if (pickupCode) payload.pickupAddressCode = pickupCode;
    if (returnCode) payload.returnAddressCode = returnCode;

    const result = await this.postexFetch<{
      dist?: { trackingNumber?: string; transactionStatus?: string };
    }>(
      ctx,
      POSTEX_URLS.createOrder,
      { method: "POST", body: JSON.stringify(payload) },
      20000,
    );

    const trackingNumber = String(result?.dist?.trackingNumber || "").trim();
    if (!trackingNumber) {
      throw new Error("PostEx did not return a tracking number.");
    }
    const rawStatus =
      result?.dist?.transactionStatus &&
      result.dist.transactionStatus.toLowerCase() !== "unbooked"
        ? result.dist.transactionStatus
        : "Booked";

    return {
      trackingNumber,
      rawStatus,
      normalizedStatus: normalizeCourierStatusText(rawStatus, true),
      trackingUrl: `https://postex.pk/tracking?cn=${encodeURIComponent(trackingNumber)}`,
      rawResponse: result as Record<string, unknown>,
    };
  }

  async trackShipment(
    ctx: CourierContext,
    trackingNumber: string,
  ): Promise<ShipmentTrackingResult> {
    const result = await this.postexFetch<{
      dist?: {
        transactionStatus?: string;
        orderStatus?: string;
        transactionStatusHistory?: Array<{ transactionStatusMessage?: string; updatedAt?: string }>;
      };
    }>(ctx, `${POSTEX_URLS.track}/${encodeURIComponent(trackingNumber)}`);

    const dist = result?.dist || {};
    const history = Array.isArray(dist.transactionStatusHistory)
      ? dist.transactionStatusHistory
      : [];
    const latestMsg = history.length
      ? String(history[history.length - 1]?.transactionStatusMessage || "")
      : "";
    const rawStatus = String(dist.transactionStatus || dist.orderStatus || latestMsg || "Booked");
    const normalizedStatus = normalizeCourierStatusText(`${rawStatus} ${latestMsg}`, true);

    return {
      trackingNumber,
      rawStatus,
      normalizedStatus,
      deliveredAt: normalizedStatus === "delivered" ? new Date().toISOString() : null,
      returnedAt: normalizedStatus === "returned" ? new Date().toISOString() : null,
      rawResponse: result as Record<string, unknown>,
    };
  }

  async fetchPaymentStatus(
    ctx: CourierContext,
    trackingNumber: string,
  ): Promise<CourierSettlementRecord> {
    const result = await this.postexFetch<{ dist?: Record<string, unknown> }>(
      ctx,
      `${POSTEX_URLS.paymentStatus}/${encodeURIComponent(trackingNumber)}`,
    );
    const dist = result?.dist || {};
    const settled = Boolean(dist.settle ?? dist.settled ?? dist.cprNumber1);
    return {
      trackingNumber,
      invoiceAmountMinor: toMinorUnits(Number(dist.invoicePayment || 0), "PKR"),
      feeMinor: toMinorUnits(Number(dist.transactionFee || dist.shippingCharges || 0), "PKR"),
      taxMinor: toMinorUnits(Number(dist.transactionTax || dist.gst || 0), "PKR"),
      reversalFeeMinor: toMinorUnits(Number(dist.reversalFee || 0), "PKR"),
      reversalTaxMinor: toMinorUnits(Number(dist.reversalTax || 0), "PKR"),
      settled,
      settlementDate: dist.settlementDate ? String(dist.settlementDate) : null,
      batchReference: dist.cprNumber1 ? String(dist.cprNumber1) : null,
      rawResponse: result as Record<string, unknown>,
    };
  }

  async listCities(ctx: CourierContext): Promise<string[]> {
    const result = await this.postexFetch<{
      dist?: Array<{ operationalCityName?: string; isDeliveryCity?: boolean | string }>;
    }>(ctx, POSTEX_URLS.cities);
    return [
      ...new Set(
        (result?.dist || [])
          .filter((c) => String(c.isDeliveryCity).toLowerCase() !== "false")
          .map((c) => String(c.operationalCityName || "").trim())
          .filter(Boolean),
      ),
    ].sort((a, b) => a.localeCompare(b));
  }

  async listPickupAddresses(ctx: CourierContext): Promise<CourierPickupAddress[]> {
    const result = await this.postexFetch<{ dist?: Array<Record<string, unknown>> }>(
      ctx,
      POSTEX_URLS.pickupAddresses,
    );
    return (result?.dist || [])
      .map((addr) => ({
        addressCode: String(addr.addressCode || addr.pickupAddressCode || "").trim(),
        cityName: String(addr.cityName || "").trim(),
        address: String(addr.address || "").trim(),
        contactName: String(addr.contactPersonName || addr.wareHouseManagerName || "").trim(),
        phone: String(addr.phone1 || addr.phone2 || "").trim(),
        addressType: String(addr.addressType || "").trim(),
        isDefault:
          String(addr.addressType || "").toLowerCase().includes("default") ||
          String(addr.addressCode || "") === String(ctx.pickupAddressCode || ""),
      }))
      .filter((a) => Boolean(a.addressCode));
  }
}
