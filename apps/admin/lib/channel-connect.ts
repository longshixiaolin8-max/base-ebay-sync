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

const RESULT_MESSAGES: Record<string, string> = {
  denied: "の連携がキャンセルされました。もう一度「接続する」から許可してください。",
  invalid_state: "の連携リンクの有効期限が切れたか、正しくありません。もう一度「接続する」からやり直してください。",
  invalid_request: "の連携画面から正しく戻れませんでした。もう一度「接続する」からやり直してください。",
  provider_error: "側で認証に失敗しました。時間をおいてもう一度お試しください。",
  account_lookup_failed: "のアカウント情報を取得できなかったため、接続を保存しませんでした。もう一度お試しください。",
};

/**
 * The toast for the `?oauth=<channel>&result=<outcome>` query the OAuth callbacks redirect
 * back with (see lambda-shared's oauthCallbackResult). null for anything unrecognized.
 */
export function oauthResultMessage(channel: string | null, result: string | null): { message: string; type: "success" | "error" } | null {
  if (!channel || !result || !(channel in CHANNEL_META)) return null;
  const title = CHANNEL_META[channel as DisplayedChannel].title;
  if (result === "connected") return { message: `${title}と接続しました。`, type: "success" };
  const suffix = RESULT_MESSAGES[result];
  return suffix ? { message: `${title}${suffix}`, type: "error" } : null;
}
