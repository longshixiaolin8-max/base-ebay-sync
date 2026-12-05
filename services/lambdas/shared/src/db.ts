import { createDbClient, createDbIdempotencyStore, type Database } from "@ai-ec/db";
import { getDbConfig } from "./env.js";

let cachedDb: Database | undefined;

/** Reuses the client across warm invocations of a serverless function. The connection
 *  string should point at Supabase's transaction-mode pooler (Supavisor) in this kind of
 *  environment, which hands back a pooled connection per query rather than holding one
 *  TCP connection open per warm instance indefinitely. */
export function getDb(): Database {
  if (!cachedDb) {
    cachedDb = createDbClient(getDbConfig());
  }
  return cachedDb;
}

export function getIdempotencyStore(tenantId: string) {
  return createDbIdempotencyStore(getDb(), tenantId);
}
