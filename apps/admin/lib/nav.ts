/**
 * The admin navigation in one place, so the sidebar, the phone's bottom bar and the
 * top bar's page name always agree.
 *
 * Merchants see a short main menu in plain words (what they do every day), settings, and
 * the detailed monitoring screens folded under 「くわしい画面」: those are for checking
 * when something looks wrong, not for daily use.
 */

export type NavIconKey =
  | "home"
  | "newListing"
  | "review"
  | "products"
  | "orders"
  | "analytics"
  | "autoPublish"
  | "templates"
  | "connect"
  | "billing"
  | "sync"
  | "inventory"
  | "commerce"
  | "errors"
  | "health"
  | "audit"
  | "ops";

/** Which live count a link shows as a badge (see Sidebar). */
export type NavBadgeKey = "review" | "orders" | "errors";

export interface NavLink {
  href: string;
  label: string;
  icon: NavIconKey;
  badge?: NavBadgeKey;
}

export const NAV_MAIN: NavLink[] = [
  { href: "/dashboard", label: "ホーム", icon: "home" },
  // V2 直接出品: from photos straight to BASE (and eBay), one tap away on the phone too.
  { href: "/products/new", label: "出品する", icon: "newListing" },
  { href: "/drafts", label: "確認待ち", icon: "review", badge: "review" },
  { href: "/products", label: "商品", icon: "products" },
  { href: "/orders", label: "注文", icon: "orders", badge: "orders" },
  { href: "/analytics", label: "売上・分析", icon: "analytics" },
];

export const NAV_SETTINGS: NavLink[] = [
  { href: "/auto-publish-setup", label: "自動出品の設定", icon: "autoPublish" },
  // V2 専用テンプレート: the shop's fixed text added to every description.
  { href: "/templates", label: "定型文", icon: "templates" },
  { href: "/onboarding", label: "BASE・eBayの接続", icon: "connect" },
  { href: "/billing", label: "プラン・各種設定", icon: "billing" },
];

export const NAV_DETAILS: NavLink[] = [
  { href: "/sync-errors", label: "同期エラー", icon: "errors", badge: "errors" },
  { href: "/channel-sync", label: "同期の状況", icon: "sync" },
  { href: "/inventory", label: "在庫の監視", icon: "inventory" },
  { href: "/commerce", label: "利益と売れ行き", icon: "commerce" },
  { href: "/system-health", label: "システムの状態", icon: "health" },
  { href: "/audit-log", label: "操作の記録", icon: "audit" },
];

export const NAV_OPERATOR: NavLink = { href: "/ops", label: "運営ダッシュボード", icon: "ops" };

/** The phone's bottom bar: the four most used, the rest under 「その他」. */
export const NAV_MOBILE: NavLink[] = NAV_MAIN.slice(0, 4);

function normalize(path: string): string {
  const p = path.replace(/\/+$/, "");
  return p === "" ? "/" : p;
}

function covers(p: string, h: string): boolean {
  return p === h || p.startsWith(`${h}/`);
}

/**
 * A link is active on its own page and the pages under it (/products/detail/ etc.), except
 * where a more specific link has the page (/products/new/ is 出品する, not 商品).
 */
export function isNavActive(pathname: string | null | undefined, href: string): boolean {
  if (!pathname) return false;
  const p = normalize(pathname);
  const h = normalize(href);
  if (!covers(p, h)) return false;
  const all = [...NAV_MAIN, ...NAV_SETTINGS, ...NAV_DETAILS, NAV_OPERATOR];
  return !all.some((l) => {
    const other = normalize(l.href);
    return other.length > h.length && other.startsWith(`${h}/`) && covers(p, other);
  });
}

/** The page name for the top bar; null for pages outside the menu. */
export function navLabelFor(pathname: string | null | undefined): string | null {
  const all = [...NAV_MAIN, ...NAV_SETTINGS, ...NAV_DETAILS, NAV_OPERATOR];
  const hit = all.find((l) => isNavActive(pathname, l.href));
  return hit?.label ?? null;
}

/** The folded group opens by itself when the current page is in it. */
export function detailsOpenFor(pathname: string | null | undefined): boolean {
  return NAV_DETAILS.some((l) => isNavActive(pathname, l.href));
}
