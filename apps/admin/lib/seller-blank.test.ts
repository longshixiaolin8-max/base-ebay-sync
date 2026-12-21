import { describe, expect, it } from "vitest";
import { blankHint } from "./seller-blank";

describe("blankHint", () => {
  it("explains a 〔…〕 left in the box, an emptied 〔〕 included", () => {
    expect(blankHint("Ships by 〔shipping method〕.")).toContain("書き換える場所");
    expect(blankHint("Ships by 〔〕.")).toContain("書き換える場所");
    expect(blankHint("Ships by Japan Post EMS within 3 business days.")).toBeNull();
  });
});
