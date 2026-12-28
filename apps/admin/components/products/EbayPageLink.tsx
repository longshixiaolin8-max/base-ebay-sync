"use client";

import { useCallback, useEffect, useState } from "react";
import { apiGet } from "@/lib/api-client";
import { describeEbayPage, type EbayPageInfo, type PriceChanged } from "@/lib/ebay-page";

/** The product's real eBay page and whether eBay shows the BASE photos -- read live from eBay. */
export function EbayPageLink({ productId, onPrice }: { productId: string; onPrice?: (productId: string, changed: PriceChanged | null) => void }) {
  const [info, setInfo] = useState<EbayPageInfo | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    setFailed(false);
    setInfo(null);
    apiGet<EbayPageInfo>(`/admin/products/${productId}/ebay-page`)
      .then((i) => {
        setInfo(i);
        onPrice?.(productId, i.linked ? (i.priceChanged ?? null) : null);
      })
      .catch(() => setFailed(true));
  }, [productId, onPrice]);

  useEffect(() => {
    load();
  }, [load]);

  if (failed) {
    return (
      <div className="ebay-page-link">
        <span className="ebay-page-note">eBayに接続できず、出品ページを確認できませんでした。</span>
        <button type="button" className="secondary" onClick={load}>
          もう一度確認
        </button>
      </div>
    );
  }
  if (!info) return <div className="ebay-page-link ebay-page-note">eBayの出品を確認しています…</div>;
  if (!info.linked) return null;

  const view = describeEbayPage(info);
  return (
    <div className="ebay-page-link">
      <div className="ebay-page-row">
        <span>{view.state}</span>
        {info.pageUrl && (
          <a className="button-link secondary" href={info.pageUrl} target="_blank" rel="noopener noreferrer">
            eBayの出品ページを開く ↗
          </a>
        )}
      </div>
      {view.photos && <p className={view.photosNeedAttention ? "ebay-page-note warn" : "ebay-page-note"}>{view.photos}</p>}
    </div>
  );
}
