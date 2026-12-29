"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { apiGet } from "@/lib/api-client";
import { useToast } from "@/components/Toast";
import { describeConnectError, goConnect } from "@/lib/channel-connect";
import { detailsOpenFor, isNavActive, NAV_DETAILS, NAV_MAIN, NAV_OPERATOR, NAV_SETTINGS, type NavLink } from "@/lib/nav";
import { useNavCounts } from "@/lib/use-nav-counts";
import { planLabel } from "@/lib/format";
import { isOperatorEmail } from "@/lib/operator";
import { getCurrentUser } from "@/lib/supabase-client";
import { useSignOut } from "@/lib/use-sign-out";
import { useMobileNav } from "@/components/MobileNav";
import { NavIcon } from "@/components/NavIcon";
import { PlanUsageWidget } from "@/components/dashboard/PlanUsageWidget";
import { BrandMark } from "@/components/BrandMark";
import { channelStateText } from "@/lib/channel-state-copy";
import { LOGIN_LOST_LABEL, loginLost } from "@/lib/connection-copy";

interface ChannelState {
  state: "HEALTHY" | "DEGRADED" | "ISOLATED" | "RECOVERING" | "RECONCILING";
  reasons?: string[];
}

function statusDotClass(state?: ChannelState["state"]): string {
  if (state === "HEALTHY") return "ok";
  if (state === "ISOLATED" || state === "RECONCILING") return "error";
  return "warn"; // DEGRADED / RECOVERING, or unknown while still loading
}

export function Sidebar() {
  const pathname = usePathname();
  const { open, close } = useMobileNav();
  const { signingOut, handleSignOut } = useSignOut();
  const { notify } = useToast();
  const [email, setEmail] = useState<string | null>(null);
  const [baseState, setBaseState] = useState<ChannelState | null>(null);
  const [ebayState, setEbayState] = useState<ChannelState | null>(null);
  const [usage, setUsage] = useState<{ products: { used: number; limit: number } } | null>(null);
  const [plan, setPlan] = useState<string | null>(null);
  // next.config.mjs's trailingSlash:true means the real route is "/login/", not "/login" --
  // an exact-match check without normalizing this let the sidebar (and its logout button)
  // render on top of the unauthenticated login screen in every real deploy. /signup is the
  // other public, unauthenticated page (Phase 2's self-service signup flow); "" is the root
  // "/" itself, now the public landing page (Phase 4) rather than a redirect to /dashboard.
  const normalizedPath = pathname?.replace(/\/$/, "");
  const isPublicPage =
    normalizedPath === "" ||
    normalizedPath === "/login" ||
    normalizedPath === "/signup" ||
    normalizedPath === "/forgot-password" ||
    normalizedPath === "/terms" ||
    normalizedPath === "/privacy" ||
    normalizedPath === "/legal" ||
    normalizedPath === "/support";

  // Tapping a nav link should close the drawer on mobile, same as tapping the backdrop
  // -- staying open after navigating reads as broken, not intentional. A no-op on
  // desktop, where the sidebar is never in the closed state to begin with.
  useEffect(() => {
    close();
  }, [pathname, close]);

  useEffect(() => {
    if (isPublicPage) return;
    getCurrentUser()
      .then((user) => setEmail(user?.email ?? null))
      .catch(() => setEmail(null));
    apiGet<ChannelState>("/admin/sync/state?channel=base")
      .then(setBaseState)
      .catch(() => {});
    apiGet<ChannelState>("/admin/sync/state?channel=ebay")
      .then(setEbayState)
      .catch(() => {});
    apiGet<{ products: { used: number; limit: number } }>("/admin/usage")
      .then(setUsage)
      .catch(() => {});
    apiGet<{ plan: string }>("/admin/billing/status")
      .then((res) => setPlan(res.plan))
      .catch(() => {});
  }, [isPublicPage]);

  const counts = useNavCounts(!isPublicPage);
  const [detailsOpen, setDetailsOpen] = useState(false);
  useEffect(() => {
    if (detailsOpenFor(pathname)) setDetailsOpen(true);
  }, [pathname]);

  if (isPublicPage) return null;

  const renderLink = (link: NavLink) => {
    const badge = link.badge ? counts.badges[link.badge] : 0;
    return (
      <Link key={link.href} href={link.href} data-active={isNavActive(pathname, link.href) || undefined}>
        <NavIcon name={link.icon} />
        {link.label}
        {badge > 0 && <span className={`sidebar-nav-badge${link.badge === "errors" ? " muted" : ""}`}>{badge}</span>}
      </Link>
    );
  };

  // The public GET /oauth/ebay/authorize route was removed (round 12 hardening --
  // "public OAuth authorize routeを廃止"): OAuth connect now always starts from this
  // authenticated admin session, via GET /admin/oauth/ebay/authorize-url, which mints the
  // signed state for *this caller's own* tenantId server-side rather than trusting a
  // client-supplied one.
  async function reconnect(channel: "base" | "ebay") {
    try {
      await goConnect(channel);
    } catch (err) {
      notify(describeConnectError(channel, err));
    }
  }

  const initial = email ? email[0]!.toUpperCase() : "?";

  return (
    <aside className="sidebar" data-open={open}>
      <Link href="/dashboard" className="app-brand sidebar-brand">
        <BrandMark />
        BASE <span className="app-brand-ebay">eBay</span> Sync
      </Link>
      <nav className="sidebar-nav" aria-label="メニュー">
        {NAV_MAIN.map(renderLink)}
        <div className="sidebar-nav-heading">設定</div>
        {NAV_SETTINGS.map(renderLink)}
        <details className="sidebar-nav-details" open={detailsOpen} onToggle={(e) => setDetailsOpen((e.target as HTMLDetailsElement).open)}>
          <summary>
            くわしい画面
            {!detailsOpen && counts.badges.errors > 0 && <span className="sidebar-nav-dot" aria-label="同期エラーがあります" />}
          </summary>
          {NAV_DETAILS.map(renderLink)}
          {isOperatorEmail(email) && renderLink(NAV_OPERATOR)}
        </details>
      </nav>

      <div className="sidebar-spacer" />

      <div className="sidebar-status">
        {(
          [
            ["base", "BASE", baseState],
            ["ebay", "eBay", ebayState],
          ] as const
        ).map(([channel, name, now]) => (
          <div key={channel} className="sidebar-status-row">
            <span className={`status-dot ${statusDotClass(now?.state)}`} />
            {name} {loginLost(now) ? LOGIN_LOST_LABEL : channelStateText(now?.state)}
            {/* Only a lost login is mended by connecting again; a site that is busy is not. */}
            {loginLost(now) && (
              <button type="button" onClick={() => reconnect(channel)} className="reconnect-link">
                再接続
              </button>
            )}
          </div>
        ))}
      </div>

      {usage && plan && <PlanUsageWidget planLabel={planLabel(plan)} productsUsed={usage.products.used} productsLimit={usage.products.limit} />}

      <Link href="/support" className="sidebar-support">困ったときは(サポート)</Link>

      <div className="sidebar-user">
        <span className="avatar">{initial}</span>
        <div className="sidebar-user-info">
          <div className="sidebar-user-email">{email ?? "..."}</div>
        </div>
        <button type="button" className="ghost" onClick={handleSignOut} disabled={signingOut} style={{ padding: "0.3rem 0.5rem" }}>
          {signingOut ? "..." : "ログアウト"}
        </button>
      </div>
    </aside>
  );
}
