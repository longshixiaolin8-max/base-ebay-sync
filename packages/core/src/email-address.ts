/** Characters a phone keyboard or a paste leaves in, which nobody sees. */
const INVISIBLE = /[\u200b-\u200d\u2060\ufeff]/g;

/**
 * One address a notice can really be sent to, or null. Full-width letters and "＠" from a
 * Japanese keyboard are read as the plain ones. Checked on the server because the address is
 * where a shop hears of a double sale or a failed payment: a wrong one is noticed only when it
 * is too late (decision 241).
 */
export function readEmailAddress(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const address = value.normalize("NFKC").replace(INVISIBLE, "").trim();
  if (address.length > 254) return null;
  const parts = address.split("@");
  if (parts.length !== 2) return null;
  const [name, domain] = parts as [string, string];
  if (!/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}$/.test(name)) return null;
  const labels = domain.split(".");
  if (labels.length < 2 || !labels.every((l) => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(l))) return null;
  // "192.168.0.1" and "example.1" are no place mail goes to.
  return /[A-Za-z]/.test(labels.at(-1)!) && labels.at(-1)!.length >= 2 ? `${name}@${domain.toLowerCase()}` : null;
}
