import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Per-request resource scope for Cloudflare Workers. A Worker may not reuse an I/O object
 * -- here, postgres.js's TCP socket -- from one request in another, so on Workers the DB
 * client has to live and die with the request. The Worker entry (apps/admin/worker.ts)
 * runs every fetch and scheduled event inside runInRequestScope(); getDb() then hands out
 * one client per request, and the scope closes it at the end.
 *
 * Deliberately import-free (beyond node:async_hooks) so the Worker entry can use it without
 * pulling the rest of lambda-shared into its own bundle. The storage lives on globalThis
 * under a registered symbol, not in a module variable: the Worker entry and the Next.js
 * server bundle each get their own copy of this module, and both must see one storage.
 */
export interface RequestScope {
  /** Closed when the request ends. */
  closers: Array<() => Promise<unknown>>;
  db?: unknown;
}

const SCOPE_KEY = Symbol.for("ai-ec.requestScope");

function storage(): AsyncLocalStorage<RequestScope> {
  const g = globalThis as unknown as Record<symbol, AsyncLocalStorage<RequestScope> | undefined>;
  return (g[SCOPE_KEY] ??= new AsyncLocalStorage<RequestScope>());
}

export function currentRequestScope(): RequestScope | undefined {
  return storage().getStore();
}

export async function runInRequestScope<T>(fn: () => Promise<T>): Promise<T> {
  const scope: RequestScope = { closers: [] };
  try {
    return await storage().run(scope, fn);
  } finally {
    await Promise.all(scope.closers.map((close) => close().catch(() => undefined)));
  }
}
