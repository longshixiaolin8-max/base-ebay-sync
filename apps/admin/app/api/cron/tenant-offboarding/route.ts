import { handler } from "@ai-ec/lambda-tenant-offboarding";
import type { NextRequest } from "next/server";
import { invokeJobRoute } from "../../../../lib/invoke-job-route";

// Was EventBridge's TenantOffboardingSchedule (rate: 1 hour).
async function route(req: NextRequest): Promise<Response> {
  return invokeJobRoute(req, handler);
}

export const GET = route;
export const POST = route;
