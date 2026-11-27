export interface RoutingRuleConditions {
  cities?: string[];
  paymentMethod?: "cod" | "prepaid" | "any";
  minCodMinor?: number | null;
  maxCodMinor?: number | null;
  minItems?: number | null;
  maxItems?: number | null;
}

export interface RoutingRuleRecord {
  id: string;
  name: string;
  priority: number;
  isActive: boolean;
  targetCourierAccountId: string;
  conditions: RoutingRuleConditions;
}

export interface ActiveCourierCandidate {
  id: string;
  code: string;
  name: string;
  provider: string;
  status: string;
  isDefault: boolean;
  settings?: Record<string, unknown>;
}

export interface OrderRoutingContext {
  city: string;
  paymentMethod: string;
  codAmountMinor: number;
  itemCount: number;
}

export interface RoutingRecommendation {
  recommendedCourier: ActiveCourierCandidate | null;
  matchedRule: { id: string; name: string; priority: number } | null;
  reason: string;
}

function normalizeCity(city: string): string {
  return String(city || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function normalizePaymentMode(method: string): "cod" | "prepaid" {
  const clean = String(method || "cod")
    .trim()
    .toLowerCase();
  if (clean === "cod" || clean === "cash_on_delivery" || clean === "cash") {
    return "cod";
  }
  return "prepaid";
}

/**
 * Pure deterministic matcher for a single smart courier routing rule.
 */
export function evaluateCourierRoutingRule(
  rule: RoutingRuleRecord,
  order: OrderRoutingContext,
): boolean {
  if (!rule.isActive) return false;
  const c = rule.conditions || {};

  // 1. City match (if specified)
  if (Array.isArray(c.cities) && c.cities.length > 0) {
    const orderCity = normalizeCity(order.city);
    if (!orderCity) return false;
    const allowedCities = c.cities.map(normalizeCity).filter(Boolean);
    if (allowedCities.length > 0 && !allowedCities.includes(orderCity)) {
      return false;
    }
  }

  // 2. Payment method match
  if (c.paymentMethod && c.paymentMethod !== "any") {
    if (normalizePaymentMode(order.paymentMethod) !== c.paymentMethod) {
      return false;
    }
  }

  // 3. COD value bounds (minor units)
  if (typeof c.minCodMinor === "number" && Number.isFinite(c.minCodMinor)) {
    if (order.codAmountMinor < c.minCodMinor) return false;
  }
  if (typeof c.maxCodMinor === "number" && Number.isFinite(c.maxCodMinor)) {
    if (order.codAmountMinor > c.maxCodMinor) return false;
  }

  // 4. Item count bounds
  if (typeof c.minItems === "number" && Number.isFinite(c.minItems)) {
    if (order.itemCount < c.minItems) return false;
  }
  if (typeof c.maxItems === "number" && Number.isFinite(c.maxItems)) {
    if (order.itemCount > c.maxItems) return false;
  }

  return true;
}

/**
 * Evaluates active smart courier routing rules sorted by ascending `priority` (lower = higher precedence),
 * falling back to city-covered active carriers, default carrier, or first active carrier.
 */
export function selectBestCourierForOrder(
  rules: RoutingRuleRecord[],
  accounts: ActiveCourierCandidate[],
  order: OrderRoutingContext,
): RoutingRecommendation {
  const activeAccounts = accounts.filter((a) => a.status === "active");
  if (activeAccounts.length === 0) {
    return {
      recommendedCourier: null,
      matchedRule: null,
      reason: "No active courier accounts are configured in this workspace.",
    };
  }

  const accountById = new Map(activeAccounts.map((a) => [a.id, a]));
  const sortedRules = [...rules]
    .filter((r) => r.isActive && accountById.has(r.targetCourierAccountId))
    .sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));

  for (const rule of sortedRules) {
    if (evaluateCourierRoutingRule(rule, order)) {
      const target = accountById.get(rule.targetCourierAccountId)!;
      return {
        recommendedCourier: target,
        matchedRule: { id: rule.id, name: rule.name, priority: rule.priority },
        reason: `Matched priority #${rule.priority} routing rule "${rule.name}" -> ${target.name}.`,
      };
    }
  }

  // Fallback 1: carrier settings coveredCities match
  const orderCity = normalizeCity(order.city);
  if (orderCity) {
    const cityMatch = activeAccounts.find((acc) => {
      const covered = Array.isArray(acc.settings?.coveredCities)
        ? (acc.settings?.coveredCities as string[])
        : [];
      return covered.map(normalizeCity).includes(orderCity);
    });
    if (cityMatch) {
      return {
        recommendedCourier: cityMatch,
        matchedRule: null,
        reason: `No custom rule matched; selected ${cityMatch.name} based on destination city coverage (${order.city}).`,
      };
    }
  }

  // Fallback 2: workspace default carrier
  const defaultCarrier = activeAccounts.find((a) => a.isDefault) || activeAccounts[0];
  return {
    recommendedCourier: defaultCarrier,
    matchedRule: null,
    reason: defaultCarrier.isDefault
      ? `No custom rule matched; routed to workspace default carrier (${defaultCarrier.name}).`
      : `No custom rule matched; routed to active carrier (${defaultCarrier.name}).`,
  };
}
