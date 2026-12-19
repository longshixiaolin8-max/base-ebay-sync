import { createDbClient, type Database } from "@ai-ec/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { removeTemplate, saveTemplate, suggestBaseTemplate, validateTemplateInput } from "./templates.js";

describe("validateTemplateInput", () => {
  it("accepts a shop note per channel, and an eBay category's own", () => {
    expect(validateTemplateInput({ channel: "base", body: " 発送は3営業日以内です。\r\n" })).toEqual({ channel: "base", ebayCategoryId: "", body: "発送は3営業日以内です。" });
    expect(validateTemplateInput({ channel: "ebay", ebayCategoryId: " 139973 ", body: "Ships from Japan." })).toEqual({
      channel: "ebay",
      ebayCategoryId: "139973",
      body: "Ships from Japan.",
    });
  });

  it("refuses, in Japanese, what cannot be saved", () => {
    const reason = (raw: unknown) => {
      try {
        validateTemplateInput(raw);
        return null;
      } catch (err) {
        return (err as Error).message;
      }
    };
    expect(reason(null)).toContain("保存する内容");
    expect(reason({ channel: "x", body: "a" })).toContain("BASE 用か eBay 用か");
    expect(reason({ channel: "base", ebayCategoryId: "1", body: "a" })).toContain("カテゴリごと");
    expect(reason({ channel: "ebay", ebayCategoryId: "abc", body: "a" })).toContain("数字");
    expect(reason({ channel: "base", body: "新品です" })).toContain("状態");
    expect(reason({ channel: "ebay", body: "日本から" })).toContain("英語");
  });
});

const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "templates-api-test";

describe.skipIf(!DATABASE_URL)("templates (real Postgres)", () => {
  let db: Database;
  let tenantId: string;

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    tenantId = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`))[0]!.id;
  });

  afterAll(async () => {
    if (!db) return;
    const scoped = sql`tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`;
    await db.execute(sql`DELETE FROM listing_templates WHERE ${scoped}`);
    await db.execute(sql`DELETE FROM product_master WHERE ${scoped}`);
    await db.execute(sql`DELETE FROM tenants WHERE name = ${NAME}`);
    await db.$client.end();
  });

  it("suggests the shop's usual text from its own BASE descriptions, without AI", async () => {
    expect(await suggestBaseTemplate(db, tenantId)).toEqual({ descriptions: 0, body: null, lines: [] });
    const footer = "ご覧いただきありがとうございます。\n送料無料・匿名配送でお送りします。";
    for (const [i, d] of ["新品未使用のブレスレット", "PS4 ソフト 目立った傷や汚れなし", "指輪 13号"].entries()) {
      await db.execute(
        sql`INSERT INTO product_master (tenant_id, sku, title, description_ja, price_jpy, source_channel, content_hash) VALUES (${tenantId}, ${`s${i}`}, 't', ${`${d}\n${footer}`}, 100, 'base', 'h')`,
      );
    }
    const s = await suggestBaseTemplate(db, tenantId);
    expect(s.descriptions).toBe(3);
    expect(s.body).toBe(footer);
    expect(s.lines.map((l) => l.count)).toEqual([3, 3]);
  });

  it("replaces the template at the same place and removes only this shop's", async () => {
    const a = await saveTemplate(db, tenantId, { channel: "base", ebayCategoryId: "", body: "一" });
    const b = await saveTemplate(db, tenantId, { channel: "base", ebayCategoryId: "", body: "二" });
    expect(b.id).toBe(a.id);
    expect(b.body).toBe("二");
    await removeTemplate(db, tenantId, a.id);
    await expect(removeTemplate(db, tenantId, a.id)).rejects.toMatchObject({ code: "not_found" });
  });
});
