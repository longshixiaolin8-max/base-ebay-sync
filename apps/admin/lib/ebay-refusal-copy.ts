import { aspectWord } from "./aspect-label";

/** Sellers outside the eBay countries are paid through Payoneer, and cannot list before it knows who they are. */
const PAYOUT_ACCOUNT = /payoneer/i;
/** Payoneer's own page for eBay sellers, in Japanese (eBay's answer links to the English one). */
const PAYONEER_JA = "https://www.payoneer.com/ja/get-paid-by-ebay/";

/**
 * eBay's English refusals in Japanese: what happened and what the seller changes. The wording
 * matched is eBay's own, from its error lists (Sell Inventory API 25001-25767, Trading API
 * errors for the details a 25002 "A user error has occurred" carries). First match wins, so the
 * specific ones come before the general ones.
 */
const RULES: readonly (readonly [RegExp, string | ((m: RegExpExecArray) => string)])[] = [
  [PAYOUT_ACCOUNT, "eBay の売上を受け取る Payoneer(ペイオニア)の確認が終わっていないため、eBay が出品を止めています。商品の内容とは関係ありません。登録が済んでいても、本人確認や、eBay とのつなぎ込みが残っていることがあります。Payoneer の画面と、Payoneer・eBay から届いたメールを見て、残っているものを済ませてください。確認には数日かかることがあります。終わったら、もう一度承認してください。"],
  [/Item\.Country/, "発送元の国が eBay に届いていませんでした。「BASE・eBayの接続」の「発送元の住所」が決まっていれば、もう一度承認すると送り直します。"],
  [/The item specific "?(.+?)"? is (?:missing|required)\b/i, (m) => `eBay の必須項目「${aspectWord(m[1]!.trim())}」が空です。「商品の詳細項目」に入れてください。`],
  [/item specific (.+?) (?:has|contains) an invalid value/i, (m) => `「${aspectWord(m[1]!.trim())}」の内容を eBay が受け付けませんでした。「商品の詳細項目」で直してください。`],
  [/Duplicate Listing policy|item you already have on eBay|listings for identical items/i, "同じ商品がもう eBay に出ています。eBay は同じ商品を2つ出すことを認めていません。先に出ているほうを終了するか、商品一覧の「すでにeBayにある商品とつなぐ」を使ってください。"],
  [/on hold due to a policy violation|parent listing is on-hold/i, "eBay のルールに合わないとして、この出品は止められています。eBay からのメールに理由と直し方があります。"],
  [/Selling limit exceeded/i, "eBay で出せる数か金額の上限に達しました。上限は eBay の「Seller Hub」で見られます。ほかの出品を減らすか、eBay に上限を上げてもらうと出せます。"],
  [/past due|until payment is made|update your payment method|credit card (?:that you have )?on file has expired|Direct Debit Rejected/i, "eBay への支払いが止まっています。eBay の「Seller Hub」の「Payments」で、支払い方法と未払いを確かめてください。"],
  [/create a seller['’]?s account|selling privileges/i, "eBay の販売者登録が終わっていません。eBay で本人確認と受け取り口座の登録を済ませてください。"],
  [/at least 500 pixels|resolution for provided picture/i, "写真が小さすぎます。eBay では、長いほうの辺が500ピクセル以上の写真が必要です。大きい写真に替えてください。"],
  [/invalid pictures?\b|picture URL/i, "写真を eBay が受け付けませんでした。写真を入れ直してください。"],
  [/titles are limited to (\d+) characters/i, (m) => `英語のタイトルが長すぎます(${m[1]}文字まで)。商品名を短くしてください。`],
  [/condition is required|condition id is invalid|invalid item condition/i, "このカテゴリでは、選んだ「商品の状態」を使えません。実物にいちばん近い、別の状態を選んでください。"],
  [/invalid price/i, "値段を eBay が受け付けませんでした。値段を確かめてください。"],
  [/invalid quantity/i, "在庫の数を eBay が受け付けませんでした。在庫が1以上あるか確かめてください。"],
  [/invalid category|not a leaf category|not a valid category/i, "eBay のカテゴリが合っていません。商品名に、何の商品か(リング、バッグなど)が分かる言葉を入れてください。"],
  [/Fulfillment policy|Shipping policy|fulfillment business policy/i, "eBay の「送料(配送)」の設定を、eBay が受け付けませんでした。「BASE・eBayの接続」で選び直すか、eBay の「Seller Hub」のビジネスポリシーを確かめてください。"],
  [/Payment policy/i, "eBay の「支払い」の設定を、eBay が受け付けませんでした。「BASE・eBayの接続」で選び直すか、eBay の「Seller Hub」のビジネスポリシーを確かめてください。"],
  [/Return policy|Return window is required|Who pays for shipping is required/i, "eBay の「返品」の設定を、eBay が受け付けませんでした。「BASE・eBayの接続」で選び直すか、eBay の「Seller Hub」のビジネスポリシーを確かめてください。"],
  [/specified policy is not found|policy\(ies\) .* not of type/i, "選んだ送料・返品・支払いの設定が、eBay に見つかりません。「BASE・eBayの接続」で選び直してください。"],
  [/Invalid inventory location/i, "発送元の住所を eBay が受け付けませんでした。「BASE・eBayの接続」の「発送元の住所」を選び直してください。"],
  [/cannot be revised if the item has a bid|Cannot revise the listing/i, "値下げの相談(オファー)が来ているなどの理由で、eBay が今は変更を受け付けません。eBay でオファーに返事をすると変えられます。"],
  // eBay says this whatever is wrong, so anything it names besides comes first.
  [/may contain improper words/i, "商品名か説明文に eBay で使えない言葉があるか、アカウントに制限がかかっています。eBay からのメールと、eBay の「Seller Hub」を確かめてください。"],
  [/access token.*expired|no refresh token is stored|no oauth connection stored|API error 401|"invalid_grant"/i, "eBay とのつながりが切れています。eBay をつなぎ直してください。"],
  [/A system error has occurred|Concurrent access|API error (?:5\d\d|429)|fetch failed|timed? ?out/i, "eBay が一時的に受け付けられませんでした。商品に問題はありません。少し時間をおいてください。"],
];

const NEXT_STEP = "\n\n次のステップ: ";
const JAPANESE = /[ぁ-んァ-ヴ一-龠]/;
const MAX_ORIGINAL = 300;

function knownReason(text: string): string | null {
  for (const [pattern, say] of RULES) {
    const m = pattern.exec(text);
    if (m) return typeof say === "string" ? say : say(m);
  }
  return null;
}

/** The reason alone, read from a recorded failure (eBay's raw answer, JSON included); null when it is not one we know. */
export function ebayReasonJa(raw: string): string | null {
  return knownReason(raw.replace(/\\"/g, '"').replace(/\s+/g, " "));
}

/** The reason in Japanese, with eBay's own words under it (they can name a detail the Japanese does not). */
export function ebayRefusalJa(message: string): string {
  const [reason = "", ...rest] = message.split(NEXT_STEP);
  // This service's own reasons are in Japanese already.
  if (JAPANESE.test(reason)) return message;
  const text = reason.replace(/\s+/g, " ").trim();
  // The link can say more than the words: refusals kept before 2026-12-28 name Payoneer only there.
  const payout = PAYOUT_ACCOUNT.test(message);
  const ja = knownReason(payout ? message : text) ?? "eBay に送れませんでした。";
  const original = text.length > MAX_ORIGINAL ? `${text.slice(0, MAX_ORIGINAL)}…` : text;
  return [`${ja}\n届いた英語の文: ${original}`, ...(payout ? [PAYONEER_JA] : rest)].join(NEXT_STEP);
}

/** Cut at the links to eBay's and Payoneer's own pages, so a screen can make them tappable; any other address stays text. */
export function splitEbayLinks(text: string): { text: string; href: string | null }[] {
  return text
    .split(/(https:\/\/[^\s"<>]+)/)
    .filter(Boolean)
    .map((part) => ({ text: part, href: isKnownPage(part) ? part : null }));
}

function isKnownPage(value: string): boolean {
  if (!value.startsWith("https://")) return false;
  try {
    const host = new URL(value).hostname;
    return ["ebay.com", "payoneer.com"].some((site) => host === site || host.endsWith(`.${site}`));
  } catch {
    return false;
  }
}
