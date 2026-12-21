import { describe, expect, test } from "vitest";
import { extractQuotedPostUri, loadBlueskyGraph } from "./_bsky";
import { createConcurrencyLimiter, isAbortError } from "./_concurrency";
import { buildMastodonThreadTree, loadMastodonGraph, stripHtml, type RawMastodonStatus } from "./_mastodon";
import {
  buildGraphData,
  EventTimeline,
  InteractionNetwork,
  MAX_TIMELINE_EVENTS,
  spreadInteractionTimestamps,
} from "./_timeline";
import type { FetchLike, GraphLoadResult, NormalizedPost, PostInteractions } from "./_types";
import {
  buildBlueskyWebUrl,
  getUrlHostname,
  isSafeHttpUrl,
  isSafePublicHttpsUrl,
  parseBlueskyUrl,
  parseMastodonUrl,
  parsePostUrl,
} from "./_url";
import { computeChildOffset } from "./_visualizer";

const BASE_TIME_ISO = "2026-06-08T10:00:00.000Z";
const SAMPLE_BSKY_URL = "https://bsky.app/profile/rowan.fyi/post/3lps6j646ts2h";
const MASTODON_DOMAIN = "mastodon.social";
const ROOT_BSKY_DID = "did:plc:root";
const ROOT_BSKY_HANDLE = "root.bsky.social";
const ROOT_BSKY_URI = `at://${ROOT_BSKY_DID}/app.bsky.feed.post/root1`;
const CLEARTEXT_SCHEME = "http";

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
    webUrl: "https://bsky.app/profile/root.bsky.social/post/1",
    createdAt: BASE_TIME_ISO,
    text: "Hello world",
    author: { handle: ROOT_BSKY_HANDLE, displayName: "Root" },
    likeCount: 0,
    repostCount: 0,
    quoteCount: 0,
    replyCount: 0,
    platform: "bluesky",
    ...overrides,
  };
}

function createDeferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("LinkAge URL Parsers & Security Validation", () => {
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

  test("rejects non-bsky hostnames, credentials, and invalid Bluesky URLs", () => {
    expect(parseBlueskyUrl("invalid-url")).toBeNull();
    expect(parseBlueskyUrl("https://example.com")).toBeNull();
    expect(parseBlueskyUrl("https://bsky.app/profile/rowan.fyi")).toBeNull();
    expect(parseBlueskyUrl("https://evil.example/profile/foo/post/bar")).toBeNull();
    expect(parseBlueskyUrl("https://notbsky.app/profile/foo/post/bar")).toBeNull();
    expect(parseBlueskyUrl("https://mastodon.social/profile/alice/post/123")).toBeNull();
    expect(parseBlueskyUrl("https://user:pass@bsky.app/profile/rowan.fyi/post/3lps6j646ts2h")).toBeNull();
    expect(parseBlueskyUrl("javascript:alert(1)")).toBeNull();
  });

  test("parses valid public Mastodon URLs", () => {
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

  test.each([
    "https://localhost/@alice/123",
    "https://sub.localhost/@alice/123",
    "https://printer.local/@alice/123",
    "https://metadata.google.internal/@alice/123",
    "https://intranet/@alice/123",
    "https://127.0.0.1/@alice/123",
    "https://169.254.169.254/@alice/123",
    "https://192.168.1.1/@alice/123",
    "https://[::1]/@alice/123",
    "https://user:pass@mastodon.social/@alice/123",
  ])("rejects unsafe Mastodon URL: %s", (url) => {
    expect(parseMastodonUrl(url)).toBeNull();
    expect(parsePostUrl(url)).toBeNull();
  });

  test("parsePostUrl routes Bluesky URLs with @ in query params to Bluesky and rejects spoofed hosts", () => {
    expect(parsePostUrl(`${SAMPLE_BSKY_URL}?via=@rowan_m`)).toEqual({
      platform: "bluesky",
      handle: "rowan.fyi",
      postId: "3lps6j646ts2h",
    });
    expect(parsePostUrl("https://evil.example/profile/foo/post/bar")).toBeNull();
  });

  test("isSafePublicHttpsUrl validates public HTTPS avatar URLs strictly", () => {
    expect(isSafePublicHttpsUrl("https://cdn.bsky.app/img/avatar/plain/did:plc:abc/xyz@jpeg")).toBe(true);
    expect(isSafePublicHttpsUrl("https://files.mastodon.social/accounts/avatars/1.png")).toBe(true);

    expect(isSafePublicHttpsUrl(`${CLEARTEXT_SCHEME}://cdn.bsky.app/img/avatar.png`)).toBe(false);
    expect(isSafePublicHttpsUrl("https://localhost/avatar.png")).toBe(false);
    expect(isSafePublicHttpsUrl("https://printer.local/avatar.png")).toBe(false);
    expect(isSafePublicHttpsUrl("https://service.internal/avatar.png")).toBe(false);
    expect(isSafePublicHttpsUrl("https://intranet/avatar.png")).toBe(false);
    expect(isSafePublicHttpsUrl("https://127.0.0.1/avatar.png")).toBe(false);
    expect(isSafePublicHttpsUrl("https://192.168.0.1/avatar.png")).toBe(false);
    expect(isSafePublicHttpsUrl("https://[::1]/avatar.png")).toBe(false);
    expect(isSafePublicHttpsUrl("https://user:pass@cdn.bsky.app/avatar.png")).toBe(false);
    expect(isSafePublicHttpsUrl("javascript:alert(1)")).toBe(false);
    expect(isSafePublicHttpsUrl(undefined)).toBe(false);
    expect(isSafePublicHttpsUrl("")).toBe(false);
  });

  test("buildBlueskyWebUrl, isSafeHttpUrl, and getUrlHostname validate and encode properly", () => {
    expect(buildBlueskyWebUrl("rowan.fyi", "at://did:plc:123/app.bsky.feed.post/abc")).toBe(
      "https://bsky.app/profile/rowan.fyi/post/abc",
    );
    expect(isSafeHttpUrl("https://mastodon.social/@rowan_m/123")).toBe(true);
    expect(isSafeHttpUrl("https://user:pass@mastodon.social/@rowan_m/123")).toBe(false);
    expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
    expect(getUrlHostname("https://Hachyderm.IO/@alice/42")).toBe("hachyderm.io");
    expect(getUrlHostname("javascript:alert(1)")).toBeNull();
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

  test("buildGraphData deduplicates posts, spreads reposts deterministically, and respects reply max time", () => {
    const rootPost = makeNormalizedPost({
      uri: "root",
      createdAt: BASE_TIME_ISO,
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
      BASE_TIME_ISO,
      "2026-06-08T14:00:00.000Z",
    );

    const interactionMap = new Map<string, PostInteractions>([
      ["root", { quotes: [], likes: [], reposts: spreadRepost }],
    ]);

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

    const firstRun = buildGraphData(result);
    const secondRun = buildGraphData(result);

    expect(firstRun.network.edges).toHaveLength(1);
    expect(firstRun.network.nodes.get("reply-1")?.isSelected).toBe(true);

    const replyEvents = firstRun.timeline.events.filter((e) => e.type === "reply");
    const repostEvents = firstRun.timeline.events.filter((e) => e.type === "repost");
    const likeEvents = firstRun.timeline.events.filter((e) => e.type === "like");
    expect(replyEvents).toHaveLength(1);
    // 1 real repost + 9 synthetic reposts (0 likes because likeCount is 0)
    expect(repostEvents).toHaveLength(10);
    expect(likeEvents).toHaveLength(0);

    const realRepostEvent = firstRun.timeline.events.find((e) => e.id === "repost-root-rep-1");
    expect(realRepostEvent?.time).toBe(Date.parse("2026-06-08T12:00:00.000Z"));

    const maxEventTime = firstRun.timeline.events.at(-1)?.time ?? 0;
    expect(maxEventTime).toBeGreaterThanOrEqual(Date.parse("2026-06-08T16:00:00.000Z"));
    // Deterministic output across runs (no Math.random())
    expect(firstRun.timeline.events).toEqual(secondRun.timeline.events);
  });

  test("handles invalid/NaN createdAt with reposts without throwing RangeError", () => {
    const rootPost = makeNormalizedPost({
      uri: "root-bad-date",
      createdAt: "not-a-valid-date",
      likeCount: 2,
      repostCount: 4,
    });
    const interactionMap = new Map<string, PostInteractions>([
      [
        "root-bad-date",
        {
          quotes: [],
          likes: [
            { id: "l1", createdAt: "invalid" },
            { id: "l2", createdAt: null },
          ],
          reposts: [
            { id: "r1", createdAt: null },
            { id: "r2", createdAt: "also-invalid" },
          ],
        },
      ],
    ]);

    const { timeline } = buildGraphData({
      threads: [{ post: rootPost, replies: [] }],
      interactionMap,
      rootUri: "root-bad-date",
      selectedUri: "root-bad-date",
      walkedBackwards: false,
      platform: "bluesky",
    });

    const repostEvents = timeline.events.filter((e) => e.type === "repost");
    expect(repostEvents).toHaveLength(4);
    for (const ev of timeline.events) {
      expect(Number.isFinite(ev.time)).toBe(true);
    }
  });

  test("enforces global MAX_TIMELINE_EVENTS cap while preserving all structural posts", () => {
    const replies = Array.from({ length: 60 }, (_, idx) => ({
      post: makeNormalizedPost({
        uri: `reply-${idx}`,
        createdAt: new Date(Date.parse(BASE_TIME_ISO) + (idx + 1) * 60_000).toISOString(),
        likeCount: 500,
        repostCount: 500,
      }),
      replies: [],
    }));
    const rootPost = makeNormalizedPost({
      uri: "root",
      createdAt: BASE_TIME_ISO,
      likeCount: 500,
      repostCount: 500,
    });

    const interactionMap = new Map<string, PostInteractions>();
    interactionMap.set("root", { quotes: [], likes: [], reposts: [] });
    for (const r of replies) {
      interactionMap.set(r.post.uri, { quotes: [], likes: [], reposts: [] });
    }

    const { timeline, network } = buildGraphData({
      threads: [{ post: rootPost, replies }],
      interactionMap,
      rootUri: "root",
      selectedUri: "root",
      walkedBackwards: false,
      platform: "mastodon",
    });

    expect(MAX_TIMELINE_EVENTS).toBe(5000);
    expect(network.nodes.size).toBe(61);
    expect(timeline.events.length).toBeLessThanOrEqual(MAX_TIMELINE_EVENTS);
    // All 61 structural events (1 root + 60 replies) survive the engagement cap
    const structuralCount = timeline.events.filter((e) => e.type === "root" || e.type === "reply").length;
    expect(structuralCount).toBe(61);
  });
});

describe("Concurrency Limiter", () => {
  test("limits concurrent tasks deterministically in FIFO order and handles queued abort", async () => {
    const limiter = createConcurrencyLimiter(2);
    const gates = Array.from({ length: 5 }, () => createDeferred<void>());
    const startedGates = Array.from({ length: 5 }, () => createDeferred<void>());
    const started: number[] = [];
    let active = 0;
    let maxObserved = 0;

    const queuedAbort = new AbortController();

    const tasks = gates.map((gate, idx) =>
      limiter(
        async () => {
          started.push(idx);
          active++;
          maxObserved = Math.max(maxObserved, active);
          startedGates.at(idx)?.resolve();
          await gate.promise;
          active--;
          return idx;
        },
        idx === 2 ? queuedAbort.signal : undefined,
      ),
    );

    // Wait for slots 0 and 1 to enter while 2, 3, 4 wait in queue
    await Promise.all([startedGates[0].promise, startedGates[1].promise]);
    expect(active).toBe(2);
    expect(started).toEqual([0, 1]);

    // Abort task 2 while still queued
    queuedAbort.abort();
    await expect(tasks[2]).rejects.toSatisfy(isAbortError);

    // Finish task 0 -> task 3 (next non-aborted in FIFO order) starts
    gates[0].resolve();
    await tasks[0];
    await startedGates[3].promise;
    expect(started).toEqual([0, 1, 3]);
    expect(active).toBe(2);

    // Finish task 1 -> task 4 starts
    gates[1].resolve();
    await tasks[1];
    await startedGates[4].promise;
    expect(started).toEqual([0, 1, 3, 4]);

    gates[3].resolve();
    gates[4].resolve();
    expect(await Promise.all([tasks[0], tasks[1], tasks[3], tasks[4]])).toEqual([0, 1, 3, 4]);
    expect(maxObserved).toBe(2);

    const preAborted = new AbortController();
    preAborted.abort();
    await expect(limiter(async () => 1, preAborted.signal)).rejects.toSatisfy(isAbortError);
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

  test("walks backwards through parent replies AND quoted posts, skips resolveHandle for DIDs, and sanitizes avatars", async () => {
    const rootUri = ROOT_BSKY_URI;
    const quoteUri = "at://did:plc:quoter/app.bsky.feed.post/quote1";
    const replyUri = "at://did:plc:replier/app.bsky.feed.post/reply1";

    const rootPost = {
      uri: rootUri,
      author: {
        did: ROOT_BSKY_DID,
        handle: ROOT_BSKY_HANDLE,
        avatar: "https://cdn.bsky.app/img/avatar/plain/did:plc:root/ok.jpg",
      },
      record: { createdAt: "2026-06-08T09:00:00Z", text: "Root post" },
      likeCount: 1,
      repostCount: 0,
      quoteCount: 1,
      replyCount: 0,
    };

    const quotePost = {
      uri: quoteUri,
      author: {
        did: "did:plc:quoter",
        handle: "quoter.bsky.social",
        avatar: `${CLEARTEXT_SCHEME}://127.0.0.1/evil.png`,
      },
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
    expect(network.nodes.get(rootUri)?.data.author.avatar).toBe(
      "https://cdn.bsky.app/img/avatar/plain/did:plc:root/ok.jpg",
    );
    expect(network.nodes.get(quoteUri)?.data.author.avatar).toBeUndefined();
    expect(network.nodes.get(replyUri)?.isSelected).toBe(true);
    expect(network.edges).toContainEqual({ source: rootUri, target: quoteUri, type: "quote" });
    expect(network.edges).toContainEqual({ source: quoteUri, target: replyUri, type: "reply" });
  });

  test("enforces maxPosts cap on Bluesky replies and deduplicates concurrent quote fetches", async () => {
    const rootUri = ROOT_BSKY_URI;
    const sharedQuoteUri = "at://did:plc:q/app.bsky.feed.post/q1";
    const replyThreads = Array.from({ length: 8 }, (_, idx) => ({
      post: {
        uri: `at://did:plc:r${idx}/app.bsky.feed.post/r${idx}`,
        author: { did: `did:plc:r${idx}`, handle: `r${idx}.bsky.social` },
        record: { createdAt: "2026-06-08T09:05:00Z", text: `Reply ${idx}` },
        likeCount: 0,
        repostCount: 0,
        quoteCount: 1,
        replyCount: 0,
      },
      replies: [],
    }));

    const sharedQuotePost = {
      uri: sharedQuoteUri,
      author: { did: "did:plc:q", handle: "q.bsky.social" },
      record: { createdAt: "2026-06-08T09:10:00Z", text: "Shared quote" },
      likeCount: 0,
      repostCount: 0,
      quoteCount: 0,
      replyCount: 1,
    };

    let quoteThreadFetches = 0;
    const mockFetch: FetchLike = async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("getPostThread")) {
        const uri = url.searchParams.get("uri");
        if (uri === rootUri) {
          return makeJsonResponse({
            thread: {
              post: {
                uri: rootUri,
                author: { did: ROOT_BSKY_DID, handle: ROOT_BSKY_HANDLE },
                record: { createdAt: "2026-06-08T09:00:00Z", text: "Root" },
                likeCount: 0,
                repostCount: 0,
                quoteCount: 1,
                replyCount: 8,
              },
              replies: replyThreads,
            },
          });
        }
        if (uri === sharedQuoteUri) {
          quoteThreadFetches++;
          return makeJsonResponse({ thread: { post: sharedQuotePost, replies: [] } });
        }
      }
      if (url.pathname.endsWith("getQuotes")) {
        return makeJsonResponse({ posts: [sharedQuotePost] });
      }
      return makeJsonResponse({}, 404, "Not Found");
    };

    const result = await loadBlueskyGraph(
      { handle: ROOT_BSKY_DID, postId: "root1" },
      { fetchFn: mockFetch, maxPosts: 4 },
    );

    const { network } = buildGraphData(result);
    expect(network.nodes.size).toBeLessThanOrEqual(4);
    expect(quoteThreadFetches).toBeLessThanOrEqual(1);
  });

  test("triggers 429 circuit-breaker to stop further interaction calls", async () => {
    const rootUri = ROOT_BSKY_URI;
    const replies = Array.from({ length: 5 }, (_, i) => ({
      post: {
        uri: `at://did:plc:r${i}/app.bsky.feed.post/r${i}`,
        author: { did: `did:plc:r${i}`, handle: `r${i}.bsky.social` },
        record: { createdAt: "2026-06-08T09:05:00Z", text: `Reply ${i}` },
        likeCount: 5,
        repostCount: 0,
        quoteCount: 0,
        replyCount: 0,
      },
      replies: [],
    }));

    let getLikesCalls = 0;
    const mockFetch: FetchLike = async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("getPostThread")) {
        return makeJsonResponse({
          thread: {
            post: {
              uri: rootUri,
              author: { did: ROOT_BSKY_DID, handle: ROOT_BSKY_HANDLE },
              record: { createdAt: "2026-06-08T09:00:00Z", text: "Root" },
              likeCount: 5,
              repostCount: 0,
              quoteCount: 0,
              replyCount: 5,
            },
            replies,
          },
        });
      }
      if (url.pathname.endsWith("getLikes")) {
        getLikesCalls++;
        return makeJsonResponse({ error: "RateLimitExceeded" }, 429, "Too Many Requests");
      }
      return makeJsonResponse({}, 404, "Not Found");
    };

    await loadBlueskyGraph({ handle: ROOT_BSKY_DID, postId: "root1" }, { fetchFn: mockFetch });
    // Root's 429 trips the circuit breaker before descendant replies issue getLikes calls
    expect(getLikesCalls).toBe(1);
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

  test("calls fetch without binding `this`, fetches full root replies with parentHeight=0", async () => {
    const rootUri = ROOT_BSKY_URI;
    const selectedUri = "at://did:plc:child/app.bsky.feed.post/child1";
    const siblingUri = "at://did:plc:sib/app.bsky.feed.post/sib1";

    const rootPost = {
      uri: rootUri,
      author: { did: ROOT_BSKY_DID, handle: ROOT_BSKY_HANDLE },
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

    let rootParentHeight: string | null = null;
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
          rootParentHeight = url.searchParams.get("parentHeight");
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
    expect(rootParentHeight).toBe("0");
    const { network } = buildGraphData(result);
    expect(network.nodes.has(siblingUri)).toBe(true);
  });
});

describe("Bidirectional Mastodon Exploration", () => {
  test("stripHtml preserves paragraph and <br> line breaks, strips script/style, and decodes entities", () => {
    expect(stripHtml("<p>Hello <strong>world</strong>!</p>")).toBe("Hello world!");
    expect(stripHtml("<p>First paragraph.</p><p>Second paragraph.</p>")).toBe("First paragraph.\n\nSecond paragraph.");
    expect(stripHtml("<p>Line 1<br>Line 2<br />Line 3</p>")).toBe("Line 1\nLine 2\nLine 3");
    expect(stripHtml("<p>Before</p><blockquote><p>Quoted</p></blockquote><p>After</p>")).toBe(
      "Before\n\nQuoted\n\nAfter",
    );
    expect(stripHtml("<p>Safe<script>alert(1)</script><style>body{color:red}</style> text</p>")).toBe("Safe text");
    expect(stripHtml('<p><a title="a > b">A &amp; B</a> &#39;ok&#39; &quot;hi&quot; &amp;lt;</p>')).toBe(
      "A & B 'ok' \"hi\" &lt;",
    );
    expect(stripHtml(undefined)).toBe("");
  });

  test("stripHtml browser DOMParser branch preserves <br> and <p> breaks and strips script/style", () => {
    const originalDomParser = globalThis.DOMParser;
    const removeTagPair = (input: string, tag: string): string => {
      const open = `<${tag}>`;
      const close = `</${tag}>`;
      let result = input;
      let start = result.indexOf(open);
      while (start !== -1) {
        const end = result.indexOf(close, start + open.length);
        if (end === -1) break;
        result = result.slice(0, start) + result.slice(end + close.length);
        start = result.indexOf(open);
      }
      return result;
    };

    try {
      // Minimal DOM stub exercising stripHtmlWithDomParser directly under Node Vitest
      class FakeDomParser {
        parseFromString(html: string) {
          let current = html;
          const makeRemovals = (selector: string) => {
            if (selector === "script, style") {
              return [
                {
                  remove() {
                    current = removeTagPair(removeTagPair(current, "script"), "style");
                  },
                },
              ];
            }
            if (selector === "br") {
              return [
                {
                  replaceWith(text: string) {
                    current = current.replaceAll("<br>", text).replaceAll("<br />", text);
                  },
                },
              ];
            }
            return [
              {
                append(text: string) {
                  for (const tag of ["</p>", "</div>", "</li>", "</blockquote>"]) {
                    current = current.replaceAll(tag, text);
                  }
                },
              },
            ];
          };
          return {
            body: {
              querySelectorAll: makeRemovals,
              get textContent() {
                let text = "";
                let inTag = false;
                for (const ch of current) {
                  if (ch === "<") inTag = true;
                  else if (ch === ">") inTag = false;
                  else if (!inTag) text += ch;
                }
                return text;
              },
            },
          };
        }
      }
      globalThis.DOMParser = FakeDomParser as unknown as typeof DOMParser;

      expect(stripHtml("<p>Hello world.</p><p>Second paragraph.</p>")).toBe("Hello world.\n\nSecond paragraph.");
      expect(stripHtml("<p>Line 1<br>Line 2</p>")).toBe("Line 1\nLine 2");
      expect(stripHtml("<p>Hi<script>evil()</script> there</p>")).toBe("Hi there");
    } finally {
      globalThis.DOMParser = originalDomParser;
    }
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

    const tree = buildMastodonThreadTree(root, [cyclicA, cyclicB], MASTODON_DOMAIN);
    expect(tree).toHaveLength(1);
    expect(tree[0].replies.length).toBeGreaterThanOrEqual(1);
  });

  test("preserves Reply -> Quote -> Root topology and quote interactions on Mastodon backward quote walk", async () => {
    const rootStatus: RawMastodonStatus = {
      id: "100",
      created_at: "2026-06-08T08:00:00.000Z",
      content: "<p>Root post A</p>",
      account: {
        id: "u1",
        acct: "alice",
        avatar: "https://files.mastodon.social/avatars/alice.png",
      },
      favourites_count: 1,
      reblogs_count: 0,
    };
    const quoteStatus: RawMastodonStatus = {
      id: "200",
      created_at: "2026-06-08T09:00:00.000Z",
      content: "<p>Quoting A</p>",
      account: {
        id: "u2",
        acct: "bob",
        avatar: `${CLEARTEXT_SCHEME}://192.168.1.5/bad-avatar.png`,
      },
      favourites_count: 2,
      reblogs_count: 1,
      quote: { quoted_status: rootStatus },
    };
    const replyToQuote: RawMastodonStatus = {
      id: "300",
      in_reply_to_id: "200",
      created_at: BASE_TIME_ISO,
      content: "<p>Replying to quote Q</p>",
      account: { id: "u3", acct: "carol" },
      favourites_count: 0,
      reblogs_count: 0,
    };

    const mockFetch: FetchLike = async (input) => {
      const url = String(input);
      if (url.endsWith("/statuses/300")) return makeJsonResponse(replyToQuote);
      if (url.endsWith("/statuses/300/context")) {
        return makeJsonResponse({ ancestors: [quoteStatus], descendants: [] });
      }
      if (url.endsWith("/statuses/100/context")) {
        return makeJsonResponse({ ancestors: [], descendants: [] });
      }
      if (url.includes("/statuses/100/favourited_by")) return makeJsonResponse([{ id: "f1" }]);
      if (url.includes("/statuses/200/favourited_by")) return makeJsonResponse([{ id: "qf1" }, { id: "qf2" }]);
      if (url.includes("/statuses/200/reblogged_by")) return makeJsonResponse([{ id: "qr1" }]);
      return makeJsonResponse({}, 404, "Not Found");
    };

    const result = await loadMastodonGraph(
      { domain: MASTODON_DOMAIN, handle: "carol", statusId: "300" },
      { fetchFn: mockFetch },
    );

    const rootUri = `https://${MASTODON_DOMAIN}/@alice/100`;
    const quoteUri = `https://${MASTODON_DOMAIN}/@bob/200`;
    const replyUri = `https://${MASTODON_DOMAIN}/@carol/300`;

    expect(result.walkedBackwards).toBe(true);
    expect(result.rootUri).toBe(rootUri);
    expect(result.selectedUri).toBe(replyUri);
    // Quoting post is built as its own ThreadNode alongside root
    expect(result.threads).toHaveLength(2);

    const { timeline, network } = buildGraphData(result);
    // Reply stays parented under Quote Q, NOT mis-parented under Root A!
    expect(network.edges).toContainEqual({ source: rootUri, target: quoteUri, type: "quote" });
    expect(network.edges).toContainEqual({ source: quoteUri, target: replyUri, type: "reply" });
    expect(network.edges).not.toContainEqual({ source: rootUri, target: replyUri, type: "reply" });

    // Quote Q's likes and reposts are preserved in timeline!
    const quoteLikes = timeline.events.filter((e) => e.type === "like" && e.parentId === quoteUri);
    const quoteReposts = timeline.events.filter((e) => e.type === "repost" && e.parentId === quoteUri);
    expect(quoteLikes).toHaveLength(2);
    expect(quoteReposts).toHaveLength(1);

    // Avatar URL sanitization check
    expect(network.nodes.get(rootUri)?.data.author.avatar).toBe("https://files.mastodon.social/avatars/alice.png");
    expect(network.nodes.get(quoteUri)?.data.author.avatar).toBeUndefined();
  });

  test("enforces maxPosts cap on Mastodon graphs and skips 0-count interaction endpoints", async () => {
    const rootStatus: RawMastodonStatus = {
      id: "100",
      created_at: "2026-06-08T08:00:00.000Z",
      content: "<p>Root</p>",
      account: { id: "u1", acct: "alice" },
      favourites_count: 2,
      reblogs_count: 0,
    };
    const descendants: RawMastodonStatus[] = Array.from({ length: 40 }, (_, i) => ({
      id: String(200 + i),
      in_reply_to_id: "100",
      created_at: new Date(Date.parse("2026-06-08T08:01:00.000Z") + i * 60_000).toISOString(),
      content: `<p>Reply ${i}</p>`,
      account: { id: `u${i + 2}`, acct: `user${i}` },
      favourites_count: 0,
      reblogs_count: i === 0 ? 1 : 0,
    }));

    const requestedUrls: string[] = [];
    const mockFetch: FetchLike = async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.endsWith("/statuses/100")) return makeJsonResponse(rootStatus);
      if (url.endsWith("/statuses/100/context")) {
        return makeJsonResponse({ ancestors: [], descendants });
      }
      if (url.includes("/favourited_by")) return makeJsonResponse([{ id: "fav1" }]);
      if (url.includes("/reblogged_by")) return makeJsonResponse([{ id: "reb1" }]);
      return makeJsonResponse({}, 404, "Not Found");
    };

    const result = await loadMastodonGraph(
      { domain: MASTODON_DOMAIN, handle: "alice", statusId: "100" },
      { fetchFn: mockFetch, maxPosts: 10 },
    );

    const { network } = buildGraphData(result);
    expect(network.nodes.size).toBe(10);

    // Root has reblogs_count === 0 -> /100/reblogged_by must NEVER be requested
    expect(requestedUrls.some((u) => u.includes("/statuses/100/reblogged_by"))).toBe(false);
    expect(requestedUrls.some((u) => u.includes("/statuses/100/favourited_by"))).toBe(true);
    // Descendant 200 has favourites_count === 0, reblogs_count === 1 -> only reblogged_by requested
    expect(requestedUrls.some((u) => u.includes("/statuses/200/favourited_by"))).toBe(false);
    expect(requestedUrls.some((u) => u.includes("/statuses/200/reblogged_by"))).toBe(true);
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
      created_at: BASE_TIME_ISO,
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
      { domain: MASTODON_DOMAIN, handle: "bob", statusId: "200" },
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

describe("Visualizer Layout Math", () => {
  test("computeChildOffset produces unbiased coordinates within [-2.5, +2.5] across axes", () => {
    let sumX = 0;
    let sumY = 0;
    let sumZ = 0;
    const count = 200;

    for (let i = 0; i < count; i++) {
      const [x, y, z] = computeChildOffset(`at://did:plc:user${i}/app.bsky.feed.post/post-${i * 7919}`);
      expect(x).toBeGreaterThanOrEqual(-2.5);
      expect(x).toBeLessThanOrEqual(2.5);
      expect(y).toBeGreaterThanOrEqual(-2.5);
      expect(y).toBeLessThanOrEqual(2.5);
      expect(z).toBeGreaterThanOrEqual(-2.5);
      expect(z).toBeLessThanOrEqual(2.5);
      sumX += x;
      sumY += y;
      sumZ += z;
    }

    // Previously signed modulo biased every axis mean to ~ -2.5; unsigned hash centers near 0
    expect(Math.abs(sumX / count)).toBeLessThan(0.5);
    expect(Math.abs(sumY / count)).toBeLessThan(0.5);
    expect(Math.abs(sumZ / count)).toBeLessThan(0.5);
  });
});
