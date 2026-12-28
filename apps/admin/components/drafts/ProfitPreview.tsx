"use client";

import Link from "next/link";
import { priceBreakdown } from "./price-breakdown";
import { takeHomeAt } from "./take-home";

interface AtPrice {
  priceUsdCents: number;
  /** After eBay's fees and the shipping the seller pays. */
  netJpy: number;
  profitJpy: number;
}
/** Live on eBay with its price held: BASE's moved too far from the one it was made for. */
export interface PriceWaiting {
  fromJpy: number;
  toJpy: number;
}
export type ProfitPreviewData =
  | { ok: false; reasons: string[]; messages: string[]; priceWaiting?: PriceWaiting | null }
  | {
      ok: true;
      costBasis?: "product_cost" | "base_price" | null;
      floorUsdCents: number;
      targetUsdCents: number;
      atFloor: AtPrice;
      atTarget: AtPrice;
      /** At twice the target: the lowest and the normal price are one when both leave what BASE leaves. */
      atDouble?: AtPrice;
      current: AtPrice | null;
      pausedReason: string | null;
      /** Prices on eBay are moved automatically with the exchange rate and costs. */
      autoRepricing?: boolean;
      fxRateDate: string | null;
      priceWaiting?: PriceWaiting | null;
      /** What the price is worked out from: the purchase cost, or what a sale on BASE leaves. */
      basisJpy?: number;
      rates?: { usDutyBps?: number | null; jpyPerUsd: number; payoutJpyPerUsd: number; shippingJpy: number; buyerShippingUsdCents?: number };
      baseSale?: { ok: boolean; reasons?: string[] };
    };

const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const yen = (n: number) => `¥${n.toLocaleString()}`;
/** An estimate, so never more than it may be: down to the hundred. */
const roughYen = (n: number) => yen(Math.floor(n / 100) * 100);

/** What is taken off the price, opened when the seller wants to see it. */
export function PriceBreakdownFold({ preview, priceInput }: { preview: ProfitPreviewData | null; priceInput: string }) {
  const b = priceBreakdown(preview, priceInput);
  if (!b) return null;
  return (
    <details className="price-breakdown">
      <summary>値段の内訳を見る</summary>
      <dl>
        {b.rows.map((r) => (
          <div key={r.label}>
            <dt>{r.label}</dt>
            <dd>{r.jpy < 0 ? `−${yen(-r.jpy)}` : yen(r.jpy)}</dd>
          </div>
        ))}
        <div className="total">
          <dt>手元に残るお金</dt>
          <dd>{yen(b.netJpy)}</dd>
        </div>
        {b.baseNetJpy !== null && (
          <div>
            <dt>BASE で売れたときに残るお金</dt>
            <dd>{yen(b.baseNetJpy)}</dd>
          </div>
        )}
      </dl>
      <p>1ドル＝約{b.jpyPerUsd.toFixed(1)}円で計算した目安です。{b.usDutyMissing ? "" : "アメリカ以外に売れたときは、関税の分だけ多く残ります。"}</p>
      {b.usDutyMissing && (
        <p>
          アメリカに売れると、出品者が関税を先に払う決まりですが、その分はまだ入っていません。
          <Link href="/billing/?tab=pricing">「プラン・各種設定」の「価格設定」</Link>で入れられます。
        </p>
      )}
      {b.baseFeesMissing && (
        <p className="auth-error">
          BASE の手数料が入っていないので、0円として計算しています。そのぶん eBay の値段が高くなっています。
          <Link href="/billing/?tab=pricing">「プラン・各種設定」の「価格設定」</Link>で入れてください。
        </p>
      )}
    </details>
  );
}

/** What the sale leaves, in one line, for the price on the screen. */
export function TakeHomeLine({ preview: p, priceInput }: { preview: ProfitPreviewData | null; priceInput: string }) {
  if (!p) return null;
  const typed = Math.round(Number(priceInput) * 100);
  if (!p.ok && p.reasons.includes("profit_policy_missing")) {
    const settings = <Link href="/billing/?tab=pricing">「プラン・各種設定」の「価格設定」</Link>;
    return typed > 0 ? (
      <p className="inventory-detail-hint" role="status">
        この値段のまま eBay に出します。赤字にならないかは確かめていません。{settings}で手数料と利益を決めると、自動で確かめます。
      </p>
    ) : (
      <p className="auth-error" role="status">
        値段が決まっていないため、まだ出品できません。値段を自分で入れるか、{settings}で手数料と利益を決めてください。
      </p>
    );
  }
  if (!p.ok) {
    return (
      <p className="auth-error" role="status">
        価格の設定が足りないため、承認しても出品は止まります（{p.messages.join("、")}）。
      </p>
    );
  }
  if (typed > 0 && typed < p.floorUsdCents) {
    return (
      <p className="auth-error" role="status">
        この価格だと、決めておいた最低の利益を下回ります。送るときに {usd(p.floorUsdCents)} に上げます。
      </p>
    );
  }
  const left = takeHomeAt(p, priceInput);
  if (!left) return null;
  return (
    <div className="take-home" role="status">
      <span>売れたら手元に残るお金（目安）</span>
      <strong>約{roughYen(left.netJpy)}</strong>
      <span>
        {p.costBasis === "base_price"
          ? `手数料と送料を引いた額です。${left.profitJpy < 100 ? "BASE で売れたときとほぼ同じです。" : `BASE で売るより約${roughYen(left.profitJpy)}多く残ります。`}`
          : p.costBasis === "product_cost"
            ? `手数料と送料を引いた額です。仕入れ値も引くと約${roughYen(left.profitJpy)}です。`
            : "手数料と送料を引いた額です。"}
      </span>
      <PriceBreakdownFold preview={p} priceInput={priceInput} />
    </div>
  );
}
