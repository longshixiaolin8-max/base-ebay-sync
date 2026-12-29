"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { apiErrorText, apiGet, apiPatch, apiPost } from "@/lib/api-client";
import { aspectLabel, aspectWord } from "@/lib/aspect-label";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import { Card } from "@/components/ui/Card";
import { answerShown, answersToSave, askedOptions, hasUnsavedAnswers, withoutSent, type TypedAnswers } from "./hold-answers";

/** One product the V14.4 rule engine could not list and AI did not complete. */
export interface ListingHold {
  productId: string;
  /** On sale on eBay: what waits is a change, not the listing. */
  live?: boolean;
  sku: string;
  title: string;
  image?: string | null;
  gaps: string[];
  gapLabels: string[];
  missingAspects: string[];
  ebayCategoryId?: string | null;
  /** What the merchant already entered for this product (kept across BASE imports). */
  merchantAspects?: Record<string, string>;
  /** eBay's own choices per missing aspect; empty values = free text (or not cached yet). */
  aspectOptions?: AspectOption[];
  reason: "needs_merchant" | "ai_unavailable" | "ai_failed" | string;
  updatedAt: string;
}

export interface AspectOption {
  name: string;
  selectionOnly: boolean;
  values: string[];
}

const REASON_LABELS: Record<string, string> = {
  needs_merchant: "BASEの商品情報の追記が必要です",
  ai_unavailable: "商品情報だけでは決まらない項目があります",
  ai_failed: "AIでも補えませんでした",
};

/** Holds whose only problem is eBay's required item specifics. */
export function aspectOnlyHolds(holds: readonly ListingHold[]): ListingHold[] {
  return holds.filter((h) => h.gaps.length > 0 && h.gaps.every((g) => g === "missing_required_aspects"));
}

/** The products waiting for a fact, and the ways to answer. */
export function useListingHolds(enabled: boolean, onNotify: (message: string) => void) {
  const [holds, setHolds] = useState<ListingHold[]>([]);
  const [loaded, setLoaded] = useState(false);
  /** The list could not be read: an empty one says nothing then. */
  const [failed, setFailed] = useState(false);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [estimateOn, setEstimateOn] = useState<boolean | null>(null);
  const [enabling, setEnabling] = useState(false);
  const [typed, setTyped] = useState<TypedAnswers>({});
  useUnsavedGuard(holds.some((h) => hasUnsavedAnswers(h, typed)));

  const load = useCallback(async () => {
    try {
      setHolds((await apiGet<{ holds: ListingHold[] }>("/admin/listing-holds")).holds);
      setFailed(false);
    } catch (err) {
      setFailed(true);
      onNotify(`確認待ち一覧を読み込めませんでした: ${apiErrorText(err)}`);
    } finally {
      setLoaded(true);
    }
  }, [onNotify]);

  useEffect(() => {
    if (!enabled) return;
    void load();
    apiGet<{ policy: { estimateRequiredAspects?: boolean } }>("/admin/tenant/auto-publish")
      .then((r) => setEstimateOn(r.policy.estimateRequiredAspects === true))
      .catch(() => setEstimateOn(null));
  }, [enabled, load]);

  const typeAnswer = (productId: string, name: string, value: string) => setTyped((now) => ({ ...now, [productId]: { ...now[productId], [name]: value } }));

  /** Saves the answers on the screen; the server then evaluates the product again. */
  async function sendAnswers(hold: ListingHold) {
    const aspects = answersToSave(hold, typed);
    const saved = await apiPost<{ aspects?: Record<string, string> }>(`/admin/products/${hold.productId}/aspects`, { aspects });
    setHolds((now) => now.map((h) => (h.productId === hold.productId ? { ...h, merchantAspects: saved.aspects ?? { ...h.merchantAspects, ...aspects } } : h)));
    setTyped((now) => withoutSent(now, hold.productId, aspects));
  }

  /** What was typed goes first: evaluated without it, the product would wait again, or be filled with a guess. */
  const evaluate = (hold: ListingHold) => (hasUnsavedAnswers(hold, typed) ? sendAnswers(hold) : apiPost(`/admin/listing-holds/${hold.productId}/retry`, {}));

  /** One click: allow estimates, then re-evaluate every product waiting only on item specifics. */
  async function enableEstimates(targets: ListingHold[]) {
    setEnabling(true);
    try {
      await apiPatch("/admin/tenant/auto-publish", { estimateRequiredAspects: true });
      setEstimateOn(true);
      const failed = (await Promise.allSettled(targets.map(evaluate))).filter((r) => r.status === "rejected");
      const done = targets.length - failed.length;
      onNotify(
        failed.length === 0
          ? `BASEの情報から埋める設定にして、${done}件の再判定を受け付けました。数分で結果が反映されます。`
          : `BASEの情報から埋める設定にしました。再判定を受け付けたのは${done}件で、${failed.length}件は受け付けられませんでした: ${apiErrorText(failed[0]!.reason)}`,
      );
    } catch (err) {
      onNotify(`設定に失敗しました: ${apiErrorText(err)}`);
    } finally {
      setEnabling(false);
    }
  }

  async function retry(hold: ListingHold) {
    const typedToo = hasUnsavedAnswers(hold, typed);
    setRetrying(hold.productId);
    try {
      await evaluate(hold);
      onNotify(typedToo ? "項目を保存して再判定を受け付けました。数分で結果が反映されます。" : "再判定を受け付けました。数分で結果が反映されます。");
    } catch (err) {
      onNotify(`${typedToo ? "入力した項目を保存できませんでした" : "再判定に失敗しました"}: ${apiErrorText(err)}`);
    } finally {
      setRetrying(null);
    }
  }

  async function saveAspects(hold: ListingHold) {
    setRetrying(hold.productId);
    try {
      await sendAnswers(hold);
      onNotify("項目を保存して再判定を受け付けました。数分で結果が反映されます。");
      await load();
    } catch (err) {
      onNotify(`保存に失敗しました: ${apiErrorText(err)}`);
    } finally {
      setRetrying(null);
    }
  }
  return { holds, loaded, failed, load, retrying, estimateOn, enabling, enableEstimates, retry, saveAspects, typed, typeAnswer };
}

export type ListingHolds = ReturnType<typeof useListingHolds>;

/**
 * 確認待ち: products not listed because a required fact is missing. Nothing is filled by
 * guesswork unless the merchant turned on "BASEの情報から推定して埋める" (auto-publish policy
 * `estimateRequiredAspects`, rules only) -- otherwise the merchant fixes BASE (the next
 * import re-evaluates it), enters the item specifics here, or asks for a re-evaluation.
 */
export function ListingHoldsPanel({ state }: { state: ListingHolds }) {
  const { holds, retrying, retry } = state;
  if (holds.length === 0) return null;
  return (
    <Card>
      <div className="section-eyebrow">確認待ち({holds.length}件)</div>
      <p style={{ fontSize: "0.85rem", marginBottom: "0.75rem" }}>
        必要な情報が足りないため、英語の文を作れず、eBay に送れていない商品です。BASEの商品情報を修正すると自動で再判定されます。
      </p>
      <HoldsEstimateCallout state={state} />
      <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "grid", gap: "0.75rem" }}>
        {holds.map((h) => (
          <li key={h.productId} style={{ borderTop: "1px solid var(--border, #e5e7eb)", paddingTop: "0.75rem" }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: "1rem", alignItems: "baseline" }}>
              <strong>{h.title}</strong>
              <button type="button" className="secondary" disabled={retrying === h.productId} onClick={() => void retry(h)}>
                {retrying === h.productId ? "受付中..." : "再判定"}
              </button>
            </div>
            <HoldBody hold={h} state={state} />
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** The offer to fill eBay's required item specifics from the BASE text, for every product at once. */
export function HoldsEstimateCallout({ state }: { state: ListingHolds }) {
  const aspectHolds = aspectOnlyHolds(state.holds);
  if (state.estimateOn !== false || aspectHolds.length === 0) return null;
  return (
    <div className="holds-estimate-callout">
      <div>
        <strong>eBayの必須項目を、BASEの商品情報から自動で選べます</strong>
        <p>
          BASEに書いてあることを優先して、eBayの選択肢から選びます。書かれていない項目は、無料プラン以外ではAIが商品写真を見て選びます（AIの回数を、商品ごとに1回使います）。写真でも分からない項目は「Unknown（不明）」か「なし」になります。あとから設定でオフにできます。
        </p>
      </div>
      <button type="button" disabled={state.enabling} onClick={() => void state.enableEstimates(aspectHolds)}>
        {state.enabling ? "設定中..." : `自動で選んで再判定（${aspectHolds.length}件）`}
      </button>
    </div>
  );
}

/** Why one product waits, and the item specifics to fill in. */
function HoldBody({ hold: h, state }: { hold: ListingHold; state: ListingHolds }) {
  return (
    <>
      <div style={{ fontSize: "0.8rem", opacity: 0.75 }}>
        {h.sku} ・ {REASON_LABELS[h.reason] ?? h.reason}
      </div>
      {h.live && (
        <p className="auth-error" role="status">
          eBay で販売中です。商品の情報を直した内容は、まだ eBay に届いていません。下を直すと、英語の文を作り直して自動で送ります。
        </p>
      )}
      <ul style={{ fontSize: "0.85rem", margin: "0.25rem 0 0 1.25rem" }}>
        {h.gapLabels.map((label, i) => (
          <li key={h.gaps[i] ?? label}>
            {label}
            {h.gaps[i] === "missing_required_aspects" && h.missingAspects.length > 0 ? `: ${h.missingAspects.map(aspectWord).join("、")}` : ""}
          </li>
        ))}
      </ul>
      {h.missingAspects.length > 0 ? (
        <AspectForm hold={h} state={state} />
      ) : null}
    </>
  );
}

/** The phone's screen for one waiting product. */
export function HoldDetail({ hold, state }: { hold: ListingHold; state: ListingHolds }) {
  const busy = state.retrying === hold.productId;
  return (
    <div className="draft-editor-panel">
      <div className="draft-editor-header">
        {hold.image ? <img src={hold.image} alt="" className="draft-editor-thumb" /> : <div className="draft-editor-thumb draft-editor-thumb-empty" aria-hidden="true" />}
        <div className="draft-editor-header-body">
          <h2>{hold.title}</h2>
        </div>
      </div>
      <Card>
        <div className="section-eyebrow">{hold.live ? "eBay に変更を送るために必要なこと" : "eBay に出す前に必要なこと"}</div>
        <HoldBody hold={hold} state={state} />
      </Card>
      <div className="draft-action-bar review-action-bar">
        <Link href={`/products/detail/?id=${hold.productId}`} className="button secondary">
          商品情報を直す
        </Link>
        <button type="button" className={hold.missingAspects.length > 0 ? "secondary" : undefined} disabled={busy} onClick={() => void state.retry(hold)}>
          {busy ? "受付中..." : "もう一度判定する"}
        </button>
      </div>
    </div>
  );
}

/**
 * eBay requires these item specifics for the category and the BASE text does not name them.
 * The merchant answers once per product; a selection-only aspect only offers eBay's own list.
 */
function AspectForm({ hold, state }: { hold: ListingHold; state: ListingHolds }) {
  const options = askedOptions(hold);
  const busy = state.retrying === hold.productId;
  const filled = Object.keys(answersToSave(hold, state.typed)).length > 0;
  return (
    <form
      style={{ marginTop: "0.5rem", display: "grid", gap: "0.4rem", fontSize: "0.85rem" }}
      onSubmit={(e) => {
        e.preventDefault();
        void state.saveAspects(hold);
      }}
    >
      <div style={{ opacity: 0.75 }}>eBayの必須項目です。自分で選ぶ場合はこちらから(英語・eBayの選択肢から)。</div>
      {options.map((o) => {
        const id = `aspect-${hold.productId}-${o.name}`;
        const listId = `${id}-list`;
        return (
          <label key={o.name} htmlFor={id} style={{ display: "grid", gridTemplateColumns: "9rem 1fr", gap: "0.5rem", alignItems: "center" }}>
            <span>{aspectLabel(o.name)}</span>
            {o.selectionOnly && o.values.length > 0 ? (
              <select id={id} value={answerShown(hold, state.typed, o.name)} onChange={(e) => state.typeAnswer(hold.productId, o.name, e.target.value)}>
                <option value="">選択してください</option>
                {o.values.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
            ) : (
              <>
                <input
                  id={id}
                  maxLength={65}
                  list={o.values.length > 0 ? listId : undefined}
                  value={answerShown(hold, state.typed, o.name)}
                  onChange={(e) => state.typeAnswer(hold.productId, o.name, e.target.value)}
                />
                {o.values.length > 0 ? (
                  <datalist id={listId}>
                    {o.values.map((v) => (
                      <option key={v} value={v} />
                    ))}
                  </datalist>
                ) : null}
              </>
            )}
          </label>
        );
      })}
      <div>
        <button type="submit" disabled={busy || !filled}>
          {busy ? "保存中..." : "保存して再判定"}
        </button>
      </div>
    </form>
  );
}
