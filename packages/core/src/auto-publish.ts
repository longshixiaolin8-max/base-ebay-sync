import { z } from "zod";
import type { AIConfidenceFlags } from "./ai.js";

/**
 * Auto-publish gate (V14 §3 "完全自動出品", V12 §9): decides whether an AI draft may go to
 * eBay without a person clicking approve.
 *
 * Before this existed, automation was structurally 0%: the guardrail never lets
 * authenticity be "confirmed", so needsHumanReview was true on every draft and every
 * listing waited for a click. needsHumanReview stays as it is -- it is the right answer to
 * "is every fact verified?" -- but it is the wrong question for auto-publishing. The
 * question here is narrower: "does this draft assert anything nobody stated, and is it
 * inside the conditions the merchant approved in advance?"
 *
 * A draft is published automatically only when ALL hold:
 *  - the merchant turned auto-publish on and acknowledged eBay listing fees;
 *  - the price is inside the merchant's range;
 *  - the item condition was stated in the source (condition flag "confirmed");
 *  - every brand / material / size value the draft would send was stated in the source --
 *    a value the AI inferred ("uncertain"/"unknown" flag with a non-null value) holds it;
 *  - the item is unbranded, or the merchant allowed seller-stated brands and the brand came
 *    from the merchant (counterfeit / VeRO risk is the merchant's to accept, not the AI's);
 *  - the English text makes no authenticity claim the platform can't back;
 *  - nothing matches the restricted-item keyword list;
 *  - the daily auto-publish cap has room (checked by the caller with an atomic counter).
 *
 * Everything else is held for review with machine-readable reasons, so the merchant sees
 * exactly why. The publish worker still runs its own checks afterwards (content
 * consistency, price anomaly, eBay required aspects, sync confidence); this gate only
 * replaces the human click, never those.
 */

export const AutoPublishPolicy = z
  .object({
    enabled: z.boolean(),
    /** The merchant confirmed they understand eBay may charge insertion/final value fees. */
    acknowledgedListingFees: z.boolean(),
    minPriceJpy: z.number().int().nonnegative().nullable(),
    maxPriceJpy: z.number().int().positive().nullable(),
    /** Auto-published listings per JST day. Bounded so a bad import can't flood eBay. */
    maxPerDay: z.number().int().min(1).max(10_000),
    /** Publish items whose brand the merchant stated in BASE (merchant vouches for it). */
    allowSellerStatedBrands: z.boolean(),
    /** Fill required eBay item specifics the BASE text does not name with the closest
     *  listed value (or the list's "none" value), by rules only. Off = leave them for the
     *  merchant. Absent in policies saved before this option = off. */
    estimateRequiredAspects: z.boolean().optional(),
  })
  .refine((p) => p.minPriceJpy === null || p.maxPriceJpy === null || p.minPriceJpy <= p.maxPriceJpy, {
    message: "minPriceJpy must not exceed maxPriceJpy",
  })
  .refine((p) => !p.enabled || p.acknowledgedListingFees, { message: "enabling requires acknowledging listing fees" });
export type AutoPublishPolicy = z.infer<typeof AutoPublishPolicy>;

/** Off until the merchant opts in: nothing is ever published without prior approval. */
export const DEFAULT_AUTO_PUBLISH_POLICY: AutoPublishPolicy = {
  enabled: false,
  acknowledgedListingFees: false,
  minPriceJpy: null,
  maxPriceJpy: null,
  maxPerDay: 50,
  allowSellerStatedBrands: false,
  estimateRequiredAspects: false,
};

export type AutoPublishHoldReason =
  | "policy_disabled"
  | "fees_not_acknowledged"
  | "price_below_min"
  | "price_above_max"
  | "condition_not_stated"
  | "unverified_brand"
  | "unverified_material"
  | "unverified_size"
  | "branded_item"
  | "authenticity_claim"
  | "restricted_keyword"
  | "no_category"
  | "other_product_in_description"
  | "confirm_first"
  | "category_from_shop";

export interface AutoPublishInput {
  product: { priceJpy: number; title: string; descriptionJa: string; brand: string | null };
  draft: {
    titleEn: string;
    descriptionHtmlEn: string;
    confidenceFlags: AIConfidenceFlags;
    itemSpecifics: Record<string, string | null>;
    categoryCandidates: Array<{ ebayCategoryId: string }>;
  };
  /** describesAnotherProduct (title-mismatch.ts). */
  anotherProduct?: boolean;
  /** The seller was told to look at this product before it is listed (sellerMustConfirm in @ai-ec/db). */
  confirmFirst?: boolean;
  /** The kind of item was read from the shop's category on BASE (shop-category.ts). */
  categoryFromShop?: boolean;
}

export type AutoPublishDecision = { publish: true } | { publish: false; reasons: AutoPublishHoldReason[]; matchedKeywords: string[] };

/**
 * Words that put an item in eBay's prohibited or restricted territory (or claim what we
 * can't verify). An initial, deliberately conservative list -- a match only HOLDS the
 * item for a person, it never blocks the merchant from publishing it manually. eBay's own
 * policies are authoritative; this list is not a statement of them.
 */
export const RESTRICTED_KEYWORDS: readonly string[] = [
  // ivory, tortoiseshell, coral and other wildlife products
  "象牙", "ivory", "べっ甲", "鼈甲", "tortoiseshell", "珊瑚", "coral", "剥製", "taxidermy",
  // weapons
  "日本刀", "真剣", "katana", "sword", "刀剣", "銃", "gun", "firearm", "ammunition", "弾薬",
  // drugs, medicine, cosmetics needing approval, alcohol, tobacco
  "医薬品", "medicine", "drug", "処方", "prescription", "サプリ", "supplement", "お酒", "日本酒", "sake", "whisky", "ウイスキー", "焼酎", "alcohol", "タバコ", "煙草", "tobacco", "cigarette",
  // counterfeits
  "レプリカ", "replica", "コピー品", "スーパーコピー", "偽物", "fake", "counterfeit", "ノーブランド品ではありません",
  // hazardous / regulated
  "リチウム電池", "lithium battery", "スプレー缶", "aerosol",
];

/** English claims of authenticity the platform cannot back (V12 §9). */
const AUTHENTICITY_CLAIMS = [/\bauthentic\b/i, /\bgenuine\b/i, /\b100%\s*(real|original)\b/i, /\bcertified\b/i, /\bguaranteed original\b/i];

const FACT_FIELDS = [
  { flag: "brand", specifics: "Brand", reason: "unverified_brand" },
  { flag: "material", specifics: "Material", reason: "unverified_material" },
  { flag: "size", specifics: "Size", reason: "unverified_size" },
] as const;

function present(v: string | null | undefined): boolean {
  return typeof v === "string" && v.trim() !== "" && v.trim().toLowerCase() !== "unbranded";
}

function stripHtml(html: string): string {
  return html.replace(/<[^>]*>/g, " ");
}

export function evaluateAutoPublish(policy: AutoPublishPolicy, input: AutoPublishInput): AutoPublishDecision {
  const reasons = new Set<AutoPublishHoldReason>();
  const { product, draft } = input;

  if (!policy.enabled) reasons.add("policy_disabled");
  if (!policy.acknowledgedListingFees) reasons.add("fees_not_acknowledged");
  if (policy.minPriceJpy !== null && product.priceJpy < policy.minPriceJpy) reasons.add("price_below_min");
  if (policy.maxPriceJpy !== null && product.priceJpy > policy.maxPriceJpy) reasons.add("price_above_max");
  if (draft.confidenceFlags.condition !== "confirmed") reasons.add("condition_not_stated");
  if (draft.categoryCandidates.length === 0) reasons.add("no_category");

  for (const f of FACT_FIELDS) {
    // A value the draft would send that the merchant never stated = an AI inference.
    if (draft.confidenceFlags[f.flag] !== "confirmed" && present(draft.itemSpecifics[f.specifics])) reasons.add(f.reason);
  }

  const branded = present(product.brand) || present(draft.itemSpecifics.Brand);
  if (branded && !(policy.allowSellerStatedBrands && present(product.brand) && draft.confidenceFlags.brand === "confirmed")) {
    reasons.add("branded_item");
  }

  const english = `${draft.titleEn}\n${stripHtml(draft.descriptionHtmlEn)}`;
  if (AUTHENTICITY_CLAIMS.some((re) => re.test(english))) reasons.add("authenticity_claim");

  const haystack = `${product.title}\n${product.descriptionJa}\n${english}`.toLowerCase();
  const matchedKeywords = RESTRICTED_KEYWORDS.filter((k) => matchesKeyword(haystack, k.toLowerCase()));
  if (matchedKeywords.length > 0) reasons.add("restricted_keyword");
  if (input.anotherProduct) reasons.add("other_product_in_description");
  if (input.confirmFirst) reasons.add("confirm_first");
  if (input.categoryFromShop) reasons.add("category_from_shop");

  return reasons.size === 0 ? { publish: true } : { publish: false, reasons: [...reasons], matchedKeywords };
}

/** ASCII keywords match whole words only ("drug" must not match "drugstore-free"); Japanese
 *  has no word boundaries, so it matches as a substring. */
function matchesKeyword(haystack: string, keyword: string): boolean {
  if (/^[\x20-\x7e]+$/.test(keyword)) {
    const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^a-z0-9])${escaped}($|[^a-z0-9])`).test(haystack);
  }
  return haystack.includes(keyword);
}

/** Japanese explanation of each hold reason for the merchant. */
export const AUTO_PUBLISH_HOLD_LABELS: Record<AutoPublishHoldReason, string> = {
  policy_disabled: "自動出品がオフです",
  fees_not_acknowledged: "eBay出品手数料への同意がありません",
  price_below_min: "価格が自動出品の下限より低い",
  price_above_max: "価格が自動出品の上限より高い",
  condition_not_stated: "商品の状態がBASEの商品情報に書かれていません",
  unverified_brand: "ブランドをAIが推測しました(BASEに記載なし)",
  unverified_material: "素材をAIが推測しました(BASEに記載なし)",
  unverified_size: "サイズをAIが推測しました(BASEに記載なし)",
  branded_item: "ブランド品です(真贋を確認してください)",
  authenticity_claim: "英文に真贋を保証する表現が含まれています",
  restricted_keyword: "eBayで禁止・制限される可能性のある語句が含まれています",
  no_category: "eBayカテゴリが決まっていません",
  other_product_in_description: "商品名と説明が別の商品のように見えます",
  confirm_first: "前に確認をお願いした商品です。内容を見て承認してください",
  category_from_shop: "商品の種類を BASE のカテゴリから決めました。合っているか見て承認してください",
};
