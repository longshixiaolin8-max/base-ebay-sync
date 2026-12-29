import { and, eq, inArray } from "drizzle-orm";
import type { Database } from "./client.js";
import { tenants } from "./schema.js";

export type TenantStatus = "trialing" | "pending_payment" | "active" | "past_due" | "canceled_grace" | "canceled";

/** The status the billing gate and the UI act on: the stored status, except that a
 *  'trialing' tenant whose trialEndsAt has passed reports 'trial_expired'. Derived on read
 *  so a trial ends exactly on time without any scheduled job flipping the column. */
export type EffectiveBillingStatus = TenantStatus | "trial_expired";

export function effectiveBillingStatus(
  row: { status: TenantStatus; trialEndsAt: Date | null },
  now: Date = new Date(),
): EffectiveBillingStatus {
  if (row.status === "trialing" && (!row.trialEndsAt || row.trialEndsAt.getTime() <= now.getTime())) {
    return "trial_expired";
  }
  return row.status;
}

/** Statuses whose tenant has never paid and may still start a subscription via Checkout. */
const UNPAID_SIGNUP_STATUSES: TenantStatus[] = ["trialing", "pending_payment"];

interface BillingWriteDb {
  select: Database["select"];
  update: Database["update"];
}

interface BillingStatusRow {
  plan: string;
  status: TenantStatus;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  name: string;
  gracePeriodEndsAt: Date | null;
  trialEndsAt: Date | null;
  lastBillingEventAt: Date | null;
}

/**
 * Creates the isolated tenant only after Supabase Auth accepted the public SignUp request.
 * Passing the pre-generated id lets the auth user's app_metadata.tenant_id claim and the
 * DB row be created as one compensatable saga rather than creating an unreferenced DB
 * tenant first.
 */
export async function createPendingTenant(
  db: Database,
  name: string,
  options?: { id?: string; contactEmail?: string; plan?: string; authUserId?: string },
): Promise<{ id: string }> {
  const [row] = await db
    .insert(tenants)
    .values({
      ...(options?.id ? { id: options.id } : {}),
      name,
      status: "pending_payment",
      ...(options?.contactEmail ? { contactEmail: options.contactEmail } : {}),
      ...(options?.authUserId ? { authUserId: options.authUserId } : {}),
      // Multi-tier commercial launch: persists the plan the signer actually chose (Starter/
      // Pro/etc, validated by the caller before this runs), not just whatever price the
      // first Stripe Checkout Session happened to use. Without this, a tenant whose initial
      // checkout-session creation fails after account creation (see signup's confirmSignup)
      // has nothing recorded anywhere about which tier they picked -- resuming payment later
      // through POST /admin/billing/checkout-session would otherwise have no better fallback
      // than hardcoding "standard", silently downgrading what they actually selected.
      ...(options?.plan ? { plan: options.plan } : {}),
    })
    .returning({ id: tenants.id });
  return row!;
}

/**
 * Public signup's tenant: usable immediately, with no card on file, until trialEndsAt. Payment
 * is only collected (via POST /admin/billing/checkout-session) when the tenant chooses to,
 * at the latest once the trial has ended and the billing gate starts blocking it.
 */
export async function createTrialTenant(
  db: Database,
  name: string,
  options: { id?: string; contactEmail?: string; plan?: string; authUserId?: string; trialEndsAt: Date },
): Promise<{ id: string }> {
  const [row] = await db
    .insert(tenants)
    .values({
      ...(options.id ? { id: options.id } : {}),
      name,
      status: "trialing",
      trialEndsAt: options.trialEndsAt,
      ...(options.contactEmail ? { contactEmail: options.contactEmail } : {}),
      ...(options.authUserId ? { authUserId: options.authUserId } : {}),
      ...(options.plan ? { plan: options.plan } : {}),
    })
    .returning({ id: tenants.id });
  return row!;
}

/** Compensation used only when public signup fails before any paid subscription exists. */
export async function deletePendingTenant(db: Database, tenantId: string): Promise<void> {
  await db.delete(tenants).where(and(eq(tenants.id, tenantId), inArray(tenants.status, UNPAID_SIGNUP_STATUSES)));
}

/**
 * Persists the Stripe customer as soon as it is created, before Checkout. Retrying email
 * confirmation/checkout therefore reuses one Stripe customer instead of leaking duplicates.
 */
export async function setPendingTenantStripeCustomerId(db: Database, tenantId: string, stripeCustomerId: string): Promise<void> {
  await db
    .update(tenants)
    .set({ stripeCustomerId })
    .where(and(eq(tenants.id, tenantId), inArray(tenants.status, UNPAID_SIGNUP_STATUSES)));
}

export async function getTenantBillingStatus(db: Database, tenantId: string): Promise<BillingStatusRow | undefined> {
  const [row] = await db
    .select({
      plan: tenants.plan,
      status: tenants.status,
      stripeCustomerId: tenants.stripeCustomerId,
      stripeSubscriptionId: tenants.stripeSubscriptionId,
      name: tenants.name,
      gracePeriodEndsAt: tenants.gracePeriodEndsAt,
      trialEndsAt: tenants.trialEndsAt,
      lastBillingEventAt: tenants.lastBillingEventAt,
    })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);
  return row as BillingStatusRow | undefined;
}

/**
 * Runs `work` while no other request changes this shop's contract. Two at once (a payment page
 * opened in two tabs, two Stripe notices) would each act on what was true before the other.
 * Rows that only point at the shop can still be added meanwhile.
 */
export async function withTenantLock<T>(db: Database, tenantId: string, work: (tx: Database) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).limit(1).for("no key update");
    return work(tx as unknown as Database);
  });
}

/** Holds the shop's row until the caller's transaction ends, so that a notice handled at the same moment waits and compares with this one. */
async function isStale(db: BillingWriteDb, tenantId: string, eventCreatedAt: Date): Promise<boolean> {
  const [row] = await db.select({ lastBillingEventAt: tenants.lastBillingEventAt }).from(tenants).where(eq(tenants.id, tenantId)).limit(1).for("no key update");
  return !!row?.lastBillingEventAt && row.lastBillingEventAt.getTime() > eventCreatedAt.getTime();
}

export async function markTenantActive(
  db: BillingWriteDb,
  tenantId: string,
  stripe: { stripeCustomerId: string; stripeSubscriptionId: string; plan?: string },
  eventCreatedAt: Date,
): Promise<boolean> {
  if (await isStale(db, tenantId, eventCreatedAt)) return false;
  await db
    .update(tenants)
    .set({
      status: "active",
      stripeCustomerId: stripe.stripeCustomerId,
      stripeSubscriptionId: stripe.stripeSubscriptionId,
      gracePeriodEndsAt: null,
      trialEndsAt: null,
      // Back after a cancellation: this contract's own end must be wound down again.
      marketplaceOffboardedAt: null,
      lastBillingEventAt: eventCreatedAt,
      // Multi-tier commercial launch: resolved from the subscription's actual Stripe Price
      // id (see resolvePlanFromPriceId), never from client-supplied metadata -- the price
      // id is what Stripe actually charges, so it's the only trustworthy source for which
      // plan this payment was really for. Optional so a caller that hasn't resolved a plan
      // (or doesn't need to touch it) leaves the tenant's existing plan untouched.
      ...(stripe.plan !== undefined ? { plan: stripe.plan } : {}),
    })
    .where(eq(tenants.id, tenantId));
  return true;
}

export async function markTenantPastDue(db: BillingWriteDb, tenantId: string, eventCreatedAt: Date): Promise<boolean> {
  if (await isStale(db, tenantId, eventCreatedAt)) return false;
  await db.update(tenants).set({ status: "past_due", lastBillingEventAt: eventCreatedAt }).where(eq(tenants.id, tenantId));
  return true;
}

export async function markTenantCanceledWithGrace(
  db: BillingWriteDb,
  tenantId: string,
  eventCreatedAt: Date,
  gracePeriodDays = 30,
): Promise<{ applied: boolean; gracePeriodEndsAt: Date }> {
  const gracePeriodEndsAt = new Date(eventCreatedAt.getTime() + gracePeriodDays * 24 * 60 * 60 * 1000);
  if (await isStale(db, tenantId, eventCreatedAt)) {
    return { applied: false, gracePeriodEndsAt };
  }
  await db
    .update(tenants)
    .set({ status: "canceled_grace", gracePeriodEndsAt, lastBillingEventAt: eventCreatedAt })
    .where(eq(tenants.id, tenantId));
  return { applied: true, gracePeriodEndsAt };
}

export async function markTenantMarketplaceOffboarded(db: Database, tenantId: string, offboardedAt = new Date()): Promise<void> {
  await db.update(tenants).set({ marketplaceOffboardedAt: offboardedAt }).where(eq(tenants.id, tenantId));
}

/** The shop of a Stripe customer, held until the caller's transaction ends (see isStale). */
export async function findTenantByStripeCustomerId(
  db: BillingWriteDb,
  stripeCustomerId: string,
): Promise<{ id: string; status: TenantStatus; stripeSubscriptionId: string | null } | undefined> {
  const [row] = await db
    .select({ id: tenants.id, status: tenants.status, stripeSubscriptionId: tenants.stripeSubscriptionId })
    .from(tenants)
    .where(eq(tenants.stripeCustomerId, stripeCustomerId))
    .limit(1)
    .for("no key update");
  return row as { id: string; status: TenantStatus; stripeSubscriptionId: string | null } | undefined;
}
