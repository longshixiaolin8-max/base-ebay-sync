import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { requireCronSecret } from "./cron-auth";

function makeRequest(authorization?: string): NextRequest {
  return new NextRequest("https://admin.example/api/cron/product-fetch", {
    headers: authorization ? { Authorization: authorization } : undefined,
  });
}

describe("requireCronSecret", () => {
  const original = process.env.CRON_SECRET;

  beforeEach(() => {
    process.env.CRON_SECRET = "s3cret-value";
  });

  afterEach(() => {
    process.env.CRON_SECRET = original;
  });

  it("allows the request through (returns null) when the bearer token matches", () => {
    expect(requireCronSecret(makeRequest("Bearer s3cret-value"))).toBeNull();
  });

  it("rejects a request with no Authorization header at all", async () => {
    const res = requireCronSecret(makeRequest());
    expect(res).not.toBeNull();
    expect(res!.status).toBe(401);
  });

  it("rejects a request with the wrong secret", async () => {
    const res = requireCronSecret(makeRequest("Bearer wrong-value"));
    expect(res).not.toBeNull();
    expect(res!.status).toBe(401);
  });

  it("rejects a value of a different length without throwing (timingSafeEqual's own length precondition)", async () => {
    const res = requireCronSecret(makeRequest("Bearer short"));
    expect(res).not.toBeNull();
    expect(res!.status).toBe(401);
  });

  it("fails closed with a 500 (never silently open) when CRON_SECRET itself isn't configured", async () => {
    delete process.env.CRON_SECRET;
    const res = requireCronSecret(makeRequest("Bearer anything"));
    expect(res).not.toBeNull();
    expect(res!.status).toBe(500);
  });
});
