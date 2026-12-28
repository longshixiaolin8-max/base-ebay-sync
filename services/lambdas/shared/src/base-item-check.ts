/**
 * Before a BASE item goes to eBay for the first time (decision 108): BASE is asked whether the
 * item has variations (サイズ・色). Its eBay listing would be one item with every size's stock
 * added up, so a buyer could not choose a size and one that is sold out could be sold. Until
 * eBay's multi-variation listings are supported (V3-PLAN A3) such an item is not listed.
 *
 * Asked at that moment, not read from this service's own record: a shop can add variations at
 * any time, and the record does not hold them.
 */
import { BaseAdapter } from "@ai-ec/adapter-base";
import type { Database } from "@ai-ec/db";
import { baseQuotaScope, runWithApiQuota } from "./api-quota.js";
import type { BaseAppCredentials } from "./channel-adapters.js";
import { getAppCredentials, getValidAccessToken, listConnectedAccountIds } from "./secrets.js";

export type BaseItemHold = "variations" | "not_found" | "not_connected";

/** Shown to the seller as why the item is not on eBay. */
export const BASE_ITEM_HOLD_MESSAGES: Record<BaseItemHold, string> = {
  variations:
    "サイズや色などの種類がある商品は、まだ eBay に出せません。1つの商品として出すと、買い手が種類を選べず、売り切れた種類が売れてしまうためです。eBay に出したい種類だけを、BASE で別の商品として登録すると出せます。",
  not_found: "BASE にこの商品が見つからないため、eBay への出品を止めました。BASE で削除していないか確認してください。",
  not_connected: "BASE とのつながりが切れているため、eBay への出品を止めました。設定から BASE をつなぎ直してから、もう一度承認してください。",
};

/** Auto-publish does not put on eBay what the shop does not show yet; the seller may, by approving it (decision 212). */
export const HIDDEN_ON_BASE_MESSAGE = "BASE で非公開の商品なので、自動では eBay に出していません。eBay に出してよければ、承認してください。";

/** "hidden": 非公開 in the shop. "quota": BASE's hourly or daily limit is spent; ask again later. Throws when BASE cannot be read. */
export async function checkBaseItemForEbay(db: Database, tenantId: string, sku: string): Promise<"ok" | "hidden" | "quota" | BaseItemHold> {
  if (!sku.startsWith("base-")) return "ok"; // made here for eBay: no variations
  const [accountId] = await listConnectedAccountIds(db, tenantId, "base");
  if (!accountId) return "not_connected";
  const adapter = new BaseAdapter(await getAppCredentials<BaseAppCredentials>("base"));
  const accessToken = await getValidAccessToken(db, tenantId, adapter, accountId);
  const run = await runWithApiQuota(db, baseQuotaScope(accountId), () => adapter.getProduct(accessToken, sku.slice("base-".length)), { share: 1 });
  if (!run.ran) return "quota";
  if (!run.value) return "not_found";
  if (run.value.hasVariations) return "variations";
  return run.value.hidden ? "hidden" : "ok";
}
