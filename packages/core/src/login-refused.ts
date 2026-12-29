/**
 * What a site answers when it no longer takes the shop's login, so that only connecting again
 * helps. The status alone does not say so: BASE answers 400 to everything
 * (docs.thebase.in/api), and eBay answers 400 "invalid_grant" to a renewal key that ran out or
 * was withdrawn. The settings of this service being wrong (invalid_client, unauthorized_client)
 * is not the shop's to mend.
 *
 * Takes the message of an adapter's error: "<site> API error <status>: <body>".
 */
export function loginRefused(message: string): boolean {
  const m = /^(BASE|eBay) API error (\d{3}): ([\s\S]*)$/.exec(message);
  if (!m) return false;
  const [, site, status, body] = m;
  if (/"error"\s*:\s*"(?:invalid|unauthorized)_client"/.test(body!)) return false;
  if (status === "401") return true;
  return site === "BASE"
    ? /"error_description"\s*:\s*"[^"]*(?:アクセストークン|リフレッシュトークン|ユーザーが存在しません)/.test(body!)
    : /"error"\s*:\s*"invalid_grant"/.test(body!);
}

/**
 * BASE writes its Japanese as \u escapes, which no search for the words finds and nobody can
 * read in a log. The answer stays the same JSON: escapes of plain letters and signs are left.
 */
export function readableJson(body: string): string {
  return body.replace(/\\(?:u([0-9a-fA-F]{4})|[^])/g, (as, hex: string | undefined) => {
    const code = hex ? parseInt(hex, 16) : 0;
    return code > 0x9f ? String.fromCharCode(code) : as;
  });
}
