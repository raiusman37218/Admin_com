export interface OnboardingCounters {
  productsCount: number;
  couriersCount: number;
  messagingReady: boolean;
  brandingConfigured: boolean;
  loyaltyConfigured: boolean;
  ordersCount: number;
  storeSlug: string;
}

export interface OnboardingChecklistItem {
  id: string;
  title: string;
  description: string;
  completed: boolean;
  targetSection: string;
  externalPath?: string;
}

export interface OnboardingProgressSummary {
  completedCount: number;
  totalCount: number;
  percentComplete: number;
  isComplete: boolean;
  storefrontPath: string;
  returnsPortalPath: string;
  trackingPortalPath: string;
  steps: OnboardingChecklistItem[];
}

export function computeOnboardingProgress(c: OnboardingCounters): OnboardingProgressSummary {
  const storefrontPath = c.storeSlug ? `/store/${c.storeSlug}` : "";
  const steps: OnboardingChecklistItem[] = [
    {
      id: "first_product",
      title: "Add your first product",
      description: "Publish an item with SKU, pricing, and stock so customers can buy.",
      completed: c.productsCount > 0,
      targetSection: "Products",
    },
    {
      id: "brand_identity",
      title: "Customize white-label branding",
      description: "Set your brand accent color, logo, tagline, or custom domain.",
      completed: Boolean(c.brandingConfigured),
      targetSection: "Settings",
    },
    {
      id: "connect_courier",
      title: "Connect a courier carrier",
      description: "Enable PostEx, TCS, Leopards, Trax, or an in-house dispatch rider.",
      completed: c.couriersCount > 0,
      targetSection: "Shipping Hub",
    },
    {
      id: "messaging_automation",
      title: "Activate WhatsApp / SMS automation",
      description: "Automate COD confirmation replies and delivery status updates.",
      completed: Boolean(c.messagingReady),
      targetSection: "Customers",
    },
    {
      id: "loyalty_returns",
      title: "Configure loyalty & return policy",
      description: "Enable store credit wallets, loyalty points, and self-service returns.",
      completed: Boolean(c.loyaltyConfigured),
      targetSection: "Customers",
    },
    {
      id: "first_order",
      title: "Receive your first order",
      description: "Share your hosted storefront or 1-click checkout link to take live orders.",
      completed: c.ordersCount > 0,
      targetSection: "Orders",
      ...(storefrontPath ? { externalPath: storefrontPath } : {}),
    },
  ];

  const completedCount = steps.filter((s) => s.completed).length;
  const totalCount = steps.length;
  const percentComplete = Math.round((completedCount / totalCount) * 100);

  return {
    completedCount,
    totalCount,
    percentComplete,
    isComplete: completedCount === totalCount,
    storefrontPath,
    returnsPortalPath: "/returns",
    trackingPortalPath: "/track",
    steps,
  };
}
