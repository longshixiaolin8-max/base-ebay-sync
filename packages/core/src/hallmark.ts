import { withoutKeywordLines } from "./keyword-lines.js";
import { translateJa } from "./rule-listing.js";

/**
 * Hallmarks and engravings (刻印) as the seller stated them in Japanese. The seller holds the
 * item and read the mark; a photo often cannot show it. So what the seller wrote goes into
 * the English as it is, and an AI that did not find the mark in the photos is taken to have
 * missed it, never as proof that there is none.
 */
export interface StatedHallmark {
  /** "stated": there is one. "none": the seller wrote there is none. "unclear": 不明 / 未確認. */
  state: "stated" | "none" | "unclear";
  /** As engraved: "925", "TIFFANY&Co.". Empty when the seller only wrote 刻印あり. */
  marks: string[];
  /** Part of what they wrote has no English here: the reader is sent to the Japanese text. */
  seeOriginal: boolean;
}

const WORD = "(?:刻印|ホールマーク)";
const LABEL = new RegExp(`^[\\s・\\-*●■◆⚫︎]*[^\\s:。]{0,8}${WORD}[^\\s:。]{0,4}\\s*:\\s*(.+)$`, "u");
const LATIN = "[A-Za-z0-9][A-Za-z0-9&.'®™+\\- ]*";
const OPEN = "[「『\"]?";
const CLOSE = "[」』\"]?";
const BEFORE = new RegExp(`((?:${OPEN}${LATIN}${CLOSE}\\s*[、,/・と]?\\s*)+)(?:の|という|と)?\\s*${WORD}`, "u");
const AFTER = new RegExp(`${WORD}(?:は|が|に|:|\\s)\\s*(.+)$`, "u");
const NONE = new RegExp(`${WORD}[^。、]{0,8}(?:なし|無し|無い|ない|ません)|^\\s*(?:なし|無し|ありません|ございません)\\s*$`, "u");
const UNCLEAR = /不明|未確認|判読|読めな|読み取れ|わかりません|分かりません|確認でき/u;
const MEASURE = /^(?:約?\d+(?:\.\d+)?(?:mm|cm|g|kg|m)|\d+(?:\.\d+)?(?:mm|cm|g|kg))$/i;

function clean(part: string): string {
  return part
    .replace(/[「」『』"]/g, " ")
    .replace(/\s*(?:の?刻印)?\s*(?:が|も)?\s*(?:あり(?:ます)?|有り|有|入り|ございます|です)?\s*$/u, "")
    .split(/\s+/)
    .filter((w) => w && !MEASURE.test(w))
    .join(" ");
}

/** What the seller wrote about hallmarks, or null when they wrote nothing. */
export function statedHallmark(titleJa: string, descriptionJa: string): StatedHallmark | null {
  const marks: string[] = [];
  let found = false;
  let seeOriginal = false;
  let state: StatedHallmark["state"] | null = null;
  const add = (text: string, labelled: boolean) => {
    for (const raw of text.split(/[、,/・]|」\s*「|」と「|(?<=[A-Za-z0-9.])と(?=[A-Za-z0-9「])/u)) {
      const part = clean(raw);
      if (!part) continue;
      if (/^[\x20-\x7e®™]+$/.test(part)) marks.push(part);
      else if (labelled) {
        const t = translateJa(part);
        if (t.untranslated.length === 0 && t.words.length > 0) marks.push(t.words.join(" "));
        else seeOriginal = true;
      }
    }
  };
  const text = `${titleJa}\n${withoutKeywordLines(descriptionJa)}`.normalize("NFKC");
  for (const line of text.split(/\r?\n|(?<=。)/)) {
    if (!/刻印|ホールマーク/u.test(line)) continue;
    const sentence = line.replace(/。\s*$/u, "");
    const label = LABEL.exec(sentence);
    const about = label ? label[1]! : sentence;
    if (UNCLEAR.test(about)) {
      state ??= "unclear";
      continue;
    }
    if (NONE.test(about)) {
      state ??= "none";
      continue;
    }
    found = true;
    if (label) add(label[1]!, true);
    else {
      const before = BEFORE.exec(sentence);
      const after = before ? null : AFTER.exec(sentence);
      if (before) add(before[1]!, false);
      else if (after) add(after[1]!, false);
    }
  }
  if (found) return { state: "stated", marks: [...new Set(marks)].slice(0, 8), seeOriginal };
  return state ? { state, marks: [], seeOriginal: false } : null;
}

/** "925, STERLING" for a "Hallmark:" line. `originalBelow`: the seller's Japanese follows in the same text. */
export function hallmarkEn(h: StatedHallmark, originalBelow: boolean): string {
  if (h.state === "none") return "None";
  if (h.state === "unclear") return "Not confirmed";
  const see = h.seeOriginal || h.marks.length === 0 ? (originalBelow ? " (see the Japanese text below)" : "") : "";
  return `${h.marks.length > 0 ? h.marks.join(", ") : "Yes"}${see}`;
}

const PLATED = /\b(?:\d{1,2}K|K\d{1,2})?(?:GP|GF|GEP|HGE|HGP|RGP)\b|plated|filled/i;
const GOLD_COATED = /メッキ|めっき|鍍金|ヴェルメイユ|ベルメイユ|バーメイル|vermeil|ゴールド|gold|金張/iu;
const GOLD_KARAT: Record<string, string> = { "750": "18k", "585": "14k", "417": "10k", "416": "10k" };

/**
 * Metal and purity a hallmark means by definition, for jewelry: 925 is sterling silver, K18
 * and 750 are 18k gold. Nothing when the marks disagree or name a plating; the colour of the
 * gold is not in the mark, so only the purity is given for it.
 */
export function metalFromHallmark(h: StatedHallmark | null, textJa: string): { metal?: string; purity?: string } {
  if (!h || h.marks.some((m) => PLATED.test(m))) return {};
  const found = new Map<string, { metal?: string; purity: string }>();
  for (const mark of h.marks) {
    const m = mark.toUpperCase().replace(/[\s.]/g, "");
    const karat = /^(?:K(10|12|14|18|20|21|22|24)|(10|12|14|18|20|21|22|24)KT?)$/.exec(m);
    const platinum = /^(?:PT|PLATINUM|PLAT)(850|900|950|999)$/.exec(m);
    const silver = /^(?:SV|S|SILVER|AG)(950|999)$/.exec(m);
    if (/^(?:(?:SV|S|SILVER|STERLING|AG)?925|925(?:SILVER|STERLING|S)|STERLING(?:SILVER)?)$/.test(m)) found.set("925", { metal: "Sterling Silver", purity: "925" });
    else if (karat) found.set(`${karat[1] ?? karat[2]}k`, { purity: `${karat[1] ?? karat[2]}k` });
    else if (GOLD_KARAT[m]) found.set(GOLD_KARAT[m]!, { purity: GOLD_KARAT[m]! });
    else if (platinum) found.set(`pt${platinum[1]}`, { metal: "Platinum", purity: platinum[1]! });
    else if (silver) found.set(`sv${silver[1]}`, { metal: "Silver", purity: silver[1]! });
  }
  if (found.size !== 1) return {};
  const [only] = [...found.values()];
  // A gilded silver piece carries 925 too: its purity is known, what to call the metal is not.
  return only!.metal === "Sterling Silver" && GOLD_COATED.test(textJa) ? { purity: only!.purity } : only!;
}

const MARK_EN = "(?:hallmarks?|stamps?|stamped|engravings?|engraved|markings?|maker's marks?)";
const DENIED_EN = new RegExp(
  `[^.!?;<>\\n]*(?:\\b(?:no|not|without|cannot|unable|unmarked)\\b|n't\\b)[^.!?;,<>\\n]{0,40}\\b${MARK_EN}\\b[^.!?;<>\\n]*[.!?;]?|[^.!?;<>\\n]*\\b${MARK_EN}\\b[^.!?;,<>\\n]{0,30}(?:\\b(?:not|none|unknown|absent|cannot)\\b|n't\\b)[^.!?;<>\\n]*[.!?;]?`,
  "gi",
);
const DENIED_JA = /[^。\n]*(?:刻印|ホールマーク)[^。\n]*(?:なし|無し|ありません|ない|見当たりません|見えません|確認できません|読み取れません|不明|未確認)[^。\n]*。?/gu;

/** Whether an AI's Japanese sentence says a mark is missing, unseen or unknown. */
export function deniesHallmarkJa(sentence: string): boolean {
  return new RegExp(DENIED_JA.source, "u").test(sentence);
}

function has(text: string, mark: string): boolean {
  const flat = (s: string) => s.replace(/&amp;/g, "&").toLowerCase().replace(/[^a-z0-9&]/g, " ").replace(/\s+/g, " ").trim();
  return ` ${flat(text)} `.includes(` ${flat(mark)} `);
}

/**
 * An AI-written English text brought in line with what the seller stated: a sentence denying
 * the mark goes, and the marks are added when the text does not carry them all.
 */
export function withStatedHallmarkEn(text: string, h: StatedHallmark | null, format: "html" | "plain"): string {
  if (!h) return text;
  const kept = h.state === "stated" ? text.replace(DENIED_EN, "").replace(/<(p|li)>\s*<\/\1>/g, "") : text;
  const said = h.marks.length > 0 ? h.marks.every((m) => has(kept, m)) : new RegExp(`\\b${MARK_EN}\\b`, "i").test(kept);
  if (said) return kept;
  const line = `Hallmark: ${hallmarkEn(h, false)}`;
  if (format === "plain") return `${kept.trimEnd()}\n${line}`;
  const safe = line.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return kept.includes("</ul>") ? kept.replace("</ul>", () => `<li>${safe}</li></ul>`) : `${kept}<p>${safe}</p>`;
}

/** The same for an AI-written Japanese text. */
export function withStatedHallmarkJa(text: string, h: StatedHallmark | null): string {
  if (h?.state !== "stated") return text;
  const kept = text.replace(DENIED_JA, "").replace(/\n{3,}/g, "\n\n").trimEnd();
  const said = h.marks.length > 0 ? h.marks.every((m) => has(kept.normalize("NFKC"), m)) : /刻印|ホールマーク/u.test(kept);
  return said ? kept : `${kept}\n・刻印: ${h.marks.length > 0 ? h.marks.join("、") : "あり"}`;
}
