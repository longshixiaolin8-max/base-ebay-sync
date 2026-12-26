export interface ApprovableRow {
  ebayListingStatus: string | null;
  ebayListingError: string | null;
}

/**
 * Which of the chosen products one press may send to eBay. `look` are the ones that say
 * something the seller has to read first (eBay refused it, a listing fee to accept, its content
 * changed after the approval): those are approved one at a time, where that text is shown.
 */
export function splitForApproval<T extends ApprovableRow>(rows: T[]): { ready: T[]; look: T[] } {
  const waiting = rows.filter((r) => r.ebayListingStatus && !["published", "update_pending", "delisted"].includes(r.ebayListingStatus));
  const look = waiting.filter((r) => r.ebayListingStatus === "error" || Boolean(r.ebayListingError?.trim()));
  return { ready: waiting.filter((r) => !look.includes(r)), look };
}

export const lookFirstJa = (count: number) =>
  count > 0 ? `${count}件は、先に読んでほしいことがあるため外しました。「確認待ち」で1件ずつ確かめてください。` : "";
