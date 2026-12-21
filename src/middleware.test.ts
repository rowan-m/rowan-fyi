import { describe, expect, test, vi } from "vitest";
import type { APIContext, MiddlewareNext } from "astro";
import { isForbiddenCsrfRequest, onRequest } from "./middleware";

function makeContext(
  requestOrUrl: Request | string,
  options: { method?: string; isPrerendered?: boolean } = {},
): APIContext {
  const request =
    typeof requestOrUrl === "string" ? new Request(requestOrUrl, { method: options.method ?? "GET" }) : requestOrUrl;
  return {
    request,
    url: new URL(request.url),
    isPrerendered: options.isPrerendered ?? false,
  } as unknown as APIContext;
}

async function runMiddleware(context: APIContext, next: MiddlewareNext): Promise<Response> {
  const result = await onRequest(context, next);
  if (!(result instanceof Response)) {
    throw new Error("Expected middleware to return a Response");
  }
  return result;
}

describe("Astro middleware (src/middleware.ts)", () => {
  test("passes extensionless API and well-known endpoints straight to next()", async () => {
    const next = vi.fn(async () => new Response("ok", { status: 200 })) as unknown as MiddlewareNext;

    for (const url of [
      "https://rowan.fyi/.well-known/email-verification",
      "https://rowan.fyi/.well-known/web-identity",
      "https://rowan.fyi/made/email-provider/accounts",
      "https://rowan.fyi/made/email-provider/issuance",
      "https://rowan.fyi/made/email-provider/jwks",
    ]) {
      const res = await runMiddleware(makeContext(url, { method: "POST" }), next);
      expect(res.status).toBe(200);
    }
    expect(next).toHaveBeenCalledTimes(5);
  });

  test("redirects extensionless page routes without calling next()", async () => {
    const next = vi.fn(async () => new Response("ok", { status: 200 })) as unknown as MiddlewareNext;

    const getRes = await runMiddleware(
      makeContext("https://rowan.fyi/posts/building-atoll?a=1", { method: "GET" }),
      next,
    );
    expect(getRes.status).toBe(301);
    expect(getRes.headers.get("location")).toBe("/posts/building-atoll/?a=1");

    const postRes = await runMiddleware(
      makeContext("https://rowan.fyi/made/email-verification/pqc", { method: "POST" }),
      next,
    );
    expect(postRes.status).toBe(308);
    expect(postRes.headers.get("location")).toBe("/made/email-verification/pqc/");

    expect(next).not.toHaveBeenCalled();
  });

  test("returns 400 Bad Request for malformed percent-encoding", async () => {
    const next = vi.fn(async () => new Response("ok", { status: 200 })) as unknown as MiddlewareNext;
    const context = {
      request: { url: "https://rowan.fyi/%E0%A4%A", method: "GET" },
      isPrerendered: false,
    } as unknown as APIContext;

    const res = await runMiddleware(context, next);
    expect(res.status).toBe(400);
    expect(next).not.toHaveBeenCalled();
  });

  test("allows safe methods regardless of Origin or Sec-Fetch-Site", () => {
    const req = new Request("https://rowan.fyi/made/email-provider/", {
      method: "GET",
      headers: { "Sec-Fetch-Site": "cross-site", Origin: "https://evil.example" },
    });
    expect(isForbiddenCsrfRequest(req, new URL(req.url))).toBe(false);
  });

  test("blocks cross-site POST requests via Sec-Fetch-Site or Origin mismatch", () => {
    const crossSiteFetch = new Request("https://rowan.fyi/made/email-verification/", {
      method: "POST",
      headers: { "Sec-Fetch-Site": "cross-site" },
    });
    expect(isForbiddenCsrfRequest(crossSiteFetch, new URL(crossSiteFetch.url))).toBe(true);

    const mismatchedOrigin = new Request("https://rowan.fyi/made/email-provider/", {
      method: "POST",
      headers: { Origin: "https://evil.example" },
    });
    expect(isForbiddenCsrfRequest(mismatchedOrigin, new URL(mismatchedOrigin.url))).toBe(true);
  });

  test("allows same-origin POST requests and exempts /made/email-provider/issuance", () => {
    const sameOriginPost = new Request("https://rowan.fyi/made/email-provider/", {
      method: "POST",
      headers: { "Sec-Fetch-Site": "same-origin", Origin: "https://rowan.fyi" },
    });
    expect(isForbiddenCsrfRequest(sameOriginPost, new URL(sameOriginPost.url))).toBe(false);

    const evpIssuancePost = new Request("https://rowan.fyi/made/email-provider/issuance", {
      method: "POST",
      headers: { "Sec-Fetch-Site": "cross-site", Origin: "https://relying-party.example" },
    });
    expect(isForbiddenCsrfRequest(evpIssuancePost, new URL(evpIssuancePost.url))).toBe(false);
  });

  test("sets Cache-Control and UTF-8 charset on dynamic SSR responses", async () => {
    const htmlReq = new Request("https://rowan.fyi/made/email-verification/");
    const htmlRes = await runMiddleware(makeContext(htmlReq), async () => {
      return new Response("<p>ok</p>", { headers: { "Content-Type": "text/html" } });
    });
    expect(htmlRes.headers.get("Cache-Control")).toBe("no-store");
    expect(htmlRes.headers.get("Content-Type")).toBe("text/html; charset=utf-8");

    const jwksReq = new Request("https://rowan.fyi/made/email-provider/jwks");
    const jwksRes = await runMiddleware(makeContext(jwksReq), async () => {
      return new Response('{"keys":[]}', { headers: { "Content-Type": "application/json" } });
    });
    expect(jwksRes.headers.get("Cache-Control")).toBe("public, max-age=3600");
  });

  test("rejects cross-site POST with 403 in middleware", async () => {
    const req = new Request("https://rowan.fyi/made/email-verification/", {
      method: "POST",
      headers: { "Sec-Fetch-Site": "cross-site", Origin: "https://evil.example" },
    });
    const res = await runMiddleware(makeContext(req), async () => new Response("should not run"));
    expect(res.status).toBe(403);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  test("passes prerendered requests through untouched", async () => {
    const req = new Request("https://rowan.fyi/posts/building-atoll/");
    const original = new Response("<html></html>", { headers: { "Content-Type": "text/html" } });
    const res = await runMiddleware(makeContext(req, { isPrerendered: true }), async () => original);
    expect(res).toBe(original);
  });
});
