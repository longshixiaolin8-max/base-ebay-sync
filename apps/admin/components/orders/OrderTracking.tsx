"use client";

import { useState } from "react";
import { toEbayCarrierCode } from "@ai-ec/core/ebay-tracking";
import { apiErrorText, apiPost } from "@/lib/api-client";
import { EBAY_CARRIER_OPTIONS, trackingProblem, trackingResultText, trackingSentAs, type TrackingSyncStatus } from "@/lib/order-tracking";

/** The two fields eBay needs so the buyer can follow the parcel. */
export function EbayTrackingFields({
  trackingNumber,
  carrier,
  onChange,
}: {
  trackingNumber: string;
  carrier: string;
  onChange: (next: { trackingNumber: string; carrier: string }) => void;
}) {
  return (
    <>
      <label className="specifics-field">
        <span>追跡番号</span>
        <input type="text" autoCapitalize="characters" value={trackingNumber} onChange={(e) => onChange({ trackingNumber: e.target.value, carrier })} />
      </label>
      <label className="specifics-field">
        <span>運送会社</span>
        <select value={carrier} onChange={(e) => onChange({ trackingNumber, carrier: e.target.value })}>
          <option value="">選んでください</option>
          {EBAY_CARRIER_OPTIONS.map((c) => (
            <option key={c.code} value={c.code}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
    </>
  );
}

export function TrackingHint({ trackingNumber, carrier }: { trackingNumber: string; carrier: string }) {
  const text = trackingProblem(trackingNumber, carrier) ?? trackingSentAs(trackingNumber);
  return text ? <p className="inventory-detail-hint">{text}</p> : null;
}

/** A shipped eBay order eBay has no tracking number for: add it, or correct it and send again. */
export function OrderTrackingBox({ orderId, current, onSent }: { orderId: string; current: { trackingNumber: string | null; carrier: string | null }; onSent: () => void }) {
  const [trackingNumber, setTrackingNumber] = useState(current.trackingNumber ?? "");
  const [carrier, setCarrier] = useState(current.carrier ? toEbayCarrierCode(current.carrier) : "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  async function send() {
    setBusy(true);
    setMessage(null);
    try {
      const res = await apiPost<{ ebayTrackingSyncStatus?: TrackingSyncStatus }>(`/admin/orders/${orderId}/tracking`, { trackingNumber, shippingCarrierCode: carrier });
      setMessage(trackingResultText(res.ebayTrackingSyncStatus));
      onSent();
    } catch (err) {
      setMessage({ text: apiErrorText(err), ok: false });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="order-restock">
      <div className="order-restock-title">追跡番号を eBay に送る</div>
      <p>eBay にまだ追跡番号が届いていません。送ると、購入者が荷物の場所を見られます。</p>
      <div className="specifics-grid" style={{ marginTop: "0.6rem" }}>
        <EbayTrackingFields
          trackingNumber={trackingNumber}
          carrier={carrier}
          onChange={(next) => {
            setTrackingNumber(next.trackingNumber);
            setCarrier(next.carrier);
          }}
        />
      </div>
      <TrackingHint trackingNumber={trackingNumber} carrier={carrier} />
      <button type="button" onClick={() => void send()} disabled={busy || !trackingNumber.trim() || trackingProblem(trackingNumber, carrier) !== null}>
        {busy ? "送信中..." : "eBay に送る"}
      </button>
      {message && (
        <p className={message.ok ? "order-restock-done" : "order-restock-error"} role="status">
          {message.text}
        </p>
      )}
    </div>
  );
}
