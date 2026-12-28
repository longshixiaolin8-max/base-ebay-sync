import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isConnectionLost, returnTo, signInHref } from "./return-to";

const back = (next: string) => returnTo(`?next=${encodeURIComponent(next)}`);

describe("the page opened after signing in", () => {
  it("is the one that asked for it, with what its address said", () => {
    for (const page of ["/orders/", "/sync-errors/?open=1", "/products/detail/?id=p1", "/billing/?tab=pricing&x=%E5%80%A4"]) {
      const at = new URL(page, "https://app.example");
      expect(returnTo(new URL(signInHref(at), at).search), page).toBe(at.pathname + at.search);
    }
  });

  it("is the home page without one", () => {
    expect(["", "?next=", "?signup=trial", "?checkout=success"].map(returnTo)).toEqual(Array(4).fill("/dashboard"));
    expect(signInHref({ pathname: "/login/", search: "?next=/orders/" })).toBe("/login/");
    expect(signInHref({ pathname: "/", search: "" })).toBe("/login/");
  });

  it("is never another site, a script, an API or the sign-in page again", () => {
    for (const bad of ["https://evil.example/orders/", "//evil.example/orders/", "/\\evil.example/orders/", "\\\\evil.example/orders", "/\t/evil.example/orders/", "javascript:alert(1)//orders", "orders/", " //evil.example/orders", "/login/?next=/orders/", "/api/orders", "/admin/orders", "/oauth/base/callback?code=x", "/orders/../api/x", "/ordersevil", "http://[", "/@evil.example"]) {
      expect(back(bad), bad).toBe("/dashboard");
    }
  });

  it("knows every page that asks for a sign-in", () => {
    const app = join(__dirname, "../app");
    const guarded = (readdirSync(app, { recursive: true }) as string[])
      .filter((f) => f.endsWith("page.tsx") && statSync(join(app, f)).isFile() && readFileSync(join(app, f), "utf8").includes("useRequireAuth"))
      .map((f) => `/${f.replace(/page\.tsx$/, "")}`);
    expect(guarded.length).toBeGreaterThan(15);
    expect(guarded.filter((page) => back(page) !== page)).toEqual([]);
  });
});

it("tells a lost connection from a sign-in that ended", () => {
  const named = (name: string) => Object.assign(new Error("x"), { name });
  expect([named("AuthRetryableFetchError"), new TypeError("Failed to fetch"), new TypeError("Load failed"), new TypeError("NetworkError when attempting to fetch resource.")].map(isConnectionLost)).toEqual(Array(4).fill(true));
  expect([named("AuthApiError"), named("AuthSessionMissingError"), new TypeError("x is not a function"), null, undefined, "Failed to fetch"].map(isConnectionLost)).toEqual(Array(6).fill(false));
});
