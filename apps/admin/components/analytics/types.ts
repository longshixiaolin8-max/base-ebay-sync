import type { ProfitParts } from "@/lib/analytics-view";

export interface KpiFigure {
  value: number | null;
  deltaPct: number | null;
}

export interface AnalyticsKpi {
  monthlyRevenueJpy: KpiFigure;
  monthlyProfitJpy: KpiFigure;
  ebayListingConversionRate: KpiFigure;
  turnoverRate: KpiFigure;
  syncSuccessRate: KpiFigure;
  aiDraftApprovalRate: KpiFigure;
}

export interface TrendPoint {
  period: string;
  totalRevenueJpy: number;
  baseRevenueJpy: number;
  ebayRevenueJpy: number;
}

export interface ChannelByMonth {
  month: string;
  baseRevenueJpy: number;
  ebayRevenueJpy: number;
}

export interface CategoryRevenue {
  category: string;
  revenueJpy: number;
}

export interface TurnoverHeatmapData {
  weeks: string[];
  categories: string[];
  cells: number[][];
}

export interface Funnel {
  generated: number;
  published: number;
  ordered: number;
}

export interface Insight {
  tone: "info" | "warn" | "ok";
  message: string;
}

export interface AnalyticsSummary {
  days: number;
  granularity: "daily" | "weekly" | "monthly";
  kpi: AnalyticsKpi;
  trend: TrendPoint[];
  channelByMonth: ChannelByMonth[];
  profitWaterfall: ProfitParts;
  costMissingOrders: { month: number; range: number };
  /** Sales in the period without any fee entered. */
  feesMissingOrders: number;
  categoryRevenue: CategoryRevenue[];
  turnoverHeatmap: TurnoverHeatmapData;
  funnel: Funnel;
  insights: Insight[];
}

export interface RankedProduct {
  productId: string;
  title: string | null;
  sku: string | null;
  images: string[];
  revenueJpy: number;
  profitJpy: number;
  orderCount: number;
  costMissingOrders: number;
  turnoverRate: number | null;
}
