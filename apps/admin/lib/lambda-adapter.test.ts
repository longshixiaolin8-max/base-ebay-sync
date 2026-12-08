import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { fromApiGatewayResult, toApiGatewayEvent } from "./lambda-adapter";

describe("toApiGatewayEvent", () => {
  it("rebuilds rawPath, method, query string, and headers from a real Next.js request", async () => {
    const req = new NextRequest("https://admin.example/admin/billing/status?windowHours=24", {
      method: "GET",
      headers: { Authorization: "Bearer abc123" },
    });

    const event = await toApiGatewayEvent(req);

    expect(event.rawPath).toBe("/admin/billing/status");
    expect(event.requestContext.http.method).toBe("GET");
    expect(event.queryStringParameters).toEqual({ windowHours: "24" });
    expect(event.headers?.["authorization"]).toBe("Bearer abc123");
    expect(event.body).toBeUndefined();
    expect(event.isBase64Encoded).toBe(false);
  });

  it("carries the raw request body through as plain text for a non-GET request", async () => {
    const req = new NextRequest("https://admin.example/signup", {
      method: "POST",
      body: JSON.stringify({ email: "a@example.com" }),
      headers: { "content-type": "application/json" },
    });

    const event = await toApiGatewayEvent(req);

    expect(event.body).toBe(JSON.stringify({ email: "a@example.com" }));
    expect(event.isBase64Encoded).toBe(false);
  });

  it("maps an empty POST body to undefined, as API Gateway does, so `event.body ?? \"{}\"` parses", async () => {
    const req = new NextRequest("https://admin.example/admin/billing/checkout-session", { method: "POST" });
    const event = await toApiGatewayEvent(req);
    expect(event.body).toBeUndefined();
  });

  it("flattens a dynamic route param (e.g. [token]) into pathParameters, the only shape any migrated handler reads", async () => {
    const req = new NextRequest("https://admin.example/webhooks/ebay/notifications/tok-1", { method: "POST" });

    const event = await toApiGatewayEvent(req, { token: "tok-1" });

    expect(event.pathParameters).toEqual({ token: "tok-1" });
  });

  it("omits queryStringParameters/pathParameters entirely (not {}) when there are none -- matches API Gateway's own `undefined`", async () => {
    const req = new NextRequest("https://admin.example/public/pricing", { method: "GET" });

    const event = await toApiGatewayEvent(req);

    expect(event.queryStringParameters).toBeUndefined();
    expect(event.pathParameters).toBeUndefined();
  });
});

describe("fromApiGatewayResult", () => {
  it("converts a {statusCode, body} result into a matching NextResponse", async () => {
    const res = fromApiGatewayResult({ statusCode: 402, body: JSON.stringify({ error: "billing_inactive" }) });

    expect(res.status).toBe(402);
    expect(await res.text()).toBe(JSON.stringify({ error: "billing_inactive" }));
  });

  it("carries headers through onto the NextResponse", async () => {
    const res = fromApiGatewayResult({ statusCode: 200, headers: { "Content-Type": "application/json" }, body: "{}" });

    expect(res.headers.get("content-type")).toBe("application/json");
  });

  it("defaults to a bare 204 when the handler returned no body at all (e.g. a 204 ack)", async () => {
    const res = fromApiGatewayResult({ statusCode: 204 });

    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
  });
});
