import type { ChannelAdapter, OAuthTokenSet } from "@ai-ec/core";
import { oauthConnections, type Database } from "@ai-ec/db";
import { eq, and } from "drizzle-orm";
import { decrypt, encrypt } from "./crypto.js";

interface StoredToken {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: string;
  scope: string | null;
}

/**
 * Persists a freshly obtained OAuth token. Unlike the old Secrets Manager design, the
 * encrypted token value lives directly in this row (see crypto.ts) -- there's no separate
 * credential store to keep in sync, so a save is a single DB write.
 */
export async function saveOAuthToken(
  db: Database,
  tenantId: string,
  channel: string,
  externalAccountId: string,
  tokens: OAuthTokenSet,
): Promise<void> {
  const value: StoredToken = {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresAt: tokens.expiresAt.toISOString(),
    scope: tokens.scope,
  };
  const encryptedToken = encrypt(JSON.stringify(value));

  await db
    .insert(oauthConnections)
    .values({ tenantId, channel, externalAccountId, encryptedToken, expiresAt: tokens.expiresAt })
    .onConflictDoUpdate({
      target: [oauthConnections.tenantId, oauthConnections.channel, oauthConnections.externalAccountId],
      set: { encryptedToken, expiresAt: tokens.expiresAt, updatedAt: new Date() },
    });
}

/**
 * Returns a live access token for the given connection, transparently refreshing (and
 * re-persisting) it if it's within 5 minutes of expiry.
 */
export async function getValidAccessToken(
  db: Database,
  tenantId: string,
  adapter: ChannelAdapter,
  externalAccountId: string,
): Promise<string> {
  const [connection] = await db
    .select()
    .from(oauthConnections)
    .where(
      and(
        eq(oauthConnections.tenantId, tenantId),
        eq(oauthConnections.channel, adapter.channel),
        eq(oauthConnections.externalAccountId, externalAccountId),
      ),
    )
    .limit(1);

  if (!connection) {
    throw new Error(`No OAuth connection stored for ${adapter.channel}/${externalAccountId}`);
  }

  const stored = JSON.parse(decrypt(connection.encryptedToken)) as StoredToken;

  const expiresAt = new Date(stored.expiresAt);
  const isExpiringSoon = expiresAt.getTime() - Date.now() < 5 * 60 * 1000;

  if (!isExpiringSoon) {
    return stored.accessToken;
  }

  if (!stored.refreshToken) {
    throw new Error(`Access token for ${adapter.channel}/${externalAccountId} expired and no refresh token is stored`);
  }

  const refreshed = await adapter.refreshToken(stored.refreshToken);
  await saveOAuthToken(db, tenantId, adapter.channel, externalAccountId, refreshed);
  return refreshed.accessToken;
}

let appCredentialsCache: Record<string, unknown> = {};

/**
 * Reads this platform's own OAuth app credentials (client id/secret issued by BASE, eBay,
 * etc.) from a `{CHANNEL}_APP_CREDENTIALS` environment variable (a JSON string) -- these
 * are few, static, and change rarely, so a Vercel project environment variable (set once
 * by a human after deploy, never committed) replaces what Secrets Manager held before.
 */
export async function getAppCredentials<T>(channel: string): Promise<T> {
  if (appCredentialsCache[channel]) return appCredentialsCache[channel] as T;
  const envVar = `${channel.toUpperCase().replace(/-/g, "_")}_APP_CREDENTIALS`;
  const raw = process.env[envVar];
  if (!raw) {
    throw new Error(`Missing ${envVar} environment variable (app credentials for "${channel}")`);
  }
  const value = JSON.parse(raw) as T;
  appCredentialsCache = { ...appCredentialsCache, [channel]: value };
  return value;
}

export interface DeletedOAuthConnection {
  tenantId: string;
}

/** A single DELETE ... RETURNING now suffices: the encrypted token lives in the row
 *  itself, so there's no separate credential store that could be orphaned by a partial
 *  failure the way Secrets Manager's secret-then-DB-row sequencing used to guard against. */
async function purgeOAuthConnections(
  db: Database,
  predicate: ReturnType<typeof and>,
): Promise<DeletedOAuthConnection[]> {
  return db.delete(oauthConnections).where(predicate).returning({ tenantId: oauthConnections.tenantId });
}

/**
 * eBay Marketplace Account Deletion: remove all tenant connections belonging
 * to this verified external account. Signed webhook authentication occurs upstream.
 */
export async function deleteOAuthConnectionsByExternalAccount(
  db: Database,
  channel: string,
  externalAccountId: string,
): Promise<DeletedOAuthConnection[]> {
  return purgeOAuthConnections(
    db,
    and(eq(oauthConnections.channel, channel), eq(oauthConnections.externalAccountId, externalAccountId)),
  );
}

/** Tenant-driven disconnect after safe marketplace offboarding. */
export async function deleteOAuthConnectionsForTenant(
  db: Database,
  tenantId: string,
  channel: string,
): Promise<DeletedOAuthConnection[]> {
  return purgeOAuthConnections(
    db,
    and(eq(oauthConnections.tenantId, tenantId), eq(oauthConnections.channel, channel)),
  );
}

export async function listConnectedAccountIds(db: Database, tenantId: string, channel: string): Promise<string[]> {
  const rows = await db
    .select({ externalAccountId: oauthConnections.externalAccountId })
    .from(oauthConnections)
    .where(and(eq(oauthConnections.tenantId, tenantId), eq(oauthConnections.channel, channel)));
  return rows.map((r) => r.externalAccountId);
}
