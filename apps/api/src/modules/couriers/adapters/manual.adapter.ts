import { Injectable } from "@nestjs/common";
import {
  CanonicalShipmentRequest,
  CourierContext,
  CourierProviderAdapter,
  ShipmentBookingResult,
  ShipmentTrackingResult,
} from "@commerce-os/shared";

@Injectable()
export class ManualCourierAdapter implements CourierProviderAdapter {
  readonly provider = "manual" as const;
  readonly displayName = "Manual / In-House Rider";
  readonly capabilities = {
    booking: true,
    tracking: false,
    settlements: false,
    cities: false,
    webhooks: false,
  };

  async bookShipment(
    _ctx: CourierContext,
    req: CanonicalShipmentRequest,
  ): Promise<ShipmentBookingResult> {
    const trackingNumber = `MAN-${req.orderNumber.replace(/[^A-Z0-9]/gi, "").slice(-8)}-${Date.now().toString().slice(-4)}`;
    return {
      trackingNumber,
      rawStatus: "Manual Delivery",
      normalizedStatus: "manual_delivery",
      rawResponse: { manual: true, orderNumber: req.orderNumber },
    };
  }

  async trackShipment(
    _ctx: CourierContext,
    trackingNumber: string,
  ): Promise<ShipmentTrackingResult> {
    return {
      trackingNumber,
      rawStatus: "Manual Delivery",
      normalizedStatus: "manual_delivery",
      rawResponse: { manual: true },
    };
  }
}
