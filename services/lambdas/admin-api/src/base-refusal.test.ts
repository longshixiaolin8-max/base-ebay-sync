import { describe, expect, it } from "vitest";
import { baseRefusal } from "./base-refusal.js";
import { baseFailureMessage, ebayFailureMessage } from "./new-listing.js";
import { ebayPhotoFailure } from "./product-photo-add.js";

const base = (error: string, error_description: string, status = 400) => new Error(`BASE API error ${status}: ${JSON.stringify({ error, error_description })}`);

describe("baseRefusal", () => {
  it("never shows BASE's raw answer, and says what helps", () => {
    for (const [err, says] of [
      [base("invalid_request", "アクセストークンが無効です。"), "「再接続」"],
      [base("invalid_request", "リフレッシュトークンの有効期限が切れています。"), "「再接続」"],
      [base("hour_api_limit", "1時間のAPIの利用上限を超えました。時間が変わってからもう一度アクセスしてください。"), "「0分」を過ぎて"],
      [base("day_api_limit", "1日のAPIの利用上限を超えました。"), "あした"],
      [base("invalid_request", "予約商品は編集できません。"), "予約商品は編集できません。"],
      [new Error("BASE API error 400: <html>"), "BASE が受け付けませんでした(400)。"],
      [new Error("BASE API error 503: <html>"), "一時的"],
      [new TypeError("fetch failed"), "答えが届きませんでした"],
      [new Error("写真の控えが見つかりません。"), "写真の控えが見つかりません。"],
    ] as const) {
      const text = baseRefusal(err);
      expect(text).toContain(says);
      expect(text).not.toMatch(/API error|[{}<>]|fetch/);
      expect(text).not.toContain("。。");
    }
  });
  it("does not ask the seller to correct an entry when the login or the limit is the reason", () => {
    expect(baseFailureMessage(base("invalid_request", "アクセストークンが無効です。"))).toBe("BASE との接続が切れています。「同期の状況」で BASE の「再接続」を押してください。");
    expect(baseFailureMessage(base("hour_api_limit", "1時間のAPIの利用上限を超えました。"))).not.toContain("内容を直して");
    const ebay = new Error('eBay API error 400: {"error":"invalid_grant","error_description":"the provided authorization refresh token is invalid"}');
    for (const text of [ebayFailureMessage(ebay), ebayPhotoFailure(ebay)]) expect(text).toContain("接続が切れています");
  });
});
