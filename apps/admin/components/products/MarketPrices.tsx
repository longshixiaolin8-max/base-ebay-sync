"use client";

import { useState } from "react";
import { apiErrorText, apiGet } from "@/lib/api-client";
import { marketView, usd, type MarketPricesResponse } from "@/lib/market-prices-copy";

/**
 * V3 A1: eBay の相場チェック. Looks only when the seller presses (each new search uses one of
 * the shop's searches; the same search is reused for a day). Read only.
 */
export function MarketPrices({ productId }: { productId: string }) {
  const [data, setData] = useState<MarketPricesResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await apiGet<MarketPricesResponse>(`/admin/products/${productId}/market-prices`));
    } catch (e) {
      setError(apiErrorText(e));
    } finally {
      setLoading(false);
    }
  };

  const v = data ? marketView(data) : null;
  return (
    <div className="market-prices">
      <div className="market-prices-head">
        <strong>eBay の相場</strong>
        <button type="button" className="secondary" onClick={() => void load()} disabled={loading}>
          {loading ? "調べています..." : data ? "もう一度見る" : "似た出品の価格を見る"}
        </button>
      </div>
      {error && (
        <p className="market-prices-error" role="alert">
          {error}
        </p>
      )}
      {v && (
        <div role="status">
          {v.range && <p className="market-prices-range">{v.range}</p>}
          <p className="market-prices-verdict" data-level={v.verdict.level}>
            {v.verdict.text}
          </p>
          {v.lines.length > 0 && (
            <ul className="market-prices-lines">
              {v.lines.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          )}
          {data!.summary.examples.length > 0 && (
            <details className="market-prices-examples">
              <summary>真ん中あたりの出品を見る({data!.summary.examples.length}件)</summary>
              <ul>
                {data!.summary.examples.map((e) => (
                  <li key={e.itemId}>
                    <span>{usd(e.priceCents)}</span>
                    {e.url ? (
                      <a href={e.url} target="_blank" rel="noopener noreferrer">
                        {e.title}
                      </a>
                    ) : (
                      <span>{e.title}</span>
                    )}
                    {e.condition && <small>{e.condition}</small>}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <p className="market-prices-note">{v.note}</p>
        </div>
      )}
    </div>
  );
}
