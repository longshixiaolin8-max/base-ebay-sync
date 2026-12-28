"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EmptyState, LoadFailed, SkeletonRows } from "@/components/Skeleton";
import { ParcelCard } from "@/components/orders/ParcelCard";
import type { OrderRow } from "@/components/orders/types";
import { Topbar } from "@/components/Topbar";
import { Card } from "@/components/ui/Card";
import { PageHeader } from "@/components/ui/PageHeader";
import { apiErrorText, apiGet } from "@/lib/api-client";
import type { OrderShipToData } from "@/lib/order-ship-to";
import { type EbayToShip, type Parcel, parcelsOf, picksOf } from "@/lib/shipping-list";
import { type EbayToShipPage, readEach, readEbayPages, unreadNote } from "@/lib/shipping-read";
import { useRequireAuth } from "@/lib/use-require-auth";

const PAGE = 200;
/** BASE gives one order per call: this many addresses at each press. */
const BASE_AT_ONCE = 50;

/** Everything still to be sent, on one screen: what to take from the shelf, and the parcels by urgency. */
export default function ShippingListPage() {
  const { ready } = useRequireAuth();
  const [orders, setOrders] = useState<OrderRow[] | null>(null);
  const [ebay, setEbay] = useState<Record<string, EbayToShip>>({});
  const [base, setBase] = useState<Record<string, OrderShipToData>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [ebayError, setEbayError] = useState<string | null>(null);
  const [baseError, setBaseError] = useState<string | null>(null);
  /** The BASE orders that could not be read. */
  const [baseFailed, setBaseFailed] = useState<ReadonlySet<string>>(new Set());
  const [ebayTried, setEbayTried] = useState(false);
  /** The eBay addresses were asked for, and came. */
  const [ebayAddressed, setEbayAddressed] = useState(false);
  /** The eBay orders asked about: one that comes in later is asked about then. */
  const ebayAsked = useRef(new Set<string>());
  const [reading, setReading] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    try {
      const all: OrderRow[] = [];
      for (;;) {
        const res = await apiGet<{ orders: OrderRow[]; total: number }>(`/admin/orders?status=UNSHIPPED&limit=${PAGE}&offset=${all.length}`);
        all.push(...res.orders);
        if (res.orders.length < PAGE || all.length >= res.total) break;
      }
      setOrders(all);
      setLoadError(null);
      setNow(Date.now());
      return all;
    } catch (err) {
      setLoadError(apiErrorText(err));
      return [];
    }
  }, []);

  const readEbay = useCallback(async (all: OrderRow[], addresses: boolean) => {
    for (const o of all) if (o.channel === "ebay") ebayAsked.current.add(o.externalOrderId);
    setReading(true);
    setEbayError(null);
    try {
      await readEbayPages(
        (offset) => apiGet<EbayToShipPage>(`/admin/orders/ebay-to-ship?offset=${offset}${addresses ? "&addresses=1" : ""}`),
        (page) => setEbay((prev) => ({ ...prev, ...page })),
      );
      if (addresses) setEbayAddressed(true);
    } catch (err) {
      setEbayError(apiErrorText(err));
    } finally {
      setEbayTried(true);
      setReading(false);
    }
  }, []);

  const open = useCallback(() => {
    setLoadError(null);
    void load().then((all) => {
      if (all.some((o) => o.channel === "ebay")) void readEbay(all, false);
    });
  }, [load, readEbay]);

  useEffect(() => {
    if (ready) open();
  }, [ready, open]);

  const parcels = useMemo(() => parcelsOf(orders ?? [], ebay, base), [orders, ebay, base]);
  const picks = picksOf(parcels);
  const stopped = parcels.filter((p) => p.stops.length > 0).length;
  const hasEbay = parcels.some((p) => p.channel === "ebay");
  const baseToRead = parcels.filter((p) => p.channel === "base" && !p.base);
  const ebayToRead = hasEbay && !ebayAddressed;

  async function readAddresses() {
    if (ebayToRead) await readEbay(orders ?? [], true);
    setReading(true);
    setBaseError(null);
    const readBase = async (p: Parcel) => {
      const shipTo = await apiGet<OrderShipToData>(`/admin/orders/${p.lines[0]!.id}/ship-to`);
      setBase((prev) => ({ ...prev, [p.externalOrderId]: shipTo }));
    };
    const { failed, done, stopped } = await readEach(baseToRead, baseFailed, readBase, BASE_AT_ONCE);
    setBaseFailed((prev) => new Set([...prev, ...failed].filter((id) => !done.includes(id))));
    setBaseError(stopped ?? (failed.length > 0 ? `BASE の${failed.length}件の発送先を読めませんでした。その荷物に印を付けています。もう一度押すと、読み直します。` : null));
    setReading(false);
  }

  async function afterSent() {
    const all = await load();
    // Reading the list again can bring orders that came in since.
    if (all.some((o) => o.channel === "ebay" && !ebayAsked.current.has(o.externalOrderId))) void readEbay(all, ebayAddressed);
  }

  return (
    <>
      <Topbar />
      <div className="page shipping-list">
        <Link href="/orders/" className="review-back no-print">
          ← 注文に戻る
        </Link>
        <PageHeader
          title="発送の作業リスト"
          lead="まだ発送していない注文を、急ぐ順に並べています。"
          actions={
            parcels.length > 0 && (
              <span className="no-print parcel-buttons">
                {(ebayToRead || baseToRead.length > 0) && (
                  <button type="button" className="secondary" onClick={() => void readAddresses()} disabled={reading}>
                    {reading ? "読んでいます..." : Object.keys(base).length > 0 || baseFailed.size > 0 || ebayAddressed ? "残りの発送先も見る" : "発送先をまとめて見る"}
                  </button>
                )}
                <button type="button" className="secondary" onClick={() => window.print()}>
                  印刷する
                </button>
              </span>
            )
          }
        />
        {loadError && orders !== null && <p className="auth-error" role="alert">{loadError}</p>}
        {ebayError && <p className="auth-error" role="alert">{ebayError}</p>}
        {baseError && <p className="auth-error" role="alert">{baseError}</p>}
        {orders === null ? (
          <Card>{loadError ? <LoadFailed onRetry={open} /> : <SkeletonRows count={3} />}</Card>
        ) : parcels.length === 0 ? (
          <Card>
            <EmptyState>これから発送する注文はありません。</EmptyState>
          </Card>
        ) : (
          <>
            {picks.length > 0 && (
              <Card>
                <h2>1. 集める商品</h2>
                <ul className="picks">
                  {picks.map((p) => (
                    <li key={p.productId}>
                      <label className="parcel-check">
                        <input type="checkbox" />
                        {p.image ? <img src={p.image} alt="" className="review-list-thumb" /> : <span className="review-list-thumb" aria-hidden="true" />}
                        <span>
                          {p.title}
                          {p.sku && <div className="job-queue-sku">{p.sku}</div>}
                        </span>
                        <strong>{p.quantity}個</strong>
                      </label>
                    </li>
                  ))}
                </ul>
                <p className="inventory-detail-hint no-print">チェックは作業の目印です。保存はしません。</p>
              </Card>
            )}
            <h2 className="shipping-heading">2. 送る荷物（{parcels.length}件）</h2>
            {stopped > 0 && <p className="inventory-detail-hint">うち{stopped}件は、送る前に確認が必要です。いちばん下に並べ、「集める商品」には数えていません。</p>}
            <p className="inventory-detail-hint no-print">発送先・備考・希望の日時は、「発送先をまとめて見る」を押したときだけ BASE と eBay から読みます。このサービスには保存しません。</p>
            <ul className="parcels">
              {parcels.map((p) => (
                <ParcelCard key={p.key} parcel={p} now={now} unread={reading ? null : unreadNote(p, { ebay: ebayTried, baseFailed })} onSent={afterSent} />
              ))}
            </ul>
          </>
        )}
      </div>
    </>
  );
}
