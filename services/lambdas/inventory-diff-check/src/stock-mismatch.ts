/**
 * The report that a site shows another number than it should (errorCode "inventory_drift",
 * decision 145): one open row per product and site, kept up to date, and closed when the
 * numbers agree again. It used to add a row at every check and never close one, so a mismatch
 * that lasted a minute stayed on the seller's list for good.
 */
import { syncErrors, type Database } from "@ai-ec/db";
import { recordSyncError } from "@ai-ec/lambda-shared";
import { and, eq, inArray } from "drizzle-orm";

export interface StockMismatch {
  liveQuantity: number;
  expectedQuantity: number;
}
/** product id -> its open reports on one site. */
export type OpenMismatches = Map<string, Array<{ id: string } & Partial<StockMismatch>>>;

export async function openMismatches(db: Database, tenantId: string, channel: string): Promise<OpenMismatches> {
  const rows = await db
    .select({ id: syncErrors.id, productId: syncErrors.productId, payload: syncErrors.payload })
    .from(syncErrors)
    .where(and(eq(syncErrors.tenantId, tenantId), eq(syncErrors.channel, channel), eq(syncErrors.errorCode, "inventory_drift"), eq(syncErrors.resolved, false)));
  const open: OpenMismatches = new Map();
  for (const row of rows) {
    if (row.productId) open.set(row.productId, [...(open.get(row.productId) ?? []), { ...(row.payload as Partial<StockMismatch> | null), id: row.id }]);
  }
  return open;
}

export async function reportMismatch(
  db: Database,
  open: OpenMismatches,
  entry: { tenantId: string; channel: string; productId: string; errorMessage: string; payload: StockMismatch & Record<string, unknown> },
): Promise<void> {
  const [first, ...rest] = open.get(entry.productId) ?? [];
  if (!first) {
    await recordSyncError(db, { ...entry, errorCode: "inventory_drift" });
    return;
  }
  if (rest.length > 0) await close(db, rest.map((r) => r.id));
  if (first.liveQuantity === entry.payload.liveQuantity && first.expectedQuantity === entry.payload.expectedQuantity) return;
  await db.update(syncErrors).set({ errorMessage: entry.errorMessage, payload: entry.payload }).where(eq(syncErrors.id, first.id));
}

/** The site shows the right number: whatever was open about it is over. */
export async function closeMismatch(db: Database, open: OpenMismatches, productId: string): Promise<void> {
  const rows = open.get(productId);
  if (!rows) return;
  await close(db, rows.map((r) => r.id));
  open.delete(productId);
}

async function close(db: Database, ids: string[]): Promise<void> {
  await db.update(syncErrors).set({ resolved: true }).where(inArray(syncErrors.id, ids));
}
