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

// Links inside the app change the page without unloading it. Seen before the router sees them.
function onClick(e: MouseEvent) {
  const ask = e.button === 0 ? question(e) : null;
  if (ask === null || window.confirm(ask)) return;
  e.preventDefault();
  e.stopPropagation();
}

/** While something on the page is not saved, leaving it (a link, a reload, closing the tab) asks first. */
export function useUnsavedGuard(unsaved: boolean) {
  useEffect(() => {
    if (!unsaved) return;
    if (holding++ === 0) {
      window.addEventListener("beforeunload", onUnload);
      document.addEventListener("click", onClick, true);
    }
    return () => {
      if (--holding > 0) return;
      window.removeEventListener("beforeunload", onUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [unsaved]);
}
