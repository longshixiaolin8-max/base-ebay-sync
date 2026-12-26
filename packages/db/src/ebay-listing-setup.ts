import { eq } from "drizzle-orm";
import type { EbayListingSetup } from "@ai-ec/core";
import type { Database } from "./client.js";
import { tenants } from "./schema.js";

/**
 * What the shop chose on its own eBay account and every new offer must carry: the ship-from
 * location and the three business policies. Null while any of them is missing.
 */
export async function getEbayListingSetup(db: Database, tenantId: string): Promise<EbayListingSetup | null> {
  const [t] = await db
    .select({
      merchantLocationKey: tenants.ebayLocationKey,
      fulfillmentPolicyId: tenants.ebayFulfillmentPolicyId,
      paymentPolicyId: tenants.ebayPaymentPolicyId,
      returnPolicyId: tenants.ebayReturnPolicyId,
    })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);
  if (!t?.merchantLocationKey || !t.fulfillmentPolicyId || !t.paymentPolicyId || !t.returnPolicyId) return null;
  return {
    merchantLocationKey: t.merchantLocationKey,
    fulfillmentPolicyId: t.fulfillmentPolicyId,
    paymentPolicyId: t.paymentPolicyId,
    returnPolicyId: t.returnPolicyId,
  };
}
