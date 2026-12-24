"use client";

import { useState } from "react";
import { apiErrorText, apiGet, apiPost } from "@/lib/api-client";
import { usd } from "@/lib/market-prices-copy";
import { sentText, type WatcherOfferSent, type WatcherOfferState } from "@/lib/watcher-offer-copy";

const yen = (n: number) => `¥${n.toLocaleString()}`;

/**
 * V3 A2: a discounted offer to the buyers watching this eBay listing. Looks and sends only
 * when the seller presses; the send asks once more, because it cannot be taken back here.
 */
export function WatcherOffer({ productId }: { productId: string }) {
  const [state, setState] = useState<WatcherOfferState | null>(null);
  const [percent, setPercent] = useState<number | null>(null);
  const [sent, setSent] = useState<WatcherOfferSent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const choice = state?.choices.find((c) => c.percent === percent) ?? null;

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(apiErrorText(e));
      setState(null);
    } finally {
      setBusy(false);
    }
  };
  const check = () =>
    run(async () => {
      const s = await apiGet<WatcherOfferState>(`/admin/products/${productId}/watcher-offer`);
      setState(s);
      setPercent(s.choices[0]?.percent ?? null);
    });
  const send = () => {
    if (!choice) return;
    if (!window.confirm(`${usd(choice.priceUsdCents)}(${choice.percent}%引き)のオファーを、eBay で興味を持っている人に送ります。送ったあとは、ここから取り消せません。よろしいですか?`)) return;
    void run(async () => {
      setSent(await apiPost<WatcherOfferSent>(`/admin/products/${productId}/watcher-offer`, { percent: choice.percent, priceUsdCents: choice.priceUsdCents }));
      setState(null);
    });
  };

  return (
    <div className="market-prices watcher-offer">
      <div className="market-prices-head">
        <strong>興味を持っている人に値下げを案内</strong>
        {!state?.available && !sent && (
          <button type="button" className="secondary" onClick={() => void check()} disabled={busy}>
            {busy ? "確認しています..." : "送れるか確かめる"}
          </button>
        )}
      </div>
      {!state && !sent && !error && <p className="market-prices-note">ウォッチなどで興味を示した買い手にだけ、特別価格を送れます。出品の価格は変わりません。</p>}
      {error && (
        <p className="market-prices-error" role="alert">
          {error}
        </p>
      )}
      {sent && <p role="status">{sentText(sent)}</p>}
      {state && !state.available && <p role="status">{state.reason}</p>}
      {state?.available && (
        <>
          <div className="watcher-offer-choices" role="radiogroup" aria-label="値引き">
            {state.choices.map((c) => (
              <button key={c.percent} type="button" role="radio" aria-checked={c.percent === percent} className="secondary" onClick={() => setPercent(c.percent)}>
                {c.percent}%引き
              </button>
            ))}
          </div>
          {choice && state.listedUsdCents !== null && (
            <p role="status">
              {usd(state.listedUsdCents)} → <strong>{usd(choice.priceUsdCents)}</strong>(利益の見込み {yen(choice.profitJpy)})
            </p>
          )}
          <p className="market-prices-note">
            {state.days}日間有効です。赤字防止の下限 {usd(state.floorUsdCents ?? 0)} より安くは送れません。一緒に送る英語の文の意味: 「{state.messageJa}」
          </p>
          <button type="button" onClick={send} disabled={busy || !choice}>
            {busy ? "送っています..." : "この価格で送る"}
          </button>
        </>
      )}
    </div>
  );
}
