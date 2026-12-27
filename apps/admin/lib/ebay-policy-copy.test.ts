import { describe, expect, it } from "vitest";
import { buyerShippingNote, initialChoice, missingKinds, paymentLine, returnLine, shippingLines } from "./ebay-policy-copy";

describe("eBay settings in plain words", () => {
  it("describes shipping by days and each way of sending", () => {
    expect(
      shippingLines({
        id: "f",
        name: "EMS",
        handlingDays: 3,
        services: [
          { international: true, service: "JP_EMS", free: false, cost: { value: "25.00", currency: "USD" } },
          { international: false, service: "JP_Post", free: true, cost: null },
        ],
      }),
    ).toEqual(["入金から発送まで 3日以内", "海外向け: JP_EMS(送料 $25.00)", "国内向け: JP_Post(送料無料)"]);
    expect(shippingLines({ id: "f", name: "x", handlingDays: null, services: [] })).toEqual(["配送方法の登録なし"]);
  });

  it("says when the buyer pays shipping on top of a price that has it in already", () => {
    const service = (over: object) => ({ international: true, service: "JP_EMS", free: false, cost: null, ...over });
    const note = (...services: ReturnType<typeof service>[]) => buyerShippingNote({ id: "f", name: "x", handlingDays: 3, services });
    const usd = (value: string) => ({ cost: { value, currency: "USD" } });
    expect(note(service({ free: true }), service({ international: false, ...usd("0.0") }))).toEqual({ ok: true, text: expect.stringContaining("送料無料") });
    // One paid way of sending among free ones is still paid by someone; the dearest is named.
    expect(note(service({ free: true }), service(usd("9.50")), service(usd("25.00")))).toEqual({ ok: false, text: expect.stringMatching(/\$25\.00.*二重/) });
    expect(note(service({}))).toEqual({ ok: false, text: expect.stringContaining("eBay が計算した送料") });
    expect(note()).toBeNull(); // nothing to go by
  });

  it("describes returns and payment", () => {
    expect(returnLine({ id: "r", name: "x", accepted: true, periodDays: 30, buyerPaysReturn: true })).toBe(
      "返品を受け付ける(30日以内、返送料は買い手が負担)",
    );
    expect(returnLine({ id: "r", name: "x", accepted: false, periodDays: null, buyerPaysReturn: false })).toBe("返品は受け付けない");
    expect(paymentLine({ id: "p", name: "x", immediatePay: true })).toBe("落札後すぐの支払いが必要");
  });

  it("starts on the saved choice, else the only one, else nothing", () => {
    expect(initialChoice([{ id: "a" }, { id: "b" }], "b")).toBe("b");
    expect(initialChoice([{ id: "a" }, { id: "b" }], "gone")).toBe("");
    expect(initialChoice([{ id: "a" }], null)).toBe("a");
  });

  it("names the kinds the seller still has to create on eBay", () => {
    expect(missingKinds({ fulfillment: [], payment: [{ id: "p", name: "", immediatePay: false }], return: [] })).toEqual(["送料(配送)", "返品"]);
  });
});
