import { describe, expect, it } from "vitest";
import { draftChannels, IMPLEMENTED_CHANNELS, otherChannels } from "./channel.js";

describe("otherChannels", () => {
  it("returns every implemented channel except the one given, with today's 3 implemented channels", () => {
    expect(otherChannels("base")).toEqual(["ebay", "shopify"]);
    expect(otherChannels("ebay")).toEqual(["base", "shopify"]);
    expect(otherChannels("shopify")).toEqual(["base", "ebay"]);
  });

  it("defaults to IMPLEMENTED_CHANNELS when no explicit channel list is given", () => {
    expect(otherChannels("base")).toEqual(IMPLEMENTED_CHANNELS.filter((c) => c !== "base"));
  });

  it("stays correct for an arbitrary N-channel list, not just today's 2", () => {
    expect(otherChannels("base", ["base", "ebay", "shopify"])).toEqual(["ebay", "shopify"]);
    expect(otherChannels("shopify", ["base", "ebay", "shopify"])).toEqual(["base", "ebay"]);
  });

  it("returns an empty array when the channel is the only one in the list", () => {
    expect(otherChannels("base", ["base"])).toEqual([]);
  });
});

describe("draftChannels", () => {
  it("drafts a BASE product for every other channel, and an eBay-home product for eBay only", () => {
    expect(draftChannels("base")).toEqual(otherChannels("base"));
    expect(draftChannels("ebay")).toEqual(["ebay"]);
  });
});
