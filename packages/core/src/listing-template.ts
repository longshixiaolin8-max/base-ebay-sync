/**
 * V2 専用テンプレート (spec 6), program first: a shop's own fixed text (定型文) added to every
 * listing, one per site (BASE in Japanese, eBay in English) and, for eBay, optionally one per
 * eBay category.
 *
 * The shop's usual text is found from its own product descriptions by counting (lines most
 * of its products share), not by AI: the seller already wrote it, and the program only has to
 * notice it. AI is left for what counting cannot do (rewriting or translating on request,
 * with the seller approving the result).
 */
import { detectCondition } from "./rule-listing.js";
import { hasFourByteChar } from "./new-listing.js";
import { blankProblem } from "./writing-style.js";

export const TEMPLATE_CHANNELS = ["base", "ebay"] as const;
export type TemplateChannel = (typeof TEMPLATE_CHANNELS)[number];

/** Long enough for shipping, payment and care notes; short next to the item's own text. */
export const TEMPLATE_MAX_CHARS = 2000;

/** The share of a shop's descriptions a line must appear in to count as its usual text. */
export const BOILERPLATE_MIN_SHARE = 0.4;
/** ...and at least this many descriptions: two products sharing a line is a coincidence. */
export const BOILERPLATE_MIN_PRODUCTS = 3;

const CONDITION_HEADING = "【商品の状態】";

function normalizeLine(line: string): string {
  return line.replace(/[ \t\u3000]+/g, " ").trim();
}

/** The description's lines as a shopper reads them: tags gone, widths and spaces evened out. */
function linesOf(description: string): string[] {
  return description
    .replace(/<br\s*\/?>|<\/(?:p|div|li)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .normalize("NFKC")
    .split(/\r?\n/)
    .map(normalizeLine)
    .filter((l) => l.length > 0);
}

/** True when the text states an item condition (新品, 傷あり, ...), which belongs to each item. */
export function mentionsCondition(text: string): boolean {
  return detectCondition("", text).evidence.length > 0;
}

export interface BoilerplateSuggestion {
  /** The shared lines, in the order the shop writes them. */
  lines: string[];
  /** How many of the descriptions contain each line, same order. */
  counts: number[];
  descriptions: number;
}

/**
 * The lines most of a shop's descriptions share: shipping notes, payment, care, greetings.
 * Lines that state a condition or that are too short to mean anything are left out. Null
 * when there are too few descriptions or nothing is shared.
 */
export function suggestBoilerplate(descriptions: string[]): BoilerplateSuggestion | null {
  const usable = descriptions.filter((d) => d.trim().length > 0);
  if (usable.length < BOILERPLATE_MIN_PRODUCTS) return null;
  const needed = Math.max(BOILERPLATE_MIN_PRODUCTS, Math.ceil(usable.length * BOILERPLATE_MIN_SHARE));

  const perDescription = usable.map(linesOf);
  const count = new Map<string, number>();
  for (const ls of perDescription) {
    for (const line of new Set(ls)) count.set(line, (count.get(line) ?? 0) + 1);
  }
  const shared = new Set(
    [...count]
      .filter(([line, n]) => n >= needed && line.length >= 6 && !line.startsWith(CONDITION_HEADING))
      .filter(([line]) => !mentionsCondition(line))
      .map(([line]) => line),
  );
  if (shared.size === 0) return null;

  // The order of the description that holds the most of them (the shop's own order).
  let best: string[] = [];
  for (const ls of perDescription) {
    const order = ls.filter((l, i, all) => shared.has(l) && all.indexOf(l) === i);
    if (order.length > best.length) best = order;
  }
  const lines = [...best, ...[...shared].filter((l) => !best.includes(l))];
  return { lines, counts: lines.map((l) => count.get(l)!), descriptions: usable.length };
}

/** Problems with a template the seller wrote, in Japanese; empty when it can be saved. */
export function checkTemplate(channel: TemplateChannel, body: string): string[] {
  const problems: string[] = [];
  if (body.trim().length === 0) problems.push("定型文を入力してください。");
  if (body.length > TEMPLATE_MAX_CHARS) problems.push(`定型文は${TEMPLATE_MAX_CHARS}文字以内にしてください(今は${body.length}文字)。`);
  if (channel === "base" && hasFourByteChar(body)) problems.push("絵文字などの特殊な文字は使えません(BASE が受け付けません)。");
  if (mentionsCondition(body)) {
    problems.push("商品の状態を表す言葉(新品・傷あり など)が入っています。状態は商品ごとに選ぶので、定型文からは外してください。");
  }
  const blank = blankProblem(body);
  if (blank) problems.push(blank);
  else if (channel === "ebay" && /[^\x09\x0a\x0d\x20-\x7e\u00a0-\u024f\u2018-\u201d\u2022\u2026]/.test(body)) {
    problems.push("eBay の定型文は英語(半角の英数字と記号)で書いてください。");
  }
  return problems;
}

/** True when every line of the template is already in the text (it was added before). */
function alreadyContains(text: string, template: string): boolean {
  const have = new Set(linesOf(text));
  const want = linesOf(template);
  return want.length > 0 && want.every((l) => have.has(l));
}

/** The BASE description with the shop's template at the end, once. */
export function appendBaseTemplate(description: string, template: string | null | undefined): string {
  const t = template?.trim();
  if (!t || alreadyContains(description, t)) return description;
  return description.trim() ? `${description.trimEnd()}\n\n${t}` : t;
}

/** The description without the shop's template at its end (as appendBaseTemplate put it there). */
export function stripBaseTemplate(description: string, template: string | null | undefined): string {
  const t = template?.trim();
  const text = description.replace(/\r\n?/g, "\n").trimEnd();
  if (!t || !text.endsWith(t)) return text;
  return text.slice(0, text.length - t.length).trimEnd();
}

/** Two descriptions read the same: line endings and trailing spaces aside (BASE may change those). */
function sameText(a: string, b: string): boolean {
  const norm = (t: string) =>
    t
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((l) => l.trimEnd())
      .join("\n")
      .trim();
  return norm(a) === norm(b);
}

/**
 * What the seller changed on BASE itself, for a product of this service's own listed there:
 * the fields of the BASE item that no longer match this service's record, or null when none
 * does. The shop's template at the end of the BASE description is not part of the product.
 */
export function baseSideEdit(
  product: { title: string; descriptionJa: string; priceJpy: number },
  /** As BASE gives it: a value it leaves out says nothing of a change. */
  item: { title: string | null; descriptionHtml: string | null; priceJpy: number | null },
  template: string | null | undefined,
): { titleJa?: string; descriptionJa?: string; priceJpy?: number } | null {
  const edit: { titleJa?: string; descriptionJa?: string; priceJpy?: number } = {};
  const title = item.title?.trim();
  if (title && title !== product.title.trim()) edit.titleJa = title;
  const description = typeof item.descriptionHtml === "string" ? stripBaseTemplate(item.descriptionHtml, template) : null;
  if (description !== null && !sameText(description, product.descriptionJa)) edit.descriptionJa = description;
  if (item.priceJpy !== null && Number.isInteger(item.priceJpy) && item.priceJpy > 0 && item.priceJpy !== product.priceJpy) edit.priceJpy = item.priceJpy;
  return Object.keys(edit).length > 0 ? edit : null;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Marks the shop's template in an eBay description, so it is replaced rather than repeated. */
const EBAY_TEMPLATE_START = "<!-- shop-template -->";
const EBAY_TEMPLATE_END = "<!-- /shop-template -->";

/**
 * The eBay description with the shop's English template at the end. The template is plain
 * text (escaped, line breaks kept); one added earlier is replaced, never repeated.
 */
export function appendEbayTemplate(descriptionHtml: string, template: string | null | undefined): string {
  const start = descriptionHtml.indexOf(EBAY_TEMPLATE_START);
  const end = descriptionHtml.indexOf(EBAY_TEMPLATE_END);
  const body = start >= 0 && end > start ? descriptionHtml.slice(0, start) + descriptionHtml.slice(end + EBAY_TEMPLATE_END.length) : descriptionHtml;
  const t = template?.trim();
  if (!t) return body.trimEnd();
  const html = t
    .split(/\r?\n\s*\r?\n/)
    .map((para) => `<p>${para.split(/\r?\n/).map(escapeHtml).join("<br>")}</p>`)
    .join("");
  return `${body.trimEnd()}${EBAY_TEMPLATE_START}<hr>${html}${EBAY_TEMPLATE_END}`;
}

/** The template that applies: the eBay category's own, else the shop's general one. */
export function pickTemplate<T extends { ebayCategoryId: string }>(templates: T[], ebayCategoryId: string | null | undefined): T | null {
  return (ebayCategoryId ? templates.find((t) => t.ebayCategoryId === ebayCategoryId) : undefined) ?? templates.find((t) => t.ebayCategoryId === "") ?? null;
}
