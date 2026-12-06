import { handler } from "@ai-ec/lambda-ebay-webhook";
import type { NextRequest } from "next/server";
import { invokeLambdaHttp } from "../../../../../lib/lambda-adapter";

type Params = { params: Promise<{ token: string }> };

export async function POST(req: NextRequest, { params }: Params): Promise<Response> {
  return invokeLambdaHttp(handler, req, await params);
}
