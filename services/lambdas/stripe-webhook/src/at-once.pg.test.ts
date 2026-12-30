import { createDbClient, type Database } from "@ai-ec/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** Stripe sends several notices about one shop at the same moment, each to its own request. */
const DATABASE_URL = process.env.DATABASE_URL;
const NAME = "stripe-at-once-test";
let db: Database;
const mails: { subject: string; bodyText: string }[] = [];

vi.mock("@ai-ec/lambda-shared", () => ({
  getAppCredentials: async () => ({ secretKey: "sk_test", webhookSigningSecret: "w" }),
  getDb: () => db,
  createStripeClient: () => ({
    webhooks: { constructEvent: (body: string) => JSON.parse(body) },
    subscriptions: { retrieve: async () => (await new Promise((r) => setTimeout(r, 30)), { items: { data: [{ price: { id: "price_1" } }] } }) },
  }),
  requireCloudFrontOrigin: () => null,
  emitSecurityDenialMetric: () => undefined,
  resolvePlanFromPriceId: () => "standard",
  sendEmail: async (mail: { subject: string; bodyText: string }) => void mails.push(mail),
}));
const { handler } = await import("./handler.js");

let n = 0;
const run = `${process.pid}-${Date.now()}`;
const send = (type: string, created: number, object: unknown) =>
  handler({ headers: { "stripe-signature": "s" }, body: JSON.stringify({ id: `evt_${NAME}_${run}_${++n}`, type, created, data: { object } }) } as never) as Promise<{ statusCode: number }>;

describe.skipIf(!DATABASE_URL)("Stripe notices that arrive at the same moment (real Postgres)", () => {
  let tenantId: string;
  let customer: string;
  const shop = async () => (await db.$client`SELECT status, stripe_subscription_id AS sub FROM tenants WHERE id = ${tenantId}`)[0]!;
  const wipe = async () => {
    await db.$client`DELETE FROM processed_webhook_events WHERE id LIKE ${`stripe:evt_${NAME}_%`}`;
    await db.$client`DELETE FROM tenants WHERE name = ${NAME}`;
  };
  beforeAll(() => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    vi.stubEnv("OPERATOR_EMAIL", "operator@example.com");
  });
  beforeEach(async () => {
    mails.length = 0;
    customer = `cus_${run}_${++n}`;
    tenantId = (await db.$client`INSERT INTO tenants (name, status, trial_ends_at, stripe_customer_id) VALUES (${NAME}, 'trialing', now() + interval '9 days', ${customer}) RETURNING id`)[0]!.id as string;
  });
  afterAll(async () => {
    if (db) await wipe();
    vi.unstubAllEnvs();
  });

  it("tells the operator when two payment pages were both paid, even in the same moment", async () => {
    const paid = (sub: string) => send("checkout.session.completed", 1_800_000_000, { metadata: { tenantId }, customer, subscription: sub });
    const answers = await Promise.all([paid("sub_a"), paid("sub_b")]);
    expect(answers.map((a) => a.statusCode)).toEqual([200, 200]);
    expect(mails.map((m) => m.subject)).toEqual(["【BASE eBay Sync 運営】同じお店に契約が2つあります"]);
    const { sub } = await shop();
    expect(mails[0]!.bodyText).toContain(`使っている契約: ${sub}`);
    expect(mails[0]!.bodyText).toContain(`もう1つの契約: ${sub === "sub_a" ? "sub_b" : "sub_a"}`);
  });

  it("ends on the newest notice, whichever of them is written last", async () => {
    for (let round = 0; round < 25; round++) {
      const at = 1_800_000_000 + round * 100;
      const change = (created: number, status: string) => send("customer.subscription.updated", created, { id: "sub_a", customer, status, items: { data: [{ price: { id: "price_1" } }] } });
      await Promise.all([change(at + 2, "past_due"), change(at + 1, "active"), change(at, "past_due"), change(at + 3, "active"), change(at + 1, "past_due")]);
      expect((await shop()).status, `round ${round}`).toBe("active");
      await Promise.all([change(at + 10, "active"), change(at + 12, "past_due"), change(at + 11, "active")]);
      expect((await shop()).status, `round ${round}`).toBe("past_due");
    }
  });
});
