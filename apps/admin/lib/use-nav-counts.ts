"use client";

import { useEffect, useState } from "react";
import { apiGet } from "./api-client";
import { todayTasks, type TodaySummary } from "@/components/dashboard/today-tasks";
import type { NavBadgeKey } from "./nav";

export interface NavCounts {
  /** Per badge key, for the menu. */
  badges: Record<NavBadgeKey, number>;
  /** How many things on the home's 「やること」 list (the top bar's bell). */
  todo: number;
  today: TodaySummary | null;
}

const EMPTY: NavCounts = { badges: { review: 0, orders: 0, errors: 0 }, todo: 0, today: null };

// The sidebar, the top bar and the bottom bar all want the same numbers: one request
// per page view, shared, instead of one each.
let inflight: { at: number; promise: Promise<NavCounts> } | null = null;
const SHARE_MS = 30_000;

// One request: /admin/today carries the review count too (it used to take a second call,
// to /admin/drafts, which loads the whole review list for one number).
async function fetchCounts(): Promise<NavCounts> {
  const today = await apiGet<TodaySummary>("/admin/today").catch(() => null);
  if (!today) return EMPTY;
  return {
    badges: {
      review: today.listingHolds + today.priceHolds + (today.reviewPending ?? 0),
      orders: today.unshipped.count,
      errors: today.syncErrors,
    },
    todo: todayTasks(today).length,
    today,
  };
}

export function useNavCounts(enabled: boolean): NavCounts {
  const [counts, setCounts] = useState<NavCounts>(EMPTY);
  useEffect(() => {
    if (!enabled) return;
    if (!inflight || Date.now() - inflight.at > SHARE_MS) inflight = { at: Date.now(), promise: fetchCounts() };
    let alive = true;
    inflight.promise.then((c) => alive && setCounts(c)).catch(() => {});
    return () => {
      alive = false;
    };
  }, [enabled]);
  return counts;
}
