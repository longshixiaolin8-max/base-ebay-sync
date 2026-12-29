"use client";

/**
 * V2 直接出品, the screen's side: the choices the seller makes, shrinking photos in the browser
 * and sending them straight to storage, and the words for where publishing got to.
 *
 * The condition and target lists repeat @ai-ec/core's (new-listing.test.ts keeps them equal):
 * the screen imports nothing from core but types, so the page stays small.
 */

import { getSupabaseClient } from "./supabase-client";
import { within } from "./within";

export const LISTING_PHOTO_BUCKET = "listing-photos";
export const MAX_PHOTOS = 20;
/** Longest side after shrinking: sharp on a phone and on BASE. */
export const PHOTO_MAX_SIDE = 1600;
/** What storage takes (LISTING_PHOTO_MAX_BYTES in @ai-ec/core). At this side even pure noise,
 *  which shrinks worst, is 1.46 MB at the second quality below. */
export const PHOTO_MAX_BYTES = 1.5 * 1024 * 1024;

export const CONDITIONS = [
  { key: "new_sealed", label: "新品・未開封" },
  { key: "new_unused", label: "未使用" },
  { key: "like_new", label: "未使用に近い" },
  { key: "no_marks", label: "目立った傷や汚れなし" },
  { key: "minor_marks", label: "やや傷や汚れあり" },
  { key: "marks", label: "傷や汚れあり" },
  { key: "poor", label: "全体的に状態が悪い" },
  { key: "junk", label: "ジャンク品(動作未確認)" },
] as const;

/** The words each condition is written with in the description (the same as the server's). */
export const CONDITION_PHRASES: Record<(typeof CONDITIONS)[number]["key"], string> = {
  new_sealed: "新品・未開封",
  new_unused: "未使用",
  like_new: "未使用に近い",
  no_marks: "目立った傷や汚れなし",
  minor_marks: "やや傷や汚れあり",
  marks: "傷や汚れあり",
  poor: "全体的に状態が悪い",
  junk: "ジャンク品・動作未確認",
};

const CONDITION_HEADING = "【商品の状態】";

/** The condition the description's 【商品の状態】 line states, or null when it has none (or an unknown one). */
export function conditionInDescription(description: string): (typeof CONDITIONS)[number]["key"] | null {
  const line = description
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith(CONDITION_HEADING))
    .at(-1);
  if (!line) return null;
  const phrase = line.slice(CONDITION_HEADING.length).trim();
  const found = CONDITIONS.find((c) => CONDITION_PHRASES[c.key] === phrase);
  return found ? found.key : null;
}

/** The description without its 【商品の状態】 line (the shop's 書き方 is filled from the rest). */
export function withoutCondition(description: string): string {
  return description
    .split("\n")
    .filter((l) => !l.trim().startsWith(CONDITION_HEADING))
    .join("\n")
    .trim();
}

/** The description with its 【商品の状態】 line set to this condition (one line, at the end). */
export function withCondition(description: string, key: (typeof CONDITIONS)[number]["key"]): string {
  const body = withoutCondition(description);
  const line = `${CONDITION_HEADING}${CONDITION_PHRASES[key]}`;
  return body ? `${body}\n\n${line}` : line;
}

export const TARGETS = [
  { key: "both", label: "BASE と eBay", hint: "BASE と eBay にそれぞれ直接送ります(eBay へは英語の下書きを確認してから出品)。片方が止まっても、もう片方はそのまま進みます。" },
  { key: "base", label: "BASE のみ", hint: "BASE にだけ出品します。eBay を使っていなくても出品できます。" },
  { key: "ebay", label: "eBay のみ", hint: "BASE を通さず、写真を eBay に直接送って英語の下書きを作ります(eBay へは確認後に出品)。BASE を使っていなくても出品できます。" },
] as const;

export type ListingTarget = (typeof TARGETS)[number]["key"];

/** Which sales channels a target needs. */
export function targetChannels(target: ListingTarget): Array<"base" | "ebay"> {
  return target === "both" ? ["base", "ebay"] : [target];
}

/**
 * The first choice for a new listing: wherever the seller actually sells. A BASE-only seller
 * starts on 「BASE のみ」, an eBay-only one on 「eBay のみ」; unknown connections keep "both".
 */
export function defaultTarget(connected: { base: boolean; ebay: boolean } | null): ListingTarget {
  if (!connected) return "both";
  if (connected.base && !connected.ebay) return "base";
  if (connected.ebay && !connected.base) return "ebay";
  return "both";
}

/** The channels a target needs that are not connected yet, by name. */
export function missingChannels(target: ListingTarget, connected: { base: boolean; ebay: boolean } | null): string[] {
  if (!connected) return [];
  return targetChannels(target)
    .filter((c) => !connected[c])
    .map((c) => (c === "base" ? "BASE" : "eBay"));
}

export interface ListingProblem {
  field: "titleJa" | "descriptionJa" | "conditionKey" | "priceJpy" | "stock" | "target" | "photos";
  message: string;
}

export interface NewListing {
  id: string;
  status: "draft" | "publishing" | "published" | "failed";
  target: ListingTarget;
  titleJa: string;
  descriptionJa: string;
  conditionKey: string | null;
  priceJpy: number | null;
  stock: number;
  costJpy: number | null;
  photos: string[];
  /** Add the shop's BASE template (定型文) at the end of the description. */
  useTemplate: boolean;
  photoUrls?: Array<string | null>;
  onBase: boolean;
  imagesAdded: number;
  productId: string | null;
  lastError: string | null;
  editable: boolean;
  problems: ListingProblem[];
  updatedAt: string;
}

const FIELD_NAME: Record<ListingProblem["field"], string> = {
  photos: "写真",
  titleJa: "商品名",
  conditionKey: "商品の状態",
  priceJpy: "価格",
  stock: "在庫数",
  descriptionJa: "商品説明",
  target: "出品先",
};

/** Next to the button: which places on the form to see to, from the top of the form down. */
export function problemsText(problems: ListingProblem[]): string | null {
  const places = (Object.keys(FIELD_NAME) as Array<ListingProblem["field"]>).filter((f) => problems.some((p) => p.field === f));
  return places.length > 0 ? `まだ出品していません。ここを確かめてください: ${places.map((f) => FIELD_NAME[f]).join("・")}` : null;
}

/** The shop's fixed text (専用テンプレート), as /admin/templates returns it. */
export interface ListingTemplate {
  id: string;
  channel: "base" | "ebay";
  /** "" for every category (always "" for BASE). */
  ebayCategoryId: string;
  body: string;
  updatedAt: string;
}

/** 出品時点で eBay に必要な情報: what /admin/new-listings/{id}/ebay-check answers. */
export interface EbayReadiness {
  ok: boolean;
  /** What to change in the title, description or condition, in plain Japanese. */
  fixes: string[];
  /** Title words with no English yet. */
  words: string[];
  /** eBay's required item specifics still empty, with eBay's choices. */
  aspects: Array<{ name: string; selectionOnly: boolean; values: string[] }>;
  categoryId: string | null;
}

export type PublishResult =
  | { status: "published"; productId: string; ebay: "drafting" | "not_requested" | "waiting_for_ebay" }
  /** 「BASE と eBay」: one site through, the other failed or waiting; publishing again redoes only the other. */
  | { status: "partial"; productId: string; base: ChannelProgress; ebay: ChannelProgress }
  | { status: "continuing"; imagesAdded: number; photoCount: number };

export interface UploadSlot {
  path: string;
  token: string;
}

/** Fits `w`×`h` inside PHOTO_MAX_SIDE, never enlarging. */
export function fitSize(w: number, h: number, max = PHOTO_MAX_SIDE): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

/**
 * Shrinks a photo to a JPEG in the browser. Drawing it anew also drops what the camera wrote
 * into the file (location, device): only the picture is uploaded. The orientation the camera
 * recorded is applied first, so the photo is upright.
 */
export async function shrinkPhoto(file: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const { width, height } = fitSize(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("この端末では写真を縮小できませんでした。");
  ctx.fillStyle = "#ffffff"; // transparent PNG areas become white, not black
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  for (const quality of [0.86, 0.75, 0.6]) {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (blob && blob.size <= PHOTO_MAX_BYTES) return blob;
  }
  throw new Error("写真が大きすぎて縮小できませんでした。");
}

const PHOTO_WAIT_MS = 120_000;

/**
 * Uploads one shrunk photo straight to storage with the slot the server gave. False: refused there
 * for good. Throws when sending it again to the same place can help.
 */
export async function uploadPhoto(slot: UploadSlot, blob: Blob): Promise<boolean> {
  // A photo that never ends would keep the item from being listed.
  const { error } = await within(PHOTO_WAIT_MS, () =>
    getSupabaseClient().storage.from(LISTING_PHOTO_BUCKET).uploadToSignedUrl(slot.path, slot.token, blob, { contentType: "image/jpeg" }),
  );
  if (!error) return true;
  const { status, statusCode } = error as { status?: number; statusCode?: string };
  // The first try got through and only its answer was lost. Storage says so with HTTP 400 and "409".
  if (status === 409 || statusCode === "409" || /AlreadyExists$/.test(statusCode ?? "")) return true;
  if (status !== undefined && status < 500 && status !== 429 && status !== 423) return false;
  throw error;
}

/** Runs `work` over `items`, at most `limit` at a time, in order of start. */
export async function inBatches<T>(items: T[], limit: number, work: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      await work(items[i]!, i);
    }
  });
  await Promise.all(runners);
}

export interface ChannelProgress {
  state: "done" | "continuing" | "waiting" | "failed";
  message?: string;
}

/** One line per site for a 「BASE と eBay」 listing that is through on one site only. */
export function partialLines(r: Extract<PublishResult, { status: "partial" }>): string[] {
  const line = (site: string, p: ChannelProgress) =>
    p.state === "done"
      ? `${site}: 出品しました。`
      : p.state === "waiting"
        ? `${site}: 待機中です。${p.message ?? ""}`
        : `${site}: 止まりました。${p.message ?? ""}`;
  return [line("BASE", r.base), line("eBay", r.ebay)];
}

/** Where publishing got to, in a sentence. */
export function publishProgressText(r: PublishResult | null, photoCount: number, target: ListingTarget = "both"): string {
  if (target === "ebay") {
    if (!r) return "eBay に送る準備をしています…";
    if (r.status === "continuing") return `写真を eBay に送っています(${r.imagesAdded} / ${r.photoCount} 枚)…`;
    return `商品を登録し、写真 ${photoCount} 枚を eBay に送りました。eBay 用の英語の下書きを作っています(できあがると「確認待ち」に出ます)。`;
  }
  if (r?.status === "partial") return partialLines(r).join(" ");
  if (target === "both") {
    if (!r) return "BASE と eBay にそれぞれ送っています…";
    if (r.status === "continuing") return `写真を BASE と eBay に送っています(${r.imagesAdded} / ${r.photoCount})…`;
  }
  if (!r) return "BASE に登録しています…";
  if (r.status === "continuing") return `写真を BASE に送っています(${r.imagesAdded} / ${r.photoCount} 枚)…`;
  if (r.ebay === "waiting_for_ebay") return `BASE に出品しました(写真 ${photoCount} 枚)。eBay はまだ接続されていないため、接続すると eBay 用の下書きづくりが始まります。`;
  return r.ebay === "drafting"
    ? "BASE に出品しました。eBay 用の英語の下書きを作っています(できあがると「確認待ち」に出ます)。"
    : `BASE に出品しました(写真 ${photoCount} 枚)。`;
}

/**
 * 写真から下書き: what /admin/new-listings/{id}/photo-draft answers. Words only: the condition
 * and the price are never in it, and a brand or model number the AI only guessed from the look
 * of the item has already been removed on the server (it becomes a question instead).
 */
export interface PhotoDraft {
  kind: string;
  titleJa: string;
  descriptionJa: string;
  observationsJa: string[];
  /** Flaws the photos show: a hint for choosing the condition, never chosen for the seller. */
  visibleFlaws: string[];
  questions: Array<{ field: string; question: string }>;
  /** Facts read from a label in the photos or from the seller's notes. */
  known: Record<string, string>;
  skippedPhotos: number;
  overLimit: number;
}

/** Photos the draft reads (the first ones): the server's PHOTO_ANALYSIS_MAX_IMAGES. */
export const PHOTO_DRAFT_MAX_PHOTOS = 6;
/** The longest "わかっていること" the server takes. */
export const PHOTO_DRAFT_NOTES_MAX = 500;

/**
 * The draft's title and description go only into fields the seller left empty: what the seller
 * typed is never replaced unless they press "置き換える" for that field.
 */
export function fillEmptyFromDraft<F extends { titleJa: string; descriptionJa: string }>(fields: F, draft: Pick<PhotoDraft, "titleJa" | "descriptionJa">): F {
  return {
    ...fields,
    titleJa: fields.titleJa.trim() === "" && draft.titleJa.trim() !== "" ? draft.titleJa.trim() : fields.titleJa,
    descriptionJa: fields.descriptionJa.trim() === "" && draft.descriptionJa.trim() !== "" ? draft.descriptionJa.trim() : fields.descriptionJa,
  };
}

const ANSWER_LABELS: Record<string, string> = {
  brand: "ブランド",
  model: "型番",
  size: "サイズ",
  material: "素材",
  color: "色",
  authenticity: "購入先・確認できるもの",
  condition: "状態",
  accessories: "付属品",
};

/** 925 / SV925 / シルバー925 / スターリングシルバー, with or without "刻印あり" after it. */
const SILVER_925 =
  /^(?:(?:silver|シルバー|sv|銀|スターリング(?:シルバー)?|sterling(?: silver)?)\s*)?925(?:\s*(?:silver|シルバー|銀))?(?:\s*の?\s*刻印)?\s*(?:が|も)?\s*(?:ある|あり|有り|有|です|あります)?$|^(?:スターリングシルバー|sterling silver)$/iu;
const YES = /^(?:はい|ある|あり|有り|有|あります|yes|y|うん|した|しました|済み|済)$/iu;
const NO = /^(?:いいえ|ない|なし|無し|無|ありません|no|n|いや|していない|してない|未)$/iu;

/** "目立つ傷はありますか？" → "目立つ傷" (and the words for yes/no): null for other questions. */
function yesNoQuestion(question: string): { label: string; yes: string; no: string } | null {
  const q = question
    .normalize("NFKC")
    .replace(/\([^)]*\)/g, "")
    .replace(/[?。\s]+$/u, "")
    .trim();
  const has = q.match(/^(.+?)(?:は|が)(?:あります|ございます|見られます|ある)か$/u);
  if (has) return { label: has[1]!.trim(), yes: "あり", no: "なし" };
  const done = q.match(/^(.+?)(?:は|を)(?:しました|されています|済んでいます|済みです)か$/u);
  if (done) return { label: done[1]!.trim(), yes: "済み", no: "未確認" };
  return null;
}

export interface AnswerLines {
  lines: string[];
  /** Questions answered only "はい" / "いいえ" where that cannot be written into a description. */
  unclear: string[];
}

/**
 * The seller's answers as description lines, by plain rules (no AI):
 * - a silver hallmark ("925", "925ある", "SV925") is written the way shoppers search for it,
 *   "シルバー925(SV925)", as the material even when it was typed as the brand;
 * - a bare yes/no is written with the words of its question ("…はありますか？" + "ない" →
 *   "・…: なし"); when the question cannot carry it, the answer is left out and reported;
 * - everything else goes in as the seller wrote it.
 */
export function answerLines(answers: Array<{ field: string; answer: string; question?: string }>): AnswerLines {
  const lines: string[] = [];
  const unclear: string[] = [];
  for (const { field, answer, question } of answers) {
    const text = answer
      .normalize("NFKC")
      .trim()
      .replace(/\s*\n\s*/g, " ")
      .replace(/[。.]+$/u, "");
    if (!text) continue;
    let line: string;
    if (SILVER_925.test(text)) {
      line = "・素材: シルバー925(SV925)";
    } else if (YES.test(text) || NO.test(text)) {
      const yn = question ? yesNoQuestion(question) : null;
      if (!yn) {
        unclear.push(question ?? ANSWER_LABELS[field] ?? field);
        continue;
      }
      line = `・${yn.label}: ${YES.test(text) ? yn.yes : yn.no}`;
    } else {
      line = `・${ANSWER_LABELS[field] ?? "補足"}: ${text}`;
    }
    if (!lines.includes(line)) lines.push(line);
  }
  return { lines, unclear };
}

/**
 * The seller's answers to the draft's questions, added to the end of the description as
 * "・サイズ: …" lines (see answerLines). Blank answers are skipped; a line already in the
 * description is not added twice.
 */
export function appendAnswers(description: string, answers: Array<{ field: string; answer: string; question?: string }>): string {
  const lines = answerLines(answers).lines.filter((line) => !description.includes(line));
  if (lines.length === 0) return description;
  const base = description.replace(/\s+$/, "");
  return base === "" ? lines.join("\n") : `${base}\n\n${lines.join("\n")}`;
}

/** Why "list" or "save" stopped: answers were typed and not yet in the description (they are now, or cannot be). */
export function answersHeldText(result: "added" | "unclear", button: string): string {
  return result === "added"
    ? `写真の質問への答えを、説明に入れました。説明を確かめてから、もう一度「${button}」を押してください。`
    : "写真の質問への答えに、説明に書けないものがあります。「写真だけではわからないこと」で書き直すか、消してください。";
}

/** Same photos, same draft: kept in the tab so a reload does not ask the AI again. */
export function photoDraftCacheKey(listingId: string, photoPaths: string[]): string {
  return `photo-draft:${listingId}:${photoPaths.join(",")}`;
}
