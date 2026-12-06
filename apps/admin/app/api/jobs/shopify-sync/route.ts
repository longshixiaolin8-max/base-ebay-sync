import { handler } from "@ai-ec/lambda-shopify-sync-worker";
import type { NextRequest } from "next/server";
import { invokeJobRoute } from "../../../../lib/invoke-job-route";

// Drains the jobs table's "shopify_sync" rows -- was the shopifySync SQS queue's Lambda event source.
async function route(req: NextRequest): Promise<Response> {
  return invokeJobRoute(req, handler);
}

export const GET = route;
export const POST = route;
