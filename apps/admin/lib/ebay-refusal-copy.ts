/** eBay's own English refusals a seller can act on, in Japanese. Others are shown as eBay wrote them. */
export function ebayRefusalJa(message: string): string {
  if (/Item\.Country/.test(message)) return "発送元の国が eBay に届いていませんでした。「はじめに」の「発送元の住所」が決まっていれば、もう一度承認すると送り直します。";
  return message;
}
