import type { APIGatewayProxyResultV2 } from "aws-lambda";

/** Why an OAuth callback ended the way it did -- the admin UI turns each into a message. */
export type OAuthCallbackOutcome =
  | "connected"
  /** Connected, and the products here are of the shop that was connected before. */
  | "connected_new_shop"
  | "denied"
  | "invalid_request"
  | "invalid_state"
  | "provider_error"
  | "account_lookup_failed"
  | "other_shop";

/**
 * Ends an OAuth callback by sending the merchant back to the admin UI's connection settings
 * (`/billing/?tab=connections&oauth=<channel>&result=<outcome>`), which shows the outcome and
 * the refreshed connection state -- instead of leaving them on a bare text page on the API
 * domain with nothing to click. The query carries only the channel and a fixed outcome code,
 * never a provider error message, token or state.
 *
 * Falls back to `fallback` (the old plain-text response) when ADMIN_APP_URL is unset, so a
 * deployment without it still behaves exactly as before.
 */
export function oauthCallbackResult(
  channel: string,
  outcome: OAuthCallbackOutcome,
  fallback: { statusCode: number; body: string },
): APIGatewayProxyResultV2 {
  const appUrl = process.env.ADMIN_APP_URL?.trim().replace(/\/+$/, "");
  if (!appUrl) return fallback;
  const params = new URLSearchParams({ tab: "connections", oauth: channel, result: outcome });
  return {
    statusCode: 302,
    headers: { Location: `${appUrl}/billing/?${params.toString()}`, "Cache-Control": "no-store" },
    body: "",
  };
}
