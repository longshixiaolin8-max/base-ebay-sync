import { createDbClient, type Database } from "@ai-ec/db";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** Two payment pages that can both be paid charge a shop twice, every month. */
const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "checkout-at-once-test";
let db: Database;
let sessions: { id: string; status: "open" | "expired"; url: string }[] = [];
const slow = <T>(value: () => T) => new Promise<T>((r) => setTimeout(() => r(value()), 20));

vi.mock("@ai-ec/lambda-shared", async (original) => ({
  ...(await original<typeof import("@ai-ec/lambda-shared")>()),
  getDb: () => db,
  requireCloudFrontOrigin: () => undefined,
  verifyBearerToken: async (header?: string) => ({ userId: "u", email: "seller@example.com", tenantId: header!.slice("Bearer ".length) }),
  getAppCredentials: async () => ({ secretKey: "sk_test_x", priceId: "price_1" }),
  resolvePlanPriceIds: () => ({ standard: "price_1", pro: "price_2" }),
  createStripeClient: () => ({
    customers: { create: () => slow(() => ({ id: "cus_1" })) },
    subscriptions: { list: () => slow(() => ({ data: [] })) },
    checkout: {
      sessions: {
        list: () => slow(() => ({ data: sessions.filter((s) => s.status === "open") })),
        expire: (id: string) => slow(() => void (sessions.find((s) => s.id === id)!.status = "expired")),
        create: () => slow(() => (sessions.push({ id: `cs_${sessions.length}`, status: "open", url: `https://pay.example/${sessions.length}` }), sessions.at(-1)!)),
      },
    },
  }),
}));
const { handler } = await import("./handler.js");

describe.skipIf(!DATABASE_URL)("payment pages opened at the same moment (real Postgres)", () => {
  let tenantId: string;
  const open = async (plan: string) => {
    const r = (await handler({
      requestContext: { http: { method: "POST" } }, rawPath: "/admin/billing/checkout-session", headers: { authorization: `Bearer ${tenantId}` }, body: JSON.stringify({ plan }),
    } as unknown as APIGatewayProxyEventV2)) as APIGatewayProxyStructuredResultV2;
    return { status: r.statusCode, body: JSON.parse(r.body!) as { url?: string } };
  };
  beforeAll(() => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    vi.stubEnv("ADMIN_APP_URL", "https://example.com");
  });
  beforeEach(async () => {
    sessions = [];
    tenantId = (await db.$client`INSERT INTO tenants (name, status, trial_ends_at, contact_email) VALUES (${NAME}, 'trialing', now() + interval '9 days', 'seller@example.com') RETURNING id`)[0]!.id as string;
  });
  afterAll(async () => {
    if (db) await db.$client`DELETE FROM tenants WHERE name = ${NAME}`;
    vi.unstubAllEnvs();
  });

  it.each([["the first payment", null], ["a shop Stripe knows already", "cus_1"]])("leaves one page that can be paid: %s", async (_name, customer) => {
    if (customer) await db.$client`UPDATE tenants SET stripe_customer_id = ${customer} WHERE id = ${tenantId}`;
    const answers = await Promise.all([open("standard"), open("pro"), open("standard")]);
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200]);
    const payable = sessions.filter((s) => s.status === "open");
    expect(payable).toHaveLength(1);
    expect(answers.map((a) => a.body.url)).toContain(payable[0]!.url);
  });
});
