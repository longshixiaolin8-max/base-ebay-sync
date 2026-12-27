"use client";

import { useEffect, useState } from "react";
import { useToast } from "@/components/Toast";
import { TakeHomeLine, type ProfitPreviewData } from "@/components/drafts/ProfitPreview";
import { apiErrorText, apiGet, apiPost } from "@/lib/api-client";
import { canSetOwnPrice, ownPrice } from "./own-price";
import { needsMarginPrice, priceAdvice, type MarginPrice } from "./price-advice";

const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const left = (netJpy: number | null) => (netJpy === null ? "" : `（手元に約¥${(Math.floor(netJpy / 100) * 100).toLocaleString()}）`);

/** A price waiting for the second press: the recommended one, or the seller's own. */
interface Choice {
  usdCents: number;
  own: boolean;
  caution: string | null;
}

/**
 * For a product on eBay: the price the shop's settings give today, or one the seller types.
 * Either is sent only after a second press.
 */
export function PriceReview({ productId, listedUsdCents }: { productId: string; listedUsdCents: number | null }) {
  const { notify } = useToast();
  const [loaded, setLoaded] = useState<{ profit: ProfitPreviewData | null; margin: MarginPrice | null } | null>(null);
  const [typed, setTyped] = useState("");
  const [choice, setChoice] = useState<Choice | null>(null);
  const [sending, setSending] = useState(false);
  const [sentUsdCents, setSentUsdCents] = useState<number | null>(null);

  useEffect(() => {
    let here = true;
    void (async () => {
      const profit = await apiGet<ProfitPreviewData>(`/admin/products/${productId}/profit-preview`).catch(() => null);
      const margin = needsMarginPrice(profit) ? await apiGet<MarginPrice>(`/admin/products/${productId}/dynamic-price`).catch(() => null) : null;
      if (here) setLoaded({ profit, margin });
    })();
    return () => {
      here = false;
    };
  }, [productId]);

  async function send({ usdCents, own }: Choice) {
    setSending(true);
    try {
      await apiPost(`/admin/products/${productId}/apply-dynamic-price`, own ? { ownUsdCents: usdCents } : { shownUsdCents: usdCents });
      setSentUsdCents(usdCents);
    } catch (err) {
      notify(`価格を変えられませんでした: ${apiErrorText(err)}`);
    } finally {
      setChoice(null);
      setSending(false);
    }
  }

  if (!loaded) return <p className="inventory-detail-hint">計算しています...</p>;
  const { profit } = loaded;
  const advice = priceAdvice(profit, loaded.margin, listedUsdCents);
  const nowUsdCents = (profit?.ok ? profit.current?.priceUsdCents : null) ?? listedUsdCents;

  if (sentUsdCents !== null) {
    return <p style={{ color: "var(--success)" }}>✓ {usd(sentUsdCents)} への変更を受け付けました。eBay に出るまで数分かかります。</p>;
  }
  if (choice) {
    return (
      <>
        <p className="review-confirm">
          出品中の価格を{nowUsdCents === null ? "" : ` ${usd(nowUsdCents)} から`} {usd(choice.usdCents)} に変えます。よろしいですか？
        </p>
        {choice.caution && <p className="auth-error" role="alert">{choice.caution}</p>}
        <div className="page-actions">
          <button type="button" className="secondary" onClick={() => setChoice(null)} disabled={sending}>
            やめる
          </button>
          <button type="button" onClick={() => void send(choice)} disabled={sending}>
            {sending ? "送っています..." : "変える"}
          </button>
        </div>
      </>
    );
  }

  const own = ownPrice(typed, profit, nowUsdCents);
  return (
    <>
      {advice.kind === "none" ? (
        <>
          {nowUsdCents !== null && <p style={{ fontSize: "0.85rem" }}>今の eBay の価格は {usd(nowUsdCents)} です。</p>}
          <p className="inventory-detail-hint">{advice.reason}</p>
        </>
      ) : advice.kind === "keep" ? (
        <p style={{ fontSize: "0.85rem" }}>今の {usd(advice.usdCents)}{left(advice.netJpy)} は、価格の設定どおりです。変えなくて大丈夫です。</p>
      ) : (
        <>
          <div className="detail-metric-grid">
            <div className="detail-metric">
              <div className="detail-metric-label">今の eBay の価格</div>
              <div className="detail-metric-value">{advice.nowUsdCents === null ? "—" : usd(advice.nowUsdCents)}</div>
              <div className="inventory-detail-hint">{left(advice.nowNetJpy)}</div>
            </div>
            <div className="detail-metric">
              <div className="detail-metric-label">おすすめの価格</div>
              <div className="detail-metric-value" style={{ color: "var(--accent)" }}>{usd(advice.usdCents)}</div>
              <div className="inventory-detail-hint">{left(advice.netJpy)}</div>
            </div>
          </div>
          <p className="inventory-detail-hint">手数料・送料・利益の設定と、今の為替で計算しています。ほかの出品の相場は入っていません。</p>
          <button type="button" style={{ width: "100%" }} onClick={() => setChoice({ usdCents: advice.usdCents, own: false, caution: null })}>
            eBay の価格を {usd(advice.usdCents)} にする
          </button>
        </>
      )}
      {canSetOwnPrice(profit) && (
        <div className="own-price">
          <label className="draft-price-field">
            自分で値段を決める（ドル）
            <input type="text" inputMode="decimal" placeholder={nowUsdCents === null ? "" : (nowUsdCents / 100).toFixed(2)} value={typed} onChange={(e) => setTyped(e.target.value)} />
          </label>
          {own.kind === "problem" && <p className="auth-error" role="status">{own.text}</p>}
          {own.kind === "ok" && (
            <>
              <TakeHomeLine preview={profit} priceInput={(own.usdCents / 100).toFixed(2)} />
              {profit?.ok && profit.autoRepricing && (
                <p className="inventory-detail-hint">価格の自動見直しがオンなので、この値段も、為替や送料に合わせてあとから動くことがあります。</p>
              )}
              <button type="button" className="secondary" style={{ width: "100%" }} onClick={() => setChoice({ usdCents: own.usdCents, own: true, caution: own.caution })}>
                eBay の価格を {usd(own.usdCents)} にする
              </button>
            </>
          )}
        </div>
      )}
    </>
  );
}
