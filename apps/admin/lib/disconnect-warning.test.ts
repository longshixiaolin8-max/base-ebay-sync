import { describe, expect, it } from "vitest";
import { disconnectWarning } from "./connection-copy";

describe("what the seller reads before disconnecting", () => {
  it("says how many listings go on selling, and what goes wrong with them", () => {
    expect(disconnectWarning("base", 3).join("")).toMatch(/eBay に出品中の3件は、そのまま売られ続けます。BASE で売れても eBay の在庫は減らない/);
    expect(disconnectWarning("ebay", 1).join("")).toMatch(/1件は、そのまま売られ続けます。売れても BASE の在庫は減りません/);
  });
  it("does not speak of listings there are none of", () => {
    for (const site of ["base", "ebay"] as const) expect(disconnectWarning(site, 0).join("")).not.toContain("売られ続け");
    expect(disconnectWarning("shopify", null).join("")).not.toContain("eBay");
  });
  it("does not take a number it could not read for none", () => {
    for (const site of ["base", "ebay"] as const) {
      const said = disconnectWarning(site, null).join("");
      expect(said).toContain("eBay に出品中の商品があれば、そのまま売られ続けます。");
      expect(said).not.toMatch(/null|0件/);
    }
  });
});
