import { describe, expect, it } from "vitest";
import { restockDoneText, restockPrompt, restockResultText, showsRestockBox } from "./order-restock";

describe("putting a cancelled or returned order's stock back", () => {
  it("is offered for cancelled, returned and refunded orders only", () => {
    expect(["CANCELLED", "RETURNED", "REFUNDED"].map(showsRestockBox)).toEqual([true, true, true]);
    expect(["ORDER_RECEIVED", "PAID", "SHIPPED", "DELIVERED", "RETURN_REQUESTED"].some(showsRestockBox)).toBe(false);
  });

  it("says why, and the exact numbers before and after", () => {
    const state = { eligible: true, quantity: 2, stock: 0 };
    expect(restockPrompt(state, "CANCELLED")).toBe(
      "この注文はキャンセルされました。売れたときに在庫を 2 個減らしたままです。商品が手元にあるなら、在庫を 0 個 → 2 個 に戻して、BASE と eBay でまた売れるようにできます。",
    );
    expect(restockPrompt(state, "RETURNED")).toMatch(/返品されました.*仕入れ値はこの注文から引かず/);
  });

  it("reports the result, and that nothing changed when BASE failed", () => {
    expect(restockResultText({ before: 0, after: 1, base: { status: "applied" }, ebay: { status: "queued" } })).toBe(
      "在庫を 0 個 → 1 個 に戻しました。eBay にも続けて反映します(結果は商品ページの履歴に出ます)。",
    );
    expect(restockResultText({ before: 0, after: 1, base: { status: "failed", message: "BASE 503" } })).toContain("在庫は変えていません");
    expect(restockDoneText({ at: "2026-12-23T08:05:00Z", before: 0, after: 1 })).toMatch(/\(0 個 → 1 個\)。$/);
    expect(restockDoneText({ at: "2026-12-23T08:05:00Z", before: 0, after: 1, costTakenOffJpy: 12000 })).toContain("仕入れ値(1点 ¥12,000)は、この注文の利益から引くのをやめました");
  });
});
