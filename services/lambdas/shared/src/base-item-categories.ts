import { BaseAdapter } from "@ai-ec/adapter-base";
import type { ShopCategories } from "@ai-ec/core";
import type { Database } from "@ai-ec/db";
import { baseQuotaScope, runWithApiQuota } from "./api-quota.js";
import type { BaseAppCredentials } from "./channel-adapters.js";
import { getAppCredentials, getValidAccessToken, listConnectedAccountIds } from "./secrets.js";
import { hasSubrequestBudget } from "./request-scope.js";

/**
 * The categories the seller put this item in on BASE (V3-PLAN A7), or null when BASE cannot be
 * asked now: not connected, its limit spent, or an error. It only helps to tell what the item
 * is, so the listing goes on without it and nothing here fails the job.
 */
export async function readBaseItemCategories(db: Database, tenantId: string, sku: string): Promise<ShopCategories | null> {
  if (!sku.startsWith("base-") || !hasSubrequestBudget(10)) return null;
  try {
    const [accountId] = await listConnectedAccountIds(db, tenantId, "base");
    if (!accountId) return null;
    const adapter = new BaseAdapter(await getAppCredentials<BaseAppCredentials>("base"));
    const accessToken = await getValidAccessToken(db, tenantId, adapter, accountId);
    const run = await runWithApiQuota(db, baseQuotaScope(accountId), () => adapter.getItemCategories(accessToken, sku.slice("base-".length)), { minCalls: 2 });
    return run.ran ? run.value : null;
  } catch (err) {
    console.log(JSON.stringify({ event: "base_item_categories_skipped", reason: (err as Error).name }));
    return null;
  }
}
