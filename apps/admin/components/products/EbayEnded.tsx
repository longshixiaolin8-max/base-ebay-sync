"use client";

import { useState } from "react";
import type { ConditionCheck } from "@/lib/ai-draft-copy";
import { apiErrorText, apiGet, apiPost, isDraftChanged } from "@/lib/api-client";
import { ebayRefusalJa } from "@/lib/ebay-refusal-copy";
import { RefusalText } from "./DraftChecks";
import { EbayConditionChoice, type SavedCondition } from "./EbayConditionChoice";

/**
 * It was on eBay once and is not now. Not only "delisted": listing it again can be held (its
 * price, its photos) or fail, and the product stays "active" then, which has no approval button.
 */
export function canRelistOnEbay(l: { channel: string; status: string; externalId?: string | null }, productStatus: string): boolean {
  if (l.channel !== "ebay" || productStatus === "archived") return false;
  return l.status === "delisted" || (productStatus === "active" && !l.externalId);
}

/**
 * The product's eBay listing has ended (on eBay itself, or because the service was cancelled).
 * It goes back on eBay only from here, after the seller confirms.
 */
export function EbayEnded({
  productId,
  ended,
  reason,
  available,
  condition,
  draftId,
  unsaved,
  saveFirst,
  onDraftChanged,
  onConditionChange,
}: {
  productId: string;
  ended: boolean;
  reason: string | null;
  available: number | null;
  /** The draft's condition; null without a draft. */
  condition: string | null;
  /** The English this page shows; the approval covers that one only. */
  draftId: string | null;
  /** Something typed on the page is not saved. */
  unsaved: () => boolean;
  /** Saves it; false (after saying why) when it is not all saved. */
  saveFirst: (next?: string) => Promise<boolean>;
  /** The page says why and shows the new English; this part may be drawn again. */
  onDraftChanged: (why: string) => void;
  onConditionChange: (saved: SavedCondition) => void;
}) {
  const [check, setCheck] = useState<ConditionCheck | null>(null);
  const [state, setState] = useState<"idle" | "checking" | "confirming" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);
  const soldOut = available !== null && available <= 0;

  /** The category may not take the condition the item was listed with; publishing checks again. */
  async function start(next = "") {
    setState("checking");
    if (!(await saveFirst(next))) {
      setState("idle");
      return;
    }
    const answer = await apiGet<{ condition?: ConditionCheck | null }>(`/admin/products/${productId}/preflight-check`).catch(() => null);
    setCheck(answer?.condition ?? null);
    setState("confirming");
  }

  async function relist() {
    if (unsaved()) return start("もう一度確かめて、「出し直す」を押してください。"); // typed on after the question was asked: saved and asked anew
    setState("sending");
    setError(null);
    try {
      await apiPost(`/admin/products/${productId}/approve-ebay-listing`, draftId ? { draftId } : {});
      setState("sent");
    } catch (err) {
      if (isDraftChanged(err)) {
        setState("idle");
        onDraftChanged(apiErrorText(err));
        return;
      }
      setError(apiErrorText(err));
      setState("confirming");
    }
  }

  return (
    <section className="card card-pad">
      <h2 style={{ fontSize: "1rem", margin: "0 0 0.25rem" }}>{ended ? "eBay の出品は終了しています" : "この商品は、今 eBay に出ていません"}</h2>
      {reason && <p style={{ margin: "0 0 0.5rem" }}><RefusalText text={ebayRefusalJa(reason)} /></p>}
      {state === "sent" ? (
        <p style={{ margin: 0, color: "var(--success)" }}>✓ 出し直しを受け付けました。順番が来ると eBay に出ます。</p>
      ) : soldOut ? (
        <p style={{ margin: 0 }}>在庫が0のため、今は出し直せません。在庫が入ったら、ここから出し直せます。</p>
      ) : state === "idle" || state === "checking" ? (
        <>
          <p className="inventory-detail-hint" style={{ marginTop: 0 }}>
            自動では出し直しません。もう一度売るときだけ、ボタンを押してください。
          </p>
          <button type="button" onClick={() => void start()} disabled={state === "checking"}>
            {state === "checking" ? "確認しています..." : "eBay にもう一度出す"}
          </button>
        </>
      ) : check && check.status !== "ok" && condition ? (
        <EbayConditionChoice
          productId={productId}
          current={condition}
          check={check}
          onSaved={(next) => {
            onConditionChange(next);
            setCheck(null);
          }}
        />
      ) : (
        <>
          <p style={{ margin: "0 0 0.5rem" }}>
            上の英語のタイトル・説明と価格で、新しい出品として eBay に出します。よろしいですか？
          </p>
          <div className="page-actions">
            <button type="button" className="secondary" onClick={() => setState("idle")} disabled={state === "sending"}>
              やめる
            </button>
            <button type="button" onClick={relist} disabled={state === "sending"}>
              {state === "sending" ? "送っています..." : "出し直す"}
            </button>
          </div>
        </>
      )}
      {error && (
        <p className="auth-error" role="alert" style={{ marginTop: "0.5rem" }}>
          {error}
        </p>
      )}
    </section>
  );
}
