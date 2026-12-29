/**
 * What a seller reads when something fails (decision 155). The server answers some failures with
 * its own Japanese sentence, others with only a code ({"error":"not_found"}), and the browser
 * says "Failed to fetch" when the phone loses its signal: only the first is fit to show as it is.
 */
export const INTERNAL_ERROR_MESSAGE = "サーバーで一時的な問題が起きました。少し待ってからもう一度お試しください。";
export const OFFLINE_MESSAGE = "通信できませんでした。電波の状態を確かめて、もう一度お試しください。";
/** A change was sent and no answer came: it may well be done, so not simply "try again". Reads on after "〜できませんでした: " too. */
export const MAYBE_DONE_MESSAGE = "通信が途切れました。実際には、もう変わっていることもあります。画面を開き直して確かめてから、もう一度お試しください。";

const SIGN_IN_AGAIN = "ログインの期限が切れました。この画面を閉じずに、別のタブでもう一度ログインしてから、同じボタンを押してください。打った内容は残ります。";

/** Codes the server sends without a sentence, for what a seller can run into. */
const CODE_TEXT: Record<string, string> = {
  sign_in_required: SIGN_IN_AGAIN,
  no_ebay_account_connected: "eBay がつながっていません。「BASE・eBayの接続」でつないでください。",
  no_base_account_connected: "BASE がつながっていません。「BASE・eBayの接続」でつないでください。",
  channel_not_configured: "このサイトとの接続は、まだ使えません。",
  product_not_found: "この商品が見つかりません。消されたかもしれません。画面を開き直してください。",
  order_not_found: "この注文が見つかりません。画面を開き直してください。",
  no_draft_for_product: "この商品の英語の出品文が、まだできていません。",
  no_ebay_draft_for_product: "この商品の英語の出品文が、まだできていません。",
  already_published: "この商品は、もう出品されています。画面を開き直してください。",
  not_published_to_ebay: "この商品は、まだ eBay に出品されていません。",
  product_already_has_an_ebay_listing: "この商品は、もう eBay の出品とつながっています。",
  ebay_publish_under_way: "この商品は、いま eBay に出品しているところです。終わってから「商品」のページで確かめてください。",
  ebay_listing_not_on_sale: "この出品は、いま eBay で売られていないため、つなげません。eBay で終わっていないか確かめてください。",
  ebay_listing_already_linked_to_another_product: "この eBay の出品は、ほかの商品とつながっています。",
  ebay_unavailable: "eBay から答えがありませんでした。時間をおいて、もう一度お試しください。",
  pricing_unavailable: "いまは価格を計算できません。時間をおいて、もう一度お試しください。",
  fx_unavailable: "いまの為替を読めないため、計算できません。時間をおいて、もう一度お試しください。",
  cost_not_set: "仕入れ値が入っていないため、計算できません。商品の画面で仕入れ値を入れてください。",
  invalid_price: "価格を正しく読み取れませんでした。数字だけで入れてください。",
  error_already_resolved: "もう解決済みになっています。画面を開き直してください。",
  error_has_no_retryable_job: "このエラーは、ボタンではやり直せません。案内のとおりに直してください。",
  original_job_not_found: "やり直す作業が見つかりません。もう終わっているかもしれません。画面を開き直してください。",
  job_not_failed: "この作業は、もう動いているか終わっています。画面を開き直してください。",
  invalid_transition: "この注文は、いまの状態からは、そう変えられません。画面を開き直してください。",
  status_conflict: "ちょうど同時に、この注文の状態が変わりました。画面を開き直して、確かめてください。",
  billing_inactive: "プランのお支払いを確認できないため、いまは使えません。「プラン・各種設定」で確かめてください。",
  request_too_large: "送った内容が大きすぎます。写真や文章を減らしてください。",
};

function statusText(status: number | undefined): string {
  if (status === undefined) return "うまくいきませんでした。もう一度お試しください。";
  if (status >= 500) return INTERNAL_ERROR_MESSAGE;
  switch (status) {
    case 401:
      return SIGN_IN_AGAIN;
    case 403:
      return "このアカウントでは、この操作はできません。";
    case 404:
      return "見つかりませんでした。消されたかもしれません。画面を開き直してください。";
    case 409:
      return "いまの状態では、できませんでした。画面を開き直して、確かめてください。";
    case 413:
      return CODE_TEXT.request_too_large!;
    case 429:
      return "短い間に続けて使ったため、いまは受け付けられません。少し待ってから、もう一度お試しください。";
    default:
      return "入れた内容を受け付けられませんでした。抜けや間違いがないか、確かめてください。";
  }
}

const isJapanese = (text: string) => /[ぁ-んァ-ヶ一-龠]/.test(text);
/** Chrome, Firefox, and Safari (iPhone), in that order; "network connection was lost" is Safari's too. */
const NO_CONNECTION = /failed to fetch|networkerror when attempting|^load failed|network connection was lost|appears to be offline/i;
const DETAIL_MAX = 160;

/**
 * The sentence to show for an error: the server's own when it is in Japanese, else ours for its
 * code or HTTP status. An unknown code or an English reason is kept at the end, so that a
 * screenshot still tells what happened.
 */
export function apiErrorText(err: unknown): string {
  const text = (err instanceof Error ? err.message : String(err ?? "")).trim();
  const status = (err as { status?: unknown } | null | undefined)?.status;
  const http = typeof status === "number" ? status : undefined;

  let code: string | undefined;
  let reason: string | undefined;
  let json = false;
  try {
    const parsed = JSON.parse(text) as { error?: unknown; message?: unknown } | null;
    if (parsed && typeof parsed === "object") {
      json = true;
      if (typeof parsed.message === "string" && parsed.message.trim()) reason = parsed.message.trim();
      if (typeof parsed.error === "string" && parsed.error) code = parsed.error;
    }
  } catch {
    // not JSON
  }
  if (!json) {
    // A page from in front of the server ("<!DOCTYPE html>...") may hold Japanese, but never a reason.
    const page = text.startsWith("<");
    if (isJapanese(text) && !page) return text;
    if (http === undefined && NO_CONNECTION.test(text)) return OFFLINE_MESSAGE;
    // An HTTP answer without JSON is only a status line ("Bad Gateway"): nothing to add.
    if (http === undefined && text && !page) reason = text;
  }
  if (reason && isJapanese(reason)) return reason;
  if (code && Object.hasOwn(CODE_TEXT, code)) return CODE_TEXT[code]!;
  if (code && isJapanese(code)) return code;
  const detail = reason ?? code;
  return detail ? `${statusText(http)}(くわしい内容: ${detail.length > DETAIL_MAX ? `${detail.slice(0, DETAIL_MAX)}…` : detail})` : statusText(http);
}

/** A code asked for again too soon (one a minute), or after the day's codes for this address are gone. */
export function codeWaitText(message: string): string {
  const seconds = Number(/"retryAfterSeconds":(\d+)/.exec(message)?.[1] ?? 0);
  return seconds > 60
    ? "このメールアドレスへの確認コードは、きょう送れる回数を使い切りました。日付が変わってから、もう一度お試しください。"
    : "確認コードは1分後に再送できます。少し待ってからもう一度お試しください。";
}
