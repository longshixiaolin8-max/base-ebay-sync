import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LEGAL_INFO, PRIVACY_VERSION, TERMS_VERSION } from "./legal-config";

describe("public legal configuration", () => {
  it("never exposes operator name, physical address or phone via the public config", () => {
    expect(Object.keys(LEGAL_INFO)).toEqual(["email"]);
    expect(LEGAL_INFO).not.toHaveProperty("operatorName");
    expect(LEGAL_INFO).not.toHaveProperty("address");
    expect(LEGAL_INFO).not.toHaveProperty("phone");
  });

  it("records at signup the same versions the pages show", () => {
    const signup = readFileSync(new URL("../../../services/lambdas/signup/src/handler.ts", import.meta.url), "utf8");
    expect(signup).toContain(`const TERMS_VERSION = "${TERMS_VERSION}";`);
    expect(signup).toContain(`const PRIVACY_VERSION = "${PRIVACY_VERSION}";`);
  });
});
