"use client";

import { useEffect, useRef, useState } from "react";
import { apiErrorText, apiGet, apiPatch, apiPost } from "@/lib/api-client";
import { billingErrorMessage } from "@/lib/billing-error-copy";
// Browser-safe subpath: the package root also exports node:crypto-based helpers.
import { PLAN_CATALOG, isPlanId, productLimitNoticeLevel, sellablePlanIds, type PlanId } from "@ai-ec/core/pricing";
import { likelyAddress } from "@/lib/email-typo";
import { formatStripeAmount, planLabel } from "@/lib/format";
import { contractLine, planChangeLines } from "@/lib/plan-change";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import { LoadFailed } from "@/components/Skeleton";
import { useToast } from "@/components/Toast";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import type { BillingDetails, BillingStatus, TenantInfo, UsageStatus } from "./types";
import { EbayFreeListingsRow } from "./EbayFreeListings";
import { UnsavedNote } from "./UnsavedNote";

const STATUS_LABEL: Record<BillingStatus["status"], string> = {
  trialing: "無料体験中",
  trial_expired: "無料体験終了",
  pending_payment: "決済待ち",
  active: "有効",
  past_due: "支払い失敗",
  canceled_grace: "解約済み(閲覧可能)",
  canceled: "解約済み",
};

/** Every plan tier this platform currently sells, in display order -- straight from the
 *  Pricing Registry (packages/core/src/pricing-registry.ts), the single source of truth for
 *  which plans exist, their prices and their limits. */
const AVAILABLE_PLANS = sellablePlanIds();

const STATUS_MESSAGE: Record<BillingStatus["status"], string | null> = {
  // Both trial messages need the actual end date and are built in the component below.
  trialing: null,
  trial_expired: null,
  pending_payment: "決済が完了していません。Stripeの決済画面で登録を完了してください。",
  active: null,
  past_due: "お支払いに失敗しました。下のボタンからお支払い方法を更新してください。",
  // canceled_grace's message is built dynamically below (it needs the actual end date);
  // this entry is unused but kept so the Record stays exhaustive over the status union.
  canceled_grace: null,
  canceled: "契約は終わっています。もう一度使うには、下のボタンから契約し直してください。",
};

/** Whole days left in a trial, rounded up so the last partial day still reads "1日". */
function trialDaysLeft(trialEndsAt: string): number {
  return Math.max(0, Math.ceil((new Date(trialEndsAt).getTime() - Date.now()) / 86_400_000));
}

function formatPrice(amount: number, currency: string, interval: string | null): string {
  const formatted = formatStripeAmount(amount, currency);
  return interval ? `${formatted} / ${interval === "month" ? "月" : interval === "year" ? "年" : interval}` : formatted;
}

/** What happens at 80% / 90% / 100% of the managed-product limit, and what to do about it. */
function ProductLimitNotice({ used, limit, plan }: { used: number; limit: number; plan: string }) {
  const level = productLimitNoticeLevel(used, limit);
  if (level === null) return null;
  const remaining = Math.max(0, limit - used);
  // The smallest plan you can actually buy that holds more products than the current limit.
  const next = AVAILABLE_PLANS.map((id) => PLAN_CATALOG[id])
    .filter((p) => p.id !== plan && p.maxManagedProducts > limit)
    .sort((a, b) => a.maxManagedProducts - b.maxManagedProducts)[0];
  const upgrade = next ? `${next.label}(${next.maxManagedProducts.toLocaleString("ja-JP")}件まで)へ変更するか、` : "";
  const message =
    level === 1
      ? `同時管理商品数が上限(${limit.toLocaleString("ja-JP")}件)に達したため、新しい商品は取り込まれません。${upgrade}売り切れた商品をアーカイブして枠を空けてください。販売中の商品はアーカイブできません。`
      : `同時管理商品数が上限の${Math.round(level * 100)}%に達しました(残り${remaining.toLocaleString("ja-JP")}件)。上限に達すると新しい商品は取り込まれません。`;
  return (
    <div className={`auth-callout${level >= 0.9 ? " warn" : ""}`} style={{ marginTop: "0.6rem" }} role={level === 1 ? "alert" : undefined}>
      <span>{message}</span>
    </div>
  );
}

export function UsageRow({ label, used, limit, unit = "" }: { label: string; used: number; limit: number; unit?: string }) {
  const ratio = limit > 0 ? Math.min(1, used / limit) : 0;
  const nearLimit = ratio >= 0.9;
  return (
    <div style={{ marginTop: "1rem" }}>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.85rem" }}>
        <span style={{ color: "var(--fg-muted)" }}>{label}</span>
        <span className={nearLimit ? "badge warn" : undefined}>
          {used.toLocaleString()}
          {unit} / {limit.toLocaleString()}
          {unit}
        </span>
      </div>
      <div style={{ marginTop: "0.35rem", height: 6, borderRadius: 3, background: "var(--neutral-soft)", overflow: "hidden" }}>
        <div style={{ width: `${ratio * 100}%`, height: "100%", background: nearLimit ? "var(--danger)" : "var(--accent)" }} />
      </div>
    </div>
  );
}

/** The address and what it is for: nothing else in this card changes how the service works. */
const TENANT_FIELDS = ["name", "address", "contactEmail"] as const;
type TenantForm = Pick<TenantInfo, (typeof TENANT_FIELDS)[number]>;
/** Stripe tells this service about the new plan a few seconds after it accepts the change. */
const PLAN_CHECKS = 10;
const PLAN_CHECK_MS = 2_000;
const HINT = { fontSize: "0.75rem", color: "var(--fg-subtle)", fontWeight: 400 } as const;
const formOf = ({ name, address, contactEmail }: TenantInfo): TenantForm => ({ name, address, contactEmail });

export default function PlanTab() {
  const { notify } = useToast();
  const [billing, setBilling] = useState<BillingStatus | null>(null);
  const [usage, setUsage] = useState<UsageStatus | null>(null);
  const [details, setDetails] = useState<BillingDetails | null>(null);
  const [tenant, setTenant] = useState<TenantInfo | null>(null);
  const [tenantForm, setTenantForm] = useState<TenantForm | null>(null);
  const [tenantFailed, setTenantFailed] = useState(false);
  const [savingTenant, setSavingTenant] = useState(false);
  const unsaved = tenant !== null && tenantForm !== null && TENANT_FIELDS.some((k) => (tenantForm[k] ?? "") !== (tenant[k] ?? ""));
  useUnsavedGuard(unsaved);
  const meant = likelyAddress(tenantForm?.contactEmail ?? "");
  const [loading, setLoading] = useState(true);
  const [openingPortal, setOpeningPortal] = useState(false);
  const [openingCheckout, setOpeningCheckout] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [changingPlan, setChangingPlan] = useState<PlanId | null>(null);
  const [confirmingPlan, setConfirmingPlan] = useState<PlanId | null>(null);
  /** Accepted by Stripe, and not yet the plan this service knows. */
  const [planOnTheWay, setPlanOnTheWay] = useState<PlanId | null>(null);
  const left = useRef(false);

  function loadTenant() {
    setTenantFailed(false);
    apiGet<TenantInfo>("/admin/tenant")
      .then((res) => {
        setTenant(res);
        setTenantForm(formOf(res));
      })
      .catch((err) => {
        setTenantFailed(true);
        notify(`テナント情報を読み込めませんでした: ${apiErrorText(err)}`);
      });
  }

  function loadUsageAndDetails() {
    return Promise.all([
      apiGet<UsageStatus>("/admin/usage").then(setUsage).catch(() => undefined),
      apiGet<BillingDetails>("/admin/billing/details").then(setDetails).catch(() => undefined),
    ]);
  }

  useEffect(() => {
    left.current = false;
    apiGet<BillingStatus>("/admin/billing/status")
      .then(setBilling)
      .catch((err) => notify(`請求情報を読み込めませんでした: ${apiErrorText(err)}`))
      .finally(() => setLoading(false));
    // /admin/usage and /admin/billing/details both sit behind the normal billing-active
    // gate -- an inactive tenant simply won't get these numbers, which is fine since the
    // status card above already explains why access is blocked.
    void loadUsageAndDetails();
    loadTenant();
    return () => {
      left.current = true;
    };
  }, []);

  async function openPortal() {
    setOpeningPortal(true);
    try {
      const { url } = await apiPost<{ url: string }>("/admin/billing/portal-session");
      window.location.href = url;
    } catch (err) {
      notify(billingErrorMessage(err, "Stripeポータルを開けませんでした。しばらくしてからもう一度お試しください。"));
      setOpeningPortal(false);
    }
  }

  async function changePlan(plan: PlanId) {
    setChangingPlan(plan);
    try {
      await apiPost("/admin/billing/change-plan", { plan });
    } catch (err) {
      notify(billingErrorMessage(err, "プラン変更に失敗しました。しばらくしてからもう一度お試しください。"));
      return;
    } finally {
      setChangingPlan(null);
    }
    setConfirmingPlan(null);
    setPlanOnTheWay(plan);
    // Stripe's customer.subscription.updated webhook is what stores the new plan. Until it has,
    // the old plan's name and price here would say that nothing happened.
    for (let i = 0; i < PLAN_CHECKS && !left.current; i++) {
      await new Promise((done) => setTimeout(done, PLAN_CHECK_MS));
      const now = await apiGet<BillingStatus>("/admin/billing/status").catch(() => null);
      if (now?.plan !== plan) continue;
      await loadUsageAndDetails();
      if (left.current) return;
      setBilling(now);
      setPlanOnTheWay(null);
      notify(`「${planLabel(plan)}」に変更しました。`, "success");
      return;
    }
  }

  async function resumeCheckout() {
    setOpeningCheckout(true);
    try {
      const { url } = await apiPost<{ url: string }>("/admin/billing/checkout-session");
      window.location.href = url;
    } catch (err) {
      notify(billingErrorMessage(err, "お支払い設定を再開できませんでした。しばらくしてからもう一度お試しください。"));
      setOpeningCheckout(false);
    }
  }

  async function cancelSubscription() {
    setCanceling(true);
    try {
      const result = await apiPost<{ cancelAtPeriodEnd: boolean; currentPeriodEnd: string | null }>("/admin/billing/cancel");
      notify(
        result.currentPeriodEnd
          ? `解約を予約しました。${new Date(result.currentPeriodEnd).toLocaleDateString("ja-JP")}まではご利用いただけます。`
          : "解約を予約しました。",
        "success",
      );
      setDetails((prev) => (prev?.subscription ? { ...prev, subscription: { ...prev.subscription, cancelAtPeriodEnd: true } } : prev));
      setConfirmingCancel(false);
    } catch (err) {
      notify(billingErrorMessage(err, "解約の予約に失敗しました。しばらくしてからもう一度お試しください。"));
    } finally {
      setCanceling(false);
    }
  }

  async function saveTenant() {
    if (!tenantForm) return;
    setSavingTenant(true);
    try {
      const updated = await apiPatch<TenantInfo>("/admin/tenant", tenantForm);
      setTenant(updated);
      // As it was stored: a full-width "＠" is now a plain one. What was typed meanwhile stays.
      setTenantForm((now) => (now === tenantForm ? formOf(updated) : now));
      notify("テナント情報を更新しました。", "success");
    } catch (err) {
      notify(`テナント情報の更新に失敗しました: ${apiErrorText(err)}`);
    } finally {
      setSavingTenant(false);
    }
  }

  if (loading) return <div className="card card-pad">読み込み中...</div>;

  const cameBack = billing?.status === "canceled" || billing?.status === "canceled_grace";
  const canStartContract = cameBack || billing?.status === "pending_payment" || billing?.status === "trialing" || billing?.status === "trial_expired";

  return (
    <div className="settings-grid">
      {tenantFailed && !tenant && (
        <Card>
          <LoadFailed what="テナント情報を" onRetry={loadTenant} />
        </Card>
      )}
      {tenant && tenantForm && (
        <Card>
          <h2 style={{ fontSize: "0.95rem", margin: "0 0 0.75rem" }}>テナント情報</h2>
          <label className="settings-field">
            事業者名
            <input value={tenantForm.name} onChange={(e) => setTenantForm({ ...tenantForm, name: e.target.value })} />
            <span style={HINT}>BASE の購入者に送る発送のお知らせにも、この名前が入ります。</span>
          </label>
          <label className="settings-field">
            所在地
            <input
              value={tenantForm.address ?? ""}
              onChange={(e) => setTenantForm({ ...tenantForm, address: e.target.value })}
              placeholder="未設定"
            />
          </label>
          <label className="settings-field">
            連絡先メールアドレス
            <input
              type="text"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              value={tenantForm.contactEmail ?? ""}
              onChange={(e) => setTenantForm({ ...tenantForm, contactEmail: e.target.value })}
              placeholder="未設定"
            />
            <span style={HINT}>売り越しや支払いのお知らせの宛先です。空欄だと届きません。</span>
          </label>
          {meant && (
            <p className="settings-disabled-note" style={{ background: "var(--warn-soft)" }}>
              <span>
                「{meant}」ではありませんか？{" "}
                <button type="button" className="secondary" onClick={() => setTenantForm({ ...tenantForm, contactEmail: meant })}>
                  直す
                </button>
              </span>
            </p>
          )}
          <div className="settings-form-actions">
            <button type="button" onClick={saveTenant} disabled={savingTenant}>
              {savingTenant ? "保存中..." : "保存"}
            </button>
            <UnsavedNote unsaved={unsaved} />
          </div>
        </Card>
      )}

      {billing && (
        <Card>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: "0.4rem" }}>
            <span style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
              <strong>{planLabel(billing.plan)}</strong>
              {billing.testMode && <Badge>デモ契約</Badge>}
            </span>
            <Badge tone={billing.status === "active" ? "ok" : "warn"}>{STATUS_LABEL[billing.status]}</Badge>
          </div>

          {details?.subscription?.priceAmount != null && details.subscription.priceCurrency && (
            <div style={{ marginTop: "0.75rem", fontSize: "1.1rem", fontWeight: 700 }}>
              {formatPrice(details.subscription.priceAmount, details.subscription.priceCurrency, details.subscription.priceInterval)}
            </div>
          )}
          {details?.subscription?.currentPeriodEnd && (
            <p style={{ margin: "0.3rem 0 0", fontSize: "0.82rem", color: "var(--fg-subtle)" }}>
              {details.subscription.cancelAtPeriodEnd ? "契約終了日" : details.subscription.trialEnd ? "無料期間終了日(初回請求日)" : "次回更新日"}:{" "}
              {new Date(details.subscription.currentPeriodEnd).toLocaleDateString("ja-JP")}
            </p>
          )}
          {details?.subscription?.trialEnd && !details.subscription.cancelAtPeriodEnd && (
            <div className="auth-callout" style={{ marginTop: "0.75rem" }}>
              <span>
                現在無料期間中です。{new Date(details.subscription.trialEnd).toLocaleDateString("ja-JP")}
                まではご利用料金は発生しません。それ以降は登録済みのお支払い方法へ自動的に請求されます。
              </span>
            </div>
          )}
          {details?.subscription?.cancelAtPeriodEnd && (
            <p style={{ margin: "0.3rem 0 0", fontSize: "0.82rem", color: "var(--warn)" }}>解約予約済みです。上記の日付でご利用が終了します。</p>
          )}
          {billing.status === "canceled_grace" && billing.gracePeriodEndsAt && (
            <div className="auth-callout warn" style={{ marginTop: "1rem" }}>
              <span>
                契約は終了しています。データの閲覧・CSVエクスポートは{new Date(billing.gracePeriodEndsAt).toLocaleDateString("ja-JP")}
                まで可能です。それ以降はアクセスできなくなります。もう一度使うには、下のボタンから契約し直してください。
              </span>
            </div>
          )}
          {billing.status === "trialing" && billing.trialEndsAt && (
            <div className="auth-callout" style={{ marginTop: "1rem" }}>
              <span>
                無料体験中です(残り{trialDaysLeft(billing.trialEndsAt)}日)。
                {new Date(billing.trialEndsAt).toLocaleDateString("ja-JP")}
                まで無料でご利用いただけます。それ以降も使い続けるには、お支払い方法の登録が必要です。今登録しても、無料期間が終わるまで請求は発生しません。
              </span>
            </div>
          )}
          {billing.status === "trial_expired" && (
            <div className="auth-callout warn" style={{ marginTop: "1rem" }}>
              <span>
                無料体験期間が
                {billing.trialEndsAt ? `${new Date(billing.trialEndsAt).toLocaleDateString("ja-JP")}に` : ""}
                終了しました。引き続きご利用いただくには、お支払い方法を登録してください。
              </span>
            </div>
          )}
          {STATUS_MESSAGE[billing.status] && (
            <p style={{ marginTop: "1rem", fontSize: "0.85rem", color: "var(--fg-muted)" }}>{STATUS_MESSAGE[billing.status]}</p>
          )}
          {canStartContract && isPlanId(billing.plan) && (
            <p style={{ margin: "1rem 0 0", fontSize: "0.85rem" }}>{contractLine(billing.plan, billing.status)}</p>
          )}
          {canStartContract ? (
            <button type="button" onClick={resumeCheckout} disabled={openingCheckout} style={{ marginTop: "1.25rem", width: "100%" }}>
              {openingCheckout
                ? "開いています..."
                : billing.status === "pending_payment"
                  ? "Stripeでお支払い設定を続ける"
                  : cameBack
                    ? "もう一度契約する"
                    : "お支払い方法を登録する"}
            </button>
          ) : (
            <button type="button" onClick={openPortal} disabled={openingPortal} style={{ marginTop: "1.25rem", width: "100%" }}>
              {openingPortal ? "開いています..." : "Stripeでお支払い方法を管理"}
            </button>
          )}
          {billing.status === "active" && (
            <div style={{ marginTop: "1rem", borderTop: "1px solid var(--border)", paddingTop: "0.75rem" }}>
              <p style={{ margin: "0 0 0.6rem", fontSize: "0.82rem", color: "var(--fg-muted)" }}>プランを変更</p>
              {planOnTheWay ? (
                <p role="status" className="settings-disabled-note">
                  <span>
                    「{planLabel(planOnTheWay)}」への変更を受け付けました。画面に出るまで1分ほどかかることがあります。変わらないときは、この画面を開き直してください。
                  </span>
                </p>
              ) : confirmingPlan && isPlanId(billing.plan) ? (
                <div
                  role="alertdialog"
                  aria-label={`${planLabel(confirmingPlan)}に変更しますか？`}
                  className="connection-card-confirm"
                  style={{ borderTop: 0, paddingTop: 0 }}
                >
                  <strong>{planLabel(confirmingPlan)}に変更しますか？</strong>
                  <ul>
                    {planChangeLines({
                      from: billing.plan,
                      to: confirmingPlan,
                      priceNow: details?.subscription?.priceCurrency === "jpy" ? details.subscription.priceAmount : null,
                      subscription: details?.subscription ?? null,
                      managedProducts: usage?.products.used ?? null,
                    }).map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                  <div style={{ display: "flex", gap: "0.6rem" }}>
                    <button type="button" className="secondary" onClick={() => setConfirmingPlan(null)} disabled={changingPlan !== null} style={{ flex: 1 }}>
                      やめる
                    </button>
                    <button type="button" onClick={() => changePlan(confirmingPlan)} disabled={changingPlan !== null} style={{ flex: 1 }}>
                      {changingPlan ? "変更中..." : "変更する"}
                    </button>
                  </div>
                </div>
              ) : (
                <div style={{ display: "grid", gap: "0.5rem" }}>
                  {AVAILABLE_PLANS.map((plan) =>
                    plan === billing.plan ? (
                      <p key={plan} style={{ margin: 0, fontSize: "0.85rem" }}>
                        いまのプラン: <strong>{planLabel(plan)}</strong>
                      </p>
                    ) : (
                      <button key={plan} type="button" className="secondary" onClick={() => setConfirmingPlan(plan)}>
                        {planLabel(plan)}(月{PLAN_CATALOG[plan].monthlyPriceJpy.toLocaleString("ja-JP")}円)に変更する
                      </button>
                    ),
                  )}
                </div>
              )}
            </div>
          )}

          {details?.paymentMethod && (
            <p style={{ marginTop: "1rem", fontSize: "0.85rem", borderTop: "1px solid var(--border)", paddingTop: "0.75rem" }}>
              {details.paymentMethod.brand.toUpperCase()} •••• {details.paymentMethod.last4}{" "}
              <span style={{ color: "var(--fg-subtle)" }}>
                有効期限 {details.paymentMethod.expMonth}/{details.paymentMethod.expYear}
              </span>
            </p>
          )}
          {details?.billingEmail && (
            <p style={{ margin: "0.75rem 0 0", fontSize: "0.8rem", color: "var(--fg-subtle)" }}>請求先メール: {details.billingEmail}</p>
          )}

          {billing.status === "active" && details?.subscription && !details.subscription.cancelAtPeriodEnd && (
            <div style={{ marginTop: "1rem", borderTop: "1px solid var(--border)", paddingTop: "0.75rem" }}>
              {!confirmingCancel ? (
                <button type="button" className="secondary" style={{ color: "var(--danger)", width: "100%" }} onClick={() => setConfirmingCancel(true)}>
                  契約を解約
                </button>
              ) : (
                <>
                  <p style={{ margin: "0 0 0.75rem", fontSize: "0.85rem" }}>
                    解約すると
                    {details.subscription.currentPeriodEnd
                      ? `次回更新日(${new Date(details.subscription.currentPeriodEnd).toLocaleDateString("ja-JP")})`
                      : "次回更新日"}
                    にご利用が終了します。それまでは引き続きご利用いただけます。終わったあと、このサービスから eBay
                    に出した商品は順に取り下げます。BASE のお店と商品はそのままです。
                  </p>
                  <div style={{ display: "flex", gap: "0.6rem" }}>
                    <button type="button" className="secondary" onClick={() => setConfirmingCancel(false)} style={{ flex: 1 }}>
                      やめる
                    </button>
                    <button type="button" onClick={cancelSubscription} disabled={canceling} style={{ flex: 1, background: "var(--danger)" }}>
                      {canceling ? "処理中..." : "解約する"}
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </Card>
      )}

      {usage && (
        <Card>
          <h2 style={{ fontSize: "0.95rem", margin: 0 }}>利用状況</h2>
          <UsageRow label="同時管理商品数" used={usage.products.used} limit={usage.products.limit} />
          <ProductLimitNotice used={usage.products.used} limit={usage.products.limit} plan={billing?.plan ?? "standard"} />
          <UsageRow label="AI商品処理(今月)" used={usage.aiGenerations.used} limit={usage.aiGenerations.limit} />
          {usage.aiGenerationsToday && (
            <UsageRow label="AI商品処理(今日)" used={usage.aiGenerationsToday.used} limit={usage.aiGenerationsToday.limit} />
          )}
          {usage.aiCost && usage.aiCost.budgetJpy > 0 && (
            // Shown as a share of the plan's AI allowance, not as yen: the budget is the
            // platform's cost ceiling, not a price the customer pays.
            <>
              <UsageRow
                label="AI利用枠(今月)"
                used={Math.min(100, Math.round((usage.aiCost.usedJpy / usage.aiCost.budgetJpy) * 100))}
                limit={100}
                unit="%"
              />
              <p style={{ margin: "0.25rem 0 0", fontSize: "0.78rem", color: "var(--fg-muted)" }}>
                写真からの下書きなど、AI を多く使う処理ほど早く増えます。100%になると、回数が残っていても来月1日まで AI は止まります。在庫と注文の同期は止まりません。
              </p>
            </>
          )}
          <UsageRow label="eBay同期(今月)" used={usage.ebaySyncs.used} limit={usage.ebaySyncs.limit} />
          {usage.photoUploads && <UsageRow label="送った写真(今月)" used={usage.photoUploads.used} limit={usage.photoUploads.limit} />}
          {usage.ebayListings?.planCanExceed && <EbayFreeListingsRow listings={usage.ebayListings} />}
          {usage.autoPublishToday && (
            <UsageRow label="eBayへの自動出品(今日)" used={usage.autoPublishToday.used} limit={usage.autoPublishToday.limit} />
          )}
          <UsageRow label="監視対象SKU数" used={usage.monitoredSkus.used} limit={usage.monitoredSkus.limit} />
        </Card>
      )}

      {details && details.invoices.length > 0 && (
        <Card>
          <h2 style={{ fontSize: "0.95rem", margin: "0 0 0.6rem" }}>請求書・領収書</h2>
          <div className="table-wrapper">
            <table>
              <thead>
                <tr>
                  <th>請求書番号</th>
                  <th>請求日</th>
                  <th>金額</th>
                  <th>ステータス</th>
                  <th>ダウンロード</th>
                </tr>
              </thead>
              <tbody>
                {details.invoices.map((inv) => (
                  <tr key={inv.id}>
                    <td>{inv.number ?? inv.id}</td>
                    <td>{new Date(inv.createdAt).toLocaleDateString("ja-JP")}</td>
                    <td>{formatStripeAmount(inv.amountMinorUnits, inv.currency)}</td>
                    <td>
                      <Badge tone={inv.status === "paid" ? "ok" : "neutral"}>{inv.status ?? "—"}</Badge>
                    </td>
                    <td>
                      {inv.hostedInvoiceUrl ? (
                        <a href={inv.hostedInvoiceUrl} target="_blank" rel="noopener noreferrer">
                          表示
                        </a>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
