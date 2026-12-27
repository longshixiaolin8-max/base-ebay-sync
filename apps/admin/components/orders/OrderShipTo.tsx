"use client";

import { useState } from "react";
import { apiErrorText, apiGet } from "@/lib/api-client";
import { type OrderShipToData, shipToNotices } from "@/lib/order-ship-to";
import { BuyerWishes, ShipToAddress } from "./ShipToAddress";

/** Where to send an order: read from its site when pressed, and gone when the panel closes. */
export function OrderShipTo({ orderId, channel }: { orderId: string; channel: string }) {
  const site = channel === "ebay" ? "eBay" : "BASE";
  const [shipTo, setShipTo] = useState<OrderShipToData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function read() {
    setBusy(true);
    setError(null);
    try {
      setShipTo(await apiGet<OrderShipToData>(`/admin/orders/${orderId}/ship-to`));
    } catch (err) {
      setError(apiErrorText(err));
    } finally {
      setBusy(false);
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
          <ShipToAddress shipTo={shipTo} />
          {shipTo.base && <BuyerWishes base={shipTo.base} />}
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
            {busy ? `${site} から読んでいます...` : "発送先を見る"}
          </button>
          <p className="inventory-detail-hint">{site === "eBay" ? "買い手の名前と住所" : "お届け先・備考・希望の日時"}を {site} から読みます。このサービスには保存しません。</p>
        </>
      )}
    </section>
  );
}
