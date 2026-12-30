/** 控えのファイルを、画面のほうで1枚ずつ受け取って組み立てる。形は packages/db/src/backup.ts と同じ。 */
export interface BackupPlan {
  format: string;
  /** 子の表から順に。親をあとで読むので、読んでいる間に増えた商品の行だけが残ることがない。 */
  tables: string[];
}
export interface BackupPage {
  rows: string[];
  next: string | null;
}

export async function buildBackup(
  get: <T>(path: string) => Promise<T>,
  onTable: (done: number, all: number) => void = () => undefined,
  now = new Date(),
): Promise<{ parts: string[]; rows: number }> {
  const plan = await get<BackupPlan>("/admin/ops/backup");
  const parts = [`${JSON.stringify({ format: plan.format, savedAt: now.toISOString() })}\n`];
  const counts: Record<string, number> = {};
  for (const [i, table] of plan.tables.entries()) {
    onTable(i, plan.tables.length);
    let after: string | null = null;
    counts[table] = 0;
    do {
      const page: BackupPage = await get<BackupPage>(`/admin/ops/backup/${table}${after === null ? "" : `?after=${encodeURIComponent(after)}`}`);
      if (page.next !== null && page.next === after) throw new Error(`${table}: the same page came twice`);
      if (page.rows.length > 0) parts.push(page.rows.map((row) => `["${table}",${row}]\n`).join(""));
      counts[table] += page.rows.length;
      after = page.next;
    } while (after !== null);
  }
  parts.push(`${JSON.stringify({ end: counts })}\n`);
  return { parts, rows: Object.values(counts).reduce((a, b) => a + b, 0) };
}

/** 小さくしてから保存する。できないブラウザでは、そのままの大きさで保存する。 */
export async function packBackup(parts: string[]): Promise<{ blob: Blob; extension: string }> {
  const plain = new Blob(parts, { type: "application/json" });
  if (typeof CompressionStream === "undefined") return { blob: plain, extension: "jsonl" };
  const blob = await new Response(plain.stream().pipeThrough(new CompressionStream("gzip"))).blob();
  return { blob: new Blob([blob], { type: "application/gzip" }), extension: "jsonl.gz" };
}

/** 手で残す控えは忘れやすいので、1週間たったら知らせる。 */
export const BACKUP_EVERY_DAYS = 7;
export function backupIsOld(lastSavedAt: string | null, now: number): boolean {
  return lastSavedAt === null || now - Date.parse(lastSavedAt) > BACKUP_EVERY_DAYS * 86_400_000;
}
