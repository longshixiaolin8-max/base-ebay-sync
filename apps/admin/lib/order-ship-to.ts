/** GET /admin/orders/{id}/ship-to: read live from eBay, never stored (decision 107). */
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
}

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
  const town = [a.city, [a.stateOrProvince, a.postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  // eBay: the reference goes on the label immediately above the street address.
  return [a.name, a.company, s.referenceId, a.line1, a.line2, town, a.countryCode && countryName(a.countryCode, "en").toUpperCase()].filter((l): l is string => Boolean(l));
}

export function shipToCountryJa(s: OrderShipToData): string | null {
  return s.address?.countryCode ? countryName(s.address.countryCode, "ja") : null;
}

/** What to know before sending; `stop` means do not send yet. */
export function shipToNotices(s: OrderShipToData): Array<{ stop: boolean; text: string }> {
  const out: Array<{ stop: boolean; text: string }> = [];
  if (s.cancelled) out.push({ stop: true, text: "この注文はキャンセルされています。発送しないでください。" });
  if (s.cancelRequested) out.push({ stop: true, text: "キャンセルの手続きが入っています。発送する前に、eBay の注文画面で確認してください。" });
  if (s.unpaid && !s.cancelled) out.push({ stop: true, text: "まだ入金されていません。入金を確認してから発送してください。" });
  if (s.address && s.viaEbayPartner) {
    out.push({
      stop: false,
      text: `これは eBay の中継先の住所です。買い手へは eBay 側が届けます。${s.referenceId ? `宛名には「${s.referenceId}」も必ず書いてください。` : ""}`,
    });
  }
  if (!s.address) out.push({ stop: false, text: "eBay から住所が届きませんでした。eBay の注文画面で確認してください(注文から90日を過ぎると、eBay は住所を渡しません)。" });
  return out;
}
