import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "./schema.js";

export interface DbConfig {
  /** A Postgres connection string (Supabase: use the transaction-pooler URL, port 6543,
   *  for serverless/edge runtimes -- a direct-connection URL works fine for long-lived
   *  processes like a local migration run). */
  connectionString: string;
}

/**
 * Supabase Postgres via a direct connection (drizzle-orm/postgres-js), replacing the old
 * Aurora Serverless v2 / RDS Data API setup. `prepare: false` is required when connecting
 * through Supabase's transaction-mode pooler (Supavisor/PgBouncer): transaction pooling
 * doesn't support session-level prepared statements, and the `postgres` driver prepares
 * every query by default.
 */
export function createDbClient(config: DbConfig) {
  const client = postgres(config.connectionString, { prepare: false });
  return drizzle(client, { schema });
}

export type Database = ReturnType<typeof createDbClient>;
export * from "./schema.js";
