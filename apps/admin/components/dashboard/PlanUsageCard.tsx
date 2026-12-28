"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { apiGet } from "@/lib/api-client";
import type { UsageStatus } from "@/components/settings/types";
import { UsageRow } from "@/components/settings/PlanTab";
import { EbayFreeListingsRow } from "@/components/settings/EbayFreeListings";

/** プランの利用状況 on the home page: the same numbers as the plan tab, the ones that stop things. */
export function PlanUsageCard() {
  const [usage, setUsage] = useState<UsageStatus | null>(null);
  useEffect(() => {
    apiGet<UsageStatus>("/admin/usage").then(setUsage).catch(() => setUsage(null));
  }, []);
  if (!usage) return null;
  return (
    <section className="home-card" aria-label="プランの利用状況">
      <h2>プランの利用状況</h2>
      <UsageRow label="管理している商品" used={usage.products.used} limit={usage.products.limit} />
      {usage.autoPublishToday && <UsageRow label="eBayへの自動出品(今日)" used={usage.autoPublishToday.used} limit={usage.autoPublishToday.limit} />}
      <UsageRow label="eBayへの送信(今月)" used={usage.ebaySyncs.used} limit={usage.ebaySyncs.limit} />
      {usage.photoUploads && <UsageRow label="送った写真(今月)" used={usage.photoUploads.used} limit={usage.photoUploads.limit} />}
      <UsageRow label="AIの利用(今月)" used={usage.aiGenerations.used} limit={usage.aiGenerations.limit} />
      {usage.ebayListings?.planCanExceed && <EbayFreeListingsRow listings={usage.ebayListings} />}
      <p className="home-empty" style={{ marginTop: "0.8rem" }}>
        このサービスの上限に達すると、その日・その月はそれ以上動かずに止まります。
        {usage.ebayListings?.planCanExceed && "eBay の無料の枠は eBay の決まりで、超えても出品は止まりません。"}
        <Link href="/billing">くわしく見る</Link>
      </p>
    </section>
  );
}
