import { handler } from "@ai-ec/lambda-signup";
import type { NextRequest } from "next/server";
import { invokeLambdaHttp } from "../../../lib/lambda-adapter";

// /api/signup, not the old API Gateway path /signup -- that path is this same Next.js app's
// own signup *page* (app/signup/page.tsx), and a route.ts/page.tsx pair can't share one URL.
// Internal-only contract (apps/admin/app/signup/page.tsx is the only caller), so moving it
// needed no coordination with anything external -- unlike /oauth/*/callback or /webhooks/*.
export async function POST(req: NextRequest): Promise<Response> {
  return invokeLambdaHttp(handler, req);
}
