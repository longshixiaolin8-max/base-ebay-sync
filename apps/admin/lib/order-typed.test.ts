import { describe, expect, it } from "vitest";
import { orderCosts } from "./order-extra";
import { extraFor, holdsTyped, NOTHING_TYPED, typedNow } from "./order-typed";

const all = { ...NOTHING_TYPED.extra, shippingCostJpy: "1200", returnAmountUsdCents: "95", adSpendUsdCents: "2", trackingNumber: "EN123456789JP", shippingCarrierCode: "JAPAN_POST" };

describe("what goes with a status change", () => {
  it("leaves out what only another button has a box for", () => {
    for (const next of ["DELIVERED", "CANCELLED", "PAID", "ALLOCATED", "RETURN_REQUESTED"] as const) {
      expect(extraFor(next, all), next).toMatchObject({ returnAmountUsdCents: "", trackingNumber: "", shippingCarrierCode: "", shippingCostJpy: "1200", adSpendUsdCents: "2" });
    }
    expect(extraFor("SHIPPED", all)).toEqual({ ...all, returnAmountUsdCents: "" });
    expect(extraFor("RETURNED", all)).toMatchObject({ returnAmountUsdCents: "95", trackingNumber: "" });
    expect(extraFor("REFUNDED", all).returnAmountUsdCents).toBe("95");
  });

  it("does not stop over an unreadable amount that is off the screen", () => {
    const typed = { ...all, returnAmountUsdCents: "約95" };
    expect(orderCosts(extraFor("DELIVERED", typed))).toEqual({ ok: true, costs: { shippingCostJpy: 1200, adSpendUsdCents: 200 } });
    expect(orderCosts(extraFor("RETURNED", typed)).ok).toBe(false);
  });
});

it("asks before leaving only when something on the screen would have to be typed again", () => {
  const typed = (over: Partial<typeof all>, nextStatus: "SHIPPED" | "DELIVERED" | null = "SHIPPED") => holdsTyped({ ...NOTHING_TYPED, nextStatus, extra: { ...NOTHING_TYPED.extra, ...over } });
  expect(holdsTyped(NOTHING_TYPED)).toBe(false);
  expect(holdsTyped({ ...NOTHING_TYPED, nextStatus: "SHIPPED", ddpConfirmed: true })).toBe(false);
  expect(typed({ trackingNumber: " " })).toBe(false);
  expect(typed({ trackingNumber: "E" })).toBe(true);
  expect(typed({ trackingNumber: "E" }, null)).toBe(false);
  expect(typed({ returnAmountUsdCents: "95" }, "DELIVERED")).toBe(false);
  expect(holdsTyped({ ...NOTHING_TYPED, cost: "" })).toBe(true); // a saved cost cleared
  expect(holdsTyped({ ...NOTHING_TYPED, resend: { trackingNumber: "", carrier: "JAPAN_POST" } })).toBe(true);
});

describe("an order that moved on after something was typed", () => {
  const order = { channel: "ebay", status: "ORDER_RECEIVED", ebayTrackingSyncedAt: null, externalOrderId: "12-34567-00001", trackingNumber: null } as unknown as Parameters<typeof typedNow>[0];
  const typed = { ...NOTHING_TYPED, nextStatus: "SHIPPED" as const, extra: all };

  it("keeps it while the button is there", () => {
    expect(typedNow(order, typed)).toEqual(typed);
  });

  it("waits for nothing once the site sent it, or it was cancelled", () => {
    for (const status of ["SHIPPED", "CANCELLED"] as const) expect(holdsTyped(typedNow({ ...order, status }, typed)), status).toBe(false);
    const boxes = { ...NOTHING_TYPED, cost: "500", resend: { trackingNumber: "E", carrier: "" } };
    expect(typedNow({ ...order, status: "CANCELLED" }, boxes)).toMatchObject({ cost: null, resend: null });
    expect(typedNow({ ...order, status: "SHIPPED" }, boxes)).toMatchObject({ cost: "500", resend: { trackingNumber: "E" } });
  });
});
