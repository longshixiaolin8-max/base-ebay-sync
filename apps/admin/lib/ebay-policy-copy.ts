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
 * Whether the buyer is charged for shipping besides the price, which has the shipping abroad in it
 * already: then the seller gets it twice, and more is left than of a sale on BASE. Null when the
 * setting has no way of sending to go by.
 */
export function buyerShippingNote(p: FulfillmentPolicyView): { ok: boolean; text: string } | null {
  if (p.services.length === 0) return null;
  const paid = p.services.filter((s) => !s.free && !(s.cost && Number(s.cost.value) === 0));
  if (paid.length === 0) return { ok: true, text: "買い手には「送料無料」で見せます。送料は、商品の価格に入っています。" };
  const dearest = paid.reduce((a, b) => (Number(b.cost?.value ?? 0) > Number(a.cost?.value ?? 0) ? b : a));
  const what = dearest.cost ? `送料(最大 ${money(dearest.cost)})` : "eBay が計算した送料";
  return {
    ok: false,
    text: `いま選んでいる eBay の配送の設定「${p.name}」では、買い手が価格のほかに${what}も払います。価格には海外送料がもう入っているので、送料を二重に受け取ることになり、BASE より高くなります。eBay のセラーハブで「送料無料」の配送の設定を作り、それを選んでください。`,
  };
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
