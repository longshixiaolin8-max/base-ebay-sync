import { handler } from "@ai-ec/lambda-price-guard";
import type { NextRequest } from "next/server";
import { continuationCursor, invokeJobRoute } from "../../../../lib/invoke-job-route";

// V15: hourly automatic repricing (each eBay listing is checked about once a day).
async function route(req: NextRequest): Promise<Response> {
  return invokeJobRoute(req, () => handler({ after: continuationCursor(req) }));
}

export const GET = route;
export const POST = route;
