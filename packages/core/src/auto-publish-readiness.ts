/**
 * What still stands between "BASEに商品を登録" and an automatic eBay listing, in the order
 * the merchant fixes it. Pure: the admin API gathers the facts (connections, settings, FX),
 * this decides each step and where it is fixed. Nothing here guesses a fee or a rate --
 * a missing value is simply a step that is not done yet.
 */

export interface ReadinessFacts {
  baseConnected: boolean;
  ebayConnected: boolean;
  ebayPoliciesConfigured: boolean;
  ebayLocationConfigured: boolean;
  intlShippingSet: boolean;
  profitPolicySet: boolean;
  /** null = no FX quote could be read or fetched yet. */
  fx: { fresh: boolean } | null;
  autoPublishEnabled: boolean;
  feesAcknowledged: boolean;
}

export type ReadinessKey =
  | "base_connected"
  | "ebay_connected"
  | "ebay_policies"
  | "ebay_location"
  | "intl_shipping"
  | "profit_policy"
  | "fx_rate"
  | "auto_publish";

export interface ReadinessStep {
  key: ReadinessKey;
  ok: boolean;
  label: string;
  /** What to do (or what the app is doing) while it is not ok. */
  hint: string;
  /** Where the merchant fixes it; null = nothing for the merchant to do (the app retries). */
  href: string | null;
}

export interface Readiness {
  ready: boolean;
  steps: ReadinessStep[];
  /** The first step that is not ok -- the one thing to do next. */
  next: ReadinessStep | null;
}

export const AUTO_PUBLISH_SETUP_HREF = "/auto-publish-setup/";

export function autoPublishReadiness(f: ReadinessFacts): Readiness {
  const steps: ReadinessStep[] = [
    { key: "base_connected", ok: f.baseConnected, label: "BASEを接続", hint: "BASEの商品を読み込むために接続します。", href: "/onboarding/" },
    { key: "ebay_connected", ok: f.ebayConnected, label: "eBayを接続", hint: "出品するeBayアカウントを接続します。", href: "/onboarding/" },
    {
      key: "ebay_policies",
      ok: f.ebayPoliciesConfigured,
      label: "eBay の送料・支払い・返品の設定",
      hint: "eBay の出品に必須です。eBay ですでに作ってある設定から選びます。",
      href: "/onboarding/",
    },
    { key: "ebay_location", ok: f.ebayLocationConfigured, label: "発送元の住所", hint: "eBayの出品に必須です。", href: "/onboarding/" },
    {
      key: "intl_shipping",
      ok: f.intlShippingSet,
      label: "海外送料（標準）",
      hint: "送料が分からない商品は赤字になりうるため、出品を保留します。",
      href: AUTO_PUBLISH_SETUP_HREF,
    },
    {
      key: "profit_policy",
      ok: f.profitPolicySet,
      label: "赤字防止の設定（eBay手数料・最低利益）",
      hint: "あなたのeBayアカウントの手数料を入力します。未設定の間は自動出品しません。",
      href: AUTO_PUBLISH_SETUP_HREF,
    },
    {
      key: "fx_rate",
      ok: f.fx?.fresh === true,
      label: "為替レートの取得",
      hint: f.fx
        ? "最新のレートを取得できていないため、価格が決まるまで出品を保留します。アプリが自動で再取得します。"
        : "まだ取得できていません。アプリが自動で取得します。取得できるまで出品を保留します。",
      href: null,
    },
    {
      key: "auto_publish",
      ok: f.autoPublishEnabled && f.feesAcknowledged,
      label: "自動出品をオンにする",
      hint: "eBayの出品手数料への同意と、1日の上限を決めてオンにします。",
      href: AUTO_PUBLISH_SETUP_HREF,
    },
  ];
  const next = steps.find((s) => !s.ok) ?? null;
  return { ready: next === null, steps, next };
}
