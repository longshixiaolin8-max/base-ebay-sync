import { useEffect } from "react";

const ASK = "変更はまだ保存していません。保存しないで、このページを離れますか？";

const same = (path: string) => path.replace(/\/+$/, "");

/** While something on the page is not saved, leaving it (a link, a reload, closing the tab) asks first. */
export function useUnsavedGuard(unsaved: boolean) {
  useEffect(() => {
    if (!unsaved) return;
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    // Links inside the app change the page without unloading it. Seen before the router sees them.
    const onClick = (e: MouseEvent) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const link = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!link || link.target === "_blank" || link.origin !== location.origin || same(link.pathname) === same(location.pathname)) return;
      if (window.confirm(ASK)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("beforeunload", onUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [unsaved]);
}
