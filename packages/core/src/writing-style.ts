/**
 * 商品説明の書き方 (layout): each shop's own way of laying out a BASE description, kept as a
 * short text with blanks the program fills for every new listing:
 *
 *   {本文}
 *
 *   【サイズ】
 *   {サイズ}
 *   【状態】
 *   {状態}
 *
 * Where a layout comes from, program first (no AI anywhere in this file):
 *  - a template or description the seller pastes (layoutFromSample): known headings and
 *    "label: value" lines become blanks, the rest is kept as the seller wrote it;
 *  - the shop's own BASE descriptions (learnLayout): the heading style and the order of
 *    the sections most of them use, found by counting;
 *  - for a shop with neither, proposals (proposeLayouts): built from parts that cover what
 *    buyers look for (size, material, condition with flaws, what is included), varied per
 *    shop so two shops are not handed the same text.
 *
 * The closing text (shipping, notes) is not part of the layout: it is the shop's BASE 定型文,
 * added at publish as before. Facts the program cannot know (how the shop ships, how fast)
 * are left as 〔…〕 for the seller to fill in; a text with one left is not saved.
 */
/** BASE refuses 4-byte characters (same rule as new-listing's hasFourByteChar; kept here so the
 *  two modules do not import each other). */
function hasFourByteChar(text: string): boolean {
  return /[\u{10000}-\u{10FFFF}]/u.test(text);
}

export const LAYOUT_FIELDS = ["本文", "ブランド", "型番", "サイズ", "素材", "色", "付属品", "状態", "補足"] as const;
export type LayoutField = (typeof LAYOUT_FIELDS)[number];

/** Fields a section can be about (本文 is the seller's own free text). */
const SECTION_FIELDS = LAYOUT_FIELDS.filter((f): f is Exclude<LayoutField, "本文"> => f !== "本文");
type SectionField = (typeof SECTION_FIELDS)[number];

/** How shops name each section. The first matching alias decides the field. */
const FIELD_ALIASES: Array<[SectionField, RegExp]> = [
  ["状態", /^(?:商品の状態|状態|コンディション|ダメージ|キズ・汚れ|傷・汚れ)$/u],
  ["サイズ", /^(?:サイズ|寸法|実寸|大きさ|サイズ\(実寸\)|サイズ・実寸|実寸サイズ)$/u],
  ["素材", /^(?:素材|材質|素材・材質)$/u],
  ["色", /^(?:色|カラー)$/u],
  ["ブランド", /^(?:ブランド|メーカー|ブランド名)$/u],
  ["型番", /^(?:型番|品番|モデル|型式)$/u],
  ["付属品", /^(?:付属品|付属|セット内容|内容物|付属品・セット内容)$/u],
  ["補足", /^(?:補足|備考|その他|購入先・確認できるもの|購入先)$/u],
];

export function fieldOfLabel(label: string): SectionField | null {
  const l = label.normalize("NFKC").replace(/\s+/g, "").trim();
  for (const [field, re] of FIELD_ALIASES) if (re.test(l)) return field;
  return null;
}

export type HeadingMark = "【】" | "■" | "◆" | "▼" | "●" | "＜＞" | "［］";
export type LayoutStyle = { kind: "heading"; mark: HeadingMark } | { kind: "label"; bullet: "・" | "-" | "●" | ""; sep: "：" | ":" };

const HEADING_PATTERNS: Array<[HeadingMark, RegExp]> = [
  ["【】", /^【([^】]{1,20})】\s*$/u],
  ["■", /^■\s*([^■]{1,20}?)\s*$/u],
  ["◆", /^◆\s*([^◆]{1,20}?)\s*$/u],
  ["▼", /^▼\s*(.{1,20}?)\s*$/u],
  ["●", /^●\s*(.{1,20}?)\s*$/u],
  ["＜＞", /^[＜<]([^＞>]{1,20})[＞>]\s*$/u],
  ["［］", /^[［[]([^］\]]{1,20})[］\]]\s*$/u],
];
/** "・サイズ：約18cm", "- 素材: 925", "サイズ：…" */
const LABEL_LINE = /^([・\-●]?)\s*([^:：\s][^:：]{0,15}?)\s*([:：])\s*(.*)$/u;

function headingOf(line: string): { mark: HeadingMark; label: string } | null {
  for (const [mark, re] of HEADING_PATTERNS) {
    const m = line.match(re);
    if (m) return { mark, label: m[1]!.trim() };
  }
  return null;
}

function labelLineOf(line: string): { bullet: string; label: string; sep: string; value: string } | null {
  const m = line.match(LABEL_LINE);
  if (!m) return null;
  return { bullet: m[1]!, label: m[2]!.trim(), sep: m[3]!, value: m[4]!.trim() };
}

function headingText(mark: HeadingMark, label: string): string {
  switch (mark) {
    case "【】":
      return `【${label}】`;
    case "＜＞":
      return `＜${label}＞`;
    case "［］":
      return `［${label}］`;
    default:
      return `${mark}${label}`;
  }
}

const PLACEHOLDER = /\{(本文|ブランド|型番|サイズ|素材|色|付属品|状態|補足)\}/gu;
/** A fact only the seller knows, left for them to fill in: 〔発送までの日数〕 (or an emptied 〔〕). */
export const SELLER_BLANK = /〔[^〕]{0,30}〕/u;

/** What each blank of the proposals asks for, with an example the seller can copy. */
const BLANK_HELP: Record<string, string> = {
  発送方法: "使っている発送方法(例: ゆうパケット、日本郵便の EMS)",
  発送までの日数: "注文から発送までの日数(例: 3日)",
  "shipping method": "使っている発送方法を英語で(例: Japan Post EMS、FedEx)",
  "handling days": "注文から発送までの日数を数字で(例: 3)",
};

/**
 * What to do about the 〔…〕 left in a text, in Japanese; null when none is left.
 * Says what goes in each blank, and that the 〔 〕 marks themselves go too.
 */
export function blankProblem(text: string): string | null {
  const blanks = [...new Set([...text.matchAll(new RegExp(SELLER_BLANK.source, "gu"))].map((m) => m[0]))];
  if (blanks.length === 0) return null;
  const parts = blanks.map((b) => {
    const name = b.slice(1, -1).trim();
    if (!name) return "中身のない〔〕が残っています。消してください";
    const help = BLANK_HELP[name];
    return help ? `${b}を${help}に書き換えてください` : `${b}をあなたのお店の内容に書き換えてください`;
  });
  return `${parts.join("。")}。〔 〕の記号も消してください(お店の名前を入れる場所ではありません)。`;
}

export function layoutFields(layout: string): LayoutField[] {
  return [...new Set([...layout.matchAll(PLACEHOLDER)].map((m) => m[1] as LayoutField))];
}

/** Line endings evened out; the seller's characters (全角／半角) are kept as written. */
function norm(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

// ---------------------------------------------------------------------------------------
// Reading a description into its parts
// ---------------------------------------------------------------------------------------

export interface DescriptionParts {
  /** The seller's own free text, lines in order. */
  body: string;
  /** Values found under a known heading or label ("サイズ：約18cm"), several joined by newlines. */
  fields: Partial<Record<SectionField, string>>;
  /** Labelled lines whose label is not a known field, kept as written. */
  extras: string[];
}

const CONDITION_LINE = /^【商品の状態】/u;

/**
 * Splits a description into the seller's free text and the facts in known sections: "【サイズ】"
 * followed by its lines, or "・サイズ：約18cm". The app's own condition line (【商品の状態】…)
 * is dropped: the condition is filled from what the seller chose. Lines equal to one of
 * `fixedLines` (a layout's own fixed text) are dropped, so tidying twice changes nothing.
 */
export function splitDescription(description: string, fixedLines: string[] = []): DescriptionParts {
  const fixed = new Set(fixedLines.map((l) => norm(l).trim()).filter(Boolean));
  const fields: Partial<Record<SectionField, string>> = {};
  const add = (f: SectionField, v: string) => {
    const value = v.trim();
    if (!value) return;
    const now = fields[f];
    if (now === undefined) fields[f] = value;
    else if (!now.split("\n").includes(value)) fields[f] = `${now}\n${value}`;
  };
  const body: string[] = [];
  const extras: string[] = [];
  let section: SectionField | "other" | null = null;
  for (const raw of norm(description).split("\n")) {
    const line = raw.trim();
    if (!line) {
      section = null;
      body.push("");
      continue;
    }
    if (CONDITION_LINE.test(line)) continue;
    // Headings first: a layout's own section headings are fixed lines too, but they say
    // which section the next lines belong to.
    const h = headingOf(line);
    if (h) {
      section = fieldOfLabel(h.label) ?? "other";
      if (section === "other" && !fixed.has(line)) body.push(line);
      continue;
    }
    if (fixed.has(line)) continue;
    if (section && section !== "other") {
      add(section, line);
      continue;
    }
    const l = labelLineOf(line);
    if (l) {
      const f = fieldOfLabel(l.label);
      if (f) {
        add(f, l.value);
        continue;
      }
      if (l.bullet) {
        extras.push(line);
        continue;
      }
    }
    body.push(line);
  }
  return { body: body.join("\n").replace(/\n{3,}/g, "\n\n").trim(), fields, extras };
}

// ---------------------------------------------------------------------------------------
// Filling a layout
// ---------------------------------------------------------------------------------------

export interface LayoutValues {
  body: string;
  fields: Partial<Record<SectionField, string>>;
  extras?: string[];
  /** The condition the seller chose, in its description words (conditionPhrase). */
  conditionPhrase: string | null;
  /**
   * Every condition grade's words (NEW_LISTING_CONDITIONS): a grade written by an earlier
   * tidy is read back from the 状態 section and must not stay next to the one chosen now.
   */
  conditionPhrases?: readonly string[];
}

/**
 * The description written in the shop's layout. A blank with nothing to put in it takes its
 * whole line away, and a section left with no line also loses its heading; nothing is made
 * up. Facts the layout has no place for go under 補足 when there is one, else after the
 * free text, so nothing the seller wrote is lost.
 */
export function fillLayout(layout: string, v: LayoutValues): string {
  const has = new Set(layoutFields(layout));
  const values: Partial<Record<LayoutField, string>> = { ...v.fields, 本文: v.body.trim() };
  // With a 状態 section the chosen condition leads it; without one, the app adds its own
  // 【商品の状態】 line at publish (buildBaseDescription), so it is not written here.
  const grades = new Set([...(v.conditionPhrases ?? []), ...(v.conditionPhrase ? [v.conditionPhrase] : [])]);
  const details = (v.fields.状態 ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !grades.has(l));
  values.状態 = [v.conditionPhrase ?? "", ...details].filter(Boolean).join("\n");
  const fieldsNoGrade = { ...v.fields, 状態: details.join("\n") || undefined };

  // Facts with no place of their own.
  const homeless: string[] = [...(v.extras ?? [])];
  for (const f of SECTION_FIELDS) {
    if (f === "補足") continue;
    const value = fieldsNoGrade[f];
    if (value && !has.has(f)) homeless.push(`・${f}：${value.split("\n").join(" / ")}`);
  }
  if (homeless.length > 0) {
    if (has.has("補足")) values.補足 = [values.補足, ...homeless].filter(Boolean).join("\n");
    else values.本文 = [values.本文, homeless.join("\n")].filter(Boolean).join("\n\n");
  }
  if (!has.has("本文") && values.本文) {
    // A layout without the seller's free text still keeps it, first.
    layout = `{本文}\n\n${layout}`;
  }

  const out: string[] = [];
  for (const block of norm(layout).split(/\n\s*\n/)) {
    const lines = block.split("\n");
    const kept: string[] = [];
    let blanks = 0;
    let filled = 0;
    for (const line of lines) {
      const names = [...line.matchAll(PLACEHOLDER)].map((m) => m[1] as LayoutField);
      if (names.length === 0) {
        kept.push(line);
        continue;
      }
      blanks += 1;
      const empty = names.some((n) => !(values[n] ?? "").trim());
      if (empty) continue;
      filled += 1;
      const alone = line.trim() === `{${names[0]}}` && names.length === 1;
      kept.push(
        line.replace(PLACEHOLDER, (_, n: LayoutField) => {
          const value = values[n]!.trim();
          return alone ? value : value.split("\n").join(" / ");
        }),
      );
    }
    // A section whose blanks are all empty goes, heading included.
    if (blanks > 0 && filled === 0) continue;
    const text = kept.join("\n").trim();
    if (text) out.push(text);
  }
  return out.join("\n\n");
}

/**
 * True when the description already states this condition on a line of its own (a layout's
 * 状態 section): the app then does not add its 【商品の状態】 line as well.
 */
export function statesConditionLine(description: string, phrase: string): boolean {
  return norm(description)
    .split("\n")
    .some((raw) => {
      const line = raw.trim().replace(/^[・\-●]\s*/u, "");
      const value = labelLineOf(line)?.value ?? line;
      return value === phrase || value.startsWith(`${phrase} /`) || value.startsWith(`${phrase}(`);
    });
}

// ---------------------------------------------------------------------------------------
// Layout text: rendering and checking
// ---------------------------------------------------------------------------------------

export interface LayoutSpec {
  style: LayoutStyle;
  /** Section fields in order; 本文 marks where the free text goes (first when absent). */
  order: LayoutField[];
  /** What each section is called; the field name when absent. */
  labels?: Partial<Record<SectionField, string>>;
  /** Fixed lines before the free text (a greeting the shop always uses). */
  opening?: string[];
}

export function renderLayout(spec: LayoutSpec): string {
  const order: LayoutField[] = spec.order.includes("本文") ? spec.order : ["本文", ...spec.order];
  const blocks: string[] = [];
  if (spec.opening?.length) blocks.push(spec.opening.join("\n"));
  let labelBlock: string[] = [];
  const flush = () => {
    if (labelBlock.length) blocks.push(labelBlock.join("\n"));
    labelBlock = [];
  };
  for (const f of order) {
    if (f === "本文") {
      flush();
      blocks.push("{本文}");
      continue;
    }
    const label = spec.labels?.[f] ?? f;
    if (spec.style.kind === "heading") blocks.push(`${headingText(spec.style.mark, label)}\n{${f}}`);
    else labelBlock.push(`${spec.style.bullet}${label}${spec.style.sep}{${f}}`);
  }
  flush();
  return blocks.join("\n\n");
}

export const LAYOUT_MAX_CHARS = 1000;

/** Problems with a layout before it is saved, in Japanese; empty when it can be saved. */
export function checkLayout(layout: string): string[] {
  const problems: string[] = [];
  const text = layout.trim();
  if (!text) return ["書き方を入力してください。"];
  if (text.length > LAYOUT_MAX_CHARS) problems.push(`書き方は${LAYOUT_MAX_CHARS}文字以内にしてください(今は${text.length}文字)。`);
  if (hasFourByteChar(text)) problems.push("絵文字などの特殊な文字は使えません(BASE が受け付けません)。");
  if (!layoutFields(text).includes("本文")) problems.push("商品ごとの説明を入れる場所 {本文} を入れてください。");
  const unknown = [...text.matchAll(/\{([^}]{1,10})\}/gu)].map((m) => m[1]!).filter((n) => !(LAYOUT_FIELDS as readonly string[]).includes(n));
  if (unknown.length) problems.push(`使えない差し込み項目があります: ${[...new Set(unknown)].map((n) => `{${n}}`).join(" ")}(使えるのは ${LAYOUT_FIELDS.map((f) => `{${f}}`).join(" ")})`);
  const blank = blankProblem(text);
  if (blank) problems.push(blank);
  return problems;
}

// ---------------------------------------------------------------------------------------
// Learning: from one pasted text, and from the shop's own descriptions
// ---------------------------------------------------------------------------------------

/**
 * A layout from a template or description the seller pastes. Known sections become blanks:
 * "【サイズ】" and its lines → "【サイズ】\n{サイズ}", "・素材：シルバー" → "・素材：{素材}".
 * Free text before the first section becomes {本文}; other sections (発送, 注意事項) are kept
 * word for word and returned apart as `closing`, the shop's 定型文. Null when the text has no
 * section the program recognises (nothing to learn but the words themselves).
 */
export function layoutFromSample(sample: string): { layout: string; closing: string; fields: LayoutField[] } | null {
  const lines = norm(sample).split("\n");
  const layoutBlocks: string[] = [];
  const closing: string[] = [];
  let current: string[] = [];
  let currentKind: "layout" | "closing" | null = null;
  let bodyAdded = false;
  let sawSection = false;
  let pendingFree = false;
  const flush = () => {
    if (current.length) (currentKind === "closing" ? closing : layoutBlocks).push(current.join("\n"));
    current = [];
    currentKind = null;
  };
  let inField: SectionField | null = null;
  let labelRun: string[] = [];
  const flushLabels = () => {
    if (labelRun.length) layoutBlocks.push(labelRun.join("\n"));
    labelRun = [];
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      inField = null;
      flushLabels();
      if (currentKind === "closing") current.push("");
      continue;
    }
    if (CONDITION_LINE.test(line)) continue;
    const h = headingOf(line);
    if (h) {
      flush();
      flushLabels();
      const f = fieldOfLabel(h.label);
      if (f) {
        if (!bodyAdded) {
          layoutBlocks.push("{本文}");
          bodyAdded = true;
        }
        sawSection = true;
        layoutBlocks.push(`${headingText(h.mark, h.label)}\n{${f}}`);
        inField = f;
      } else {
        inField = null;
        currentKind = "closing";
        current = [line];
      }
      continue;
    }
    if (inField) continue; // the sample's own value for that section
    if (currentKind === "closing") {
      current.push(line);
      continue;
    }
    const l = labelLineOf(line);
    const f = l ? fieldOfLabel(l.label) : null;
    if (l && f) {
      if (!bodyAdded) {
        layoutBlocks.push("{本文}");
        bodyAdded = true;
      }
      sawSection = true;
      labelRun.push(`${l.bullet}${l.label}${l.sep}{${f}}`);
      continue;
    }
    // Free text: the item's own words before any section; after the sections, the shop's.
    if (!sawSection) {
      pendingFree = true;
      continue;
    }
    flushLabels();
    closing.push(line);
  }
  flush();
  flushLabels();
  if (!sawSection) return null;
  if (!bodyAdded && pendingFree) layoutBlocks.unshift("{本文}");
  const layout = layoutBlocks.join("\n\n").replace(/\n{3,}/g, "\n\n").trim();
  return {
    layout: layoutFields(layout).includes("本文") ? layout : `{本文}\n\n${layout}`,
    closing: closing.join("\n").replace(/\n{3,}/g, "\n\n").trim(),
    fields: layoutFields(layout),
  };
}

interface Structure {
  style: LayoutStyle | null;
  order: SectionField[];
  freeFirst: boolean;
}

function structureOf(description: string): Structure {
  const order: SectionField[] = [];
  let style: LayoutStyle | null = null;
  let freeFirst = false;
  let seen = false;
  for (const raw of norm(description).replace(/<br\s*\/?>|<\/(?:p|div|li)>/gi, "\n").replace(/<[^>]+>/g, " ").split("\n")) {
    const line = raw.trim();
    if (!line || CONDITION_LINE.test(line)) continue;
    const h = headingOf(line);
    const f1 = h ? fieldOfLabel(h.label) : null;
    if (h && f1) {
      style ??= { kind: "heading", mark: h.mark };
      if (!order.includes(f1)) order.push(f1);
      seen = true;
      continue;
    }
    const l = labelLineOf(line);
    const f2 = l ? fieldOfLabel(l.label) : null;
    if (l && f2) {
      const bullet = (["・", "-", "●"] as const).find((b) => b === l.bullet) ?? "";
      style ??= { kind: "label", bullet, sep: l.sep === ":" ? ":" : "：" };
      if (!order.includes(f2)) order.push(f2);
      seen = true;
      continue;
    }
    if (!seen) freeFirst = true;
  }
  return { style, order, freeFirst };
}

/** The share of descriptions a section must appear in to be part of the learned layout. */
export const LEARN_MIN_SHARE = 0.3;
export const LEARN_MIN_DESCRIPTIONS = 3;

/**
 * The layout most of the shop's own descriptions follow, by counting: the heading style
 * they use most, the sections at least LEARN_MIN_SHARE of them have, in their usual order,
 * and whether the free text comes first. Null when there are too few descriptions or they
 * follow no layout.
 */
export function learnLayout(descriptions: string[]): { layout: string; descriptions: number; structured: number } | null {
  const usable = descriptions.filter((d) => d.trim());
  if (usable.length < LEARN_MIN_DESCRIPTIONS) return null;
  const structures = usable.map(structureOf).filter((s) => s.style && s.order.length > 0);
  if (structures.length < LEARN_MIN_DESCRIPTIONS) return null;

  const styleVotes = new Map<string, { style: LayoutStyle; n: number }>();
  for (const s of structures) {
    const key = JSON.stringify(s.style);
    const v = styleVotes.get(key) ?? { style: s.style!, n: 0 };
    v.n += 1;
    styleVotes.set(key, v);
  }
  const style = [...styleVotes.values()].sort((a, b) => b.n - a.n)[0]!.style;

  const needed = Math.max(2, Math.ceil(structures.length * LEARN_MIN_SHARE));
  const position = new Map<SectionField, number[]>();
  for (const s of structures) s.order.forEach((f, i) => position.set(f, [...(position.get(f) ?? []), i / Math.max(1, s.order.length - 1)]));
  const fields = [...position]
    .filter(([, at]) => at.length >= needed)
    .sort((a, b) => avg(a[1]) - avg(b[1]))
    .map(([f]) => f);
  if (fields.length === 0) return null;
  const freeFirst = structures.filter((s) => s.freeFirst).length * 2 >= structures.length;
  const order: LayoutField[] = freeFirst ? ["本文", ...fields] : [...fields, "本文"];
  return { layout: renderLayout({ style, order }), descriptions: usable.length, structured: structures.length };
}

function avg(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

// ---------------------------------------------------------------------------------------
// Proposals for a shop with no layout of its own
// ---------------------------------------------------------------------------------------

/**
 * What the parts are built on (checked 2026-12-21): buyers want the basic facts (size,
 * material, colour) stated concretely, the condition stated honestly with every flaw, and
 * what is included; noting cautions alongside the merits builds trust (日本郵便
 * ビジネス向けコラム「商品説明文の書き方」, メルカリShops「商品説明の基本構成」, eBay Seller
 * Centre "Describing your item"). Import duties are the buyer's, except where
 * eBay makes sellers in Japan prepay them (see ddp-compliance). Shipping method and days differ per
 * shop: left as 〔…〕 for the seller.
 */
const PROPOSAL_STYLES: LayoutStyle[] = [
  { kind: "heading", mark: "【】" },
  { kind: "heading", mark: "■" },
  { kind: "heading", mark: "◆" },
  { kind: "heading", mark: "▼" },
  { kind: "heading", mark: "＜＞" },
  { kind: "heading", mark: "［］" },
  { kind: "label", bullet: "・", sep: "：" },
  { kind: "label", bullet: "●", sep: "：" },
  { kind: "label", bullet: "-", sep: ":" },
];
const PROPOSAL_LABELS: Record<"サイズ" | "素材" | "状態" | "付属品", string[]> = {
  サイズ: ["サイズ", "サイズ(実寸)", "実寸サイズ"],
  素材: ["素材", "素材・材質", "材質"],
  状態: ["状態", "商品の状態", "コンディション"],
  付属品: ["付属品", "セット内容", "付属品・セット内容"],
};
const PROPOSAL_ORDERS: LayoutField[][] = [
  ["本文", "ブランド", "サイズ", "素材", "色", "状態", "付属品", "補足"],
  ["本文", "状態", "サイズ", "素材", "色", "ブランド", "付属品", "補足"],
  ["本文", "ブランド", "型番", "素材", "サイズ", "色", "付属品", "状態", "補足"],
  ["ブランド", "本文", "サイズ", "素材", "色", "状態", "付属品", "補足"],
];
const PROPOSAL_OPENINGS: string[][] = [
  [],
  ["ご覧いただきありがとうございます。"],
  ["数ある中からご覧いただき、ありがとうございます。"],
  ["当店の商品をご覧いただきありがとうございます。"],
  ["お品物の詳細は以下のとおりです。"],
];
const CLOSING_SHIPPING: string[][] = [
  ["【発送について】", "〔発送方法〕で発送します。", "ご入金の確認後、〔発送までの日数〕以内に発送します。"],
  ["■発送", "〔発送方法〕にてお届けします(追跡できます)。", "お支払いの確認から〔発送までの日数〕で発送します。"],
  ["◆お届けについて", "発送方法: 〔発送方法〕", "発送の目安: ご入金確認後〔発送までの日数〕"],
];
const CLOSING_NOTES: string[][] = [
  ["【ご注意】", "写真はできるだけ実物に近い色で撮影していますが、画面によって色の見え方が異なる場合があります。"],
  ["■ご確認ください", "中古品・ヴィンテージ品は、写真と説明に記載のない細かな使用感がある場合があります。気になる点はご購入前にお問い合わせください。"],
  ["◆注意事項", "サイズは平置きで測っています。多少の誤差はご了承ください。", "お使いの画面により、実物と色味が異なって見えることがあります。"],
  [],
];
const CLOSING_CONTACT: string[][] = [
  ["ご不明な点はお気軽にお問い合わせください。"],
  ["ご質問はお問い合わせフォームからどうぞ。できるだけ早くお返事します。"],
  ["気になることがあれば、ご購入前にお気軽にご連絡ください。"],
];

const EBAY_GREETING = ["Thank you for looking at this item.", "Thanks for visiting our store.", "Thank you for your interest in this item.", ""];
const EBAY_CONDITION = [
  "Please check the photos carefully; they are part of the description and show the actual item.",
  "All flaws we found are shown in the photos and described above.",
  "The item is exactly as pictured. Please see every photo for its condition.",
];
const EBAY_SHIPPING = [
  "Ships from Japan with tracking by 〔shipping method〕, within 〔handling days〕 business days after payment.",
  "Shipping: from Japan via 〔shipping method〕 with a tracking number. Handling time: 〔handling days〕 business days.",
  "We ship from Japan within 〔handling days〕 business days of payment, by 〔shipping method〕 with tracking.",
];
/** eBay's own suggested wording for buyers abroad (eBay Japan seller guidance). */
const EBAY_DUTIES = [
  "Import duties: where eBay requires sellers in Japan to prepay them (such as the United States), we ship with duties prepaid. For other countries, import duties, taxes, and charges are not included and are the buyer's responsibility.",
  "We prepay import duties where eBay requires it for items shipped from Japan. Elsewhere, import duties, taxes, and charges are not included in the price and are the buyer's responsibility.",
];
const EBAY_CONTACT = ["If you have any questions, please feel free to message us.", "Please contact us with any questions before purchase.", "Questions are welcome; we usually reply within one day."];

/** A small fixed hash (FNV-1a) so the same shop gets the same proposals every time. */
function hash32(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function pick<T>(list: readonly T[], seed: string, slot: string): T {
  return list[hash32(`${seed}:${slot}`) % list.length]!;
}

export interface LayoutProposal {
  /** BASE: the layout with blanks. */
  layout: string;
  /** BASE: the closing 定型文; 〔…〕 left for the seller. */
  closing: string;
  /** eBay: the English 定型文; 〔…〕 left for the seller. */
  ebay: string;
}

/**
 * Proposals for one shop, built from the parts above. The choice of each part comes from the
 * shop's own id, so a shop always sees its own proposals and other shops see other ones;
 * `variant` gives the next set (and lets the caller skip one another shop already uses).
 */
export function proposeLayouts(shopSeed: string, count = 3, variant = 0): LayoutProposal[] {
  const out: LayoutProposal[] = [];
  const seen = new Set<string>();
  for (let i = 0; out.length < count && i < count * 20; i++) {
    const seed = `${shopSeed}:${variant}:${i}`;
    const style = pick(PROPOSAL_STYLES, seed, "style");
    const labels = {
      サイズ: pick(PROPOSAL_LABELS.サイズ, seed, "l-size"),
      素材: pick(PROPOSAL_LABELS.素材, seed, "l-mat"),
      状態: pick(PROPOSAL_LABELS.状態, seed, "l-cond"),
      付属品: pick(PROPOSAL_LABELS.付属品, seed, "l-acc"),
    };
    const layout = renderLayout({ style, order: pick(PROPOSAL_ORDERS, seed, "order"), labels, opening: pick(PROPOSAL_OPENINGS, seed, "open") });
    const closing = [pick(CLOSING_SHIPPING, seed, "ship"), pick(CLOSING_NOTES, seed, "notes"), pick(CLOSING_CONTACT, seed, "contact")]
      .filter((b) => b.length > 0)
      .map((b) => b.join("\n"))
      .join("\n\n");
    const ebay = [pick(EBAY_GREETING, seed, "e-hi"), pick(EBAY_CONDITION, seed, "e-cond"), pick(EBAY_SHIPPING, seed, "e-ship"), pick(EBAY_DUTIES, seed, "e-duty"), pick(EBAY_CONTACT, seed, "e-contact")]
      .filter(Boolean)
      .join("\n\n");
    const key = `${layout}\u0000${closing}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ layout, closing, ebay });
  }
  return out;
}
