import { eq, sql, type SQL } from "drizzle-orm";
import type { Database } from "./client.js";
import { platformSettings } from "./schema.js";

/**
 * A copy of the whole database the operator saves by hand (the free database keeps none).
 * Rows leave as the text Postgres writes, never read as numbers on the way, so nothing is
 * rounded. The file is one JSON per line: a head, then [table, row] pairs, then an end line
 * with the count of each table, without which the file was cut short.
 */
export const BACKUP_FORMAT = "base-ebay-sync-backup/1";

/** Parents first: a row is put back after the row it points to. */
export const BACKUP_TABLES = [
  "tenants",
  "product_master",
  "product_changes",
  "product_change_targets",
  "base_photo_reorders",
  "ai_listing_draft",
  "channel_listings",
  "inventory_master",
  "inventory_events",
  "orders",
  "oauth_connections",
  "new_listings",
  "listing_holds",
  "listing_templates",
  "product_candidates",
  "sns_content",
  "usage_counters",
  "sync_jobs",
  "sync_errors",
  "audit_log",
  "idempotency_keys",
  "processed_webhook_events",
  "jobs",
  "job_cursors",
  "job_scheduler_state",
  "platform_settings",
  "scaling_snapshots",
] as const;

/** Not saved: codes mailed minutes ago, and what the service fetches or counts again by itself. */
export const NOT_BACKED_UP = ["signup_verifications", "api_rate_counters", "ebay_taxonomy_cache", "fx_rate_cache", "scheduled_runs"] as const;

export type BackupTable = (typeof BACKUP_TABLES)[number];
export const isBackupTable = (name: string): name is BackupTable => (BACKUP_TABLES as readonly string[]).includes(name);

const PAGE_ROWS = 300;
const name = (id: string): SQL => sql.raw(`"${id.replaceAll('"', '""')}"`);
const names = (ids: string[], prefix = ""): SQL => sql.raw(ids.map((id) => `${prefix}"${id.replaceAll('"', '""')}"`).join(", "));

async function primaryKey(db: Pick<Database, "execute">, table: BackupTable): Promise<string[]> {
  const rows = await db.execute<{ column: string }>(sql`
    SELECT a.attname AS "column" FROM pg_index i
    CROSS JOIN LATERAL unnest(i.indkey::int2[]) WITH ORDINALITY AS k(num, pos)
    JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.num
    WHERE i.indrelid = ${table}::regclass AND i.indisprimary ORDER BY k.pos`);
  if (rows.length === 0) throw new Error(`${table} has no primary key`);
  return rows.map((r) => r.column);
}

/** The next rows of one table, and where to go on from (null at the end). */
export async function readBackupPage(db: Database, table: BackupTable, after: string | null, pageRows = PAGE_ROWS): Promise<{ rows: string[]; next: string | null }> {
  const key = await primaryKey(db, table);
  const from = after === null ? sql`` : sql`WHERE (${names(key, "t.")}) > (SELECT ${names(key, "k.")} FROM json_populate_record(NULL::${name(table)}, ${after}::json) k)`;
  const keyJson = sql.raw(key.map((k) => `'${k}', t."${k}"`).join(", "));
  const rows = await db.execute<{ row: string; key: string }>(sql`
    SELECT row_to_json(t)::text AS "row", json_build_object(${keyJson})::text AS "key"
    FROM ${name(table)} t ${from} ORDER BY ${names(key, "t.")} LIMIT ${pageRows}`);
  return { rows: rows.map((r) => r.row), next: rows.length === pageRows ? rows.at(-1)!.key : null };
}

const LAST_SAVED = "backup_last_saved";

export async function lastBackupSavedAt(db: Database): Promise<Date | null> {
  const [row] = await db.select({ updatedAt: platformSettings.updatedAt }).from(platformSettings).where(eq(platformSettings.key, LAST_SAVED)).limit(1);
  return row?.updatedAt ?? null;
}

export async function recordBackupSaved(db: Database, rows: number, by: string): Promise<void> {
  const value = { rows };
  await db
    .insert(platformSettings)
    .values({ key: LAST_SAVED, value, updatedBy: by })
    .onConflictDoUpdate({ target: platformSettings.key, set: { value, updatedBy: by, updatedAt: new Date() } });
}

export class BackupFileError extends Error {}

/** Reads a saved file; refuses one that is not a copy or that ends too early. */
export function parseBackup(text: string): { savedAt: string; rows: Map<BackupTable, string[]> } {
  const lines = text.split("\n").filter((l) => l !== "");
  const read = (line: string | undefined): Record<string, unknown> => {
    try {
      return Object(JSON.parse(line ?? "")) as Record<string, unknown>;
    } catch {
      return {};
    }
  };
  const head = read(lines[0]);
  if (head.format !== BACKUP_FORMAT) throw new BackupFileError("this is not a saved copy of the database");
  const end = read(lines.at(-1));
  if (typeof end.end !== "object" || end.end === null) throw new BackupFileError("the file was cut short: its last line is missing");
  const rows = new Map<BackupTable, string[]>(BACKUP_TABLES.map((t) => [t, []]));
  for (const line of lines.slice(1, -1)) {
    // ["table",{row}]: the row stays the text Postgres wrote.
    const match = /^\["([a-z_]+)",(\{.*\})\]$/.exec(line);
    if (!match || !isBackupTable(match[1]!)) throw new BackupFileError(`unknown line: ${line.slice(0, 60)}`);
    rows.get(match[1])!.push(match[2]!);
  }
  const counts = end.end as Record<string, unknown>;
  for (const [table, list] of rows) {
    if ((counts[table] ?? 0) !== list.length) throw new BackupFileError(`${table}: ${list.length} rows, but the file says ${String(counts[table] ?? 0)}`);
  }
  return { savedAt: String(head.savedAt), rows };
}

/**
 * Puts a saved copy into an EMPTY database that has the tables already. All or nothing.
 * A row whose parent was deleted while the copy was being saved is left out and counted.
 */
export async function restoreBackup(db: Database, text: string): Promise<{ savedAt: string; restored: Record<string, number>; leftOut: Record<string, number> }> {
  const { savedAt, rows } = parseBackup(text);
  const restored: Record<string, number> = {};
  const leftOut: Record<string, number> = {};
  await db.transaction(async (tx) => {
    for (const table of BACKUP_TABLES) {
      const [any] = await tx.execute(sql`SELECT 1 FROM ${name(table)} LIMIT 1`);
      if (any) throw new BackupFileError(`${table} is not empty: a copy is only put into an empty database`);
    }
    for (const [table, list] of rows) {
      if (list.length === 0) continue;
      const columns = Object.keys(JSON.parse(list[0]!) as object);
      const put = (some: string[]) =>
        tx.transaction((step) =>
          step.execute(sql`INSERT INTO ${name(table)} (${names(columns)})
            SELECT ${names(columns)} FROM json_populate_recordset(NULL::${name(table)}, ${`[${some.join(",")}]`}::json)`),
        );
      for (let i = 0; i < list.length; i += PAGE_ROWS) {
        const page = list.slice(i, i + PAGE_ROWS);
        try {
          await put(page);
        } catch (err) {
          if (!parentIsGone(err)) throw err;
          for (const row of page) {
            await put([row]).catch((e: unknown) => {
              if (!parentIsGone(e)) throw e;
              leftOut[table] = (leftOut[table] ?? 0) + 1;
            });
          }
        }
      }
      restored[table] = list.length - (leftOut[table] ?? 0);
    }
  });
  return { savedAt, restored, leftOut };
}

function parentIsGone(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "23503" || e?.cause?.code === "23503";
}
