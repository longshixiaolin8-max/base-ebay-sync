/**
 * What eBay's Fulfillment API takes for a shipped parcel. "Only alphanumeric characters are
 * supported for shipment tracking numbers. Spaces, hyphens, and all other special characters
 * are not supported", while labels in Japan print "1234-5678-9012". The carrier must be one of
 * eBay's own codes (Trading API ShippingCarrierCodeType): "JapanPost", not "Japan Post".
 */
export const EBAY_CARRIERS: readonly { code: string; label: string }[] = [
  { code: "JapanPost", label: "日本郵便（EMS・国際eパケットなど）" },
  { code: "DHL", label: "DHL" },
  { code: "FedEx", label: "FedEx" },
  { code: "UPS", label: "UPS" },
  { code: "USPS", label: "USPS（アメリカの郵便）" },
  // eBay: "Use this code for any carrier not listed here."
  { code: "Other", label: "そのほか" },
];

export function toEbayTrackingNumber(typed: string): string {
  return typed.normalize("NFKC").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
}

/** eBay's code for a carrier as a seller writes it (orders shipped before the list was offered). */
export function toEbayCarrierCode(typed: string): string {
  const text = typed.normalize("NFKC").trim();
  const listed = EBAY_CARRIERS.find((c) => c.code.toLowerCase() === text.toLowerCase());
  if (listed) return listed.code;
  if (/japan\s*post|日本郵便|郵便局|ゆうパック|レターパック|\bEMS\b|e\s*パケット|e-?packet/i.test(text)) return "JapanPost";
  if (/^dhl(\s*express)?$/i.test(text)) return "DHL";
  if (/fed\s*-?ex|フェデックス/i.test(text)) return "FedEx";
  if (/\bUPS\b/i.test(text)) return "UPS";
  if (/\bUSPS\b/i.test(text)) return "USPS";
  return "Other";
}

export function ebayCarrierLabel(code: string | null): string {
  if (!code) return "—";
  return EBAY_CARRIERS.find((c) => c.code === code)?.label ?? code;
}
