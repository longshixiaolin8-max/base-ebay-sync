import { dispatchPoll } from "@ai-ec/lambda-ebay-webhook";
import type { NextRequest } from "next/server";
import { invokeJobRoute } from "../../../../lib/invoke-job-route";

// Drains the jobs table's "ebay_platform_notification_poll" rows -- the dispatcher half of
// ebay-webhook's own Lambda package (see @ai-ec/lambda-ebay-webhook's dispatchPoll export;
// the public webhook endpoints themselves live at /webhooks/ebay/*).
async function route(req: NextRequest): Promise<Response> {
  return invokeJobRoute(req, dispatchPoll);
}

export const GET = route;
export const POST = route;
