import { describe, expect, it } from "vitest";
// @ts-expect-error -- a plain JavaScript file without types; they are given just below.
import * as config from "../next.config.mjs";

type Header = { key: string; value: string };
const BROWSER_GUARDS: Header[] = config.BROWSER_GUARDS;
const nextConfig: { poweredByHeader: boolean; headers: () => Promise<unknown> } = config.default;

describe("browser guards", () => {
  it("covers every page and API answer, once each", async () => {
    expect(await nextConfig.headers()).toEqual([{ source: "/:path*", headers: BROWSER_GUARDS }]);
    const keys = BROWSER_GUARDS.map((h) => h.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(nextConfig.poweredByHeader).toBe(false);
  });

  it("lets no other site show our screens inside theirs", () => {
    const of = (key: string) => BROWSER_GUARDS.find((h) => h.key === key)?.value;
    expect(of("X-Frame-Options")).toBe("DENY");
    expect(of("Content-Security-Policy")).toContain("frame-ancestors 'none'");
  });

  it("does not limit where scripts, pictures and calls go: product photos and sign-in come from other sites", () => {
    const csp = BROWSER_GUARDS.find((h) => h.key === "Content-Security-Policy")!.value;
    expect(csp).not.toMatch(/default-src|script-src|img-src|connect-src|style-src|font-src/);
  });
});
