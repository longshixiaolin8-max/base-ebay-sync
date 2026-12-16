"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { navLabelFor } from "@/lib/nav";
import { useNavCounts } from "@/lib/use-nav-counts";
import { getCurrentUser } from "@/lib/supabase-client";
import { useSignOut } from "@/lib/use-sign-out";
import { useMobileNav } from "@/components/MobileNav";
import { BellIcon, MenuIcon, SearchIcon } from "@/components/icons";
import { DropdownMenu } from "@/components/ui/DropdownMenu";

interface TopbarProps {
  /** When given, renders a functional search box that calls back on every keystroke
   *  instead of the plain decorative placeholder shown on pages with no list to filter. */
  onSearch?: (query: string) => void;
  searchPlaceholder?: string;
}

export function Topbar({ onSearch, searchPlaceholder }: TopbarProps) {
  const pathname = usePathname();
  const { toggle } = useMobileNav();
  const isLoginPage = pathname?.replace(/\/$/, "") === "/login";
  const [email, setEmail] = useState<string | null>(null);
  const { signingOut, handleSignOut } = useSignOut();

  useEffect(() => {
    if (isLoginPage) return;
    getCurrentUser()
      .then((user) => setEmail(user?.email ?? null))
      .catch(() => setEmail(null));
  }, [isLoginPage]);

  const counts = useNavCounts(!isLoginPage);
  if (isLoginPage) return null;

  const title = navLabelFor(pathname) ?? "";
  const initial = email ? email[0]!.toUpperCase() : "?";

  return (
    <header className="app-topbar">
      <button type="button" className="icon-button menu-button" onClick={toggle} aria-label="メニューを開く">
        <MenuIcon />
      </button>
      <div className="topbar-breadcrumb">
        <strong>{title}</strong>
      </div>
      {onSearch && (
        <div className="topbar-search">
          <SearchIcon />
          <input
            type="text"
            placeholder={searchPlaceholder ?? "商品名・SKUで検索..."}
            onChange={(e) => onSearch(e.target.value)}
            aria-label={searchPlaceholder ?? "商品名・SKUで検索"}
          />
        </div>
      )}
      <div className="topbar-actions">
        <Link href="/dashboard/" className="icon-button" aria-label={counts.todo > 0 ? `やることが${counts.todo}件あります` : "やること"}>
          <BellIcon />
          {counts.todo > 0 && <span className="icon-button-badge">{counts.todo > 99 ? "99+" : counts.todo}</span>}
        </Link>
        <DropdownMenu label="アカウントメニュー" align="right" trigger={<span className="avatar">{initial}</span>}>
          <div className="dropdown-menu-meta">
            <div className="dropdown-menu-meta-name">{email ?? "..."}</div>
          </div>
          <Link href="/billing" className="dropdown-menu-item">
            プラン・各種設定
          </Link>
          <button type="button" className="dropdown-menu-item" onClick={handleSignOut} disabled={signingOut}>
            {signingOut ? "ログアウト中..." : "ログアウト"}
          </button>
        </DropdownMenu>
      </div>
    </header>
  );
}
