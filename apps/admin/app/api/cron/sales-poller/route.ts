import { handler } from "@ai-ec/lambda-sales-poller";
import type { NextRequest } from "next/server";
import { continuationCursor, invokeJobRoute } from "../../../../lib/invoke-job-route";

// Was EventBridge's SalesPollerSchedule (rate: 1 min prod / 15 min dev) -- the tightest
// schedule of the 5 former EventBridge rules, so this is the one most likely to need
// Supabase pg_cron (sub-minute/every-minute) rather than Vercel Cron's own granularity.
async function route(req: NextRequest): Promise<Response> {
  return invokeJobRoute(req, () => handler({ after: continuationCursor(req) }));
}

export const GET = route;
export const POST = route;
