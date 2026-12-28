import { ebayConditionLabel } from "./ai-draft-copy";
import { aspectWord } from "./aspect-label";
import { planLabel } from "./format";
import { holdReasonText } from "./hold-reason";
import { ORDER_STATUS_LABEL } from "./order-copy";
import { EBAY_CARRIER_OPTIONS } from "./order-tracking";

export interface AuditDetail {
  label: string;
  text: string;
}

interface Entry {
  action: string;
  entityType: string;
  before: unknown;
  after: unknown;
}

/** How one recorded value reads. `text` gives null for a value there are no words for: it is left out. */
interface Field {
  label: string;
  text: (value: unknown) => string | null;
  /** For a value that was not set. */
  none?: string;
}

const num = (show: (n: number) => string) => (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? show(v) : null);
const yen = num((n) => `${n.toLocaleString("ja-JP")}円`);
const usd = (n: number) => `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const cents = num((n) => usd(n / 100));
const count = (unit: string) => num((n) => `${n.toLocaleString("ja-JP")}${unit}`);
const share = num((n) => `${n / 100}%`);
const words = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);
const yesNo = (yes: string, no: string) => (v: unknown) => (typeof v === "boolean" ? (v ? yes : no) : null);
const oneOf = (labels: Record<string, string>) => (v: unknown) => (typeof v === "string" && Object.hasOwn(labels, v) ? labels[v]! : null);
const date = (v: unknown) => {
  const at = typeof v === "string" || typeof v === "number" ? new Date(v) : null;
  return at && !Number.isNaN(at.getTime()) ? at.toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo" }) : null;
};
const list = (one: (v: string) => string | null) => (v: unknown) => {
  if (!Array.isArray(v)) return null;
  const texts = v.flatMap((x) => (typeof x === "string" ? (one(x) ?? []) : []));
  return texts.length > 0 ? [...new Set(texts)].join("、") : null;
};
const named = (v: unknown) => (typeof v === "object" && v !== null ? words((v as { name?: unknown }).name) : null);

/** What packages/db/src/anomaly-detection.ts writes in English. */
function anomaly(reason: string): string | null {
  if (reason.startsWith("price would change")) return "価格が急に大きく変わりました";
  if (reason.startsWith("BASE-reported stock swung")) return "在庫の数が急に大きく変わりました";
  if (/sale event/.test(reason)) return "短い間にたくさん売れました";
  return null;
}

const SITE = { base: "BASE", ebay: "eBay", shopify: "Shopify" };
const SENT = {
  applied: "反映しました",
  queued: "送っています",
  failed: "反映できませんでした",
  conflict: "ほかの場所で先に変わっていたので、送りませんでした",
  not_listed: "まだ出していません",
  regenerating: "英語を作り直してから送ります",
  redrafting: "英語を作り直しています",
  sellers_own: "お店が eBay で書いた英語のままにしました",
  rechecking: "もう一度判定しています",
};
const EDITED = { titleJa: "商品名", descriptionJa: "商品の説明", priceJpy: "価格", titleEn: "英語の商品名", descriptionHtmlEn: "英語の説明" };
const price = (label: string): Field => ({ label, text: cents, none: "未定" });

const FIELDS: Record<string, Field> = {
  title: { label: "商品名", text: words },
  titleEn: { label: "英語の商品名", text: words },
  fields: { label: "直したところ", text: list(oneOf(EDITED)) },
  priceJpy: { label: "価格", text: yen, none: "記録なし" },
  // These two hold cents too, whatever the name says.
  suggestedPriceUsd: price("eBay の価格"),
  suggestedPriceUsdCents: price("eBay の価格"),
  priceUsdCents: price("eBay の価格"),
  priceUsd: { label: "eBay の価格", text: num(usd) },
  floorUsdCents: price("赤字にならない価格"),
  requiredUsdCents: price("赤字にならない価格"),
  profitJpy: { label: "見込みの利益", text: yen },
  netProfitUsdCents: { label: "確定した利益", text: cents },
  listingFeeUsdCents: { label: "eBay の出品手数料", text: cents },
  costJpy: { label: "仕入れ値", text: yen, none: "未入力" },
  purchasedAt: { label: "仕入れた日", text: date },
  stock: { label: "在庫", text: count("個") },
  quantity: { label: "在庫", text: count("個") },
  pushedQuantity: { label: "合わせたあとの在庫", text: count("個") },
  soldOnChannel: { label: "売れたサイト", text: oneOf(SITE) },
  syncedChannel: { label: "合わせたサイト", text: oneOf(SITE) },
  photos: { label: "写真", text: count("枚") },
  externalId: { label: "出品の番号", text: words },
  end: { label: "終わり方", text: oneOf({ ended_by_seller: "eBay の画面で終わらせた", ended_by_ebay: "eBay が終わらせた" }) },
  externalOrderId: { label: "注文番号", text: words },
  trackingNumber: { label: "追跡番号", text: words, none: "なし" },
  shippingCarrierCode: { label: "配送会社", text: (v) => (typeof v === "string" ? (EBAY_CARRIER_OPTIONS.find((c) => c.code === v)?.label ?? words(v)) : null) },
  percent: { label: "値下げ", text: num((n) => `${n}%`) },
  offers: { label: "送った数", text: count("件") },
  condition: { label: "商品の状態", text: (v) => (typeof v === "string" ? ebayConditionLabel(v) : null) },
  seoKeywords: { label: "検索キーワード", text: list(words) },
  reasons: { label: "理由", text: list((r) => holdReasonText(r) ?? anomaly(r)) },
  matchedKeywords: { label: "見つかった言葉", text: list(words) },
  missingAspects: { label: "足りない項目", text: list(aspectWord) },
  enabled: { label: "使うかどうか", text: yesNo("オン", "オフ") },
  estimateRequiredAspects: { label: "要る項目を近い言葉でうめる", text: yesNo("オン", "オフ") },
  allowSellerStatedBrands: { label: "ブランド品も自動で出す", text: yesNo("オン", "オフ") },
  maxPerDay: { label: "1日に出す数", text: count("件") },
  minPriceJpy: { label: "自動で出す価格の下限", text: yen, none: "なし" },
  maxPriceJpy: { label: "自動で出す価格の上限", text: yen, none: "なし" },
  costBasis: { label: "利益の計算のもと", text: oneOf({ product_cost: "仕入れ値", base_price: "BASE の価格" }) },
  minimumProfitJpy: { label: "最低利益額", text: yen },
  targetMarkupBps: { label: "上乗せする割合", text: share },
  defaultShippingCostJpyDomestic: { label: "国内の送料", text: yen, none: "設定なし" },
  defaultShippingCostJpyIntl: { label: "海外への送料", text: yen, none: "設定なし" },
  defaultTargetMarginBasisPoints: { label: "上乗せする割合", text: share, none: "設定なし" },
  shippingCostUsdCents: { label: "海外への送料", text: cents, none: "設定なし" },
  targetMarginBasisPoints: { label: "上乗せする割合", text: share, none: "設定なし" },
  listingsToRelist: { label: "確認待ちに戻した出品", text: count("件") },
  fulfillment: { label: "送料の設定", text: named },
  payment: { label: "支払いの設定", text: named },
  return: { label: "返品の設定", text: named },
  name: { label: "お店の名前", text: words },
  address: { label: "住所", text: words, none: "空欄" },
  contactEmail: { label: "連絡先のメール", text: words, none: "空欄" },
  plan: { label: "プラン", text: (v) => (typeof v === "string" ? planLabel(v) : null) },
  currentPeriodEnd: { label: "使える日", text: (v) => (date(v) ? `${date(v)}まで` : null) },
  videoCreated: { label: "動画", text: yesNo("作った", "まだ") },
  instagramPosted: { label: "Instagram", text: yesNo("出した", "まだ") },
  tiktokPosted: { label: "TikTok", text: yesNo("出した", "まだ") },
  base: { label: "BASE", text: oneOf(SENT) },
  ebay: { label: "eBay", text: oneOf(SENT) },
};

const record = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

function row(field: Field, before: Record<string, unknown>, after: Record<string, unknown>, key: string): AuditDetail[] {
  if (!Object.hasOwn(after, key)) return [];
  const say = (v: unknown) => (v === null ? (field.none ?? null) : field.text(v));
  const now = say(after[key]);
  if (now === null) return [];
  if (!Object.hasOwn(before, key)) return [{ label: field.label, text: now }];
  const was = say(before[key]);
  if (was === now) return [];
  return [{ label: field.label, text: was === null ? now : `${was} → ${now}` }];
}

/**
 * What an entry changed, in the seller's words. Only what has words here is shown: a record can
 * also hold ids, settings of ours and messages in English.
 */
export function auditDetails(entry: Entry): AuditDetail[] {
  const before = record(entry.before);
  const after = record(entry.after);
  if (entry.action === "ai_draft_item_specifics_corrected" || entry.action === "merchant_aspects_updated") {
    const now = record(after.itemSpecifics ?? after.aspects);
    const was = record(before.itemSpecifics);
    const value = (v: unknown) => (typeof v === "number" ? String(v) : (words(v) ?? list(words)(v)));
    return Object.keys(now).flatMap((name) => row({ label: aspectWord(name), text: value, none: "空欄" }, was, now, name));
  }
  if (entry.action === "prices_auto_changed" && Array.isArray(after.changes)) {
    return [{ label: "変えた商品", text: `${after.changes.length}件` }];
  }
  const fields: Record<string, Field> =
    entry.entityType === "order"
      ? { status: { label: "状態", text: oneOf(ORDER_STATUS_LABEL) }, ...FIELDS }
      : entry.action === "ebay_watcher_offer_sent"
        ? { ...FIELDS, priceUsdCents: price("オファーの価格") }
        : FIELDS;
  return Object.entries(fields).flatMap(([key, field]) => row(field, before, after, key));
}
