import { apiErrorText } from "./api-error-text";
import type { EbayToShip, Parcel } from "./shipping-list";

/** This many orders in a row that cannot be read: the site itself is not answering. */
const IN_A_ROW = 3;

/** Only this order could not be read; anything else (signed out, not connected, quota spent, offline) stops them all. */
const onlyThisOne = (err: unknown): boolean => {
  const status = (err as { status?: unknown } | null)?.status;
  return status === 404 || status === 502;
};

/**
 * Reads the parcels' addresses one by one, those that failed before last. One that cannot be read is
 * noted and the next one read: it used to end the reading, and every press began with it again.
 */
export async function readEach(parcels: Parcel[], failedBefore: ReadonlySet<string>, read: (p: Parcel) => Promise<void>, atMost: number): Promise<{ failed: string[]; done: string[]; stopped: string | null }> {
  const inOrder = [...parcels].sort((a, b) => Number(failedBefore.has(a.externalOrderId)) - Number(failedBefore.has(b.externalOrderId)));
  const failed: string[] = [];
  const done: string[] = [];
  let row = 0;
  for (const p of inOrder.slice(0, atMost)) {
    try {
      await read(p);
      done.push(p.externalOrderId);
      row = 0;
    } catch (err) {
      if (!onlyThisOne(err)) return { failed, done, stopped: apiErrorText(err) };
      failed.push(p.externalOrderId);
      if (++row === IN_A_ROW) return { failed, done, stopped: apiErrorText(err) };
    }
  }
  return { failed, done, stopped: null };
}

export interface EbayToShipPage {
  orders: Record<string, EbayToShip>;
  nextOffset: number | null;
}

/** Every page of what eBay says about the orders to send. What was read before a failure is kept. */
export async function readEbayPages(get: (offset: number) => Promise<EbayToShipPage>, onPage: (orders: EbayToShipPage["orders"]) => void): Promise<void> {
  for (let offset: number | null = 0; offset !== null; ) {
    const page: EbayToShipPage = await get(offset);
    onPage(page.orders);
    offset = page.nextOffset != null && page.nextOffset > offset ? page.nextOffset : null;
  }
}

/** Said on the parcel itself, also on paper: nobody has looked whether it may go. */
export function unreadNote(p: Parcel, tried: { ebay: boolean; baseFailed: ReadonlySet<string> }): string | null {
  if (p.channel === "ebay") return tried.ebay && !p.ebay ? "eBay から、この注文の期限とキャンセルの有無を読めていません。送る前に、eBay の注文画面で確認してください。" : null;
  return !p.base && tried.baseFailed.has(p.externalOrderId) ? "BASE から、この注文の発送先を読めませんでした。BASE の管理画面で確認してください。" : null;
}
