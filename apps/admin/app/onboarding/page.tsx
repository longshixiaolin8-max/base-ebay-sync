"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { apiGet, apiPost } from "@/lib/api-client";
import { getCurrentUser } from "@/lib/supabase-client";
import { useRequireAuth } from "@/lib/use-require-auth";
import { EbaySandboxNotice } from "@/components/EbaySandboxNotice";
import { Topbar } from "@/components/Topbar";
import { useToast } from "@/components/Toast";
import { BoxIcon, CartIcon, CheckIcon, PlugIcon } from "@/components/icons";
import { OnboardingStepper } from "@/components/OnboardingStepper";

interface OAuthStatus {
  base: boolean;
  ebay: boolean;
  ebayPoliciesConfigured: boolean;
  ebayLocationConfigured: boolean;
  ebaySandbox?: boolean;
}

interface EbayInventoryLocation {
  merchantLocationKey: string;
  merchantLocationStatus?: string;
}

/**
 * The one screen that ties together three already-implemented, but previously
 * unreachable-from-the-UI, backend capabilities: the authenticated per-tenant OAuth
 * authorize-url endpoints (GET /admin/oauth/{channel}/authorize-url -- mints a signed
 * state server-side from the caller's own JWT, unlike the legacy public /oauth/*
 * /authorize routes), eBay business-policy setup (POST /admin/ebay/policies), and the
 * existing-eBay-listing linking flow (/products/link-existing, built and verified in an
 * earlier round -- reused here rather than re-implemented inline). Restructured as a
 * 4-step wizard (接続/設定/紐付け/初回出品) per the reference mockup.
 */
export default function OnboardingPage() {
  const { ready } = useRequireAuth();
  const { notify } = useToast();
  const [status, setStatus] = useState<OAuthStatus | null>(null);
  const [tenantName, setTenantName] = useState<string | null>(null);
  const [policiesDone, setPoliciesDone] = useState(false);
  const [locationDone, setLocationDone] = useState(false);
  const [existingLocations, setExistingLocations] = useState<EbayInventoryLocation[] | null>(null);
  const [locationForm, setLocationForm] = useState({ addressLine1: "", city: "大阪市", stateOrProvince: "大阪府", postalCode: "", country: "JP" });
  const [unmanagedCount, setUnmanagedCount] = useState<number | null>(null);
  const [pendingApprovalCount, setPendingApprovalCount] = useState<number | null>(null);
  const [busy, setBusy] = useState<"base" | "ebay" | "policies" | "ebayNotifications" | "location" | null>(null);
  const [ebayNotificationsEnabled, setEbayNotificationsEnabled] = useState(false);
  const [step, setStep] = useState(0);
  const [stepInitialized, setStepInitialized] = useState(false);

  const loadStatus = useCallback(async () => {
    try {
      const res = await apiGet<OAuthStatus>("/admin/oauth/status");
      setStatus(res);
    } catch (err) {
      notify(`接続状況の確認に失敗しました: ${(err as Error).message}`);
    }
  }, [notify]);

  useEffect(() => {
    if (!ready) return;
    void loadStatus();
    apiGet<{ name: string }>("/admin/tenant").then((res) => setTenantName(res.name)).catch(() => {});
    // The OAuth flow itself happens in a separate tab (see connect() below); when the
    // operator finishes there and switches back to this tab, refresh automatically
    // instead of requiring them to find and click a manual refresh button.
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
  // Persisted server-side by POST /admin/ebay/policies (read back via this same status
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
    if (!baseDone && !ebayDone) setStep(0);
    else if (!ebayDone) setStep(4);
    else if (!policiesConfigured) setStep(1);
    else if (!locationConfigured) setStep(2);
    else setStep(3);
    setStepInitialized(true);
  }, [status, baseDone, ebayDone, policiesConfigured, locationConfigured, stepInitialized]);

  // Always check what eBay itself already has before ever asking for an address -- a seller
  // who registered their ship-from location directly in eBay's own Seller Hub already has
  // one on their account, and re-asking would just risk creating a duplicate.
  useEffect(() => {
    if (step !== 2 || !ready || locationConfigured) return;
    apiGet<{ locations: EbayInventoryLocation[] }>("/admin/ebay/location")
      .then((res) => setExistingLocations(res.locations))
      .catch(() => setExistingLocations([]));
  }, [step, ready, locationConfigured]);

  useEffect(() => {
    if (step !== 3 || !ready) return;
    apiGet<{ unmanagedListings: unknown[] }>("/admin/ebay/unmanaged-listings")
      .then((res) => setUnmanagedCount(res.unmanagedListings.length))
      .catch(() => setUnmanagedCount(null));
  }, [step, ready]);

  useEffect(() => {
    if (step !== 4 || !ready) return;
    apiGet<{ products: Array<{ status: string }> }>("/admin/products")
      .then((res) => setPendingApprovalCount(res.products.filter((p) => p.status === "ai_generated").length))
      .catch(() => setPendingApprovalCount(null));
  }, [step, ready]);

  async function connect(channel: "base" | "ebay") {
    setBusy(channel);
    try {
      const res = await apiGet<{ url: string }>(`/admin/oauth/${channel}/authorize-url`);
      const channelLabel = channel === "base" ? "BASE" : "eBay";
      // window.open returns null when the browser blocks the popup (common on mobile
      // Safari/Chrome for a call made after an await) -- without this check, the success
      // toast below used to fire unconditionally, confirming a tab that never actually
      // opened with no visible error or way to retry.
      const win = window.open(res.url, "_blank", "noopener,noreferrer");
      if (win) {
        notify(`${channelLabel}の連携画面を別タブで開きました。完了したらこのタブに戻ってきてください。`);
      } else {
        notify(`ポップアップがブロックされました。次のURLを手動で開いて${channelLabel}と連携してください: ${res.url}`);
      }
    } catch (err) {
      notify(`連携の開始に失敗しました: ${(err as Error).message}`);
    } finally {
      setBusy(null);
    }
  }

  async function setUpPolicies() {
    setBusy("policies");
    try {
      await apiPost("/admin/ebay/policies");
      setPoliciesDone(true);
      notify("eBayの事業者ポリシー(配送・支払い・返品)を作成しました。", "success");
    } catch (err) {
      notify(`ポリシーの作成に失敗しました: ${(err as Error).message}`);
    } finally {
      setBusy(null);
    }
  }

  /** Reuses a location eBay itself already reports for this seller (set up directly in
   *  eBay's own Seller Hub) -- no address needed, since one already exists there. */
  async function useExistingLocation(merchantLocationKey: string) {
    setBusy("location");
    try {
      await apiPost("/admin/ebay/location", { merchantLocationKey });
      setLocationDone(true);
      notify(`eBayに登録済みの出荷元(${merchantLocationKey})を使用します。`, "success");
    } catch (err) {
      notify(`出荷元の設定に失敗しました: ${(err as Error).message}`);
    } finally {
      setBusy(null);
    }
  }

  async function createLocation() {
    if (!locationForm.addressLine1 || !locationForm.postalCode) {
      notify("郵便番号と住所を入力してください。");
      return;
    }
    setBusy("location");
    try {
      await apiPost("/admin/ebay/location", {
        merchantLocationKey: "warehouse-1",
        address: locationForm,
      });
      setLocationDone(true);
      notify("eBayに出荷元ロケーションを登録しました。", "success");
    } catch (err) {
      notify(`出荷元の登録に失敗しました: ${(err as Error).message}`);
    } finally {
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
      notify("eBay がこの設定を受け付けませんでした。eBay の売上は、今までどおり1分ごとに確認しています。");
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
            <h1>導入設定</h1>
            <p className="page-lead">
              BASE と eBay は、どちらか一方だけでも使えます。使うほうを接続してください。eBay を使う場合は、出品に必要な事業者ポリシーの設定と、既存の eBay 出品の紐付けも行います。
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
                  className={`status-dot ${baseDone ? "ok" : "warn"}`}
                  style={{ width: "2.2rem", height: "2.2rem", borderRadius: "var(--radius-sm)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, fontWeight: 700 }}
                >
                  {baseDone ? <CheckIcon /> : "B"}
                </span>
                <div style={{ flex: 1 }}>
                  <h3 style={{ margin: 0 }}>BASE</h3>
                  {baseDone ? (
                    <>
                      <span className="badge ok">接続済み</span>
                      {tenantName && <div style={{ fontSize: "0.82rem", color: "var(--fg-subtle)", marginTop: "0.3rem" }}>ショップ名 {tenantName}</div>}
                    </>
                  ) : (
                    <p style={{ margin: "0.3rem 0 0", fontSize: "0.85rem", color: "var(--fg-muted)" }}>未接続</p>
                  )}
                </div>
                <button type="button" className={baseDone ? "secondary" : undefined} onClick={() => connect("base")} disabled={busy === "base"}>
                  {busy === "base" ? "処理中..." : baseDone ? "接続を管理" : "BASEに接続"}
                </button>
              </div>

              <div className="card card-pad">
                <div style={{ display: "flex", alignItems: "center", gap: "1rem" }}>
                  <span
                    className={`status-dot ${ebayDone ? "ok" : "warn"}`}
                    style={{ width: "2.2rem", height: "2.2rem", borderRadius: "var(--radius-sm)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, fontWeight: 700 }}
                  >
                    {ebayDone ? <CheckIcon /> : "e"}
                  </span>
                  <div style={{ flex: 1 }}>
                    <h3 style={{ margin: 0 }}>eBay</h3>
                    <p style={{ margin: "0.3rem 0 0", fontSize: "0.85rem", color: "var(--fg-muted)" }}>
                      {ebayDone ? <span className="badge ok">接続済み</span> : "接続先の画面でアクセスを許可します。"}
                    </p>
                  </div>
                  <button type="button" className={ebayDone ? "secondary" : undefined} onClick={() => connect("ebay")} disabled={busy === "ebay"}>
                    {busy === "ebay" ? "処理中..." : ebayDone ? "接続を管理" : "eBayに接続"}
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
                <span>商品が自動で出品されることはありません。接続後に、AIが生成した出品ドラフトを確認・承認してから出品します。</span>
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
                <h3 style={{ margin: 0 }}>eBayの事業者ポリシーを設定する</h3>
                <p style={{ margin: "0.4rem 0 0.8rem", color: "var(--fg-muted)", fontSize: "0.85rem", lineHeight: 1.6 }}>
                  配送・支払い・返品ポリシーをeBay側に作成します。eBayへの出品にはこの設定が必須です。
                </p>
                {policiesConfigured ? (
                  <span className="badge ok">完了</span>
                ) : (
                  <button type="button" onClick={setUpPolicies} disabled={busy === "policies"}>
                    {busy === "policies" ? "処理中..." : "ポリシーを作成"}
                  </button>
                )}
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
                <h3 style={{ margin: 0 }}>eBayの出荷元ロケーションを設定する</h3>
                <p style={{ margin: "0.4rem 0 0.8rem", color: "var(--fg-muted)", fontSize: "0.85rem", lineHeight: 1.6 }}>
                  eBayは出品を公開する際、出荷元のロケーション登録を必須としています。一度登録すれば以降は不要です。
                  買い手に番地まで公開されるわけではありません。
                </p>
                {locationConfigured ? (
                  <span className="badge ok">完了</span>
                ) : existingLocations === null ? (
                  <p style={{ fontSize: "0.85rem", color: "var(--fg-subtle)" }}>eBay側の設定を確認中...</p>
                ) : existingLocations.length > 0 ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: "0.6rem" }}>
                    <p style={{ fontSize: "0.85rem", color: "var(--fg-muted)" }}>
                      eBay側に既に登録済みのロケーションが見つかりました。これを使用します。
                    </p>
                    {existingLocations.map((loc) => (
                      <div key={loc.merchantLocationKey} className="card card-pad" style={{ display: "flex", alignItems: "center", gap: "1rem" }}>
                        <span style={{ flex: 1, fontSize: "0.85rem" }}>{loc.merchantLocationKey}</span>
                        <button type="button" onClick={() => useExistingLocation(loc.merchantLocationKey)} disabled={busy === "location"}>
                          {busy === "location" ? "処理中..." : "この設定を使う"}
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: "0.6rem" }}>
                    <p style={{ fontSize: "0.85rem", color: "var(--fg-muted)" }}>
                      eBay側にロケーションが見つかりませんでした。出荷元の住所を入力してください。
                    </p>
                    <label style={{ fontSize: "0.8rem", display: "flex", flexDirection: "column", gap: "0.3rem" }}>
                      郵便番号
                      <input
                        type="text"
                        value={locationForm.postalCode}
                        onChange={(e) => setLocationForm((f) => ({ ...f, postalCode: e.target.value }))}
                        placeholder="536-0022"
                      />
                    </label>
                    <label style={{ fontSize: "0.8rem", display: "flex", flexDirection: "column", gap: "0.3rem" }}>
                      都道府県
                      <input
                        type="text"
                        value={locationForm.stateOrProvince}
                        onChange={(e) => setLocationForm((f) => ({ ...f, stateOrProvince: e.target.value }))}
                      />
                    </label>
                    <label style={{ fontSize: "0.8rem", display: "flex", flexDirection: "column", gap: "0.3rem" }}>
                      市区町村
                      <input
                        type="text"
                        value={locationForm.city}
                        onChange={(e) => setLocationForm((f) => ({ ...f, city: e.target.value }))}
                      />
                    </label>
                    <label style={{ fontSize: "0.8rem", display: "flex", flexDirection: "column", gap: "0.3rem" }}>
                      住所(建物名・番地)
                      <input
                        type="text"
                        value={locationForm.addressLine1}
                        onChange={(e) => setLocationForm((f) => ({ ...f, addressLine1: e.target.value }))}
                        placeholder="Nagata 3-8-15"
                      />
                    </label>
                    <button type="button" onClick={createLocation} disabled={busy === "location"}>
                      {busy === "location" ? "処理中..." : "登録する"}
                    </button>
                  </div>
                )}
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
                <h3 style={{ margin: 0 }}>既存のeBay出品を紐付ける</h3>
                <p style={{ margin: "0.4rem 0 0.8rem", color: "var(--fg-muted)", fontSize: "0.85rem", lineHeight: 1.6 }}>
                  導入前からeBayに出品していた商品がある場合、紐付けないまま出品を進めると重複して新規出品される可能性があります。
                </p>
                {unmanagedCount === null ? (
                  <p style={{ fontSize: "0.85rem", color: "var(--fg-subtle)" }}>確認中...</p>
                ) : unmanagedCount === 0 ? (
                  <span className="badge ok">紐付けが必要な出品はありません</span>
                ) : (
                  <>
                    <span className="badge warn">{unmanagedCount}件が未紐付けです</span>
                    <Link href="/products/link-existing?onboarding=1" className="button" style={{ display: "block", textAlign: "center", marginTop: "0.8rem" }}>
                      紐付けを開始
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
                    ? "BASEの商品は次回の自動取込(最短15分以内)で取り込まれます。取り込まれた商品はeBay用の出品ドラフトが作られ、「商品マスター」画面で内容を確認・承認するとeBayへの出品が始まります。"
                    : baseDone
                      ? "BASEの商品は次回の自動取込(最短15分以内)で取り込まれ、在庫と内容をこのサービスでまとめて管理できます。eBay を使わない場合、eBay 用の下書きは作られません。あとから eBay を接続すると、その時点から下書きづくりが始まります。"
                      : "eBay だけで使えます。「出品する」から写真と内容を入れると、BASE を通さずに eBay 用の下書きが作られ、確認・承認すると eBay に出品されます。"}
                </p>
                {pendingApprovalCount !== null && pendingApprovalCount > 0 && (
                  <span className="badge warn">承認待ちの商品 {pendingApprovalCount}件</span>
                )}
                <Link href="/products" className="button" style={{ display: "block", textAlign: "center", marginTop: "0.8rem" }}>
                  商品マスターを開く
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
