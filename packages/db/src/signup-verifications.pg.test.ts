import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbClient, type Database } from "./client.js";
import { findAuthUserIdByEmail } from "./signup-verifications.js";

/**
 * Real-Postgres test (skipped without DATABASE_URL, always run in CI). CI's Postgres has no
 * Supabase `auth` schema, so this creates the few `auth.users` columns the lookup reads --
 * only if they're missing, never touching a real Supabase table.
 */
const DATABASE_URL = process.env.DATABASE_URL;

describe.skipIf(!DATABASE_URL)("findAuthUserIdByEmail (real Postgres)", () => {
  let db: Database;
  const suffix = randomUUID().slice(0, 8);
  const live = { id: randomUUID(), email: `Owner-${suffix}@Example.com` };
  const deleted = { id: randomUUID(), email: `gone-${suffix}@example.com` };
  const sso = { id: randomUUID(), email: `sso-${suffix}@example.com` };

  beforeAll(async () => {
    db = createDbClient({ connectionString: DATABASE_URL! });
    await db.execute(sql`create schema if not exists auth`);
    await db.execute(sql`
      create table if not exists auth.users (
        id uuid primary key,
        email text,
        deleted_at timestamptz,
        is_sso_user boolean not null default false
      )
    `);
    await db.execute(sql`
      insert into auth.users (id, email, deleted_at, is_sso_user) values
        (${live.id}, ${live.email}, null, false),
        (${deleted.id}, ${deleted.email}, now(), false),
        (${sso.id}, ${sso.email}, null, true)
    `);
  });

  afterAll(async () => {
    if (!db) return;
    await db.execute(sql`delete from auth.users where id in (${live.id}, ${deleted.id}, ${sso.id})`);
  });

  it("finds a live account case-insensitively", async () => {
    expect(await findAuthUserIdByEmail(db, `owner-${suffix}@example.com`)).toBe(live.id);
  });

  it("ignores deleted and SSO-only accounts, and unknown addresses", async () => {
    expect(await findAuthUserIdByEmail(db, deleted.email)).toBeUndefined();
    expect(await findAuthUserIdByEmail(db, sso.email)).toBeUndefined();
    expect(await findAuthUserIdByEmail(db, `nobody-${suffix}@example.com`)).toBeUndefined();
  });
});
