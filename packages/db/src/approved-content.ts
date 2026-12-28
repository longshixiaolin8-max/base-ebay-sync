import { createHash } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import type { Database } from "./client.js";
import { listingFeeAskedAbout } from "@ai-ec/core";
import { EBAY_ACCOUNT_SWITCH_NOTE } from "./ebay-account-switch.js";
import { aiListingDraft, productMaster } from "./schema.js";

/** On a listing whose content changed between the approval and the publish. */
export const CHANGED_AFTER_APPROVAL =
  "承認したあとに出品内容が変わったため、まだ eBay に出していません。今の内容を確かめてください。";

/** On an approved listing whose English is being written again: the waiting publish compares it with what was approved. */
export const REWRITING_AFTER_APPROVAL =
  "承認したあとに商品の内容が変わったため、eBay の英語の文を作り直しています。英語の文が変わったときは、もう一度確認をお願いします。変わらなければ、自動で出品します。";

/** Said instead of listing, when the reserved time comes. */
export const SOLD_OUT_AT_SCHEDULE = "予約の時刻に在庫が無かったため、eBay に出していません。在庫を戻してから、もう一度承認してください。";
export const PLAN_STOPPED_AT_SCHEDULE = "予約の時刻に、このサービスのプランが使えない状態だったため、eBay に出していません。プランを確かめてから、もう一度承認してください。";

/**
 * This eBay listing is not out yet and the seller was asked to look at it first: eBay did not
 * take it, its content changed after the approval, it costs a fee to list, or the eBay account changed. A draft made
 * again (the seller corrected the product, say) must then wait for them, auto-publish or not.
 * A product that only lacked a fact is not asked about: filling it in lets auto-publish go on.
 */
export function sellerMustConfirm(listing: { status: string; lastError: string | null } | undefined): boolean {
  if (!listing) return false;
  const { status, lastError } = listing;
  return status === "error" || [EBAY_ACCOUNT_SWITCH_NOTE, CHANGED_AFTER_APPROVAL, REWRITING_AFTER_APPROVAL, SOLD_OUT_AT_SCHEDULE, PLAN_STOPPED_AT_SCHEDULE].includes(lastError ?? "") || listingFeeAskedAbout(lastError) !== null;
}

/**
 * A key of what a seller approves for eBay: the English text, category, condition, item
 * specifics and a price set by hand. The publish job carries it, and does not list anything
 * whose key has changed since: a publish can wait or be retried for a while (eBay down, a
 * refusal), and the seller may be correcting the draft in the meantime. The rest (yen price,
 * stock, photos) follows the shop and is not part of it. Null when there is no draft.
 */
export async function approvedContentKey(db: Database, tenantId: string, productId: string): Promise<string | null> {
  return (await contentOf(db, tenantId, productId))?.key ?? null;
}

/**
 * What an approval pressed now covers. `changed`: the English was written again after the
 * screen showed `seenDraftId`, and says something else, so the seller has not read it. Written
 * again with the same words is not a change; nor is the seller's own correction, saved in place.
 */
export async function contentToApprove(
  db: Database,
  tenantId: string,
  productId: string,
  seenDraftId: string | null,
): Promise<{ key: string | null; changed: boolean }> {
  const latest = await contentOf(db, tenantId, productId);
  const key = latest?.key ?? null;
  if (seenDraftId === null || latest?.draftId === seenDraftId) return { key, changed: false };
  const seen = await contentOf(db, tenantId, productId, seenDraftId);
  return { key, changed: seen === null || seen.key !== key };
}

/** The product's latest draft, or the one asked for. */
async function contentOf(db: Database, tenantId: string, productId: string, draftId?: string): Promise<{ draftId: string; key: string } | null> {
  const [row] = await db
    .select({
      draftId: aiListingDraft.id,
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
    .where(and(eq(aiListingDraft.tenantId, tenantId), eq(aiListingDraft.productId, productId), draftId ? eq(aiListingDraft.id, draftId) : undefined))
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
  return { draftId: row.draftId, key: createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32) };
}

function sorted(values: Record<string, unknown> | null): Array<[string, unknown]> {
  return Object.entries(values ?? {}).sort(([a], [b]) => (a < b ? -1 : 1));
}
