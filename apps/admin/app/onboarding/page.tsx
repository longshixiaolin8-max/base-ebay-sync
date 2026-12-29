"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { apiErrorText, apiGet, apiPost } from "@/lib/api-client";
import { describeConnectError, goConnect } from "@/lib/channel-connect";
import { LOGIN_LOST_LABEL, loginLost } from "@/lib/connection-copy";
import { getCurrentUser } from "@/lib/supabase-client";
import { useRequireAuth } from "@/lib/use-require-auth";
import { EbaySandboxNotice } from "@/components/EbaySandboxNotice";
import { Topbar } from "@/components/Topbar";
import { useToast } from "@/components/Toast";
import { BoxIcon, CartIcon, CheckIcon, PlugIcon } from "@/components/icons";
import { EbayPolicyPicker } from "@/components/settings/EbayPolicyPicker";
import { EbayShipFrom } from "@/components/settings/EbayShipFrom";
import { OnboardingStepper } from "@/components/OnboardingStepper";

interface OAuthStatus {
  base: boolean;
  ebay: boolean;
  ebayPoliciesConfigured: boolean;
  ebayLocationConfigured: boolean;
  ebaySandbox?: boolean;
}

function ConnectedBadge({ lost }: { lost: boolean }) {
  return lost ? (
    <>
      <span className="badge error">{LOGIN_LOST_LABEL}</span>
      <span style={{ display: "block", marginTop: "0.3rem", fontSize: "0.85rem" }}>許可が切れて、やりとりが止まっています。「つなぎ直す」を押してください。</span>
    </>
  ) : (
    <span className="badge ok">接続済み</span>
  );
}

/**
 * The one screen that ties together three already-implemented, but previously
 * unreachable-from-the-UI, backend capabilities: the authenticated per-tenant OAuth
 * authorize-url endpoints (GET /admin/oauth/{channel}/authorize-url -- mints a signed
 * state server-side from the caller's own JWT, unlike the legacy public /oauth/*
 * /authorize routes), eBay business-policy choice (GET/PATCH /admin/ebay/policies), and the
 * existing-eBay-listing linking flow (/products/link-existing, built and verified in an
 * earlier round -- reused here rather than re-implemented inline). Restructured as a
 * 4-step wizard (接続/設定/紐付け/初回出品) per the reference mockup.
 */
export default function OnboardingPage() {
  const { ready } = useRequireAuth();
  const { notify } = useToast();
  const [status, setStatus] = useState<OAuthStatus | null>(null);
  // Connected once, but the site no longer takes the login.
  const [lost, setLost] = useState({ base: false, ebay: false });
  const [tenantName, setTenantName] = useState<string | null>(null);
  const [policiesDone, setPoliciesDone] = useState(false);
  const [locationDone, setLocationDone] = useState(false);
  const [unmanagedCount, setUnmanagedCount] = useState<number | null>(null);
  const [pendingApprovalCount, setPendingApprovalCount] = useState<number | null>(null);
  const [busy, setBusy] = useState<"base" | "ebay" | "ebayNotifications" | null>(null);
  const [ebayNotificationsEnabled, setEbayNotificationsEnabled] = useState(false);
  const [step, setStep] = useState(0);
  const [stepInitialized, setStepInitialized] = useState(false);

  const loadStatus = useCallback(async () => {
    try {
      const how = (channel: "base" | "ebay") => apiGet<{ state: string; reasons: string[] }>(`/admin/sync/state?channel=${channel}`).catch(() => null);
      const [res, base, ebay] = await Promise.all([apiGet<OAuthStatus>("/admin/oauth/status"), how("base"), how("ebay")]);
      setLost({ base: res.base && loginLost(base), ebay: res.ebay && loginLost(ebay) });
      setStatus(res);
    } catch (err) {
      notify(`接続状況の確認に失敗しました: ${apiErrorText(err)}`);
    }
  }, [notify]);

  useEffect(() => {
    if (!ready) return;
    void loadStatus();
    apiGet<{ name: string }>("/admin/tenant").then((res) => setTenantName(res.name)).catch(() => {});
    // Connected in another tab or window meanwhile: shown when the seller is back on this one.
    function onFocus() {
      void loadStatus();
    }
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [ready, loadStatus]);

  const baseDone = status?.base ?? false;
  const ebayDone = status?.ebay ?? false;

  // Whether eBay already tells this shop the moment something sells (kept on the server).
  useEffect(() => {
    if (!ebayDone) return;
    apiGet<{ enabled: boolean }>("/admin/ebay/platform-notification-status")
      .then((r) => setEbayNotificationsEnabled(r.enabled))
      .catch(() => undefined);
  }, [ebayDone]);
  // Persisted server-side by PATCH /admin/ebay/policies (read back via this same status
  // call), OR'd with the local optimistic flag set right after a successful call below --
  // otherwise a page reload after completing this step forgot it was done and let this
  // step's own "重複して作成される" warning actually happen, since nothing stopped a second click.
  const policiesConfigured = (status?.ebayPoliciesConfigured ?? false) || policiesDone;
  // Same reasoning as policiesConfigured above -- persisted server-side (tenants.ebayLocationKey)
  // so a reload or a brand-new browser/URL lands past this step instead of asking again.
  const locationConfigured = (status?.ebayLocationConfigured ?? false) || locationDone;

  // Land on the first step that still needs attention, based on real backend state --
  // computed once the connection status has actually loaded, not before. This is what makes
  // opening onboarding from a fresh tab/URL resume where setup actually left off instead of
  // always restarting at step 0 -- confirmed live as a real complaint ("毎回最初から").
  useEffect(() => {
    if (stepInitialized || !status) return;
    // BASE and eBay are independent: one connected channel is a working setup. The eBay
    // steps (policies, location, linking) only apply once eBay is connected.
    // ?step=connect: back from BASE or eBay, where the other one may still be to connect.
    if ((!baseDone && !ebayDone) || lost.base || lost.ebay || new URLSearchParams(window.location.search).get("step") === "connect") setStep(0);
    else if (!ebayDone) setStep(4);
    // ?step=shipping: straight to the shipping setting, to choose another one.
    else if (!policiesConfigured || new URLSearchParams(window.location.search).get("step") === "shipping") setStep(1);
    else if (!locationConfigured) setStep(2);
    else setStep(3);
    setStepInitialized(true);
  }, [status, lost, baseDone, ebayDone, policiesConfigured, locationConfigured, stepInitialized]);

  useEffect(() => {
    if (step !== 3 || !ready) return;
    apiGet<{ unmanagedListings: unknown[] }>("/admin/ebay/unmanaged-listings")
      .then((res) => setUnmanagedCount(res.unmanagedListings.length))
      .catch(() => setUnmanagedCount(null));
  }, [step, ready]);

  useEffect(() => {
    if (step !== 4 || !ready) return;
    apiGet<{ total: number }>("/admin/products/list?view=catalog&status=ai_generated&limit=1")
      .then((res) => setPendingApprovalCount(res.total))
      .catch(() => setPendingApprovalCount(null));
  }, [step, ready]);

  async function connect(channel: "base" | "ebay") {
    setBusy(channel);
    try {
      await goConnect(channel, { backTo: "/onboarding/?step=connect" });
    } catch (err) {
      notify(describeConnectError(channel, err));
      setBusy(null);
    }
  }

  /**
   * Subscribes this tenant's connected eBay account to Platform Notifications
   * (FixedPriceTransaction) via POST /admin/ebay/platform-notification-setup -- requires
   * this application's App ID to already be eBay-whitelisted for OAuth-based Platform
   * Notifications delivery. Safe to call more than once (SetNotificationPreferences just
   * re-applies the same subscription), so no persisted "already done" check is needed here.
   */
  async function enableEbayRealtimeNotifications() {
    setBusy("ebayNotifications");
    try {
      const user = await getCurrentUser();
      if (!user?.email) throw new Error("ログイン中のメールアドレスを取得できませんでした。");
      await apiPost("/admin/ebay/platform-notification-setup", { alertEmail: user.email });
      setEbayNotificationsEnabled(true);
      notify("eBay で売れたら、すぐ知らせてもらうようにしました。", "success");
    } catch (err) {
      console.error("eBay notification setup failed:", (err as Error).message);
      notify("eBay がこの設定を受け付けませんでした。eBay の売上は、今までどおりこのサービスが数分おきに確認しています。");
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <Topbar />
      <div className="page">
        <div className="page-header">
          <div>
            <h1>BASE・eBayの接続</h1>
            <p className="page-lead">
              BASE と eBay は、どちらか一方だけでも使えます。使うほうを接続してください。eBay を使う場合は、先に eBay の出品者アカウントと、eBay での送料・支払い・返品の設定が必要です(次の手順で、その中から選びます)。
            </p>
          </div>
        </div>

        <div style={{ maxWidth: "640px" }}>
          {status && <EbaySandboxNotice sandbox={Boolean(status.ebaySandbox)} />}
          <OnboardingStepper current={step} />

          {step === 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
              <div className="card card-pad" style={{ display: "flex", alignItems: "center", gap: "1rem" }}>
                <span
                  className={`status-dot ${lost.base ? "error" : baseDone ? "ok" : "warn"}`}
                  style={{ width: "2.2rem", height: "2.2rem", borderRadius: "var(--radius-sm)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, fontWeight: 700, color: "#fff" }}
                >
                  {baseDone && !lost.base ? <CheckIcon /> : "B"}
                </span>
                <div style={{ flex: 1 }}>
                  <h3 style={{ margin: 0 }}>BASE</h3>
                  {baseDone ? (
                    <>
                      <ConnectedBadge lost={lost.base} />
                      {tenantName && <div style={{ fontSize: "0.82rem", color: "var(--fg-subtle)", marginTop: "0.3rem" }}>ショップ名 {tenantName}</div>}
                    </>
                  ) : (
                    <p style={{ margin: "0.3rem 0 0", fontSize: "0.85rem", color: "var(--fg-muted)" }}>BASE の画面に移ります。許可すると、ここに戻ります。</p>
                  )}
                </div>
                <button type="button" className={baseDone && !lost.base ? "secondary" : undefined} onClick={() => connect("base")} disabled={busy === "base"}>
                  {busy === "base" ? "移動中..." : baseDone ? "つなぎ直す" : "BASEに接続"}
                </button>
              </div>

              <div className="card card-pad">
                <div style={{ display: "flex", alignItems: "center", gap: "1rem" }}>
                  <span
                    className={`status-dot ${lost.ebay ? "error" : ebayDone ? "ok" : "warn"}`}
                    style={{ width: "2.2rem", height: "2.2rem", borderRadius: "var(--radius-sm)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, fontWeight: 700, color: "#fff" }}
                  >
                    {ebayDone && !lost.ebay ? <CheckIcon /> : "e"}
                  </span>
                  <div style={{ flex: 1 }}>
                    <h3 style={{ margin: 0 }}>eBay</h3>
                    <p style={{ margin: "0.3rem 0 0", fontSize: "0.85rem", color: "var(--fg-muted)" }}>
                      {ebayDone ? <ConnectedBadge lost={lost.ebay} /> : "eBay の画面に移ります。許可すると、ここに戻ります。"}
                    </p>
                  </div>
                  <button type="button" className={ebayDone && !lost.ebay ? "secondary" : undefined} onClick={() => connect("ebay")} disabled={busy === "ebay"}>
                    {busy === "ebay" ? "移動中..." : ebayDone ? "つなぎ直す" : "eBayに接続"}
                  </button>
                </div>

                {ebayDone && (
                  <div
                    style={{
                      marginTop: "0.9rem",
                      paddingTop: "0.9rem",
                      borderTop: "1px solid var(--border)",
                      display: "flex",
                      alignItems: "center",
                      gap: "1rem",
                    }}
                  >
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: "0.85rem", fontWeight: 600 }}>
                        eBay で売れたらすぐ知らせてもらう {ebayNotificationsEnabled && <span className="badge ok">オン</span>}
                      </div>
                      <p style={{ margin: "0.2rem 0 0", fontSize: "0.8rem", color: "var(--fg-subtle)" }}>
                        eBay で売れると eBay がすぐ知らせ、BASE の在庫をすぐ0にします。同じ商品が BASE でも売れてしまうのを防ぎます。オフのときは1分ごとに確認します。
                      </p>
                    </div>
                    <button
                      type="button"
                      className="secondary"
                      onClick={enableEbayRealtimeNotifications}
                      disabled={busy === "ebayNotifications"}
                    >
                      {busy === "ebayNotifications" ? "処理中..." : ebayNotificationsEnabled ? "設定し直す" : "オンにする"}
                    </button>
                  </div>
                )}
              </div>

              <div className="card card-pad">
                <div className="section-eyebrow">必要な情報</div>
                <p style={{ fontSize: "0.82rem", color: "var(--fg-subtle)", margin: "0.4rem 0 0.6rem" }}>以下の情報を連携します。</p>
                <div style={{ display: "flex", gap: "1.5rem", flexWrap: "wrap" }}>
                  <span style={{ display: "flex", alignItems: "center", gap: "0.4rem", fontSize: "0.85rem" }}>
                    <BoxIcon /> 商品
                  </span>
                  <span style={{ display: "flex", alignItems: "center", gap: "0.4rem", fontSize: "0.85rem" }}>
                    <PlugIcon /> 在庫
                  </span>
                  <span style={{ display: "flex", alignItems: "center", gap: "0.4rem", fontSize: "0.85rem" }}>
                    <CartIcon /> 注文
                  </span>
                </div>
              </div>

              <div className="auth-callout">
                <span>商品が自動で出品されることはありません。接続したあとに英語の下書きができるので、内容を確かめて承認してから出品します。</span>
              </div>

              <div className="page-actions" style={{ position: "static", background: "none", border: "none", padding: 0 }}>
                <button type="button" onClick={() => setStep(ebayDone ? 1 : 4)} disabled={!baseDone && !ebayDone}>
                  次へ
                </button>
              </div>
              <Link href="/dashboard" style={{ textAlign: "center", fontSize: "0.85rem" }}>
                保存して後で続ける
              </Link>
            </div>
          )}

          {step === 1 && (
            <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
              <div className="card card-pad">
                <h3 style={{ margin: 0 }}>eBay の送料・支払い・返品の設定を選ぶ</h3>
                <p style={{ margin: "0.4rem 0 0.8rem", color: "var(--fg-muted)", fontSize: "0.85rem", lineHeight: 1.6 }}>
                  eBay ですでに作ってある設定から選びます。eBay に出す商品は、すべてこの設定で出品します。
                </p>
                <EbayPolicyPicker onSaved={() => setPoliciesDone(true)} />
              </div>
              <div className="page-actions" style={{ position: "static", background: "none", border: "none", padding: 0 }}>
                <button type="button" className="secondary" onClick={() => setStep(0)}>
                  ← 戻る
                </button>
                <button type="button" onClick={() => setStep(2)} disabled={!policiesConfigured}>
                  次へ
                </button>
              </div>
            </div>
          )}

          {step === 2 && (
            <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
              <div className="card card-pad">
                <h3 style={{ margin: 0 }}>発送元の住所を決める</h3>
                <p style={{ margin: "0.4rem 0 0.8rem", color: "var(--fg-muted)", fontSize: "0.85rem", lineHeight: 1.6 }}>
                  eBay は、商品をどこから送るかが決まっていないと出品を受け付けません。一度決めれば、あとは不要です。
                </p>
                <EbayShipFrom onDone={() => setLocationDone(true)} />
              </div>
              <div className="page-actions" style={{ position: "static", background: "none", border: "none", padding: 0 }}>
                <button type="button" className="secondary" onClick={() => setStep(1)}>
                  ← 戻る
                </button>
                <button type="button" onClick={() => setStep(3)} disabled={!locationConfigured}>
                  次へ
                </button>
              </div>
            </div>
          )}

          {step === 3 && (
            <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
              <div className="card card-pad">
                <h3 style={{ margin: 0 }}>すでにeBayにある商品とつなぐ</h3>
                <p style={{ margin: "0.4rem 0 0.8rem", color: "var(--fg-muted)", fontSize: "0.85rem", lineHeight: 1.6 }}>
                  このサービスを使う前から eBay に出していた商品は、先につないでください。つながないまま出品すると、同じ商品が eBay に二重に出ることがあります。
                </p>
                {unmanagedCount === null ? (
                  <p style={{ fontSize: "0.85rem", color: "var(--fg-subtle)" }}>確認中...</p>
                ) : unmanagedCount === 0 ? (
                  <>
                    <p style={{ fontSize: "0.85rem", margin: 0, lineHeight: 1.6 }}>
                      ここでつなげる商品はありませんでした。eBay のサイトで直接出した商品がある場合は、同じ商品を二重に出さないよう、次の画面で確かめてください。
                    </p>
                    <Link href="/products/link-existing?onboarding=1" className="button secondary" style={{ display: "block", textAlign: "center", marginTop: "0.8rem" }}>
                      eBay に出ている商品を見る
                    </Link>
                  </>
                ) : (
                  <>
                    <span className="badge warn">まだつないでいない商品が{unmanagedCount}件あります</span>
                    <Link href="/products/link-existing?onboarding=1" className="button" style={{ display: "block", textAlign: "center", marginTop: "0.8rem" }}>
                      商品をつなぐ
                    </Link>
                  </>
                )}
              </div>
              <div className="page-actions" style={{ position: "static", background: "none", border: "none", padding: 0 }}>
                <button type="button" className="secondary" onClick={() => setStep(2)}>
                  ← 戻る
                </button>
                <button type="button" onClick={() => setStep(4)}>
                  次へ
                </button>
              </div>
            </div>
          )}

          {step === 4 && (
            <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
              <div className="card card-pad">
                <h3 style={{ margin: 0 }}>初回出品</h3>
                <p style={{ margin: "0.4rem 0 0.8rem", color: "var(--fg-muted)", fontSize: "0.85rem", lineHeight: 1.6 }}>
                  {baseDone && ebayDone
                    ? "BASEの商品は次回の自動取込(最短15分以内)で取り込まれます。取り込まれると、eBay 用の英語の下書きができます。「確認待ち」で内容を確かめて承認すると、eBay への出品が始まります。"
                    : baseDone
                      ? "BASEの商品は次回の自動取込(最短15分以内)で取り込まれ、在庫と内容をこのサービスでまとめて管理できます。eBay を使わない場合、eBay 用の下書きは作られません。あとから eBay を接続すると、その時点から下書きづくりが始まります。"
                      : "eBay だけで使えます。「出品する」から写真と内容を入れると、BASE を通さずに eBay 用の下書きが作られ、確認・承認すると eBay に出品されます。"}
                </p>
                {pendingApprovalCount !== null && pendingApprovalCount > 0 && (
                  <span className="badge warn">確認待ちの商品 {pendingApprovalCount}件</span>
                )}
                <Link href={pendingApprovalCount ? "/drafts" : baseDone ? "/products" : "/products/new"} className="button" style={{ display: "block", textAlign: "center", marginTop: "0.8rem" }}>
                  {pendingApprovalCount ? "確認待ちを開く" : baseDone ? "商品の一覧を開く" : "出品をはじめる"}
                </Link>
              </div>
              <div className="card card-pad">
                <h3 style={{ margin: 0 }}>商品説明の定型文(任意)</h3>
                <p style={{ margin: "0.4rem 0 0.8rem", color: "var(--fg-muted)", fontSize: "0.85rem", lineHeight: 1.6 }}>
                  発送やお手入れの案内など、毎回同じ文を説明の最後に自動で付けられます。今あるBASEの説明から、共通している文を見つけて提案します。
                </p>
                <Link href="/templates" className="button secondary" style={{ display: "block", textAlign: "center" }}>
                  定型文を作る
                </Link>
              </div>
              <div className="page-actions" style={{ position: "static", background: "none", border: "none", padding: 0 }}>
                <button type="button" className="secondary" onClick={() => setStep(ebayDone ? 3 : 0)}>
                  ← 戻る
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
