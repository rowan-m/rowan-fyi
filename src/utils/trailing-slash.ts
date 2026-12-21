/**
 * Extensionless API endpoints that must NOT receive trailing-slash redirects.
 * Paths under `/.well-known/` are exempted automatically via prefix matching.
 */
export const EXTENSIONLESS_ENDPOINTS = new Set([
  "/made/email-provider/accounts",
  "/made/email-provider/issuance",
  "/made/email-provider/jwks",
]);

const WELL_KNOWN_PREFIX = "/.well-known/";

const INTERNAL_PATH_PREFIXES = [
  "/_astro/",
  "/_image",
  "/_actions/",
  "/@vite/",
  "/@fs/",
  "/@id/",
  "/__vite_ping",
  "/src/",
  "/node_modules/",
];

export type TrailingSlashDecision =
  { action: "next" } | { action: "bad-request" } | { action: "redirect"; status: 301 | 308; location: string };

/**
 * Extracts raw pathname and query string (including leading `?`) from either a
 * full URL (`https://example.com/foo?a=1`) or a raw request target (`/foo?a=1`),
 * without letting `new URL()` reinterpret scheme-relative targets like `//evil.com`.
 */
function splitRawTarget(rawTarget: string): { pathname: string; search: string } {
  let target = rawTarget;
  const schemeMatch = /^https?:\/\/[^/?#]+/i.exec(target);
  if (schemeMatch) {
    target = target.slice(schemeMatch[0].length) || "/";
  }

  const hashIndex = target.indexOf("#");
  if (hashIndex >= 0) {
    target = target.slice(0, hashIndex);
  }

  const queryIndex = target.indexOf("?");
  if (queryIndex >= 0) {
    return {
      pathname: target.slice(0, queryIndex) || "/",
      search: target.slice(queryIndex),
    };
  }

  return {
    pathname: target || "/",
    search: "",
  };
}

/**
 * Returns true for scheme-relative paths (`//host` or `/\host`) that browsers
 * resolve against an external origin if echoed into a `Location` header.
 */
function isSchemeRelativePath(pathname: string): boolean {
  return (
    pathname.length >= 2 && pathname.charAt(0) === "/" && (pathname.charAt(1) === "/" || pathname.charAt(1) === "\\")
  );
}

/**
 * Returns true if the final path segment contains a file extension (e.g. `.json`, `.xml`, `.js`).
 */
export function hasFileExtension(pathname: string): boolean {
  if (!pathname || pathname.endsWith("/")) {
    return false;
  }
  const lastSlash = pathname.lastIndexOf("/");
  const segment = pathname.slice(lastSlash + 1);
  if (!segment || segment === "." || segment === "..") {
    return false;
  }
  const dotIndex = segment.lastIndexOf(".");
  return dotIndex > 0 && dotIndex < segment.length - 1;
}

export function isInternalPath(pathname: string): boolean {
  return INTERNAL_PATH_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(prefix));
}

export function isExemptExtensionlessEndpoint(pathname: string): boolean {
  if (pathname.startsWith(WELL_KNOWN_PREFIX) && pathname.length > WELL_KNOWN_PREFIX.length && !pathname.endsWith("/")) {
    return true;
  }
  return EXTENSIONLESS_ENDPOINTS.has(pathname);
}

/**
 * Evaluates whether an incoming request requires a trailing-slash redirect,
 * a 400 Bad Request (malformed percent-encoding), or should proceed as-is.
 */
export function evaluateTrailingSlashRequest(rawTarget: string, method = "GET"): TrailingSlashDecision {
  const { pathname, search } = splitRawTarget(rawTarget);

  if (isSchemeRelativePath(pathname)) {
    return { action: "next" };
  }

  try {
    decodeURI(pathname);
  } catch {
    return { action: "bad-request" };
  }

  if (pathname === "/" || isInternalPath(pathname)) {
    return { action: "next" };
  }

  const redirectStatus: 301 | 308 = method.toUpperCase() === "GET" || method.toUpperCase() === "HEAD" ? 301 : 308;

  // Collapse duplicate trailing slashes (e.g. `/posts/foo///` -> `/posts/foo/`).
  if (pathname.endsWith("//")) {
    let end = pathname.length;
    while (end > 0 && pathname.charAt(end - 1) === "/") {
      end--;
    }
    const collapsed = `${pathname.slice(0, end)}/`;
    if (!isSchemeRelativePath(collapsed)) {
      return {
        action: "redirect",
        status: redirectStatus,
        location: `${collapsed}${search}`,
      };
    }
  }

  if (pathname.endsWith("/") || hasFileExtension(pathname) || isExemptExtensionlessEndpoint(pathname)) {
    return { action: "next" };
  }

  return {
    action: "redirect",
    status: redirectStatus,
    location: `${pathname}/${search}`,
  };
}
