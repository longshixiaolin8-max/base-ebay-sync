import { describe, expect, it } from "vitest";
import { autosaveFailure, autosaveText } from "./autosave";

const answer = (status: number, body: object) => Object.assign(new Error(JSON.stringify(body)), { status });

describe("the listing form's automatic save", () => {
  it("tries again by itself without a connection or after a server fault", () => {
    for (const err of [new TypeError("Failed to fetch"), answer(503, { error: "busy" }), answer(429, { error: "rate" })]) {
      expect(autosaveFailure(err)).toMatchObject({ state: "failed", again: true });
    }
    expect(autosaveText(autosaveFailure(new TypeError("Failed to fetch")))).toBe(
      "まだ保存できていません。通信できませんでした。自動でやり直すので、この画面を開いたままにしてください。",
    );
  });

  it("only gives the reason where trying again gets the same answer", () => {
    const failed = autosaveFailure(answer(409, { error: "too_many_drafts", message: "書きかけの出品が20件あります。" }));
    expect(failed).toMatchObject({ again: false });
    expect(autosaveText(failed)).toBe("まだ保存できていません。書きかけの出品が20件あります。");
  });
});
