"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useMobileNav } from "@/components/MobileNav";
import { MoreIcon } from "@/components/icons";
import { NavIcon } from "@/components/NavIcon";
import { isNavActive, NAV_MOBILE } from "@/lib/nav";
import { useNavCounts } from "@/lib/use-nav-counts";

const PUBLIC_PATHS = new Set(["", "/login", "/signup", "/forgot-password", "/terms", "/privacy", "/legal", "/support"]);

/**
 * Mobile-first primary navigation. The existing sidebar remains the complete navigation
 * surface and is opened from "その他", while the four highest-frequency operational
 * destinations stay one tap away.
 */
export function MobileBottomNav() {
  const pathname = usePathname();
  const { toggle } = useMobileNav();
  const normalizedPath = pathname?.replace(/\/$/, "") ?? "";
  const isPublic = PUBLIC_PATHS.has(normalizedPath);
  const counts = useNavCounts(!isPublic);

  if (isPublic) return null;

  return (
    <nav className="mobile-bottom-nav" aria-label="主要ナビゲーション">
      {NAV_MOBILE.map((item) => {
        const badge = item.badge && item.badge !== "errors" ? counts.badges[item.badge] : 0;
        return (
          <Link key={item.href} href={item.href} className="mobile-bottom-nav-item" data-active={isNavActive(pathname, item.href) || undefined}>
            <NavIcon name={item.icon} aria-hidden="true" />
            <span>{item.label}</span>
            {badge > 0 && <span className="mobile-bottom-nav-badge">{badge}</span>}
          </Link>
        );
      })}
      <button
        type="button"
        className="mobile-bottom-nav-item mobile-bottom-nav-more"
        onClick={toggle}
        aria-label="その他の機能を開く"
      >
        <MoreIcon aria-hidden="true" />
        <span>その他</span>
      </button>
    </nav>
  );
}
