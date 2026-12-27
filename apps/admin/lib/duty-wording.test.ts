import * as core from "@ai-ec/core";
import { describe, expect, it } from "vitest";
import { allDutiesOnBuyer, DUTY_WORDING, ebayTemplateFor, htmlText, withDutyWording } from "./duty-wording";

describe("who pays the import duties, in the shop's English text", () => {
  it.each([
    "Import duties, taxes, and charges are not included in the item price or shipping cost. These charges are the buyer's responsibility.",
    "Buyers are responsible for customs duties; we do not pay them.",
    "Customs fees must be paid by the buyer.",
    "Any import tax is the buyer’s responsibility.",
    "Please note that you may have to pay import fees.",
    "We cannot ship DDP. Duties are paid by the customer.",
    "All parcels are sent DDU.",
  ])("finds it: %s", (text) => {
    expect(allDutiesOnBuyer(text).length).toBeGreaterThan(0);
    expect(allDutiesOnBuyer(withDutyWording(text))).toEqual([]);
  });

  it.each([
    "",
    DUTY_WORDING,
    "You will not pay any import duties.",
    "US buyers pay nothing extra for customs.",
    "Import duties are included for US buyers. Other buyers are responsible for customs fees.",
    "For countries outside the United States, import duties are the buyer's responsibility.",
    "Heavy-duty strap. The buyer pays return shipping.",
    "Buyers are responsible for return shipping.",
    "No import duties for buyers in the United States; you pay the price shown.",
    "Duty Free shop bag, shown in the photos.",
    "We are not responsible for customs delays. Thank you for your patience.",
    "Please give us your phone number; customs asks for it.",
  ])("leaves it: %s", (text) => {
    expect(allDutiesOnBuyer(text)).toEqual([]);
  });

  it("leaves every text this service proposes", () => {
    for (let i = 0; i < 30; i++) for (const p of core.proposeLayouts(`shop-${i}`)) expect(allDutiesOnBuyer(p.ebay)).toEqual([]);
  });

  it("replaces only those sentences", () => {
    const text = "Ships from Japan with tracking.\nImport duties are not included. Customs charges are the buyer's responsibility.\n\nPlease contact us with any questions.";
    expect(withDutyWording(text)).toBe(`Ships from Japan with tracking.\n${DUTY_WORDING}\n\nPlease contact us with any questions.`);
  });

  it("takes the sentence that goes on about those charges with it, and no other", () => {
    const usual = "Import duties, taxes, and charges are not included in the item price or shipping cost. These charges are the buyer's responsibility.";
    expect(allDutiesOnBuyer(usual)).toHaveLength(2);
    expect(withDutyWording(`${usual} Thank you.\n\nShips from Japan.`)).toBe(`${DUTY_WORDING} Thank you.\n\nShips from Japan.`);
    expect(allDutiesOnBuyer("Return shipping is not free. These charges are the buyer's responsibility.")).toEqual([]);
  });

  it("reads a description's words, and the fixed text of its category", () => {
    expect(allDutiesOnBuyer(htmlText("<p>Silver ring</p><p>Import duties are the <b>buyer&#39;s</b> responsibility.</p>"))).toEqual(["Import duties are the buyer's responsibility."]);
    const t = (channel: string, ebayCategoryId: string) => ({ channel, ebayCategoryId });
    const all = [t("base", ""), t("ebay", "7"), t("ebay", "")];
    expect([ebayTemplateFor(all, "7"), ebayTemplateFor(all, "8"), ebayTemplateFor(all, null), ebayTemplateFor([t("base", ""), t("ebay", "7")], "8")]).toEqual([all[1], all[2], all[2], undefined]);
  });
});
