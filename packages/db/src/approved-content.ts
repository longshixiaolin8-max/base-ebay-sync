import { createHash } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import type { Database } from "./client.js";
import { aiListingDraft, productMaster } from "./schema.js";

/**
 * A key of what a seller approves for eBay: the English text, category, condition, item
 * specifics and a price set by hand. The publish job carries it, and does not list anything
 * whose key has changed since: a publish can wait or be retried for a while (eBay down, a
 * refusal), and the seller may be correcting the draft in the meantime. The rest (yen price,
 * stock, photos) follows the shop and is not part of it. Null when there is no draft.
 */
export async function approvedContentKey(db: Database, tenantId: string, productId: string): Promise<string | null> {
  const [row] = await db
    .select({
      titleEn: aiListingDraft.titleEn,
      descriptionHtmlEn: aiListingDraft.descriptionHtmlEn,
      categories: aiListingDraft.categoryCandidates,
      itemSpecifics: aiListingDraft.itemSpecifics,
      condition: aiListingDraft.condition,
      priceUsd: aiListingDraft.suggestedPriceUsd,
      priceSetBy: aiListingDraft.priceSetBy,
      merchantAspects: productMaster.merchantAspects,
    })
    .from(aiListingDraft)
    .innerJoin(productMaster, eq(productMaster.id, aiListingDraft.productId))
    .where(and(eq(aiListingDraft.tenantId, tenantId), eq(aiListingDraft.productId, productId)))
    .orderBy(desc(aiListingDraft.createdAt))
    .limit(1);
  if (!row) return null;
  const parts = [
    row.titleEn,
    row.descriptionHtmlEn,
    row.categories[0]?.ebayCategoryId ?? null,
    sorted(row.itemSpecifics),
    row.condition,
    row.priceSetBy === "merchant" ? row.priceUsd : null,
    sorted(row.merchantAspects),
  ];
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
}

function sorted(values: Record<string, unknown> | null): Array<[string, unknown]> {
  return Object.entries(values ?? {}).sort(([a], [b]) => (a < b ? -1 : 1));
}
