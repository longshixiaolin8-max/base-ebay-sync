import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from "aws-lambda";
import { NextResponse, type NextRequest } from "next/server";

export type LambdaHttpHandler = (event: APIGatewayProxyEventV2) => Promise<APIGatewayProxyResultV2>;

/** Dynamic route segments ([token] etc.) as Next.js's route context hands them -- the only
 *  one any migrated handler reads is `token`, always a single segment, never an array. */
export type RouteParams = Record<string, string | string[] | undefined>;

/**
 * Rebuilds the APIGatewayProxyEventV2 shape every migrated Lambda handler still reads
 * (event.rawPath, event.requestContext.http.method, event.headers, event.queryStringParameters,
 * event.pathParameters, event.body, event.isBase64Encoded) from a real Next.js Request --
 * deliberately so each handler's own internal routing/parsing logic needs zero changes
 * moving from API Gateway to a Vercel Route Handler. Mirrors Phase 4's own stance (keep
 * business logic untouched, replace only the surrounding transport shell).
 */
export async function toApiGatewayEvent(req: NextRequest, params?: RouteParams): Promise<APIGatewayProxyEventV2> {
  const url = req.nextUrl;

  const headers: Record<string, string> = {};
  for (const [key, value] of req.headers.entries()) headers[key] = value;

  const queryStringParameters: Record<string, string> = {};
  for (const [key, value] of url.searchParams.entries()) queryStringParameters[key] = value;

  const pathParameters: Record<string, string> = {};
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (typeof value === "string") pathParameters[key] = value;
      else if (Array.isArray(value)) pathParameters[key] = value.join("/");
    }
  }

  // Read as text, never base64 -- Next.js already hands back the exact raw body, so every
  // handler's own `isBase64Encoded && Buffer.from(body, "base64")` branch simply never
  // triggers here (harmless: it just falls through to the plain-text body, which is correct).
  const body = req.method === "GET" || req.method === "HEAD" ? null : await req.text();

  return {
    version: "2.0",
    routeKey: "$default",
    rawPath: url.pathname,
    rawQueryString: url.search.replace(/^\?/, ""),
    headers,
    queryStringParameters: Object.keys(queryStringParameters).length ? queryStringParameters : undefined,
    pathParameters: Object.keys(pathParameters).length ? pathParameters : undefined,
    requestContext: {
      http: {
        method: req.method,
        path: url.pathname,
        protocol: "HTTP/1.1",
        sourceIp: req.headers.get("x-forwarded-for") ?? "",
        userAgent: req.headers.get("user-agent") ?? "",
      },
    } as APIGatewayProxyEventV2["requestContext"],
    // API Gateway sends no body (undefined) for a bodiless POST; a Request's text() is ""
    // instead. Handlers do `JSON.parse(event.body ?? "{}")`, which throws on "" -- e.g.
    // POST /admin/billing/checkout-session (sent with no body) 500'd before reaching Stripe.
    body: body ? body : undefined,
    isBase64Encoded: false,
  } as APIGatewayProxyEventV2;
}

/** Every migrated handler returns the plain `{ statusCode, headers?, body? }` object form --
 *  never a bare string or the other variants APIGatewayProxyResultV2's own union allows. */
function isResultObject(
  result: APIGatewayProxyResultV2,
): result is { statusCode?: number; headers?: Record<string, string | number | boolean>; body?: string } {
  return typeof result === "object" && result !== null;
}

export function fromApiGatewayResult(result: APIGatewayProxyResultV2): NextResponse {
  if (!isResultObject(result)) return new NextResponse(null, { status: 204 });

  const { statusCode = 200, headers, body } = result;
  const responseHeaders = new Headers();
  if (headers) {
    for (const [key, value] of Object.entries(headers)) responseHeaders.set(key, String(value));
  }
  return new NextResponse(body ?? null, { status: statusCode, headers: responseHeaders });
}

/** Wires a migrated Lambda's `handler(event)` export straight into a Next.js Route Handler. */
export async function invokeLambdaHttp(handler: LambdaHttpHandler, req: NextRequest, params?: RouteParams): Promise<NextResponse> {
  const event = await toApiGatewayEvent(req, params);
  const result = await handler(event);
  return fromApiGatewayResult(result);
}
