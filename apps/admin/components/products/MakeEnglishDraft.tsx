"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { apiErrorText, apiGet, apiPost } from "@/lib/api-client";

const CHECK_EVERY_MS = 15_000;
const CHECKS = 24;

/**
 * No English text yet: make it from here, without going through the list's bulk menu. Asked for
 * with `reviewFirst`, so it waits for the seller's approval even while auto-publish is on.
 */
export function MakeEnglishDraft({
  productId,
  held,
  outdated = false,
  making = false,
  onReady,
}: {
  productId: string;
  held: boolean;
  /** There is English, written for an older version of the Japanese. */
  outdated?: boolean;
  /** Already asked for (an edit just saved does it): only wait and show it. */
  making?: boolean;
  onReady: () => void;
}) {
  const [state, setState] = useState<"idle" | "asking" | "making" | "slow">(making ? "making" : "idle");
  const [error, setError] = useState<string | null>(null);
  const ready = useRef(onReady);
  ready.current = onReady;

  useEffect(() => {
    if (state !== "making") return;
    let checks = 0;
    const timer = setInterval(() => {
      checks += 1;
      if (checks > CHECKS) {
        setState("slow");
        return;
      }
      apiGet<{ draft: { freshness: string } | null; hold?: unknown }>(`/admin/products/${productId}`)
        .then((d) => {
          if ((d.draft && !(outdated && d.draft.freshness === "stale")) || d.hold) ready.current();
        })
        .catch(() => undefined); // the next check asks again
    }, CHECK_EVERY_MS);
    return () => clearInterval(timer);
  }, [state, productId, outdated]);

  async function make() {
    setState("asking");
    setError(null);
    try {
      const res = await apiPost<{ status: string }>(`/admin/products/${productId}/cross-list`, { channel: "ebay", reviewFirst: true });
      if (res.status === "drafting") setState("making");
      else ready.current();
    } catch (err) {
      setError(apiErrorText(err));
      setState("idle");
    }
  }

  return (
    <section className="card card-pad">
      <h2 style={{ fontSize: "1rem", margin: "0 0 0.25rem" }}>{outdated ? "英語の文が、直す前の内容のままです" : "eBay に出すための英語の文は、まだありません"}</h2>
      {held ? (
        <p style={{ margin: 0 }}>
          足りない情報があるため、作るのを止めています。<Link href="/drafts/">「確認待ち」で足りない情報を入れる</Link>
        </p>
      ) : (
        <>
          <p className="inventory-detail-hint" style={{ marginTop: 0 }}>
            {outdated
              ? "商品名・説明・写真のどれかが、英語の文を作ったあとに変わりました。今の内容から作り直してください。作り直しても、「承認」を押すまで eBay には出ません。"
              : "BASE の商品名と説明文から、英語のタイトルと説明文を作ります。作るだけなので、内容を見て「承認」を押すまで eBay には出ません。（自動出品がオンの場合、このあと BASE の商品を直すと、条件を満たせば自動で出品されます。）"}
          </p>
          {state === "making" && <p role="status">作っています。数分かかることがあります。できたら、この画面に自動で出ます。</p>}
          {state === "slow" && <p role="status">まだできていません。このページを離れても作業は続きます。しばらくしてから、もう一度開いてください。</p>}
          {error && (
            <p className="auth-error" role="alert">
              {error}
            </p>
          )}
          {(state === "idle" || state === "asking") && (
            <button type="button" onClick={() => void make()} disabled={state === "asking"}>
              {state === "asking" ? "お願いしています..." : outdated ? "英語の文を作り直す" : "英語の出品文を作る"}
            </button>
          )}
        </>
      )}
    </section>
  );
}
