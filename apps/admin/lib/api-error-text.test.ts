import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ApiError, toApiError } from "./api-client";
import { apiErrorText, INTERNAL_ERROR_MESSAGE, OFFLINE_MESSAGE, codeWaitText } from "./api-error-text";

const api = (status: number, body: unknown) => apiErrorText(toApiError(status, typeof body === "string" ? body : JSON.stringify(body), "Status Line"));

describe("apiErrorText", () => {
  it("says how to go on after the sign-in ended, with no code at the end", () => {
    expect(api(401, { error: "sign_in_required" })).toBe(apiErrorText({ status: 401 }));
    expect(api(401, { error: "sign_in_required" })).toMatch(/別のタブで.*打った内容は残ります。$/);
  });

  it("shows the server's own Japanese sentence as it is", () => {
    expect(api(409, { error: "already_published", message: "写真が足りません" })).toBe("写真が足りません");
    expect(apiErrorText(new Error("在庫が変わりました。"))).toBe("在庫が変わりました。");
    expect(api(500, { error: "internal_error", message: "Failed query: select" })).toBe(INTERNAL_ERROR_MESSAGE);
  });

  it("puts a known code into words, in place of an English reason", () => {
    expect(api(409, { error: "no_ebay_account_connected" })).toContain("BASE・eBayの接続");
    const race = api(409, { error: "status_conflict", message: "Order abc changed concurrently" });
    expect(race).toContain("同時に");
    expect(race).not.toContain("abc");
  });

  it("says what to do for an unknown code or an English reason, and keeps it for a screenshot", () => {
    expect(api(404, { error: "not_found" })).toBe("見つかりませんでした。消されたかもしれません。画面を開き直してください。(くわしい内容: not_found)");
    expect(api(502, { error: "ebay_policies_unreadable", message: "Seller is not opted in" })).toBe(`${INTERNAL_ERROR_MESSAGE}(くわしい内容: Seller is not opted in)`);
    expect(api(400, { error: "x", message: "a".repeat(500) }).length).toBeLessThan(250);
    // A code that is also the name of something every object has.
    expect(api(400, { error: "constructor" })).toContain("(くわしい内容: constructor)");
  });

  it("knows a lost connection from Chrome, Firefox and Safari", () => {
    for (const t of ["Failed to fetch", "NetworkError when attempting to fetch resource.", "Load failed", "The network connection was lost."]) {
      expect(apiErrorText(new TypeError(t)), t).toBe(OFFLINE_MESSAGE);
    }
    // The server's own words with a similar ring are an answer, so the connection was fine.
    expect(api(502, "Load failed")).toBe(INTERNAL_ERROR_MESSAGE);
  });

  it("never shows a page, a status line or JSON", () => {
    expect(api(503, "<!DOCTYPE html><title>一時停止中</title>")).toBe(INTERNAL_ERROR_MESSAGE);
    expect(api(502, "Bad Gateway")).toBe(INTERNAL_ERROR_MESSAGE);
    expect(api(400, {})).not.toContain("{");
    expect(apiErrorText(new ApiError(401, "Not signed in"))).toContain("もう一度ログイン");
    for (const odd of [null, undefined, "", new Error("")]) expect(apiErrorText(odd)).toMatch(/うまくいきませんでした/);
  });
});

describe("screens", () => {
  it("never show an error's own text: apiErrorText says it", () => {
    const files = ["app", "components"].flatMap((d) =>
      readdirSync(join(__dirname, "..", d), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".tsx")).map((f) => join(__dirname, "..", d, f)),
    );
    expect(files.length).toBeGreaterThan(50);
    const raw = files.flatMap((f) =>
      readFileSync(f, "utf8")
        .split("\n")
        .filter((line) => line.includes("as Error).message") && !/JSON\.parse|console\./.test(line))
        .map((line) => `${f}: ${line.trim()}`),
    );
    expect(raw).toEqual([]);
  });
});

describe("codeWaitText", () => {
  it("says a minute, or tomorrow when the day's codes are gone", () => {
    for (const n of [1, 60]) expect(codeWaitText(`API error 429: {"error":"verification_rate_limited","retryAfterSeconds":${n}}`)).toContain("1分後");
    expect(codeWaitText(`{"error":"verification_rate_limited","retryAfterSeconds":3600}`)).toContain("日付が変わってから");
    expect(codeWaitText("")).toContain("1分後");
  });
});
