import { describe, expect, it } from "vitest";
import { isEmptyDetail, listingGaps, sellingSteps, wordsForTitle } from "./selling-steps";

const photos = (n: number) => Array.from({ length: n }, (_, i) => `https://example.com/${i}.jpg`);
type Row = Parameters<typeof sellingSteps>[0];
const row = (over: Partial<Row> = {}): Row => ({
  productId: "p1",
  images: photos(6),
  channelStatus: { base: "published", ebay: "published" },
  english: { title: "x".repeat(72), emptyDetails: [] },
  ...over,
});
const ids = (over: Partial<Row>) => sellingSteps(row(over)).map((s) => s.id);

describe("what to do for a product that does not sell", () => {
  it("asks for nothing when the listing lacks nothing", () => {
    expect(sellingSteps(row())).toEqual([]);
  });

  it("names what is missing, with today's numbers", () => {
    const steps = sellingSteps(row({ images: photos(2), english: { title: "Silver Ring", emptyDetails: ["Color", "Nameless"] } }));
    expect(steps.map((s) => s.id)).toEqual(["photos", "title", "details"]);
    expect(steps[0]!.why).toContain("写真は2枚です");
    expect(steps[1]!.why).toContain("いまは11文字で、80文字まで");
    expect(steps[2]!.why).toContain("色、Nameless");
  });

  it("says how many details are empty instead of listing them all", () => {
    const [step] = sellingSteps(row({ english: { title: "x".repeat(80), emptyDetails: ["A", "B", "C", "D", "E", "F", "G"] } }));
    expect(step!.why).toContain("A、B、C、D、E など7項目");
  });

  it("starts with the approval when the listing waits for it", () => {
    expect(ids({ channelStatus: { base: "published", ebay: "pending_approval" }, images: [] })).toEqual(["approve", "photos"]);
  });

  it("sends the seller only where the thing can be done", () => {
    const steps = sellingSteps(row({ images: photos(1), english: { title: "Ring", emptyDetails: ["Color"] } }));
    expect(steps.map((s) => s.link?.href ?? null)).toEqual([null, "/products/detail?id=p1", "/products/detail?id=p1"]);
    expect(steps[0]!.why).toContain("BASE の管理画面");
    // Listed on eBay alone: there is no BASE page to add them on.
    expect(ids({ channelStatus: { ebay: "published" }, images: photos(1) })).toEqual([]);
  });

  it("says nothing of the English text where nobody reads it, or where there is none", () => {
    const english = { title: "Ring", emptyDetails: ["Color"] };
    expect(ids({ channelStatus: { base: "published" }, english })).toEqual([]);
    expect(ids({ channelStatus: { ebay: "error" }, english })).toEqual([]);
    expect(ids({ english: null })).toEqual([]);
  });
});

describe("before a listing goes to eBay", () => {
  it("names the facts the title leaves out, and only those", () => {
    const details = { Metal: "Sterling Silver", Color: "Silver", "Main Stone": "Unknown", Brand: "Unbranded", Handmade: "Yes", Style: null, Era: "", "Metal Purity": "925" };
    expect(wordsForTitle("Silver Ring", details)).toEqual(["Sterling Silver"]);
    // "Gold" is not named by "Golden".
    expect(wordsForTitle("Golden Ring", { Color: "Gold" })).toEqual(["Gold"]);
    expect(wordsForTitle("STERLING-SILVER ring", details)).toEqual([]);
  });

  it("says a word once when several details hold it", () => {
    expect(wordsForTitle("Ring", { Color: "Silver", Metal: "Sterling Silver", "Base Metal": "sterling silver", Theme: "Cross" })).toEqual(["Sterling Silver", "Cross"]);
  });

  it("suggests no word there is no room for", () => {
    expect(wordsForTitle("x".repeat(74), { Color: "Silver" })).toEqual([]);
    expect(wordsForTitle("x".repeat(73), { Color: "Silver" })).toEqual(["Silver"]);
    expect(wordsForTitle("Ring", { Features: "y".repeat(31) })).toEqual([]);
  });

  it("puts the words into the advice, and general advice where there are none", () => {
    const why = (titleWords: string[]) => listingGaps({ photos: 9, onBase: true, english: { title: "Ring", emptyDetails: [], titleWords } })[0]!.why;
    expect(why(["Silver", "Vintage"])).toContain("題名にまだ無い言葉: Silver、Vintage。");
    expect(why([])).toContain("BASE に書いてあるものを足してください");
  });

  it("takes eBay's Unknown as empty, but not a word that contains it", () => {
    expect([null, undefined, " ", "unknown"].every(isEmptyDetail)).toBe(true);
    expect(isEmptyDetail("Unknown Pleasures")).toBe(false);
  });
});
