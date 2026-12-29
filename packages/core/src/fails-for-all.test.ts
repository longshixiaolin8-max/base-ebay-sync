import { describe, expect, it } from "vitest";
import { failsForAll } from "./fails-for-all.js";

describe("failsForAll", () => {
  const err = (message: string, status?: number) => Object.assign(new Error(message), { status });
  it("is true only for what every other request would meet too", () => {
    for (const e of [err("x", 401), err("x", 403), err("x", 429), err('BASE API error 400: {"error":"hour_api_limit"}', 400), err("アクセストークンが無効です。", 400), new Error("access token expired and no refresh token is stored")]) expect(failsForAll(e), e.message).toBe(true);
    for (const e of [err("x", 404), err("x", 400), err("x", 500), err("x", 503), new Error("timed out"), new TypeError("Cannot read properties of undefined"), null]) expect(failsForAll(e), String(e)).toBe(false);
  });
});
