import { handler } from "@ai-ec/lambda-dlq-redrive";
import type { NextRequest } from "next/server";
import { invokeJobRoute } from "../../../../lib/invoke-job-route";

// Was EventBridge's DlqRedriveSchedule (rate: 30 min).
async function route(req: NextRequest): Promise<Response> {
  return invokeJobRoute(req, handler);
}

export const GET = route;
export const POST = route;
