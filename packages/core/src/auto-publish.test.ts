import { describe, expect, it } from "vitest";
import { AutoPublishPolicy, DEFAULT_AUTO_PUBLISH_POLICY, evaluateAutoPublish, type AutoPublishInput } from "./auto-publish.js";

const ON: AutoPublishPolicy = { ...DEFAULT_AUTO_PUBLISH_POLICY, enabled: true, acknowledgedListingFees: true };

/** An unbranded used kimono whose condition and material the merchant stated in BASE. */
function clean(): AutoPublishInput {
  return {
    product: { priceJpy: 8000, title: "正絹 小紋 着物", descriptionJa: "目立つ汚れなし。素材: 正絹", brand: null },
    draft: {
      titleEn: "Vintage Japanese Silk Komon Kimono Floral",
      descriptionHtmlEn: "<p>Pure silk komon kimono in good used condition.</p>",
      // Exactly what the real guardrail produces for this product: authenticity is never
      // "confirmed", so needsHumanReview would be true -- this gate must still pass it.
      confidenceFlags: { brand: "unknown", material: "confirmed", size: "unknown", authenticity: "uncertain", condition: "confirmed" },
      itemSpecifics: { Brand: null, Material: "Silk", Size: null },
      categoryCandidates: [{ ebayCategoryId: "155247" }],
    },
  };
}

describe("evaluateAutoPublish", () => {
  it("publishes a clean draft even though needsHumanReview would be true (the 0% automation fix)", () => {
    expect(evaluateAutoPublish(ON, clean())).toEqual({ publish: true });
  });

  it("never publishes without the merchant's prior approval (default policy is off)", () => {
    const d = evaluateAutoPublish(DEFAULT_AUTO_PUBLISH_POLICY, clean());
    expect(d).toMatchObject({ publish: false, reasons: expect.arrayContaining(["policy_disabled", "fees_not_acknowledged"]) });
  });

  it("refuses a policy that is enabled without acknowledging listing fees", () => {
    expect(AutoPublishPolicy.safeParse({ ...DEFAULT_AUTO_PUBLISH_POLICY, enabled: true }).success).toBe(false);
    expect(AutoPublishPolicy.safeParse({ ...ON, minPriceJpy: 5000, maxPriceJpy: 1000 }).success).toBe(false);
  });

  it("holds anything the AI inferred rather than read from the source", () => {
    const x = clean();
    x.draft.confidenceFlags.size = "uncertain";
    x.draft.itemSpecifics.Size = "M";
    expect(evaluateAutoPublish(ON, x)).toMatchObject({ publish: false, reasons: ["unverified_size"] });
  });

  it("allows an unknown fact that the draft leaves empty (nothing is asserted)", () => {
    const x = clean();
    x.draft.confidenceFlags.material = "unknown";
    x.draft.itemSpecifics.Material = null;
    expect(evaluateAutoPublish(ON, x).publish).toBe(true);
  });

  it("treats eBay's own 'Unbranded' placeholder as no brand", () => {
    const x = clean();
    x.draft.itemSpecifics.Brand = "Unbranded";
    expect(evaluateAutoPublish(ON, x).publish).toBe(true);
  });

  it("holds branded items unless the merchant allowed brands they stated themselves", () => {
    const x = clean();
    x.product.brand = "Louis Vuitton";
    x.draft.itemSpecifics.Brand = "Louis Vuitton";
    x.draft.confidenceFlags.brand = "confirmed";
    expect(evaluateAutoPublish(ON, x)).toMatchObject({ publish: false, reasons: ["branded_item"] });
    expect(evaluateAutoPublish({ ...ON, allowSellerStatedBrands: true }, x).publish).toBe(true);
    // ...but never a brand the AI added on its own, even with that setting on.
    const y = clean();
    y.draft.itemSpecifics.Brand = "Gucci";
    expect(evaluateAutoPublish({ ...ON, allowSellerStatedBrands: true }, y)).toMatchObject({
      publish: false,
      reasons: expect.arrayContaining(["unverified_brand", "branded_item"]),
    });
  });

  it("holds when the condition wasn't stated by the merchant", () => {
    const x = clean();
    x.draft.confidenceFlags.condition = "uncertain";
    expect(evaluateAutoPublish(ON, x)).toMatchObject({ reasons: ["condition_not_stated"] });
  });

  it("holds authenticity claims in the English text", () => {
    const x = clean();
    x.draft.titleEn = "Authentic Vintage Silk Kimono";
    expect(evaluateAutoPublish(ON, x)).toMatchObject({ reasons: ["authenticity_claim"] });
  });

  it("holds restricted items, matching Japanese as substrings and English as whole words", () => {
    const x = clean();
    x.product.descriptionJa = "象牙の根付です";
    expect(evaluateAutoPublish(ON, x)).toMatchObject({ reasons: ["restricted_keyword"], matchedKeywords: ["象牙"] });
    const y = clean();
    y.draft.descriptionHtmlEn = "<p>A swordfish pattern obi.</p>"; // not "sword"
    expect(evaluateAutoPublish(ON, y).publish).toBe(true);
    const z = clean();
    z.draft.descriptionHtmlEn = "<p>Antique sword guard.</p>";
    expect(evaluateAutoPublish(ON, z)).toMatchObject({ matchedKeywords: ["sword"] });
  });

  it("holds a description that names another product, and what the seller was asked to confirm", () => {
    expect(evaluateAutoPublish(ON, { ...clean(), anotherProduct: true })).toMatchObject({ publish: false, reasons: ["other_product_in_description"] });
    expect(evaluateAutoPublish(ON, { ...clean(), confirmFirst: true })).toMatchObject({ publish: false, reasons: ["confirm_first"] });
    expect(evaluateAutoPublish(ON, { ...clean(), anotherProduct: false, confirmFirst: false })).toEqual({ publish: true });
  });

  it("respects the merchant's price range", () => {
    expect(evaluateAutoPublish({ ...ON, minPriceJpy: 10_000, maxPriceJpy: null }, clean())).toMatchObject({ reasons: ["price_below_min"] });
    expect(evaluateAutoPublish({ ...ON, minPriceJpy: null, maxPriceJpy: 5_000 }, clean())).toMatchObject({ reasons: ["price_above_max"] });
  });
});
