import { sql } from "drizzle-orm";
import type { Database } from "./client.js";

/**
 * Tables added by the V2 migrations (0038 product_changes / product_change_targets,
 * 0039 new_listings, 0040 listing_templates). A merge to main deploys the code at once, but
 * migrations are applied separately, with the operator's approval. Until then the scheduled
 * jobs (the BASE import above all) must run exactly as before, so they ask first.
 */
export type V2Table = "product_changes" | "product_change_targets" | "new_listings" | "listing_templates" | "base_photo_reorders";

const present = new Set<V2Table>();

/**
 * Whether the table exists. `to_regclass` never raises, so this is safe inside a transaction
 * (a failed statement there would abort it). Remembered once true: a migration is not undone.
 */
export async function v2TableReady(db: Pick<Database, "execute">, table: V2Table): Promise<boolean> {
  if (present.has(table)) return true;
  const rows = await db.execute<{ ok: boolean }>(sql`select to_regclass(${`public.${table}`}) is not null as ok`);
  const ok = Boolean((rows as unknown as Array<{ ok: boolean }>)[0]?.ok);
  if (ok) present.add(table);
  return ok;
}

/** For tests: forget what was seen. */
export function resetV2TableCache(): void {
  present.clear();
}
