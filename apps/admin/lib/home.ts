import type { Readiness } from "@ai-ec/core";
import { todayTasks, type TodaySummary } from "../components/dashboard/today-tasks";
import { loginLost } from "./connection-copy";

const AUTO_PUBLISH_SETUP_HREF = "/auto-publish-setup/";

/** ホーム: the pure parts (what the status card and 「やること」 say), kept here so they are tested. */

export interface HomeStatus {
  tone: "ok" | "todo";
  /** Steps left before auto-publish runs (0 when it runs). */
  remaining: number;
  title: string;
  sub: string;
  action: { label: string; href: string } | null;
}

export function homeStatus(r: Readiness & { autoPublish: { maxPerDay: number; publishedToday: number } }, ch?: ChannelHealth): HomeStatus {
  // Whatever is set up, nothing is listed or kept in step while a site refuses the login.
  const cut = ch ? lostSites(ch).map((s) => s.name) : [];
  if (cut.length > 0) {
    return {
      tone: "todo",
      remaining: cut.length,
      title: "自動出品は止まっています",
      sub: `${cut.join("と")}との接続が切れています。つなぎ直すまで、出品も在庫の更新も止まります。下の「再接続する」を押してください。`,
      action: null,
    };
  }
  if (r.ready) {
    return {
      tone: "ok",
      remaining: 0,
      title: "自動出品は動いています",
      sub: `今日は ${r.autoPublish.publishedToday} 件を自動で出品しました(プランの上限 ${r.autoPublish.maxPerDay.toLocaleString()} 件まで)。BASEに商品を登録すると、条件を満たすものから自動でeBayに出品されます。`,
      action: { label: "設定を見る", href: AUTO_PUBLISH_SETUP_HREF },
    };
  }
  const left = r.steps.filter((s) => !s.ok);
  const next = r.next ?? left[0] ?? null;
  return {
    tone: "todo",
    remaining: left.length,
    title: `あと${left.length}つで自動出品が始まります`,
    sub: next ? `次: ${next.label}。${next.hint}` : "",
    // A step with no screen (the exchange rate) is done by the app itself: no button.
    action: next?.href ? { label: "設定を続ける", href: next.href } : null,
  };
}

export interface HomeTodo {
  key: string;
  label: string;
  hint?: string;
  urgent: boolean;
  href: string;
  action: string;
  /** Set for a broken connection: the button starts the reconnect instead of a link. */
  reconnect?: "base" | "ebay";
}

const ACTION_LABEL: Record<string, string> = {
  unshipped: "注文を見る",
  tracking: "追跡番号を送る",
  paused: "価格を見直す",
  policy: "設定する",
  priceHolds: "確認する",
  holds: "確認する",
  review: "確認する",
  errors: "内容を見る",
  doubleSale: "対応する",
};

export interface ChannelHealth {
  base: string | null;
  ebay: string | null;
  baseReasons: string[];
  ebayReasons: string[];
}

function lostSites(ch: ChannelHealth): Array<{ channel: "base" | "ebay"; name: string }> {
  return [
    ...(loginLost({ state: ch.base, reasons: ch.baseReasons }) ? [{ channel: "base" as const, name: "BASE" }] : []),
    ...(loginLost({ state: ch.ebay, reasons: ch.ebayReasons }) ? [{ channel: "ebay" as const, name: "eBay" }] : []),
  ];
}

/** A broken BASE/eBay connection first (nothing else works without it), then today's tasks. */
export function homeTodo(today: TodaySummary | null, ch: ChannelHealth): HomeTodo[] {
  const out: HomeTodo[] = [];
  for (const { channel, name } of lostSites(ch)) {
    out.push({
      key: `reconnect-${channel}`,
      label: `${name}との接続が切れています`,
      hint: "もう一度接続すると、同期が再開します。",
      urgent: true,
      href: "/onboarding/",
      action: "再接続する",
      reconnect: channel,
    });
  }
  if (today) {
    for (const t of todayTasks(today)) {
      out.push({
        key: t.key,
        label: t.label,
        ...(t.hint ? { hint: t.hint } : {}),
        urgent: t.urgent,
        href: t.href,
        action: ACTION_LABEL[t.key] ?? "開く",
      });
    }
  }
  return out;
}

/** Sales are recorded in US cents; shown in yen when the day's rate is known. */
export function yenFromUsdCents(cents: number, usdPerJpy: number | null): { usd: number; yen: number | null } {
  const usd = Math.round(cents) / 100;
  return { usd, yen: usdPerJpy && usdPerJpy > 0 ? usd / usdPerJpy : null };
}

/** Under 「今月の注文」: how many came from each shop, and last month's total. */
export function ordersByShopText(byChannel: Record<string, number>, previousMonth: number): string {
  return `BASE ${(byChannel.base ?? 0).toLocaleString()}・eBay ${(byChannel.ebay ?? 0).toLocaleString()}（先月 ${previousMonth.toLocaleString()}件）`;
}
