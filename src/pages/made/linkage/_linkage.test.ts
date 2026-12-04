import { describe, expect, test } from "vitest";
import { loadBlueskyGraph, extractQuotedPostUri } from "./_bsky";
import { createConcurrencyLimiter, isAbortError } from "./_concurrency";
import { buildMastodonThreadTree, loadMastodonGraph, stripHtml, type RawMastodonStatus } from "./_mastodon";
import { buildGraphData, EventTimeline, InteractionNetwork, spreadInteractionTimestamps } from "./_timeline";
import type { FetchLike, GraphLoadResult, NormalizedPost } from "./_types";
import { buildBlueskyWebUrl, isSafeHttpUrl, parseBlueskyUrl, parseMastodonUrl, parsePostUrl } from "./_url";

const BASE_TIME_ISO = "2026-06-08T10:00:00.000Z";
const SAMPLE_BSKY_URL = "https://bsky.app/profile/rowan.fyi/post/3lps6j646ts2h";
const MASTODON_DOMAIN = "mastodon.social";

function makeJsonResponse(body: unknown, status = 200, statusText = "OK"): Response {
  return new Response(JSON.stringify(body), {
    status,
    statusText,
    headers: { "Content-Type": "application/json" },
  });
}

function makeNormalizedPost(overrides: Partial<NormalizedPost> = {}): NormalizedPost {
  const uri = overrides.uri ?? "at://did:plc:root/app.bsky.feed.post/1";
  return {
    uri,
    id: uri,
    webUrl: "https://bsky.app/profile/root.bsky.social/post/1",
    createdAt: BASE_TIME_ISO,
    text: "Hello world",
    author: { handle: "root.bsky.social", displayName: "Root" },
    likeCount: 0,
    repostCount: 0,
    quoteCount: 0,
    replyCount: 0,
    platform: "bluesky",
    ...overrides,
  };
}

describe("LinkAge URL Parsers", () => {
  test.each([
    ["standard Bluesky post URL", SAMPLE_BSKY_URL],
    ["Bluesky post URL with query parameters", `${SAMPLE_BSKY_URL}?ref_src=embed`],
    ["Bluesky post URL with trailing slash", `${SAMPLE_BSKY_URL}/`],
    ["Bluesky post URL with hash/anchor tag", `${SAMPLE_BSKY_URL}#comments`],
    ["Bluesky post URL with whitespace", `  ${SAMPLE_BSKY_URL}  `],
  ])("parses %s", (_, url) => {
    expect(parseBlueskyUrl(url)).toEqual({
      handle: "rowan.fyi",
      postId: "3lps6j646ts2h",
    });
  });

  test("parses Bluesky subdomain and DID URLs", () => {
    expect(parseBlueskyUrl("https://staging.bsky.app/profile/username.bsky.social/post/123456789")).toEqual({
      handle: "username.bsky.social",
      postId: "123456789",
    });
    expect(parseBlueskyUrl("https://bsky.app/profile/did:plc:abc123xyz/post/3lps6j646ts2h")).toEqual({
      handle: "did:plc:abc123xyz",
      postId: "3lps6j646ts2h",
    });
  });

  test("returns null for invalid or non-post Bluesky URLs", () => {
    expect(parseBlueskyUrl("invalid-url")).toBeNull();
    expect(parseBlueskyUrl("https://example.com")).toBeNull();
    expect(parseBlueskyUrl("https://bsky.app/profile/rowan.fyi")).toBeNull();
    expect(parseBlueskyUrl("javascript:alert(1)")).toBeNull();
  });

  test("parses Mastodon @username, users/statuses, and web/statuses URLs", () => {
    expect(parseMastodonUrl(`https://${MASTODON_DOMAIN}/@rowan_m/116640742340950964`)).toEqual({
      domain: MASTODON_DOMAIN,
      handle: "rowan_m",
      statusId: "116640742340950964",
    });
    expect(parseMastodonUrl("https://sub.domain.social/@username/123456?ref=embed")).toEqual({
      domain: "sub.domain.social",
      handle: "username",
      statusId: "123456",
    });
    expect(parseMastodonUrl(`https://${MASTODON_DOMAIN}/users/username/statuses/12345678`)).toEqual({
      domain: MASTODON_DOMAIN,
      handle: "username",
      statusId: "12345678",
    });
    expect(parseMastodonUrl(`https://${MASTODON_DOMAIN}/web/statuses/987654321`)).toEqual({
      domain: MASTODON_DOMAIN,
      handle: null,
      statusId: "987654321",
    });
    expect(parseMastodonUrl("not-a-valid-url")).toBeNull();
    expect(parseMastodonUrl(`https://${MASTODON_DOMAIN}/@rowan_m`)).toBeNull();
  });

  test("parsePostUrl routes Bluesky URLs containing @ in query parameters to Bluesky", () => {
    const parsed = parsePostUrl(`${SAMPLE_BSKY_URL}?via=@rowan_m`);
    expect(parsed).toEqual({
      platform: "bluesky",
      handle: "rowan.fyi",
      postId: "3lps6j646ts2h",
    });
  });

  test("buildBlueskyWebUrl and isSafeHttpUrl validate and encode properly", () => {
    expect(buildBlueskyWebUrl("rowan.fyi", "at://did:plc:123/app.bsky.feed.post/abc")).toBe(
      "https://bsky.app/profile/rowan.fyi/post/abc",
    );
    expect(isSafeHttpUrl("https://mastodon.social/@rowan_m/123")).toBe(true);
    expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
  });
});

describe("EventTimeline & InteractionNetwork", () => {
  test("orders events by timestamp, priority, and stable id comparison", () => {
    const timeline = new EventTimeline();
    timeline.addEvent("like", BASE_TIME_ISO, "root", "z-like");
    timeline.addEvent("reply", BASE_TIME_ISO, "root", "reply-1");
    timeline.addEvent("root", BASE_TIME_ISO, null, "root");
    timeline.addEvent("like", BASE_TIME_ISO, "root", "a-like");
    timeline.addEvent("like", BASE_TIME_ISO, "root", "a-like");

    timeline.sort();
    expect(timeline.events.map((e) => `${e.type}:${e.id}`)).toEqual([
      "root:root",
      "reply:reply-1",
      "like:a-like",
      "like:a-like",
      "like:z-like",
    ]);
    expect(timeline.duration).toBe(0);
  });

  test("falls back to current timestamp on invalid dates", () => {
    const timeline = new EventTimeline();
    const before = Date.now();
    const ev = timeline.addEvent("root", "not-a-date", null, "root");
    expect(ev.time).toBeGreaterThanOrEqual(before);
  });

  test("InteractionNetwork deduplicates edges and preserves first parent mapping", () => {
    const net = new InteractionNetwork();
    const root = makeNormalizedPost({ uri: "root" });
    const reply = makeNormalizedPost({ uri: "reply" });
    net.addNode("root", "root", 1000, root);
    net.addNode("reply", "reply", 2000, reply);

    expect(net.addEdge("root", "reply", "reply")).toBe(true);
    expect(net.addEdge("root", "reply", "reply")).toBe(false);
    expect(net.addEdge("root", "root", "reply")).toBe(false);
    expect(net.edges).toHaveLength(1);
    expect(net.parentByTarget.get("reply")).toBe("root");
  });

  test("buildGraphData deduplicates posts appearing in multiple threads, preserves spread reposts, and respects reply max time", () => {
    const rootPost = makeNormalizedPost({
      uri: "root",
      createdAt: "2026-06-08T10:00:00.000Z",
      likeCount: 0,
      repostCount: 10,
    });
    const replyPost = makeNormalizedPost({
      uri: "reply-1",
      createdAt: "2026-06-08T16:00:00.000Z",
      likeCount: 0,
      repostCount: 0,
    });

    const spreadRepost = spreadInteractionTimestamps(
      [{ id: "rep-1", createdAt: null }],
      "2026-06-08T10:00:00.000Z",
      "2026-06-08T14:00:00.000Z",
    );

    const interactionMap = new Map();
    interactionMap.set("root", {
      quotes: [],
      likes: [],
      reposts: spreadRepost,
    });

    const result: GraphLoadResult = {
      threads: [
        { post: rootPost, replies: [{ post: replyPost, replies: [] }] },
        // Duplicate occurrence should not duplicate edges or synthetic events
        { post: rootPost, replies: [{ post: replyPost, replies: [] }] },
      ],
      interactionMap,
      rootUri: "root",
      selectedUri: "reply-1",
      walkedBackwards: true,
      platform: "mastodon",
    };

    const { timeline, network, stats } = buildGraphData(result);
    expect(network.edges).toHaveLength(1);
    expect(network.nodes.get("reply-1")?.isSelected).toBe(true);
    expect(stats.replies).toBe(1);
    // 1 real repost + 9 synthetic reposts (0 likes because likeCount is 0)
    expect(stats.reposts).toBe(10);
    expect(stats.likes).toBe(0);

    const realRepostEvent = timeline.events.find((e) => e.id === "repost-root-rep-1");
    expect(realRepostEvent?.time).toBe(Date.parse("2026-06-08T12:00:00.000Z"));
    // Synthetic reposts can spread up to replyPost's timestamp (16:00)
    expect(timeline.endTime).toBeGreaterThanOrEqual(Date.parse("2026-06-08T16:00:00.000Z"));
  });
});

describe("Concurrency Limiter", () => {
  test("limits concurrent tasks and rejects cleanly when aborted", async () => {
    const limiter = createConcurrencyLimiter(2);
    let active = 0;
    let maxObserved = 0;

    const tasks = Array.from({ length: 5 }, () =>
      limiter(async () => {
        active++;
        maxObserved = Math.max(maxObserved, active);
        await new Promise((r) => setTimeout(r, 15));
        active--;
        return true;
      }),
    );

    await Promise.all(tasks);
    expect(maxObserved).toBeLessThanOrEqual(2);

    const ac = new AbortController();
    ac.abort();
    await expect(limiter(async () => 1, ac.signal)).rejects.toSatisfy(isAbortError);
  });
});

describe("Bidirectional Bluesky Exploration", () => {
  test("extractQuotedPostUri handles record and recordWithMedia embeds", () => {
    expect(
      extractQuotedPostUri({
        uri: "at://did:plc:a/app.bsky.feed.post/1",
        record: { embed: { record: { uri: "at://did:plc:b/app.bsky.feed.post/2" } } },
      }),
    ).toBe("at://did:plc:b/app.bsky.feed.post/2");

    expect(
      extractQuotedPostUri({
        uri: "at://did:plc:a/app.bsky.feed.post/1",
        embed: { record: { record: { uri: "at://did:plc:b/app.bsky.feed.post/3" } } },
      }),
    ).toBe("at://did:plc:b/app.bsky.feed.post/3");

    expect(
      extractQuotedPostUri({
        uri: "at://did:plc:a/app.bsky.feed.post/1",
        embed: { record: { uri: "at://did:plc:b/app.bsky.graph.starterpack/xyz" } },
      }),
    ).toBeUndefined();
  });

  test("walks backwards through parent replies AND quoted posts to find root, skipping resolveHandle for DIDs", async () => {
    const rootUri = "at://did:plc:root/app.bsky.feed.post/root1";
    const quoteUri = "at://did:plc:quoter/app.bsky.feed.post/quote1";
    const replyUri = "at://did:plc:replier/app.bsky.feed.post/reply1";

    const rootPost = {
      uri: rootUri,
      author: { did: "did:plc:root", handle: "root.bsky.social" },
      record: { createdAt: "2026-06-08T09:00:00Z", text: "Root post" },
      likeCount: 1,
      repostCount: 0,
      quoteCount: 1,
      replyCount: 0,
    };

    const quotePost = {
      uri: quoteUri,
      author: { did: "did:plc:quoter", handle: "quoter.bsky.social" },
      record: {
        createdAt: "2026-06-08T10:00:00Z",
        text: "Quoting root",
        embed: { $type: "app.bsky.embed.record", record: { uri: rootUri } },
      },
      likeCount: 0,
      repostCount: 0,
      quoteCount: 0,
      replyCount: 1,
    };

    const replyPost = {
      uri: replyUri,
      author: { did: "did:plc:replier", handle: "replier.bsky.social" },
      record: { createdAt: "2026-06-08T11:00:00Z", text: "Replying to quote" },
      likeCount: 0,
      repostCount: 0,
      quoteCount: 0,
      replyCount: 0,
    };

    let resolveHandleCalled = false;
    const mockFetch: FetchLike = async (input) => {
      const url = new URL(String(input));
      const path = url.pathname;
      const uri = url.searchParams.get("uri");

      if (path.endsWith("resolveHandle")) {
        resolveHandleCalled = true;
        return makeJsonResponse({ did: "did:plc:replier" });
      }
      if (path.endsWith("getPostThread")) {
        if (uri === replyUri) {
          return makeJsonResponse({
            thread: {
              post: replyPost,
              parent: { post: quotePost },
              replies: [],
            },
          });
        }
        if (uri === rootUri) {
          return makeJsonResponse({
            thread: { post: rootPost, replies: [] },
          });
        }
        if (uri === quoteUri) {
          return makeJsonResponse({
            thread: { post: quotePost, replies: [{ post: replyPost, replies: [] }] },
          });
        }
      }
      if (path.endsWith("getLikes")) {
        return makeJsonResponse({
          likes: [{ actor: { did: "did:plc:liker" }, createdAt: "2026-06-08T09:30:00Z" }],
        });
      }
      if (path.endsWith("getQuotes")) {
        // Even if getQuotes returns empty, guaranteedQuotes from the backward walk keeps the edge!
        return makeJsonResponse({ posts: [] });
      }
      return makeJsonResponse({}, 404, "Not Found");
    };

    const result = await loadBlueskyGraph({ handle: "did:plc:replier", postId: "reply1" }, { fetchFn: mockFetch });

    expect(resolveHandleCalled).toBe(false);
    expect(result.rootUri).toBe(rootUri);
    expect(result.selectedUri).toBe(replyUri);
    expect(result.walkedBackwards).toBe(true);

    const { network } = buildGraphData(result);
    expect(network.nodes.has(rootUri)).toBe(true);
    expect(network.nodes.has(quoteUri)).toBe(true);
    expect(network.nodes.has(replyUri)).toBe(true);
    expect(network.nodes.get(replyUri)?.isSelected).toBe(true);
    expect(network.edges).toContainEqual({ source: rootUri, target: quoteUri, type: "quote" });
    expect(network.edges).toContainEqual({ source: quoteUri, target: replyUri, type: "reply" });
  });

  test("throws a clear error on 404 post and propagates AbortError", async () => {
    const mockNotFound: FetchLike = async (input) => {
      const url = String(input);
      if (url.includes("resolveHandle")) {
        return makeJsonResponse({ did: "did:plc:user" });
      }
      return makeJsonResponse({ error: "NotFound" }, 404, "Not Found");
    };

    await expect(
      loadBlueskyGraph({ handle: "user.bsky.social", postId: "missing" }, { fetchFn: mockNotFound }),
    ).rejects.toThrow(/not found/i);

    const ac = new AbortController();
    ac.abort();
    await expect(
      loadBlueskyGraph({ handle: "user.bsky.social", postId: "missing" }, { fetchFn: mockNotFound, signal: ac.signal }),
    ).rejects.toSatisfy(isAbortError);
  });

  test("calls fetch without binding client `this` and fetches full root replies after walking parent chain", async () => {
    const rootUri = "at://did:plc:root/app.bsky.feed.post/root1";
    const selectedUri = "at://did:plc:child/app.bsky.feed.post/child1";
    const siblingUri = "at://did:plc:sib/app.bsky.feed.post/sib1";

    const rootPost = {
      uri: rootUri,
      author: { did: "did:plc:root", handle: "root.bsky.social" },
      record: { createdAt: "2026-06-08T09:00:00Z", text: "Root" },
      likeCount: 0,
      repostCount: 0,
      quoteCount: 0,
      replyCount: 2,
    };
    const childPost = {
      uri: selectedUri,
      author: { did: "did:plc:child", handle: "child.bsky.social" },
      record: { createdAt: "2026-06-08T09:05:00Z", text: "Child" },
      likeCount: 0,
      repostCount: 0,
      quoteCount: 0,
      replyCount: 0,
    };
    const siblingPost = {
      uri: siblingUri,
      author: { did: "did:plc:sib", handle: "sib.bsky.social" },
      record: { createdAt: "2026-06-08T09:10:00Z", text: "Sibling" },
      likeCount: 0,
      repostCount: 0,
      quoteCount: 0,
      replyCount: 0,
    };

    const strictFetch: FetchLike = async function (this: unknown, input) {
      if (this !== undefined && this !== globalThis) {
        throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
      }
      const url = new URL(String(input));
      if (url.pathname.endsWith("resolveHandle")) {
        return makeJsonResponse({ did: "did:plc:child" });
      }
      if (url.pathname.endsWith("getPostThread")) {
        const uri = url.searchParams.get("uri");
        if (uri === selectedUri) {
          return makeJsonResponse({
            thread: {
              post: childPost,
              parent: { post: rootPost },
              replies: [],
            },
          });
        }
        if (uri === rootUri) {
          return makeJsonResponse({
            thread: {
              post: rootPost,
              replies: [
                { post: childPost, replies: [] },
                { post: siblingPost, replies: [] },
              ],
            },
          });
        }
      }
      return makeJsonResponse({}, 404, "Not Found");
    };

    const result = await loadBlueskyGraph({ handle: "child.bsky.social", postId: "child1" }, { fetchFn: strictFetch });
    expect(result.rootUri).toBe(rootUri);
    expect(result.walkedBackwards).toBe(true);
    const { network } = buildGraphData(result);
    expect(network.nodes.has(siblingUri)).toBe(true);
  });
});

describe("Bidirectional Mastodon Exploration", () => {
  test("stripHtml removes markup safely", () => {
    expect(stripHtml("<p>Hello <strong>world</strong>!</p>")).toBe("Hello world!");
    expect(stripHtml(undefined)).toBe("");
  });

  test("buildMastodonThreadTree prevents cycles", () => {
    const root: RawMastodonStatus = {
      id: "1",
      created_at: "2026-06-08T10:00:00Z",
      content: "<p>Root</p>",
      account: { id: "a1", acct: "root" },
    };
    const cyclicA: RawMastodonStatus = {
      id: "2",
      in_reply_to_id: "3",
      created_at: "2026-06-08T10:01:00Z",
      account: { id: "a2", acct: "u2" },
    };
    const cyclicB: RawMastodonStatus = {
      id: "3",
      in_reply_to_id: "2",
      created_at: "2026-06-08T10:02:00Z",
      account: { id: "a3", acct: "u3" },
    };

    const tree = buildMastodonThreadTree(root, [cyclicA, cyclicB], "mastodon.social");
    expect(tree).toHaveLength(1);
    expect(tree[0].replies.length).toBeGreaterThanOrEqual(1);
  });

  test("walks backwards via ancestors and fetches full root context including sibling replies", async () => {
    const rootStatus: RawMastodonStatus = {
      id: "100",
      created_at: "2026-06-08T08:00:00.000Z",
      content: "<p>Root mastodon post</p>",
      account: { id: "u1", acct: "alice" },
      favourites_count: 2,
      reblogs_count: 1,
    };
    const midStatus: RawMastodonStatus = {
      id: "200",
      in_reply_to_id: "100",
      created_at: "2026-06-08T09:00:00.000Z",
      content: "<p>Selected mid-thread reply</p>",
      account: { id: "u2", acct: "bob" },
      favourites_count: 1,
      reblogs_count: 0,
    };
    const siblingStatus: RawMastodonStatus = {
      id: "300",
      in_reply_to_id: "100",
      created_at: "2026-06-08T10:00:00.000Z",
      content: "<p>Sibling reply under root</p>",
      account: { id: "u3", acct: "carol" },
    };

    const strictFetch: FetchLike = async function (this: unknown, input) {
      if (this !== undefined && this !== globalThis) {
        throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
      }
      const url = String(input);
      if (url.endsWith("/statuses/200")) return makeJsonResponse(midStatus);
      if (url.endsWith("/statuses/200/context")) {
        return makeJsonResponse({ ancestors: [rootStatus], descendants: [] });
      }
      if (url.endsWith("/statuses/100/context")) {
        return makeJsonResponse({ ancestors: [], descendants: [midStatus, siblingStatus] });
      }
      if (url.includes("/favourited_by")) return makeJsonResponse([{ id: "fav1" }]);
      if (url.includes("/reblogged_by")) return makeJsonResponse([{ id: "reb1" }]);
      return makeJsonResponse({}, 404, "Not Found");
    };

    const result = await loadMastodonGraph(
      { domain: "mastodon.social", handle: "bob", statusId: "200" },
      { fetchFn: strictFetch },
    );

    expect(result.walkedBackwards).toBe(true);
    expect(result.rootUri).toBe("https://mastodon.social/@alice/100");
    expect(result.selectedUri).toBe("https://mastodon.social/@bob/200");

    const { network } = buildGraphData(result);
    expect(network.nodes.has("https://mastodon.social/@alice/100")).toBe(true);
    expect(network.nodes.has("https://mastodon.social/@bob/200")).toBe(true);
    expect(network.nodes.has("https://mastodon.social/@carol/300")).toBe(true);
    expect(network.nodes.get("https://mastodon.social/@bob/200")?.isSelected).toBe(true);
  });
});
