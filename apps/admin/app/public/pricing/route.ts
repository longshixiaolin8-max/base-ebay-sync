import { handler } from "@ai-ec/lambda-signup";
import type { NextRequest } from "next/server";
import { invokeLambdaHttp } from "../../../lib/lambda-adapter";

// Same signup Lambda handler as /api/signup -- it already branches internally on
// `GET /public/pricing` vs its default POST-signup behavior (see handler.ts).
export async function GET(req: NextRequest): Promise<Response> {
  return invokeLambdaHttp(handler, req);
}
