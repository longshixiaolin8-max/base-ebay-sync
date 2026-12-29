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
  /** What those fields held when the typing began: another value now means it changed meanwhile. */
  over: Partial<EditText>;
  /** BASE did not take the Japanese, which is still in the form. `hash` is the product as it was then. */
  refused: { why: "conflict" | "failed"; hash: string | null } | null;
  /** A stock figure typed and not saved, with the figure it was typed over. */
  stock: { seen: number; typed: string } | null;
}

export const NOTHING_KEPT: KeptEdit = { text: {}, over: {}, refused: null, stock: null };

export const JAPANESE_KEYS = ["titleJa", "descriptionJa", "price"] as const satisfies ReadonlyArray<keyof EditText>;

/** The fields the seller changed, as typed. Spaces at the ends of a one-line field are no change. */
export function typedText(now: EditText, saved: EditText): Partial<EditText> {
  const kept: Partial<EditText> = {};
  for (const key of Object.keys(saved) as Array<keyof EditText>) {
    const same = key === "descriptionJa" || key === "descriptionEn" ? now[key] === saved[key] : now[key].trim() === saved[key];
    if (!same) kept[key] = now[key];
  }
  return kept;
}

/** Without the fields that were just saved: the product about to be read again holds them. */
export function withoutSaved(text: Partial<EditText>, saved: ReadonlyArray<keyof EditText>): Partial<EditText> {
  return Object.fromEntries(Object.entries(text).filter(([key]) => !saved.includes(key as keyof EditText)));
}

/** What each typed field was typed over: remembered from the first letter until it is saved or put back. */
export function typedOver(text: Partial<EditText>, before: Partial<EditText>, saved: EditText): Partial<EditText> {
  return Object.fromEntries((Object.keys(text) as Array<keyof EditText>).map((key) => [key, before[key] ?? saved[key]]));
}

/** The typed fields whose saved text is not the one they were typed over: saving would replace a change made elsewhere. */
export function changedMeanwhile(kept: Pick<KeptEdit, "text" | "over">, saved: EditText): Array<keyof EditText> {
  return (Object.keys(kept.text) as Array<keyof EditText>).filter((key) => kept.over[key] !== undefined && kept.over[key] !== saved[key]);
}

/** The product as it is now, with what the seller has typed on top. */
export function withKept(saved: EditText, kept: Pick<KeptEdit, "text">): EditText {
  return { ...saved, ...kept.text };
}

/** A figure typed over the stock and not saved, readable or not. An emptied field asks for nothing. */
export function stockTyped(stock: number | null, typed: number | null | "invalid"): boolean {
  return stock !== null && typed !== null && typed !== stock;
}

/** A typed stock figure stays only while the stock is still the one it was typed over: a sale since then makes it wrong. */
export function stockShown(stock: number | null, kept: Pick<KeptEdit, "stock">): string {
  if (stock === null) return "";
  return kept.stock?.seen === stock ? kept.stock.typed : String(stock);
}
