import { handler } from "@ai-ec/lambda-admin-api";
import type { NextRequest } from "next/server";
import { invokeLambdaHttp } from "../../../lib/lambda-adapter";

/**
 * Every /admin/* route, collapsed into one catch-all -- admin-api's own handler already
 * does its own internal routing from event.rawPath/requestContext.http.method (never from
 * API Gateway path parameters), so this changes nothing about route behavior. The old CDK
 * version of this same collapse existed for a different reason (API Gateway's 20KB
 * resource-policy size limit); that constraint doesn't exist on Vercel, but the pattern
 * is kept because admin-api's handler already depends on it.
 */
async function route(req: NextRequest): Promise<Response> {
  return invokeLambdaHttp(handler, req);
}

export const GET = route;
export const POST = route;
export const PATCH = route;
export const DELETE = route;
