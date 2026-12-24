/** Shapes and wording for the 値下げオファー panel (V3 A2). */
import { usd } from "./market-prices-copy";

export interface WatcherOfferState {
  available: boolean;
  reason: string | null;
  listedUsdCents: number | null;
  floorUsdCents: number | null;
  choices: Array<{ percent: number; priceUsdCents: number; profitJpy: number }>;
  message: string;
  messageJa: string;
  days: number;
  lastSentAt: string | null;
}

export interface WatcherOfferSent {
  offers: number;
  percent: number;
  priceUsdCents: number;
  sentAt: string;
}

export function sentText(s: WatcherOfferSent): string {
  const price = `${usd(s.priceUsdCents)}(${s.percent}%引き)`;
  // eBay answered OK without a list: say that much, not a number it did not give.
  return s.offers > 0 ? `${price}のオファーを ${s.offers}件送りました。` : `${price}のオファーを eBay が受け付けました(件数は返ってきませんでした)。`;
}
