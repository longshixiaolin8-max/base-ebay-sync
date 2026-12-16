import { describe, expect, it } from "vitest";
import { INTERNAL_ERROR_MESSAGE, toApiError } from "./api-client";

describe("toApiError", () => {
  it("hides internal SQL details from 5xx internal_error bodies", () => {
    const body = JSON.stringify({ error: "internal_error", message: 'Failed query: select "plan" from "tenants"' });
    const err = toApiError(500, body);
    expect(err.status).toBe(500);
    expect(err.message).toBe(INTERNAL_ERROR_MESSAGE);
    expect(err.message).not.toContain("select");
  });

  it("keeps 4xx bodies untouched (pages read them)", () => {
    const body = JSON.stringify({ error: "plan_limit", message: "上限です" });
    expect(toApiError(409, body).message).toBe(body);
  });

  it("keeps meaningful 503 bodies and non-JSON bodies", () => {
    const body = JSON.stringify({ error: "fx_unavailable" });
    expect(toApiError(503, body).message).toBe(body);
    expect(toApiError(502, "Bad Gateway").message).toBe("Bad Gateway");
    expect(toApiError(500, "", "Internal Server Error").message).toBe("Internal Server Error");
  });
});
