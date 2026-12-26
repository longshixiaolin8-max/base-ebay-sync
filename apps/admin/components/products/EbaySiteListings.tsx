"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { apiGet } from "@/lib/api-client";
import { notOfferedAbove, siteListingPrice, type SiteListingsPage } from "@/lib/ebay-site-listings";

/**
 * The shop's live eBay listings this service does not manage, eBay's own site included.
 * Shown only: a failed read says so and never reads as "nothing on eBay".
 */
export function EbaySiteListings({ linkableSkus }: { linkableSkus: string[] }) {
  const [pages, setPages] = useState<SiteListingsPage[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");

  async function load(page: number) {
    setState("loading");
    try {
      const next = await apiGet<SiteListingsPage>(`/admin/ebay/site-listings?page=${page}`);
      setPages((prev) => [...prev.slice(0, page - 1), next]);
      setState("ready");
    } catch {
      setState("failed");
    }
  }
  useEffect(() => void load(1), []);

  const last = pages.at(-1);
  const listings = notOfferedAbove(pages, linkableSkus);
  const more = last !== undefined && last.page < last.pages;

  return (
    <section className="card card-pad" style={{ marginTop: "1.5rem" }}>
      <h2 style={{ fontSize: "1rem", margin: "0 0 0.25rem" }}>eBay に出ている、このサービスの管理外の商品</h2>
      <p className="inventory-detail-hint" style={{ marginTop: 0 }}>
        eBay のサイトで直接出した商品も出ます。見るだけで、eBay の商品は変わりません。
        <strong>ここにある商品と同じ商品は、このサービスから出品しないでください。</strong>
        eBay に二重に出てしまいます。売れたときの在庫も、まだ BASE と自動では合いません。
      </p>
      {listings.length > 0 && (
        <ul className="ebay-site-list">
          {listings.map((l) => (
            <li key={l.itemId}>
              {l.imageUrl ? <img src={l.imageUrl} alt="" className="ebay-site-thumb" loading="lazy" /> : <span className="ebay-site-thumb" aria-hidden />}
              <span className="ebay-site-body">
                <a href={l.pageUrl} target="_blank" rel="noreferrer">
                  {l.title || l.itemId}
                </a>
                <span className="inventory-detail-hint">{siteListingPrice(l)}</span>
                {l.maybeSame && (
                  <span className="ebay-site-same">
                    同じ商品かもしれません: <Link href={`/products/detail/?id=${l.maybeSame.productId}`}>{l.maybeSame.title}</Link>
                  </span>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {state === "loading" && (
        <p className="inventory-detail-hint" role="status">
          eBay を確かめています...
        </p>
      )}
      {state === "failed" && (
        <p role="alert" style={{ margin: "0.5rem 0 0" }}>
          eBay の出品を確かめられませんでした。商品が無いという意味ではありません。
          <button type="button" className="secondary" style={{ marginLeft: "0.6rem" }} onClick={() => void load((last?.page ?? 0) + 1)}>
            もう一度確かめる
          </button>
        </p>
      )}
      {state === "ready" && !more && listings.length === 0 && <p style={{ margin: "0.5rem 0 0" }}>管理外の商品はありませんでした。</p>}
      {state === "ready" && more && (
        <button type="button" className="secondary" style={{ marginTop: "0.75rem" }} onClick={() => void load(last.page + 1)}>
          続きを確かめる（{last.page} / {last.pages} ページまで確認ずみ）
        </button>
      )}
    </section>
  );
}
