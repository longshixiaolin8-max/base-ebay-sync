import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emitChannelIsolatedMetric, emitSyncErrorMetric, emitSecurityDenialMetric } from "./metrics.js";

describe("metrics", () => {
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
  });

  afterEach(() => {
    logSpy.mockRestore();
  });

  it("emits a structured log line for a sync error with both the channel and error code", () => {
    emitSyncErrorMetric("ebay", "ai_generate_failed");

    expect(logSpy).toHaveBeenCalledTimes(1);
    const emitted = JSON.parse(logSpy.mock.calls[0]![0] as string);
    expect(emitted).toEqual({ event: "sync_error", channel: "ebay", errorCode: "ai_generate_failed" });
  });

  it("falls back to 'unknown' for a null channel", () => {
    emitSyncErrorMetric(null, "sales_poll_failed");
    const emitted = JSON.parse(logSpy.mock.calls[0]![0] as string);
    expect(emitted.channel).toBe("unknown");
  });

  it("emits private-data-free security counters with a fixed type dimension", () => {
    emitSecurityDenialMetric("ebay_signature_invalid");
    expect(logSpy).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(logSpy.mock.calls[0]![0] as string);
    expect(payload).toEqual({ event: "security_denial", eventType: "ebay_signature_invalid" });
  });

  it("emits a structured log line for channel isolation", () => {
    emitChannelIsolatedMetric("ebay");

    const emitted = JSON.parse(logSpy.mock.calls[0]![0] as string);
    expect(emitted).toEqual({ event: "channel_isolated", channel: "ebay" });
  });
});
