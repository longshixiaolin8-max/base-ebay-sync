"use client";

import { useState } from "react";
import { type OrderShipToData, shipToCountryJa, shipToLines } from "@/lib/order-ship-to";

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
