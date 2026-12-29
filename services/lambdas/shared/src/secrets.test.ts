import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";

process.env.ENCRYPTION_MASTER_KEY = randomBytes(32).toString("base64");

const {
  deleteOAuthConnectionsByExternalAccount,
  deleteOAuthConnectionsForTenant,
  getAppCredentials,
  getValidAccessToken,
  parseAppCredentialsJson,
  readAppCredentials,
  hasAppCredentials,
  requireCredentialFields,
  saveOAuthToken,
} = await import("./secrets.js");

interface Row {
  tenantId: string;
  channel: string;
  externalAccountId: string;
  encryptedToken: string;
  expiresAt: Date;
}

/**
 * A tiny in-memory stand-in for the oauth_connections table. Real Drizzle `eq`/`and`
 * calls build opaque SQL AST nodes (not plain JS predicates), so this fake can't actually
 * evaluate the `where(...)` condition it's handed -- which column-level filtering is
 * Drizzle's own well-tested responsibility, not secrets.ts's business logic. Each test
 * below instead seeds `select`/`delete` with exactly the rows that condition is meant to
 * match, so what's under test here is secrets.ts's own logic: the encryption round-trip,
 * the refresh-on-expiry decision, and each function's return shape.
 */
function fakeDb(initialRows: Row[] = []) {
  const rows = [...initialRows];
  const db = {
    rows,
    // The lock itself is tried against a real Postgres (renew-at-once.pg.test.ts).
    transaction: (work: (tx: unknown) => unknown) => work(db),
    insert: () => ({
      values: (value: Row) => ({
        onConflictDoUpdate: async ({ set }: { set: Partial<Row> }) => {
          const existing = rows.find(
            (r) => r.tenantId === value.tenantId && r.channel === value.channel && r.externalAccountId === value.externalAccountId,
          );
          if (existing) Object.assign(existing, set);
          else rows.push(value);
        },
      }),
    }),
    select: () => ({
      from: () => ({
        where: () => ({
          limit: () => Object.assign(Promise.resolve([...rows]), { for: async () => [...rows] }),
        }),
      }),
    }),
    delete: () => ({
      where: () => ({
        returning: async () => {
          const removed = rows.splice(0, rows.length);
          return removed.map((r) => ({ tenantId: r.tenantId }));
        },
      }),
    }),
  };
  return db as never;
}

// Hyphens can never occur in the base64 ciphertext, so the "ciphertext doesn't contain
// the plaintext" check below can't fail by chance (it did with the old 2-letter "at").
const ACCESS_TOKEN = "plain-access-token";
const tokens = {
  accessToken: ACCESS_TOKEN,
  refreshToken: "rt",
  expiresAt: new Date("2099-01-01T00:00:00Z"),
  scope: "read_items",
};

const fakeAdapter = { channel: "ebay", refreshToken: async () => tokens } as never;

describe("saveOAuthToken / getValidAccessToken round-trip", () => {
  it("stores the token encrypted and reads it back decrypted", async () => {
    const db = fakeDb();
    await saveOAuthToken(db, "tenant-a", "ebay", "12345", tokens);

    const row = (db as unknown as { rows: Row[] }).rows[0]!;
    expect(row.encryptedToken).not.toContain(ACCESS_TOKEN); // ciphertext never contains the plaintext token
    expect(row.encryptedToken.split(".")).toHaveLength(3); // iv.authTag.ciphertext

    const accessToken = await getValidAccessToken(db, "tenant-a", fakeAdapter, "12345");
    expect(accessToken).toBe(ACCESS_TOKEN);
  });

  it("two different tenants with the same channel+externalAccountId get independent rows", async () => {
    const db = fakeDb();
    await saveOAuthToken(db, "tenant-a", "base", "default", tokens);
    await saveOAuthToken(db, "tenant-b", "base", "default", tokens);

    const rows = (db as unknown as { rows: Row[] }).rows;
    expect(rows).toHaveLength(2);
    expect(rows[0]!.tenantId).toBe("tenant-a");
    expect(rows[1]!.tenantId).toBe("tenant-b");
  });

  it("refreshes and re-persists a token within 5 minutes of expiry", async () => {
    const db = fakeDb();
    const expiringSoon = { ...tokens, expiresAt: new Date(Date.now() + 60_000) };
    await saveOAuthToken(db, "tenant-a", "ebay", "12345", expiringSoon);

    const refreshed = { ...tokens, accessToken: "new-at", expiresAt: new Date("2099-01-01T00:00:00Z") };
    const adapter = { channel: "ebay", refreshToken: async () => refreshed } as never;

    const accessToken = await getValidAccessToken(db, "tenant-a", adapter, "12345");
    expect(accessToken).toBe("new-at");

    const row = (db as unknown as { rows: Row[] }).rows[0]!;
    const stored = JSON.parse((await import("./crypto.js")).decrypt(row.encryptedToken)) as { accessToken: string };
    expect(stored.accessToken).toBe("new-at");
  });

  it("throws when no connection is stored", async () => {
    const db = fakeDb();
    await expect(getValidAccessToken(db, "tenant-a", fakeAdapter, "missing")).rejects.toThrow("No OAuth connection stored");
  });
});

describe("deleteOAuthConnectionsForTenant / deleteOAuthConnectionsByExternalAccount", () => {
  function row(tenantId: string, channel: string, externalAccountId: string): Row {
    return { tenantId, channel, externalAccountId, encryptedToken: "irrelevant", expiresAt: new Date() };
  }

  it("returns the deleted rows' tenantId and removes them", async () => {
    const db = fakeDb([row("tenant-a", "ebay", "1")]);

    const result = await deleteOAuthConnectionsForTenant(db, "tenant-a", "ebay");

    expect(result).toEqual([{ tenantId: "tenant-a" }]);
    expect((db as unknown as { rows: Row[] }).rows).toHaveLength(0);
  });

  it("is a no-op when the tenant has no connection for that channel", async () => {
    const db = fakeDb();
    const result = await deleteOAuthConnectionsForTenant(db, "tenant-a", "ebay");
    expect(result).toEqual([]);
  });

  it("deletes every connected tenant's row for the given external account", async () => {
    const db = fakeDb([row("tenant-a", "ebay", "ebay-user-123"), row("tenant-b", "ebay", "ebay-user-123")]);

    const result = await deleteOAuthConnectionsByExternalAccount(db, "ebay", "ebay-user-123");

    expect(result).toEqual([{ tenantId: "tenant-a" }, { tenantId: "tenant-b" }]);
    expect((db as unknown as { rows: Row[] }).rows).toHaveLength(0);
  });
});

describe("getAppCredentials", () => {
  // getAppCredentials caches successfully-resolved channels for the process lifetime, so
  // each case below uses its own channel name -- sharing one would let the first test's
  // cached result mask the second test's missing-env-var scenario entirely.

  it("parses the {CHANNEL}_APP_CREDENTIALS JSON env var", async () => {
    process.env.SIGNUP_OTP_APP_CREDENTIALS = JSON.stringify({ otpPepper: "a-very-long-pepper-value-here" });
    const creds = await getAppCredentials<{ otpPepper: string }>("signup-otp");
    expect(creds.otpPepper).toBe("a-very-long-pepper-value-here");
  });

  it("throws a clear error when the env var is missing", async () => {
    delete process.env.NEVER_SET_APP_CREDENTIALS;
    await expect(getAppCredentials("never-set")).rejects.toThrow("NEVER_SET_APP_CREDENTIALS");
  });
});

describe("parseAppCredentialsJson", () => {
  it("tolerates surrounding whitespace and one layer of wrapping quotes", () => {
    expect(parseAppCredentialsJson("X", '  {"a":"b"}\n')).toEqual({ a: "b" });
    expect(parseAppCredentialsJson("X", `'{"a":"b"}'`)).toEqual({ a: "b" });
    expect(parseAppCredentialsJson("X", `"{"a":"b"}"`)).toEqual({ a: "b" });
  });

  it("names the variable but never echoes secret values on invalid JSON", () => {
    let message = "";
    try {
      parseAppCredentialsJson("STRIPE_APP_CREDENTIALS", '{"secretKey":"sk_live_SECRET","priceId":"price_1"');
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain("STRIPE_APP_CREDENTIALS is not valid JSON");
    expect(message).not.toContain("sk_live_SECRET");
  });

  it("rejects non-object JSON", () => {
    expect(() => parseAppCredentialsJson("X", '"just a string"')).toThrow("must be a JSON object");
  });
});

describe("requireCredentialFields", () => {
  it("lists missing fields and present keys without values", () => {
    expect(() => requireCredentialFields("X", { secret_key: "sk_live_SECRET" }, ["secretKey", "priceId"])).toThrow(
      "X is missing required string field(s): secretKey, priceId (present keys: secret_key)",
    );
    expect(() => requireCredentialFields("X", { secretKey: "a", priceId: "b" }, ["secretKey", "priceId"])).not.toThrow();
  });
});

describe("readAppCredentials", () => {
  it("reads one plain value per field, in camelCase, with true/false as booleans", () => {
    expect(
      readAppCredentials("ebay", {
        EBAY_APP_CLIENT_ID: " cid ",
        EBAY_APP_CLIENT_SECRET: "sec",
        EBAY_APP_RU_NAME: "ru-name",
        EBAY_APP_WEBHOOK_VERIFICATION_TOKEN: "tok",
        EBAY_APP_SANDBOX: "true",
        EBAY_APP_EMPTY: "  ",
        BASE_APP_CLIENT_ID: "other channel",
      }),
    ).toEqual({ clientId: "cid", clientSecret: "sec", ruName: "ru-name", webhookVerificationToken: "tok", sandbox: true });
  });

  it("lets a per-field value override the same field of the JSON form", () => {
    expect(
      readAppCredentials("ebay", {
        EBAY_APP_CREDENTIALS: '{"clientId":"old","ruName":"r","sandbox":true}',
        EBAY_APP_CLIENT_ID: "new",
        EBAY_APP_SANDBOX: "false",
      }),
    ).toEqual({ clientId: "new", ruName: "r", sandbox: false });
  });

  it("maps a dashed channel name and returns null when nothing is set", () => {
    expect(readAppCredentials("signup-otp", { SIGNUP_OTP_APP_OTP_PEPPER: "p" })).toEqual({ otpPepper: "p" });
    expect(readAppCredentials("ebay", { EBAY_APP_CREDENTIALS: " " })).toBeNull();
    expect(hasAppCredentials("ebay", {})).toBe(false);
    expect(hasAppCredentials("ebay", { EBAY_APP_CREDENTIALS: "not json" })).toBe(true); // reported where read
    expect(hasAppCredentials("ebay", { EBAY_APP_SANDBOX: "true" }, "clientId")).toBe(false);
    expect(hasAppCredentials("ebay", { EBAY_APP_SANDBOX: "true", EBAY_APP_CLIENT_ID: "cid" }, "clientId")).toBe(true);
    expect(hasAppCredentials("ebay", { EBAY_APP_CREDENTIALS: '{"clientId":"cid"}' }, "clientId")).toBe(true);
  });

  it("repairs JSON whose quotes a phone keyboard turned into curly ones", () => {
    expect(parseAppCredentialsJson("X", "{\u201CclientId\u201D: \u201Ccid\u201D}")).toEqual({ clientId: "cid" });
    // Mixed quotes: the curly ones may be part of a value, so the text is left as it is.
    expect(parseAppCredentialsJson("X", '{"note":"\u201Cquoted\u201D"}')).toEqual({ note: "\u201Cquoted\u201D" });
  });
});
