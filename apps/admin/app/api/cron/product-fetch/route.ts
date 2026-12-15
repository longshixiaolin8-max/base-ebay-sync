import { handler } from "@ai-ec/lambda-product-fetch";
import type { NextRequest } from "next/server";
import { continuationCursor, invokeJobRoute } from "../../../../lib/invoke-job-route";

// Was EventBridge's ProductFetchSchedule (rate: 15 min) -- now driven by Supabase pg_cron
// (via pg_net's net.http_post) or Vercel Cron, gated by CRON_SECRET either way.
async function route(req: NextRequest): Promise<Response> {
  return invokeJobRoute(req, () => handler({ after: continuationCursor(req) }));
}

export const GET = route;
export const POST = route;
