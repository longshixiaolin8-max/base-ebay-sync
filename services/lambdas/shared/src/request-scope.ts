import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Per-request resource scope for Cloudflare Workers. A Worker may not reuse an I/O object
 * -- here, postgres.js's TCP socket -- from one request in another, so on Workers the DB
 * client has to live and die with the request. The Worker entry (apps/admin/worker.ts)
 * runs every fetch and scheduled event inside runInRequestScope(); getDb() then hands out
 * one client per request, and the scope closes it at the end.
 *
 * The scope also counts the request's outbound fetches ("subrequests"). The Workers Free
 * plan allows 50 external subrequests per invocation; the 51st fetch throws. Every loop
 * whose fetch count grows with tenants, products or orders checks subrequestBudget() and
 * hands the rest of its work to a follow-up invocation instead of failing half-way
 * (see docs/commerce-os/CAPACITY-WORKERS.md, "Subrequest budget").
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
  /** Outbound fetches made so far in this request. */
  subrequests: number;
}

const SCOPE_KEY = Symbol.for("ai-ec.requestScope");
const FETCH_PATCHED_KEY = Symbol.for("ai-ec.fetchCountsSubrequests");

/** Workers Free: 50 external subrequests per invocation. Override with SUBREQUEST_LIMIT
 *  (e.g. on Workers Paid). */
export const DEFAULT_SUBREQUEST_LIMIT = 50;
/** Kept back from the limit for what is not a counted fetch() but may still count
 *  (the Postgres TCP socket) and for one last error report. */
export const SUBREQUEST_RESERVE = 4;

function storage(): AsyncLocalStorage<RequestScope> {
  const g = globalThis as unknown as Record<symbol, AsyncLocalStorage<RequestScope> | undefined>;
  return (g[SCOPE_KEY] ??= new AsyncLocalStorage<RequestScope>());
}

export function currentRequestScope(): RequestScope | undefined {
  return storage().getStore();
}

/** Counts one outbound request against the current scope (no-op outside a scope). The
 *  patched global fetch calls this; tests call it to simulate fetches. */
export function noteSubrequest(): void {
  const scope = currentRequestScope();
  if (scope) scope.subrequests += 1;
}

/**
 * Wraps globalThis.fetch once so every fetch -- adapters, fetchWithRetry's retries, SDKs --
 * is counted in the scope it runs in. Bare `fetch(...)` resolves the global at call time, so
 * code that imported nothing special is covered.
 */
function countFetches(): void {
  const g = globalThis as unknown as Record<symbol, boolean | undefined> & { fetch?: typeof fetch };
  if (g[FETCH_PATCHED_KEY] || typeof g.fetch !== "function") return;
  const original = g.fetch.bind(globalThis);
  g.fetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    noteSubrequest();
    return original(input, init);
  }) as typeof fetch;
  g[FETCH_PATCHED_KEY] = true;
}

function subrequestLimit(): number {
  const raw = typeof process !== "undefined" ? process.env?.SUBREQUEST_LIMIT : undefined;
  const parsed = raw ? Number(raw) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_SUBREQUEST_LIMIT;
}

export interface SubrequestBudget {
  used: number;
  /** Fetches this request may still make, after the reserve. Infinity outside a request
   *  scope (Node, tests): only a Worker invocation has this limit. */
  remaining: number;
}

export function subrequestBudget(): SubrequestBudget {
  const scope = currentRequestScope();
  if (!scope) return { used: 0, remaining: Infinity };
  return { used: scope.subrequests, remaining: Math.max(0, subrequestLimit() - SUBREQUEST_RESERVE - scope.subrequests) };
}

/** True when at least `needed` more fetches fit in this request. */
export function hasSubrequestBudget(needed: number): boolean {
  return subrequestBudget().remaining >= needed;
}

export async function runInRequestScope<T>(fn: () => Promise<T>): Promise<T> {
  countFetches();
  const scope: RequestScope = { closers: [], subrequests: 0 };
  try {
    return await storage().run(scope, fn);
  } finally {
    await Promise.all(scope.closers.map((close) => close().catch(() => undefined)));
  }
}
