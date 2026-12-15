/** V18: the /admin/today response and the ordered task list built from it (pure, tested). */

export interface TodaySummary {
  unshipped: {
    count: number;
    oldestPlacedAt: string | null;
    overdueCount: number;
    oldest: Array<{
      orderId: string;
      productId: string;
      title: string;
      channel: string;
      externalOrderId: string;
      status: string;
      placedAt: string;
      shipToCountryCode: string | null;
    }>;
  };
  trackingNotSynced: number;
  listingHolds: number;
  priceHolds: number;
  pausedForLoss: number;
  syncErrors: number;
  profitPolicySet: boolean;
}

export interface TodayTask {
  key: string;
  label: string;
  href: string;
  urgent: boolean;
  hint?: string;
}

/** Most urgent first: late shipments, then money at risk, then listings waiting, then errors. */
export function todayTasks(s: TodaySummary): TodayTask[] {
  const out: TodayTask[] = [];
  if (s.unshipped.count > 0) {
    out.push({
      key: "unshipped",
      label: `未発送の注文 ${s.unshipped.count}件`,
      href: "/orders/",
      urgent: s.unshipped.overdueCount > 0,
      hint: s.unshipped.overdueCount > 0 ? `うち${s.unshipped.overdueCount}件は注文から3日以上経過` : undefined,
    });
  }
  if (s.trackingNotSynced > 0) {
    out.push({ key: "tracking", label: `eBayへ未送信の追跡番号 ${s.trackingNotSynced}件`, href: "/orders/", urgent: true, hint: "発送済みでもeBay上は未発送のままです" });
  }
  if (s.pausedForLoss > 0) {
    out.push({ key: "paused", label: `赤字のため販売停止中 ${s.pausedForLoss}件`, href: "/billing/?tab=pricing", urgent: true, hint: "価格・費用を見直すと自動で再開します" });
  }
  if (!s.profitPolicySet) {
    out.push({ key: "policy", label: "赤字防止の設定（eBay手数料・最低利益）", href: "/billing/?tab=pricing", urgent: false, hint: "未設定の間は自動出品が止まっています" });
  }
  if (s.priceHolds > 0) {
    out.push({ key: "priceHolds", label: `価格の条件不足で保留中の出品 ${s.priceHolds}件`, href: "/drafts/", urgent: false, hint: "仕入価格・送料・手数料の入力で出品できます" });
  }
  if (s.listingHolds > 0) {
    out.push({ key: "holds", label: `入力待ちの出品 ${s.listingHolds}件`, href: "/drafts/", urgent: false, hint: "カテゴリ・状態・必須項目の確認" });
  }
  if (s.syncErrors > 0) {
    out.push({ key: "errors", label: `未解決の同期エラー ${s.syncErrors}件`, href: "/sync-errors/", urgent: false });
  }
  return out.sort((a, b) => Number(b.urgent) - Number(a.urgent));
}
