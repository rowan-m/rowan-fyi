import { describe, expect, it, vi } from "vitest";
import {
  fetchAllComments,
  fetchBlueskyComments,
  fetchMastodonComments,
  getSearchQueries,
  isSafeUrl,
  parseMastodonUrl,
  tokenizeBlueskyText,
  type BlueskyFacet,
  type BlueskyPost,
  type MastodonStatus,
} from "./helpers";

const ROWAN_ORIGIN = "https://rowan.fyi";
const DEMO_POST_URL = "https://rowan.fyi/posts/demo/";
const EVIL_EXAMPLE_URL = "https://evil.example";
const JS_ALERT_URI = "javascript:alert(1)";

function resolveFetchUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function makeBlueskyPost(
  uri: string,
  handle: string,
  text: string,
  indexedAt = "2026-01-01T12:00:00Z",
  replyCount?: number,
): BlueskyPost {
  return {
    uri,
    author: {
      displayName: handle,
      handle,
      avatar: `https://cdn.bsky.app/img/${handle}.jpg`,
    },
    record: { text },
    ...(replyCount !== undefined ? { replyCount } : {}),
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
    expect(isSafeUrl(JS_ALERT_URI)).toBe(false);
    expect(isSafeUrl("JAVASCRIPT:alert(1)")).toBe(false);
    expect(isSafeUrl("java\tscript:alert(1)")).toBe(false);
    expect(isSafeUrl("data:text/html,<script>alert(1)</script>")).toBe(false);
    expect(isSafeUrl("vbscript:msgbox(1)")).toBe(false);
    expect(isSafeUrl("file:///etc/passwd")).toBe(false);
    expect(isSafeUrl("")).toBe(false);
    expect(isSafeUrl("not a url")).toBe(false);
  });
});

describe("tokenizeBlueskyText", () => {
  it("preserves text after newlines following URLs", () => {
    expect(tokenizeBlueskyText(`Check out ${ROWAN_ORIGIN}\nHello world`)).toEqual([
      { type: "text", text: "Check out " },
      { type: "link", text: ROWAN_ORIGIN, href: ROWAN_ORIGIN },
      { type: "break" },
      { type: "text", text: "Hello world" },
    ]);
  });

  it("strips trailing punctuation while preserving balanced parentheses inside URLs", () => {
    expect(
      tokenizeBlueskyText(
        `See ${ROWAN_ORIGIN}., (https://example.com/test!), and https://en.wikipedia.org/wiki/URL_(syntax).`,
      ),
    ).toEqual([
      { type: "text", text: "See " },
      { type: "link", text: ROWAN_ORIGIN, href: ROWAN_ORIGIN },
      { type: "text", text: "., (" },
      { type: "link", text: "https://example.com/test", href: "https://example.com/test" },
      { type: "text", text: "!), and " },
      {
        type: "link",
        text: "https://en.wikipedia.org/wiki/URL_(syntax)",
        href: "https://en.wikipedia.org/wiki/URL_(syntax)",
      },
      { type: "text", text: "." },
    ]);
  });

  it("never linkifies javascript: URIs or unsafe facet targets", () => {
    const facets: BlueskyFacet[] = [
      {
        index: { byteStart: 0, byteEnd: 10 },
        features: [{ $type: "app.bsky.richtext.facet#link", uri: JS_ALERT_URI }],
      },
    ];
    expect(tokenizeBlueskyText("Click here", facets)).toEqual([{ type: "text", text: "Click here" }]);
    expect(tokenizeBlueskyText(JS_ALERT_URI)).toEqual([{ type: "text", text: JS_ALERT_URI }]);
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

    expect(tokenizeBlueskyText(text, facets)).toEqual([
      { type: "text", text: "🎉 Read " },
      { type: "link", text: "rowan.fyi/posts/long-slug...", href: "https://rowan.fyi/posts/long-slug-full" },
      { type: "break" },
      { type: "text", text: "Great post! " },
      { type: "link", text: "#webdev", href: "https://bsky.app/hashtag/webdev" },
    ]);
  });

  it("handles mention facets and ignores out-of-bounds or overlapping facets", () => {
    const text = `Hi @alice.bsky.social check ${ROWAN_ORIGIN}\nThanks`;
    const facets: BlueskyFacet[] = [
      {
        index: { byteStart: 3, byteEnd: 21 },
        features: [{ $type: "app.bsky.richtext.facet#mention", did: "did:plc:alice123" }],
      },
      {
        index: { byteStart: 10, byteEnd: 25 },
        features: [{ $type: "app.bsky.richtext.facet#link", uri: EVIL_EXAMPLE_URL }],
      },
      {
        index: { byteStart: 0, byteEnd: 999 },
        features: [{ $type: "app.bsky.richtext.facet#link", uri: EVIL_EXAMPLE_URL }],
      },
    ];

    expect(tokenizeBlueskyText(text, facets)).toEqual([
      { type: "text", text: "Hi " },
      { type: "link", text: "@alice.bsky.social", href: "https://bsky.app/profile/did:plc:alice123" },
      { type: "text", text: " check " },
      { type: "link", text: ROWAN_ORIGIN, href: ROWAN_ORIGIN },
      { type: "break" },
      { type: "text", text: "Thanks" },
    ]);
  });
});

describe("getSearchQueries", () => {
  it("generates trailing-slash and no-protocol variants for blog URLs without duplicates", () => {
    expect(getSearchQueries("https://rowan.fyi/posts/hello/")).toEqual([
      "https://rowan.fyi/posts/hello/",
      "https://rowan.fyi/posts/hello",
      "rowan.fyi/posts/hello/",
      "rowan.fyi/posts/hello",
    ]);

    expect(getSearchQueries("https://rowan.fyi/posts/hello.html")).toEqual([
      "https://rowan.fyi/posts/hello.html",
      "rowan.fyi/posts/hello.html",
    ]);
  });

  it("preserves pathname for external non-blog URLs instead of bare domain searches", () => {
    expect(getSearchQueries("https://external.example/posts/hello/", "rowan.fyi")).toEqual([
      "external.example/posts/hello",
    ]);
    expect(getSearchQueries("https://modern-noise.web.app/", "rowan.fyi")).toEqual(["modern-noise.web.app"]);
  });

  it("returns the raw input when URL parsing fails", () => {
    expect(getSearchQueries("not-a-valid-url")).toEqual(["not-a-valid-url"]);
  });
});

describe("parseMastodonUrl", () => {
  it("parses standard Mastodon and Fediverse status URLs and rejects invalid ones", () => {
    expect(parseMastodonUrl("https://mastodon.social/@rowan_m/1122334455")).toEqual({
      host: "mastodon.social",
      id: "1122334455",
    });
    expect(parseMastodonUrl("https://mastodon.social/users/rowan_m/statuses/1122334455")).toEqual({
      host: "mastodon.social",
      id: "1122334455",
    });
    expect(parseMastodonUrl("https://mastodon.social/web/statuses/1122334455")).toEqual({
      host: "mastodon.social",
      id: "1122334455",
    });
    expect(parseMastodonUrl("https://example.com/blog/2026")).toBeNull();
    expect(parseMastodonUrl(JS_ALERT_URI)).toBeNull();
  });
});

describe("fetchBlueskyComments", () => {
  it("skips getPostThread when replyCount is 0 and skips resolveHandle for rowan.fyi", async () => {
    const linkedUri = "at://did:plc:7dtviror2bcs32dnngqsf7ay/app.bsky.feed.post/3abc123";
    const postAUri = "at://did:plc:alice/app.bsky.feed.post/postA";
    const postBUri = "at://did:plc:bob/app.bsky.feed.post/postB";

    const linkedPost = makeBlueskyPost(linkedUri, "rowan.fyi", "Linked post", "2026-01-01T12:00:00Z", 1);
    const postA = makeBlueskyPost(postAUri, "alice.bsky.social", "Zero replies", "2026-01-01T12:01:00Z", 0);
    const postB = makeBlueskyPost(postBUri, "bob.bsky.social", "Has replies", "2026-01-01T12:02:00Z", 2);

    const resolveCalls: string[] = [];
    const threadCalls: string[] = [];

    const mockFetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(resolveFetchUrl(input));
      if (url.pathname.endsWith("/com.atproto.identity.resolveHandle")) {
        resolveCalls.push(url.searchParams.get("handle") ?? "");
        return new Response(JSON.stringify({ did: "did:plc:other" }), { status: 200 });
      }
      if (url.pathname.endsWith("/app.bsky.feed.getPostThread")) {
        const uri = url.searchParams.get("uri") ?? "";
        threadCalls.push(uri);
        if (uri === linkedUri) {
          return new Response(JSON.stringify({ thread: { post: linkedPost, replies: [] } }), { status: 200 });
        }
        return new Response(JSON.stringify({ thread: { post: postB, replies: [] } }), { status: 200 });
      }
      if (url.pathname.endsWith("/app.bsky.feed.searchPosts")) {
        return new Response(JSON.stringify({ posts: [linkedPost, postA, postB] }), { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof fetch;

    const comments = await fetchBlueskyComments(
      DEMO_POST_URL,
      undefined,
      "https://bsky.app/profile/rowan.fyi/post/3abc123",
      mockFetch,
    );

    expect(resolveCalls).toEqual([]);
    expect(threadCalls).toEqual([linkedUri, postBUri]);
    expect(comments.map((c) => c.id)).toEqual([linkedUri, postAUri, postBUri]);
  });
});

describe("fetchMastodonComments", () => {
  it("handles cyclic in_reply_to_id without infinite recursion and preserves orphaned replies", async () => {
    const rootStatus = makeMastodonStatus("100", "rowan_m", "<p>Root</p>");
    const cyclicA = makeMastodonStatus("101", "alice", "<p>A</p>", "102", "2026-01-01T12:05:00Z");
    const cyclicB = makeMastodonStatus("102", "bob", "<p>B</p>", "101", "2026-01-01T12:06:00Z");
    const orphan = makeMastodonStatus("103", "carol", "<p>Orphan</p>", "999-deleted", "2026-01-01T12:07:00Z");

    const mockFetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = resolveFetchUrl(input);
      if (url.endsWith("/statuses/100")) {
        return new Response(JSON.stringify(rootStatus), { status: 200 });
      }
      if (url.endsWith("/statuses/100/context")) {
        return new Response(JSON.stringify({ descendants: [cyclicA, cyclicB, orphan] }), { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof fetch;

    const comments = await fetchMastodonComments("https://mastodon.social/@rowan_m/100", mockFetch);
    expect(comments).toHaveLength(1);
    expect(comments[0]?.replies?.map((r) => r.id)).toContain("103");
  });

  it("drops video attachments lacking preview_url instead of putting video URLs in img tags", async () => {
    const rootStatus: MastodonStatus = {
      ...makeMastodonStatus("200", "alice", "<p>Video</p>"),
      media_attachments: [
        { type: "video", url: "https://files.mastodon.social/clip.mp4" },
        {
          type: "gifv",
          url: "https://files.mastodon.social/loop.mp4",
          preview_url: "https://files.mastodon.social/loop.png",
        },
      ],
    };

    const mockFetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = resolveFetchUrl(input);
      if (url.endsWith("/statuses/200")) {
        return new Response(JSON.stringify(rootStatus), { status: 200 });
      }
      return new Response(JSON.stringify({ descendants: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const comments = await fetchMastodonComments("https://mastodon.social/@alice/200", mockFetch);
    expect(comments[0]?.images).toEqual([{ url: "https://files.mastodon.social/loop.png", alt: undefined }]);
  });

  it("deduplicates nested replies from top-level search hits in fetchAllComments", async () => {
    const aliceUri = "at://did:plc:alice/app.bsky.feed.post/a1";
    const bobUri = "at://did:plc:bob/app.bsky.feed.post/b1";
    const alicePost = makeBlueskyPost(aliceUri, "alice.bsky.social", "Alice share", "2026-01-01T12:00:00Z", 1);
    const bobPost = makeBlueskyPost(bobUri, "bob.bsky.social", "Bob reply with URL", "2026-01-01T12:05:00Z", 0);

    const mockFetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(resolveFetchUrl(input));
      if (url.pathname.endsWith("/app.bsky.feed.searchPosts")) {
        return new Response(JSON.stringify({ posts: [alicePost, bobPost] }), { status: 200 });
      }
      if (url.pathname.endsWith("/app.bsky.feed.getPostThread")) {
        return new Response(
          JSON.stringify({ thread: { post: alicePost, replies: [{ post: bobPost, replies: [] }] } }),
          { status: 200 },
        );
      }
      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof fetch;

    const comments = await fetchAllComments(DEMO_POST_URL, undefined, undefined, undefined, mockFetch);
    expect(comments.map((c) => c.id)).toEqual([aliceUri]);
    expect(comments[0]?.replies?.map((r) => r.id)).toEqual([bobUri]);
  });
});
