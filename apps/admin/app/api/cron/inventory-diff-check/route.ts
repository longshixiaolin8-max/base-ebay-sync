import { handler } from "@ai-ec/lambda-inventory-diff-check";
import type { NextRequest } from "next/server";
import { continuationCursor, invokeJobRoute } from "../../../../lib/invoke-job-route";

// Was EventBridge's InventoryDiffCheckSchedule (rate: 6 hours).
async function route(req: NextRequest): Promise<Response> {
  return invokeJobRoute(req, () => handler({ after: continuationCursor(req) }));
}

export const GET = route;
export const POST = route;
