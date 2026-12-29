import { describe, expect, it } from "vitest";
import { toastMs } from "./toast-ms";

describe("how long a notice stays", () => {
  it("grows with its length, and ends for the longest", () => {
    expect(toastMs("保存しました。")).toBe(6_000);
    expect(toastMs("あ".repeat(100))).toBe(19_000);
    expect(toastMs("あ".repeat(5_000))).toBe(30_000);
  });
});
