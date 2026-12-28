import type { OrderStatus } from "@ai-ec/core";

export interface OrderProduct {
  id: string;
  sku: string;
  title: string;
  images: string[];
  /** The product's cost now; the order's own is OrderRow.costJpy. */
  costJpy: number | null;
}

/** More of the product was sold than there is: how many are missing, and every order waiting for one (this one too). */
export interface OrderShortage {
  missing: number;
  waiting: Array<{ id: string; channel: string; externalOrderId: string; quantity: number }>;
}

export interface OrderProfit {
  finalized: boolean;
  revenueUsdCents: number;
  costUsdCents: number;
  netProfitUsdCents: number;
  profitMarginBasisPoints: number | null;
  /** Nobody entered what the item cost: netProfitUsdCents is before paying for it. */
  costMissing: boolean;
  /** Nobody knows what it sold for: no profit, and no loss either. Absent from an older API. */
  priceMissing?: boolean;
}

export type DdpComplianceStatus = "required" | "not_required" | "unknown";

export interface OrderDdp {
  status: DdpComplianceStatus;
  reasonJa: string;
}

export interface OrderRow {
  id: string;
  productId: string;
  channel: string;
  externalOrderId: string;
  quantity: number;
  status: OrderStatus;
  costJpy: number | null;
  salePriceJpy: number | null;
  salePriceUsdCents: number | null;
  ebayFeeUsdCents: number | null;
  paymentFeeUsdCents: number | null;
  shippingCostJpy: number | null;
  adSpendUsdCents: number | null;
  fxCostUsdCents: number | null;
  returnAmountUsdCents: number | null;
  ebayLineItemId: string | null;
  buyerEmail: string | null;
  buyerName: string | null;
  trackingNumber: string | null;
  shippingCarrierCode: string | null;
  ebayTrackingSyncedAt: string | null;
  shipToCountryCode: string | null;
  ddpConfirmedAt: string | null;
  ddp: OrderDdp;
  finalizedNetProfitUsdCents: number | null;
  profitFinalizedAt: string | null;
  placedAt: string;
  paidAt: string | null;
  allocatedAt: string | null;
  shippedAt: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
  returnRequestedAt: string | null;
  returnedAt: string | null;
  refundedAt: string | null;
  product: OrderProduct | null;
  profit: OrderProfit;
  shortage: OrderShortage | null;
  belowAverageMargin: boolean;
}

export interface KpiFigure {
  value: number;
  deltaPct: number | null;
}

export interface OrdersKpi {
  orderCount: KpiFigure;
  revenueJpy: KpiFigure;
  ebayRevenueJpy: KpiFigure;
  netProfitJpy: KpiFigure;
  returnCount: { value: number; deltaAbs: number };
  profitMarginPct: { value: number | null; deltaPct: number | null };
}

export interface TrendPoint {
  date: string;
  baseRevenueJpy: number;
  ebayRevenueJpy: number;
  orderCount: number;
}

export interface ChannelBreakdown {
  revenueJpy: number;
  costJpy: number;
  feesJpy: number;
  shippingJpy: number;
  profitJpy: number;
}

export interface OrdersSummary {
  days: number;
  /** The first and last day of the charts, as 2026-12-27. */
  from: string;
  to: string;
  /** The days chosen were too many for the charts: they show the last of them. */
  shortened: boolean;
  kpi: OrdersKpi;
  trend: TrendPoint[];
  channelBreakdown: { base: ChannelBreakdown; ebay: ChannelBreakdown };
  costMissingOrders: { last24h: number; range: number };
}
