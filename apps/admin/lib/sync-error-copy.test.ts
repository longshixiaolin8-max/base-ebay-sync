import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ERROR_CODE_LABEL, laterOrderText } from "./sync-error-copy";

/**
 * Every errorCode the workers write, read from their source: a hand-kept list let five codes
 * reach the seller's screen without an explanation.
 */
const LAMBDAS = join(__dirname, "../../../services/lambdas");
const EMITTED_ERROR_CODES = [
  ...new Set(
    readdirSync(LAMBDAS, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .flatMap((d) => {
        const src = join(LAMBDAS, d.name, "src");
        return readdirSync(src)
          .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
          .flatMap((f) => [...readFileSync(join(src, f), "utf8").matchAll(/errorCode: "([a-z_]+)"/g)].map((m) => m[1]!));
      }),
  ),
  // Built from the job type, so not found by the search above.
  "ebay_publish_failed",
  "ebay_update_failed",
  "ebay_seller_setup_required",
];

describe("ERROR_CODE_LABEL", () => {
  it("has an entry for every errorCode the backend actually emits", () => {
    const missing = EMITTED_ERROR_CODES.filter((code) => !ERROR_CODE_LABEL[code]);
    expect(EMITTED_ERROR_CODES.length).toBeGreaterThan(20);
    expect(missing).toEqual([]);
  });

  it("gives every entry a non-empty title, summary, cause, and at least one step", () => {
    for (const [code, copy] of Object.entries(ERROR_CODE_LABEL)) {
      expect(copy.title, `${code}.title`).toBeTruthy();
      expect(copy.summary, `${code}.summary`).toBeTruthy();
      expect(copy.cause, `${code}.cause`).toBeTruthy();
      expect(copy.steps.length, `${code}.steps`).toBeGreaterThan(0);
    }
  });

  it("marks the eBay seller-setup-required error as a dead end for the retry button, not a false promise", () => {
    // sync_errors never carries a jobId for an ebay_publish/ebay_update failure (see
    // ebay-sync-worker's recordSyncError call), so the detail page's retry button
    // (gated on error.jobId) can never actually appear for this code -- retryable: true
    // here would describe a button the user will never see.
    expect(ERROR_CODE_LABEL.ebay_seller_setup_required?.retryable).toBe(false);
  });

  it("marks the eBay tracking-upload failure as retryable -- it's the one job type that does carry a jobId", () => {
    expect(ERROR_CODE_LABEL.ebay_tracking_sync_failed?.retryable).toBe(true);
  });
});

describe("laterOrderText", () => {
  it("names the site and the order that came second", () => {
    expect(laterOrderText({ errorCode: "possible_double_sale", channel: "ebay", payload: { externalOrderId: "12-345" } })).toBe(
      "後から入った注文: eBay の注文 12-345",
    );
    expect(laterOrderText({ errorCode: "possible_double_sale", channel: "base", payload: null })).toBe("後から入った注文: BASE");
  });

  it("is only for double sales", () => {
    expect(laterOrderText({ errorCode: "inventory_drift", channel: "ebay", payload: { externalOrderId: "1" } })).toBeNull();
  });

  it("tells the shop to cancel the BASE order, not the eBay one", () => {
    expect(ERROR_CODE_LABEL.possible_double_sale!.steps.join("")).toContain("BASE の注文を取り消して");
  });
});
