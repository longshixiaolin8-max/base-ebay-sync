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
  /** Unresolved double sales (part of syncErrors); absent from an older API. */
  doubleSales?: number;
  /** eBay orders whose buyer asked to cancel (part of syncErrors); absent from an older API. */
  cancelRequests?: number;
  /** Recently cancelled or returned orders whose stock nobody decided on yet; absent from an older API. */
  awaitingRestock?: number;
  profitPolicySet: boolean;
  /** Ready to be approved; holds and what is already approved are not in it. Absent from an older API. */
  reviewPending?: number;
  setup?: SetupState;
}

export interface SetupState {
  baseConnected: boolean;
  ebayConnected: boolean;
  ebayPoliciesConfigured: boolean;
  ebayLocationConfigured: boolean;
  profitPolicySet: boolean;
  productsImported: boolean;
  autoPublishEnabled: boolean;
  /** V2: the shop saved a description template (定型文); absent from an older API. */
  templatesSaved?: boolean;
}

/** Steps the checklist shows but does not wait for: the setup is complete without them. */
export const OPTIONAL_SETUP_STEPS: ReadonlySet<keyof SetupState> = new Set(["templatesSaved", "autoPublishEnabled"]);

export interface SetupStep {
  key: keyof SetupState;
  label: string;
  href: string;
  done: boolean;
}

/**
 * V19 はじめに: the steps from sign-up to "BASEに登録するだけで海外販売", in order, each
 * linking to the one screen where it is done. The shop's description templates (V2 12章:
 * suggested from its own BASE descriptions, no AI) and auto-publish are last and optional.
 */
export function setupSteps(s: SetupState): SetupStep[] {
  return [
    { key: "baseConnected", label: "BASEを接続", href: "/onboarding/", done: s.baseConnected },
    { key: "ebayConnected", label: "eBayを接続", href: "/onboarding/", done: s.ebayConnected },
    { key: "ebayPoliciesConfigured", label: "eBay の送料・支払い・返品の設定", href: "/onboarding/", done: s.ebayPoliciesConfigured },
    { key: "ebayLocationConfigured", label: "発送元の住所", href: "/onboarding/", done: s.ebayLocationConfigured },
    { key: "productsImported", label: "取り込む商品を選ぶ", href: "/products/select/", done: s.productsImported },
    { key: "profitPolicySet", label: "赤字防止の設定（手数料・最低利益）", href: "/auto-publish-setup/", done: s.profitPolicySet },
    { key: "templatesSaved", label: "商品説明の定型文を作る（任意）", href: "/templates/", done: s.templatesSaved ?? false },
    { key: "autoPublishEnabled", label: "自動出品をオンにする（任意）", href: "/auto-publish-setup/", done: s.autoPublishEnabled },
  ];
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
  const doubleSales = s.doubleSales ?? 0;
  if (doubleSales > 0) {
    out.push({
      key: "doubleSale",
      label: `在庫より多く売れた注文があります ${doubleSales}件`,
      href: "/sync-errors/",
      urgent: true,
      hint: "どの注文が何個足りないかを確かめてください。用意できないときは、BASE の注文があれば、そちらを取り消してください(eBay で取り消すと評価に響きます)",
    });
  }
  const cancelRequests = s.cancelRequests ?? 0;
  if (cancelRequests > 0) {
    out.push({
      key: "cancelRequests",
      label: `eBay でキャンセルの申し出 ${cancelRequests}件`,
      href: "/sync-errors/",
      urgent: true,
      hint: "eBay のセラーハブで、受けるか断ってください",
    });
  }
  const awaitingRestock = s.awaitingRestock ?? 0;
  if (awaitingRestock > 0) {
    out.push({
      key: "restock",
      label: `キャンセル・返品された注文 ${awaitingRestock}件`,
      href: "/orders/?status=RESTOCK",
      urgent: false,
      hint: "注文を開いて、在庫に戻すか決めてください。戻すと、BASE と eBay でまた売れます",
    });
  }
  if (s.unshipped.count > 0) {
    out.push({
      key: "unshipped",
      label: `未発送の注文 ${s.unshipped.count}件`,
      href: "/orders/shipping/",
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
  // With setup state present, the はじめに checklist lists this step instead.
  if (!s.profitPolicySet && !s.setup) {
    out.push({ key: "policy", label: "赤字防止の設定（eBay手数料・最低利益）", href: "/auto-publish-setup/", urgent: false, hint: "未設定の間は自動出品が止まっています" });
  }
  if (s.priceHolds > 0) {
    out.push({ key: "priceHolds", label: `価格の条件不足で保留中の出品 ${s.priceHolds}件`, href: "/drafts/", urgent: false, hint: "仕入れ値・送料・手数料の入力で出品できます" });
  }
  if (s.listingHolds > 0) {
    out.push({ key: "holds", label: `入力待ちの出品 ${s.listingHolds}件`, href: "/drafts/", urgent: false, hint: "カテゴリ・状態・必須項目の確認" });
  }
  const review = s.reviewPending ?? 0;
  // Approving needs eBay; without it the setup list asks for the connection first.
  if (review > 0 && s.setup?.ebayConnected !== false) {
    out.push({ key: "review", label: `承認を待っている商品 ${review}件`, href: "/drafts/", urgent: false, hint: "英語の文と値段を見て、よければ「承認して出品」を押すと eBay に出ます" });
  }
  const otherErrors = s.syncErrors - doubleSales - cancelRequests;
  if (otherErrors > 0) {
    out.push({
      key: "errors",
      label: `同期エラー ${otherErrors}件`,
      href: "/sync-errors/",
      urgent: false,
      hint: "内容を確認し、もう起きていないものは「解決済み」にすると消えます",
    });
  }
  return out.sort((a, b) => Number(b.urgent) - Number(a.urgent));
}
