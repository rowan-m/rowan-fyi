import { defineMiddleware } from "astro:middleware";
import { evaluateTrailingSlashRequest } from "@/utils/trailing-slash";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const CSRF_EXEMPT_PATHS = new Set(["/made/email-provider/issuance", "/made/email-provider/issuance/"]);
const JWKS_PATHS = new Set(["/made/email-provider/jwks", "/made/email-provider/jwks/"]);

/**
 * Checks whether a non-safe request violates same-origin CSRF expectations
 * using Fetch Metadata (`Sec-Fetch-Site`) and `Origin` header validation.
 */
export function isForbiddenCsrfRequest(request: Request, url: URL): boolean {
  if (SAFE_METHODS.has(request.method.toUpperCase())) {
    return false;
  }

  if (CSRF_EXEMPT_PATHS.has(url.pathname)) {
    return false;
  }

  const secFetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return true;
  }

  const origin = request.headers.get("origin")?.trim();
  if (origin && origin !== url.origin) {
    return true;
  }

  return false;
}

export const onRequest = defineMiddleware(async (context, next) => {
  if (context.isPrerendered) {
    return next();
  }

  const decision = evaluateTrailingSlashRequest(context.request.url, context.request.method);
  if (decision.action === "bad-request") {
    return new Response("Bad Request", {
      status: 400,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }
  if (decision.action === "redirect") {
    return new Response(null, {
      status: decision.status,
      headers: { Location: decision.location },
    });
  }

  if (isForbiddenCsrfRequest(context.request, context.url)) {
    return new Response("Cross-site request forbidden", {
      status: 403,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }

  const response = await next();
  const headers = new Headers(response.headers);

  if (!headers.has("Cache-Control")) {
    headers.set("Cache-Control", JWKS_PATHS.has(context.url.pathname) ? "public, max-age=3600" : "no-store");
  }

  const contentType = headers.get("Content-Type");
  if (contentType?.trim().toLowerCase() === "text/html") {
    headers.set("Content-Type", "text/html; charset=utf-8");
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
});
