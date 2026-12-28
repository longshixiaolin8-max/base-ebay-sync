import { useEffect } from "react";

const ASK = "変更はまだ保存していません。保存しないで、このページを離れますか？";

/** How many forms on the page hold something not saved: however many, leaving asks once. */
let holding = 0;

const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();

const place = (url: { pathname: string; search: string }) => url.pathname.replace(/\/+$/, "") + url.search;

// Links inside the app change the page without unloading it. Seen before the router sees them.
function onClick(e: MouseEvent) {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const link = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
  if (!link || link.target === "_blank" || link.origin !== location.origin || place(link) === place(location)) return;
  if (window.confirm(ASK)) return;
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
