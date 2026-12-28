/**
 * Maps Supabase Auth error codes to Japanese guidance. Without this, login/forgot-password/
 * MFA error handling fell through to showing GoTrue's raw English message verbatim.
 * `error.code` (not `error.message`, which can vary in wording) is the stable key Supabase
 * documents for this -- https://supabase.com/docs/guides/auth/debugging/error-codes --
 * covers every code this app's own auth flows can realistically hit; anything unmapped
 * falls back to the caller's own generic message, never the raw GoTrue text.
 */
const SUPABASE_ERROR_MESSAGE: Record<string, string> = {
  invalid_credentials: "メールアドレスまたはパスワードが正しくありません。",
  user_not_found: "該当するアカウントが見つかりません。",
  weak_password: "パスワードの条件を満たしていません。12文字以上で、大文字・小文字・数字・記号を組み合わせてください。",
  otp_expired: "確認コードの有効期限が切れています。再送信してください。",
  otp_disabled: "確認コードが無効です。再送信してください。",
  mfa_verification_failed: "確認コードが正しくありません。",
  mfa_challenge_expired: "確認コードの有効期限が切れています。もう一度お試しください。",
  over_request_rate_limit: "リクエストが多すぎます。しばらくしてからもう一度お試しください。",
  over_sms_send_rate_limit: "リクエストが多すぎます。しばらくしてからもう一度お試しください。",
  over_email_send_rate_limit: "リクエストが多すぎます。しばらくしてからもう一度お試しください。",
  insufficient_aal: "6桁のコードまで済ませたログインが必要です。一度ログアウトして、ログインし直してください。",
  same_password: "現在のパスワードと同じです。別のパスワードを設定してください。",
};

/** `fallback` must itself already be Japanese and generic -- it's what's shown for any
 *  code this map doesn't recognize, so it is never the raw error message either. */
export function supabaseErrorMessage(err: unknown, fallback: string): string {
  const code = (err as { code?: string } | undefined)?.code;
  if (code && SUPABASE_ERROR_MESSAGE[code]) return SUPABASE_ERROR_MESSAGE[code];
  return fallback;
}
