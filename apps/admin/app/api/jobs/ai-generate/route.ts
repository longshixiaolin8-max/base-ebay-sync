import { handler } from "@ai-ec/lambda-ai-generate-worker";
import type { NextRequest } from "next/server";
import { invokeJobRoute } from "../../../../lib/invoke-job-route";

// Was the ai_generate SQS queue's own Lambda event source -- now drains the jobs table's
// "ai_generate" rows (see @ai-ec/db's jobs.ts). Needs a frequent poll (Supabase pg_cron)
// to stay responsive now that nothing pushes to it.
async function route(req: NextRequest): Promise<Response> {
  return invokeJobRoute(req, handler);
}

export const GET = route;
export const POST = route;
