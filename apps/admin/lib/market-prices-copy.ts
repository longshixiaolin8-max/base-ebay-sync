/** Wording for the eBay 相場チェック panel (V3 A1). */

export interface MarketExample {
  itemId: string;
  title: string;
  priceCents: number;
  shippingCents: number | null;
  condition: string | null;
  url: string | null;
  country: string | null;
}

export interface MarketPricesResponse {
  query: string;
  categoryId: string | null;
  ownCents: number | null;
  summary: {
    count: number;
    totalFound: number;
    minCents: number | null;
    p25Cents: number | null;
    medianCents: number | null;
    p75Cents: number | null;
    maxCents: number | null;
    medianWithShippingCents: number | null;
    fromJapan: number;
    examples: MarketExample[];
  };
  verdict: { level: "none" | "low" | "middle" | "high"; text: string };
  checkedAt: string;
  cached: boolean;
}

export const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;

export interface MarketView {
  /** e.g. 「多くは $50.00〜$70.00(真ん中 $60.00)」, or null when nothing was found. */
  range: string | null;
  lines: string[];
  verdict: MarketPricesResponse["verdict"];
  note: string;
}

export function marketView(r: MarketPricesResponse): MarketView {
  const s = r.summary;
  const lines: string[] = [];
  let range: string | null = null;
  if (s.count > 0 && s.p25Cents !== null && s.p75Cents !== null && s.medianCents !== null) {
    range = `多くは ${usd(s.p25Cents)}〜${usd(s.p75Cents)}(真ん中 ${usd(s.medianCents)})`;
    lines.push(`いちばん安い ${usd(s.minCents!)} ／ いちばん高い ${usd(s.maxCents!)}`);
    if (s.medianWithShippingCents !== null) lines.push(`送料を足した真ん中 ${usd(s.medianWithShippingCents)}`);
    lines.push(`見つかった似た出品 ${s.totalFound.toLocaleString()}件のうち ${s.count}件で計算(日本から ${s.fromJapan}件)`);
  }
  if (r.ownCents !== null) lines.push(`この商品の eBay の価格 ${usd(r.ownCents)}`);
  const at = new Date(r.checkedAt);
  const when = Number.isNaN(at.getTime()) ? "" : `${at.toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })} に調べた`;
  return {
    range,
    lines,
    verdict: r.verdict,
    note: `今 eBay に出ている出品の価格です(売れた価格ではありません)。検索語「${r.query}」。${when}`,
  };
}
