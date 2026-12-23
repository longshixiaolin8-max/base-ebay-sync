import { and, eq, inArray, sql } from "drizzle-orm";
import { appProductContentHash, baseItemContentHash } from "./base-import.js";
import type { Database } from "./client.js";
import { aiListingDraft, basePhotoReorders, productChanges, productChangeTargets, productMaster } from "./schema.js";
import { v2TableReady } from "./v2-tables.js";

export type BasePhotoReorder = typeof basePhotoReorders.$inferSelect;
export type BasePhotoReorderPhase = "copy" | "delete" | "add" | "done" | "failed";

/** How many photos at the front already sit where the new order puts them. */
export function photosKept(order: number[]): number {
  let keep = 0;
  while (keep < order.length && order[keep] === keep) keep += 1;
  return keep;
}

/**
 * Records a reorder of a product's BASE photos and its BASE target (pending until BASE has
 * the new order), only while the product still has the photos the seller saw and no other
 * change is on its way to BASE. Returns the change id, or why it was not started.
 */
export async function startBasePhotoReorder(
  db: Database,
  input: {
    tenantId: string;
    productId: string;
    actor: string;
    /** The product's photos as the seller saw them, and the new order of them. */
    seen: string[];
    next: string[];
    baseItemId: string;
    /** BASE's photos now, photo 1 first, as many as the product has. */
    baseImages: string[];
  },
): Promise<{ ok: true; changeId: string } | { ok: false; reason: "changed_meanwhile" | "busy" | "not_found" }> {
  const order = input.next.map((url) => input.seen.indexOf(url));
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ images: productMaster.images, contentHash: productMaster.contentHash })
      .from(productMaster)
      .where(and(eq(productMaster.tenantId, input.tenantId), eq(productMaster.id, input.productId)))
      .for("update")
      .limit(1);
    if (!row) return { ok: false as const, reason: "not_found" as const };
    if (JSON.stringify(row.images) !== JSON.stringify(input.seen)) return { ok: false as const, reason: "changed_meanwhile" as const };
    const [pending] = await tx
      .select({ changeId: productChangeTargets.changeId })
      .from(productChangeTargets)
      .where(
        and(
          eq(productChangeTargets.tenantId, input.tenantId),
          eq(productChangeTargets.productId, input.productId),
          eq(productChangeTargets.channel, "base"),
          eq(productChangeTargets.status, "pending"),
        ),
      )
      .limit(1);
    if (pending) return { ok: false as const, reason: "busy" as const };

    const [change] = await tx
      .insert(productChanges)
      .values({
        tenantId: input.tenantId,
        productId: input.productId,
        source: "admin",
        actor: input.actor,
        fields: { images: { before: input.seen, after: input.next } },
        baseContentHash: row.contentHash,
      })
      .returning({ id: productChanges.id });
    await tx.insert(productChangeTargets).values({ changeId: change!.id, tenantId: input.tenantId, productId: input.productId, channel: "base" });
    await tx.insert(basePhotoReorders).values({
      changeId: change!.id,
      tenantId: input.tenantId,
      productId: input.productId,
      baseItemId: input.baseItemId,
      beforeImages: input.baseImages,
      photoOrder: order,
      keep: photosKept(order),
      phase: "copy",
    });
    return { ok: true as const, changeId: change!.id };
  });
}

/** The product's reorder still on its way to BASE, if there is one. */
export async function activeBasePhotoReorder(db: Database, tenantId: string, productId: string): Promise<BasePhotoReorder | null> {
  if (!(await v2TableReady(db, "base_photo_reorders"))) return null;
  const [row] = await db
    .select()
    .from(basePhotoReorders)
    .where(
      and(
        eq(basePhotoReorders.tenantId, tenantId),
        eq(basePhotoReorders.productId, productId),
        inArray(basePhotoReorders.phase, ["copy", "delete", "add"]),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** Adds one stored copy (the next photo to put back) to the reorder. */
export async function recordPhotoCopy(db: Database, tenantId: string, changeId: string, path: string): Promise<void> {
  await db
    .update(basePhotoReorders)
    .set({ copies: sql`${basePhotoReorders.copies} || ${JSON.stringify([path])}::jsonb`, lastError: null, updatedAt: new Date() })
    .where(and(eq(basePhotoReorders.tenantId, tenantId), eq(basePhotoReorders.changeId, changeId)));
}

/** Moves the reorder to another phase, or notes why the last step did not go through. */
export async function updatePhotoReorder(
  db: Database,
  tenantId: string,
  changeId: string,
  fields: { phase?: BasePhotoReorderPhase; lastError?: string | null },
): Promise<void> {
  await db
    .update(basePhotoReorders)
    .set({
      ...(fields.phase ? { phase: fields.phase } : {}),
      ...(fields.lastError !== undefined ? { lastError: fields.lastError?.slice(0, 500) ?? null } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(basePhotoReorders.tenantId, tenantId), eq(basePhotoReorders.changeId, changeId)));
}

/**
 * BASE has the new order: the product takes its photos, with the content hash the BASE import
 * will compute, so the next import sees nothing new and sends nothing again. The text did not
 * change, so a draft written for the old photos stays current (its source hash moves along).
 *
 * - A BASE product: its photos are BASE's new ones. Only when BASE's text and price are still
 *   the product's (otherwise the import takes BASE's whole item in, as for any BASE change).
 * - A product of this service's own: `images` is the product's new photo list.
 *
 * Returns whether the product was updated.
 */
export async function finishBasePhotoReorder(
  db: Database,
  input: {
    tenantId: string;
    productId: string;
    home: "base" | "app";
    images: string[];
    /** For a BASE product: BASE's item now. */
    baseItem?: { title: string; descriptionHtml: string; priceJpy: number };
  },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(productMaster)
      .where(and(eq(productMaster.tenantId, input.tenantId), eq(productMaster.id, input.productId)))
      .for("update")
      .limit(1);
    if (!row) return false;
    let newHash: string;
    if (input.home === "base") {
      const item = input.baseItem;
      if (!item || item.title !== row.title || item.descriptionHtml !== row.descriptionJa || item.priceJpy !== row.priceJpy) return false;
      newHash = baseItemContentHash({ ...item, images: input.images });
    } else {
      newHash = appProductContentHash({ title: row.title, descriptionJa: row.descriptionJa, priceJpy: row.priceJpy, images: input.images });
    }
    await tx
      .update(productMaster)
      .set({ images: input.images, contentHash: newHash, updatedAt: new Date() })
      .where(eq(productMaster.id, input.productId));
    await tx
      .update(aiListingDraft)
      .set({ sourceContentHash: newHash })
      .where(
        and(
          eq(aiListingDraft.tenantId, input.tenantId),
          eq(aiListingDraft.productId, input.productId),
          eq(aiListingDraft.sourceContentHash, row.contentHash),
        ),
      );
    return true;
  });
}
