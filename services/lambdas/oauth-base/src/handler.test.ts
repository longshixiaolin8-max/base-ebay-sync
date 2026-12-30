import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { beforeEach, describe, expect, it, vi } from "vitest";

const exchangeCodeForTokenMock = vi.fn();
const getAuthenticatedShopIdMock = vi.fn();
const getAuthorizationUrlMock = vi.fn().mockReturnValue("https://api.thebase.in/1/oauth/authorize?...");
const BaseAdapterMock = vi.fn().mockImplementation(() => ({
  exchangeCodeForToken: exchangeCodeForTokenMock,
  getAuthenticatedShopId: getAuthenticatedShopIdMock,
  getAuthorizationUrl: getAuthorizationUrlMock,
}));

vi.mock("@ai-ec/adapter-base", () => ({
  BaseAdapter: BaseAdapterMock,
}));

const getAppCredentialsMock = vi.fn();
const getDbMock = vi.fn().mockReturnValue({} as never);
const recordAuditLogMock = vi.fn().mockResolvedValue(undefined);
const saveOAuthTokenMock = vi.fn().mockResolvedValue(true);
const verifyStateMock = vi.fn().mockReturnValue("tenant-a");
const requireEnvMock = vi.fn().mockReturnValue("https://api.example/oauth/base/callback");

const oauthCallbackResultMock = vi.fn((_channel: string, _outcome: string, fallback: unknown) => fallback);

vi.mock("@ai-ec/lambda-shared", () => ({
  oauthCallbackResult: (...args: [string, string, unknown]) => oauthCallbackResultMock(...args),
  getAppCredentials: (...args: unknown[]) => getAppCredentialsMock(...args),
  getDb: (...args: unknown[]) => getDbMock(...args),
  recordAuditLog: (...args: unknown[]) => recordAuditLogMock(...args),
  requireCloudFrontOrigin: () => null,
  requireEnv: (...args: unknown[]) => requireEnvMock(...args),
  saveOnlyOAuthToken: (...args: unknown[]) => saveOAuthTokenMock(...args),
  verifyState: (...args: unknown[]) => verifyStateMock(...args),
}));

const resumeJobsMock = vi.fn().mockResolvedValue(0);
const otherShopMock = vi.fn().mockResolvedValue(false);
vi.mock("@ai-ec/db", () => ({ otherBaseShopsProducts: (...args: unknown[]) => otherShopMock(...args), resumeJobsAfterReconnect: (...args: unknown[]) => resumeJobsMock(...args) }));

const handlerModule = await import("./handler.js");
const { callback } = handlerModule;

it("no longer exports a public authorize() handler (round 12: public OAuth authorize routeを廃止)", () => {
  expect("authorize" in handlerModule).toBe(false);
});

function makeEvent(query: Record<string, string>): APIGatewayProxyEventV2 {
  return { queryStringParameters: query } as unknown as APIGatewayProxyEventV2;
}

describe("oauth-base callback", () => {
  beforeEach(() => {
    getAppCredentialsMock.mockReset().mockResolvedValue({ clientId: "cid", clientSecret: "secret" });
    exchangeCodeForTokenMock
      .mockReset()
      .mockResolvedValue({ accessToken: "at", refreshToken: "rt", expiresAt: new Date(), scope: null });
    getAuthenticatedShopIdMock.mockReset();
    saveOAuthTokenMock.mockClear();
    recordAuditLogMock.mockClear();
    verifyStateMock.mockReset().mockReturnValue("tenant-a");
  });

  it("puts back what gave up while the login was broken, and stays connected if that fails", async () => {
    getAuthenticatedShopIdMock.mockResolvedValue("shop-1");
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    resumeJobsMock.mockClear().mockRejectedValueOnce(new Error("db"));
    const res = (await callback(makeEvent({ code: "abc", state: "s" }))) as { statusCode: number };
    expect(res.statusCode).toBe(200);
    expect(resumeJobsMock.mock.calls).toEqual([[expect.anything(), "tenant-a", "base"]]);
    logged.mockRestore();
  });

  it("says that it is another shop, and sends that shop nothing of the old one", async () => {
    getAuthenticatedShopIdMock.mockResolvedValue("shop-2");
    resumeJobsMock.mockClear();
    otherShopMock.mockResolvedValueOnce(true);
    const res = (await callback(makeEvent({ code: "abc", state: "s" }))) as { statusCode: number };
    expect(res.statusCode).toBe(200);
    expect(otherShopMock).toHaveBeenLastCalledWith(expect.anything(), "tenant-a", "shop-2");
    expect(oauthCallbackResultMock).toHaveBeenLastCalledWith("base", "connected_new_shop", expect.anything());
    expect(resumeJobsMock).not.toHaveBeenCalled();
    // Asked before this connection is itself the last one in the log.
    expect(otherShopMock.mock.invocationCallOrder.at(-1)!).toBeLessThan(recordAuditLogMock.mock.invocationCallOrder.at(-1)!);
  });

  it("never echoes state errors, tokens or external API error messages", async () => {
    const marker = "SENSITIVE_CANARY_MUST_NOT_BE_LOGGED";
    verifyStateMock.mockImplementationOnce(() => { throw new Error(marker); });
    const stateResponse = (await callback(makeEvent({ code: "abc", state: "bad" }))) as { statusCode: number; body?: string };
    expect(stateResponse.statusCode).toBe(400);
    expect(stateResponse.body).not.toContain(marker);
    expect(exchangeCodeForTokenMock).not.toHaveBeenCalled();

    exchangeCodeForTokenMock.mockRejectedValueOnce(new Error(marker));
    const providerResponse = (await callback(makeEvent({ code: "abc", state: "signed-state" }))) as { statusCode: number; body?: string };
    expect(providerResponse.statusCode).toBe(502);
    expect(providerResponse.body).not.toContain(marker);
  });

  it("rejects oversized query parameters before contacting third parties", async () => {
    const response = (await callback(makeEvent({ code: "x".repeat(2049), state: "a" }))) as { statusCode: number };
    expect(response.statusCode).toBe(400);
    expect(getAppCredentialsMock).not.toHaveBeenCalled();
  });

  it("returns 400 when code or state is missing", async () => {
    const res = (await callback(makeEvent({}))) as { statusCode: number };
    expect(res).toEqual({ statusCode: 400, body: "Missing code or state" });
    expect(saveOAuthTokenMock).not.toHaveBeenCalled();
  });

  it("uses BASE's real shop_id as externalAccountId -- never the literal string 'default'", async () => {
    getAuthenticatedShopIdMock.mockResolvedValue("my-real-shop");

    const res = (await callback(makeEvent({ code: "abc", state: "signed-state" }))) as { statusCode: number };

    expect(res.statusCode).toBe(200);
    expect(saveOAuthTokenMock).toHaveBeenCalledWith(
      expect.anything(),
      "tenant-a",
      "base",
      "my-real-shop",
      expect.anything(),
    );
  });

  it("keeps the connected shop when the browser was logged in to another one", async () => {
    getAuthenticatedShopIdMock.mockResolvedValue("shop-2");
    saveOAuthTokenMock.mockResolvedValueOnce(false);
    resumeJobsMock.mockClear();
    const res = (await callback(makeEvent({ code: "abc", state: "signed-state" }))) as { statusCode: number };
    expect(res.statusCode).toBe(409);
    expect(oauthCallbackResultMock).toHaveBeenLastCalledWith("base", "other_shop", expect.anything());
    expect(resumeJobsMock).not.toHaveBeenCalled();
    expect(recordAuditLogMock).not.toHaveBeenCalled();
  });

  it("does not record any oauth connection when the shop-id lookup fails", async () => {
    getAuthenticatedShopIdMock.mockRejectedValue(new Error("BASE API error 401: unauthorized"));

    const res = (await callback(makeEvent({ code: "abc", state: "signed-state" }))) as { statusCode: number };

    expect(res.statusCode).toBe(502);
    expect(saveOAuthTokenMock).not.toHaveBeenCalled();
    expect(recordAuditLogMock).not.toHaveBeenCalled();
  });

  it("never lets two different tenants collide on the same externalAccountId", async () => {
    getAuthenticatedShopIdMock.mockResolvedValueOnce("shopA").mockResolvedValueOnce("shopB");
    verifyStateMock.mockReturnValueOnce("tenant-a").mockReturnValueOnce("tenant-b");

    await callback(makeEvent({ code: "abc", state: "state-a" }));
    await callback(makeEvent({ code: "abc", state: "state-b" }));

    expect(saveOAuthTokenMock).toHaveBeenNthCalledWith(1, expect.anything(), "tenant-a", "base", "shopA", expect.anything());
    expect(saveOAuthTokenMock).toHaveBeenNthCalledWith(2, expect.anything(), "tenant-b", "base", "shopB", expect.anything());
  });

  it("sends the merchant back to the settings page with the outcome of each callback", async () => {
    getAuthenticatedShopIdMock.mockResolvedValue("my-real-shop");
    oauthCallbackResultMock.mockClear();
    await callback(makeEvent({ code: "abc", state: "signed-state" }));
    expect(oauthCallbackResultMock).toHaveBeenLastCalledWith("base", "connected", expect.objectContaining({ statusCode: 200 }));

    await callback(makeEvent({ error: "access_denied" }));
    expect(oauthCallbackResultMock).toHaveBeenLastCalledWith("base", "denied", expect.objectContaining({ statusCode: 400 }));
    expect(exchangeCodeForTokenMock).toHaveBeenCalledTimes(1);
  });
});
