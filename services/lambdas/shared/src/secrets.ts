import { type ChannelAdapter, ebayCheckStretch, type OAuthTokenSet } from "@ai-ec/core";
import { oauthConnections, tenants, type Database } from "@ai-ec/db";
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
 * Saves the login of the one account a contract has on this channel. False, and nothing saved,
 * when another account is connected already: stock and prices go to "the connected shop", so a
 * second one would be sent the first one's numbers. Logging in again to a connected one is fine.
 */
export async function saveOnlyOAuthToken(db: Database, tenantId: string, channel: string, externalAccountId: string, tokens: OAuthTokenSet): Promise<boolean> {
  return db.transaction(async (tx) => {
    // Two logins finishing together wait for each other here.
    await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for("update");
    const connected = await listConnectedAccountIds(tx as unknown as Database, tenantId, channel);
    if (connected.length > 0 && !connected.includes(externalAccountId)) return false;
    await saveOAuthToken(tx as unknown as Database, tenantId, channel, externalAccountId, tokens);
    return true;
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
  const connection = (from: Pick<Database, "select">) =>
    from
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
  const read = (row: typeof oauthConnections.$inferSelect | undefined) => {
    if (!row) throw new Error(`No OAuth connection stored for ${adapter.channel}/${externalAccountId}`);
    const stored = JSON.parse(decrypt(row.encryptedToken)) as StoredToken;
    return { ...stored, live: new Date(stored.expiresAt).getTime() - Date.now() >= 5 * 60 * 1000 };
  };

  const stored = read((await connection(db))[0]);
  if (stored.live) return stored.accessToken;

  // A renewal key can be good for one use. Two runs renewing at once wait for each other here,
  // and the second takes what the first got instead of being told the login is gone.
  return db.transaction(async (tx) => {
    const now = read((await connection(tx).for("update"))[0]);
    if (now.live) return now.accessToken;
    if (!now.refreshToken) {
      throw new Error(`Access token for ${adapter.channel}/${externalAccountId} expired and no refresh token is stored`);
    }
    const refreshed = await adapter.refreshToken(now.refreshToken);
    await saveOAuthToken(tx as unknown as Database, tenantId, adapter.channel, externalAccountId, refreshed);
    return refreshed.accessToken;
  });
}

let appCredentialsCache: Record<string, unknown> = {};

/**
 * Reads this platform's own OAuth app credentials (client id/secret issued by BASE, eBay,
 * etc.) from the environment -- few, static values set once by a human in the hosting
 * dashboard (Worker secrets on Cloudflare), never committed. Two forms, combined:
 *   - `{CHANNEL}_APP_CREDENTIALS`: one JSON object with every field;
 *   - `{CHANNEL}_APP_{FIELD}`: one plain value per field (EBAY_APP_CLIENT_ID -> clientId,
 *     EBAY_APP_RU_NAME -> ruName, EBAY_APP_SANDBOX=true -> sandbox: true). Easier and
 *     safer to type on a phone, where JSON quotes get "smartened" by the keyboard.
 * A per-field value overrides the same field in the JSON.
 */
export async function getAppCredentials<T>(channel: string): Promise<T> {
  if (appCredentialsCache[channel]) return appCredentialsCache[channel] as T;
  const value = readAppCredentials(channel);
  if (!value) {
    const prefix = appCredentialsPrefix(channel);
    throw new Error(
      `Missing ${prefix}_APP_CREDENTIALS environment variable or ${prefix}_APP_<FIELD> variables (app credentials for "${channel}")`,
    );
  }
  appCredentialsCache = { ...appCredentialsCache, [channel]: value };
  return value as T;
}

function appCredentialsPrefix(channel: string): string {
  return channel.toUpperCase().replace(/-/g, "_");
}

/** EBAY_APP_RU_NAME -> ruName (the part after `{CHANNEL}_APP_`, in camelCase). */
function fieldNameOf(suffix: string): string {
  return suffix.toLowerCase().replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
}

/**
 * The channel's app credentials from both forms (see getAppCredentials), or null when
 * neither is set. Pure apart from reading `env`; never logs a value.
 */
export function readAppCredentials(
  channel: string,
  env: Record<string, string | undefined> = process.env,
): Record<string, unknown> | null {
  const prefix = appCredentialsPrefix(channel);
  const jsonVar = `${prefix}_APP_CREDENTIALS`;
  const raw = env[jsonVar];
  const fromJson = raw?.trim() ? parseAppCredentialsJson(jsonVar, raw) : null;

  const fromFields: Record<string, unknown> = {};
  const fieldPrefix = `${prefix}_APP_`;
  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith(fieldPrefix) || name === jsonVar) continue;
    const text = value?.trim();
    if (!text) continue;
    const suffix = name.slice(fieldPrefix.length);
    if (!/^[A-Z0-9]+(_[A-Z0-9]+)*$/.test(suffix)) continue;
    fromFields[fieldNameOf(suffix)] = text === "true" ? true : text === "false" ? false : text;
  }

  if (!fromJson && Object.keys(fromFields).length === 0) return null;
  return { ...(fromJson ?? {}), ...fromFields };
}

/**
 * Whether app credentials are configured for the channel, in either form -- and, when
 * `requiredField` is given, include that field (so settings entered ahead of the keys,
 * such as EBAY_APP_SANDBOX, don't make a channel look ready).
 */
export function hasAppCredentials(
  channel: string,
  env: Record<string, string | undefined> = process.env,
  requiredField?: string,
): boolean {
  let creds: Record<string, unknown> | null;
  try {
    creds = readAppCredentials(channel, env);
  } catch {
    return true; // set but malformed: report it where it is read, with the reason
  }
  if (!creds) return false;
  if (!requiredField) return true;
  const value = creds[requiredField];
  return typeof value === "string" && value.trim() !== "";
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
    parsed = JSON.parse(repairSmartQuotes(text));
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

/**
 * Phone keyboards and some editors turn the JSON's straight double quotes into “curly”
 * ones, which makes the value unparseable. Straightens them only when the text has no
 * straight double quote at all -- then every curly one must have been a JSON quote.
 */
function repairSmartQuotes(text: string): string {
  if (text.includes('"')) return text;
  return text.replace(/[\u201C\u201D\u201E\u201F\u2033\u2036\uFF02]/g, '"');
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

/** Which shops are connected to a site. Ids only, for planning how often to ask it: no shop is shown another's. */
export async function listConnectedTenantIds(db: Database, channel: string): Promise<Set<string>> {
  const rows = await db.selectDistinct({ tenantId: oauthConnections.tenantId }).from(oauthConnections).where(eq(oauthConnections.channel, channel));
  return new Set(rows.map((r) => r.tenantId));
}

/**
 * How many times longer than its plan's interval each shop waits between looks at its eBay
 * orders, so that all shops together stay inside eBay's calls a day (ebayCheckStretch). The
 * connected shops are only counted once there are enough shops for it to matter.
 */
export async function currentEbayCheckStretch(db: Database, shops: ReadonlyArray<{ id: string; plan: string }>): Promise<number> {
  if (ebayCheckStretch(shops.map((s) => s.plan)) === 1) return 1;
  const connected = await listConnectedTenantIds(db, "ebay");
  return ebayCheckStretch(shops.filter((s) => connected.has(s.id)).map((s) => s.plan));
}

export async function listConnectedAccountIds(db: Database, tenantId: string, channel: string): Promise<string[]> {
  const rows = await db
    .select({ externalAccountId: oauthConnections.externalAccountId })
    .from(oauthConnections)
    .where(and(eq(oauthConnections.tenantId, tenantId), eq(oauthConnections.channel, channel)));
  return rows.map((r) => r.externalAccountId);
}
