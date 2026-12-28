/** Where signing in leads: the page that asked for it (a link in a mail, a bookmark), else the home page. */
const HOME = "/dashboard";

/** The first part of each page behind the sign-in. Nothing else is ever opened from an address. */
const PAGES = new Set(["analytics", "audit-log", "auto-publish-setup", "billing", "channel-sync", "commerce", "dashboard", "drafts", "inventory", "onboarding", "ops", "orders", "products", "sync-errors", "system-health", "templates"]);

const firstPart = (pathname: string) => pathname.split("/")[1] ?? "";

/** The sign-in page's address, with the page to come back to. */
export function signInHref(here: { pathname: string; search: string }): string {
  return PAGES.has(firstPart(here.pathname)) ? `/login/?next=${encodeURIComponent(here.pathname + here.search)}` : "/login/";
}

/** The page to open after signing in. Anyone can write the address, so another site is never one. */
export function returnTo(search: string): string {
  const next = new URLSearchParams(search).get("next");
  if (!next) return HOME;
  try {
    const site = "https://this-site.invalid";
    const url = new URL(next, site);
    return url.origin === site && next.startsWith("/") && PAGES.has(firstPart(url.pathname)) ? url.pathname + url.search : HOME;
  } catch {
    return HOME;
  }
}

/** The name of api-client's own error for it. */
export const CONNECTION_ERROR = "ConnectionError";

/** The sign-in could not be renewed for want of a connection: it still holds, unlike one that ended. */
export function isConnectionLost(err: unknown): boolean {
  const name = (err as { name?: unknown } | null | undefined)?.name;
  return name === "AuthRetryableFetchError" || name === CONNECTION_ERROR || (err instanceof TypeError && /fetch|network|load failed/i.test(err.message));
}
