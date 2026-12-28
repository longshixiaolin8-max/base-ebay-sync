/**
 * Plain Japanese lines for the seller's own eBay settings (GET /admin/ebay/policies), so a
 * seller can tell them apart by what they do, not only by the name they once gave them.
 * Only what eBay returned is shown: nothing is guessed.
 */
export interface FulfillmentPolicyView {
  id: string;
  name: string;
  handlingDays: number | null;
  services: Array<{ international: boolean; service: string; free: boolean; cost: { value: string; currency: string } | null }>;
  /** From the server (buyerShippingOf): what every buyer pays at the least, and the dearest way of sending. */
  buyerPays: { usdCents: number; dearestUsdCents: number; unknown: boolean };
}
export interface PaymentPolicyView {
  id: string;
  name: string;
  immediatePay: boolean;
}
export interface ReturnPolicyView {
  id: string;
  name: string;
  accepted: boolean;
  periodDays: number | null;
  buyerPaysReturn: boolean;
}
export interface SellerPolicies {
  fulfillment: FulfillmentPolicyView[];
  payment: PaymentPolicyView[];
  return: ReturnPolicyView[];
  selected: { fulfillmentPolicyId: string | null; paymentPolicyId: string | null; returnPolicyId: string | null };
}

function money(cost: { value: string; currency: string }): string {
  return cost.currency === "USD" ? `$${cost.value}` : `${cost.value} ${cost.currency}`.trim();
}

export function shippingLines(p: FulfillmentPolicyView): string[] {
  const lines: string[] = [];
  if (p.handlingDays !== null) lines.push(`入金から発送まで ${p.handlingDays}日以内`);
  for (const s of p.services) {
    const price = s.free ? "送料無料" : s.cost ? `送料 ${money(s.cost)}` : "送料は eBay の設定どおり";
    lines.push(`${s.international ? "海外向け" : "国内向け"}: ${s.service || "配送方法"}(${price})`);
  }
  if (p.services.length === 0) lines.push("配送方法の登録なし");
  return lines;
}

/**
 * What the seller's own shipping setting does to the price: the price follows it, so any of them
 * will do. `ok: false` only where the seller has something to decide. Null when the setting has no
 * way of sending to go by.
 */
export function buyerShippingNote(p: FulfillmentPolicyView): { ok: boolean; text: string } | null {
  if (p.services.length === 0) return null;
  const { usdCents, dearestUsdCents, unknown } = p.buyerPays;
  if (usdCents > 0) {
    const amount = money({ value: (usdCents / 100).toFixed(2), currency: "USD" });
    return { ok: true, text: `買い手は、価格のほかに送料 ${amount} を払います。その分を商品の価格から引いて計算するので、送料を二重に受け取ることはありません。` };
  }
  if (p.services.some((s) => s.free) || !unknown) {
    return dearestUsdCents > 0 || unknown
      ? { ok: true, text: "送料無料の送り方があるので、送料は商品の価格に入れたままにします。ほかの送り方を選んだ買い手は、その送料も払います。" }
      : { ok: true, text: "買い手には「送料無料」で見せます。送料は、商品の価格に入っています。" };
  }
  return {
    ok: false,
    text: "この設定では、買い手が払う送料が、売れるまで分かりません。商品の価格から前もって引けないので、海外送料を価格に入れると、二重に受け取ることになります。買い手が払う送料で足りるときは、「自動出品の設定」の海外送料を 0 にしてください。",
  };
}

/** A way of sending that starts inside the United States: from Japan there is no such service. */
export function sentFromUsNote(p: FulfillmentPolicyView): string | null {
  if (!p.services.some((s) => s.service.toUpperCase().startsWith("USPS"))) return null;
  return `「${p.name}」には、アメリカの中から送る郵便(USPS)が入っています。日本から送るときは、eBay の設定で、日本からの送り方に変えてください。`;
}

export function returnLine(p: ReturnPolicyView): string {
  if (!p.accepted) return "返品は受け付けない";
  const days = p.periodDays !== null ? `${p.periodDays}日以内` : "期間は eBay の設定どおり";
  return `返品を受け付ける(${days}、返送料は${p.buyerPaysReturn ? "買い手" : "お店"}が負担)`;
}

export function paymentLine(p: PaymentPolicyView): string {
  return p.immediatePay ? "落札後すぐの支払いが必要" : "支払いのタイミングは eBay の標準";
}

/** The choice to show first: what is saved, else the only one there is. */
export function initialChoice(list: Array<{ id: string }>, saved: string | null): string {
  if (saved && list.some((x) => x.id === saved)) return saved;
  return list.length === 1 ? list[0]!.id : "";
}

/** Which kinds the seller still has to create on eBay first. */
export function missingKinds(p: Pick<SellerPolicies, "fulfillment" | "payment" | "return">): string[] {
  const out: string[] = [];
  if (p.fulfillment.length === 0) out.push("送料(配送)");
  if (p.payment.length === 0) out.push("支払い");
  if (p.return.length === 0) out.push("返品");
  return out;
}
