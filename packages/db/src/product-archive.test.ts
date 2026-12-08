import { describe, expect, it } from "vitest";
import { decideArchive, decideUnarchive } from "./product-archive.js";

describe("decideArchive", () => {
  it("archives a sold-out product", () => {
    expect(decideArchive({ status: "sold_out" }, { quantity: 0 })).toEqual({ ok: true, alreadyArchived: false });
    expect(decideArchive({ status: "active" }, null)).toEqual({ ok: true, alreadyArchived: false });
  });

  it("refuses to archive anything that can still be bought -- the limit can't be dodged that way", () => {
    expect(decideArchive({ status: "active" }, { quantity: 3 })).toEqual({ ok: false, error: "product_still_for_sale", quantity: 3 });
  });

  it("is idempotent", () => {
    expect(decideArchive({ status: "archived" }, { quantity: 0 })).toEqual({ ok: true, alreadyArchived: true });
  });
});

describe("decideUnarchive", () => {
  it("needs a free slot to bring back a sold-out archived product", () => {
    expect(decideUnarchive({ status: "archived" }, { quantity: 0 }, 499, 500)).toEqual({ ok: true, restoredStatus: "sold_out", countsTowardLimit: true });
    expect(decideUnarchive({ status: "archived" }, { quantity: 0 }, 500, 500)).toEqual({ ok: false, error: "product_quota_exceeded", used: 500, limit: 500 });
  });

  it("restores an archived product that was restocked without needing a slot -- it is already counted", () => {
    expect(decideUnarchive({ status: "archived" }, { quantity: 2 }, 500, 500)).toEqual({ ok: true, restoredStatus: "active", countsTowardLimit: false });
  });

  it("rejects a product that is not archived", () => {
    expect(decideUnarchive({ status: "active" }, { quantity: 0 }, 0, 500)).toEqual({ ok: false, error: "not_archived" });
  });
});
