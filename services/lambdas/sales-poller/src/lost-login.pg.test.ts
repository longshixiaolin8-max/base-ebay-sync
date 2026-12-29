import { BaseAdapter } from "@ai-ec/adapter-base";
import { EbayAdapter } from "@ai-ec/adapter-ebay";
import type { ChannelAdapter } from "@ai-ec/core";
import { computeChannelSyncState, createDbClient, type Database, listShopAuditLog } from "@ai-ec/db";
import { getValidAccessToken, saveOAuthToken } from "@ai-ec/lambda-shared";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { pollChannelIfHealthy } from "./handler.js";

/** A site that no longer takes the shop's login must be shown as one to connect again (decision 255). */
const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "lost-login-test";

/** As BASE sends it (asked with a made-up token, 2026-12-29): status 400, the Japanese as \u escapes. */
const asBaseSends = (error: string, description: string) =>
  `{"error":"${error}","error_description":"${[...description].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).join("")}"}`;

describe.skipIf(!DATABASE_URL)("a login the site no longer takes (real Postgres)", () => {
  let db: Database;
  let tenantId: string;
  let answer: { status: number; body: string };
  const adapters: Record<"base" | "ebay", ChannelAdapter> = {
    base: new BaseAdapter({ clientId: "c", clientSecret: "s" }),
    ebay: new EbayAdapter({ clientId: "c", clientSecret: "s", ruName: "r", merchantLocationKey: "" }),
  };
  const clear = async () => {
    const sql = db.$client;
    for (const t of ["audit_log", "sync_errors", "oauth_connections"]) await sql`DELETE FROM ${sql(t)} WHERE tenant_id IN (SELECT id FROM tenants WHERE name = ${NAME})`;
  };
  /** The stored login, `minutes` from running out, saved an hour ago. */
  const connect = async (channel: "base" | "ebay", minutes: number, ago = "1 hour") => {
    await saveOAuthToken(db, tenantId, channel, "shop", { accessToken: "a", refreshToken: "r", expiresAt: new Date(Date.now() + minutes * 60_000), scope: null });
    await db.$client`UPDATE oauth_connections SET updated_at = now() - ${ago}::interval WHERE tenant_id = ${tenantId}`;
  };
  const look = (channel: "base" | "ebay") =>
    pollChannelIfHealthy(db, tenantId, channel, async () => {
      const token = await getValidAccessToken(db, tenantId, adapters[channel], "shop");
      await adapters[channel].listRecentSales(token, new Date(Date.now() - 3600_000));
    });
  const state = async (channel: "base" | "ebay") => {
    const s = await computeChannelSyncState(db, tenantId, channel);
    return s.reasons.some((r) => /authentication failure/.test(r)) ? "connect again" : s.state;
  };

  beforeAll(async () => {
    vi.stubEnv("ENCRYPTION_MASTER_KEY", Buffer.alloc(32, 7).toString("base64"));
    db = createDbClient({ connectionString: DATABASE_URL! });
    await clear();
    await db.$client`DELETE FROM tenants WHERE name = ${NAME}`;
    tenantId = (await db.$client<{ id: string }[]>`INSERT INTO tenants (name) VALUES (${NAME}) RETURNING id`)[0]!.id;
  });
  beforeEach(async () => {
    await clear();
    vi.stubGlobal("fetch", async () => new Response(answer.body, { status: answer.status }));
  });
  afterEach(() => vi.unstubAllGlobals());
  afterAll(async () => {
    vi.unstubAllEnvs();
    if (!db) return;
    await clear();
    await db.$client`DELETE FROM tenants WHERE name = ${NAME}`;
    await db.$client.end();
  });

  const EBAY_REFUSES_RENEWAL = '{"error":"invalid_grant","error_description":"the provided authorization refresh token is invalid or was issued to another client"}';
  it.each([
    ["BASE's 30 days are over", "base", -1, 400, asBaseSends("invalid_request", "リフレッシュトークンの有効期限が切れています。")],
    ["BASE does not know the renewal key", "base", -1, 400, asBaseSends("invalid_request", "不正なリフレッシュトークンです。")],
    ["BASE does not take the key in use", "base", 50, 400, asBaseSends("invalid_request", "アクセストークンが無効です。")],
    ["eBay does not take the renewal key", "ebay", -1, 400, EBAY_REFUSES_RENEWAL],
    ["eBay does not take the key in use", "ebay", 50, 401, '{"errors":[{"errorId":1001,"message":"Invalid access token"}]}'],
  ] as const)("asks the shop to connect again: %s", async (_name, channel, minutes, status, body) => {
    await connect(channel, minutes);
    answer = { status, body };
    await look(channel);
    expect(await state(channel)).toBe("connect again");
    // Still so just before the next look, which comes when the failure is 15 minutes old.
    await db.$client`UPDATE sync_errors SET created_at = created_at - interval '20 minutes' WHERE tenant_id = ${tenantId}`;
    expect(await state(channel)).toBe("connect again");
    await connect(channel, 50, "0 minutes");
    expect(await state(channel)).not.toBe("connect again");
  });

  it.each([
    ["BASE's hourly limit", "base", 50, 400, asBaseSends("hour_api_limit", "1時間のAPIの利用上限を超えました。時間が変わってからもう一度アクセスしてください。")],
    ["a wrong setting of this service at BASE", "base", -1, 400, asBaseSends("unauthorized_client", "クライアントが見つかりませんでした。")],
    ["a wrong setting of this service at eBay", "ebay", -1, 401, '{"error":"invalid_client","error_description":"client authentication failed"}'],
    ["anything else BASE refuses", "base", 50, 400, asBaseSends("bad_params", "不正なパラメーターです。")],
  ] as const)("does not send the shop to connect again for %s", async (_name, channel, minutes, status, body) => {
    await connect(channel, minutes);
    answer = { status, body };
    await look(channel);
    expect(await state(channel)).not.toBe("connect again");
  });

  it("does not take a run beaten to the renewal by another one for a lost login", async () => {
    answer = { status: 400, body: asBaseSends("invalid_request", "不正なリフレッシュトークンです。") };
    await connect("base", -1, "30 seconds");
    await look("base");
    expect(await state("base")).not.toBe("connect again");
  });

  it("looks again after 15 minutes, and drops the sign once a look goes through", async () => {
    await connect("base", 50);
    answer = { status: 400, body: asBaseSends("invalid_request", "アクセストークンが無効です。") };
    await look("base");
    answer = { status: 200, body: '{"orders":[]}' };
    await look("base"); // left alone for now
    expect(await state("base")).toBe("connect again");
    await db.$client`UPDATE sync_errors SET created_at = created_at - interval '16 minutes' WHERE tenant_id = ${tenantId}`;
    await look("base");
    expect(await state("base")).not.toBe("connect again");
  });

  it("does not bury what the shop did under the minutes it left the site alone", async () => {
    await connect("ebay", -1);
    answer = { status: 400, body: EBAY_REFUSES_RENEWAL };
    await db.$client`INSERT INTO audit_log (tenant_id, actor, action, entity_type, entity_id) VALUES (${tenantId}, 'shop', 'product_edited', 'product', 'p')`;
    // A look a minute for four hours: the clock is moved by making everything a minute older.
    for (let minute = 0; minute < 240; minute++) {
      await look("ebay");
      await db.$client`UPDATE sync_errors SET created_at = created_at - interval '1 minute' WHERE tenant_id = ${tenantId}`;
      await db.$client`UPDATE audit_log SET created_at = created_at - interval '1 minute' WHERE tenant_id = ${tenantId}`;
    }
    expect((await listShopAuditLog(db, tenantId)).map((e) => e.action)).toEqual(["channel_isolated_skip", "product_edited"]);
    expect(await state("ebay")).toBe("connect again");
    // Said again the next day.
    await db.$client`UPDATE audit_log SET created_at = created_at - interval '21 hours' WHERE tenant_id = ${tenantId}`;
    await look("ebay");
    await look("ebay");
    const said = await db.$client`SELECT id FROM audit_log WHERE tenant_id = ${tenantId} AND action = 'channel_isolated_skip'`;
    expect(said).toHaveLength(2);
  }, 60_000);
});
