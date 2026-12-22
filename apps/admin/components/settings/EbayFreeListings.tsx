import { EBAY_INSERTION_FEE_NOTICE } from "@ai-ec/core/ebay-fee-preset";
import { UsageRow } from "./PlanTab";

/**
 * eBay's own free listings a month, next to this service's limits: past them eBay bills the
 * shop's eBay account an insertion fee for each listing (this service never charges it).
 * The count is the listings on eBay now; renewals and relists in the month count too.
 */
export function EbayFreeListingsRow({ listings }: { listings: { active: number; freePerMonth: number } }) {
  const over = listings.active > listings.freePerMonth;
  return (
    <>
      <UsageRow label="eBayで出品中の商品(eBayの出品手数料が無料の枠)" used={listings.active} limit={listings.freePerMonth} />
      <p className={`ebay-fee-notice${over ? " is-over" : ""}`}>
        {over ? `無料の枠(月${listings.freePerMonth}件)を超えています。` : ""}
        {EBAY_INSERTION_FEE_NOTICE}
      </p>
    </>
  );
}
