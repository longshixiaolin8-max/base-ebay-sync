import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { connectionText } from "./connection-copy";
import { failedJobText, jobChannel, jobStatusText, jobTypeText } from "./sync-job-copy";

describe("sync work in the seller's words", () => {
  it("never calls work finished that was only handed over", () => {
    expect(jobStatusText({ type: "ai_generate", status: "completed" }, true).label).toBe("始めました");
    expect(jobStatusText({ type: "ebay_update", status: "completed" }, true).label).toBe("送りました");
    expect(jobStatusText({ type: "ai_generate", status: "pending" }, false).label).toContain("eBay をつなぐと");
    expect(jobStatusText({ type: "ai_generate", status: "pending" }, true).label).toBe("順番待ち");
    expect(jobStatusText({ type: "channel_inventory_push", status: "failed" }, false)).toEqual({ label: "できませんでした", tone: "error" });
    expect(jobTypeText("something_new")).toBe("そのほかの作業");
  });

  it("promises an automatic retry only where there is one", () => {
    expect(failedJobText("channel_inventory_push")).toContain("自動で");
    expect(failedJobText("ebay_tracking_upload")).not.toContain("自動で");
  });

  it("names the site only when it is known", () => {
    expect(jobChannel("channel_inventory_push", { soldChannel: "ebay", otherChannel: "base" })).toBe("base");
    expect(jobChannel("channel_inventory_push", null)).toBeNull();
    expect(jobChannel("ebay_tracking_upload", {})).toBe("ebay");
    expect(jobChannel("ai_generate", { channel: "ebay" })).toBeNull();
  });
});

describe("connectionText", () => {
  const states = ["HEALTHY", "ISOLATED", "RECOVERING", "RECONCILING", "DEGRADED"] as const;

  it("never shows the server's English notes", () => {
    for (const state of states) {
      const { label, text } = connectionText("BASE", { connected: true, state, reasons: ["sync confidence score is 40/100 over the last 24h"] });
      expect(`${label}${text}`).not.toMatch(/confidence|score/);
      expect(label).toMatch(/[ぁ-んァ-ヶ一-龠]/);
    }
  });

  it("asks to connect again only when the login is refused; a busy site comes back by itself", () => {
    const auth = connectionText("eBay", { connected: true, state: "ISOLATED", reasons: ["3 rate-limit errors", "an authentication failure was recorded for ebay in the last 15min"] });
    expect(auth.text).toContain("「再接続」");
    const busy = connectionText("eBay", { connected: true, state: "ISOLATED", reasons: ["3 rate-limit errors"] });
    expect(busy.text).toContain("自動で再開");
    expect(busy.text).not.toContain("再接続");
    // The words are the server's own.
    expect(readFileSync(new URL("../../../packages/db/src/channel-isolation.ts", import.meta.url), "utf8")).toContain('AUTH_FAILURE_REASON = "an authentication failure was recorded"');
    // Never connected: neither healthy nor broken, whatever the state says.
    for (const state of states) expect(connectionText("eBay", { connected: false, state }).label).toBe("未接続");
  });
});
