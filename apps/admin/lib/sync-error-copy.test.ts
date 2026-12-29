import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { canRetrySyncError, RETRY_BY_JOB, RETRY_BY_PRODUCT } from "@ai-ec/core";
import { NAV_DETAILS, NAV_MAIN, NAV_SETTINGS } from "./nav";
import { ERROR_CODE_LABEL, errorLine, errorReason, laterOrderText } from "./sync-error-copy";

/**
 * Every errorCode the workers write, read from their source: a hand-kept list let five codes
 * reach the seller's screen without an explanation.
 */
const LAMBDAS = join(__dirname, "../../../services/lambdas");
const EMITTED_ERROR_CODES = [
  ...new Set(
    readdirSync(LAMBDAS, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .flatMap((d) => {
        const src = join(LAMBDAS, d.name, "src");
        return readdirSync(src)
          .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
          .flatMap((f) => [...readFileSync(join(src, f), "utf8").matchAll(/errorCode: "([a-z_]+)"/g)].map((m) => m[1]!));
      }),
  ),
  // Built from the job type, so not found by the search above.
  "ebay_publish_failed",
  "ebay_update_failed",
  "ebay_seller_setup_required",
];

describe("ERROR_CODE_LABEL", () => {
  it("has an entry for every errorCode the backend actually emits", () => {
    const missing = EMITTED_ERROR_CODES.filter((code) => !ERROR_CODE_LABEL[code]);
    expect(EMITTED_ERROR_CODES.length).toBeGreaterThan(20);
    expect(missing).toEqual([]);
  });

  it("gives every entry a non-empty title, summary, cause, and at least one step", () => {
    for (const [code, copy] of Object.entries(ERROR_CODE_LABEL)) {
      expect(copy.title, `${code}.title`).toBeTruthy();
      expect(copy.summary, `${code}.summary`).toBeTruthy();
      expect(copy.cause, `${code}.cause`).toBeTruthy();
      expect(copy.steps.length, `${code}.steps`).toBeGreaterThan(0);
    }
  });

  it("uses no engineer's words", () => {
    const text = Object.entries(ERROR_CODE_LABEL).map(([code, c]) => [code, [c.title, c.summary, c.cause, ...c.steps].join(" ").replace(/「同期(エラー|の状況)」/g, "")] as const); // the menu's names
    expect(text.filter(([, t]) => /チャネル|ジョブ|キュー|API|認証|ドラフト|同期|基盤|再試行|リクエスト|ステータス/.test(t)).map(([code]) => code)).toEqual([]);
  });

  it("tells the seller to press 「もう一度試す」 exactly where the button is shown", () => {
    const button = [...RETRY_BY_JOB, ...Object.keys(RETRY_BY_PRODUCT)].sort();
    const told = Object.entries(ERROR_CODE_LABEL).filter(([, c]) => c.steps.some((s) => s.includes("「もう一度試す」"))).map(([code]) => code);
    expect(told.sort()).toEqual(button);
  });

  it("offers no retry for a first listing on eBay, a closed error, or one that names no product", () => {
    const e = { errorCode: "ai_generate_failed", jobId: null, productId: "p1", resolved: false };
    expect(canRetrySyncError(e)).toBe(true);
    expect(canRetrySyncError({ ...e, resolved: true })).toBe(false);
    expect(canRetrySyncError({ ...e, productId: null })).toBe(false);
    expect(canRetrySyncError({ ...e, errorCode: "ebay_publish_failed", jobId: "j1" })).toBe(false);
    expect(canRetrySyncError({ ...e, errorCode: "channel_inventory_push_failed" })).toBe(false);
    expect(canRetrySyncError({ ...e, errorCode: "channel_inventory_push_failed", jobId: "j1" })).toBe(true);
    expect(canRetrySyncError({ ...e, errorCode: "toString" })).toBe(false);
  });
});

describe("laterOrderText", () => {
  it("names the site and the order that came second", () => {
    expect(laterOrderText({ errorCode: "possible_double_sale", channel: "ebay", payload: { externalOrderId: "12-345" } })).toBe(
      "後から入った注文: eBay の注文 12-345",
    );
    expect(laterOrderText({ errorCode: "possible_double_sale", channel: "base", payload: null })).toBe("後から入った注文: BASE");
  });

  it("says how many are missing when only part of the order is", () => {
    const e = (payload: Record<string, unknown>) => laterOrderText({ errorCode: "possible_double_sale", channel: "ebay", payload: { externalOrderId: "1", ...payload } });
    expect(e({ quantitySold: 3, short: 1 })).toBe("後から入った注文: eBay の注文 1(3個の注文に対して、1個足りません)");
    expect(e({ quantitySold: 1, short: 1 })).toBe("後から入った注文: eBay の注文 1");
    expect(e({ quantitySold: 1 })).toBe("後から入った注文: eBay の注文 1");
  });

  it("is only for double sales", () => {
    expect(laterOrderText({ errorCode: "inventory_drift", channel: "ebay", payload: { externalOrderId: "1" } })).toBeNull();
  });

  it("tells the shop to cancel the BASE order, not the eBay one", () => {
    expect(ERROR_CODE_LABEL.possible_double_sale!.steps.join("")).toContain("BASE の注文を取り消して");
  });
});

describe("errorReason", () => {
  const of = (channel: "base" | "ebay" | null, errorMessage: string) => errorReason({ channel, errorMessage });
  it("puts eBay's raw answer in Japanese when we know it", () => {
    expect(of("ebay", 'eBay API error 400: {"errors":[{"errorId":25002,"message":"A user error has occurred. No <Item.Country> exists"}]}')).toContain("発送元の国");
    expect(of("ebay", 'eBay API error 400: {"errors":[{"message":"The item specific \\"Main Stone\\" is missing."}]}')).toMatch(/必須項目「[^"\\]+」が空です/);
  });
  it("says nothing rather than show a raw answer, also one that carries the listing's Japanese", () => {
    expect(of("ebay", 'eBay API error 400: {"errors":[{"message":"Something new","parameters":[{"value":"見本のリング"}]}]}')).toBeNull();
    expect(of("base", 'BASE API error 400: {"error_description":"不正なリクエストです"}')).toBeNull();
    expect(of("base", "connection reset")).toBeNull();
    expect(of(null, "Tenant has reached its plan's product limit (20)")).toBeNull();
  });
  it("says that the login is lost, which BASE and eBay both answer with 400", () => {
    expect(of("base", 'BASE API error 400: {"error":"invalid_request","error_description":"リフレッシュトークンの有効期限が切れています。"}')).toContain("つなぎ直して");
    expect(of("ebay", 'eBay API error 400: {"error":"invalid_grant","error_description":"the provided authorization refresh token is invalid"}')).toContain("つなぎ直して");
    expect(of("base", 'BASE API error 400: {"error":"hour_api_limit","error_description":"1時間のAPIの利用上限を超えました。"}')).toBeNull();
  });
  it("keeps this service's own words", () => {
    expect(of("ebay", "BASE に商品が見つかりません。")).toBe("BASE に商品が見つかりません。");
  });
});

describe("errorLine", () => {
  const raw = 'eBay API error 500: {"errors":[{"message":"A system error has occurred"}]}';
  it("gives eBay's reason for a listing, but the risk of a double sale for stock that was not sent", () => {
    expect(errorLine({ errorCode: "ebay_publish_failed", channel: "ebay", errorMessage: raw })).toContain("eBay が一時的に");
    expect(errorLine({ errorCode: "channel_inventory_push_failed", channel: "ebay", errorMessage: raw })).toContain("二重に売れるおそれ");
    expect(errorLine({ errorCode: "ebay_publish_failed", channel: "ebay", errorMessage: "x" })).toBe(ERROR_CODE_LABEL.ebay_publish_failed!.summary);
    expect(errorLine({ errorCode: "base_order_unread", channel: null, errorMessage: "BASE の注文 KEY1 が出ていません。" })).toContain("KEY1");
    expect(errorLine({ errorCode: "something_new", channel: null, errorMessage: "TypeError" })).not.toContain("TypeError");
  });
});

describe("the names the explanations use", () => {
  it("are the menu's", () => {
    const labels = new Set([...NAV_MAIN, ...NAV_SETTINGS, ...NAV_DETAILS].map((l) => l.label));
    const text = Object.values(ERROR_CODE_LABEL).flatMap((c) => c.steps).join("");
    for (const name of ["BASE・eBayの接続", "注文", "商品", "同期エラー", "同期の状況"]) {
      expect(labels.has(name), name).toBe(true);
      expect(text).toContain(`「${name}」`);
    }
    expect(text).not.toMatch(/「(はじめに|注文管理|導入設定)」/);
  });
});
