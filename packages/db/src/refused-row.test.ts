import { describe, expect, it } from "vitest";
import { isRefusedRow } from "./refused-row.js";

describe("isRefusedRow", () => {
  it("is true for a value or a rule of the table, also inside another error", () => {
    expect(isRefusedRow({ code: "22003" })).toBe(true);
    expect(isRefusedRow(Object.assign(new Error("Failed query"), { cause: { code: "23502" } }))).toBe(true);
  });

  it("is false for what would stop every row, and for numbers that only look alike", () => {
    for (const err of [null, undefined, "22003", new Error("22003"), { code: "ECONNRESET" }, { code: "57014" }, { code: "40P01" }, { code: 22003 }, { code: "2200" }, { cause: { code: "08006" } }]) {
      expect(isRefusedRow(err)).toBe(false);
    }
  });
});
