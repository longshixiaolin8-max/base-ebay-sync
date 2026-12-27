/**
 * V2 一元管理: the record of every product edit and of where it has reached.
 *
 * One edit is one product_changes row (field by field, before and after) plus one
 * product_change_targets row per channel it has to reach. A target moves
 * pending -> applied | failed | conflict. "applied" is final: an edit already on a channel is
 * never sent there again, so retrying a half-failed edit only redoes the channel that failed.
 */
import { contentHash, ItemCondition, repriceUsdForBaseChange } from "@ai-ec/core";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { detectPriceAnomaly } from "./anomaly-detection.js";
import type { Database } from "./client.js";
import { v2TableReady } from "./v2-tables.js";
import { aiListingDraft, productChanges, productChangeTargets, productMaster } from "./schema.js";

type Db = Database;

export type ChangeSource = "admin" | "base" | "ebay";
export type ChangeTargetStatus = "pending" | "applied" | "failed" | "conflict";

/** Fields the admin screen edits. Japanese fields are BASE's own; English fields are eBay's. */
export interface ProductEdit {
  titleJa?: string;
  descriptionJa?: string;
  priceJpy?: number;
  titleEn?: string;
  descriptionHtmlEn?: string;
}
export type EditableField = keyof ProductEdit;
export const JAPANESE_FIELDS: readonly EditableField[] = ["titleJa", "descriptionJa", "priceJpy"];
export const ENGLISH_FIELDS: readonly EditableField[] = ["titleEn", "descriptionHtmlEn"];

export type FieldDiff = Partial<Record<EditableField, { before: unknown; after: unknown }>>;

/** What `edit` would change, against the product and its latest draft as they are now. */
export function diffProductEdit(
  current: { titleJa: string; descriptionJa: string; priceJpy: number; titleEn: string | null; descriptionHtmlEn: string | null },
  edit: ProductEdit,
): FieldDiff {
  const diff: FieldDiff = {};
  for (const field of [...JAPANESE_FIELDS, ...ENGLISH_FIELDS]) {
    const after = edit[field];
    if (after === undefined) continue;
    const before = current[field];
    if (after !== before) diff[field] = { before, after };
  }
  return diff;
}

/** The content hash the product will have after the Japanese part of an edit (what BASE will then report). */
export function contentHashAfter(
  product: { title: string; descriptionJa: string; priceJpy: number; images: string[] },
  edit: Pick<ProductEdit, "titleJa" | "descriptionJa" | "priceJpy">,
): string {
  return contentHash({
    title: edit.titleJa ?? product.title,
    descriptionHtml: edit.descriptionJa ?? product.descriptionJa,
    priceJpy: edit.priceJpy ?? product.priceJpy,
    images: product.images,
  });
}

/** Records one change and a pending target per channel, in one transaction. */
export async function recordProductChange(
  db: Db,
  input: {
    tenantId: string;
    productId: string;
    source: ChangeSource;
    actor: string;
    fields: FieldDiff;
    baseContentHash: string | null;
    channels: string[];
  },
): Promise<string> {
  return db.transaction(async (tx) => {
    const [change] = await tx
      .insert(productChanges)
      .values({
        tenantId: input.tenantId,
        productId: input.productId,
        source: input.source,
        actor: input.actor,
        fields: input.fields as Record<string, { before: unknown; after: unknown }>,
        baseContentHash: input.baseContentHash,
      })
      .returning({ id: productChanges.id });
    if (input.channels.length > 0) {
      await tx
        .insert(productChangeTargets)
        .values(input.channels.map((channel) => ({ changeId: change!.id, tenantId: input.tenantId, productId: input.productId, channel })));
    }
    return change!.id;
  });
}

/**
 * V2 履歴: a change made on BASE itself (the seller edited the item there), found by the BASE
 * import. Recorded with what it changed, so the product's history is complete and the change
 * can be undone from this service like any other. Nothing is sent anywhere: no targets.
 * Returns null when the text and price did not change (a photo-only change, say).
 */
export async function recordChangeFromBase(
  db: Pick<Db, "insert" | "execute">,
  input: {
    tenantId: string;
    productId: string;
    before: { title: string; descriptionJa: string; priceJpy: number };
    after: { title: string; descriptionJa: string; priceJpy: number };
    /** The content hash BASE now reports (the product's hash after this change). */
    baseContentHash: string;
  },
): Promise<string | null> {
  const fields = diffProductEdit(
    { titleJa: input.before.title, descriptionJa: input.before.descriptionJa, priceJpy: input.before.priceJpy, titleEn: null, descriptionHtmlEn: null },
    { titleJa: input.after.title, descriptionJa: input.after.descriptionJa, priceJpy: input.after.priceJpy },
  );
  if (Object.keys(fields).length === 0) return null;
  // Before migration 0038 there is no history to keep; the import goes on as before.
  if (!(await v2TableReady(db, "product_changes"))) return null;
  const [row] = await db
    .insert(productChanges)
    .values({
      tenantId: input.tenantId,
      productId: input.productId,
      source: "base",
      actor: "BASE",
      fields: fields as Record<string, { before: unknown; after: unknown }>,
      baseContentHash: input.baseContentHash,
    })
    .returning({ id: productChanges.id });
  return row!.id;
}

/**
 * Why eBay's price of a live listing waits for the seller (decision 180): BASE's price is far from
 * the one eBay's was made for, and it is not one they set in this service. Null when it does not wait.
 */
export async function priceSwingToAsk(db: Db, tenantId: string, product: { id: string; priceJpy: number }, lastSyncedPriceJpy: number | null): Promise<string | null> {
  const { reason } = detectPriceAnomaly(lastSyncedPriceJpy, product.priceJpy);
  return reason && !(await priceSetInThisService(db, tenantId, product.id, product.priceJpy)) ? reason : null;
}

/**
 * Whether the product's yen price is one the seller set in this service: the latest price change
 * on record was made here and is the price it has now. (BASE may have moved it since, on record or not.)
 */
async function priceSetInThisService(db: Db, tenantId: string, productId: string, priceJpy: number): Promise<boolean> {
  if (!(await v2TableReady(db, "product_changes"))) return false;
  const [last] = await db
    .select({ source: productChanges.source, fields: productChanges.fields })
    .from(productChanges)
    .where(and(eq(productChanges.tenantId, tenantId), eq(productChanges.productId, productId), sql`${productChanges.fields} ? 'priceJpy'`))
    .orderBy(desc(productChanges.createdAt))
    .limit(1);
  return last?.source === "admin" && last.fields.priceJpy?.after === priceJpy;
}

/**
 * What undoing a change would write: each field it changed, back to its value before. Only
 * fields that are still editable are kept (an English field with no earlier text is left).
 */
export function editUndoing(fields: FieldDiff): ProductEdit {
  const edit: ProductEdit = {};
  for (const field of [...JAPANESE_FIELDS, ...ENGLISH_FIELDS]) {
    const before = fields[field]?.before;
    if (field === "priceJpy") {
      if (typeof before === "number") edit.priceJpy = before;
    } else if (typeof before === "string") {
      edit[field] = before;
    }
  }
  return edit;
}

/**
 * Settles a target. Only a pending or failed target moves: an applied one never changes again
 * (a late duplicate report can't undo it), and a conflict stays a conflict. Counts the attempt.
 * Returns whether the row moved.
 */
export async function settleChangeTarget(
  db: Db,
  tenantId: string,
  changeId: string,
  channel: string,
  status: "applied" | "failed" | "conflict",
  error: string | null = null,
): Promise<boolean> {
  const rows = await db
    .update(productChangeTargets)
    .set({
      status,
      lastError: status === "applied" ? null : (error?.slice(0, 500) ?? null),
      attempts: sql`${productChangeTargets.attempts} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(productChangeTargets.tenantId, tenantId),
        eq(productChangeTargets.changeId, changeId),
        eq(productChangeTargets.channel, channel),
        inArray(productChangeTargets.status, ["pending", "failed"]),
      ),
    )
    .returning({ changeId: productChangeTargets.changeId });
  return rows.length > 0;
}

/** Moves a failed target back to pending for a retry. False when it is not failed (applied, conflict, pending). */
export async function reopenFailedTarget(db: Db, tenantId: string, changeId: string, channel: string): Promise<boolean> {
  const rows = await db
    .update(productChangeTargets)
    .set({ status: "pending", updatedAt: new Date() })
    .where(
      and(
        eq(productChangeTargets.tenantId, tenantId),
        eq(productChangeTargets.changeId, changeId),
        eq(productChangeTargets.channel, channel),
        eq(productChangeTargets.status, "failed"),
      ),
    )
    .returning({ changeId: productChangeTargets.changeId });
  return rows.length > 0;
}

/**
 * The history kept per product: the product page lists this many (newest first), so an older
 * change could not be seen or restored anyway. BASE descriptions are kept whole before and
 * after, so without a limit a shop that edits often on BASE grows the free database for nothing.
 */
export const CHANGES_KEPT_PER_PRODUCT = 30;
const CHANGE_PRUNE_BATCH = 2_000;
const CHANGE_PRUNE_MAX_BATCHES = 10;

/**
 * Daily housekeeping (capacity-governor): deletes each product's changes past the newest
 * CHANGES_KEPT_PER_PRODUCT. A change some site has not settled (pending, failed: it can still
 * be retried, conflict: the seller may still look at it) is never deleted, wherever it sits.
 * Targets go with their change (ON DELETE CASCADE). In batches; what is left goes the next day.
 * Returns 0 before migration 0038 (no table yet) rather than failing the run.
 */
export async function pruneProductChanges(
  db: Database,
  opts: { keepPerProduct?: number; /** Tests only: one tenant's history. */ tenantId?: string } = {},
): Promise<number> {
  const keepPerProduct = opts.keepPerProduct ?? CHANGES_KEPT_PER_PRODUCT;
  const scope = opts.tenantId ? sql`WHERE c.tenant_id = ${opts.tenantId}` : sql``;
  let deleted = 0;
  try {
    for (let batch = 0; batch < CHANGE_PRUNE_MAX_BATCHES; batch++) {
      const rows = await db.execute<{ id: string }>(sql`
        DELETE FROM product_changes WHERE id IN (
          SELECT ranked.id FROM (
            SELECT c.id, row_number() OVER (PARTITION BY c.tenant_id, c.product_id ORDER BY c.created_at DESC, c.id DESC) AS rn
              FROM product_changes c
              ${scope}
          ) ranked
           WHERE ranked.rn > ${keepPerProduct}
             AND NOT EXISTS (
               SELECT 1 FROM product_change_targets t
                WHERE t.change_id = ranked.id AND t.status IN ('pending', 'failed', 'conflict')
             )
           LIMIT ${CHANGE_PRUNE_BATCH}
        )
        RETURNING id
      `);
      deleted += rows.length;
      if (rows.length < CHANGE_PRUNE_BATCH) break;
    }
  } catch (err) {
    if (isUndefinedTable(err)) return deleted;
    throw err;
  }
  return deleted;
}

/** Postgres 42P01 (undefined_table), however deep the driver wrapped it. */
export function isUndefinedTable(err: unknown): boolean {
  let e = err as { code?: string; cause?: unknown } | undefined;
  for (let depth = 0; e && depth < 4; depth++) {
    if (e.code === "42P01") return true;
    e = e.cause as typeof e;
  }
  return false;
}

export interface ProductChangeView {
  id: string;
  source: string;
  actor: string;
  fields: FieldDiff;
  createdAt: Date;
  targets: Array<{ channel: string; status: ChangeTargetStatus; attempts: number; lastError: string | null; updatedAt: Date }>;
}

/** The product's latest changes, newest first, each with where it has reached. */
export async function listProductChanges(db: Db, tenantId: string, productId: string, limit = CHANGES_KEPT_PER_PRODUCT): Promise<ProductChangeView[]> {
  const changes = await db
    .select()
    .from(productChanges)
    .where(and(eq(productChanges.tenantId, tenantId), eq(productChanges.productId, productId)))
    .orderBy(desc(productChanges.createdAt))
    .limit(limit);
  if (changes.length === 0) return [];
  const targets = await db
    .select()
    .from(productChangeTargets)
    .where(
      and(
        eq(productChangeTargets.tenantId, tenantId),
        inArray(
          productChangeTargets.changeId,
          changes.map((c) => c.id),
        ),
      ),
    );
  return changes.map((c) => ({
    id: c.id,
    source: c.source,
    actor: c.actor,
    fields: c.fields as FieldDiff,
    createdAt: c.createdAt,
    targets: targets
      .filter((t) => t.changeId === c.id)
      .map((t) => ({ channel: t.channel, status: t.status as ChangeTargetStatus, attempts: t.attempts, lastError: t.lastError, updatedAt: t.updatedAt }))
      .sort((a, b) => a.channel.localeCompare(b.channel)),
  }));
}

/** One change with its fields and the product it belongs to, for applying or retrying it. */
export async function getProductChange(db: Db, tenantId: string, changeId: string) {
  const [change] = await db
    .select()
    .from(productChanges)
    .where(and(eq(productChanges.tenantId, tenantId), eq(productChanges.id, changeId)))
    .limit(1);
  return change ?? null;
}

/**
 * Whether the product has a BASE edit still being applied. product-fetch leaves the product's
 * text and price alone meanwhile, so a poll that read BASE just before the edit landed cannot
 * put the old values back.
 */
export async function hasPendingChange(db: Db, tenantId: string, productId: string, channel: string): Promise<boolean> {
  // Before migration 0038 no edit can be pending.
  if (!(await v2TableReady(db, "product_change_targets"))) return false;
  const [row] = await db
    .select({ changeId: productChangeTargets.changeId })
    .from(productChangeTargets)
    .where(
      and(
        eq(productChangeTargets.tenantId, tenantId),
        eq(productChangeTargets.productId, productId),
        eq(productChangeTargets.channel, channel),
        eq(productChangeTargets.status, "pending"),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/**
 * Writes the Japanese part of an edit to the product once BASE has accepted it, with the
 * content hash BASE will now report, so the next poll sees no change and sends nothing again.
 */
export async function applyJapaneseEdit(
  db: Pick<Db, "select" | "update">,
  tenantId: string,
  productId: string,
  edit: Pick<ProductEdit, "titleJa" | "descriptionJa" | "priceJpy">,
): Promise<string> {
  const [product] = await db
    .select()
    .from(productMaster)
    .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, productId)))
    .limit(1);
  if (!product) throw new Error("product not found");
  const hash = contentHashAfter(product, edit);
  await db
    .update(productMaster)
    .set({
      ...(edit.titleJa !== undefined ? { title: edit.titleJa } : {}),
      ...(edit.descriptionJa !== undefined ? { descriptionJa: edit.descriptionJa } : {}),
      ...(edit.priceJpy !== undefined ? { priceJpy: edit.priceJpy } : {}),
      contentHash: hash,
      updatedAt: new Date(),
    })
    .where(and(eq(productMaster.tenantId, tenantId), eq(productMaster.id, productId)));
  return hash;
}

/** Fingerprint of the Japanese text an English correction was written for. */
export function japaneseBasis(ja: { title: string; descriptionJa: string }): string {
  return contentHash({ title: ja.title, descriptionHtml: ja.descriptionJa, priceJpy: 0, images: [] });
}

/**
 * The merchant's own English, to keep when a draft is regenerated: kept while the Japanese
 * title and description are still the ones it was written for (a price change, a photo or
 * BASE stock change does not undo it). Once the Japanese text itself changes, the English is
 * written again from it.
 */
export function keptHumanEnglish(
  human: Record<string, unknown> | null | undefined,
  product: { title: string; descriptionJa: string },
): { titleEn?: string; descriptionHtmlEn?: string; human: Record<string, unknown> } | null {
  if (!human || typeof human.basisJa !== "string" || human.basisJa !== japaneseBasis(product)) return null;
  const kept: { titleEn?: string; descriptionHtmlEn?: string; human: Record<string, unknown> } = { human };
  if (typeof human.titleEn === "string") kept.titleEn = human.titleEn;
  if (typeof human.descriptionHtmlEn === "string") kept.descriptionHtmlEn = human.descriptionHtmlEn;
  return kept.titleEn !== undefined || kept.descriptionHtmlEn !== undefined ? kept : null;
}

interface ConditionChoice {
  chosen: ItemCondition;
  /** What the draft said before the seller chose: read from the product's own text. */
  instead: string;
}

function conditionChoice(human: Record<string, unknown> | null | undefined): ConditionChoice | null {
  const c = human?.condition as Partial<ConditionChoice> | undefined;
  const chosen = ItemCondition.safeParse(c?.chosen);
  return chosen.success && typeof c?.instead === "string" ? { chosen: chosen.data, instead: c.instead } : null;
}

/** humanCorrectedFields of a draft whose condition the seller sets to `chosen`. */
export function withConditionChoice(human: Record<string, unknown> | null, was: string, chosen: ItemCondition): Record<string, unknown> | null {
  const { condition: _before, ...rest } = human ?? {};
  const instead = conditionChoice(human)?.instead ?? was;
  const next = chosen === instead ? rest : { ...rest, condition: { chosen, instead } satisfies ConditionChoice };
  return Object.keys(next).length > 0 ? next : null;
}

/**
 * What the seller decided on a draft and a rewrite of its English does not undo (decision 175):
 * the price they set, moved with BASE's as it would have been on eBay; their note; and the
 * condition they chose, as long as the product's text still says what it said then.
 */
export function keptSellerChoices(
  previous: { human: Record<string, unknown> | null; priceUsdCents: number | null; priceSetBy: string | null; priceJpy: number | null; notes: string | null } | undefined,
  now: { priceJpy: number; condition: string },
): { price: { suggestedPriceUsd: number; priceSetBy: "merchant" } | null; condition: ItemCondition | null; internalNotes: string | null } {
  if (!previous) return { price: null, condition: null, internalNotes: null };
  const choice = conditionChoice(previous.human);
  const cents = previous.priceSetBy === "merchant" ? previous.priceUsdCents : null;
  return {
    price: cents ? { suggestedPriceUsd: centsAtBasePrice(cents, previous.priceJpy, now.priceJpy), priceSetBy: "merchant" } : null,
    condition: choice && choice.instead === now.condition ? choice.chosen : null,
    internalNotes: previous.notes ?? null,
  };
}

/** A dollar price made for one BASE price, at another. Unknown or 0 yen: left as it is. */
function centsAtBasePrice(cents: number, fromJpy: number | null, toJpy: number): number {
  return fromJpy && toJpy > 0 && fromJpy !== toJpy ? Math.round(repriceUsdForBaseChange(cents / 100, fromJpy, toJpy) * 100) : cents;
}

/**
 * Writes the English part of an edit onto the product's latest draft and keeps it as the
 * merchant's correction, with the Japanese text it was written for (`basisJa`, see
 * keptHumanEnglish). With `describes`, the draft is marked as describing that product
 * state, so a Japanese edit made in the same save doesn't send it back to the AI.
 */
export async function applyEnglishEdit(
  db: Db,
  tenantId: string,
  draftId: string,
  edit: Pick<ProductEdit, "titleEn" | "descriptionHtmlEn">,
  describes?: { contentHash: string; priceJpy: number },
  japanese?: { title: string; descriptionJa: string },
): Promise<void> {
  const [draft] = await db
    .select({ human: aiListingDraft.humanCorrectedFields, priceUsdCents: aiListingDraft.suggestedPriceUsd, priceJpy: aiListingDraft.sourcePriceJpy })
    .from(aiListingDraft)
    .where(and(eq(aiListingDraft.tenantId, tenantId), eq(aiListingDraft.id, draftId)))
    .limit(1);
  if (!draft) throw new Error("draft not found");
  const corrected = { ...(draft.human ?? {}) };
  if (edit.titleEn !== undefined) corrected.titleEn = edit.titleEn;
  if (edit.descriptionHtmlEn !== undefined) corrected.descriptionHtmlEn = edit.descriptionHtmlEn;
  if (japanese) corrected.basisJa = japaneseBasis(japanese);
  // Marked with another yen price, the dollar price has to come along: nothing moves it later.
  await db
    .update(aiListingDraft)
    .set({
      ...(edit.titleEn !== undefined ? { titleEn: edit.titleEn } : {}),
      ...(edit.descriptionHtmlEn !== undefined ? { descriptionHtmlEn: edit.descriptionHtmlEn } : {}),
      humanCorrectedFields: corrected,
      ...(describes ? { sourceContentHash: describes.contentHash, sourcePriceJpy: describes.priceJpy } : {}),
      ...(describes && draft.priceUsdCents ? { suggestedPriceUsd: centsAtBasePrice(draft.priceUsdCents, draft.priceJpy, describes.priceJpy) } : {}),
    })
    .where(and(eq(aiListingDraft.tenantId, tenantId), eq(aiListingDraft.id, draftId)));
}
