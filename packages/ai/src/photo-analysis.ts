import { deniesHallmarkJa, statedHallmark, stripImageMetadata, withStatedHallmarkEn, withStatedHallmarkJa } from "@ai-ec/core";
import { z } from "zod";
import type { AIModelClient, PromptImage, PromptImageType } from "./model-client.js";

/**
 * Photo AI listing draft: from the seller's photos (and anything they typed), a draft of
 * the item's facts plus a Japanese text for BASE and an English text for eBay.
 *
 * The rule from the product spec this module exists to keep: "写真だけで判断できない情報は
 * 推測で確定せず、利用者に確認する". The model reports, for every fact, where it got it from;
 * this code -- not the prompt -- decides what counts as known:
 *  - "label": read from text, a tag, a logo or a model number visible in a photo.
 *  - "seller": stated in the seller's own notes.
 *  - "appearance": judged from how the item looks. Never treated as known.
 *  - "none": not determinable.
 * A brand or model number known only from appearance is removed outright (a wrong brand on
 * eBay is a counterfeit/VeRO problem, not a typo); for every kind of item it is never left in
 * a text. Which missing facts are then asked depends on the kind (KIND_RULES): size and
 * material for clothing, the edition and disc condition for a game, and so on. Hidden
 * defects are always asked. Price is not asked of the model at all: it comes from the
 * platform's own profit calculation from the seller's cost.
 */

export const PHOTO_ANALYSIS_MAX_IMAGES = 6;

const Evidence = z.enum(["label", "seller", "appearance", "none"]);
export type FactEvidence = z.infer<typeof Evidence>;

const Fact = z.object({
  value: z.string().nullable(),
  evidence: Evidence,
  /** Which photo (1-based) or note the value came from, in a few words. */
  source: z.string().nullable().optional(),
});

const CONDITIONS = ["new", "like_new", "used_excellent", "used_good", "used_fair", "for_parts"] as const;

/**
 * The kind of item, which decides what the seller is asked. The model only picks the kind;
 * this code decides the questions, so a game is never asked its material or a shirt its
 * platform. An unknown or invalid kind falls back to "other", which asks everything.
 */
export const ITEM_KINDS = ["media", "electronics", "clothing", "shoes", "bag", "jewelry", "watch", "tableware", "toy", "other"] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

type AskField = "brand" | "model" | "size" | "material";

interface KindRules {
  /** Facts worth asking for this kind when they are not known. */
  ask: readonly AskField[];
  /** Whether a known brand also needs proof it is genuine (counterfeits are common). */
  authenticity: boolean;
  /** Replaces the generic question for these fields. */
  questions: Partial<Record<AskField | "condition", string>>;
}

const KIND_RULES: Record<ItemKind, KindRules> = {
  media: {
    ask: ["model"],
    authenticity: false,
    questions: {
      model: "型番（パッケージやディスクの番号）と、通常版・限定版などの版を教えてください。",
      condition: "ディスクの傷、ケース・説明書・特典の有無、動作確認の有無を教えてください。",
    },
  },
  electronics: {
    ask: ["brand", "model"],
    authenticity: true,
    questions: { condition: "動作確認はしましたか？付属品（ケーブル・箱・説明書）と、写真に写っていない傷や不具合を教えてください。" },
  },
  clothing: {
    ask: ["brand", "size", "material"],
    authenticity: true,
    questions: {
      size: "サイズ表記（S・M・L など）と実寸（着丈・身幅・袖丈）を教えてください。",
      material: "素材（タグの表記）を教えてください。",
      condition: "写真に写っていない汚れ・ほつれ・におい（たばこ・ペットなど）はありますか？",
    },
  },
  shoes: {
    ask: ["brand", "size", "material"],
    authenticity: true,
    questions: {
      size: "サイズ（cm）を教えてください。",
      condition: "靴底のすり減り、中敷きの汚れ、においはありますか？",
    },
  },
  bag: {
    ask: ["brand", "size", "material"],
    authenticity: true,
    questions: {
      size: "縦・横・マチの実寸を教えてください。",
      condition: "内側の汚れ、角のすれ、におい、付属品（保存袋・ストラップ）の有無を教えてください。",
    },
  },
  jewelry: {
    ask: ["brand", "size", "material"],
    authenticity: true,
    questions: {
      size: "長さ（ネックレス・ブレスレット）または号数（指輪）を教えてください。",
      material: "素材の刻印（Silver 925・K18 など）はありますか？",
    },
  },
  watch: {
    ask: ["brand", "model", "size"],
    authenticity: true,
    questions: {
      size: "ケースの直径と、腕回りの長さを教えてください。",
      condition: "動いていますか？最後に電池交換・点検をした時期と、付属品（箱・保証書・余りコマ）を教えてください。",
    },
  },
  tableware: {
    ask: ["size"],
    authenticity: false,
    questions: {
      size: "直径・高さなどの実寸を教えてください。",
      condition: "欠け・ひび・貫入・修理跡はありますか？共箱の有無も教えてください。",
    },
  },
  toy: {
    ask: ["brand", "model"],
    authenticity: true,
    questions: { condition: "パーツ・付属品の欠品、箱の有無、日焼けやにおいはありますか？" },
  },
  other: { ask: ["brand", "model", "size", "material"], authenticity: true, questions: {} },
};

export const PhotoAnalysisRaw = z.object({
  kind: z.enum(ITEM_KINDS).catch("other"),
  facts: z.object({
    itemType: Fact,
    brand: Fact,
    model: Fact,
    color: Fact,
    material: Fact,
    size: Fact,
    condition: z.object({
      grade: z.enum(CONDITIONS).nullable(),
      evidence: Evidence,
      visibleFlaws: z.array(z.string()),
    }),
  }),
  /** Plain observations of what is visible, one per line, in Japanese. */
  observationsJa: z.array(z.string()),
  baseTitleJa: z.string().min(1),
  baseDescriptionJa: z.string().min(1),
  ebayTitleEn: z.string().min(1),
  ebayDescriptionEn: z.string().min(1),
  /** Things the seller must answer before listing, in Japanese. */
  questionsJa: z.array(z.object({ field: z.string(), question: z.string() })),
});
export type PhotoAnalysisRaw = z.infer<typeof PhotoAnalysisRaw>;

export type FactField = "itemType" | "brand" | "model" | "color" | "material" | "size";

export interface CheckedFact {
  value: string | null;
  evidence: FactEvidence;
  /** True only for label- or seller-sourced values. */
  known: boolean;
}

export interface PhotoListingDraft {
  kind: ItemKind;
  facts: Record<FactField, CheckedFact>;
  condition: { grade: (typeof CONDITIONS)[number] | null; known: boolean; visibleFlaws: string[] };
  observationsJa: string[];
  baseTitleJa: string;
  baseDescriptionJa: string;
  ebayTitleEn: string;
  ebayDescriptionEn: string;
  /** Every question the seller has to answer; deduplicated by field. */
  questions: Array<{ field: string; question: string }>;
  /** What this code changed in the model's answer, for the review screen and logs. */
  corrections: string[];
}

export const EBAY_TITLE_MAX = 80;

const SYSTEM_PROMPT = `You help a small Japanese shop list items. You look at the item's photos and
write listing drafts: Japanese for the shop's own store (BASE) and English for eBay.

Rules. Breaking any of them makes the draft unusable:
1. For every fact, report its evidence honestly:
   "label" = you read it from text, a tag, a logo or a model number visible in a photo;
   "seller" = the seller's notes say it; "appearance" = you judged it from how the item looks;
   "none" = you cannot tell. Use "appearance" whenever you did not literally read it.
2. Never name a brand or model number unless it is "label" or "seller". Looking like a brand
   is not evidence. Set value null and ask the seller instead.
3. Size and measurements: only from a visible size tag/ruler or the seller's notes. Otherwise
   null, and ask.
4. Never say an item is authentic or genuine. If the item has a brand, ask the seller how they
   know it is genuine (receipt, store, serial).
5. Condition: grade only what the photos show; list visible flaws. Never call it "new" unless
   the seller says so or it is visibly sealed/tagged. Ask about flaws the photos cannot show
   (smell, function, inside, back side).
6. The titles and descriptions may only use facts whose evidence is "label" or "seller", plus
   plain visible features (colour, shape, pattern). Write nothing about price or shipping.
7. eBay title: English, at most ${EBAY_TITLE_MAX} characters, the words buyers search for first.
8. Questions: short, polite Japanese, one per missing fact that a buyer of THIS kind of item
   would care about. Never ask what does not apply (a game has no material or clothing size).
9. kind: the one that fits best. media = games, CDs, DVDs, Blu-ray, books; electronics = devices,
   cameras, consoles; tableware = dishes, cups, pottery, lacquer, glass; toy = figures, toys,
   trading cards; otherwise clothing, shoes, bag, jewelry, watch, or other.
10. A hallmark or engraving (刻印) in the seller's notes is a fact they read on the item. If you
   cannot find it in the photos, the photos do not show it: use the seller's words, never write
   that it is missing, and do not ask about it.
11. Reply with one JSON object only, exactly the schema given. No markdown.`;

/** Image hosts whose photos are public product photos the sales channel shows to everyone. */
export const PUBLIC_PHOTO_HOSTS: readonly string[] = ["base-ec2.akamaized.net"];

const PHOTO_URL_TYPES: Record<string, PromptImageType> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
};

/**
 * A channel's public photo URL as a prompt image, or null when it is not one: https only, a
 * known product-photo host, and a known image extension. Google fetches it (BASE allows up to
 * 10 MB a photo; Google accepts up to 15 MB). The file is sent as the channel already serves it
 * to anyone: the 9 BASE photos checked on 2026-12-19 had no location data.
 */
export function publicPhotoImage(rawUrl: string, extraHosts: readonly string[] = []): PromptImage | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  const allowed = PUBLIC_PHOTO_HOSTS.includes(url.hostname) || extraHosts.includes(url.hostname);
  if (url.protocol !== "https:" || !allowed || url.username || url.password) return null;
  const ext = /\.([a-z]+)$/i.exec(url.pathname)?.[1]?.toLowerCase();
  const mimeType = ext ? PHOTO_URL_TYPES[ext] : undefined;
  return mimeType ? { mimeType, url: url.toString() } : null;
}

export interface PhotoAnalysisInput {
  /** Raw photo files as uploaded; metadata is stripped here before anything is sent. */
  photos?: Uint8Array[];
  /** Public photo URLs of a product already on a sales channel (e.g. BASE). Sent as URLs, never downloaded here. */
  photoUrls?: string[];
  /**
   * Hosts besides PUBLIC_PHOTO_HOSTS whose photoUrls may be sent: the app's own photo storage,
   * whose short-lived signed links the caller made itself (photos the browser already redrew,
   * so they carry no location or device data). Never a host taken from a request.
   */
  photoUrlHosts?: readonly string[];
  /** Whatever the seller typed (optional): brand, size, where bought, flaws... */
  sellerNotes?: string | null;
}

export interface PreparedPhotoPrompt {
  prompt: { system: string; user: string; images: PromptImage[] };
  /** Photos not sent: an upload that could not be cleaned (unknown format or damaged), or a URL that is not a public product photo. */
  skippedPhotos: number;
  /** Photos beyond PHOTO_ANALYSIS_MAX_IMAGES, not sent. */
  overLimit: number;
}

export function buildPhotoAnalysisPrompt(input: PhotoAnalysisInput): PreparedPhotoPrompt {
  const images: PromptImage[] = [];
  let skippedPhotos = 0;
  let overLimit = 0;
  for (const photo of input.photos ?? []) {
    if (images.length >= PHOTO_ANALYSIS_MAX_IMAGES) {
      overLimit++;
      continue;
    }
    const clean = stripImageMetadata(photo);
    if (!clean) {
      skippedPhotos++;
      continue;
    }
    images.push({ mimeType: clean.mimeType, data: clean.bytes });
  }
  for (const rawUrl of input.photoUrls ?? []) {
    const image = publicPhotoImage(rawUrl, input.photoUrlHosts);
    if (!image) {
      skippedPhotos++;
      continue;
    }
    if (images.length >= PHOTO_ANALYSIS_MAX_IMAGES) {
      overLimit++;
      continue;
    }
    images.push(image);
  }
  const notes = input.sellerNotes?.trim();
  const user = `${images.length} photo(s) of one item are attached, numbered 1-${images.length} in order.
Seller's notes: ${notes ? JSON.stringify(notes) : "(none)"}

Return exactly this JSON:
{
  "kind": ${ITEM_KINDS.map((k) => `"${k}"`).join("|")},
  "facts": {
    "itemType": {"value": string|null, "evidence": "label"|"seller"|"appearance"|"none", "source": string|null},
    "brand": {...same shape}, "model": {...}, "color": {...}, "material": {...}, "size": {...},
    "condition": {"grade": ${CONDITIONS.map((c) => `"${c}"`).join("|")}|null, "evidence": "label"|"seller"|"appearance"|"none", "visibleFlaws": string[]}
  },
  "observationsJa": string[],
  "baseTitleJa": string,
  "baseDescriptionJa": string,
  "ebayTitleEn": string,
  "ebayDescriptionEn": string,
  "questionsJa": [{"field": string, "question": string}]
}`;
  return { prompt: { system: SYSTEM_PROMPT, user, images }, skippedPhotos, overLimit };
}

export class PhotoAnalysisValidationError extends Error {
  constructor(readonly issues: z.ZodError) {
    super(`Photo analysis output did not match the schema: ${issues.message}`);
    this.name = "PhotoAnalysisValidationError";
  }
}

const KNOWN: ReadonlySet<FactEvidence> = new Set(["label", "seller"]);

const DEFAULT_QUESTIONS: Record<string, string> = {
  brand: "ブランド名がわかれば教えてください（タグやロゴの写真があれば追加してください）。",
  model: "型番・モデル名がわかれば教えてください。",
  size: "サイズ（または縦・横・高さなどの実寸）を教えてください。",
  material: "素材がわかれば教えてください。",
  authenticity: "正規品であることを確認できるもの（購入店・レシート・シリアル番号など）はありますか？",
  condition: "写真に写っていない傷・汚れ・におい・動作の不具合はありますか？",
};

/** Removes every case-insensitive occurrence of `word` and tidies the spacing left behind. */
function removeWord(text: string, word: string): string {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text
    .replace(new RegExp(escaped, "gi"), "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([,.、。])/g, "$1")
    .trim();
}

/**
 * Validates the model's answer and applies the rules in code. Throws
 * PhotoAnalysisValidationError when the answer is not the requested shape.
 */
export function checkPhotoAnalysis(raw: unknown, input: { sellerNotes?: string | null }): PhotoListingDraft {
  const parsed = PhotoAnalysisRaw.safeParse(raw);
  if (!parsed.success) throw new PhotoAnalysisValidationError(parsed.error);
  const a = parsed.data;
  const corrections: string[] = [];
  const hasNotes = Boolean(input.sellerNotes?.trim());

  let { baseTitleJa, baseDescriptionJa, ebayTitleEn, ebayDescriptionEn } = a;
  // What the seller wrote about hallmarks stands; not finding one in a photo proves nothing.
  const hallmark = statedHallmark("", input.sellerNotes ?? "");
  const hallmarkStated = hallmark?.state === "stated";
  const aboutHallmark = (text: string) => hallmarkStated && /刻印|ホールマーク/u.test(text);
  let observationsJa = a.observationsJa;
  if (hallmarkStated) {
    const before = [baseDescriptionJa, ebayDescriptionEn].join("\n");
    baseDescriptionJa = withStatedHallmarkJa(baseDescriptionJa, hallmark);
    ebayDescriptionEn = withStatedHallmarkEn(ebayDescriptionEn, hallmark, "plain");
    observationsJa = observationsJa.filter((o) => !deniesHallmarkJa(o));
    if (before !== [baseDescriptionJa, ebayDescriptionEn].join("\n") || observationsJa.length !== a.observationsJa.length) {
      corrections.push("hallmark: written as the seller stated it; the photos not showing it was not taken as its absence.");
    }
  }
  const rules = KIND_RULES[a.kind];
  // Fields that never apply to this kind: the model's own questions about them are dropped too.
  const notForKind = new Set<string>((["brand", "model", "size", "material"] as const).filter((f) => !rules.ask.includes(f)));
  if (!rules.authenticity) notForKind.add("authenticity");
  const questions = new Map<string, string>();
  for (const q of a.questionsJa) {
    if (notForKind.has(q.field)) {
      corrections.push(`question about ${q.field} dropped: it does not apply to ${a.kind}.`);
      continue;
    }
    if (aboutHallmark(q.question)) continue;
    if (!questions.has(q.field)) questions.set(q.field, q.question);
  }
  const ask = (field: AskField | "authenticity" | "condition") => {
    // This kind's own question wins over the model's wording: it lists everything a buyer of
    // this kind checks (for a game, the case and manual as well as the disc).
    const kindQuestion = field === "authenticity" ? undefined : rules.questions[field];
    if (kindQuestion && aboutHallmark(kindQuestion)) return;
    if (kindQuestion) questions.set(field, kindQuestion);
    else if (!questions.has(field)) questions.set(field, DEFAULT_QUESTIONS[field] ?? `${field}を教えてください。`);
  };

  const facts = {} as Record<FactField, CheckedFact>;
  for (const field of ["itemType", "brand", "model", "color", "material", "size"] as const) {
    const f = a.facts[field];
    let evidence = f.evidence;
    // "seller" is only possible when the seller actually wrote something.
    if (evidence === "seller" && !hasNotes) {
      evidence = "appearance";
      corrections.push(`${field}: the seller wrote no notes, so "seller" evidence was treated as appearance.`);
    }
    let value = f.value?.trim() || null;
    const known = value !== null && KNOWN.has(evidence);
    if (!known && value !== null && (field === "brand" || field === "model")) {
      // Never let a guessed brand or model number reach a listing, even inside the texts.
      corrections.push(`${field}: "${value}" was a guess from appearance; removed from the facts and texts.`);
      baseTitleJa = removeWord(baseTitleJa, value);
      baseDescriptionJa = removeWord(baseDescriptionJa, value);
      ebayTitleEn = removeWord(ebayTitleEn, value);
      ebayDescriptionEn = removeWord(ebayDescriptionEn, value);
      value = null;
    }
    if (!known && (field === "brand" || field === "model" || field === "size" || field === "material") && rules.ask.includes(field)) ask(field);
    facts[field] = { value, evidence, known };
  }

  if (facts.brand.known && rules.authenticity) ask("authenticity");
  const conditionKnown = a.facts.condition.grade !== null && KNOWN.has(a.facts.condition.evidence) && !(a.facts.condition.evidence === "seller" && !hasNotes);
  let grade = a.facts.condition.grade;
  if (grade === "new" && !conditionKnown) {
    grade = null;
    corrections.push('condition: "new" without the seller saying so or a visible seal/tag; cleared.');
  }
  // Photos never show everything (smell, function, the back), so this is always asked.
  ask("condition");

  if (ebayTitleEn.length > EBAY_TITLE_MAX) {
    const cut = ebayTitleEn.slice(0, EBAY_TITLE_MAX);
    ebayTitleEn = (cut.lastIndexOf(" ") > 40 ? cut.slice(0, cut.lastIndexOf(" ")) : cut).trim();
    corrections.push(`ebayTitleEn was longer than ${EBAY_TITLE_MAX} characters; shortened.`);
  }

  return {
    kind: a.kind,
    facts,
    condition: { grade, known: conditionKnown, visibleFlaws: a.facts.condition.visibleFlaws },
    observationsJa,
    baseTitleJa,
    baseDescriptionJa,
    ebayTitleEn,
    ebayDescriptionEn,
    questions: [...questions].map(([field, question]) => ({ field, question })),
    corrections,
  };
}

export interface PhotoAnalysisResult {
  draft: PhotoListingDraft;
  skippedPhotos: number;
  overLimit: number;
}

/** Throws when no photo could be cleaned: nothing is sent to the model in that case. */
export async function analyzeProductPhotos(client: AIModelClient, input: PhotoAnalysisInput): Promise<PhotoAnalysisResult> {
  const { prompt, skippedPhotos, overLimit } = buildPhotoAnalysisPrompt(input);
  if (prompt.images.length === 0) throw new Error("No photo in a supported format (JPEG, PNG, GIF, WebP) or public product-photo URL to analyze");
  const raw = await client.generateJson(prompt);
  return { draft: checkPhotoAnalysis(raw, input), skippedPhotos, overLimit };
}
