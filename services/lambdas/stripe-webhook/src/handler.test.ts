import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const markTenantActiveMock = vi.fn().mockResolvedValue(true);
const markTenantPastDueMock = vi.fn().mockResolvedValue(true);
const markTenantCanceledWithGraceMock = vi.fn().mockResolvedValue({ applied: true, gracePeriodEndsAt: new Date("2026-01-31T20:00:00Z") }); // 5:00 on 2/1 in Japan
const findTenantByStripeCustomerIdMock = vi.fn();
const claimWebhookEventMock = vi.fn();
const completeWebhookEventMock = vi.fn().mockResolvedValue(undefined);
const failWebhookEventMock = vi.fn().mockResolvedValue(undefined);
const getTenantContactMock = vi.fn();
vi.mock("@ai-ec/db", () => ({
  markTenantActive: (...args: unknown[]) => markTenantActiveMock(...args),
  markTenantPastDue: (...args: unknown[]) => markTenantPastDueMock(...args),
  markTenantCanceledWithGrace: (...args: unknown[]) => markTenantCanceledWithGraceMock(...args),
  findTenantByStripeCustomerId: (...args: unknown[]) => findTenantByStripeCustomerIdMock(...args),
  claimWebhookEvent: (...args: unknown[]) => claimWebhookEventMock(...args),
  completeWebhookEvent: (...args: unknown[]) => completeWebhookEventMock(...args),
  failWebhookEvent: (...args: unknown[]) => failWebhookEventMock(...args),
  getTenantContact: (...args: unknown[]) => getTenantContactMock(...args),
}));

const getAppCredentialsMock = vi.fn().mockResolvedValue({
  secretKey: "sk_test",
  publishableKey: "pk_test",
  priceId: "price_1",
  webhookSigningSecret: "whsec_1",
});
/** transaction(fn) just calls fn with this same fake db -- these tests only care about call
 *  sequencing/arguments, not real Postgres atomicity, matching this codebase's other
 *  db.transaction()-using handler tests (e.g. inventory-sync-worker's). */
const fakeDb = { transaction: async (fn: (tx: unknown) => unknown) => fn(fakeDb) };
const getDbMock = vi.fn(() => fakeDb);
const constructEventMock = vi.fn();
// Default: no price data, matching every pre-existing test's expectation that
// markTenantActive is called with no `plan` key at all (resolvePlanFromPriceId is never
// reached when there's no price to resolve). Tests specifically covering plan resolution
// override this per-test.
const subscriptionsRetrieveMock = vi.fn().mockResolvedValue({ items: { data: [] } });
const createStripeClientMock = vi.fn(() => ({
  webhooks: { constructEvent: constructEventMock },
  subscriptions: { retrieve: subscriptionsRetrieveMock },
}));
const sendEmailMock = vi.fn().mockResolvedValue(undefined);
const resolvePlanFromPriceIdMock = vi.fn().mockReturnValue("standard");
vi.mock("@ai-ec/lambda-shared", () => ({
  getAppCredentials: () => getAppCredentialsMock(),
  getDb: () => getDbMock(),
  createStripeClient: () => createStripeClientMock(),
  requireCloudFrontOrigin: () => null,
  emitSecurityDenialMetric: vi.fn(),
  sendEmail: (...args: unknown[]) => sendEmailMock(...args),
  resolvePlanFromPriceId: (...args: unknown[]) => resolvePlanFromPriceIdMock(...args),
}));

const { handler } = await import("./handler.js");

function makeEvent(body: string, signature: string | undefined) {
  return {
    body,
    isBase64Encoded: false,
    headers: signature ? { "stripe-signature": signature } : {},
  } as never;
}

async function callHandler(body: string, signature: string | undefined) {
  return (await handler(makeEvent(body, signature))) as { statusCode: number; body?: string };
}

const EVENT_CREATED_UNIX = 1780000000; // arbitrary fixed unix-seconds timestamp used across events below
const EVENT_CREATED_DATE = new Date(EVENT_CREATED_UNIX * 1000);

describe("POST /webhooks/stripe", () => {
  beforeEach(() => {
    markTenantActiveMock.mockClear();
    markTenantPastDueMock.mockClear();
    markTenantCanceledWithGraceMock.mockClear();
    findTenantByStripeCustomerIdMock.mockReset();
    constructEventMock.mockReset();
    claimWebhookEventMock.mockReset();
    claimWebhookEventMock.mockResolvedValue({ claimed: true });
    completeWebhookEventMock.mockClear();
    failWebhookEventMock.mockClear();
    getTenantContactMock.mockReset();
    getTenantContactMock.mockResolvedValue({
      name: "Demo Store",
      contactEmail: "owner@example.com",
      notificationPreferences: { inventoryDiffAlert: true, aiDraftCompleted: true, billingNotice: true, oauthExpiryNotice: true, importantNotice: true },
    });
    sendEmailMock.mockReset().mockResolvedValue(undefined);
    subscriptionsRetrieveMock.mockReset().mockResolvedValue({ items: { data: [] } });
    resolvePlanFromPriceIdMock.mockReset().mockReturnValue("standard");
  });

  it("rejects a delivery with no Stripe-Signature header", async () => {
    const res = await callHandler("{}", undefined);
    expect(res.statusCode).toBe(400);
    expect(constructEventMock).not.toHaveBeenCalled();
    expect(claimWebhookEventMock).not.toHaveBeenCalled();
  });

  it("rejects a delivery whose signature fails verification, without ever claiming it", async () => {
    constructEventMock.mockImplementation(() => {
      throw new Error("bad signature");
    });
    const res = await callHandler("{}", "sig_valid");
    expect(res.statusCode).toBe(400);
    expect(claimWebhookEventMock).not.toHaveBeenCalled();
    expect(markTenantActiveMock).not.toHaveBeenCalled();
  });

  it("skips processing (but still returns 200) a redelivery of an already-completed event -- a true duplicate", async () => {
    claimWebhookEventMock.mockResolvedValue({ claimed: false, status: "completed" });
    constructEventMock.mockReturnValue({
      id: "evt_1",
      created: EVENT_CREATED_UNIX,
      type: "checkout.session.completed",
      data: { object: { metadata: { tenantId: "tenant-new" }, customer: "cus_1", subscription: "sub_1" } },
    });

    const res = await callHandler("{}", "sig_valid");

    expect(claimWebhookEventMock).toHaveBeenCalledWith(expect.anything(), "stripe", "evt_1");
    expect(markTenantActiveMock).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body!)).toEqual({ received: true, duplicate: true });
  });

  it("returns a non-2xx (not a false duplicate ack) when another invocation's claim is still within its staleness window", async () => {
    claimWebhookEventMock.mockResolvedValue({ claimed: false, status: "processing" });
    constructEventMock.mockReturnValue({ id: "evt_1", created: EVENT_CREATED_UNIX, type: "checkout.session.completed", data: { object: {} } });

    const res = await callHandler("{}", "sig_valid");

    expect(res.statusCode).toBe(409);
    expect(markTenantActiveMock).not.toHaveBeenCalled();
    expect(completeWebhookEventMock).not.toHaveBeenCalled();
  });

  it("activates the tenant named in the checkout session's own metadata, then marks the event completed", async () => {
    constructEventMock.mockReturnValue({
      id: "evt_1",
      created: EVENT_CREATED_UNIX,
      type: "checkout.session.completed",
      data: { object: { metadata: { tenantId: "tenant-new" }, customer: "cus_1", subscription: "sub_1" } },
    });

    const res = await callHandler("{}", "sig_valid");

    expect(markTenantActiveMock).toHaveBeenCalledWith(
      expect.anything(),
      "tenant-new",
      { stripeCustomerId: "cus_1", stripeSubscriptionId: "sub_1" },
      EVENT_CREATED_DATE,
    );
    expect(completeWebhookEventMock).toHaveBeenCalledWith(expect.anything(), "stripe", "evt_1");
    expect(failWebhookEventMock).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
  });

  it("resolves and persists the plan from the subscription's actual Stripe Price id on checkout.session.completed", async () => {
    constructEventMock.mockReturnValue({
      id: "evt_1",
      created: EVENT_CREATED_UNIX,
      type: "checkout.session.completed",
      data: { object: { metadata: { tenantId: "tenant-new" }, customer: "cus_1", subscription: "sub_1" } },
    });
    subscriptionsRetrieveMock.mockResolvedValue({ items: { data: [{ price: { id: "price_pro" } }] } });
    resolvePlanFromPriceIdMock.mockReturnValue("pro");

    await callHandler("{}", "sig_valid");

    expect(subscriptionsRetrieveMock).toHaveBeenCalledWith("sub_1");
    expect(resolvePlanFromPriceIdMock).toHaveBeenCalledWith(expect.anything(), "price_pro");
    expect(markTenantActiveMock).toHaveBeenCalledWith(
      expect.anything(),
      "tenant-new",
      { stripeCustomerId: "cus_1", stripeSubscriptionId: "sub_1", plan: "pro" },
      EVENT_CREATED_DATE,
    );
  });

  it("resolves and persists the plan from the event's own subscription price on customer.subscription.updated, with no extra retrieve call", async () => {
    findTenantByStripeCustomerIdMock.mockResolvedValue({ id: "tenant-a" });
    constructEventMock.mockReturnValue({
      id: "evt_1",
      created: EVENT_CREATED_UNIX,
      type: "customer.subscription.updated",
      data: { object: { customer: "cus_1", id: "sub_1", status: "active", items: { data: [{ price: { id: "price_starter" } }] } } },
    });
    resolvePlanFromPriceIdMock.mockReturnValue("starter");

    await callHandler("{}", "sig_valid");

    expect(subscriptionsRetrieveMock).not.toHaveBeenCalled();
    expect(resolvePlanFromPriceIdMock).toHaveBeenCalledWith(expect.anything(), "price_starter");
    expect(markTenantActiveMock).toHaveBeenCalledWith(
      expect.anything(),
      "tenant-a",
      { stripeCustomerId: "cus_1", stripeSubscriptionId: "sub_1", plan: "starter" },
      EVENT_CREATED_DATE,
    );
  });

  it("does nothing (but still marks completed and returns 200) when checkout.session.completed is missing tenant metadata", async () => {
    constructEventMock.mockReturnValue({
      id: "evt_1",
      created: EVENT_CREATED_UNIX,
      type: "checkout.session.completed",
      data: { object: { metadata: {}, customer: "cus_1", subscription: "sub_1" } },
    });

    const res = await callHandler("{}", "sig_valid");

    expect(markTenantActiveMock).not.toHaveBeenCalled();
    expect(completeWebhookEventMock).toHaveBeenCalledWith(expect.anything(), "stripe", "evt_1");
    expect(res.statusCode).toBe(200);
  });

  it("reactivates the tenant on customer.subscription.updated with an active status", async () => {
    findTenantByStripeCustomerIdMock.mockResolvedValue({ id: "tenant-a" });
    constructEventMock.mockReturnValue({
      id: "evt_1",
      created: EVENT_CREATED_UNIX,
      type: "customer.subscription.updated",
      data: { object: { customer: "cus_1", id: "sub_1", status: "active" } },
    });

    await callHandler("{}", "sig_valid");

    expect(markTenantActiveMock).toHaveBeenCalledWith(
      expect.anything(),
      "tenant-a",
      { stripeCustomerId: "cus_1", stripeSubscriptionId: "sub_1" },
      EVENT_CREATED_DATE,
    );
  });

  it("marks the tenant past_due on customer.subscription.updated with a past_due status", async () => {
    findTenantByStripeCustomerIdMock.mockResolvedValue({ id: "tenant-a" });
    constructEventMock.mockReturnValue({
      id: "evt_1",
      created: EVENT_CREATED_UNIX,
      type: "customer.subscription.updated",
      data: { object: { customer: "cus_1", id: "sub_1", status: "past_due" } },
    });

    await callHandler("{}", "sig_valid");

    expect(markTenantPastDueMock).toHaveBeenCalledWith(expect.anything(), "tenant-a", EVENT_CREATED_DATE);
  });

  it("marks the tenant canceled_grace on customer.subscription.updated with a canceled status", async () => {
    findTenantByStripeCustomerIdMock.mockResolvedValue({ id: "tenant-a" });
    constructEventMock.mockReturnValue({
      id: "evt_1",
      created: EVENT_CREATED_UNIX,
      type: "customer.subscription.updated",
      data: { object: { customer: "cus_1", id: "sub_1", status: "canceled" } },
    });

    await callHandler("{}", "sig_valid");

    expect(markTenantCanceledWithGraceMock).toHaveBeenCalledWith(expect.anything(), "tenant-a", EVENT_CREATED_DATE);
  });

  it("marks the tenant canceled_grace on customer.subscription.deleted", async () => {
    findTenantByStripeCustomerIdMock.mockResolvedValue({ id: "tenant-a" });
    constructEventMock.mockReturnValue({
      id: "evt_1",
      created: EVENT_CREATED_UNIX,
      type: "customer.subscription.deleted",
      data: { object: { customer: "cus_1" } },
    });

    await callHandler("{}", "sig_valid");

    expect(markTenantCanceledWithGraceMock).toHaveBeenCalledWith(expect.anything(), "tenant-a", EVENT_CREATED_DATE);
  });

  it("marks the tenant past_due on invoice.payment_failed", async () => {
    findTenantByStripeCustomerIdMock.mockResolvedValue({ id: "tenant-a" });
    constructEventMock.mockReturnValue({
      id: "evt_1",
      created: EVENT_CREATED_UNIX,
      type: "invoice.payment_failed",
      data: { object: { customer: "cus_1" } },
    });

    await callHandler("{}", "sig_valid");

    expect(markTenantPastDueMock).toHaveBeenCalledWith(expect.anything(), "tenant-a", EVENT_CREATED_DATE);
  });

  it("does nothing when no tenant matches the Stripe customer id", async () => {
    findTenantByStripeCustomerIdMock.mockResolvedValue(undefined);
    constructEventMock.mockReturnValue({
      id: "evt_1",
      created: EVENT_CREATED_UNIX,
      type: "customer.subscription.deleted",
      data: { object: { customer: "cus_unknown" } },
    });

    const res = await callHandler("{}", "sig_valid");

    expect(markTenantCanceledWithGraceMock).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
  });

  it("ignores an event type it doesn't handle, still marking it completed and returning 200", async () => {
    constructEventMock.mockReturnValue({ id: "evt_1", created: EVENT_CREATED_UNIX, type: "customer.created", data: { object: {} } });

    const res = await callHandler("{}", "sig_valid");

    expect(res.statusCode).toBe(200);
    expect(completeWebhookEventMock).toHaveBeenCalledWith(expect.anything(), "stripe", "evt_1");
    expect(markTenantActiveMock).not.toHaveBeenCalled();
    expect(markTenantPastDueMock).not.toHaveBeenCalled();
    expect(markTenantCanceledWithGraceMock).not.toHaveBeenCalled();
  });

  it("marks the event failed and returns a non-2xx (for Stripe to retry) when the billing mutation itself throws", async () => {
    // This is the exact bug this round fixes: previously, a claim succeeding followed by a
    // mutation failure left the row permanently claimed, and Stripe's retry of the same
    // event would be met with an immediate false "duplicate" ack that never actually
    // applied the tenant status change.
    markTenantActiveMock.mockRejectedValueOnce(new Error("connection reset"));
    constructEventMock.mockReturnValue({
      id: "evt_1",
      created: EVENT_CREATED_UNIX,
      type: "checkout.session.completed",
      data: { object: { metadata: { tenantId: "tenant-new" }, customer: "cus_1", subscription: "sub_1" } },
    });

    const res = await callHandler("{}", "sig_valid");

    expect(res.statusCode).toBe(500);
    expect(failWebhookEventMock).toHaveBeenCalledWith(expect.anything(), "stripe", "evt_1", "connection reset");
    expect(completeWebhookEventMock).not.toHaveBeenCalled();
  });

  it("reprocesses successfully on a later retry after claimWebhookEvent reclaims a failed/expired delivery", async () => {
    // Simulates the retry that follows the previous test: this time claimWebhookEvent
    // reports a fresh claim (its own reclaim logic, exercised separately in
    // webhook-events.test.ts, already having decided this is retryable), and the mutation
    // succeeds this time.
    claimWebhookEventMock.mockResolvedValue({ claimed: true });
    constructEventMock.mockReturnValue({
      id: "evt_1",
      created: EVENT_CREATED_UNIX,
      type: "checkout.session.completed",
      data: { object: { metadata: { tenantId: "tenant-new" }, customer: "cus_1", subscription: "sub_1" } },
    });

    const res = await callHandler("{}", "sig_valid");

    expect(res.statusCode).toBe(200);
    expect(markTenantActiveMock).toHaveBeenCalledTimes(1);
    expect(completeWebhookEventMock).toHaveBeenCalledWith(expect.anything(), "stripe", "evt_1");
  });

  it("still honors the out-of-order guard: an update that markTenantActive itself declines to apply is not treated as a failure", async () => {
    // markTenant* returning false (its own isStale guard) is a normal, successful outcome --
    // the event was still fully "processed" (a deliberate no-op), not a mutation failure.
    markTenantActiveMock.mockResolvedValueOnce(false);
    constructEventMock.mockReturnValue({
      id: "evt_1",
      created: EVENT_CREATED_UNIX,
      type: "checkout.session.completed",
      data: { object: { metadata: { tenantId: "tenant-new" }, customer: "cus_1", subscription: "sub_1" } },
    });

    const res = await callHandler("{}", "sig_valid");

    expect(res.statusCode).toBe(200);
    expect(completeWebhookEventMock).toHaveBeenCalledWith(expect.anything(), "stripe", "evt_1");
    expect(failWebhookEventMock).not.toHaveBeenCalled();
  });

  describe("a shop with two subscriptions", () => {
    const own = { id: "tenant-a", status: "active", stripeSubscriptionId: "sub_own" };
    const deliver = async (type: string, object: unknown) => {
      constructEventMock.mockReturnValue({ id: "evt_1", created: EVENT_CREATED_UNIX, type, data: { object } });
      return callHandler("{}", "sig_valid");
    };
    beforeEach(() => vi.stubEnv("OPERATOR_EMAIL", "operator@example.com"));
    afterEach(() => vi.unstubAllEnvs());

    it("keeps running when the other one ends or its payment fails", async () => {
      findTenantByStripeCustomerIdMock.mockResolvedValue(own);
      await deliver("customer.subscription.deleted", { id: "sub_other", customer: "cus_1" });
      await deliver("customer.subscription.updated", { id: "sub_other", customer: "cus_1", status: "past_due" });
      await deliver("invoice.payment_failed", { customer: "cus_1", parent: { subscription_details: { subscription: "sub_other" } } });
      expect(markTenantCanceledWithGraceMock).not.toHaveBeenCalled();
      expect(markTenantPastDueMock).not.toHaveBeenCalled();
      expect(sendEmailMock).not.toHaveBeenCalled();
    });

    it("still stops when its own one ends or fails", async () => {
      findTenantByStripeCustomerIdMock.mockResolvedValue(own);
      await deliver("customer.subscription.deleted", { id: "sub_own", customer: "cus_1" });
      await deliver("invoice.payment_failed", { customer: "cus_1", parent: { subscription_details: { subscription: "sub_own" } } });
      expect(markTenantCanceledWithGraceMock).toHaveBeenCalledTimes(1);
      expect(markTenantPastDueMock).toHaveBeenCalledTimes(1);
    });

    it("tells the operator, not the shop, when a second one is paid, and stays on the first", async () => {
      findTenantByStripeCustomerIdMock.mockResolvedValue(own);
      const res = await deliver("checkout.session.completed", { metadata: { tenantId: "tenant-a" }, customer: "cus_1", subscription: "sub_other" });
      expect(res.statusCode).toBe(200);
      expect(markTenantActiveMock).not.toHaveBeenCalled();
      expect(sendEmailMock).toHaveBeenCalledTimes(1);
      expect(sendEmailMock.mock.calls[0]![0]).toMatchObject({ to: "operator@example.com", bodyText: expect.stringContaining("sub_other") });
    });

    it("takes the new one of a shop that cancelled and came back", async () => {
      findTenantByStripeCustomerIdMock.mockResolvedValue({ ...own, status: "canceled_grace" });
      await deliver("checkout.session.completed", { metadata: { tenantId: "tenant-a" }, customer: "cus_1", subscription: "sub_new" });
      expect(markTenantActiveMock).toHaveBeenCalledWith(expect.anything(), "tenant-a", expect.objectContaining({ stripeSubscriptionId: "sub_new" }), EVENT_CREATED_DATE);
      expect(sendEmailMock).not.toHaveBeenCalled();
    });

    it("tells the operator of a chargeback with the day to answer by, and changes nothing for the shop", async () => {
      const due_by = Date.UTC(2027, 0, 10, 20) / 1000; // 5:00 on 1/11 in Japan
      const res = await deliver("charge.dispute.created", { id: "dp_1", amount: 2980, currency: "jpy", reason: "fraudulent", evidence_details: { due_by } });
      expect(res.statusCode).toBe(200);
      const mail = sendEmailMock.mock.calls[0]![0] as { to: string; bodyText: string };
      expect(mail.to).toBe("operator@example.com");
      expect(mail.bodyText).toContain("2,980 JPY");
      expect(mail.bodyText).toContain("2027/1/11");
      expect(markTenantPastDueMock).not.toHaveBeenCalled();
    });

    it("answers Stripe with success even when the operator's mail fails", async () => {
      sendEmailMock.mockRejectedValue(new Error("mail down"));
      const res = await deliver("charge.dispute.created", { id: "dp_1", amount: 1, currency: "jpy", reason: "general" });
      expect(res.statusCode).toBe(200);
      expect(failWebhookEventMock).not.toHaveBeenCalled();
    });
  });

  describe("billing notice emails", () => {
    it("sends a past_due email once the mutation actually applies (invoice.payment_failed)", async () => {
      findTenantByStripeCustomerIdMock.mockResolvedValue({ id: "tenant-a" });
      constructEventMock.mockReturnValue({
        id: "evt_1",
        created: EVENT_CREATED_UNIX,
        type: "invoice.payment_failed",
        data: { object: { customer: "cus_1" } },
      });

      const res = await callHandler("{}", "sig_valid");

      expect(res.statusCode).toBe(200);
      expect(getTenantContactMock).toHaveBeenCalledWith(expect.anything(), "tenant-a");
      expect(sendEmailMock).toHaveBeenCalledTimes(1);
      const call = sendEmailMock.mock.calls[0]![0] as { to: string; subject: string; bodyText: string };
      expect(call.to).toBe("owner@example.com");
      expect(call.subject).toContain("お支払い");
    });

    it("sends a canceled_grace email mentioning the grace period end (customer.subscription.deleted)", async () => {
      findTenantByStripeCustomerIdMock.mockResolvedValue({ id: "tenant-a" });
      constructEventMock.mockReturnValue({
        id: "evt_1",
        created: EVENT_CREATED_UNIX,
        type: "customer.subscription.deleted",
        data: { object: { customer: "cus_1" } },
      });

      const res = await callHandler("{}", "sig_valid");

      expect(res.statusCode).toBe(200);
      expect(sendEmailMock).toHaveBeenCalledTimes(1);
      const call = sendEmailMock.mock.calls[0]![0] as { to: string; subject: string; bodyText: string };
      expect(call.subject).toContain("解約");
      expect(call.bodyText).toContain("2026/2/1");
      expect(call.bodyText).toContain("BASE のお店と商品はそのまま");
    });

    it("does not send an email when the tenant has billingNotice notifications turned off", async () => {
      getTenantContactMock.mockResolvedValue({
        name: "Demo Store",
        contactEmail: "owner@example.com",
        notificationPreferences: { inventoryDiffAlert: true, aiDraftCompleted: true, billingNotice: false, oauthExpiryNotice: true, importantNotice: true },
      });
      findTenantByStripeCustomerIdMock.mockResolvedValue({ id: "tenant-a" });
      constructEventMock.mockReturnValue({
        id: "evt_1",
        created: EVENT_CREATED_UNIX,
        type: "invoice.payment_failed",
        data: { object: { customer: "cus_1" } },
      });

      const res = await callHandler("{}", "sig_valid");

      expect(res.statusCode).toBe(200);
      expect(sendEmailMock).not.toHaveBeenCalled();
    });

    it("does not send an email when the tenant has no contactEmail on file", async () => {
      getTenantContactMock.mockResolvedValue({
        name: "Demo Store",
        contactEmail: null,
        notificationPreferences: { inventoryDiffAlert: true, aiDraftCompleted: true, billingNotice: true, oauthExpiryNotice: true, importantNotice: true },
      });
      findTenantByStripeCustomerIdMock.mockResolvedValue({ id: "tenant-a" });
      constructEventMock.mockReturnValue({
        id: "evt_1",
        created: EVENT_CREATED_UNIX,
        type: "invoice.payment_failed",
        data: { object: { customer: "cus_1" } },
      });

      const res = await callHandler("{}", "sig_valid");

      expect(res.statusCode).toBe(200);
      expect(sendEmailMock).not.toHaveBeenCalled();
    });

    it("does not send an email when the out-of-order guard declines to apply the mutation (stale event)", async () => {
      markTenantPastDueMock.mockResolvedValueOnce(false);
      findTenantByStripeCustomerIdMock.mockResolvedValue({ id: "tenant-a" });
      constructEventMock.mockReturnValue({
        id: "evt_1",
        created: EVENT_CREATED_UNIX,
        type: "invoice.payment_failed",
        data: { object: { customer: "cus_1" } },
      });

      const res = await callHandler("{}", "sig_valid");

      expect(res.statusCode).toBe(200);
      expect(sendEmailMock).not.toHaveBeenCalled();
    });

    it("never sends a billing notice for markTenantActive transitions (reactivation is out of this round's scope)", async () => {
      constructEventMock.mockReturnValue({
        id: "evt_1",
        created: EVENT_CREATED_UNIX,
        type: "checkout.session.completed",
        data: { object: { metadata: { tenantId: "tenant-new" }, customer: "cus_1", subscription: "sub_1" } },
      });

      const res = await callHandler("{}", "sig_valid");

      expect(res.statusCode).toBe(200);
      expect(sendEmailMock).not.toHaveBeenCalled();
    });

    it("still returns 200 (the billing mutation already committed) when sending the email itself throws", async () => {
      sendEmailMock.mockRejectedValueOnce(new Error("SES_FROM_EMAIL is not configured"));
      findTenantByStripeCustomerIdMock.mockResolvedValue({ id: "tenant-a" });
      constructEventMock.mockReturnValue({
        id: "evt_1",
        created: EVENT_CREATED_UNIX,
        type: "invoice.payment_failed",
        data: { object: { customer: "cus_1" } },
      });

      const res = await callHandler("{}", "sig_valid");

      expect(res.statusCode).toBe(200);
      expect(completeWebhookEventMock).toHaveBeenCalledWith(expect.anything(), "stripe", "evt_1");
    });
  });
});
