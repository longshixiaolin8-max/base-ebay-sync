import { describe, expect, it } from "vitest";
import { auditEntryText } from "./audit-action-copy";

describe("audit entry wording", () => {
  it("names the shop that was connected", () => {
    expect(auditEntryText({ action: "oauth_connected", entityId: "ebay/abc" })).toBe("eBay をつなぎました");
    expect(auditEntryText({ action: "oauth_connected", entityId: "base/abc" })).toBe("BASE をつなぎました");
    expect(auditEntryText({ action: "oauth_connected", entityId: null })).toBe("外部アカウントを接続しました");
    expect(auditEntryText({ action: "unknown_action", entityId: "x" })).toBe("unknown_action");
  });
});
