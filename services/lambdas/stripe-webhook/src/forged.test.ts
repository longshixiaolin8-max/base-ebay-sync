import Stripe from "stripe";
import { beforeEach, expect, it, vi } from "vitest";

// The real Stripe library checks these; only the database is made up. What must hold: nobody but
// Stripe can say that a shop has paid, changed its plan or left.
const SECRET = "whsec_forged_test_only";
const touched = vi.fn();
vi.mock("@ai-ec/db", () => {
  const spy = (name: string, answer?: unknown) => async (...args: unknown[]) => (touched(name, ...args), answer);
  return {
    claimWebhookEvent: spy("claim", { claimed: true }),
    completeWebhookEvent: spy("complete"),
    failWebhookEvent: spy("fail"),
    findTenantByStripeCustomerId: spy("find"),
    getTenantContact: spy("contact"),
    markTenantActive: spy("active", true),
    markTenantPastDue: spy("pastDue", true),
    markTenantCanceledWithGrace: spy("canceled", { applied: false }),
  };
});
vi.mock("@ai-ec/lambda-shared", () => {
  const db = { transaction: async (fn: (tx: unknown) => unknown) => fn(db) };
  return {
    getAppCredentials: async () => ({ secretKey: "sk_test_x", webhookSigningSecret: SECRET }),
    createStripeClient: () => new Stripe("sk_test_x"),
    getDb: () => db,
    requireCloudFrontOrigin: () => null,
    emitSecurityDenialMetric: vi.fn(),
    sendEmail: vi.fn(),
    resolvePlanFromPriceId: () => "standard",
  };
});
const { handler } = await import("./handler.js");

const body = JSON.stringify({ id: "evt_1", object: "event", type: "customer.updated", created: 1_780_000_000, data: { object: {} } });
const now = () => Math.floor(Date.now() / 1000);
const sign = (payload: string, secret = SECRET, timestamp = now()) => Stripe.webhooks.generateTestHeaderString({ payload, secret, timestamp });
const deliver = async (payload: string, signature?: string) =>
  ((await handler({ body: payload, isBase64Encoded: false, headers: signature ? { "stripe-signature": signature } : {} } as never)) as { statusCode: number }).statusCode;

beforeEach(() => touched.mockClear());

it("takes what Stripe signed", async () => {
  expect(await deliver(body, sign(body))).toBe(200);
  expect(touched.mock.calls.map(([name]) => name)).toEqual(["claim", "complete"]);
});

it.each([
  ["has no signature", body, undefined],
  ["has a made-up signature", body, `t=${now()},v1=${"0".repeat(64)}`],
  ["was signed with another secret", body, sign(body, "whsec_someone_else")],
  ["was changed after it was signed", body.replace("customer.updated", "checkout.session.completed"), sign(body)],
  ["was recorded an hour ago and sent again", body, sign(body, SECRET, now() - 3600)],
  ["only has the old, weaker kind of signature", body, sign(body).replace("v1=", "v0=")],
])("refuses a notice that %s, before it touches the database", async (_what, payload, signature) => {
  expect(await deliver(payload, signature)).toBe(400);
  expect(touched).not.toHaveBeenCalled();
});
