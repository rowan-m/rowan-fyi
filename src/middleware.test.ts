import { describe, expect, test, vi } from "vitest";
import type { APIContext, MiddlewareNext } from "astro";
import { onRequest } from "./middleware";

function makeContext(url: string, method = "GET"): APIContext {
  return {
    request: new Request(url, { method }),
    url: new URL(url),
  } as unknown as APIContext;
}

async function runMiddleware(context: APIContext, next: MiddlewareNext): Promise<Response> {
  const result = await onRequest(context, next);
  if (!(result instanceof Response)) {
    throw new Error("Expected middleware to return a Response");
  }
  return result;
}

describe("Astro trailing-slash middleware (src/middleware.ts)", () => {
  test("passes extensionless API and well-known endpoints straight to next()", async () => {
    const next = vi.fn(async () => new Response("ok", { status: 200 })) as unknown as MiddlewareNext;

    for (const url of [
      "https://rowan.fyi/.well-known/email-verification",
      "https://rowan.fyi/.well-known/web-identity",
      "https://rowan.fyi/made/email-provider/accounts",
      "https://rowan.fyi/made/email-provider/issuance",
      "https://rowan.fyi/made/email-provider/jwks",
    ]) {
      const res = await runMiddleware(makeContext(url, "POST"), next);
      expect(res.status).toBe(200);
    }
    expect(next).toHaveBeenCalledTimes(5);
  });

  test("redirects extensionless page routes without calling next()", async () => {
    const next = vi.fn(async () => new Response("ok", { status: 200 })) as unknown as MiddlewareNext;

    const getRes = await runMiddleware(makeContext("https://rowan.fyi/posts/building-atoll?a=1", "GET"), next);
    expect(getRes.status).toBe(301);
    expect(getRes.headers.get("location")).toBe("/posts/building-atoll/?a=1");

    const postRes = await runMiddleware(makeContext("https://rowan.fyi/made/email-verification/pqc", "POST"), next);
    expect(postRes.status).toBe(308);
    expect(postRes.headers.get("location")).toBe("/made/email-verification/pqc/");

    expect(next).not.toHaveBeenCalled();
  });

  test("returns 400 Bad Request for malformed percent-encoding", async () => {
    const next = vi.fn(async () => new Response("ok", { status: 200 })) as unknown as MiddlewareNext;
    const context = {
      request: { url: "https://rowan.fyi/%E0%A4%A", method: "GET" },
    } as unknown as APIContext;

    const res = await runMiddleware(context, next);
    expect(res.status).toBe(400);
    expect(next).not.toHaveBeenCalled();
  });
});
