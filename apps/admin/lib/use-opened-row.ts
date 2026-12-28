import { useEffect, useRef } from "react";
import { PHONE_QUERY, useIsPhone } from "./use-is-phone";

/**
 * A list whose rows open beside it (`sideRef` goes on what opens).
 * - Phone: the opened row takes the whole screen and follows the address, so the phone's own back
 *   button returns to the list, at the place it was left.
 * - A window too narrow for two columns: what opened lands under the list, so go there, and back
 *   again when it closes.
 */
export function useOpenedRow(openId: string | null, setOpenId: (id: string | null) => void) {
  const isPhone = useIsPhone();
  const sideRef = useRef<HTMLDivElement>(null);
  const listScroll = useRef(0);
  const cameDown = useRef(false);

  useEffect(() => {
    const follow = () => {
      if (window.matchMedia(PHONE_QUERY).matches) setOpenId(new URLSearchParams(window.location.search).get("id"));
    };
    follow();
    window.addEventListener("popstate", follow);
    return () => window.removeEventListener("popstate", follow);
  }, [setOpenId]);

  useEffect(() => {
    if (isPhone) {
      window.scrollTo(0, openId ? 0 : listScroll.current);
      return;
    }
    const top = sideRef.current?.getBoundingClientRect().top;
    if (openId && top !== undefined && top > window.innerHeight * 0.6) {
      if (!cameDown.current) listScroll.current = window.scrollY;
      cameDown.current = true;
      sideRef.current?.scrollIntoView({ block: "start" });
    } else if (!openId && cameDown.current) {
      cameDown.current = false;
      window.scrollTo(0, listScroll.current);
    }
  }, [isPhone, openId]);

  function openOnPhone(id: string) {
    listScroll.current = window.scrollY;
    const params = new URLSearchParams(window.location.search);
    params.set("id", id);
    window.history.pushState(null, "", `?${params.toString()}`);
    setOpenId(id);
  }

  function backToList() {
    const params = new URLSearchParams(window.location.search);
    params.delete("id");
    window.history.replaceState(null, "", params.size > 0 ? `?${params.toString()}` : window.location.pathname);
    setOpenId(null);
  }

  return { isPhone, sideRef, openOnPhone, backToList };
}
