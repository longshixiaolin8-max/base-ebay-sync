import { describe, expect, it } from "vitest";
import { loginRefused, readableJson } from "./login-refused.js";

describe("loginRefused", () => {
  it("knows the answers of a site that no longer takes the login", () => {
    for (const m of [
      'BASE API error 400: {"error":"invalid_request","error_description":"アクセストークンが無効です。"}',
      'BASE API error 400: {"error":"invalid_request","error_description":"リフレッシュトークンの有効期限が切れています。"}',
      'BASE API error 400: {"error":"access_denied","error_description":"ユーザーが存在しません。"}',
      'eBay API error 400: {"error":"invalid_grant","error_description":"the provided authorization refresh token is invalid"}',
      'eBay API error 401: {"errors":[{"errorId":1001}]}',
    ]) expect(loginRefused(m), m).toBe(true);
  });
  it("leaves alone what connecting again would not mend", () => {
    for (const m of [
      'BASE API error 400: {"error":"hour_api_limit","error_description":"1時間のAPIの利用上限を超えました。"}',
      'BASE API error 400: {"error":"invalid_scope","error_description":"スコープが無効です。"}',
      'BASE API error 400: {"error":"unauthorized_client","error_description":"クライアントが見つかりませんでした。"}',
      'eBay API error 401: {"error":"invalid_client","error_description":"client authentication failed"}',
      'eBay API error 400: {"errors":[{"message":"invalid_grant","parameters":[{"value":"アクセストークン"}]}]}',
      "BASE API error 500: アクセストークン",
      "BASE の写真を読めませんでした。アクセストークンが無効です。",
      "",
    ]) expect(loginRefused(m), m).toBe(false);
  });
});

describe("readableJson", () => {
  it("shows the words and stays the same JSON", () => {
    const sent = String.raw`{"a":"\u7121\u52b9","quote":"\u0022\"","path":"C:\\u7121","pair":"\ud83d\ude00","line":"\u000a\n"}`;
    expect(readableJson(sent)).toContain('"a":"無効"');
    expect(JSON.parse(readableJson(sent))).toEqual(JSON.parse(sent));
    expect(readableJson("<html>\\")).toBe("<html>\\");
  });
});
