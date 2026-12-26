export interface ShipFromAddress {
  country?: string;
  postalCode?: string;
  stateOrProvince?: string;
  city?: string;
  addressLine1?: string;
}

export interface ShipFromPlace {
  merchantLocationKey: string;
  /** False when eBay would refuse a listing from it: switched off, or no country / postcode. */
  usable: boolean;
  location?: { address?: ShipFromAddress };
}

export interface ShipFromState {
  locations: ShipFromPlace[];
  /** The one new listings are sent with; null before the seller chose. */
  current: string | null;
}

/** Without the street: enough to tell two places apart. */
export function placeText(p: ShipFromPlace): string {
  const a = p.location?.address;
  const parts = [a?.postalCode && `〒${a.postalCode}`, a?.stateOrProvince, a?.city, a?.country === "JP" ? "日本" : a?.country].filter(Boolean);
  return parts.length > 0 ? parts.join(" ") : "住所が登録されていません";
}

/** "５３６００２２" or "5360022" → "536-0022"; null when it is not a Japanese postcode. */
export function jpPostcode(input: string): string | null {
  const digits = input.normalize("NFKC").replace(/[^0-9]/g, "");
  return digits.length === 7 ? `${digits.slice(0, 3)}-${digits.slice(3)}` : null;
}
