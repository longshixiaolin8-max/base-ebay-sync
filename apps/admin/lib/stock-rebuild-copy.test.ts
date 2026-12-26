import { describe, expect, it } from "vitest";
import { bulkRebuildConfirm, bulkRebuildNothing, stockRebuildConfirm, stockRebuildText, type StockRebuild } from "./stock-rebuild-copy";

const r = (currentQuantity: number, reconstructedQuantity: number, known = true): StockRebuild => ({
  known,
  currentQuantity,
  reconstructedQuantity,
  drifted: known && currentQuantity !== reconstructedQuantity,
});

describe("stock rebuild texts", () => {
  it("never calls a number it could not work out right", () => {
    expect(stockRebuildText(r(3, 3, false))).toContain("計算し直せません");
    expect(stockRebuildText(r(3, 3, false))).not.toContain("記録どおり");
    expect(stockRebuildText(r(3, 3))).toContain("記録どおり");
    expect(stockRebuildText(r(5, 2))).toContain("今の在庫は 5 個ですが、記録から計算すると 2 個");
  });

  it("says before, after and where it goes, and warns when it sells the product out", () => {
    expect(stockRebuildConfirm(r(5, 2))).toContain("5 個から 2 個に変えます");
    expect(stockRebuildConfirm(r(5, 2))).not.toContain("売り切れ");
    expect(stockRebuildConfirm(r(5, 0))).toContain("売り切れになり");
  });

  it("lists every product a bulk change touches, up to eight", () => {
    const text = bulkRebuildConfirm(Array.from({ length: 10 }, (_, i) => ({ title: `見本${i}`, preview: r(3, i === 0 ? 0 : 1) })));
    expect(text).toContain("10 件の在庫を変えます");
    expect(text).toContain("・見本0: 3 個 → 0 個(売り切れ)");
    expect(text).toContain("ほか 2 件");
    expect(text).not.toContain("見本8");
  });

  it("does not hide products it could not check", () => {
    expect(bulkRebuildNothing([r(3, 3), r(2, 2, false)], 1)).toBe("2 件を確かめました。直すところはありません。うち 1 件は記録が足りず、計算し直せませんでした。1 件は確かめられませんでした。");
  });
});
