/**
 * V2 専用テンプレート (spec 6): the shop's fixed text, saved by the seller per channel and eBay
 * category, and a suggestion found from the shop's own BASE descriptions by counting (no AI).
 */
import {
  checkLayout,
  checkTemplate,
  conditionPhrase,
  fillLayout,
  NEW_LISTING_CONDITIONS,
  splitDescription,
  layoutFields,
  layoutFromSample,
  learnLayout,
  proposeLayouts,
  suggestBoilerplate,
  TEMPLATE_CHANNELS,
  TEMPLATE_MAX_CHARS,
  type LayoutProposal,
  type TemplateChannel,
} from "@ai-ec/core";
import {
  countOtherListingTemplates,
  type Database,
  deleteBaseLayout,
  deleteListingTemplate,
  getBaseLayout,
  layoutsUsedByOtherShops,
  type ListingTemplateRow,
  MAX_TEMPLATES_PER_TENANT,
  recentBaseDescriptions,
  recentImportedBaseDescriptions,
  saveBaseLayout,
  saveListingTemplate,
} from "@ai-ec/db";

/** Enough of the shop's descriptions to see its usual text, small enough for one request. */
export const SUGGESTION_SAMPLE = 60;

export class TemplateError extends Error {
  constructor(
    readonly code: "invalid" | "too_many" | "not_found",
    message: string,
    readonly problems: string[] = [],
  ) {
    super(message);
  }
}

/** True for the shop's 定型文 rows (not its 書き方, which shares the table). */
export function isTemplateRow(row: ListingTemplateRow): boolean {
  return (TEMPLATE_CHANNELS as readonly string[]).includes(row.channel);
}

export function templateView(row: ListingTemplateRow) {
  return { id: row.id, channel: row.channel, ebayCategoryId: row.ebayCategoryId, body: row.body, updatedAt: row.updatedAt };
}

export interface TemplateInput {
  channel: TemplateChannel;
  ebayCategoryId: string;
  body: string;
}

export function validateTemplateInput(raw: unknown): TemplateInput {
  if (typeof raw !== "object" || raw === null) throw new TemplateError("invalid", "保存する内容がありません。");
  const r = raw as Record<string, unknown>;
  if (typeof r.channel !== "string" || !(TEMPLATE_CHANNELS as readonly string[]).includes(r.channel)) {
    throw new TemplateError("invalid", "BASE 用か eBay 用かを選んでください。");
  }
  const channel = r.channel as TemplateChannel;
  const category = r.ebayCategoryId === undefined || r.ebayCategoryId === null ? "" : r.ebayCategoryId;
  if (typeof category !== "string" || !/^\d{0,10}$/.test(category.trim())) {
    throw new TemplateError("invalid", "eBay のカテゴリ番号は数字で入力してください(空欄なら全カテゴリ)。");
  }
  if (channel === "base" && category.trim() !== "") throw new TemplateError("invalid", "BASE の定型文はカテゴリごとには分けられません。");
  if (typeof r.body !== "string") throw new TemplateError("invalid", "定型文を入力してください。");
  // Line endings as the browser sends them vary; store one kind.
  const body = r.body.replace(/\r\n?/g, "\n").trim();
  const problems = checkTemplate(channel, body);
  if (problems.length > 0) throw new TemplateError("invalid", problems[0]!, problems);
  return { channel, ebayCategoryId: category.trim(), body };
}

export async function saveTemplate(db: Database, tenantId: string, input: TemplateInput): Promise<ListingTemplateRow> {
  if ((await countOtherListingTemplates(db, tenantId, input.channel, input.ebayCategoryId)) >= MAX_TEMPLATES_PER_TENANT) {
    throw new TemplateError("too_many", `定型文は${MAX_TEMPLATES_PER_TENANT}件までです。使わないものを削除してください。`);
  }
  return saveListingTemplate(db, tenantId, input.channel, input.ebayCategoryId, input.body);
}

export async function removeTemplate(db: Database, tenantId: string, id: string): Promise<void> {
  if (!(await deleteListingTemplate(db, tenantId, id))) throw new TemplateError("not_found", "定型文が見つかりません。");
}

/**
 * The shop's usual BASE text, found in its own descriptions: lines most of its products
 * share, without condition words (those belong to each item). Null when there is nothing to
 * suggest; `descriptions` says how many products were read.
 */
export async function suggestBaseTemplate(db: Database, tenantId: string) {
  const descriptions = await recentBaseDescriptions(db, tenantId, SUGGESTION_SAMPLE);
  const found = suggestBoilerplate(descriptions);
  return {
    descriptions: descriptions.length,
    body: found ? found.lines.join("\n") : null,
    lines: found ? found.lines.map((line, i) => ({ line, count: found.counts[i]! })) : [],
  };
}

// -------------------------------------------------------------------------------------------
// 商品説明の書き方 (writing-style.ts in core): the shop's own layout with blanks, learned from
// its own text, or chosen from proposals made for this shop. Program only, no AI.
// -------------------------------------------------------------------------------------------

export function layoutView(row: ListingTemplateRow | null) {
  return row ? { layout: row.body, fields: layoutFields(row.body), updatedAt: row.updatedAt } : null;
}

export async function getLayout(db: Database, tenantId: string) {
  return layoutView(await getBaseLayout(db, tenantId));
}

export async function saveLayout(db: Database, tenantId: string, raw: unknown) {
  const body = typeof raw === "object" && raw !== null && typeof (raw as { layout?: unknown }).layout === "string" ? (raw as { layout: string }).layout : null;
  if (body === null) throw new TemplateError("invalid", "書き方を入力してください。");
  const layout = body.replace(/\r\n?/g, "\n").trim();
  const problems = checkLayout(layout);
  if (problems.length > 0) throw new TemplateError("invalid", problems[0]!, problems);
  return layoutView(await saveBaseLayout(db, tenantId, layout))!;
}

export async function removeLayout(db: Database, tenantId: string): Promise<void> {
  if (!(await deleteBaseLayout(db, tenantId))) throw new TemplateError("not_found", "書き方はまだ保存されていません。");
}

/** What a pasted template or description teaches: the layout, and its shop text as 定型文. */
export function layoutFromPasted(raw: unknown) {
  const sample = typeof raw === "object" && raw !== null && typeof (raw as { sample?: unknown }).sample === "string" ? (raw as { sample: string }).sample : "";
  if (!sample.trim()) throw new TemplateError("invalid", "いつもの説明文かテンプレートを貼り付けてください。");
  if (sample.length > TEMPLATE_MAX_CHARS * 2) throw new TemplateError("invalid", `貼り付けは${TEMPLATE_MAX_CHARS * 2}文字以内にしてください。`);
  const learned = layoutFromSample(sample);
  if (!learned) {
    throw new TemplateError(
      "invalid",
      "見出し(【サイズ】など)や「サイズ：」のような項目が見つかりませんでした。項目のある説明文を貼り付けるか、おすすめの書き方から選んでください。",
    );
  }
  return learned;
}

/** Enough of the shop's own descriptions to see its layout, small enough for one request. */
export const LEARN_SAMPLE = 60;

/** The layout and the shared text the shop's own BASE descriptions follow (by counting). */
export async function learnLayoutFromShop(db: Database, tenantId: string) {
  const descriptions = await recentImportedBaseDescriptions(db, tenantId, LEARN_SAMPLE);
  const learned = learnLayout(descriptions);
  const shared = suggestBoilerplate(descriptions);
  return {
    descriptions: descriptions.length,
    structured: learned?.structured ?? 0,
    layout: learned?.layout ?? null,
    closing: shared ? shared.lines.join("\n") : null,
  };
}

/**
 * Three proposals made for this shop, none of them a layout another shop already saved: the
 * shop's id picks the parts, and a proposal another shop uses is replaced by the next one.
 */
export async function layoutProposals(db: Database, tenantId: string): Promise<LayoutProposal[]> {
  const out: LayoutProposal[] = [];
  for (let variant = 0; out.length < 3 && variant < 6; variant++) {
    const batch = proposeLayouts(tenantId, 3, variant);
    const used = await layoutsUsedByOtherShops(db, tenantId, batch.map((p) => p.layout));
    for (const p of batch) {
      if (out.length < 3 && !used.has(p.layout) && !out.some((o) => o.layout === p.layout)) out.push(p);
    }
  }
  return out;
}

/** This service's own marked part of an eBay description (appendEbayTemplate). */
const OWN_TEMPLATE = /<!-- shop-template -->[\s\S]*?<!-- \/shop-template -->/g;

/**
 * The shop's usual English text, found in its own eBay listings' descriptions by counting
 * (the same rule as the BASE suggestion). Listings this service wrote (SKU base-… / app-…)
 * are left out: they would only teach the service's own words back.
 */
export function suggestEbayTemplate(items: Array<{ sku: string; descriptionHtml: string | null | undefined }>) {
  const own = items.filter((i) => !i.sku.startsWith("base-") && !i.sku.startsWith("app-") && (i.descriptionHtml ?? "").trim() !== "");
  const found = suggestBoilerplate(own.map((i) => (i.descriptionHtml ?? "").replace(OWN_TEMPLATE, "")));
  const lines = found ? found.lines.filter((line) => checkTemplate("ebay", line).length === 0) : [];
  return { listings: own.length, body: lines.length ? lines.join("\n") : null };
}

/**
 * A new listing's description written in the shop's layout: the seller's free text and the
 * facts in it ("・サイズ: …" lines, sections) moved into the layout's places, the condition the
 * seller chose put under 状態. Plain code; the seller sees the result before listing.
 */
export async function applyLayout(db: Database, tenantId: string, raw: unknown): Promise<{ description: string }> {
  const r = (typeof raw === "object" && raw !== null ? raw : {}) as { description?: unknown; conditionKey?: unknown };
  const description = typeof r.description === "string" ? r.description : "";
  if (description.length > TEMPLATE_MAX_CHARS * 5) throw new TemplateError("invalid", "説明が長すぎます。");
  const row = await getBaseLayout(db, tenantId);
  if (!row) throw new TemplateError("not_found", "書き方がまだ保存されていません。「定型文」の画面で作ってください。");
  const fixedLines = row.body
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !/\{[^}]+\}/.test(l));
  const parts = splitDescription(description, fixedLines);
  return {
    description: fillLayout(row.body, {
      ...parts,
      conditionPhrase: conditionPhrase(typeof r.conditionKey === "string" ? r.conditionKey : null),
      conditionPhrases: NEW_LISTING_CONDITIONS.map((c) => c.phrase),
    }),
  };
}
