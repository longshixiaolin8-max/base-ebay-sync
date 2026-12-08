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
  const value = parseAppCredentialsJson(envVar, raw) as T;
  appCredentialsCache = { ...appCredentialsCache, [channel]: value };
  return value;
}

/**
 * Parses an `*_APP_CREDENTIALS` value pasted into a dashboard by hand. Tolerates the two
 * kinds of copy-paste damage that are unambiguous to undo -- surrounding whitespace/newlines
 * and the whole JSON wrapped once more in quotes (e.g. `'{...}'` copied from a shell
 * command) -- and otherwise fails with an error that names the variable and what is wrong
 * with it, never echoing the value itself (it holds secrets and ends up in runtime logs).
 */
export function parseAppCredentialsJson(envVar: string, raw: string): Record<string, unknown> {
  let text = raw.trim();
  if (text.length >= 2 && (text[0] === "'" || text[0] === '"') && text[text.length - 1] === text[0]) {
    const inner = text.slice(1, -1).trim();
    if (inner.startsWith("{")) text = inner;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    const detail = (err as Error).message.replace(/"[^"]*"/g, '"…"');
    throw new Error(
      `${envVar} is not valid JSON (length ${text.length}, starts with ${JSON.stringify(text[0] ?? "")}, ` +
        `ends with ${JSON.stringify(text[text.length - 1] ?? "")}): ${detail}`,
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${envVar} must be a JSON object ({...}), got ${Array.isArray(parsed) ? "array" : typeof parsed}`);
  }
  return parsed as Record<string, unknown>;
}

/** Throws a clear, value-free error when a credentials object lacks a required string field. */
export function requireCredentialFields(envVar: string, creds: object, fields: readonly string[]): void {
  const record = creds as Record<string, unknown>;
  const missing = fields.filter((f) => typeof record[f] !== "string" || (record[f] as string).trim() === "");
  if (missing.length) {
    throw new Error(
      `${envVar} is missing required string field(s): ${missing.join(", ")} (present keys: ${Object.keys(record).join(", ") || "none"})`,
    );
  }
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
