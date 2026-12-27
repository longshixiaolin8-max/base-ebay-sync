"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { EmptyState, SkeletonRows } from "@/components/Skeleton";
import { ParcelCard } from "@/components/orders/ParcelCard";
import type { OrderRow } from "@/components/orders/types";
import { Topbar } from "@/components/Topbar";
import { Card } from "@/components/ui/Card";
import { PageHeader } from "@/components/ui/PageHeader";
import { apiErrorText, apiGet } from "@/lib/api-client";
import { type EbayToShip, parcelsOf, picksOf } from "@/lib/shipping-list";
import { useRequireAuth } from "@/lib/use-require-auth";

const PAGE = 200;

/** Everything still to be sent, on one screen: what to take from the shelf, and the parcels by urgency. */
export default function ShippingListPage() {
  const { ready } = useRequireAuth();
  const [orders, setOrders] = useState<OrderRow[] | null>(null);
  const [ebay, setEbay] = useState<Record<string, EbayToShip>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [ebayError, setEbayError] = useState<string | null>(null);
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

  const readEbay = useCallback(async (addresses: boolean) => {
    setReading(true);
    setEbayError(null);
    try {
      setEbay((await apiGet<{ orders: Record<string, EbayToShip> }>(`/admin/orders/ebay-to-ship${addresses ? "?addresses=1" : ""}`)).orders);
    } catch (err) {
      setEbayError(apiErrorText(err));
    } finally {
      setReading(false);
    }
  }, []);

  useEffect(() => {
    if (!ready) return;
    void load().then((all) => {
      if (all.some((o) => o.channel === "ebay")) void readEbay(false);
    });
  }, [ready, load, readEbay]);

  const parcels = useMemo(() => parcelsOf(orders ?? [], ebay), [orders, ebay]);
  const picks = picksOf(parcels);
  const stopped = parcels.filter((p) => p.stops.length > 0).length;
  const hasEbay = parcels.some((p) => p.channel === "ebay");
  const shown = parcels.some((p) => p.ebay?.address !== undefined);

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
                {hasEbay && !shown && (
                  <button type="button" className="secondary" onClick={() => void readEbay(true)} disabled={reading}>
                    {reading ? "eBay から読んでいます..." : "eBay の発送先をまとめて見る"}
                  </button>
                )}
                <button type="button" className="secondary" onClick={() => window.print()}>
                  印刷する
                </button>
              </span>
            )
          }
        />
        {loadError && <p className="auth-error" role="alert">{loadError}</p>}
        {ebayError && <p className="auth-error" role="alert">{ebayError}</p>}
        {orders === null ? (
          !loadError && (
            <Card>
              <SkeletonRows count={3} />
            </Card>
          )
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
            {hasEbay && <p className="inventory-detail-hint no-print">eBay の買い手の名前と住所は、押したときだけ eBay から読みます。このサービスには保存しません。</p>}
            <ul className="parcels">
              {parcels.map((p) => (
                <ParcelCard key={p.key} parcel={p} now={now} onSent={async () => void (await load())} />
              ))}
            </ul>
          </>
        )}
      </div>
    </>
  );
}
