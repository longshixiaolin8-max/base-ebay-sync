import { and, eq } from "drizzle-orm";
import { appProductContentHash } from "./base-import.js";
import type { Database } from "./client.js";
import { aiListingDraft, productChanges, productMaster } from "./schema.js";

/** Why a photo change was not made. */
export type PhotoOrderRefusal = "invalid" | "unchanged" | "not_found" | "not_app_product" | "changed_meanwhile";

/**
 * Checks a new photo order against the photos the seller saw: at least one photo, each one of
 * the seller's own (no new photos come in this way), none twice. Returns the reason it is not
 * acceptable, or null.
 */
export function photoOrderProblem(seen: string[], next: string[]): "invalid" | "unchanged" | null {
  if (next.length === 0) return "invalid";
  if (new Set(next).size !== next.length) return "invalid";
  const known = new Set(seen);
  if (next.some((url) => !known.has(url))) return "invalid";
  if (JSON.stringify(seen) === JSON.stringify(next)) return "unchanged";
  return null;
}

/**
 * V2 写真の並べ替え・削除: puts one of this service's own products (an "app-" product) on a new
 * order of its photos, some possibly left out. Made only while the product still has the photos
 * the seller saw (a change made meanwhile is never overwritten). Recorded in the product's
 * history like any edit. The text did not change, so a draft written for the old photos stays
 * current: its source hash moves with the product's and no new draft is generated.
 */
export async function reorderAppProductPhotos(
  db: Database,
  input: { tenantId: string; productId: string; actor: string; seen: string[]; next: string[] },
): Promise<{ ok: true; changeId: string } | { ok: false; reason: PhotoOrderRefusal }> {
  const problem = photoOrderProblem(input.seen, input.next);
  if (problem) return { ok: false, reason: problem };
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(productMaster)
      .where(and(eq(productMaster.tenantId, input.tenantId), eq(productMaster.id, input.productId)))
      .for("update")
      .limit(1);
    if (!row) return { ok: false as const, reason: "not_found" as const };
    if (!row.sku.startsWith("app-")) return { ok: false as const, reason: "not_app_product" as const };
    if (JSON.stringify(row.images) !== JSON.stringify(input.seen)) return { ok: false as const, reason: "changed_meanwhile" as const };

    const oldHash = row.contentHash;
    const newHash = appProductContentHash({ title: row.title, descriptionJa: row.descriptionJa, priceJpy: row.priceJpy, images: input.next });
    // Photo sizes are kept by photo address, so they stay right for the new order.
    await tx
      .update(productMaster)
      .set({ images: input.next, contentHash: newHash, updatedAt: new Date() })
      .where(eq(productMaster.id, input.productId));
    await tx
      .update(aiListingDraft)
      .set({ sourceContentHash: newHash })
      .where(
        and(
          eq(aiListingDraft.tenantId, input.tenantId),
          eq(aiListingDraft.productId, input.productId),
          eq(aiListingDraft.sourceContentHash, oldHash),
        ),
      );
    const [change] = await tx
      .insert(productChanges)
      .values({
        tenantId: input.tenantId,
        productId: input.productId,
        source: "admin",
        actor: input.actor,
        fields: { images: { before: input.seen, after: input.next } },
        baseContentHash: oldHash,
      })
      .returning({ id: productChanges.id });
    return { ok: true as const, changeId: change!.id };
  });
}
