/**
 * V2 専用テンプレート (spec 6): the shop's fixed text per channel and eBay category (see the
 * listing_templates table). Every function is scoped to one tenant.
 */
import type { TemplateChannel } from "@ai-ec/core";
import { and, desc, eq, ne } from "drizzle-orm";
import type { Database } from "./client.js";
import { isUndefinedTable } from "./product-changes.js";
import { listingTemplates, productMaster } from "./schema.js";

export type ListingTemplateRow = typeof listingTemplates.$inferSelect;

/** A shop rarely needs more; it also bounds what the eBay worker loads per job. */
export const MAX_TEMPLATES_PER_TENANT = 50;

export async function listListingTemplates(db: Pick<Database, "select">, tenantId: string, channel?: TemplateChannel): Promise<ListingTemplateRow[]> {
  return db
    .select()
    .from(listingTemplates)
    .where(channel ? and(eq(listingTemplates.tenantId, tenantId), eq(listingTemplates.channel, channel)) : eq(listingTemplates.tenantId, tenantId))
    .orderBy(listingTemplates.channel, listingTemplates.ebayCategoryId)
    .limit(MAX_TEMPLATES_PER_TENANT);
}

/** Counts the tenant's templates other than the one at this scope (which a save replaces). */
/**
 * Whether the shop has saved any template (はじめに: the optional 定型文 step). One index probe.
 * False before migration 0040 (no table yet), so the dashboard never fails on it.
 */
export async function hasListingTemplate(db: Pick<Database, "select">, tenantId: string): Promise<boolean> {
  try {
    const [row] = await db.select({ id: listingTemplates.id }).from(listingTemplates).where(eq(listingTemplates.tenantId, tenantId)).limit(1);
    return Boolean(row);
  } catch (err) {
    if (isUndefinedTable(err)) return false;
    throw err;
  }
}

export async function countOtherListingTemplates(db: Database, tenantId: string, channel: TemplateChannel, ebayCategoryId: string): Promise<number> {
  const rows = await db
    .select({ id: listingTemplates.id, channel: listingTemplates.channel, ebayCategoryId: listingTemplates.ebayCategoryId })
    .from(listingTemplates)
    .where(eq(listingTemplates.tenantId, tenantId))
    .limit(MAX_TEMPLATES_PER_TENANT + 1);
  return rows.filter((r) => !(r.channel === channel && r.ebayCategoryId === ebayCategoryId)).length;
}

/** Saves the template for one channel and category, replacing the one already there. */
export async function saveListingTemplate(
  db: Database,
  tenantId: string,
  channel: TemplateChannel,
  ebayCategoryId: string,
  body: string,
  now = new Date(),
): Promise<ListingTemplateRow> {
  const [row] = await db
    .insert(listingTemplates)
    .values({ tenantId, channel, ebayCategoryId, body, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: [listingTemplates.tenantId, listingTemplates.channel, listingTemplates.ebayCategoryId],
      set: { body, updatedAt: now },
    })
    .returning();
  return row!;
}

export async function deleteListingTemplate(db: Database, tenantId: string, id: string): Promise<boolean> {
  const rows = await db
    .delete(listingTemplates)
    .where(and(eq(listingTemplates.tenantId, tenantId), eq(listingTemplates.id, id)))
    .returning({ id: listingTemplates.id });
  return rows.length > 0;
}

/** The shop's latest BASE descriptions, the material its usual text is found in. */
export async function recentBaseDescriptions(db: Database, tenantId: string, limit = 200): Promise<string[]> {
  const rows = await db
    .select({ d: productMaster.descriptionJa })
    .from(productMaster)
    .where(and(eq(productMaster.tenantId, tenantId), ne(productMaster.descriptionJa, "")))
    .orderBy(desc(productMaster.updatedAt))
    .limit(limit);
  return rows.map((r) => r.d);
}
