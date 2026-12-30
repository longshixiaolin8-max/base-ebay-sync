import { ApiError } from "./api-client";

/** Putting away products that are no longer on BASE (POST /admin/products/{id}/put-away). */

export interface GoneRow {
  title: string;
  sourceChannel: string;
  status: string;
  baseListingState: string | null;
}

/** Of the chosen products, those that can be put away: not on BASE any more, as far as this page knows. */
export function toPutAway<T extends GoneRow>(rows: T[]): T[] {
  return rows.filter((r) => r.sourceChannel === "base" && r.baseListingState === "gone" && r.status !== "archived");
}

export function putAwayQuestion(titles: string[]): string {
  const names = titles.slice(0, 5).map((t) => `・${t}`).join("\n") + (titles.length > 5 ? `\nほか${titles.length - 5}件` : "");
  return `BASE に見つからない商品${titles.length}件を片づけます。よろしいですか？\n\n${names}\n\nこのサービスの在庫の数を0にして、アーカイブします。BASE と eBay は変わりません。商品と注文の記録は残り、あとで元に戻せます。`;
}

/** The refusals that every other product would get too: going on would only repeat them. */
const FOR_ALL = new Set(["base_unread", "base_not_connected", "base_quota"]);

export function stopsPuttingAway(err: unknown): boolean {
  if (!(err instanceof ApiError)) return true; // no answer at all
  if (err.status === 401 || err.status === 402 || err.status === 403 || err.status >= 500) return true;
  try {
    return FOR_ALL.has((JSON.parse(err.message) as { error?: string }).error ?? "");
  } catch {
    return false;
  }
}

/** What came of it. `left`: not tried, because it stopped on the way. */
export function putAwayResult(done: number, refused: string[], left: number): string {
  return [
    done > 0 ? `${done}件を片づけました` : "",
    refused.length > 0 ? `${refused.length}件は片づけられませんでした — ${refused.slice(0, 3).join(" / ")}${refused.length > 3 ? ` / ほか${refused.length - 3}件` : ""}` : "",
    left > 0 ? `残りの${left}件は、まだ試していません` : "",
  ]
    .filter(Boolean)
    .join("。");
}
