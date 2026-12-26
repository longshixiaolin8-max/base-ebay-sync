/** 在庫の計算し直し: what the screens say about a stock number worked out from the records. */
export interface StockRebuild {
  /** False: the product's starting number was never recorded, so nothing can be worked out. */
  known: boolean;
  currentQuantity: number;
  reconstructedQuantity: number;
  drifted: boolean;
}

export function stockRebuildText(r: StockRebuild): string {
  if (!r.known) return `入荷や販売の記録がまだ足りないため、計算し直せません。今の在庫 ${r.currentQuantity} 個のままにしています。`;
  if (!r.drifted) return `今の在庫 ${r.currentQuantity} 個は、記録どおりです。直すところはありません。`;
  return `今の在庫は ${r.currentQuantity} 個ですが、記録から計算すると ${r.reconstructedQuantity} 個です。`;
}

const AFTER = "eBay に出品中なら、eBay の在庫も合わせます。BASE の在庫は変わりません。";

export function stockRebuildConfirm(r: StockRebuild): string {
  const soldOut = r.reconstructedQuantity === 0 ? "売り切れになり、eBay では買えなくなります。" : "";
  return `在庫を ${r.currentQuantity} 個から ${r.reconstructedQuantity} 個に変えます。${soldOut}${AFTER}よろしいですか?`;
}

const LISTED = 8;

/** One question for several products: each one that would change, with its numbers. */
export function bulkRebuildConfirm(rows: { title: string; preview: StockRebuild }[]): string {
  const lines = rows
    .slice(0, LISTED)
    .map(({ title, preview }) => `・${title}: ${preview.currentQuantity} 個 → ${preview.reconstructedQuantity} 個${preview.reconstructedQuantity === 0 ? "(売り切れ)" : ""}`);
  if (rows.length > LISTED) lines.push(`・ほか ${rows.length - LISTED} 件`);
  return `${rows.length} 件の在庫を変えます。\n${lines.join("\n")}\n${AFTER}よろしいですか?`;
}

/** Nothing to change among the products checked. `failed`: those whose check did not come back. */
export function bulkRebuildNothing(previews: StockRebuild[], failed: number): string {
  const unknown = previews.filter((p) => !p.known).length;
  const parts = [`${previews.length} 件を確かめました。直すところはありません。`];
  if (unknown > 0) parts.push(`うち ${unknown} 件は記録が足りず、計算し直せませんでした。`);
  if (failed > 0) parts.push(`${failed} 件は確かめられませんでした。`);
  return parts.join("");
}
