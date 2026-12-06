import { callback } from "@ai-ec/lambda-oauth-ebay";
import type { NextRequest } from "next/server";
import { invokeLambdaHttp } from "../../../../lib/lambda-adapter";

export async function GET(req: NextRequest): Promise<Response> {
  return invokeLambdaHttp(callback, req);
}
