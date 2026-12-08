import { PLAN_CATALOG, type PlanId } from "./pricing-registry.js";

/**
 * Reverse Capacity Engineering: from a free-tier budget, how many tenants fit safely?
 *
 * Every number this produces is a MODEL ESTIMATE, not a measurement. The coefficients in
 * DEFAULT_COST_COEFFICIENTS are design assumptions until replaced by values measured under
 * load (docs/commerce-os/CAPACITY.md lists which ones are measured). Free-tier limits are
 * passed in, never hardcoded at call sites, so a change in a provider's pricing page is one
 * edit to FREE_TIER_LIMITS.
 */

export interface FreeTierLimits {
  workerRequestsPerDay: number;
  d1RowsReadPerDay: number;
  d1RowsWrittenPerDay: number;
  d1StorageBytes: number;
  d1SingleDatabaseBytes: number;
  queueOperationsPerDay: number;
}

/** Initial values from the V6.0 brief; re-verify against the providers' pricing pages. */
export const FREE_TIER_LIMITS: FreeTierLimits = {
  workerRequestsPerDay: 100_000,
  d1RowsReadPerDay: 5_000_000,
  d1RowsWrittenPerDay: 100_000,
  d1StorageBytes: 5 * 1024 ** 3,
  d1SingleDatabaseBytes: 500 * 1024 ** 2,
  queueOperationsPerDay: 10_000,
};

/** Normal operation must stay within this fraction of every free limit. */
export const DEFAULT_SAFETY_FRACTION = 0.7;

export type SyncStrategy =
  /** Every scheduled check of every tenant is its own queued job. */
  | "naive"
  /**
   * Scheduled checks run directly inside the cron invocation (no queue), several tenants
   * per invocation; only real work (new products, changes, orders) goes through the queue.
   */
  | "batched"
  /** Like batched, and the check interval stretches while a tenant has had no changes. */
  | "adaptive";

export interface TenantWorkload {
  /** New products registered per day. */
  newProductsPerDay: number;
  /** Stock/price change events per day. */
  changeEventsPerDay: number;
  ordersPerDay: number;
  imagesPerProduct: number;
}

export interface CapacityScenario {
  /** Tenants per plan. */
  tenants: Partial<Record<PlanId, number>>;
  workload: TenantWorkload;
  /** Scheduled check interval while the tenant is active. */
  syncIntervalMinutes: number;
  strategy: SyncStrategy;
}

export interface CostCoefficients {
  /** Queue operations per queued job: one write + one read + one delete/ack. */
  queueOpsPerJob: number;
  /** Tenants whose scheduled check shares one cron invocation (batched/adaptive). */
  tenantsPerCronInvocation: number;
  /** Messages a queue consumer invocation processes at once. */
  queueConsumerBatchSize: number;
  /**
   * Work items (new product, change, order) of one tenant carried in one queue message.
   * Queues bills per message (per 64KB), not per sendBatch call, so packing items into a
   * message is what actually reduces operations. 1 = one message per item.
   */
  workItemsPerMessage: number;
  /** For adaptive: hours per day a tenant is "busy" and checked at the base interval. */
  adaptiveActiveHoursPerDay: number;
  /** For adaptive: the interval used outside those hours. */
  adaptiveIdleIntervalMinutes: number;
  /** D1 rows read by one scheduled check (cursor + listing lookups for changed items only). */
  rowsReadPerCheck: number;
  rowsWrittenPerCheck: number;
  rowsReadPerNewProduct: number;
  /** product, inventory, listing x2, outbox, audit, usage counter. */
  rowsWrittenPerNewProduct: number;
  rowsReadPerChange: number;
  rowsWrittenPerChange: number;
  rowsReadPerOrder: number;
  rowsWrittenPerOrder: number;
  /** Admin UI requests per tenant per day (dashboard, lists). */
  uiRequestsPerTenantPerDay: number;
  rowsReadPerUiRequest: number;
  /** Bytes kept per product / order / audit entry (rows + indexes). Images are not stored. */
  bytesPerProduct: number;
  bytesPerOrder: number;
  bytesPerAuditEntry: number;
  auditEntriesPerJob: number;
}

export const DEFAULT_COST_COEFFICIENTS: CostCoefficients = {
  queueOpsPerJob: 3,
  tenantsPerCronInvocation: 10,
  queueConsumerBatchSize: 10,
  workItemsPerMessage: 1,
  adaptiveActiveHoursPerDay: 12,
  adaptiveIdleIntervalMinutes: 30,
  rowsReadPerCheck: 20,
  rowsWrittenPerCheck: 1,
  rowsReadPerNewProduct: 10,
  rowsWrittenPerNewProduct: 8,
  rowsReadPerChange: 10,
  rowsWrittenPerChange: 4,
  rowsReadPerOrder: 15,
  rowsWrittenPerOrder: 6,
  uiRequestsPerTenantPerDay: 100,
  rowsReadPerUiRequest: 60,
  // Measured 2026-12-08 on Postgres 16 with scripts/measure/row-bytes.sql (10,000 synthetic
  // products, heap + TOAST + indexes): product_master + inventory_master + 2 channel_listings
  // + ai_listing_draft = 2,771 B with compressible text, 6,258 B with random text. The
  // incompressible upper bound is used.
  bytesPerProduct: 6_300,
  // Measured order row 320-374 B; the rest is an allowance for the inventory_events /
  // processed_webhook_events rows an order also writes (not measured yet).
  bytesPerOrder: 1_024,
  // Measured 293-299 B.
  bytesPerAuditEntry: 300,
  auditEntriesPerJob: 1,
};

export interface DailyLoad {
  workerRequests: number;
  queueOperations: number;
  d1RowsRead: number;
  d1RowsWritten: number;
  /** New bytes of database storage per day (everything is kept; nothing is purged). */
  storageBytesAdded: number;
  scheduledChecks: number;
  queuedJobs: number;
}

function tenantCount(tenants: Partial<Record<PlanId, number>>): number {
  return Object.values(tenants).reduce((a, b) => a + (b ?? 0), 0);
}

/** Scheduled checks per tenant per day under a strategy. */
export function checksPerTenantPerDay(scenario: Pick<CapacityScenario, "syncIntervalMinutes" | "strategy">, c = DEFAULT_COST_COEFFICIENTS): number {
  const base = (24 * 60) / scenario.syncIntervalMinutes;
  if (scenario.strategy !== "adaptive") return base;
  const active = (c.adaptiveActiveHoursPerDay * 60) / scenario.syncIntervalMinutes;
  const idleInterval = Math.max(scenario.syncIntervalMinutes, c.adaptiveIdleIntervalMinutes);
  const idle = ((24 - c.adaptiveActiveHoursPerDay) * 60) / idleInterval;
  return active + idle;
}

export function dailyLoad(scenario: CapacityScenario, c: CostCoefficients = DEFAULT_COST_COEFFICIENTS): DailyLoad {
  const n = tenantCount(scenario.tenants);
  const w = scenario.workload;
  const checks = n * checksPerTenantPerDay(scenario, c);
  const workJobs = n * (w.newProductsPerDay + w.changeEventsPerDay + w.ordersPerDay);
  const workMessages = Math.ceil(workJobs / Math.max(1, c.workItemsPerMessage));
  const queuedJobs = scenario.strategy === "naive" ? checks + workJobs : workMessages;

  const cronInvocations =
    scenario.strategy === "naive" ? (24 * 60) / scenario.syncIntervalMinutes : Math.ceil(checks / c.tenantsPerCronInvocation);
  const consumerInvocations = Math.ceil(queuedJobs / c.queueConsumerBatchSize);
  const uiRequests = n * c.uiRequestsPerTenantPerDay;

  const d1RowsRead =
    checks * c.rowsReadPerCheck +
    n * (w.newProductsPerDay * c.rowsReadPerNewProduct + w.changeEventsPerDay * c.rowsReadPerChange + w.ordersPerDay * c.rowsReadPerOrder) +
    uiRequests * c.rowsReadPerUiRequest;
  const auditRows = queuedJobs * c.auditEntriesPerJob;
  const d1RowsWritten =
    checks * c.rowsWrittenPerCheck +
    n * (w.newProductsPerDay * c.rowsWrittenPerNewProduct + w.changeEventsPerDay * c.rowsWrittenPerChange + w.ordersPerDay * c.rowsWrittenPerOrder) +
    auditRows;

  return {
    workerRequests: Math.ceil(cronInvocations + consumerInvocations + uiRequests),
    queueOperations: Math.ceil(queuedJobs * c.queueOpsPerJob),
    d1RowsRead: Math.ceil(d1RowsRead),
    d1RowsWritten: Math.ceil(d1RowsWritten),
    storageBytesAdded: Math.ceil(n * (w.newProductsPerDay * c.bytesPerProduct + w.ordersPerDay * c.bytesPerOrder) + auditRows * c.bytesPerAuditEntry),
    scheduledChecks: Math.ceil(checks),
    queuedJobs: Math.ceil(queuedJobs),
  };
}

export type CapacityResource = "workerRequests" | "queueOperations" | "d1RowsRead" | "d1RowsWritten";

const RESOURCE_LIMIT: Record<CapacityResource, keyof FreeTierLimits> = {
  workerRequests: "workerRequestsPerDay",
  queueOperations: "queueOperationsPerDay",
  d1RowsRead: "d1RowsReadPerDay",
  d1RowsWritten: "d1RowsWrittenPerDay",
};

export interface UtilizationReport {
  /** Fraction of each daily free limit used (1 = 100%). */
  utilization: Record<CapacityResource, number>;
  /** The resource closest to its limit. */
  binding: CapacityResource;
  withinSafetyBudget: boolean;
}

export function utilization(load: DailyLoad, limits: FreeTierLimits = FREE_TIER_LIMITS, safety = DEFAULT_SAFETY_FRACTION): UtilizationReport {
  const entries = (Object.keys(RESOURCE_LIMIT) as CapacityResource[]).map((r) => [r, load[r] / limits[RESOURCE_LIMIT[r]]] as const);
  const util = Object.fromEntries(entries) as Record<CapacityResource, number>;
  const binding = entries.reduce((a, b) => (b[1] > a[1] ? b : a))[0];
  return { utilization: util, binding, withinSafetyBudget: util[binding] <= safety };
}

export interface MaxTenantsResult {
  maxTenants: number;
  /** The resource that runs out first at maxTenants + 1. */
  binding: CapacityResource | "storage";
  /** Daily load at maxTenants. */
  load: DailyLoad;
  /** Years until database storage reaches the safety fraction of the free storage, at maxTenants. */
  yearsUntilStorageFull: number;
}

/**
 * Largest tenant count, split by `planShare` (e.g. { standard: 0.7, pro: 0.3 }), whose daily
 * load stays within `safety` of every free limit. Storage is reported separately as a time
 * horizon, because it grows with history rather than with daily load.
 */
export function maxTenants(
  base: Omit<CapacityScenario, "tenants">,
  planShare: Partial<Record<PlanId, number>>,
  limits: FreeTierLimits = FREE_TIER_LIMITS,
  safety = DEFAULT_SAFETY_FRACTION,
  c: CostCoefficients = DEFAULT_COST_COEFFICIENTS,
  upperBound = 100_000,
): MaxTenantsResult {
  const scenarioFor = (n: number): CapacityScenario => ({
    ...base,
    tenants: Object.fromEntries(Object.entries(planShare).map(([plan, share]) => [plan, n * (share ?? 0)])) as Partial<Record<PlanId, number>>,
  });
  const fits = (n: number) => utilization(dailyLoad(scenarioFor(n), c), limits, safety).withinSafetyBudget;

  let lo = 0;
  let hi = upperBound;
  if (fits(hi)) lo = hi;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(mid)) lo = mid;
    else hi = mid - 1;
  }
  const load = dailyLoad(scenarioFor(lo), c);
  const binding = utilization(dailyLoad(scenarioFor(lo + 1), c), limits, safety).binding;
  const storageBudget = limits.d1StorageBytes * safety;
  const yearsUntilStorageFull = load.storageBytesAdded > 0 ? storageBudget / load.storageBytesAdded / 365 : Number.POSITIVE_INFINITY;
  return { maxTenants: lo, binding, load, yearsUntilStorageFull };
}

/** Peak managed products if every tenant fills its plan's limit. */
export function peakManagedProducts(tenants: Partial<Record<PlanId, number>>): number {
  return (Object.entries(tenants) as [PlanId, number][]).reduce((sum, [plan, n]) => sum + n * PLAN_CATALOG[plan].maxManagedProducts, 0);
}

/** Image bytes per day if images were kept on our own storage (they are not -- see docs). */
export function dailyImageBytes(tenants: number, workload: TenantWorkload, bytesPerImage = 300 * 1024): number {
  return tenants * workload.newProductsPerDay * workload.imagesPerProduct * bytesPerImage;
}

// ---------------------------------------------------------------------------------------
// V12 §3/§14: the decided stack is Cloudflare Workers + Supabase PostgreSQL, not D1. D1's
// per-row read/write quotas don't apply; Supabase's free plan instead caps database size
// and egress. Same daily load model, different binding resources.
// ---------------------------------------------------------------------------------------

export interface SupabaseStackLimits {
  workerRequestsPerDay: number;
  queueOperationsPerDay: number;
  dbBytes: number;
  egressBytesPerMonth: number;
}

/** Built from the provider registry so the numbers live in exactly one place. */
export function supabaseStackFreeLimits(registry: {
  cloudflareWorkersRequestsPerDay: { value: number };
  cloudflareQueuesOpsPerDay: { value: number };
  supabaseDbBytes: { value: number };
  supabaseUncachedEgressBytesPerMonth: { value: number };
}): SupabaseStackLimits {
  return {
    workerRequestsPerDay: registry.cloudflareWorkersRequestsPerDay.value,
    queueOperationsPerDay: registry.cloudflareQueuesOpsPerDay.value,
    dbBytes: registry.supabaseDbBytes.value,
    egressBytesPerMonth: registry.supabaseUncachedEgressBytesPerMonth.value,
  };
}

export interface SupabaseCostCoefficients {
  /** Average bytes leaving Postgres per row read (row payload + protocol overhead). */
  egressBytesPerRowRead: number;
  /** Bytes per admin UI request sent back to the browser through Workers (not DB egress,
   *  but counted conservatively in case responses are proxied from Supabase). */
  egressBytesPerUiRequest: number;
  /** Months of order/audit history kept before archiving, for the storage horizon. */
  historyMonthsRetained: number;
}

export const DEFAULT_SUPABASE_COEFFICIENTS: SupabaseCostCoefficients = {
  egressBytesPerRowRead: 400,
  egressBytesPerUiRequest: 0,
  historyMonthsRetained: 12,
};

export type SupabaseResource = "workerRequests" | "queueOperations" | "dbEgress" | "dbStorage";

export interface SupabaseUtilization {
  utilization: Record<SupabaseResource, number>;
  binding: SupabaseResource;
  withinSafetyBudget: boolean;
  /** Database bytes when every tenant fills its product limit and history is retained. */
  peakDbBytes: number;
  egressBytesPerMonth: number;
}

/**
 * Utilization of the Supabase stack for a scenario. Storage is evaluated at the worst case
 * the contracts allow -- every tenant at its plan's managed-product limit -- plus
 * `historyMonthsRetained` of orders and audit entries, because an admission decision has to
 * hold for the customer's whole contract, not just today's row count.
 */
export function supabaseUtilization(
  scenario: CapacityScenario,
  limits: SupabaseStackLimits,
  safety = DEFAULT_SAFETY_FRACTION,
  c: CostCoefficients = DEFAULT_COST_COEFFICIENTS,
  s: SupabaseCostCoefficients = DEFAULT_SUPABASE_COEFFICIENTS,
): SupabaseUtilization {
  const load = dailyLoad(scenario, c);
  const n = tenantCount(scenario.tenants);
  const egressPerMonth = (load.d1RowsRead * s.egressBytesPerRowRead + n * c.uiRequestsPerTenantPerDay * s.egressBytesPerUiRequest) * 30;
  const historyBytesPerDay = load.storageBytesAdded - n * scenario.workload.newProductsPerDay * c.bytesPerProduct;
  const peakDbBytes = peakManagedProducts(scenario.tenants) * c.bytesPerProduct + historyBytesPerDay * 30 * s.historyMonthsRetained;
  const util: Record<SupabaseResource, number> = {
    workerRequests: load.workerRequests / limits.workerRequestsPerDay,
    queueOperations: load.queueOperations / limits.queueOperationsPerDay,
    dbEgress: egressPerMonth / limits.egressBytesPerMonth,
    dbStorage: peakDbBytes / limits.dbBytes,
  };
  const binding = (Object.keys(util) as SupabaseResource[]).reduce((a, b) => (util[b] > util[a] ? b : a));
  return { utilization: util, binding, withinSafetyBudget: util[binding] <= safety, peakDbBytes, egressBytesPerMonth: egressPerMonth };
}

/** Largest tenant count, split by `planShare`, that fits the Supabase stack's free limits. */
export function maxTenantsSupabase(
  base: Omit<CapacityScenario, "tenants">,
  planShare: Partial<Record<PlanId, number>>,
  limits: SupabaseStackLimits,
  safety = DEFAULT_SAFETY_FRACTION,
  c: CostCoefficients = DEFAULT_COST_COEFFICIENTS,
  s: SupabaseCostCoefficients = DEFAULT_SUPABASE_COEFFICIENTS,
  upperBound = 1_000_000,
): { maxTenants: number; binding: SupabaseResource; atMax: SupabaseUtilization } {
  const scenarioFor = (n: number): CapacityScenario => ({
    ...base,
    tenants: Object.fromEntries(Object.entries(planShare).map(([plan, share]) => [plan, n * (share ?? 0)])) as Partial<Record<PlanId, number>>,
  });
  const fits = (n: number) => supabaseUtilization(scenarioFor(n), limits, safety, c, s).withinSafetyBudget;
  let lo = 0;
  let hi = upperBound;
  if (fits(hi)) lo = hi;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(mid)) lo = mid;
    else hi = mid - 1;
  }
  return {
    maxTenants: lo,
    binding: supabaseUtilization(scenarioFor(lo + 1), limits, safety, c, s).binding,
    atMax: supabaseUtilization(scenarioFor(lo), limits, safety, c, s),
  };
}

/** Stage 3 (Workers Paid + Supabase Pro) limits from the base fees' included amounts. */
export function supabaseStackPaidLimits(registry: {
  cloudflareWorkersPaidIncludedRequestsPerMonth: { value: number };
  cloudflareQueuesPaidIncludedOpsPerMonth: { value: number };
  supabaseProIncludedDbBytes: { value: number };
  supabaseProIncludedEgressBytesPerMonth: { value: number };
}): SupabaseStackLimits {
  return {
    workerRequestsPerDay: registry.cloudflareWorkersPaidIncludedRequestsPerMonth.value / 30,
    queueOperationsPerDay: registry.cloudflareQueuesPaidIncludedOpsPerMonth.value / 30,
    dbBytes: registry.supabaseProIncludedDbBytes.value,
    egressBytesPerMonth: registry.supabaseProIncludedEgressBytesPerMonth.value,
  };
}
