import type { AspectOption, ListingHold } from "./ListingHoldsPanel";

/** What the seller typed per product and item specific, and has not saved: kept here so that opening another product does not lose it. */
export type TypedAnswers = Readonly<Record<string, Readonly<Record<string, string>>>>;

type Asked = Pick<ListingHold, "productId" | "missingAspects" | "aspectOptions" | "merchantAspects">;

export const askedOptions = (hold: Asked): AspectOption[] => hold.aspectOptions ?? hold.missingAspects.map((name) => ({ name, selectionOnly: false, values: [] }));

export const answerShown = (hold: Asked, typed: TypedAnswers, name: string): string => typed[hold.productId]?.[name] ?? hold.merchantAspects?.[name] ?? "";

/** Every answer on the screen, with the ones emptied after they had been saved (saving "" takes them away). */
export function answersToSave(hold: Asked, typed: TypedAnswers): Record<string, string> {
  return Object.fromEntries(
    askedOptions(hold)
      .map(({ name }) => [name, answerShown(hold, typed, name).trim()] as const)
      .filter(([name, value]) => value !== "" || Boolean(hold.merchantAspects?.[name])),
  );
}

export function hasUnsavedAnswers(hold: Asked, typed: TypedAnswers): boolean {
  return askedOptions(hold).some(({ name }) => answerShown(hold, typed, name).trim() !== (hold.merchantAspects?.[name] ?? ""));
}

/** Without what was just sent; a letter typed since stays. */
export function withoutSent(typed: TypedAnswers, productId: string, sent: Readonly<Record<string, string>>): TypedAnswers {
  const left = Object.entries(typed[productId] ?? {}).filter(([name, value]) => value.trim() !== (sent[name] ?? ""));
  return { ...typed, [productId]: Object.fromEntries(left) };
}
