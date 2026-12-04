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

/**
 * Parses a Bluesky web post URL into its handle (or DID) and post rkey.
 */
export function parseBlueskyUrl(urlStr: string): ParsedBskyUrl | null {
  try {
    const trimmed = urlStr.trim();
    if (!trimmed) return null;
    const url = new URL(trimmed);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return null;
    }

    const match = url.pathname.match(/\/profile\/([^/]+)\/post\/([^/?#\s]+)/);
    if (match?.[1] && match[2]) {
      return { handle: match[1], postId: match[2] };
    }

    return null;
  } catch {
    return null;
  }
}

/**
 * Parses a Mastodon post URL into its instance domain, optional handle, and status ID.
 */
export function parseMastodonUrl(urlStr: string): ParsedMastodonUrl | null {
  try {
    const trimmed = urlStr.trim();
    if (!trimmed) return null;
    const url = new URL(trimmed);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return null;
    }

    const domain = url.hostname;
    if (!domain) return null;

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
  } catch {
    return null;
  }
}

/**
 * Parses either a Bluesky or Mastodon post URL.
 * Checks Bluesky's unambiguous `/profile/.../post/...` path first so `@` in query params
 * does not cause misclassification as Mastodon.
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
 * Validates that a URL uses an http(s) scheme before binding it to an anchor element.
 */
export function isSafeHttpUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}
