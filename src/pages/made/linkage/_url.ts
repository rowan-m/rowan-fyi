import type { ParsedBskyUrl, ParsedMastodonUrl, ParsedPostUrl } from "./_types";

export const EXAMPLE_POSTS = [
  {
    label: "Example: Bluesky post",
    icon: "🦋",
    url: "https://bsky.app/profile/rowan.fyi/post/3mmqwojnxps22",
  },
  {
    label: "Example: Mastodon post",
    icon: "🦣",
    url: "https://mastodon.social/@rowan_m/116640742340950964",
  },
] as const;

const DISALLOWED_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa"] as const;

function parseHttpUrl(raw: string): URL | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return null;
    }
    return url;
  } catch {
    return null;
  }
}

function normalizeHostname(hostname: string): string {
  let host = hostname.toLowerCase();
  while (host.endsWith(".")) {
    host = host.slice(0, -1);
  }
  return host;
}

function isPublicHostname(hostname: string): boolean {
  const host = normalizeHostname(hostname);
  if (!host) return false;
  // Reject IPv6 literals or unexpected delimiters
  if (host.includes(":") || host.includes("[") || host.includes("]")) {
    return false;
  }
  if (host === "localhost" || DISALLOWED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return false;
  }

  const labels = host.split(".");
  // Reject single-label intranet hosts and empty DNS labels
  if (labels.length < 2 || labels.some((label) => label.length === 0)) {
    return false;
  }
  // Reject IPv4 dotted-quads (and any all-numeric top-level label, which is invalid in public DNS)
  const tld = labels.at(-1) ?? "";
  if (/^\d+$/.test(tld)) {
    return false;
  }

  return true;
}

/**
 * Parses a Bluesky web post URL into its handle (or DID) and post rkey.
 * Restricts hostnames to `bsky.app` and `*.bsky.app` with no embedded credentials.
 */
export function parseBlueskyUrl(urlStr: string): ParsedBskyUrl | null {
  const url = parseHttpUrl(urlStr);
  if (!url || url.username || url.password) return null;

  const host = normalizeHostname(url.hostname);
  if (host !== "bsky.app" && !host.endsWith(".bsky.app")) {
    return null;
  }

  const match = url.pathname.match(/\/profile\/([^/]+)\/post\/([^/?#\s]+)/);
  if (match?.[1] && match[2]) {
    return { handle: match[1], postId: match[2] };
  }

  return null;
}

/**
 * Parses a Mastodon post URL into its public instance domain, optional handle, and status ID.
 * Rejects localhost, private suffixes, IP literals, single-label hosts, and URLs with credentials.
 */
export function parseMastodonUrl(urlStr: string): ParsedMastodonUrl | null {
  const url = parseHttpUrl(urlStr);
  if (!url || url.username || url.password) return null;

  if (!isPublicHostname(url.hostname)) return null;
  const domain = normalizeHostname(url.hostname);

  // Pattern 1: /@username/statusId
  let match = url.pathname.match(/\/@([^/]+)\/([^/?#\s]+)/);
  if (match?.[1] && match[2]) {
    return { domain, handle: match[1], statusId: match[2] };
  }

  // Pattern 2: /users/username/statuses/statusId
  match = url.pathname.match(/\/users\/([^/]+)\/statuses\/([^/?#\s]+)/);
  if (match?.[1] && match[2]) {
    return { domain, handle: match[1], statusId: match[2] };
  }

  // Pattern 3: /web/statuses/statusId or /statuses/statusId
  match = url.pathname.match(/\/(?:web\/)?statuses\/([^/?#\s]+)/);
  if (match?.[1]) {
    return { domain, handle: null, statusId: match[1] };
  }

  return null;
}

/**
 * Parses either a Bluesky or Mastodon post URL.
 * Checks Bluesky's unambiguous `/profile/.../post/...` path on `bsky.app` first so `@`
 * in query params does not cause misclassification as Mastodon.
 */
export function parsePostUrl(urlStr: string): ParsedPostUrl | null {
  const bsky = parseBlueskyUrl(urlStr);
  if (bsky) {
    return { platform: "bluesky", ...bsky };
  }

  const mastodon = parseMastodonUrl(urlStr);
  if (mastodon) {
    return { platform: "mastodon", ...mastodon };
  }

  return null;
}

/**
 * Constructs a canonical Bluesky web URL from an author handle/DID and an AT URI.
 */
export function buildBlueskyWebUrl(handleOrDid: string, postUri: string): string {
  const parts = postUri.split("/");
  const rkey = parts.at(-1) || "";
  if (!handleOrDid || !rkey) {
    return "https://bsky.app";
  }
  return `https://bsky.app/profile/${encodeURIComponent(handleOrDid)}/post/${encodeURIComponent(rkey)}`;
}

/**
 * Validates that a URL uses an http(s) scheme without embedded credentials before binding to an anchor element.
 */
export function isSafeHttpUrl(urlStr: string): boolean {
  const parsed = parseHttpUrl(urlStr);
  return parsed !== null && !parsed.username && !parsed.password;
}

/**
 * Validates that a remote asset URL (such as an avatar) uses HTTPS with a public hostname
 * and no embedded credentials before loading directly or via an image proxy.
 */
export function isSafePublicHttpsUrl(urlStr: string | undefined): urlStr is string {
  if (!urlStr) return false;
  const parsed = parseHttpUrl(urlStr);
  if (!parsed || parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;
  return isPublicHostname(parsed.hostname);
}

/**
 * Extracts a normalized display hostname from an HTTP(S) URL.
 */
export function getUrlHostname(urlStr: string): string | null {
  const parsed = parseHttpUrl(urlStr);
  if (!parsed || parsed.username || parsed.password) return null;
  const host = normalizeHostname(parsed.hostname);
  return host || null;
}
