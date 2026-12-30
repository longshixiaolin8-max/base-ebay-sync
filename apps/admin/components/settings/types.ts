export interface BillingStatus {
  plan: string;
  /** "trialing": card-free free trial until trialEndsAt; "trial_expired": that trial has
   *  ended and nothing but billing works until a subscription is started. */
  status: "trialing" | "trial_expired" | "pending_payment" | "active" | "past_due" | "canceled_grace" | "canceled";
  testMode: boolean;
  gracePeriodEndsAt: string | null;
  trialEndsAt: string | null;
}

export interface UsageStatus {
  products: { used: number; limit: number };
  aiGenerations: { used: number; limit: number; periodStart: string };
  /** Optional: older API deployments don't return these. */
  aiGenerationsToday?: { used: number; limit: number; periodStart: string };
  aiCost?: { usedJpy: number; budgetJpy: number; periodStart: string };
  monitoredSkus: { used: number; limit: number };
  ebaySyncs: { used: number; limit: number; periodStart: string };
  photoUploads?: { used: number; limit: number; periodStart: string };
  autoPublishToday?: { used: number; limit: number; periodStart: string };
  /** eBay's own free listings a month (eBay's fee, not this service's limit). */
  ebayListings?: { active: number; freePerMonth: number; insertionFeeUsdCents: number; planCanExceed: boolean };
}

export interface PaymentMethod {
  brand: string;
  last4: string;
  expMonth: number;
  expYear: number;
}

export interface Invoice {
  id: string;
  number: string | null;
  /** Stripe minor-unit amount. Kept separately from currency so JPY is never treated as cents. */
  amountMinorUnits: number;
  currency: string;
  /** @deprecated compatibility field for older clients; use amountMinorUnits + currency. */
  amountUsdCents: number;
  createdAt: string;
  status: string | null;
  hostedInvoiceUrl: string | null;
}

export interface BillingDetails {
  paymentMethod: PaymentMethod | null;
  invoices: Invoice[];
  subscription: {
    currentPeriodEnd: string | null;
    cancelAtPeriodEnd: boolean;
    priceAmount: number | null;
    priceCurrency: string | null;
    priceInterval: string | null;
    /** On the next charge. priceAmount null: there is one, but how much is not certain; until null: no end. */
    discount?: { priceAmount: number | null; until: string | null } | null;
    trialEnd: string | null;
  } | null;
  billingEmail: string | null;
}

export interface TenantInfo {
  id: string;
  name: string;
  address: string | null;
  timezone: string | null;
  language: string | null;
  contactEmail: string | null;
}

export interface NotificationPreferences {
  inventoryDiffAlert: boolean;
  aiDraftCompleted: boolean;
  billingNotice: boolean;
  oauthExpiryNotice: boolean;
  importantNotice: boolean;
}

export interface PricingDefaults {
  defaultShippingCostJpyDomestic: number | null;
  defaultShippingCostJpyIntl: number | null;
  defaultTargetMarginBasisPoints: number | null;
}

export interface ConnectionDetailLite {
  connected: boolean;
  externalAccountId: string | null;
  expiresAt: string | null;
  lastSyncedAt: string | null;
  state: "HEALTHY" | "DEGRADED" | "ISOLATED" | "RECOVERING" | "RECONCILING";
  reasons: string[];
}

export interface ConnectionsResponseLite {
  base: ConnectionDetailLite;
  ebay: ConnectionDetailLite;
  shopify: ConnectionDetailLite;
  /** Products on eBay now that are left without that site when it is disconnected. */
  onEbay?: { base: number; ebay: number };
}
