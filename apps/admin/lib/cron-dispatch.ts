import { jobWorkSignals, recordScheduledRunsOk } from "@ai-ec/db";
import { getDb } from "@ai-ec/lambda-shared";
import { NextResponse, type NextRequest } from "next/server";
import { requireCronSecret } from "./cron-auth";
import { dueScheduledRoutes, gatedJobTypes, planDispatch, type QueueSignal } from "./cron-schedule";

export interface DispatchDeps {
  signals: (types: string[]) => Promise<ReadonlyMap<string, QueueSignal>>;
  recordIdle: (routes: string[], durationMs: number) => Promise<void>;
}

const dbDeps: DispatchDeps = {
  signals: (types) => jobWorkSignals(getDb(), types),
  recordIdle: (routes, durationMs) => recordScheduledRunsOk(getDb(), routes, durationMs),
};

/**
 * POST /api/cron/dispatch?at=<scheduledTime ms>: which of the routes due at that minute are
 * worth waking (worker.ts asks this first). One query over the job queues instead of one
 * Worker invocation and one database connection per queue route: on most minutes every
 * queue is empty (production, 2026-12-08..18: 4 jobs in all). Routes skipped for an empty
 * queue get a success in scheduled_runs, so the health view does not call them late.
 */
export async function dispatchRoute(req: NextRequest, deps: DispatchDeps = dbDeps): Promise<NextResponse> {
  const denied = requireCronSecret(req);
  if (denied) return denied;

  const atParam = Number(req.nextUrl.searchParams.get("at"));
  const at = Number.isFinite(atParam) && atParam > 0 ? atParam : Date.now();
  const startedAt = Date.now();
  try {
    const due = dueScheduledRoutes(at);
    const types = gatedJobTypes(due);
    const signals = types.length > 0 ? await deps.signals(types) : new Map<string, QueueSignal>();
    const { call, idle } = planDispatch(due, signals);
    try {
      await deps.recordIdle(idle, Date.now() - startedAt);
    } catch (err) {
      // Evidence only: never a reason to change what runs.
      console.error("dispatch: recording idle routes failed:", (err as Error).message);
    }
    return NextResponse.json({ ok: true, result: { call, idle } });
  } catch (err) {
    console.error("dispatch failed:", (err as Error).message);
    return NextResponse.json({ ok: false, error: (err as Error).message }, { status: 500 });
  }
}
