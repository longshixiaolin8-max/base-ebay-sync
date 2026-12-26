import { listingFeeHoldMessage } from "@ai-ec/core/ebay-fee-preset";
import { describe, expect, it } from "vitest";
import { lookFirstJa, splitForApproval } from "./bulk-approval";

const row = (id: string, ebayListingStatus: string | null, ebayListingError: string | null = null) => ({ id, ebayListingStatus, ebayListingError });
const split = (...rows: ReturnType<typeof row>[]) => {
  const { ready, look } = splitForApproval(rows);
  return [ready.map((r) => r.id), look.map((r) => r.id)];
};

describe("approving several products with one press", () => {
  it("sends only the ones with nothing left to read", () => {
    expect(
      split(
        row("waiting", "pending_approval"),
        row("fee", "pending_approval", listingFeeHoldMessage(2000)),
        row("refused", "error", "No <Item.Country> exists"),
        row("refused without a reason", "error"),
        row("blank reason", "pending_approval", " "),
      ),
    ).toEqual([["waiting", "blank reason"], ["fee", "refused", "refused without a reason"]]);
  });

  it("leaves out what is on eBay, was ended, or has no eBay listing", () => {
    expect(split(row("on", "published"), row("on, change refused", "published", "x"), row("updating", "update_pending"), row("ended", "delisted"), row("none", null))).toEqual([[], []]);
  });

  it("says how many were left out, and nothing when none were", () => {
    expect(lookFirstJa(2)).toContain("2件");
    expect(lookFirstJa(0)).toBe("");
  });
});
