import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { takeDailySlot } from "./api-rate.js";
import { createDbClient, type Database } from "./client.js";
import { getSignupVerification, takeCodeGuess, upsertSignupVerification } from "./signup-verifications.js";

/** A 6-digit code sent by mail stands only while guesses are few, also when they come all at once. */
const DATABASE_URL = process.env.DATABASE_URL;
const KEY = "password-reset code-guesses-test@example.com";

describe.skipIf(!DATABASE_URL)("guesses at a mailed code (real Postgres)", () => {
  let db: Database;
  const clear = async () => {
    await db.execute(sql`DELETE FROM signup_verifications WHERE email = ${KEY}`);
    await db.execute(sql`DELETE FROM api_rate_counters WHERE scope LIKE 'code-mail:guess-test%'`);
  };
  const send = () => upsertSignupVerification(db, { email: KEY, codeHash: "h", expiresAt: new Date(Date.now() + 600_000), resendAvailableAt: new Date() });

  beforeAll(() => {
    db = createDbClient({ connectionString: DATABASE_URL! });
  });
  beforeEach(async () => {
    await clear();
    await send();
  });
  afterAll(async () => {
    await clear();
    await db.$client.end();
  });

  it("lets five of a hundred sent at once be looked at", async () => {
    const taken = await Promise.all(Array.from({ length: 100 }, () => takeCodeGuess(db, KEY, 5)));
    expect(taken.filter((t) => t !== null)).toHaveLength(5);
    expect(taken.filter((t) => t !== null).sort()).toEqual([0, 1, 2, 3, 4]);
    expect((await getSignupVerification(db, KEY))!.attempts).toBe(5);
  });

  it("mails one address so many codes a day, also when they are asked for at once, and begins again the next day", async () => {
    const day = new Date("2026-12-01T03:00:00Z");
    const ask = (who: string, at = day) => takeDailySlot(db, `code-mail:guess-test-${who}`, 3, at);
    expect((await Promise.all(Array.from({ length: 20 }, () => ask("a")))).filter(Boolean)).toHaveLength(3);
    expect(await ask("b")).toBe(true);
    // 23:59 in Japan, then midnight.
    expect(await ask("a", new Date("2026-12-01T14:59:00Z"))).toBe(false);
    expect(await ask("a", new Date("2026-12-01T15:00:00Z"))).toBe(true);
  });

  it("takes none for an address no code was sent to", async () => {
    expect(await takeCodeGuess(db, `${KEY}.invalid`, 5)).toBeNull();
  });
});
