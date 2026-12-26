import {
  createEbayAdapter,
  getAppCredentials,
  getDb,
  recordAuditLog,
  oauthCallbackResult,
  requireCloudFrontOrigin,
  saveOAuthToken,
  verifyState,
  type EbayAppCredentials,
} from "@ai-ec/lambda-shared";
import { resumeJobsAfterReconnect, switchEbayAccount } from "@ai-ec/db";
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from "aws-lambda";

/** GET /oauth/ebay/callback?code=...&state=... — exchanges the code and stores the token. */
export async function callback(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  const cloudFrontRejection = requireCloudFrontOrigin(event);
  if (cloudFrontRejection) return cloudFrontRejection;

  // The merchant clicked "cancel" on the provider's consent screen: it redirects back with
  // ?error=... and no code. Send them back to the settings page rather than a raw 400.
  if (event.queryStringParameters?.error) {
    return oauthCallbackResult("ebay", "denied", { statusCode: 400, body: "Authorization was not granted" });
  }

  const code = event.queryStringParameters?.code;
  const state = event.queryStringParameters?.state;
  if (!code || !state) {
    return oauthCallbackResult("ebay", "invalid_request", { statusCode: 400, body: "Missing code or state" });
  }
  if (code.length > 2048 || state.length > 1024) {
    return oauthCallbackResult("ebay", "invalid_request", { statusCode: 400, body: "Invalid OAuth callback parameters" });
  }

  const creds = await getAppCredentials<EbayAppCredentials>("ebay");
  let tenantId: string;
  try {
    tenantId = verifyState(creds.clientSecret, state);
  } catch {
    // Never echo errors containing signed state, authorization codes or
    // remote-provider payloads into public responses.
    return oauthCallbackResult("ebay", "invalid_state", { statusCode: 400, body: "Invalid OAuth state" });
  }

  const adapter = createEbayAdapter(creds);
  let tokens: Awaited<ReturnType<typeof adapter.exchangeCodeForToken>>;
  try {
    tokens = await adapter.exchangeCodeForToken(code);
  } catch {
    return oauthCallbackResult("ebay", "provider_error", { statusCode: 502, body: "eBay authorization failed" });
  }

  // Tenant-isolation fix: this used to fall back to the literal string "default" whenever
  // EBAY_SELLER_ID wasn't set, which every tenant's connection hit in practice (that env var
  // was never actually set per-tenant) -- meaning every tenant's eBay connection collided on
  // the same externalAccountId. getAuthenticatedUserId returns eBay's own immutable user id,
  // which is unique per real eBay account and is also what eBay's own
  // MARKETPLACE_ACCOUNT_DELETION notification identifies the account by. If this fails (e.g.
  // the connected token lacks the commerce.identity.readonly scope), the connection must not
  // be recorded at all -- a saved connection with no way to reliably identify whose eBay
  // account it is would be worse than no connection.
  let externalAccountId: string;
  try {
    externalAccountId = await adapter.getAuthenticatedUserId(tokens.accessToken);
  } catch {
    return oauthCallbackResult("ebay", "account_lookup_failed", { statusCode: 502, body: "Could not identify the connected eBay account" });
  }

  const db = getDb();
  // A different eBay account than before (e.g. this service moving from eBay's Sandbox to the
  // real eBay): clear what belonged to the old one first -- its connection, listing ids,
  // policies, queued jobs -- so nothing aims at the old account. Done before saving the new
  // connection, so a failed save just means connecting again; the reset is then a no-op.
  const { switched } = await switchEbayAccount(db, tenantId, externalAccountId);
  await saveOAuthToken(db, tenantId, "ebay", externalAccountId, tokens);
  // What gave up while the login was broken goes now. Not for another account: that work was
  // about the old one. The shop is connected either way, so a failure here only gets logged.
  if (!switched) {
    try {
      await resumeJobsAfterReconnect(db, tenantId, "ebay");
    } catch (err) {
      console.error(`could not resume jobs after the eBay reconnect: ${(err as Error).message.slice(0, 300)}`);
    }
  }
  await recordAuditLog(db, {
    tenantId,
    actor: "system:oauth-ebay-callback",
    action: "oauth_connected",
    entityType: "oauth_connection",
    entityId: `ebay/${externalAccountId}`,
  });

  return oauthCallbackResult("ebay", "connected", { statusCode: 200, body: "eBay connected successfully. You may close this window." });
}
