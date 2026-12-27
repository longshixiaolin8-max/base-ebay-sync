import { describe, expect, it } from "vitest";
import { neighbours, openReviewFromSearch, openReviewSearch, reviewRows } from "./review-list";

const draft = { id: "d", productId: "p1", title: "リング", sku: "base-1", images: ["https://x/1.jpg"], sourceMismatch: false } as never;
const hold = { productId: "p2", sku: "base-2", title: "皿", gaps: [], gapLabels: [], missingAspects: [], reason: "needs_merchant", updatedAt: "" };

describe("the phone's review list", () => {
  it("lists what can be approved and what needs an answer together", () => {
    expect(reviewRows([draft], [hold, { ...hold, productId: "p3", missingAspects: ["Type", "Style"] }])).toEqual([
      { kind: "draft", productId: "p1", title: "リング", image: "https://x/1.jpg", todo: "内容を見て承認", tone: "info" },
      { kind: "hold", productId: "p2", title: "皿", image: null, todo: "商品情報の追記が必要", tone: "warn" },
      { kind: "hold", productId: "p3", title: "皿", image: null, todo: "2項目の入力が必要", tone: "warn" },
    ]);
  });

  it("tells a product on sale from one that is not out yet", () => {
    expect(reviewRows([], [{ ...hold, live: true }, { ...hold, live: true, missingAspects: ["Type"] }]).map((r) => r.todo)).toEqual(["販売中・変更が届いていません", "販売中・変更が届いていません"]);
  });

  it("knows the products before and after the open one", () => {
    const rows = reviewRows([draft], [hold, { ...hold, productId: "p3" }]);
    expect(neighbours(rows, { kind: "hold", productId: "p2" })).toEqual({ position: 2, previous: { kind: "draft", productId: "p1" }, next: { kind: "hold", productId: "p3" } });
    expect(neighbours(rows, { kind: "hold", productId: "p3" })).toMatchObject({ position: 3, next: null });
    expect(neighbours(rows, { kind: "hold", productId: "p1" })).toEqual({ position: 0, previous: null, next: null });
  });

  it("keeps the open product in the address", () => {
    for (const open of [{ kind: "draft", productId: "a b" }, { kind: "hold", productId: "p2" }] as const) {
      expect(openReviewFromSearch(openReviewSearch(open))).toEqual(open);
    }
    expect(openReviewFromSearch("")).toBeNull();
  });
});
