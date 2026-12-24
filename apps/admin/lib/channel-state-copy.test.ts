import { describe, expect, it } from "vitest";
import { channelStateText } from "./channel-state-copy";

describe("connection state wording", () => {
  it("never shows the raw code", () => {
    for (const s of ["HEALTHY", "DEGRADED", "ISOLATED", "RECOVERING", "RECONCILING"] as const) {
      expect(channelStateText(s)).not.toMatch(/[A-Z]/);
    }
    expect(channelStateText("HEALTHY")).toBe("接続済み");
    expect(channelStateText(undefined)).toBe("確認中...");
  });
});
