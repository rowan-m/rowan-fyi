import { describe, expect, it, vi } from "vitest";
import {
  fetchAllComments,
  fetchBlueskyComments,
  fetchMastodonComments,
  getSearchQueries,
  isSafeUrl,
  linkifyBlueskyHtml,
  type BlueskyFacet,
  type BlueskyPost,
  type MastodonStatus,
} from "./helpers";

function resolveFetchUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function makeBlueskyPost(uri: string, handle: string, text: string, indexedAt = "2026-01-01T12:00:00Z"): BlueskyPost {
  return {
    uri,
    author: {
      displayName: handle,
      handle,
      avatar: `https://cdn.bsky.app/img/${handle}.jpg`,
    },
    record: { text },
    indexedAt,
  };
}

function makeMastodonStatus(
  id: string,
  username: string,
  content: string,
  inReplyToId: string | null = null,
  createdAt = "2026-01-01T12:00:00Z",
): MastodonStatus {
  return {
    id,
    in_reply_to_id: inReplyToId,
    account: {
      display_name: username,
      username,
      acct: username,
      avatar: `https://files.mastodon.social/${username}.png`,
      url: `https://mastodon.social/@${username}`,
    },
    content,
    created_at: createdAt,
    url: `https://mastodon.social/@${username}/${id}`,
  };
}

describe("isSafeUrl", () => {
  it("allows http and https URLs", () => {
    expect(isSafeUrl("https://rowan.fyi/posts/hello")).toBe(true);
    expect(isSafeUrl("http://example.com")).toBe(true);
    expect(isSafeUrl("  https://rowan.fyi  ")).toBe(true);
  });

  it("rejects unsafe protocols and invalid URLs", () => {
    expect(isSafeUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeUrl("JAVASCRIPT:alert(1)")).toBe(false);
    expect(isSafeUrl("java\tscript:alert(1)")).toBe(false);
    expect(isSafeUrl("data:text/html,<script>alert(1)</script>")).toBe(false);
    expect(isSafeUrl("vbscript:msgbox(1)")).toBe(false);
    expect(isSafeUrl("file:///etc/passwd")).toBe(false);
    expect(isSafeUrl("")).toBe(false);
    expect(isSafeUrl("not a url")).toBe(false);
  });
});

describe("linkifyBlueskyHtml", () => {
  it("does not swallow text after a newline following a URL", () => {
    const result = linkifyBlueskyHtml("Check out https://rowan.fyi\nHello world");
    expect(result).toBe(
      'Check out <a href="https://rowan.fyi" target="_blank" rel="noopener">https://rowan.fyi</a><br>Hello world',
    );
  });

  it("handles CRLF newlines and multiple URLs across lines", () => {
    const result = linkifyBlueskyHtml("First https://rowan.fyi/a\r\nSecond https://example.com/b\nDone");
    expect(result).toBe(
      'First <a href="https://rowan.fyi/a" target="_blank" rel="noopener">https://rowan.fyi/a</a><br>' +
        'Second <a href="https://example.com/b" target="_blank" rel="noopener">https://example.com/b</a><br>Done',
    );
  });

  it("strips trailing punctuation while preserving balanced parentheses inside URLs", () => {
    const result = linkifyBlueskyHtml(
      "See https://rowan.fyi., (https://example.com/test!), and https://en.wikipedia.org/wiki/URL_(syntax).",
    );
    expect(result).toBe(
      'See <a href="https://rowan.fyi" target="_blank" rel="noopener">https://rowan.fyi</a>., ' +
        '(<a href="https://example.com/test" target="_blank" rel="noopener">https://example.com/test</a>!), and ' +
        '<a href="https://en.wikipedia.org/wiki/URL_(syntax)" target="_blank" rel="noopener">https://en.wikipedia.org/wiki/URL_(syntax)</a>.',
    );
  });

  it("escapes HTML and XSS payloads and never linkifies javascript: URIs", () => {
    const result = linkifyBlueskyHtml(
      "<script>alert(1)</script>\njavascript:alert(1)\nhttps://rowan.fyi/?a=1&b=2<img src=x onerror=alert(1)>",
    );
    expect(result).toBe(
      "&lt;script&gt;alert(1)&lt;/script&gt;<br>" +
        "javascript:alert(1)<br>" +
        '<a href="https://rowan.fyi/?a=1&amp;b=2" target="_blank" rel="noopener">https://rowan.fyi/?a=1&amp;b=2</a>' +
        "&lt;img src=x onerror=alert(1)&gt;",
    );
  });

  it("applies Bluesky UTF-8 byte-offset facets accurately with multi-byte emoji and newlines", () => {
    const encoder = new TextEncoder();
    const prefix = "🎉 Read ";
    const displayUrl = "rowan.fyi/posts/long-slug...";
    const suffix = "\nGreat post! #webdev";
    const text = prefix + displayUrl + suffix;

    const linkStart = encoder.encode(prefix).byteLength;
    const linkEnd = linkStart + encoder.encode(displayUrl).byteLength;
    const tagStart = encoder.encode(prefix + displayUrl + "\nGreat post! ").byteLength;
    const tagEnd = encoder.encode(text).byteLength;

    const facets: BlueskyFacet[] = [
      {
        index: { byteStart: tagStart, byteEnd: tagEnd },
        features: [{ $type: "app.bsky.richtext.facet#tag", tag: "webdev" }],
      },
      {
        index: { byteStart: linkStart, byteEnd: linkEnd },
        features: [{ $type: "app.bsky.richtext.facet#link", uri: "https://rowan.fyi/posts/long-slug-full" }],
      },
    ];

    const result = linkifyBlueskyHtml(text, facets);
    expect(result).toBe(
      '🎉 Read <a href="https://rowan.fyi/posts/long-slug-full" target="_blank" rel="noopener">rowan.fyi/posts/long-slug...</a>' +
        '<br>Great post! <a href="https://bsky.app/hashtag/webdev" target="_blank" rel="noopener">#webdev</a>',
    );
  });

  it("rejects unsafe protocols in Bluesky link facets and supports sanitizer hook", () => {
    const text = "Click here";
    const facets: BlueskyFacet[] = [
      {
        index: { byteStart: 0, byteEnd: 10 },
        features: [{ $type: "app.bsky.richtext.facet#link", uri: "javascript:alert(1)" }],
      },
    ];
    const sanitize = vi.fn((dirty: string) => dirty);

    const result = linkifyBlueskyHtml(text, facets, sanitize);
    expect(result).toBe("Click here");
    expect(sanitize).toHaveBeenCalledWith("Click here");
  });

  it("handles mention facets and ignores out-of-bounds or overlapping facets", () => {
    const text = "Hi @alice.bsky.social check https://rowan.fyi\nThanks";
    const facets: BlueskyFacet[] = [
      {
        index: { byteStart: 3, byteEnd: 21 },
        features: [{ $type: "app.bsky.richtext.facet#mention", did: "did:plc:alice123" }],
      },
      {
        index: { byteStart: 10, byteEnd: 25 }, // overlaps previous facet
        features: [{ $type: "app.bsky.richtext.facet#link", uri: "https://evil.example" }],
      },
      {
        index: { byteStart: 0, byteEnd: 999 }, // out of bounds
        features: [{ $type: "app.bsky.richtext.facet#link", uri: "https://evil.example" }],
      },
    ];

    expect(linkifyBlueskyHtml(text, facets)).toBe(
      'Hi <a href="https://bsky.app/profile/did:plc:alice123" target="_blank" rel="noopener">@alice.bsky.social</a> ' +
        'check <a href="https://rowan.fyi" target="_blank" rel="noopener">https://rowan.fyi</a><br>Thanks',
    );
  });
});

describe("getSearchQueries", () => {
  it("generates trailing-slash and no-protocol variants for blog URLs without duplicates", () => {
    const withSlash = getSearchQueries("https://rowan.fyi/posts/hello/");
    expect(withSlash).toEqual([
      "https://rowan.fyi/posts/hello/",
      "https://rowan.fyi/posts/hello",
      "rowan.fyi/posts/hello/",
      "rowan.fyi/posts/hello",
    ]);
    expect(new Set(withSlash).size).toBe(withSlash.length);

    const withoutSlash = getSearchQueries("https://rowan.fyi/posts/hello");
    expect(withoutSlash).toEqual([
      "https://rowan.fyi/posts/hello",
      "https://rowan.fyi/posts/hello/",
      "rowan.fyi/posts/hello",
      "rowan.fyi/posts/hello/",
    ]);
    expect(new Set(withoutSlash).size).toBe(withoutSlash.length);

    const rootUrl = getSearchQueries("https://rowan.fyi");
    expect(rootUrl).toEqual(["https://rowan.fyi", "https://rowan.fyi/", "rowan.fyi/", "rowan.fyi"]);
    expect(new Set(rootUrl).size).toBe(rootUrl.length);
  });

  it("omits trailing-slash variants for file paths with extensions", () => {
    expect(getSearchQueries("https://rowan.fyi/posts/hello.html")).toEqual([
      "https://rowan.fyi/posts/hello.html",
      "rowan.fyi/posts/hello.html",
    ]);
  });

  it("returns only the hostname for non-blog hostnames", () => {
    expect(getSearchQueries("https://external.example/posts/hello", "rowan.fyi")).toEqual(["external.example"]);
  });

  it("returns the raw input when URL parsing fails", () => {
    expect(getSearchQueries("not-a-valid-url")).toEqual(["not-a-valid-url"]);
  });
});

describe("fetchBlueskyComments", () => {
  it("deduplicates overlapping search URIs and excludes already-fetched linked URI before calling getPostThread", async () => {
    const linkedUri = "at://did:plc:7dtviror2bcs32dnngqsf7ay/app.bsky.feed.post/linked1";
    const postAUri = "at://did:plc:alice/app.bsky.feed.post/postA";
    const postBUri = "at://did:plc:bob/app.bsky.feed.post/postB";
    const postCUri = "at://did:plc:carol/app.bsky.feed.post/postC";

    const linkedPost = makeBlueskyPost(linkedUri, "rowan.fyi", "My post");
    const postA = makeBlueskyPost(postAUri, "alice.bsky.social", "Nice article https://rowan.fyi/posts/demo/");
    const postB = makeBlueskyPost(postBUri, "bob.bsky.social", "Sharing rowan.fyi/posts/demo");
    const postC = makeBlueskyPost(postCUri, "carol.bsky.social", "Fallback post");

    const threadCalls: string[] = [];
    const searchCalls: string[] = [];

    const mockFetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(resolveFetchUrl(input));

      if (url.pathname.endsWith("/app.bsky.feed.searchPosts")) {
        const q = url.searchParams.get("q") ?? "";
        searchCalls.push(q);
        // Every URL variation overlaps heavily on linkedPost, postA, postB, and postC
        const posts = q.startsWith("https://") ? [linkedPost, postA, postB] : [postA, postB, postC, linkedPost];
        return new Response(JSON.stringify({ posts }), { status: 200 });
      }

      if (url.pathname.endsWith("/app.bsky.feed.getPostThread")) {
        const uri = url.searchParams.get("uri") ?? "";
        threadCalls.push(uri);
        if (uri === linkedUri) {
          return new Response(JSON.stringify({ thread: { post: linkedPost, replies: [] } }), { status: 200 });
        }
        if (uri === postAUri) {
          return new Response(JSON.stringify({ thread: { post: postA, replies: [] } }), { status: 200 });
        }
        if (uri === postBUri) {
          return new Response(JSON.stringify({ thread: { post: postB, replies: [] } }), { status: 200 });
        }
        if (uri === postCUri) {
          // Simulate thread fetch failure -> should fall back to mapBlueskyPost(postC)
          return new Response("Internal Server Error", { status: 500 });
        }
      }

      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof fetch;

    const comments = await fetchBlueskyComments(
      "https://rowan.fyi/posts/demo/",
      "https://rowan.fyi/posts/demo",
      linkedUri,
      mockFetch,
    );

    // 4 unique URL variants searched across canonical + location
    expect(searchCalls).toHaveLength(4);

    // getPostThread called ONCE for linkedUri and ONCE each for postA, postB, postC (not 4x per query)
    expect(threadCalls).toEqual([linkedUri, postAUri, postBUri, postCUri]);

    // All 4 comments returned, including postC via fallback mapping
    expect(comments.map((c) => c.id)).toEqual([linkedUri, postAUri, postBUri, postCUri]);
    expect(comments.find((c) => c.id === postCUri)?.content).toBe("Fallback post");
  });

  it("resolves bsky.app web profile post URLs and avoids refetching them when returned by search", async () => {
    const resolvedDid = "did:plc:7dtviror2bcs32dnngqsf7ay";
    const linkedUri = `at://${resolvedDid}/app.bsky.feed.post/3abc123`;
    const linkedPost = makeBlueskyPost(linkedUri, "rowan.fyi", "Linked post");
    const threadCalls: string[] = [];

    const mockFetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(resolveFetchUrl(input));
      if (url.pathname.endsWith("/com.atproto.identity.resolveHandle")) {
        return new Response(JSON.stringify({ did: resolvedDid }), { status: 200 });
      }
      if (url.pathname.endsWith("/app.bsky.feed.getPostThread")) {
        threadCalls.push(url.searchParams.get("uri") ?? "");
        return new Response(JSON.stringify({ thread: { post: linkedPost, replies: [] } }), { status: 200 });
      }
      if (url.pathname.endsWith("/app.bsky.feed.searchPosts")) {
        return new Response(JSON.stringify({ posts: [linkedPost] }), { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof fetch;

    const comments = await fetchBlueskyComments(
      "https://rowan.fyi/posts/demo/",
      undefined,
      "https://bsky.app/profile/rowan.fyi/post/3abc123",
      mockFetch,
    );

    expect(threadCalls).toEqual([linkedUri]);
    expect(comments).toHaveLength(1);
    expect(comments[0]?.id).toBe(linkedUri);
  });
});

describe("fetchMastodonComments", () => {
  it("fetches linked status and context without calling /api/v2/search", async () => {
    const rootStatus = makeMastodonStatus("112233445566778899", "rowan_m", "<p>New blog post!</p>");
    const reply1 = makeMastodonStatus(
      "112233445566778900",
      "alice",
      "<p>Loved this!</p>",
      "112233445566778899",
      "2026-01-01T12:05:00Z",
    );
    const nestedReply = makeMastodonStatus(
      "112233445566778901",
      "bob",
      "<p>Agreed!</p>",
      "112233445566778900",
      "2026-01-01T12:10:00Z",
    );

    const requestedUrls: string[] = [];
    const mockFetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = resolveFetchUrl(input);
      requestedUrls.push(url);

      if (url === "https://mastodon.social/api/v1/statuses/112233445566778899") {
        return new Response(JSON.stringify(rootStatus), { status: 200 });
      }
      if (url === "https://mastodon.social/api/v1/statuses/112233445566778899/context") {
        return new Response(JSON.stringify({ descendants: [reply1, nestedReply] }), { status: 200 });
      }
      return new Response("Unauthorized", { status: 401 });
    }) as unknown as typeof fetch;

    const comments = await fetchMastodonComments("https://mastodon.social/@rowan_m/112233445566778899", mockFetch);

    expect(requestedUrls).toEqual([
      "https://mastodon.social/api/v1/statuses/112233445566778899",
      "https://mastodon.social/api/v1/statuses/112233445566778899/context",
    ]);
    expect(requestedUrls.some((u) => u.includes("/api/v2/search"))).toBe(false);

    expect(comments).toHaveLength(1);
    expect(comments[0]?.id).toBe("112233445566778899");
    expect(comments[0]?.replies).toHaveLength(1);
    expect(comments[0]?.replies?.[0]?.id).toBe("112233445566778900");
    expect(comments[0]?.replies?.[0]?.replies?.[0]?.id).toBe("112233445566778901");
  });

  it("makes no network requests when mastodonUrl is omitted", async () => {
    const mockFetch = vi.fn() as unknown as typeof fetch;
    const comments = await fetchMastodonComments(undefined, mockFetch);
    expect(comments).toEqual([]);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("still returns root status when context endpoint fails", async () => {
    const rootStatus = makeMastodonStatus("112233445566778899", "alice", "<p>Solo status</p>");
    const mockFetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = resolveFetchUrl(input);
      if (url === "https://front-end.social/api/v1/statuses/112233445566778899") {
        return new Response(JSON.stringify(rootStatus), { status: 200 });
      }
      return new Response("Server Error", { status: 500 });
    }) as unknown as typeof fetch;

    const comments = await fetchMastodonComments("https://front-end.social/@alice/112233445566778899", mockFetch);
    expect(comments).toHaveLength(1);
    expect(comments[0]?.id).toBe("112233445566778899");
  });

  it("never calls Mastodon /api/v2/search during fetchAllComments", async () => {
    const requestedUrls: string[] = [];
    const mockFetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = resolveFetchUrl(input);
      requestedUrls.push(url);
      if (url.includes("/app.bsky.feed.searchPosts")) {
        return new Response(JSON.stringify({ posts: [] }), { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof fetch;

    const comments = await fetchAllComments(
      "https://rowan.fyi/posts/demo/",
      undefined,
      undefined,
      undefined,
      mockFetch,
    );
    expect(comments).toEqual([]);
    expect(requestedUrls.some((u) => u.includes("mastodon.social"))).toBe(false);
    expect(requestedUrls.some((u) => u.includes("/api/v2/search"))).toBe(false);
  });
});
