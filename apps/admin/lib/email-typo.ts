/** Domains sellers use, by the slips seen most; only an exact slip is asked about, never a guess at a domain of one's own. */
const SLIPS: Record<string, string> = {
  "gmail.con": "gmail.com", "gmail.co": "gmail.com", "gmail.cm": "gmail.com", "gmail.jp": "gmail.com", "gmail.co.jp": "gmail.com", "gmail.ne.jp": "gmail.com",
  "gmai.com": "gmail.com", "gmial.com": "gmail.com", "gamil.com": "gmail.com", "gmal.com": "gmail.com", "gmaill.com": "gmail.com", "gnail.com": "gmail.com",
  "yahoo.co.jo": "yahoo.co.jp", "yahoo.cojp": "yahoo.co.jp", "yaho.co.jp": "yahoo.co.jp", "yahooo.co.jp": "yahoo.co.jp",
  "iclud.com": "icloud.com", "icloud.con": "icloud.com", "icloud.co.jp": "icloud.com", "icoud.com": "icloud.com",
  "docomo.co.jp": "docomo.ne.jp", "docomo.ne.jo": "docomo.ne.jp", "ezweb.co.jp": "ezweb.ne.jp", "softbank.co.jp": "softbank.ne.jp",
  "outlook.con": "outlook.com", "hotmail.con": "hotmail.com", "hotmial.com": "hotmail.com",
};

/** The address probably meant, for a caution beside the field; it never stops the save. */
export function likelyAddress(typed: string): string | null {
  const [name, domain, more] = typed.normalize("NFKC").trim().split("@");
  if (!name || !domain || more !== undefined) return null;
  const key = domain.toLowerCase();
  return Object.hasOwn(SLIPS, key) ? `${name}@${SLIPS[key]}` : null;
}
