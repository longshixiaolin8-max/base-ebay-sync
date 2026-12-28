import {
  claimWebhookEvent,
  completeWebhookEvent,
  failWebhookEvent,
  findTenantByStripeCustomerId,
  getTenantContact,
  markTenantActive,
  markTenantCanceledWithGrace,
  markTenantPastDue,
  type Database,
} from "@ai-ec/db";
import {
  createStripeClient,
  getAppCredentials,
  getDb,
  requireCloudFrontOrigin,
  emitSecurityDenialMetric,
  resolvePlanFromPriceId,
  sendEmail,
  type StripeAppCredentials,
} from "@ai-ec/lambda-shared";
import type Stripe from "stripe";
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from "aws-lambda";

function json(statusCode: number, body: unknown): APIGatewayProxyResultV2 {
  return { statusCode, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

/** The day in Japan, as 2027/2/1: every shop is there, and a UTC date is the day before until 9:00. */
const jstDate = (d: Date) => d.toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo" });

type BillingNoticeKind = "past_due" | "canceled_grace";

function billingNoticeContent(kind: BillingNoticeKind, tenantName: string, gracePeriodEndsAt?: Date): { subject: string; bodyText: string } {
  if (kind === "past_due") {
    return {
      subject: "【BASE eBay Sync】お支払いに失敗しました",
      bodyText: `${tenantName} 様\n\nご登録のお支払い方法での決済に失敗しました。管理画面の「プラン・各種設定」から、お支払い方法を更新してください。\n\n既存の出品・在庫同期は引き続き稼働していますが、お支払いが確認できない状態が続くと、いずれ制限される場合があります。`,
    };
  }
  const untilText = gracePeriodEndsAt ? jstDate(gracePeriodEndsAt) : "";
  return {
    subject: "【BASE eBay Sync】解約の手続きが終わりました",
    bodyText: `${tenantName} 様\n\n解約の手続きが終わりました。このサービスから eBay に出した商品は、在庫が合わないまま売れないように、これから順に取り下げます。BASE のお店と商品はそのままです。\n\n画面を見ることと、CSV の書き出しは${untilText ? `${untilText}まで` : "しばらくの間"}できます。\n\nもう一度使うときは、管理画面の「プラン・各種設定」から契約し直せます。`,
  };
}

/**
 * Fires after the tenant-status mutation has already committed -- never inside the same
 * db.transaction() as the mutation itself, since a slow/failing SES call must never roll
 * back (or delay completing) the actual billing state change or webhook ack. Always
 * caught by the caller: a delivery failure here is logged and otherwise ignored, matching
 * every other notification type in this codebase (see packages/db/src/tenants.ts's own
 * "persisted but not necessarily delivered" framing) -- Stripe's own retry/dashboard is
 * the durable record of the billing event itself, this is a best-effort courtesy email.
 */
async function sendBillingNoticeEmail(
  db: Database,
  tenantId: string,
  kind: BillingNoticeKind,
  gracePeriodEndsAt?: Date,
): Promise<void> {
  const contact = await getTenantContact(db, tenantId);
  if (!contact || !contact.contactEmail || !contact.notificationPreferences.billingNotice) return;
  const { subject, bodyText } = billingNoticeContent(kind, contact.name, gracePeriodEndsAt);
  await sendEmail({ to: contact.contactEmail, subject, bodyText });
}

/** Money trouble only the operator can act on, and Stripe's screen is the only place to act. */
async function tellOperator(subject: string, lines: string[]): Promise<void> {
  const to = process.env.OPERATOR_EMAIL;
  if (to) await sendEmail({ to, subject: `【BASE eBay Sync 運営】${subject}`, bodyText: lines.join("\n") });
}

type BillingTenant = NonNullable<Awaited<ReturnType<typeof findTenantByStripeCustomerId>>>;

/**
 * True when the event is about a subscription other than the one this shop runs on: a second
 * one paid by mistake, or the old one of a shop that came back. Its end or failed payment must
 * not stop a shop whose own subscription is paid.
 */
function isAnotherSubscription(tenant: BillingTenant, subscriptionId: string | null | undefined): boolean {
  const running = tenant.status === "active" || tenant.status === "past_due";
  return running && !!subscriptionId && !!tenant.stripeSubscriptionId && tenant.stripeSubscriptionId !== subscriptionId;
}

const idOf = (x: string | { id: string } | null | undefined) => (typeof x === "string" ? x : x?.id);

/**
 * POST /webhooks/stripe -- public, like /webhooks/ebay/notifications: no Cognito session
 * exists on this call, so authenticity relies entirely on Stripe's own signature (verified
 * below via the stored webhook signing secret), not this route's auth gate.
 */
export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  const cloudFrontRejection = requireCloudFrontOrigin(event);
  if (cloudFrontRejection) return cloudFrontRejection;

  const signatureHeader = event.headers?.["stripe-signature"] ?? event.headers?.["Stripe-Signature"];
  if (!signatureHeader) {
    emitSecurityDenialMetric("stripe_signature_invalid");
    return json(400, { error: "missing_signature" });
  }

  const rawBody = event.isBase64Encoded && event.body ? Buffer.from(event.body, "base64") : (event.body ?? "");

  const creds = await getAppCredentials<StripeAppCredentials>("stripe");
  const stripe = createStripeClient(creds);

  let stripeEvent: Stripe.Event;
  try {
    stripeEvent = stripe.webhooks.constructEvent(rawBody, signatureHeader, creds.webhookSigningSecret);
  } catch (err) {
    emitSecurityDenialMetric("stripe_signature_invalid");
    console.warn("stripe-webhook: signature verification failed, ignoring delivery");
    return json(400, { error: "invalid_signature" });
  }

  const db = getDb();

  // Inbox pattern: claiming a delivery ("safe to start on it") and completing it ("the
  // billing mutation it describes actually committed") are deliberately different states.
  // Previously these were the same INSERT -- a crash or throw anywhere after that single
  // claim (e.g. a transient DB error mid-mutation) left the row looking claimed forever,
  // and Stripe's own retry of that exact event would be met with an immediate "duplicate,
  // 200 OK" that never actually applied the tenant status change it described.
  const claim = await claimWebhookEvent(db, "stripe", stripeEvent.id);
  if (!claim.claimed) {
    if (claim.status === "completed") {
      return json(200, { received: true, duplicate: true });
    }
    // Another invocation's claim is still within its staleness window -- neither a
    // duplicate to ack nor safe to reprocess concurrently. A non-2xx here just means Stripe
    // tries again shortly, by which point that invocation will have finished (completed or
    // failed-and-reclaimable).
    return json(409, { error: "event_already_processing" });
  }

  // Stripe's own event timestamp (unix seconds), not this Lambda's clock -- lets
  // markTenant*'s out-of-order guard tell a stale, replayed event from a genuinely newer
  // one regardless of delivery order.
  const eventCreatedAt = new Date(stripeEvent.created * 1000);

  // Set inside the transaction below ONLY when a mark* call actually applied (not stale/
  // no-op'd) a past_due or canceled_grace transition -- read back after the transaction
  // commits to decide whether to send a billing-notice email. Never set for markTenantActive:
  // a "payment succeeded"/reactivation email isn't part of this round's scope.
  let billingNotice: { tenantId: string; kind: BillingNoticeKind; gracePeriodEndsAt?: Date } | null = null;
  let operatorNotice: { subject: string; lines: string[] } | null = null;
  const secondSubscription = (tenantId: string, kept: string | null, other: string) => ({
    subject: "同じお店に契約が2つあります",
    lines: [
      "同じお店の契約が2つ有効です。二重に請求されるので、Stripe の画面で片方を解約し、余分に受け取った分を返金してください。",
      "",
      `お店の番号: ${tenantId}`,
      `使っている契約: ${kept ?? "(不明)"}`,
      `もう1つの契約: ${other}`,
    ],
  });

  try {
    // Every mutation this event can cause, plus marking it completed, commits atomically --
    // if the mutation succeeds but marking-completed somehow doesn't (or vice versa), the
    // whole thing rolls back and the claim above is left at status "processing", where
    // catch below still gets to mark it "failed" and reclaimable.
    await db.transaction(async (tx) => {
      switch (stripeEvent.type) {
        case "checkout.session.completed": {
          const session = stripeEvent.data.object as Stripe.Checkout.Session;
          const tenantId = session.metadata?.tenantId;
          const customerId = typeof session.customer === "string" ? session.customer : session.customer?.id;
          const subscriptionId = typeof session.subscription === "string" ? session.subscription : session.subscription?.id;
          const running = customerId ? await findTenantByStripeCustomerId(tx, customerId) : undefined;
          if (running && subscriptionId && isAnotherSubscription(running, subscriptionId)) {
            operatorNotice = secondSubscription(running.id, running.stripeSubscriptionId, subscriptionId);
          } else if (tenantId && customerId && subscriptionId) {
            // The Checkout Session event payload never carries the subscription's price
            // (only its id), so resolving which plan was actually paid for needs this one
            // extra retrieve -- the subscription's own price id is what Stripe actually
            // charges, never trusted from client-supplied metadata.
            const subscription = await stripe.subscriptions.retrieve(subscriptionId);
            const priceId = subscription.items?.data?.[0]?.price?.id;
            const plan = priceId ? resolvePlanFromPriceId(creds, priceId) : undefined;
            await markTenantActive(tx, tenantId, { stripeCustomerId: customerId, stripeSubscriptionId: subscriptionId, plan }, eventCreatedAt);
          }
          break;
        }
        case "customer.subscription.updated": {
          const subscription = stripeEvent.data.object as Stripe.Subscription;
          const customerId = typeof subscription.customer === "string" ? subscription.customer : subscription.customer.id;
          const tenant = await findTenantByStripeCustomerId(tx, customerId);
          if (tenant && !isAnotherSubscription(tenant, subscription.id)) {
            if (subscription.status === "active" || subscription.status === "trialing") {
              // Unlike checkout.session.completed, this event's own subscription object
              // already carries its current price -- e.g. after a plan switch via the
              // Stripe customer portal -- so no extra API call is needed to resolve plan.
              const priceId = subscription.items?.data?.[0]?.price?.id;
              const plan = priceId ? resolvePlanFromPriceId(creds, priceId) : undefined;
              await markTenantActive(tx, tenant.id, { stripeCustomerId: customerId, stripeSubscriptionId: subscription.id, plan }, eventCreatedAt);
            } else if (subscription.status === "past_due" || subscription.status === "unpaid") {
              const applied = await markTenantPastDue(tx, tenant.id, eventCreatedAt);
              if (applied) billingNotice = { tenantId: tenant.id, kind: "past_due" };
            } else if (subscription.status === "canceled") {
              const result = await markTenantCanceledWithGrace(tx, tenant.id, eventCreatedAt);
              if (result.applied) billingNotice = { tenantId: tenant.id, kind: "canceled_grace", gracePeriodEndsAt: result.gracePeriodEndsAt };
            }
          }
          break;
        }
        case "customer.subscription.deleted": {
          const subscription = stripeEvent.data.object as Stripe.Subscription;
          const customerId = typeof subscription.customer === "string" ? subscription.customer : subscription.customer.id;
          const tenant = await findTenantByStripeCustomerId(tx, customerId);
          if (tenant && !isAnotherSubscription(tenant, subscription.id)) {
            const result = await markTenantCanceledWithGrace(tx, tenant.id, eventCreatedAt);
            if (result.applied) billingNotice = { tenantId: tenant.id, kind: "canceled_grace", gracePeriodEndsAt: result.gracePeriodEndsAt };
          }
          break;
        }
        case "invoice.payment_failed": {
          const invoice = stripeEvent.data.object as Stripe.Invoice;
          const customerId = typeof invoice.customer === "string" ? invoice.customer : invoice.customer?.id;
          if (customerId) {
            const tenant = await findTenantByStripeCustomerId(tx, customerId);
            if (tenant && !isAnotherSubscription(tenant, idOf(invoice.parent?.subscription_details?.subscription))) {
              const applied = await markTenantPastDue(tx, tenant.id, eventCreatedAt);
              if (applied) billingNotice = { tenantId: tenant.id, kind: "past_due" };
            }
          }
          break;
        }
        // A cardholder told their bank the charge was wrong. Stripe takes the money and a fee at
        // once, and it stays lost unless evidence is sent before the date below.
        case "charge.dispute.created": {
          const dispute = stripeEvent.data.object as Stripe.Dispute;
          const due = dispute.evidence_details?.due_by;
          operatorNotice = {
            subject: "お支払いに異議の申し立てがありました",
            lines: [
              "カード会社を通して、お支払いの取り消しが求められています。Stripe の画面で内容を確かめ、期限までに返答してください。",
              "",
              `金額: ${dispute.amount.toLocaleString("ja-JP")} ${dispute.currency.toUpperCase()}(通貨の最小の単位)`,
              `理由: ${dispute.reason}`,
              `返答の期限: ${due ? jstDate(new Date(due * 1000)) : "Stripe の画面で確かめてください"}`,
              `番号: ${dispute.id}`,
            ],
          };
          break;
        }
        default:
          // Every other event type is intentionally ignored -- still a successfully
          // "processed" (no-op) delivery, so it's still marked completed below.
          break;
      }

      await completeWebhookEvent(tx, "stripe", stripeEvent.id);
    });
  } catch (err) {
    await failWebhookEvent(db, "stripe", stripeEvent.id, (err as Error).message);
    // Non-2xx so Stripe retries -- the claim above is now "failed" and reclaimable on that
    // retry, rather than permanently stuck at "processing" or falsely appearing "completed".
    return json(500, { error: "processing_failed" });
  }

  if (billingNotice) {
    // Deliberately outside the transaction (already committed above) and deliberately never
    // awaited into the response path's failure handling -- see sendBillingNoticeEmail's own
    // doc comment. Stripe already got the real outcome (the transaction committed); a
    // delivery failure here must never turn into a 500 that makes Stripe retry a billing
    // mutation that already, correctly, applied.
    const notice: { tenantId: string; kind: BillingNoticeKind; gracePeriodEndsAt?: Date } = billingNotice;
    await sendBillingNoticeEmail(db, notice.tenantId, notice.kind, notice.gracePeriodEndsAt).catch((err) => {
      console.error("stripe-webhook: failed to send billing notice email", (err as Error).message);
    });
  }

  if (operatorNotice) {
    const { subject, lines } = operatorNotice as { subject: string; lines: string[] };
    await tellOperator(subject, lines).catch((err: unknown) => console.error("stripe-webhook: operator notice not sent", (err as Error).message));
  }

  return json(200, { received: true });
}
