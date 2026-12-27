import type { ConditionCheck } from "@/lib/ai-draft-copy";

export interface DraftListItem {
  id: string;
  productId: string;
  title: string;
  sku: string;
  images: string[];
  categoryLabel: string | null;
  confidenceScore: number;
  needsHumanReview: boolean;
  sourceMismatch: boolean;
  /** V14.4: "rules" = written by the rule engine without AI. */
  generationSource?: "rules" | "translation" | "ai";
  createdAt: string;
  /** Approved for this time to come. */
  publishAt?: string | null;
}

/** An approval that waits for its time. "changed": the content is no longer what was approved. */
export interface ScheduledPublish {
  at: string;
  changed: boolean;
}

export interface DraftsKpi {
  reviewPending: number;
  needsFix: number;
  publishedToday: number;
  avgConfidence: number;
}

export interface ProductDetailRow {
  id: string;
  sku: string;
  title: string;
  descriptionJa: string;
  brand: string | null;
  material: string | null;
  sizeLabel: string | null;
  priceJpy: number;
  images: string[];
  status: string;
  costJpy: number | null;
  sourceChannel: string;
  contentHash: string;
}

export interface ChannelListingRow {
  channel: string;
  status: string;
  externalId: string | null;
  lastSyncedAt: string | null;
}

export interface AiListingDraftRow {
  id: string;
  titleEn: string;
  descriptionHtmlEn: string;
  categoryCandidates: Array<{ ebayCategoryId: string; label: string }>;
  itemSpecifics: Record<string, string | null>;
  seoKeywords: string[];
  /** Cents, despite the name -- see services/lambdas/admin-api's own comment on this same
   *  pre-existing column. Divide by 100 for display. */
  suggestedPriceUsd: number | null;
  /** "merchant" once the seller saved a price; otherwise the price is the AI's rough guess. */
  priceSetBy?: string | null;
  condition: string;
  confidenceFlags: Record<string, string>;
  needsHumanReview: boolean;
  reviewNotes: string[];
  internalNotes: string | null;
  sourceContentHash: string;
  /** BASE yen price the draft was written from; null for drafts older than this field. */
  sourcePriceJpy: number | null;
  /** Server-computed (draftFreshness): "price_changed" is repriced automatically, only
   *  "stale" needs a regenerated draft. */
  freshness: "current" | "price_changed" | "stale";
  createdAt: string;
}

export interface InventoryBreakdown {
  onHand: number;
  reserved: number;
  available: number;
  safetyBuffer: number;
  sellableByChannel: Record<string, number>;
}

export interface PreflightCheck {
  categoryId: string | null;
  missingAspects: string[];
  /** Null without a category; missing from an answer of the version before this one. */
  condition?: ConditionCheck | null;
}
