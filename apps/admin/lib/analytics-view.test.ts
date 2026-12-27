import { describe, expect, it } from "vitest";
import { monthChange, periodLabel, profitRows } from "./analytics-view";

const parts = { revenueJpy: 80000, costJpy: 40000, feesJpy: 5000, shippingJpy: 5000, profitJpy: 30000 };
const none = { cost: 0, fees: 0 };
const shown = (rows: ReturnType<typeof profitRows>) => rows.map((r) => `${r.label} ${r.text}`);

describe("profitRows", () => {
  it("goes from the sales to the profit", () => {
    expect(shown(profitRows(parts, none))).toEqual(["売上 ¥80,000", "仕入れ −¥40,000", "手数料 −¥5,000", "送料 −¥5,000", "利益 ¥30,000"]);
    expect(profitRows(parts, none).map((r) => r.width)).toEqual([100, 50, 6, 6, 38]);
  });

  it("says a loss is one", () => {
    const rows = profitRows({ ...parts, costJpy: 73000, profitJpy: -3000 }, none);
    expect(rows.at(-1)).toMatchObject({ label: "赤字", text: "−¥3,000", tone: "loss" });
    // More lost than sold: no bar is longer than its box.
    expect(profitRows({ revenueJpy: 1000, costJpy: 9000, feesJpy: 0, shippingJpy: 0, profitJpy: -8000 }, none).every((r) => r.width >= 0 && r.width <= 100)).toBe(true);
  });

  it("names a missing amount instead of ¥0, and what a partial one leaves out", () => {
    const rows = profitRows({ ...parts, feesJpy: 0, profitJpy: 35000 }, { cost: 2, fees: 3 });
    expect(rows[1]).toMatchObject({ text: "−¥40,000", note: "2件の注文は未入力で、引いていません" });
    expect(rows[2]).toMatchObject({ text: "未入力", note: "3件の注文は未入力で、引いていません" });
    expect(rows[3]!.note).toBeUndefined();
    expect(profitRows({ ...parts, feesJpy: 0, profitJpy: 35000 }, none)[2]!.text).toBe("¥0");
  });

  it("adds up: other costs have their own line, rounding has none", () => {
    expect(shown(profitRows({ ...parts, profitJpy: 28000 }, none))).toContain("その他(広告費・両替・返金など) −¥2,000");
    expect(shown(profitRows({ ...parts, profitJpy: 32000 }, none))).toContain("その他(広告費・両替・返金など) +¥2,000");
    expect(profitRows({ ...parts, profitJpy: 29997 }, none)).toHaveLength(5);
  });

  it("is all zero without sales", () => {
    expect(shown(profitRows({ revenueJpy: 0, costJpy: 0, feesJpy: 0, shippingJpy: 0, profitJpy: 0 }, none))).toEqual(["売上 ¥0", "仕入れ ¥0", "手数料 ¥0", "送料 ¥0", "利益 ¥0"]);
  });
});

describe("monthChange and periodLabel", () => {
  it("do not call no change a rise", () => {
    expect([monthChange(null, "%"), monthChange(0, "%"), monthChange(12.5, "%"), monthChange(-0.2, "回")]).toEqual([
      null, { text: "先月と同じ", tone: "same" }, { text: "先月より +12.5%", tone: "up" }, { text: "先月より −0.2回", tone: "down" },
    ]);
  });

  it("write a day, a week and a month", () => {
    expect([periodLabel("2026-12-07", "daily"), periodLabel("2026-12-07", "weekly"), periodLabel("2027/1", "monthly")]).toEqual(["12/7", "12/7〜", "2027/1"]);
  });
});
