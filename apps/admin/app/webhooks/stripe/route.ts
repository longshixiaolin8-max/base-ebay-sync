import { handler } from "@ai-ec/lambda-stripe-webhook";
import type { NextRequest } from "next/server";
import { invokeLambdaHttp } from "../../../lib/lambda-adapter";

export async function POST(req: NextRequest): Promise<Response> {
  return invokeLambdaHttp(handler, req);
}
