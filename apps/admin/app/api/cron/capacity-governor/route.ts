import { handler } from "@ai-ec/lambda-capacity-governor";
import type { NextRequest } from "next/server";
import { invokeJobRoute } from "../../../../lib/invoke-job-route";

// V14.1 収益連動型自動スケーリング: once a day, measure free-tier usage and money, record the
// decision and tell the operator when it changes. It never buys anything by itself.
async function route(req: NextRequest): Promise<Response> {
  return invokeJobRoute(req, handler);
}

export const GET = route;
export const POST = route;
