import { createDbClient, createDbIdempotencyStore, type Database } from "@ai-ec/db";
import { getDbConfig } from "./env.js";
import { currentRequestScope } from "./request-scope.js";

export {
  hasSubrequestBudget,
  noteSubrequest,
  runInRequestScope,
  subrequestBudget,
  type SubrequestBudget,
} from "./request-scope.js";

let cachedDb: Database | undefined;

/** Inside a request scope (Cloudflare Workers, see request-scope.ts): one client per
 *  request, closed when the request ends. Outside one (Node: tests, scripts, the old
 *  Vercel functions): one client reused across warm invocations. Either way the
 *  connection string should be Supabase's transaction-mode pooler (Supavisor), which
 *  hands back a pooled connection per query. */
export function getDb(): Database {
  const scope = currentRequestScope();
  if (scope) {
    if (!scope.db) {
      const db = createDbClient(getDbConfig());
      scope.db = db;
      scope.closers.push(() => db.$client.end({ timeout: 5 }));
    }
    return scope.db as Database;
  }
  if (!cachedDb) {
    cachedDb = createDbClient(getDbConfig());
  }
  return cachedDb;
}

export function getIdempotencyStore(tenantId: string) {
  return createDbIdempotencyStore(getDb(), tenantId);
}
