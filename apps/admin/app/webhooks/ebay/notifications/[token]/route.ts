import { handler } from "@ai-ec/lambda-ebay-webhook";
import type { NextRequest } from "next/server";
import { invokeLambdaHttp } from "../../../../../lib/lambda-adapter";

type Params = { params: Promise<{ token: string }> };

async function route(req: NextRequest, { params }: Params): Promise<Response> {
  return invokeLambdaHttp(handler, req, await params);
}

export const GET = route;
export const POST = route;
