"use client";

import { useState } from "react";
import { deliveryWish, type OrderShipToData, shipToCountryJa, shipToLines } from "@/lib/order-ship-to";

/** The label's lines, ready to copy. */
export function ShipToAddress({ shipTo }: { shipTo: OrderShipToData }) {
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const lines = shipToLines(shipTo);
  const phone = shipTo.address?.phone;
  const country = shipToCountryJa(shipTo);
  if (lines.length === 0) return null;

  async function copy() {
    try {
      await navigator.clipboard.writeText([...lines, ...(phone ? [`TEL: ${phone}`] : [])].join("\n"));
      setCopied("yes");
    } catch {
      setCopied("no");
    }
  }

  return (
    <>
      <address style={{ fontStyle: "normal", lineHeight: 1.6, overflowWrap: "anywhere", userSelect: "all", margin: "0.4rem 0" }}>
        {lines.map((l, i) => (
          <div key={i}>{l}</div>
        ))}
        {phone && <div>TEL: {phone}</div>}
      </address>
      {country && <p className="inventory-detail-hint">送る国: {country}</p>}
      <button type="button" className="secondary no-print" onClick={() => void copy()}>
        {copied === "yes" ? "コピーしました" : "住所をコピー"}
      </button>
      {copied === "no" && <p className="auth-error">コピーできませんでした。住所を選んでコピーしてください。</p>}
    </>
  );
}

/** What the buyer of a BASE order asked for: overlooked, it comes back. */
export function BuyerWishes({ base }: { base: NonNullable<OrderShipToData["base"]> }) {
  const wish = deliveryWish(base.deliveryDate, base.deliveryTimeZone);
  const chosen = base.items.filter((i) => i.variation || i.options.length > 0);
  const rows: Array<[string, string]> = [
    ...(base.remark ? [["備考", base.remark] as [string, string]] : []),
    ...(wish ? [["届ける希望", wish] as [string, string]] : []),
    ...(base.shippingMethods.length > 0 ? [["配送方法", base.shippingMethods.join("、")] as [string, string]] : []),
    ...chosen.map((i): [string, string] => [`${i.title} ×${i.quantity}`, [i.variation, ...i.options.map((o) => `${o.name}: ${o.value}`)].filter(Boolean).join(" / ")]),
  ];
  if (rows.length === 0) return null;
  return (
    <dl className="buyer-wishes">
      {rows.map(([name, value], i) => (
        <div key={i}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
