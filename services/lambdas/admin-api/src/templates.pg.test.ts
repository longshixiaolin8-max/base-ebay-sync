import { createDbClient, type Database, listListingTemplates } from "@ai-ec/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  applyLayout,
  getLayout,
  layoutFromPasted,
  layoutProposals,
  learnLayoutFromShop,
  removeTemplate,
  saveLayout,
  saveTemplate,
  suggestBaseTemplate,
  suggestEbayTemplate,
  validateTemplateInput,
} from "./templates.js";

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

const LAYOUT_A = "layout-test-a";
const LAYOUT_B = "layout-test-b";

describe.skipIf(!DATABASE_URL)("商品説明の書き方 (real Postgres)", () => {
  let db: Database;
  let shopA: string;
  let shopB: string;

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    shopA = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${LAYOUT_A}) RETURNING id`))[0]!.id;
    shopB = (await db.execute<{ id: string }>(sql`INSERT INTO tenants (name) VALUES (${LAYOUT_B}) RETURNING id`))[0]!.id;
  });

  afterAll(async () => {
    if (!db) return;
    const scoped = sql`tenant_id IN (SELECT id FROM tenants WHERE name IN (${LAYOUT_A}, ${LAYOUT_B}))`;
    await db.execute(sql`DELETE FROM listing_templates WHERE ${scoped}`);
    await db.execute(sql`DELETE FROM product_master WHERE ${scoped}`);
    await db.execute(sql`DELETE FROM tenants WHERE name IN (${LAYOUT_A}, ${LAYOUT_B})`);
    await db.$client.end();
  });

  it("learns a layout from a pasted template, saves it apart from the 定型文, and tidies a listing with it", async () => {
    const learned = layoutFromPasted({ sample: "お気に入りのリングです。\n\n【サイズ】\n13号\n【素材】\nシルバー925\n【状態】\n小傷あり\n\n【発送】\nゆうパケットで発送します。" });
    expect(learned.layout).toBe("{本文}\n\n【サイズ】\n{サイズ}\n\n【素材】\n{素材}\n\n【状態】\n{状態}");
    expect(learned.closing).toBe("【発送】\nゆうパケットで発送します。");

    expect(await getLayout(db, shopA)).toBeNull();
    await saveLayout(db, shopA, { layout: learned.layout });
    await saveTemplate(db, shopA, validateTemplateInput({ channel: "base", body: learned.closing }));
    // The 定型文 list and the BASE 定型文 used at publish are unchanged by the layout row.
    const base = await listListingTemplates(db, shopA, "base");
    expect(base.map((t) => t.body)).toEqual([learned.closing]);

    const tidy = await applyLayout(db, shopA, {
      description: "ベルトのバングルです。使用感があります。\n\n・素材: シルバー925(SV925)\n・サイズ: 内径 約6.5cm",
      conditionKey: "minor_marks",
    });
    expect(tidy.description).toBe("ベルトのバングルです。使用感があります。\n\n【サイズ】\n内径 約6.5cm\n\n【素材】\nシルバー925(SV925)\n\n【状態】\nやや傷や汚れあり");
    // Tidying again changes nothing; choosing another grade replaces the old one.
    expect((await applyLayout(db, shopA, { description: tidy.description, conditionKey: "minor_marks" })).description).toBe(tidy.description);
    expect((await applyLayout(db, shopA, { description: tidy.description, conditionKey: "marks" })).description).toBe(
      tidy.description.replace("やや傷や汚れあり", "傷や汚れあり"),
    );
    await expect(applyLayout(db, shopB, { description: "x", conditionKey: "marks" })).rejects.toThrow(/書き方がまだ/);
  });

  it("refuses a layout with blanks the seller has not filled or no place for the item's own text", async () => {
    await expect(saveLayout(db, shopB, { layout: "【サイズ】\n{サイズ}" })).rejects.toThrow(/\{本文\}/);
    await expect(saveLayout(db, shopB, { layout: "{本文}\n〔発送方法〕" })).rejects.toThrow(/〔 〕/);
    expect(() => layoutFromPasted({ sample: "ただの文章です。" })).toThrow(/見つかりませんでした/);
  });

  it("learns the layout and shared text from the shop's own imported BASE descriptions only", async () => {
    const d = (body: string) => `${body}\n\n■サイズ\n約20cm\n■素材\n真鍮\n\n送料無料でお届けします。\nご覧いただきありがとうございます。`;
    for (const [i, body] of ["ネックレスです。", "ブレスレットです。", "ピアスです。"].entries()) {
      await db.execute(
        sql`INSERT INTO product_master (tenant_id, sku, title, description_ja, price_jpy, source_channel, content_hash) VALUES (${shopB}, ${`base-${i}`}, 't', ${d(body)}, 100, 'base', 'h')`,
      );
    }
    // A product made in this app is not the shop's own writing.
    await db.execute(
      sql`INSERT INTO product_master (tenant_id, sku, title, description_ja, price_jpy, source_channel, content_hash) VALUES (${shopB}, 'app-NL1', 't', '【状態】\n未使用', 100, 'ebay', 'h')`,
    );
    const learned = await learnLayoutFromShop(db, shopB);
    expect(learned).toEqual({
      descriptions: 3,
      structured: 3,
      layout: "{本文}\n\n■サイズ\n{サイズ}\n\n■素材\n{素材}",
      closing: "送料無料でお届けします。\nご覧いただきありがとうございます。",
    });
  });

  it("never proposes a layout another shop already saved", async () => {
    const forB = await layoutProposals(db, shopB);
    expect(forB).toHaveLength(3);
    // Shop A takes shop B's first proposal; B is then offered another in its place.
    await saveLayout(db, shopA, { layout: forB[0]!.layout });
    const again = await layoutProposals(db, shopB);
    expect(again).toHaveLength(3);
    expect(again.map((p) => p.layout)).not.toContain(forB[0]!.layout);
  });

  it("finds the shop's usual English text in its own eBay listings, not in ones this service wrote", () => {
    const html = (body: string) => `<p>${body}</p><p>Ships from Japan with tracking.</p><p>Thank you for looking!</p>`;
    expect(
      suggestEbayTemplate([
        { sku: "MY-1", descriptionHtml: html("Vintage ring") },
        { sku: "MY-2", descriptionHtml: html("Silver bangle") },
        { sku: "MY-3", descriptionHtml: html("Brass necklace") },
        { sku: "base-155939715", descriptionHtml: html("ours") },
        { sku: "app-NL1", descriptionHtml: html("ours too") },
      ]),
    ).toEqual({ listings: 3, body: "Ships from Japan with tracking.\nThank you for looking!" });
    expect(suggestEbayTemplate([{ sku: "base-1", descriptionHtml: "x" }])).toEqual({ listings: 0, body: null });
  });
});
