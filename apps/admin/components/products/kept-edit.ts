/**
 * What the seller has typed on the product page and not saved. The page reads the product again after
 * a photo, the stock or the purchase cost is saved; without this, that put the saved text back over a
 * description still being written.
 */
export interface EditText {
  titleJa: string;
  descriptionJa: string;
  price: string;
  titleEn: string;
  descriptionEn: string;
}

export interface KeptEdit {
  /** Only the fields that differ from what was saved. */
  text: Partial<EditText>;
  /** A stock figure typed and not saved, with the figure it was typed over. */
  stock: { seen: number; typed: string } | null;
}

export const NOTHING_KEPT: KeptEdit = { text: {}, stock: null };

/** The fields the seller changed, as typed. Spaces at the ends of a one-line field are no change. */
export function typedText(now: EditText, saved: EditText): Partial<EditText> {
  const kept: Partial<EditText> = {};
  for (const key of Object.keys(saved) as Array<keyof EditText>) {
    const same = key === "descriptionJa" || key === "descriptionEn" ? now[key] === saved[key] : now[key].trim() === saved[key];
    if (!same) kept[key] = now[key];
  }
  return kept;
}

/** The product as it is now, with what the seller has typed on top. */
export function withKept(saved: EditText, kept: KeptEdit): EditText {
  return { ...saved, ...kept.text };
}

/** A typed stock figure stays only while the stock is still the one it was typed over: a sale since then makes it wrong. */
export function stockShown(stock: number | null, kept: KeptEdit): string {
  if (stock === null) return "";
  return kept.stock?.seen === stock ? kept.stock.typed : String(stock);
}
