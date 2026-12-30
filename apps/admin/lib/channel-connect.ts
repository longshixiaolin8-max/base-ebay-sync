import { ApiError, apiGet } from "./api-client";
import { CHANNEL_META, type DisplayedChannel } from "./channel-meta";

/** The `error` code of a JSON error body from admin-api, if there is one. */
export function apiErrorCode(err: unknown): string | null {
  if (!(err instanceof ApiError)) return null;
  try {
    const body = JSON.parse(err.message) as { error?: unknown };
    return typeof body.error === "string" ? body.error : null;
  } catch {
    return null;
  }
}

/** Why the connection state could not be loaded, in words a merchant can act on. */
export function describeConnectionsLoadError(err: unknown): string {
  if (err instanceof ApiError && err.status === 402) {
    return "お支払い登録が必要なため、接続状況を表示できません。「プラン」タブからお支払い方法を登録してください。";
  }
  if (err instanceof ApiError && err.status === 401) return "ログインの有効期限が切れました。もう一度ログインしてください。";
  return "接続状況を取得できませんでした。時間をおいて「接続確認」を押してください。";
}

/** Why the connect/reconnect link could not be created. */
export function describeConnectError(channel: DisplayedChannel, err: unknown): string {
  const title = CHANNEL_META[channel].title;
  const code = apiErrorCode(err);
  if (code === "channel_not_configured") {
    return `${title}との連携は現在準備中です（運営側でアプリ登録が完了していません）。完了までお待ちください。`;
  }
  if (code === "missing_shop" || code === "invalid_shop") {
    return "Shopifyストアのドメインが正しくありません。例: my-store または my-store.myshopify.com";
  }
  if (err instanceof ApiError && err.status === 402) return `${title}への接続はお支払い登録後に行えます。`;
  return `${title}への接続を開始できませんでした。時間をおいてもう一度お試しください。`;
}

/** Fetches the provider's consent URL for this tenant (minted server-side with a signed state). */
export async function fetchConnectUrl(channel: DisplayedChannel, shop?: string): Promise<string> {
  const query = channel === "shopify" && shop ? `?shop=${encodeURIComponent(shop.trim())}` : "";
  const res = await apiGet<{ url: string }>(`/admin/oauth/${channel}/authorize-url${query}`);
  return res.url;
}

const RETURN_KEY = "connect-return";
const SETTINGS_PATH = "/billing/?tab=connections";
/** The consent link itself lives 10 minutes; a page remembered longer ago belongs to something else. */
const RETURN_MAX_MS = 30 * 60_000;

/** Remembers the page the seller pressed the button on, to bring them back to it. */
export function rememberConnectReturn(storage: Pick<Storage, "setItem">, channel: DisplayedChannel, path: string, now: number): void {
  try {
    storage.setItem(RETURN_KEY, JSON.stringify({ channel, path, at: now }));
  } catch {
    // Private browsing can refuse storage: they come back to the connection settings instead.
  }
}

/** Where to go after the provider's screen: the page the button was on, or the connection settings. */
export function connectReturnPath(storage: Pick<Storage, "getItem">, channel: string | null, now: number): string {
  try {
    const kept = JSON.parse(storage.getItem(RETURN_KEY) ?? "null") as { channel?: unknown; path?: unknown; at?: unknown } | null;
    if (!kept || kept.channel !== channel || typeof kept.path !== "string" || typeof kept.at !== "number") return SETTINGS_PATH;
    const age = now - kept.at;
    if (age < 0 || age > RETURN_MAX_MS || !/^\/(?![/\\])/.test(kept.path)) return SETTINGS_PATH;
    return kept.path;
  } catch {
    return SETTINGS_PATH;
  }
}

/**
 * Goes to the provider's consent screen in this tab, and back to `backTo` (this page) after.
 * Not a new tab: phones block one opened after a wait, and window.open with "noopener" answers
 * null even when it worked, so every press used to say it was blocked (decision 214).
 */
export async function goConnect(channel: DisplayedChannel, { shop, backTo }: { shop?: string; backTo?: string } = {}): Promise<void> {
  const url = await fetchConnectUrl(channel, shop);
  try {
    rememberConnectReturn(window.sessionStorage, channel, backTo ?? window.location.pathname + window.location.search, Date.now());
  } catch {
    // window.sessionStorage itself can throw: same as above.
  }
  // Back from there with the browser's own button, a phone shows this page as it was left, with
  // the button still busy: load it afresh.
  window.addEventListener("pageshow", (e) => e.persisted && window.location.reload());
  window.location.assign(url);
}

const RESULT_MESSAGES: Record<string, string> = {
  denied: "の画面で許可されなかったため、つなげませんでした。つなぐときは、もう一度接続のボタンを押してください。",
  invalid_state: "の画面を開いてから時間がたったため、つなげませんでした。もう一度接続のボタンを押してください。",
  invalid_request: "の画面から正しく戻れませんでした。もう一度接続のボタンを押してください。",
  provider_error: "側で認証に失敗しました。時間をおいてもう一度お試しください。",
  account_lookup_failed: "のアカウント情報を取得できなかったため、接続を保存しませんでした。もう一度お試しください。",
  other_shop:
    "の別のお店でログインしていたので、つなぎませんでした。いまのお店とのつなぎは、そのままです。つなげるお店は1つです。いまのお店をつなぎ直すときは、BASE でそのお店にログインしてから、もう一度押してください。",
};

const NEW_SHOP =
  "前とは別のお店です。前のお店の商品もここに残っていますが、もう在庫は合わせられません。前のお店に戻すときは「接続解除」を押し、BASE で前のお店にログインしてから、つなぎ直してください。";

/**
 * The toast for the `?oauth=<channel>&result=<outcome>` query the OAuth callbacks redirect
 * back with (see lambda-shared's oauthCallbackResult). null for anything unrecognized.
 */
export function oauthResultMessage(channel: string | null, result: string | null): { message: string; type: "success" | "error" } | null {
  if (!channel || !result || !(channel in CHANNEL_META)) return null;
  const title = CHANNEL_META[channel as DisplayedChannel].title;
  if (result === "connected_new_shop") return { message: `${title}と接続しました。${NEW_SHOP}`, type: "error" };
  if (result === "connected") return { message: `${title}と接続しました。`, type: "success" };
  const suffix = RESULT_MESSAGES[result];
  return suffix ? { message: `${title}${suffix}`, type: "error" } : null;
}
