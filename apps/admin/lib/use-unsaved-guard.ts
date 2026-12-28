import { useEffect } from "react";

const ASK = "変更はまだ保存していません。保存しないで、このページを離れますか？";
const ASK_TAB = "変更はまだ保存していません。保存しないで、ほかのタブに移りますか？";

/** How many forms on the page hold something not saved: however many, leaving asks once. */
let holding = 0;

const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();

const place = (url: { pathname: string; search: string }) => url.pathname.replace(/\/+$/, "") + url.search;

/** What to ask before this click takes the form away; null when it does not. */
export function question(e: MouseEvent): string | null {
  const from = e.target as Element | null;
  // A settings tab replaces the form under it, on the same page.
  if (from?.closest?.('[role="tab"][aria-selected="false"]')) return ASK_TAB;
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return null;
  const link = from?.closest?.("a[href]") as HTMLAnchorElement | null;
  if (!link || link.target === "_blank" || link.origin !== location.origin || place(link) === place(location)) return null;
  return ASK;
}

/** Where the page is: `n` counts its places in the browser's history, null where the browser does not say. */
interface Spot { path: string; id: string | null; n: number | null }
const spot = (): Spot => ({
  path: location.pathname.replace(/\/+$/, ""),
  id: new URLSearchParams(location.search).get("id"),
  n: (window as { navigation?: { currentEntry?: { index: number } | null } }).navigation?.currentEntry?.index ?? null,
});

/**
 * How far to go in the history to undo a "back" or "forward"; 0 when the form is still there. The
 * same page with another `id` shows another product; without one it shows its list, and what was
 * typed is there when the product is opened again.
 */
export function wayBack(from: Spot, to: Spot): number {
  if (from.path === to.path && (from.id === to.id || !from.id || !to.id)) return 0;
  // Without the browser's count: the phone's back button, one step.
  return (from.n !== null && to.n !== null && from.n - to.n) || 1;
}

let held: Spot | null = null;
/** On the way back to the form after "no": the page never left the screen, so nobody else hears of it. */
let returning = false;

const note = () => void (held = spot());

// The phone's back button. The address has changed by now and the page has not: the router
// hears of it after this, and only when leaving is fine.
function onPop(e: PopStateEvent) {
  if (holding === 0) return;
  const now = spot();
  const steps = held ? wayBack(held, now) : 0;
  if (returning) {
    returning = false;
    if (steps === 0) return e.stopImmediatePropagation();
  }
  if (steps === 0 || window.confirm(ASK)) {
    held = now;
    return;
  }
  e.stopImmediatePropagation();
  returning = true;
  window.history.go(steps);
}

// Browsers call these in the order they were added, and the router takes the form off the screen at
// once. So this is added before the router's, when the page loads: MobileNav.tsx loads this file.
if (typeof window !== "undefined") window.addEventListener("popstate", onPop, true);

// Links inside the app change the page without unloading it. Seen before the router sees them.
function onClick(e: MouseEvent) {
  setTimeout(() => holding > 0 && note()); // a click may open a part of the page under an address of its own
  const ask = e.button === 0 ? question(e) : null;
  if (ask === null || window.confirm(ask)) return;
  e.preventDefault();
  e.stopPropagation();
}

/** While something on the page is not saved, leaving it (a link, the back button, a reload, closing the tab) asks first. */
export function useUnsavedGuard(unsaved: boolean) {
  useEffect(() => {
    if (!unsaved) return;
    if (holding++ === 0) {
      window.addEventListener("beforeunload", onUnload);
      document.addEventListener("click", onClick, true);
      note();
    }
    return () => {
      if (--holding > 0) return;
      window.removeEventListener("beforeunload", onUnload);
      document.removeEventListener("click", onClick, true);
      returning = false;
    };
  }, [unsaved]);
}
