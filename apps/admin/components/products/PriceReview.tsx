"use client";

import { useEffect, useState } from "react";
import { useToast } from "@/components/Toast";
import { PriceBreakdownFold, TakeHomeLine, type ProfitPreviewData } from "@/components/drafts/ProfitPreview";
import { apiErrorText, apiGet, apiPost } from "@/lib/api-client";
import type { PriceChanged } from "@/lib/ebay-page";
import { canKeepPrice, canSetOwnPrice, changedPriceChoices, ownPrice } from "./own-price";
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
export function PriceReview({
  productId,
  listedUsdCents,
  changed = null,
}: {
  productId: string;
  listedUsdCents: number | null;
  /** eBay's own answer, when it is not the price this service sent. */
  changed?: PriceChanged | null;
}) {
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
  const nowUsdCents = changed?.ebayUsdCents ?? (profit?.ok ? profit.current?.priceUsdCents : null) ?? listedUsdCents;

  if (sentUsdCents !== null) {
    return (
      <p style={{ color: "var(--success)" }}>
        {sentUsdCents === nowUsdCents ? `✓ eBay の価格は ${usd(sentUsdCents)} のままにします。` : `✓ ${usd(sentUsdCents)} への変更を受け付けました。eBay に出るまで数分かかります。`}
      </p>
    );
  }
  if (choice) {
    return (
      <>
        <p className="review-confirm">
          {choice.usdCents === nowUsdCents
            ? `eBay の価格を ${usd(choice.usdCents)} のままにします。よろしいですか？`
            : `出品中の価格を${nowUsdCents === null ? "" : ` ${usd(nowUsdCents)} から`} ${usd(choice.usdCents)} に変えます。よろしいですか？`}
        </p>
        {choice.caution && <p className="auth-error" role="alert">{choice.caution}</p>}
        <div className="page-actions">
          <button type="button" className="secondary" onClick={() => setChoice(null)} disabled={sending}>
            やめる
          </button>
          <button type="button" onClick={() => void send(choice)} disabled={sending}>
            {sending ? "送っています..." : choice.usdCents === nowUsdCents ? "このままにする" : "変える"}
          </button>
        </div>
      </>
    );
  }

  const own = ownPrice(typed, profit, nowUsdCents);
  const waiting = profit?.priceWaiting ?? null;
  return (
    <>
      {profit?.ok && profit.pausedReason && (
        <p className="auth-error" role="status">
          赤字になるおそれがあるので、eBay では在庫を0個にして、売るのを止めています。下で価格を決めると、また売り始めます。
        </p>
      )}
      {waiting && (
        <p className="auth-error" role="status">
          BASE の価格が ¥{waiting.fromJpy.toLocaleString()} から ¥{waiting.toJpy.toLocaleString()} に大きく変わったので、eBay の価格は変えていません。BASE の価格が正しいか確かめて、下で eBay の価格を決めてください。
        </p>
      )}
      {changed ? (
        <ChangedPrice changed={changed} profit={profit} onChoose={(usdCents) => setChoice({ usdCents, own: true, caution: null })} />
      ) : advice.kind === "none" ? (
        <>
          {nowUsdCents !== null && <p style={{ fontSize: "0.85rem" }}>今の eBay の価格は {usd(nowUsdCents)} です。</p>}
          <p className="inventory-detail-hint">{advice.reason}</p>
        </>
      ) : advice.kind === "keep" && waiting ? (
        <p style={{ fontSize: "0.85rem" }}>今の eBay の価格 {usd(advice.usdCents)}{left(advice.netJpy)} は、価格の設定どおりです。</p>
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
      {!changed && advice.kind !== "none" && <PriceBreakdownFold preview={profit} priceInput={(advice.usdCents / 100).toFixed(2)} />}
      {!changed && waiting && nowUsdCents !== null && canKeepPrice(profit, nowUsdCents) && (
        <button type="button" className="secondary" style={{ width: "100%", marginTop: 8 }} onClick={() => setChoice({ usdCents: nowUsdCents, own: true, caution: null })}>
          今の {usd(nowUsdCents)} のままにする
        </button>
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

/** eBay sells it at a price this service did not send: the seller says which one is right. */
function ChangedPrice({ changed, profit, onChoose }: { changed: PriceChanged; profit: ProfitPreviewData | null; onChoose: (usdCents: number) => void }) {
  const { back, keep, note } = changedPriceChoices(profit, changed);
  return (
    <>
      <p className="auth-error" role="status">
        eBay の価格が {usd(changed.ebayUsdCents)} になっています。このサービスから送った価格は {usd(changed.sentUsdCents)} です。どちらにするか決めてください。
      </p>
      {back && (
        <button type="button" style={{ width: "100%" }} onClick={() => onChoose(changed.sentUsdCents)}>
          {usd(changed.sentUsdCents)} に戻す
        </button>
      )}
      {keep && (
        <button type="button" className="secondary" style={{ width: "100%", marginTop: 8 }} onClick={() => onChoose(changed.ebayUsdCents)}>
          eBay の {usd(changed.ebayUsdCents)} に合わせる
        </button>
      )}
      {note && <p className="inventory-detail-hint">{note}</p>}
    </>
  );
}
