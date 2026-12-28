import { buyerShippingOf, type ChannelAdapter } from "@ai-ec/core";
import { type Database, saveEbayBuyerShipping, shippingPolicyForPrices } from "@ai-ec/db";

/**
 * Reads what buyers pay for shipping under the shop's own eBay setting, which the price goes by.
 * The seller changes that setting on eBay, and nobody tells this service. When it cannot be read,
 * the last reading stays; with none, the price has all of the shipping in it, which is no loss.
 */
export async function refreshEbayBuyerShipping(
  db: Database,
  tenantId: string,
  adapter: Pick<ChannelAdapter, "getShippingServices">,
  accessToken: string,
): Promise<void> {
  if (!adapter.getShippingServices) return;
  const policyId = await shippingPolicyForPrices(db, tenantId);
  if (!policyId) return;
  try {
    const { usdCents } = buyerShippingOf(await adapter.getShippingServices(accessToken, policyId));
    await saveEbayBuyerShipping(db, tenantId, policyId, usdCents);
  } catch (err) {
    console.warn("ebay shipping setting not read", { tenantId, message: (err as Error).message.slice(0, 200) });
  }
}
