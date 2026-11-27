import { createHash } from "node:crypto";

export interface LoyaltyProgramConfig {
  enabled: boolean;
  pointsPerUnit: number;
  spendUnitMinor: number;
  pointValueMinor: number;
  minRedeemPoints: number;
  returnWindowDays: number;
  allowSelfServiceReturns: boolean;
}

export const DEFAULT_LOYALTY_PROGRAM: LoyaltyProgramConfig = {
  enabled: true,
  pointsPerUnit: 1,
  spendUnitMinor: 10000, // 100.00 major units -> 1 point
  pointValueMinor: 100, // 1 point = 1.00 major unit
  minRedeemPoints: 50,
  returnWindowDays: 14,
  allowSelfServiceReturns: true,
};

/**
 * Computes loyalty points earned for an order subtotal/total in minor units.
 */
export function computeEarnedLoyaltyPoints(
  orderTotalMinor: number,
  program: Pick<LoyaltyProgramConfig, "enabled" | "pointsPerUnit" | "spendUnitMinor">,
): number {
  if (!program.enabled) return 0;
  const total = Math.max(0, Math.floor(Number(orderTotalMinor || 0)));
  const unit = Math.max(1, Math.floor(Number(program.spendUnitMinor || 10000)));
  const perUnit = Math.max(0, Math.floor(Number(program.pointsPerUnit || 0)));
  if (total < unit || perUnit === 0) return 0;
  return Math.floor(total / unit) * perUnit;
}

/**
 * Validates and computes store credit minor units produced by redeeming loyalty points.
 */
export function computePointsRedemptionValueMinor(
  pointsToRedeem: number,
  availablePoints: number,
  program: Pick<LoyaltyProgramConfig, "enabled" | "pointValueMinor" | "minRedeemPoints">,
): { valid: true; creditMinor: number; remainingPoints: number } | { valid: false; reason: string } {
  if (!program.enabled) {
    return { valid: false, reason: "Loyalty points program is currently disabled." };
  }
  const reqPts = Math.floor(Number(pointsToRedeem || 0));
  const avail = Math.max(0, Math.floor(Number(availablePoints || 0)));
  const minPts = Math.max(1, Math.floor(Number(program.minRedeemPoints || 1)));

  if (!Number.isFinite(reqPts) || reqPts <= 0) {
    return { valid: false, reason: "Points to redeem must be a positive integer." };
  }
  if (reqPts < minPts) {
    return {
      valid: false,
      reason: `Minimum ${minPts} points are required to redeem into store credit.`,
    };
  }
  if (reqPts > avail) {
    return {
      valid: false,
      reason: `Insufficient loyalty points. Available: ${avail}, requested: ${reqPts}.`,
    };
  }

  const pointVal = Math.max(1, Math.floor(Number(program.pointValueMinor || 100)));
  return {
    valid: true,
    creditMinor: reqPts * pointVal,
    remainingPoints: avail - reqPts,
  };
}

/**
 * Matches a customer-supplied phone or email against order contact info without leaking raw values.
 */
export function verifyOrderContactOwnership(
  suppliedContact: string,
  orderContact: { phone?: string | null; email?: string | null },
): boolean {
  const raw = String(suppliedContact || "").trim();
  if (!raw) return false;

  // Email comparison (case-insensitive exact match)
  if (raw.includes("@")) {
    const targetEmail = String(orderContact.email || "").trim().toLowerCase();
    return Boolean(targetEmail) && raw.toLowerCase() === targetEmail;
  }

  // Phone comparison (compare normalized trailing 7+ digits to handle +92 / 03xx formatting)
  const suppliedDigits = raw.replace(/\D/g, "");
  const targetDigits = String(orderContact.phone || "").replace(/\D/g, "");
  if (suppliedDigits.length < 7 || targetDigits.length < 7) {
    return false;
  }
  const compareLen = Math.min(10, suppliedDigits.length, targetDigits.length);
  return suppliedDigits.slice(-compareLen) === targetDigits.slice(-compareLen);
}

/**
 * Evaluates whether an order is eligible for a self-service RMA return/exchange request.
 */
export function evaluateReturnEligibility(
  order: {
    orderStatus: string;
    deliveredAt?: Date | string | null;
    placedAt?: Date | string | null;
    createdAt?: Date | string | null;
  },
  returnWindowDays = 14,
  now = new Date(),
): { eligible: boolean; reason: string; daysRemaining: number } {
  const status = String(order.orderStatus || "").toLowerCase();
  if (["draft", "cancelled", "returned"].includes(status)) {
    return {
      eligible: false,
      reason: `Orders with status "${order.orderStatus}" are not eligible for return or exchange.`,
      daysRemaining: 0,
    };
  }

  const windowDays = Math.max(1, Math.floor(Number(returnWindowDays || 14)));
  const anchorRaw = order.deliveredAt || order.placedAt || order.createdAt;
  const anchorDate = anchorRaw ? new Date(anchorRaw) : now;
  const elapsedMs = Math.max(0, now.getTime() - anchorDate.getTime());
  const elapsedDays = Math.floor(elapsedMs / (24 * 60 * 60 * 1000));
  const daysRemaining = Math.max(0, windowDays - elapsedDays);

  if (elapsedDays > windowDays) {
    return {
      eligible: false,
      reason: `This order is outside the ${windowDays}-day return window (${elapsedDays} days since delivery/order).`,
      daysRemaining: 0,
    };
  }

  return {
    eligible: true,
    reason: `Eligible for return or exchange (${daysRemaining} day(s) remaining in ${windowDays}-day window).`,
    daysRemaining,
  };
}

/**
 * Deterministic DNS TXT verification record value for white-label custom domains.
 */
export function generateDomainVerificationToken(storeId: string, customDomain: string): string {
  const cleanDomain = String(customDomain || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "");
  if (!cleanDomain) return "";
  const hash = createHash("sha256")
    .update(`commerceos-domain-verify:${storeId}:${cleanDomain}`)
    .digest("hex")
    .slice(0, 24);
  return `commerceos-verify=${hash}`;
}
