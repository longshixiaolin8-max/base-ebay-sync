"use client";

import { useRef, useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { useToast } from "@/components/Toast";
import { apiErrorText, apiPost } from "@/lib/api-client";
import { orderActionNote, shippedOnSiteNote } from "@/lib/order-copy";
import { shipToNotices } from "@/lib/order-ship-to";
import { trackingProblem, trackingResultText, type TrackingSyncStatus } from "@/lib/order-tracking";
import { dueText, type Parcel } from "@/lib/shipping-list";
import { EbayTrackingFields, TrackingHint } from "./OrderTracking";
import { BuyerWishes, ShipToAddress } from "./ShipToAddress";
import { typedYen } from "@/lib/order-extra";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";

/** One parcel: what goes in, where, by when, and "sent" with its tracking number. */
export function ParcelCard({ parcel, now, unread, onSent }: { parcel: Parcel; now: number; unread: string | null; onSent: () => Promise<void> }) {
  const { notify } = useToast();
  const [open, setOpen] = useState(false);
  const [tracking, setTracking] = useState({ trackingNumber: "", carrier: "" });
  const [shippingJpy, setShippingJpy] = useState("");
  const [ddpConfirmed, setDdpConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The buyer hears once about a parcel, also when the rest of it is recorded on a second try. */
  const told = useRef(false);

  useUnsavedGuard(open && [tracking.trackingNumber, tracking.carrier, shippingJpy].some((v) => v.trim() !== ""));

  const first = parcel.lines[0]!;
  const isEbay = parcel.channel === "ebay";
  const due = dueText(parcel, now);
  const duty = parcel.lines.find((l) => l.ddp.status === "required" && !l.ddpConfirmedAt);
  const dutyUnknown = !duty && parcel.lines.some((l) => l.ddp.status === "unknown");
  const address = parcel.base ?? (parcel.ebay?.address === undefined ? null : { referenceId: null, ...parcel.ebay, address: parcel.ebay.address });
  const typedCost = typedYen(shippingJpy);
  const costOk = typedCost !== "invalid";
  const blocked = (isEbay && trackingProblem(tracking.trackingNumber, tracking.carrier) !== null) || (Boolean(duty) && !ddpConfirmed) || !costOk;

  async function send() {
    setBusy(true);
    setError(null);
    let cost = typedCost === "invalid" ? null : typedCost;
    let result: { text: string; ok: boolean } = { text: "発送済みにしました。", ok: true };
    try {
      for (const line of parcel.lines) {
        const res = await apiPost<{ ebayTrackingSyncStatus?: TrackingSyncStatus; shippingNoticeEmailStatus?: string }>(`/admin/orders/${line.id}/status`, {
          status: "SHIPPED",
          extra: cost !== null ? { shippingCostJpy: cost } : undefined, // one parcel, one postage
          trackingNumber: tracking.trackingNumber.trim() || undefined,
          shippingCarrierCode: tracking.carrier.trim() || undefined,
          ddpConfirmed: ddpConfirmed || undefined,
          buyerAlreadyTold: told.current || undefined,
        });
        cost = null;
        setShippingJpy("");
        if (res.shippingNoticeEmailStatus === "sent") told.current = true;
        if (res.shippingNoticeEmailStatus === "failed") result = { text: "発送済みにしましたが、購入者へのお知らせメールは送れませんでした。", ok: false };
        if (isEbay && tracking.trackingNumber.trim()) {
          const t = trackingResultText(res.ebayTrackingSyncStatus);
          if (result.ok) result = { text: `発送済みにしました。${t.text}`, ok: t.ok };
        }
      }
      notify(result.text, result.ok ? "success" : undefined);
    } catch (err) {
      setError(apiErrorText(err));
    } finally {
      await onSent(); // also after a failure: a part of the parcel may be recorded
      setBusy(false);
    }
  }

  return (
    <li className="card card-pad parcel">
      <div className="parcel-head">
        <Badge tone={due.tone}>{due.text}</Badge>
        <span>
          {isEbay ? "eBay" : "BASE"} {parcel.externalOrderId}
        </span>
      </div>
      {parcel.stops.map((s) => (
        <p key={s} className="auth-error">
          {s}
        </p>
      ))}
      {unread && <p className="auth-error">{unread}</p>}
      <ul className="parcel-lines">
        {parcel.lines.map((l) => (
          <li key={l.id}>
            {l.product?.title ?? "(商品が見つかりません)"} <strong>×{l.quantity}</strong>
          </li>
        ))}
      </ul>
      {duty && <p className="auth-error">関税の前払い(DDP)で送る必要がありそうです。{duty.ddp.reasonJa}</p>}
      {dutyUnknown && <p className="inventory-detail-hint">関税の前払い(DDP)が必要か、判定できません。送る国の決まりを確かめてください。</p>}
      {address ? (
        <>
          {shipToNotices(address)
            .filter((n) => !n.stop)
            .map((n) => (
              <p key={n.text}>{n.text}</p>
            ))}
          <ShipToAddress shipTo={address} />
          {address.base && <BuyerWishes base={address.base} />}
        </>
      ) : (
        first.buyerName && <p className="inventory-detail-hint">購入者: {first.buyerName} 様</p>
      )}

      <div className="no-print parcel-actions">
        {!open ? (
          <button type="button" className={parcel.stops.length > 0 ? "secondary" : undefined} onClick={() => setOpen(true)}>
            発送した
          </button>
        ) : (
          <>
            <div className="specifics-grid">
              {isEbay ? (
                <EbayTrackingFields trackingNumber={tracking.trackingNumber} carrier={tracking.carrier} onChange={setTracking} />
              ) : (
                <>
                  <label className="specifics-field">
                    <span>追跡番号</span>
                    <input type="text" value={tracking.trackingNumber} onChange={(e) => setTracking({ ...tracking, trackingNumber: e.target.value })} />
                  </label>
                  <label className="specifics-field">
                    <span>運送会社</span>
                    <input type="text" placeholder="例: ヤマト運輸" value={tracking.carrier} onChange={(e) => setTracking({ ...tracking, carrier: e.target.value })} />
                  </label>
                </>
              )}
              <label className="specifics-field">
                <span>かかった送料(円・任意)</span>
                <input type="text" inputMode="numeric" value={shippingJpy} onChange={(e) => setShippingJpy(e.target.value)} />
              </label>
            </div>
            {!costOk && <p className="auth-error">送料は数字だけで入れてください。</p>}
            {isEbay && <TrackingHint trackingNumber={tracking.trackingNumber} carrier={tracking.carrier} />}
            <p className="inventory-detail-hint">
              {isEbay ? "追跡番号は eBay にも自動で送ります。まだ無いときは空欄のまま進めて、あとから「注文」の画面で送れます。" : orderActionNote("SHIPPED", first)}
            </p>
            {isEbay && <p className="inventory-detail-hint">{shippedOnSiteNote({ channel: parcel.channel, quantity: Math.max(...parcel.lines.map((l) => l.quantity)) })}</p>}
            {duty && (
              <label className="parcel-check">
                <input type="checkbox" checked={ddpConfirmed} onChange={(e) => setDdpConfirmed(e.target.checked)} />
                <span>関税の前払い(DDP)ができる送り方で発送しました</span>
              </label>
            )}
            <div className="parcel-buttons">
              <button type="button" className="secondary" onClick={() => setOpen(false)} disabled={busy}>
                やめる
              </button>
              <button type="button" onClick={() => void send()} disabled={busy || blocked}>
                {busy ? "更新中..." : "「発送済み」にする"}
              </button>
            </div>
          </>
        )}
        {error && (
          <p className="auth-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </li>
  );
}
