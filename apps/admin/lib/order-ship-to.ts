/** GET /admin/orders/{id}/ship-to: read live from eBay or BASE, never stored (decisions 107 and 195). */
export interface OrderShipToData {
  address: {
    name: string | null;
    company: string | null;
    line1: string | null;
    line2: string | null;
    city: string | null;
    stateOrProvince: string | null;
    postalCode: string | null;
    countryCode: string | null;
    phone: string | null;
  } | null;
  viaEbayPartner: boolean;
  referenceId: string | null;
  cancelled: boolean;
  cancelRequested: boolean;
  unpaid: boolean;
  /** A BASE order only. */
  base?: {
    sent: boolean;
    notStarted: boolean;
    codTotalJpy: number | null;
    remark: string | null;
    deliveryDate: string | null;
    deliveryTimeZone: string | null;
    shippingMethods: string[];
    items: Array<{ title: string; variation: string | null; quantity: number; options: Array<{ name: string; value: string }> }>;
  };
}

/** A parcel inside Japan: its label is written the Japanese way. */
const isDomestic = (s: OrderShipToData) => Boolean(s.base) && (!s.address?.countryCode || s.address.countryCode === "JP");

function countryName(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** The label's lines, in the order they are written on a parcel from Japan. */
export function shipToLines(s: OrderShipToData): string[] {
  const a = s.address;
  if (!a) return [];
  if (isDomestic(s)) {
    return [a.postalCode && `〒${a.postalCode}`, [a.stateOrProvince, a.line1].filter(Boolean).join(""), a.line2, a.name && `${a.name} 様`].filter((l): l is string => Boolean(l));
  }
  const town = [a.city, [a.stateOrProvince, a.postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  // eBay: the reference goes on the label immediately above the street address.
  return [a.name, a.company, s.referenceId, a.line1, a.line2, town, a.countryCode && countryName(a.countryCode, "en").toUpperCase()].filter((l): l is string => Boolean(l));
}

export function shipToCountryJa(s: OrderShipToData): string | null {
  return s.address?.countryCode && !isDomestic(s) ? countryName(s.address.countryCode, "ja") : null;
}

/** What to know before sending; `stop` means do not send yet. */
export function shipToNotices(s: OrderShipToData): Array<{ stop: boolean; text: string }> {
  const out: Array<{ stop: boolean; text: string }> = [];
  if (s.cancelled) out.push({ stop: true, text: "この注文はキャンセルされています。発送しないでください。" });
  if (s.cancelRequested) out.push({ stop: true, text: "キャンセルの手続きが入っています。発送する前に、eBay の注文画面で確認してください。" });
  if (s.unpaid && !s.cancelled) out.push({ stop: true, text: "まだ入金されていません。入金を確認してから発送してください。" });
  if (s.base?.sent) out.push({ stop: true, text: "BASE では、もう発送済みになっています。二重に送らないでください。しばらくすると、ここも自動で「発送済み」になります。" });
  if (s.base?.notStarted) out.push({ stop: true, text: "BASE で「対応開始前」になっている注文です。BASE の管理画面で確認してから発送してください。" });
  if (s.base?.codTotalJpy != null) out.push({ stop: false, text: `代金引換の注文です。受け取る金額は ¥${s.base.codTotalJpy.toLocaleString("ja-JP")} です。` });
  if (s.address && s.viaEbayPartner) {
    out.push({
      stop: false,
      text: `これは eBay の中継先の住所です。買い手へは eBay 側が届けます。${s.referenceId ? `宛名には「${s.referenceId}」も必ず書いてください。` : ""}`,
    });
  }
  if (!s.address && s.base) out.push({ stop: false, text: "BASE から住所が届きませんでした。BASE の管理画面で確認してください。" });
  else if (!s.address) out.push({ stop: false, text: "eBay から住所が届きませんでした。eBay の注文画面で確認してください(注文から90日を過ぎると、eBay は住所を渡しません)。" });
  return out;
}

/** The buyer's delivery wishes: BASE gives the time as from and to, 0812 being the morning. */
export function deliveryWish(date: string | null, zone: string | null): string | null {
  const day = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? `${Number(date.slice(5, 7))}/${Number(date.slice(8))}` : date;
  const hours = zone && /^(\d{2})(\d{2})$/.exec(zone);
  const time = zone === "0812" ? "午前中" : hours ? `${Number(hours[1])}時〜${Number(hours[2])}時` : zone;
  return [day, time].filter(Boolean).join(" ") || null;
}
