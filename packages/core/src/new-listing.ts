/**
 * V2 直接出品 (spec 2B and 5): a product the seller lists from this app, on BASE alone, on
 * eBay alone (no BASE involved at all), or on BASE and eBay. Pure rules shared by the API and the screen: the condition choices, the
 * BASE description they produce, and the checks run before anything is sent (spec 7).
 *
 * No AI here. The condition the seller picks is written into the BASE description in the
 * very words the rule engine reads (detectCondition), so the eBay condition is known from
 * the seller's own choice rather than guessed from photos.
 */

import { withoutKeywordLines } from "./keyword-lines.js";
import { detectCondition } from "./rule-listing.js";
import { statesConditionLine } from "./writing-style.js";

export const NEW_LISTING_TARGETS = ["base", "both", "ebay"] as const;
export type NewListingTarget = (typeof NEW_LISTING_TARGETS)[number];

export const NEW_LISTING_TARGET_LABELS: Record<NewListingTarget, string> = {
  base: "BASE のみ",
  both: "BASE と eBay",
  ebay: "eBay のみ",
};

/** The sales channels a listing goes to. */
export function newListingChannels(target: string): Array<"base" | "ebay"> {
  if (target === "base") return ["base"];
  if (target === "ebay") return ["ebay"];
  if (target === "both") return ["base", "ebay"];
  return [];
}

/**
 * The product code of an item listed on eBay alone from this app (product_master.sku and the
 * eBay inventory item SKU): unique per listing, never "base-…", so the BASE import can never
 * mistake it for a BASE item. eBay SKUs allow up to 50 characters.
 */
export function newListingAppSku(listingId: string): string {
  return `app-${newListingIdentifier(listingId)}`;
}

/** The grades Japanese second-hand sellers already use; `phrase` is what goes into the description. */
export const NEW_LISTING_CONDITIONS = [
  { key: "new_sealed", label: "新品・未開封", phrase: "新品・未開封" },
  { key: "new_unused", label: "未使用", phrase: "未使用" },
  { key: "like_new", label: "未使用に近い", phrase: "未使用に近い" },
  { key: "no_marks", label: "目立った傷や汚れなし", phrase: "目立った傷や汚れなし" },
  { key: "minor_marks", label: "やや傷や汚れあり", phrase: "やや傷や汚れあり" },
  { key: "marks", label: "傷や汚れあり", phrase: "傷や汚れあり" },
  { key: "poor", label: "全体的に状態が悪い", phrase: "全体的に状態が悪い" },
  { key: "junk", label: "ジャンク品(動作未確認)", phrase: "ジャンク品・動作未確認" },
] as const;
export type NewListingConditionKey = (typeof NEW_LISTING_CONDITIONS)[number]["key"];

/** Photos BASE holds per item (items/add_image image_no 1-20). */
export const NEW_LISTING_MAX_PHOTOS = 20;
/** BASE items/add_image: 4 MB at most per photo. */
export const BASE_IMAGE_MAX_BYTES = 4 * 1024 * 1024;
/** BASE items/add: at most 1,000 new items a shop per day. */
export const BASE_DAILY_NEW_ITEMS = 1000;

const CONDITION_HEADING = "【商品の状態】";

export function conditionPhrase(key: string | null | undefined): string | null {
  return NEW_LISTING_CONDITIONS.find((c) => c.key === key)?.phrase ?? null;
}

/**
 * The description sent to BASE: the seller's text, then the condition line. A condition line
 * the seller already wrote (an edit of an earlier draft) is replaced, never duplicated.
 */
export function buildBaseDescription(descriptionJa: string, conditionKey: string | null | undefined): string {
  const body = descriptionJa
    .split("\n")
    .filter((line) => !line.startsWith(CONDITION_HEADING))
    .join("\n")
    .trim();
  const phrase = conditionPhrase(conditionKey);
  if (!phrase) return body;
  // The shop's layout already has a 状態 section stating it: not said twice.
  if (statesConditionLine(body, phrase)) return body;
  return body ? `${body}\n\n${CONDITION_HEADING}${phrase}` : `${CONDITION_HEADING}${phrase}`;
}

const NEW_CONDITION_KEYS: ReadonlySet<string> = new Set(["new_sealed", "new_unused"]);

/**
 * The description says the item is used (使用感, 傷, 中古...) while the chosen condition is new,
 * or the other way round. Read with the same rules the eBay draft uses (detectCondition), so
 * what this check lets through is never held there for a contradiction. Null when they agree,
 * when the description states no condition, or when it contradicts itself (the eBay step
 * holds that one for the seller).
 */
export function conditionConflict(descriptionJa: string, conditionKey: string | null | undefined): string | null {
  const phrase = conditionPhrase(conditionKey);
  if (!phrase || !conditionKey) return null;
  const body = descriptionJa
    .split("\n")
    .filter((line) => !line.startsWith(CONDITION_HEADING))
    .join("\n");
  const said = detectCondition("", withoutKeywordLines(body));
  if (said.condition === null) return null;
  const saysNew = said.condition === "NEW" || said.condition === "NEW_OTHER";
  if (saysNew === NEW_CONDITION_KEYS.has(conditionKey)) return null;
  const words = [...new Set(said.evidence)].slice(0, 2).map((w) => `「${w}」`).join("");
  return `商品説明に${words}とありますが、商品の状態は「${phrase}」になっています。どちらかを直してください。`;
}

/** BASE refuses 4-byte characters (emoji) in title and detail (docs.thebase.in items/add). */
export function hasFourByteChar(text: string): boolean {
  return /[\u{10000}-\u{10FFFF}]/u.test(text);
}

/** BASE 商品コード for an item created from a listing: no spaces (items/add), unique per listing. */
export function newListingIdentifier(listingId: string): string {
  return `NL${listingId.replace(/-/g, "").slice(0, 16).toUpperCase()}`;
}

export interface NewListingFields {
  titleJa: string;
  descriptionJa: string;
  conditionKey: string | null;
  priceJpy: number | null;
  stock: number;
  target: string;
  photoCount: number;
}

export interface PreflightProblem {
  field: "titleJa" | "descriptionJa" | "conditionKey" | "priceJpy" | "stock" | "target" | "photos";
  message: string;
}

/**
 * What must be fixed before the listing is sent. Empty when it can be listed. Only facts the
 * seller gave are checked; nothing is filled in on the seller's behalf.
 */
export function preflightNewListing(f: NewListingFields): PreflightProblem[] {
  const problems: PreflightProblem[] = [];
  const title = f.titleJa.trim();
  // BASE refuses emoji; eBay's English text is written separately, so only BASE needs this.
  const toBase = newListingChannels(f.target).includes("base");
  if (!title) problems.push({ field: "titleJa", message: "商品名を入力してください。" });
  else if (toBase && hasFourByteChar(title)) problems.push({ field: "titleJa", message: "商品名に絵文字などの特殊な文字は使えません(BASE が受け付けません)。" });
  if (toBase && hasFourByteChar(f.descriptionJa)) {
    problems.push({ field: "descriptionJa", message: "商品説明に絵文字などの特殊な文字は使えません(BASE が受け付けません)。" });
  }
  if (!conditionPhrase(f.conditionKey)) problems.push({ field: "conditionKey", message: "商品の状態を選んでください。" });
  else {
    const conflict = conditionConflict(f.descriptionJa, f.conditionKey);
    if (conflict) problems.push({ field: "conditionKey", message: conflict });
  }
  if (f.priceJpy === null || !Number.isInteger(f.priceJpy) || f.priceJpy < 1) {
    problems.push({ field: "priceJpy", message: "価格(円)を1以上の整数で入力してください。" });
  }
  if (!Number.isInteger(f.stock) || f.stock < 1) problems.push({ field: "stock", message: "在庫数を1以上の整数で入力してください。" });
  if (!(NEW_LISTING_TARGETS as readonly string[]).includes(f.target)) problems.push({ field: "target", message: "出品先を選んでください。" });
  if (f.photoCount < 1) problems.push({ field: "photos", message: "写真を1枚以上追加してください。" });
  if (f.photoCount > NEW_LISTING_MAX_PHOTOS) problems.push({ field: "photos", message: `写真は${NEW_LISTING_MAX_PHOTOS}枚までです。` });
  return problems;
}
