"use client";

import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { apiErrorText, apiGet, apiPost, ApiError } from "@/lib/api-client";
import Link from "next/link";
import { answersHeldText, CONDITIONS, conditionInDescription, withCondition, withoutCondition } from "@/lib/new-listing";
import { EnglishDescriptionField } from "./EnglishDescriptionField";
import { PhotoDraftPanel, type PendingAnswers } from "@/components/products/PhotoDraftPanel";
import { changedMeanwhile, JAPANESE_KEYS, stockShown, stockTyped, typedOver, typedText, withKept, withoutSaved, type EditText, type KeptEdit } from "./kept-edit";
import { ChangedMeanwhile, RefusedByBase } from "./EditNotes";
import { farApart } from "./own-price";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import { typedYen } from "@/lib/order-extra";
import { typedNumber } from "@/lib/typed-number";

/** V2 一元管理: edit a product once here; it reaches BASE (Japanese) and eBay (English). */

const EBAY_TITLE_MAX = 80;

const FIELD_LABEL: Record<string, string> = {
  titleJa: "商品名(日本語)",
  descriptionJa: "商品説明(日本語)",
  priceJpy: "価格(円)",
  titleEn: "英語タイトル(eBay)",
  descriptionHtmlEn: "英語説明(eBay)",
  stock: "在庫数",
  images: "写真",
};

/** Fields a later "この変更の前に戻す" can put back. Stock is not one: sales move it on their own. */
const RESTORABLE = new Set(["titleJa", "descriptionJa", "priceJpy", "titleEn", "descriptionHtmlEn"]);

const TARGET_LABEL: Record<string, { text: string; tone: "ok" | "wait" | "bad" }> = {
  applied: { text: "反映済み", tone: "ok" },
  pending: { text: "反映待ち", tone: "wait" },
  failed: { text: "失敗", tone: "bad" },
  conflict: { text: "未反映(先に変更あり)", tone: "bad" },
};

const CHANNEL_LABEL: Record<string, string> = { base: "BASE", ebay: "eBay" };

interface ChangeTarget {
  channel: string;
  status: string;
  attempts: number;
  lastError: string | null;
  updatedAt: string;
}

interface ProductChange {
  id: string;
  source: string;
  actor: string;
  fields: Record<string, { before: unknown; after: unknown }>;
  createdAt: string;
  targets: ChangeTarget[];
}

interface EditResult {
  changeId: string | null;
  fields: Record<string, unknown>;
  base?: { status: string; message?: string };
  ebay?: { status: "queued" | "regenerating" | "not_listed" | "rechecking" | "redrafting" | "sellers_own" };
}

export interface EditableProduct {
  id: string;
  sku: string;
  sourceChannel?: string;
  title: string;
  descriptionJa: string;
  priceJpy: number;
  images?: string[];
  contentHash?: string;
}

export interface EditableDraft {
  titleEn: string;
  descriptionHtmlEn: string;
}

function serverCode(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  try {
    const parsed = JSON.parse(err.message) as { error?: unknown };
    return typeof parsed.error === "string" ? parsed.error : null;
  } catch {
    return null;
  }
}

function shortValue(v: unknown, key?: string): string {
  if (Array.isArray(v)) return `${v.length}枚`;
  if (typeof v === "number") return key === "stock" ? `${v.toLocaleString()}個` : `¥${v.toLocaleString()}`;
  const s = String(v ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return s.length > 90 ? `${s.slice(0, 90)}…` : s || "(空)";
}

/** One sentence per channel saying where the edit got to. */
export function describeEditResult(r: EditResult): string[] {
  const lines: string[] = [];
  if (r.base) {
    lines.push(
      r.base.status === "applied"
        ? "BASE に反映しました。"
        : r.base.status === "conflict"
          ? (r.base.message ?? "BASE 側で先に変更されていたため、上書きしませんでした。")
          : `BASE への反映に失敗しました。${r.base.message ?? ""} 下の履歴からやり直せます。`,
    );
  }
  if (r.ebay?.status === "queued") lines.push("eBay に送信しました(反映結果は下の履歴に出ます)。");
  if (r.ebay?.status === "regenerating") lines.push("新しい日本語から英語の出品文を作り直してから、eBay を更新します。");
  if (r.ebay?.status === "sellers_own") lines.push("eBay の英語は、お店が eBay で書いたままです。変えるときは、英語の欄を直して保存してください。");
  if (r.ebay?.status === "rechecking") lines.push("eBay の英語の下書きを、直した日本語からもう一度作ります(数分で「確認待ち」に出ます)。");
  if (r.ebay?.status === "redrafting") lines.push("直した日本語から、eBay の英語の文を作り直しています(ふつうは数分)。「承認」を押すまで eBay には出ません。");
  if (r.ebay?.status === "not_listed") lines.push("英語の下書きを更新しました(eBay にはまだ出品されていません)。");
  return lines;
}

export function ProductEditPanel({
  product,
  draft,
  ebayPublished,
  sellersOwnOnEbay = false,
  baseListed = false,
  baseGone = false,
  stock,
  kept,
  onSaved,
  onReread,
}: {
  product: EditableProduct;
  draft: EditableDraft | null;
  ebayPublished: boolean;
  /** On eBay, but made there by the seller and linked here: it keeps their English and photos. */
  sellersOwnOnEbay?: boolean;
  /** A product of this service's own that is also listed on BASE (sent there directly). */
  baseListed?: boolean;
  /** BASE says it does not have this item any more: the stock is this service's own. */
  baseGone?: boolean;
  /** Stock on hand in this service (BASE is its source); null when there is no record yet. */
  stock: number | null;
  /** Held by the page, which draws this panel anew each time it reads the product again. */
  kept: MutableRefObject<KeptEdit>;
  /** After a save: the outcome in a sentence, and whether every part of it went through. */
  /** `redrafting`: the English is being written again from what was just saved. */
  onSaved: (message: string, ok: boolean, redrafting?: boolean) => void;
  /** Reads the product again, for what BASE holds now. */
  onReread: () => void;
}) {
  const isBase = (product.sourceChannel ?? "base") === "base" && product.sku.startsWith("base-");
  // Listed from this service to eBay alone: no BASE item, this service holds the Japanese and the stock.
  const isApp = product.sourceChannel === "ebay" && product.sku.startsWith("app-");
  const ownsJapanese = isBase || isApp;
  const savedText: EditText = {
    titleJa: product.title,
    descriptionJa: product.descriptionJa,
    price: String(product.priceJpy),
    titleEn: draft?.titleEn ?? "",
    descriptionEn: draft?.descriptionHtmlEn ?? "",
  };
  const [start] = useState(() => withKept(savedText, kept.current));
  const [open, setOpen] = useState(() => Object.keys(kept.current.text).length > 0 || kept.current.stock !== null);
  const [titleJa, setTitleJa] = useState(start.titleJa);
  const [descriptionJa, setDescriptionJa] = useState(start.descriptionJa);
  const [price, setPrice] = useState(start.price);
  const [titleEn, setTitleEn] = useState(start.titleEn);
  const [descriptionEn, setDescriptionEn] = useState(start.descriptionEn);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string[] | null>(null);
  const [changes, setChanges] = useState<ProductChange[] | null>(null);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [stockInput, setStockInput] = useState(() => stockShown(stock, kept.current));
  const [savingStock, setSavingStock] = useState(false);
  /** Answers to the photo questions that are not in the description yet. */
  const pendingAnswers: PendingAnswers = useRef(null);
  /** Saved a moment ago: the product about to be read again holds it, so it is no longer "typed". */
  const justSaved = useRef<{ text: Array<keyof EditText>; stock: boolean }>({ text: [], stock: false });

  useEffect(() => setStockInput(stockShown(stock, kept.current)), [stock, kept]);

  // The shop's 書き方 (description layout), read when the form opens: the description can be
  // put into it here as on the listing screen.
  const [hasLayout, setHasLayout] = useState<boolean | null>(null);
  const [tidying, setTidying] = useState(false);
  const [tidyNote, setTidyNote] = useState<string | null>(null);
  const [beforeTidy, setBeforeTidy] = useState<string | null>(null);
  useEffect(() => {
    if (!open || !ownsJapanese || hasLayout !== null) return;
    apiGet<{ layout: { layout: string } | null }>("/admin/templates/layout")
      .then(({ layout }) => setHasLayout(layout !== null))
      .catch(() => setHasLayout(false));
  }, [open, ownsJapanese, hasLayout]);

  /** Puts `text` into the shop's 書き方 (rules, no AI); the condition line stays last. */
  async function fitLayout(text: string) {
    const key = conditionInDescription(text);
    setTidying(true);
    setTidyNote(null);
    try {
      const { description } = await apiPost<{ description: string }>("/admin/templates/layout/apply", {
        description: withoutCondition(text),
        conditionKey: key,
      });
      const next = key ? withCondition(description, key) : description;
      if (next === descriptionJa) {
        setTidyNote("もう書き方どおりです。");
      } else {
        setBeforeTidy(descriptionJa);
        setDescriptionJa(next);
        setTidyNote("お店の書き方に合わせました。内容を確かめてから保存してください。");
      }
    } catch (err) {
      setTidyNote(apiErrorText(err));
    } finally {
      setTidying(false);
    }
  }

  /** The AI's suggestion put in the form (not saved): the condition the seller chose is kept. */
  function applySuggestion(field: "titleJa" | "descriptionJa", value: string) {
    if (field === "titleJa") {
      setTitleJa(value);
      return;
    }
    const key = conditionInDescription(descriptionJa);
    const next = key ? withCondition(value, key) : value;
    if (hasLayout) {
      void fitLayout(next);
    } else {
      setBeforeTidy(descriptionJa);
      setDescriptionJa(next);
    }
  }

  // Photos the AI can be given: BASE's copies (made here and listed on BASE: the BASE item's).
  const draftPhotos = isBase ? (product.images?.length ?? 0) : isApp && baseListed ? Math.max(product.images?.length ?? 0, 1) : 0;

  const show = (text: EditText) => {
    setTitleJa(text.titleJa);
    setDescriptionJa(text.descriptionJa);
    setPrice(text.price);
    setTitleEn(text.titleEn);
    setDescriptionEn(text.descriptionEn);
  };

  // The product was read again (or its cost saved): what the seller is typing stays on top of it.
  // Only a new product or draft puts new text in, so the effect runs for those two alone.
  useEffect(() => {
    show(withKept(savedText, kept.current));
    justSaved.current.text = [];
  }, [product, draft]);

  const loadChanges = useCallback(async () => {
    try {
      const res = await apiGet<{ changes: ProductChange[] }>(`/admin/products/${product.id}/changes`);
      setChanges(res.changes);
    } catch {
      setChanges(null);
    }
  }, [product.id]);

  useEffect(() => {
    void loadChanges();
  }, [loadChanges]);

  const edit: Record<string, string | number> = {};
  if (ownsJapanese && titleJa.trim() !== product.title) edit.titleJa = titleJa;
  if (ownsJapanese && descriptionJa !== product.descriptionJa) edit.descriptionJa = descriptionJa;
  const typedPrice = typedYen(price);
  const priceProblem = ownsJapanese && (typedPrice === null || typedPrice === "invalid");
  if (ownsJapanese && typedPrice !== product.priceJpy) edit.priceJpy = typeof typedPrice === "number" ? typedPrice : NaN;
  if (draft && titleEn.trim() !== draft.titleEn) edit.titleEn = titleEn;
  if (draft && descriptionEn !== draft.descriptionHtmlEn) edit.descriptionHtmlEn = descriptionEn;
  const changedKeys = Object.keys(edit);
  // What each of them showed: the server refuses a field someone else has saved since.
  const seen = Object.fromEntries(
    Object.entries({ titleJa: product.title, descriptionJa: product.descriptionJa, priceJpy: product.priceJpy, titleEn: draft?.titleEn, descriptionHtmlEn: draft?.descriptionHtmlEn }).filter(([k]) => k in edit),
  );
  const typedStock = typedNumber(stockInput);
  const stockValid = typeof typedStock === "number" && Number.isInteger(typedStock) && typedStock <= 9999;
  const stockUnsaved = stockTyped(stock, typedStock);
  const stockChanged = stockUnsaved && stockValid;
  useUnsavedGuard(changedKeys.length > 0 || stockUnsaved);
  const typedNow = typedText({ titleJa, descriptionJa, price, titleEn, descriptionEn }, savedText);
  const movedKeys = changedMeanwhile({ text: typedNow, over: kept.current.over }, savedText);
  const refused = JAPANESE_KEYS.some((k) => k in typedNow) ? kept.current.refused : null;
  // After the effect above, which reads what was typed over the product as it was.
  useEffect(() => {
    const text = withoutSaved(typedNow, justSaved.current.text);
    kept.current = {
      text,
      over: typedOver(text, kept.current.over, savedText),
      refused: JAPANESE_KEYS.some((k) => k in text) ? kept.current.refused : null,
      stock: stock !== null && stockUnsaved && !justSaved.current.stock ? { seen: stock, typed: stockInput } : null,
    };
  });
  const writesBase = isBase && changedKeys.some((k) => k === "titleJa" || k === "descriptionJa" || k === "priceJpy");
  const writesEbay = ebayPublished && changedKeys.length > 0;

  async function save() {
    if (changedKeys.length === 0) return;
    if (pendingAnswers.current) return setError(answersHeldText(pendingAnswers.current(), "保存して反映"));
    if (priceProblem) return setError("価格は、円の数字で入れてください(例: 3500)。");
    const targets = [writesBase ? "BASE" : null, writesEbay ? "eBay" : null].filter(Boolean).join(" と ");
    const slip =
      typeof edit.priceJpy === "number" && farApart(edit.priceJpy, product.priceJpy)
        ? `\n\n価格が ¥${product.priceJpy.toLocaleString()} から ¥${edit.priceJpy.toLocaleString()} へ大きく変わります。打ち間違いがないか、確かめてください。`
        : "";
    if (targets && !window.confirm(`${targets} の商品ページを書き換えます。よろしいですか?\n\n変更: ${changedKeys.map((k) => FIELD_LABEL[k]).join("、")}${slip}`)) return;
    setSaving(true);
    setError(null);
    setResult(null);
    try {
      const r = await apiPost<EditResult>(`/admin/products/${product.id}/edit`, { ...edit, seen });
      const lines = describeEditResult(r);
      setResult(lines);
      // BASE did not take the Japanese: only here is it still whole (the history shows its start).
      const held = isBase && r.base && r.base.status !== "applied" ? r.base.status : null;
      const saved = (Object.keys(savedText) as Array<keyof EditText>).filter((k) => !held || !(JAPANESE_KEYS as readonly string[]).includes(k));
      justSaved.current.text = saved;
      kept.current = {
        ...kept.current,
        text: withoutSaved(kept.current.text, saved),
        over: withoutSaved(kept.current.over, saved),
        refused: held ? { why: held === "conflict" ? "conflict" : "failed", hash: product.contentHash ?? null } : null,
      };
      // The page reloads the product after this, so the outcome goes out in the notice too.
      onSaved(lines.join(" ") || "変更を保存しました。", !r.base || r.base.status === "applied", r.ebay?.status === "redrafting");
      await loadChanges();
    } catch (err) {
      setError(apiErrorText(err));
      // Read again: what was typed stays, with the other text shown beside it.
      if (serverCode(err) === "changed_meanwhile") onSaved(apiErrorText(err), false);
    } finally {
      setSaving(false);
    }
  }

  /** V2 履歴・復元: puts each field this change made back to what it was before. */
  async function restore(c: ProductChange) {
    const lines = Object.entries(c.fields)
      .filter(([k]) => RESTORABLE.has(k))
      .map(([k, d]) => `${FIELD_LABEL[k] ?? k}: ${shortValue(d.after, k)} → ${shortValue(d.before, k)}`);
    if (!window.confirm(`この変更の前の内容に戻します。\n\n${lines.join("\n")}\n\nBASE・eBay にも反映します。よろしいですか?`)) return;
    setRetrying(c.id);
    setError(null);
    try {
      const r = await apiPost<EditResult>(`/admin/products/${product.id}/changes/${c.id}/restore`, {});
      const text = describeEditResult(r);
      setResult(["変更の前の内容に戻しました。", ...text]);
      if (r.base?.status === "applied" || r.ebay) onSaved(text.join(" "), r.base?.status === "applied", r.ebay?.status === "redrafting");
      await loadChanges();
    } catch (err) {
      setError(apiErrorText(err));
    } finally {
      setRetrying(null);
    }
  }

  /** V2 一元管理: stock goes to BASE first, then here, then eBay. Refused if it moved meanwhile. */
  async function saveStock() {
    if (stock === null || !stockChanged || typeof typedStock !== "number") return;
    const next = typedStock;
    const to = isApp || baseGone ? (ebayPublished ? "このサービスと eBay" : "このサービス") : ebayPublished ? "BASE と eBay" : "BASE";
    if (!window.confirm(`${to} の在庫数を ${stock}個 → ${next}個 に変えます。よろしいですか?`)) return;
    setSavingStock(true);
    setError(null);
    setResult(null);
    try {
      const r = await apiPost<EditResult & { quantity?: number }>(`/admin/products/${product.id}/stock`, { seen: stock, stock: next });
      const lines = describeEditResult(r);
      if (r.base?.status === "applied") lines[0] = `在庫数を ${r.quantity ?? next}個 にしました(BASE に反映済み)。`;
      if (r.base?.status === "failed") lines[0] = `BASE への在庫の反映に失敗しました。在庫数は変わっていません。${r.base.message ?? ""}`;
      if (!r.base) lines.unshift(`在庫数を ${r.quantity ?? next}個 にしました。`);
      setResult(lines);
      justSaved.current.stock = true;
      kept.current = { ...kept.current, stock: null };
      onSaved(lines.join(" ") || "在庫数を保存しました。", !r.base || r.base.status === "applied");
      await loadChanges();
    } catch (err) {
      setError(apiErrorText(err));
      // The number on screen is out of date: reload it so the next try starts from the real one.
      if (serverCode(err) === "stock_changed") onSaved(apiErrorText(err), false);
    } finally {
      setSavingStock(false);
    }
  }

  async function retry(changeId: string) {
    setRetrying(changeId);
    setError(null);
    try {
      const r = await apiPost<EditResult>(`/admin/products/${product.id}/changes/${changeId}/retry`, {});
      setResult(describeEditResult(r));
      if (r.base?.status === "applied") onSaved(describeEditResult(r).join(" "), true);
      await loadChanges();
    } catch (err) {
      setError(apiErrorText(err));
    } finally {
      setRetrying(null);
    }
  }

  return (
    <section className="card card-pad product-edit">
      <div className="section-eyebrow" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", textTransform: "none" }}>
        <span>商品を編集(BASE・eBay へ反映)</span>
        {!open && (
          <button type="button" className="secondary" onClick={() => setOpen(true)}>
            編集する
          </button>
        )}
      </div>
      <p className="inventory-detail-hint" style={{ marginTop: "0.2rem" }}>
        {isApp && baseListed
          ? "このサービスで作って BASE に出品した商品です。日本語・価格・在庫はここで管理し、BASE に反映されます。eBay の英語の出品文も、直した日本語から作り直します。"
          : isApp
            ? "この商品は BASE を通さず eBay に出品したものです。日本語・価格・在庫はこのサービスで管理し、eBay に反映されます(日本語を直すと英語の出品文を作り直します)。"
            : "ここで直すと、日本語は BASE に、英語は eBay にそのまま反映されます。BASE 側で先に変更されていた場合は上書きしません。"}
      </p>
      {sellersOwnOnEbay && (
        <p className="inventory-detail-hint">
          eBay のほうは、お店が eBay で作った出品です。このサービスから自動で送るのは在庫と、BASE で値段を変えたときの値段だけで(価格の自動調整をオンにしているときは、その値段も)、英語・写真は変えません。ここに出ている英語はこのサービスの下書きです。直して保存した欄だけ、eBay に入ります。
        </p>
      )}

      {open && (
        <div className="product-edit-form">
          {ownsJapanese && draftPhotos > 0 && (
            <PhotoDraftPanel
              variant="product"
              draftUrl={`/admin/products/${product.id}/photo-draft`}
              cacheKey={`product-draft:${product.id}:${(product.images ?? []).join(",")}`}
              photoCount={draftPhotos}
              disabled={saving || tidying}
              titleJa={titleJa}
              descriptionJa={descriptionJa}
              beforeDraft={async () => true}
              onFillEmpty={() => undefined}
              onReplace={applySuggestion}
              pending={pendingAnswers}
            />
          )}
          {ownsJapanese ? (
            <fieldset>
              <legend>{isBase ? "BASE(日本語)" : "日本語(このサービスで管理)"}</legend>
              <label className="specifics-field">
                <span>商品名</span>
                <input type="text" value={titleJa} onChange={(e) => setTitleJa(e.target.value)} />
              </label>
              {movedKeys.includes("titleJa") && <ChangedMeanwhile now={savedText.titleJa} onUse={() => setTitleJa(savedText.titleJa)} />}
              <label className="specifics-field">
                <span>価格(円)</span>
                <input type="text" inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value)} />
              </label>
              {movedKeys.includes("price") && <ChangedMeanwhile now={savedText.price} onUse={() => setPrice(savedText.price)} />}
              <label className="specifics-field">
                <span>商品の状態</span>
                <select
                  value={conditionInDescription(descriptionJa) ?? ""}
                  onChange={(e) => {
                    const key = e.target.value as (typeof CONDITIONS)[number]["key"];
                    if (key) setDescriptionJa(withCondition(descriptionJa, key));
                  }}
                >
                  <option value="" disabled>
                    選んでください(説明に書かれていません)
                  </option>
                  {CONDITIONS.map((c) => (
                    <option key={c.key} value={c.key}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>
              <p className="inventory-detail-hint">
                選ぶと、説明の最後の「【商品の状態】」の行が変わります。eBay の状態(新品・中古など)もこの行から決まります。
              </p>
              <label className="specifics-field">
                <span>商品説明</span>
                <textarea rows={5} value={descriptionJa} onChange={(e) => setDescriptionJa(e.target.value)} />
              </label>
              {movedKeys.includes("descriptionJa") && <ChangedMeanwhile now={savedText.descriptionJa} onUse={() => setDescriptionJa(savedText.descriptionJa)} />}
              <div className="product-edit-tidy">
                {hasLayout ? (
                  <button type="button" className="secondary" disabled={tidying || saving} onClick={() => void fitLayout(descriptionJa)}>
                    {tidying ? "合わせています…" : "お店の書き方に合わせる"}
                  </button>
                ) : hasLayout === false ? (
                  <span className="inventory-detail-hint">
                    説明の書き方(見出しや並び)を <Link href="/templates">定型文</Link> で作ると、ここでボタン1つで合わせられます。
                  </span>
                ) : null}
                {beforeTidy !== null && beforeTidy !== descriptionJa && (
                  <button
                    type="button"
                    className="ghost"
                    onClick={() => {
                      setDescriptionJa(beforeTidy);
                      setBeforeTidy(null);
                      setTidyNote(null);
                    }}
                  >
                    元に戻す
                  </button>
                )}
              </div>
              {tidyNote && <p className="inventory-detail-hint">{tidyNote}</p>}
            </fieldset>
          ) : null}

          {ownsJapanese && stock !== null ? (
            <fieldset className="product-edit-stock">
              <legend>在庫数</legend>
              <div className="product-edit-stock-row">
                <label className="specifics-field">
                  <span>今 {stock}個</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    aria-label="新しい在庫数"
                    value={stockInput}
                    onChange={(e) => setStockInput(e.target.value)}
                  />
                </label>
                <button type="button" className="secondary" disabled={savingStock || saving || !stockChanged} onClick={() => void saveStock()}>
                  {savingStock ? "反映中..." : "在庫を保存"}
                </button>
              </div>
              <p className="inventory-detail-hint">
                {typedStock !== null && !stockValid
                  ? "0〜9999 の整数で入れてください。"
                  : isApp
                    ? `在庫は上の内容とは別に、このボタンで保存${ebayPublished ? "し、eBay に反映" : ""}します。売れて数が変わっていたら保存せずにお知らせします。`
                    : `在庫は上の内容とは別に、このボタンで BASE${ebayPublished ? "・eBay" : ""} に反映します。売れて数が変わっていたら保存せずにお知らせします。`}
              </p>
            </fieldset>
          ) : null}

          {ownsJapanese ? null : (
            <p className="inventory-detail-hint">この商品は BASE の商品ではないため、日本語の内容と在庫数はここでは編集できません。</p>
          )}

          {draft ? (
            <fieldset>
              <legend>eBay(英語){ebayPublished ? "" : " ・ 未出品"}</legend>
              <label className="specifics-field">
                <span>
                  タイトル{" "}
                  <small style={{ color: titleEn.trim().length > EBAY_TITLE_MAX ? "var(--danger)" : "var(--fg-subtle)" }}>
                    {titleEn.trim().length}/{EBAY_TITLE_MAX}
                  </small>
                </span>
                <input type="text" value={titleEn} onChange={(e) => setTitleEn(e.target.value)} />
              </label>
              {movedKeys.includes("titleEn") && <ChangedMeanwhile now={savedText.titleEn} onUse={() => setTitleEn(savedText.titleEn)} />}
              <EnglishDescriptionField value={descriptionEn} onChange={setDescriptionEn} />
              {movedKeys.includes("descriptionEn") && <ChangedMeanwhile now={savedText.descriptionEn} onUse={() => setDescriptionEn(savedText.descriptionEn)} />}
              {(edit.titleJa !== undefined || edit.descriptionJa !== undefined) && edit.titleEn === undefined && edit.descriptionHtmlEn === undefined && ebayPublished && (
                <p className="inventory-detail-hint">日本語だけを直した場合、英語(以前に手で直した英語も含む)は新しい日本語から作り直してから eBay に反映します。</p>
              )}
            </fieldset>
          ) : (
            <p className="inventory-detail-hint">英語の出品文はまだ作成されていないため、eBay 向けの内容は編集できません。</p>
          )}

          {refused && <RefusedByBase why={refused.why} arrived={refused.hash !== null && product.contentHash !== undefined && product.contentHash !== refused.hash} onReread={onReread} />}
          <div className="settings-form-actions">
            <button type="button" disabled={saving || changedKeys.length === 0} onClick={() => void save()}>
              {saving ? "反映中..." : changedKeys.length === 0 ? "変更はありません" : `${changedKeys.length}項目を保存して反映`}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={saving}
              onClick={() => {
                if ((changedKeys.length > 0 || pendingAnswers.current) && !window.confirm("保存していない変更があります。閉じると消えます。よろしいですか？")) return;
                show(savedText);
                setOpen(false);
                setError(null);
              }}
            >
              閉じる
            </button>
          </div>
        </div>
      )}

      {error && (
        <p className="auth-error" role="alert">
          {error}
        </p>
      )}
      {result && result.length > 0 && (
        <div className="product-edit-result" role="status">
          {result.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      )}

      {changes && changes.length > 0 && (
        <div className="product-edit-history">
          <div className="section-eyebrow" style={{ marginTop: "0.8rem" }}>
            変更履歴
          </div>
          {changes.map((c) => (
            <div key={c.id} className="product-edit-change">
              <div className="product-edit-change-head">
                <span>
                  {new Date(c.createdAt).toLocaleString("ja-JP", { dateStyle: "short", timeStyle: "short" })} ・ {c.source === "admin" ? "管理画面" : c.source === "base" ? "BASE で変更" : c.source.toUpperCase()}
                  {c.actor && c.source !== "base" ? ` ・ ${c.actor}` : ""}
                </span>
                <span className="product-edit-targets">
                  {c.targets.length === 0 && c.source === "admin" && <span className="badge">下書きのみ</span>}
                  {c.targets.map((t) => {
                    const label = TARGET_LABEL[t.status] ?? { text: t.status, tone: "wait" as const };
                    return (
                      <span key={t.channel} className={`badge product-edit-badge-${label.tone}`} title={t.lastError ?? undefined}>
                        {CHANNEL_LABEL[t.channel] ?? t.channel}: {label.text}
                      </span>
                    );
                  })}
                </span>
              </div>
              <ul>
                {Object.entries(c.fields).map(([k, d]) => (
                  <li key={k}>
                    {FIELD_LABEL[k] ?? k}: {shortValue(d.before, k)} → {shortValue(d.after, k)}
                  </li>
                ))}
              </ul>
              {c.targets
                .filter((t) => (t.status === "failed" || t.status === "conflict") && t.lastError)
                .map((t) => (
                  <p key={t.channel} className="product-edit-error">
                    {t.lastError!.startsWith(CHANNEL_LABEL[t.channel] ?? t.channel) ? t.lastError : `${CHANNEL_LABEL[t.channel] ?? t.channel}: ${t.lastError}`}
                  </p>
                ))}
              <div className="product-edit-change-actions">
                {!("stock" in c.fields) && c.targets.some((t) => t.channel === "base" && t.status === "failed") && (
                  <button type="button" className="secondary" disabled={retrying === c.id} onClick={() => void retry(c.id)}>
                    {retrying === c.id ? "やり直し中..." : "BASE への反映をやり直す"}
                  </button>
                )}
                {Object.keys(c.fields).some((k) => RESTORABLE.has(k)) && (c.targets.length === 0 || c.targets.some((t) => t.status === "applied")) && (
                  <button type="button" className="ghost" disabled={retrying !== null} onClick={() => void restore(c)}>
                    {retrying === c.id ? "戻しています..." : "この変更の前に戻す"}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
