export type SaasPlanCode = "starter" | "growth" | "scale" | "enterprise";
export type BillingCycle = "monthly" | "yearly";
export type BillingPaymentMethod = "card" | "bank_transfer";

export interface SaasPlanLimits {
  maxStores: number;
  maxMembers: number;
  maxMonthlyOrders: number;
}

export interface SaasPlanDefinition {
  code: SaasPlanCode;
  name: string;
  tagline: string;
  recommended?: boolean;
  monthlyPriceUsdMinor: number; // cents
  yearlyPriceUsdMinor: number; // cents (billed annually)
  monthlyPricePkrMinor: number; // paisa
  yearlyPricePkrMinor: number; // paisa
  limits: SaasPlanLimits;
  features: string[];
  featureFlags: {
    manufacturingEnabled: boolean;
    codSettlementsEnabled: boolean;
    pixelEventsEnabled: boolean;
    pluginsEnabled: boolean;
  };
}

export const SAAS_PLANS: Record<SaasPlanCode, SaasPlanDefinition> = {
  starter: {
    code: "starter",
    name: "Starter",
    tagline: "For emerging D2C brands launching their first store and CRM.",
    monthlyPriceUsdMinor: 2900, // $29
    yearlyPriceUsdMinor: 29000, // $290 (~17% off)
    monthlyPricePkrMinor: 800000, // PKR 8,000
    yearlyPricePkrMinor: 8000000, // PKR 80,000
    limits: {
      maxStores: 2,
      maxMembers: 5,
      maxMonthlyOrders: 1500,
    },
    features: [
      "Up to 2 stores & 5 team seats",
      "1,500 monthly orders with COD verification queue",
      "Customer 360 CRM & order timeline",
      "Multi-currency cashbook & courier reconciliation",
      "Email & standard webhook notifications",
    ],
    featureFlags: {
      manufacturingEnabled: false,
      codSettlementsEnabled: true,
      pixelEventsEnabled: true,
      pluginsEnabled: true,
    },
  },
  growth: {
    code: "growth",
    name: "Growth",
    tagline: "For scaling multi-store brands automating fulfillment and BI.",
    recommended: true,
    monthlyPriceUsdMinor: 7900, // $79
    yearlyPriceUsdMinor: 79000, // $790 (~17% off)
    monthlyPricePkrMinor: 2200000, // PKR 22,000
    yearlyPricePkrMinor: 22000000, // PKR 220,000
    limits: {
      maxStores: 5,
      maxMembers: 20,
      maxMonthlyOrders: 10000,
    },
    features: [
      "Up to 5 stores & 20 team seats",
      "10,000 monthly orders across multiple warehouses",
      "11-report multi-currency Analytics & frozen-COGS P&L",
      "Store-scoped RBAC & custom role permissions",
      "Full Returns/RMA workflows & Shipping Hub",
    ],
    featureFlags: {
      manufacturingEnabled: false,
      codSettlementsEnabled: true,
      pixelEventsEnabled: true,
      pluginsEnabled: true,
    },
  },
  scale: {
    code: "scale",
    name: "Scale",
    tagline: "For high-volume retail groups, manufacturing & custom integrations.",
    monthlyPriceUsdMinor: 19900, // $199
    yearlyPriceUsdMinor: 199000, // $1,990 (~17% off)
    monthlyPricePkrMinor: 5500000, // PKR 55,000
    yearlyPricePkrMinor: 55000000, // PKR 550,000
    limits: {
      maxStores: 25,
      maxMembers: 100,
      maxMonthlyOrders: 100000,
    },
    features: [
      "Up to 25 stores & 100 team seats",
      "100,000 monthly orders with priority queues",
      "Manufacturing, raw materials & margin calculator",
      "Scoped headless storefront API keys & custom webhooks",
      "Dedicated onboarding & priority SLA support",
    ],
    featureFlags: {
      manufacturingEnabled: true,
      codSettlementsEnabled: true,
      pixelEventsEnabled: true,
      pluginsEnabled: true,
    },
  },
  enterprise: {
    code: "enterprise",
    name: "Enterprise",
    tagline: "Custom limits, dedicated SLAs, and multi-entity governance.",
    monthlyPriceUsdMinor: 49900, // $499
    yearlyPriceUsdMinor: 499000, // $4,990
    monthlyPricePkrMinor: 14000000, // PKR 140,000
    yearlyPricePkrMinor: 140000000, // PKR 1,400,000
    limits: {
      maxStores: 999,
      maxMembers: 999,
      maxMonthlyOrders: 1000000,
    },
    features: [
      "Unlimited stores, warehouses & team seats",
      "Up to 1,000,000 monthly orders",
      "All modules unlocked including manufacturing & BI",
      "Custom invoicing & dedicated account engineering",
    ],
    featureFlags: {
      manufacturingEnabled: true,
      codSettlementsEnabled: true,
      pixelEventsEnabled: true,
      pluginsEnabled: true,
    },
  },
};

export const SAAS_PLAN_LIST: SaasPlanDefinition[] = [
  SAAS_PLANS.starter,
  SAAS_PLANS.growth,
  SAAS_PLANS.scale,
  SAAS_PLANS.enterprise,
];

export function isValidSaasPlanCode(code: string): code is SaasPlanCode {
  return Object.prototype.hasOwnProperty.call(SAAS_PLANS, String(code || "").toLowerCase());
}

export function getSaasPlan(code?: string | null): SaasPlanDefinition {
  const normalized = String(code || "starter").trim().toLowerCase();
  if (isValidSaasPlanCode(normalized)) {
    return SAAS_PLANS[normalized];
  }
  return SAAS_PLANS.starter;
}

export function getPlanPriceMinor(
  planCode: string,
  cycle: BillingCycle = "monthly",
  currencyCode = "USD",
): { currencyCode: "USD" | "PKR"; amountMinor: number } {
  const plan = getSaasPlan(planCode);
  const curr = String(currencyCode || "USD").trim().toUpperCase();
  if (curr === "PKR") {
    return {
      currencyCode: "PKR",
      amountMinor: cycle === "yearly" ? plan.yearlyPricePkrMinor : plan.monthlyPricePkrMinor,
    };
  }
  return {
    currencyCode: "USD",
    amountMinor: cycle === "yearly" ? plan.yearlyPriceUsdMinor : plan.monthlyPriceUsdMinor,
  };
}

export function computeNextPeriodEnd(fromDate: Date, cycle: BillingCycle = "monthly"): Date {
  const base = new Date(fromDate.getTime());
  const days = cycle === "yearly" ? 365 : 30;
  base.setUTCDate(base.getUTCDate() + days);
  return base;
}

export type QuotaMetricStatus = "ok" | "warning" | "grace_overage" | "blocked";

export interface QuotaMetricEvaluation {
  used: number;
  limit: number;
  remaining: number;
  percentUsed: number;
  status: QuotaMetricStatus;
  message: string | null;
}

export function evaluateQuotaMetric(
  label: string,
  used: number,
  limit: number,
  options: { softOverage?: boolean } = {},
): QuotaMetricEvaluation {
  const safeUsed = Math.max(0, Math.floor(Number(used || 0)));
  const safeLimit = Math.max(1, Math.floor(Number(limit || 1)));
  const percentUsed = Math.min(999, Math.round((safeUsed / safeLimit) * 100));
  const remaining = Math.max(0, safeLimit - safeUsed);

  if (safeUsed >= safeLimit) {
    if (options.softOverage) {
      return {
        used: safeUsed,
        limit: safeLimit,
        remaining: 0,
        percentUsed,
        status: "grace_overage",
        message: `${label} usage (${safeUsed.toLocaleString()} / ${safeLimit.toLocaleString()}) has exceeded your plan quota. Orders continue seamlessly during grace period — please upgrade soon.`,
      };
    }
    return {
      used: safeUsed,
      limit: safeLimit,
      remaining: 0,
      percentUsed,
      status: "blocked",
      message: `${label} limit reached (${safeUsed.toLocaleString()} / ${safeLimit.toLocaleString()}). Upgrade your plan to add more.`,
    };
  }

  if (percentUsed >= 80) {
    return {
      used: safeUsed,
      limit: safeLimit,
      remaining,
      percentUsed,
      status: "warning",
      message: `${label} is at ${percentUsed}% of your plan limit (${remaining.toLocaleString()} remaining).`,
    };
  }

  return {
    used: safeUsed,
    limit: safeLimit,
    remaining,
    percentUsed,
    status: "ok",
    message: null,
  };
}

export function generateInvoiceNumber(now = new Date()): string {
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  const suffix = `${Date.now().toString(36).slice(-4)}${Math.floor(1000 + Math.random() * 9000)}`.toUpperCase();
  return `INV-${year}${month}-${suffix}`;
}
