import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { BACKUP_FORMAT, BACKUP_TABLES, createDbClient, type Database, isBackupTable, NOT_BACKED_UP, parseBackup, readBackupPage, restoreBackup } from "@ai-ec/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildBackup, packBackup } from "./backup-file";

/** The file the screen saves, put back into an empty database: the same rows, nothing rounded. */
const DATABASE_URL = process.env.DATABASE_URL;
const MIGRATIONS = join(__dirname, "../../../packages/db/migrations");
const T1 = "00000000-0000-4000-8000-0000000000b1";
const T2 = "00000000-0000-4000-8000-0000000000b2";

describe.skipIf(!DATABASE_URL)("控えの保存と復元 (real Postgres)", () => {
  const url = (db: string) => Object.assign(new URL(DATABASE_URL!), { pathname: `/${db}` }).toString();
  const FROM = `backup_from_${process.pid}`;
  const TO = `backup_to_${process.pid}`;
  let admin: Database;
  let from: Database;
  let to: Database;

  /** What GET /admin/ops/backup… answers, three rows at a time. */
  const get = (db: Database, tables: readonly string[] = BACKUP_TABLES) =>
    (async (path: string) => {
      if (path === "/admin/ops/backup") return { format: BACKUP_FORMAT, tables: [...tables].reverse() };
      const [, table, after] = /^\/admin\/ops\/backup\/([a-z_]+)(?:\?after=(.+))?$/.exec(path)!;
      if (!isBackupTable(table!)) throw new Error(path);
      return readBackupPage(db, table, after ? decodeURIComponent(after) : null, 3);
    }) as <T>(path: string) => Promise<T>;
  const file = async (db: Database) => (await buildBackup(get(db))).parts.join("");
  const all = async (db: Database, table: string) =>
    (await db.$client.unsafe(`select row_to_json(t)::text r from "${table}" t order by 1`)).map((r) => (r as unknown as { r: string }).r);

  beforeAll(async () => {
    admin = createDbClient({ connectionString: DATABASE_URL! });
    for (const name of [FROM, TO]) {
      await admin.$client.unsafe(`create database ${name}`);
      const db = createDbClient({ connectionString: url(name) });
      for (const f of readdirSync(MIGRATIONS).filter((n) => n.endsWith(".sql")).sort()) await db.$client.unsafe(readFileSync(join(MIGRATIONS, f), "utf8"));
      if (name === FROM) from = db;
      else to = db;
    }
    await from.$client.unsafe(`
      insert into tenants (id, name, status) values ('${T1}', '見本の店 "1"\n改行', 'active'), ('${T2}', '見本の店2', 'trialing');
      insert into product_master (tenant_id, sku, source_channel, title, price_jpy, content_hash, description_ja)
        select '${T1}', 'base-10000000' || i, 'base', '商品' || i, 100, 'h', E'1行目\n2行目 \\\\ "引用" 😀' from generate_series(1, 10) i;
      insert into inventory_master (product_id, tenant_id) select id, tenant_id from product_master;
      insert into jobs (type, payload, created_at) values ('t', '{"n": 12345678901234567890.123}', '2026-12-30 01:02:03.456789+00');
      insert into job_scheduler_state (job_type, tenant_key, pass) select 't' || i / 3, 'k' || i, i / 3.0 from generate_series(1, 8) i;
    `);
  }, 60_000);
  afterAll(async () => {
    await Promise.all([from, to].map((db) => db?.$client.end()));
    for (const name of [FROM, TO]) await admin.$client.unsafe(`drop database if exists ${name}`);
    await admin.$client.end();
  });

  it("knows every table, so a new one is not left out by mistake", async () => {
    const tables = (await from.$client`select tablename from pg_tables where schemaname = 'public'`).map((r) => r.tablename as string);
    expect(tables.sort()).toEqual([...BACKUP_TABLES, ...NOT_BACKED_UP].sort());
  });

  it("puts every parent before its children", async () => {
    const links = await from.$client`select conrelid::regclass::text child, confrelid::regclass::text parent from pg_constraint where contype = 'f'`;
    const at = (t: string) => (BACKUP_TABLES as readonly string[]).indexOf(t);
    expect(links.filter((l) => at(l.parent as string) >= at(l.child as string))).toEqual([]);
  });

  it("puts back the same rows from the file as it is saved (compressed)", async () => {
    const { parts, rows } = await buildBackup(get(from));
    const { blob, extension } = await packBackup(parts);
    expect(extension).toBe("jsonl.gz");
    const text = gunzipSync(Buffer.from(await blob.arrayBuffer())).toString("utf8");
    const { restored, leftOut } = await restoreBackup(to, text);
    expect(leftOut).toEqual({});
    expect(Object.values(restored).reduce((a, b) => a + b, 0)).toBe(rows);
    expect(restored).toMatchObject({ tenants: 2, product_master: 10, inventory_master: 10, jobs: 1, job_scheduler_state: 8 });
    for (const table of BACKUP_TABLES) expect(await all(to, table), table).toEqual(await all(from, table));
    expect((await all(to, "jobs"))[0]).toContain("12345678901234567890.123");
  });

  it("does not touch a database that already has something", async () => {
    await expect(restoreBackup(to, await file(from))).rejects.toThrow("not empty");
  });

  it("refuses a file cut short, one with a line lost, and another file", async () => {
    const text = await file(from);
    const lines = text.trimEnd().split("\n");
    expect(() => parseBackup(lines.slice(0, -1).join("\n"))).toThrow("cut short");
    expect(() => parseBackup([...lines.slice(0, 3), ...lines.slice(4)].join("\n"))).toThrow("the file says");
    expect(() => parseBackup("a,b\n1,2")).toThrow("not a saved copy");
    expect(() => parseBackup("")).toThrow("not a saved copy");
  });

  it("leaves out only the row whose product was deleted while saving", async () => {
    const lost = (await from.$client`select id::text from product_master order by id limit 1`)[0]!.id as string;
    const lines = (await file(from)).split("\n").filter((l) => !(l.startsWith('["product_master"') && l.includes(`{"id":"${lost}"`)));
    const text = lines.join("\n").replace('"product_master":10', '"product_master":9');
    await to.$client.unsafe(`truncate ${BACKUP_TABLES.join(", ")}`);
    const { restored, leftOut } = await restoreBackup(to, text);
    expect(leftOut).toEqual({ inventory_master: 1 });
    expect(restored).toMatchObject({ product_master: 9, inventory_master: 9 });
  });
});
