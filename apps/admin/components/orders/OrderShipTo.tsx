"use client";

import { useState } from "react";
import { apiErrorText, apiGet } from "@/lib/api-client";
import { type OrderShipToData, shipToCountryJa, shipToLines, shipToNotices } from "@/lib/order-ship-to";

/** Where to send an eBay order: read from eBay when pressed, and gone when the panel closes. */
export function OrderShipTo({ orderId }: { orderId: string }) {
  const [shipTo, setShipTo] = useState<OrderShipToData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);

  async function read() {
    setBusy(true);
    setError(null);
    setCopied(null);
    try {
      setShipTo(await apiGet<OrderShipToData>(`/admin/orders/${orderId}/ship-to`));
    } catch (err) {
      setError(apiErrorText(err));
    } finally {
      setBusy(false);
    }
  }

  const lines = shipTo ? shipToLines(shipTo) : [];
  const phone = shipTo?.address?.phone;
  const country = shipTo ? shipToCountryJa(shipTo) : null;

  async function copy() {
    try {
      await navigator.clipboard.writeText([...lines, ...(phone ? [`TEL: ${phone}`] : [])].join("\n"));
      setCopied("yes");
    } catch {
      setCopied("no");
    }
  }

  return (
    <section style={{ marginTop: "1rem" }}>
      <div className="section-eyebrow">発送先</div>
      {shipTo && (
        <div role="status">
          {shipToNotices(shipTo).map((n) => (
            <p key={n.text} className={n.stop ? "auth-error" : undefined} style={{ margin: "0.4rem 0" }}>
              {n.text}
            </p>
          ))}
          {lines.length > 0 && (
            <>
              <address style={{ fontStyle: "normal", lineHeight: 1.6, overflowWrap: "anywhere", userSelect: "all", margin: "0.4rem 0" }}>
                {lines.map((l, i) => (
                  <div key={i}>{l}</div>
                ))}
                {phone && <div>TEL: {phone}</div>}
              </address>
              {country && <p className="inventory-detail-hint">送る国: {country}</p>}
              <button type="button" className="secondary" onClick={() => void copy()}>
                {copied === "yes" ? "コピーしました" : "住所をコピー"}
              </button>
              {copied === "no" && <p className="auth-error">コピーできませんでした。住所を選んでコピーしてください。</p>}
            </>
          )}
        </div>
      )}
      {error && (
        <p className="auth-error" role="alert">
          {error}
        </p>
      )}
      {!shipTo && (
        <>
          <button type="button" className="secondary" onClick={() => void read()} disabled={busy}>
            {busy ? "eBay から読んでいます..." : "発送先を見る"}
          </button>
          <p className="inventory-detail-hint">買い手の名前と住所を eBay から読みます。このサービスには保存しません。</p>
        </>
      )}
    </section>
  );
}
