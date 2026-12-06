import { handler } from "@ai-ec/lambda-ebay-webhook";
import type { NextRequest } from "next/server";
import { invokeLambdaHttp } from "../../../../lib/lambda-adapter";

async function route(req: NextRequest): Promise<Response> {
  return invokeLambdaHttp(handler, req);
}

export const GET = route;
export const POST = route;
