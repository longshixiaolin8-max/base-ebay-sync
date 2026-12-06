import { handler } from "@ai-ec/lambda-db-migrate";
import type { NextRequest } from "next/server";
import { invokeJobRoute } from "../../../../lib/invoke-job-route";

// Was invoked manually (AWS Console "Test" / `aws lambda invoke`) once per fresh
// environment and whenever new migrations are added -- same manual-invocation model here,
// just over HTTP (curl, or a deploy-pipeline step) instead of the AWS SDK. Gated by the
// same CRON_SECRET as the scheduled/job routes rather than a separate secret: this is
// invoked rarely and only by a human or CI step that already holds that secret.
export async function POST(req: NextRequest): Promise<Response> {
  return invokeJobRoute(req, handler);
}
