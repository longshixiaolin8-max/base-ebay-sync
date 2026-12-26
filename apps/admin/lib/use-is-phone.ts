"use client";

import { useSyncExternalStore } from "react";

/** The width where the bottom navigation appears and the review screen shows one thing at a time (globals.css). */
export const PHONE_QUERY = "(max-width: 900px)";

function subscribe(onChange: () => void): () => void {
  const query = window.matchMedia(PHONE_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

export function useIsPhone(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(PHONE_QUERY).matches,
    () => false,
  );
}
