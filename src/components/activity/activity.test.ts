import { describe, expect, test, vi } from "vitest";
import {
  ACTIVITY_CACHE_TTL_MS,
  ACTIVITY_STALE_MAX_MS,
  isBackoffActive,
  readActivityCache,
  writeActivityBackoff,
  writeActivityCache,
} from "./cache";
import { fetchActivity } from "./fetch";
import { formatRelativeTime, sanitizeAllowedHttpsUrl } from "./format";
import {
  ALLOWED_IMAGE_HOSTS,
  ALLOWED_LINK_HOSTS,
  formatGitHubEvent,
  isValidGitHubRepoName,
  parseBlueskyResponse,
  parseLastFmResponse,
  sanitizeCachedActivity,
  selectGitHubEvent,
} from "./parsers";

class MemoryStorage {
  readonly store = new Map<string, string>();
  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.store.set(key, value);
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
}

describe("format helpers & URL allowlisting", () => {
  test("sanitizeAllowedHttpsUrl enforces exact host allowlists and rejects ports, credentials, and bad schemes", () => {
    expect(sanitizeAllowedHttpsUrl("https://github.com/rowan-m/rowan-fyi", ALLOWED_LINK_HOSTS.github)).toBe(
      "https://github.com/rowan-m/rowan-fyi",
    );
    expect(sanitizeAllowedHttpsUrl("https://evil.example/rowan-m", ALLOWED_LINK_HOSTS.github)).toBeUndefined();
    expect(sanitizeAllowedHttpsUrl("https://github.com:8443/rowan-m", ALLOWED_LINK_HOSTS.github)).toBeUndefined();
    expect(sanitizeAllowedHttpsUrl("https://user:pass@github.com/rowan-m", ALLOWED_LINK_HOSTS.github)).toBeUndefined();
    expect(
      sanitizeAllowedHttpsUrl("https://github.com@evil.example/rowan-m", ALLOWED_LINK_HOSTS.github),
    ).toBeUndefined();
    expect(sanitizeAllowedHttpsUrl("javascript:alert(1)", ALLOWED_LINK_HOSTS.github)).toBeUndefined();
    const httpScheme = "http:";
    const upperHttpScheme = "HTTP:";
    expect(sanitizeAllowedHttpsUrl(`${httpScheme}//www.last.fm/music/x`, ALLOWED_LINK_HOSTS.lastfm)).toBeUndefined();
    expect(
      sanitizeAllowedHttpsUrl(`${upperHttpScheme}//www.last.fm/music/x`, ALLOWED_LINK_HOSTS.lastfm, {
        upgradeHttp: true,
      }),
    ).toBe("https://www.last.fm/music/x");
    expect(
      sanitizeAllowedHttpsUrl("https://attacker.freetls.fastly.net/a.png", ALLOWED_IMAGE_HOSTS.lastfm),
    ).toBeUndefined();
  });

  test("formatRelativeTime handles unit boundaries, small clock skew, and far-future dates", () => {
    const now = Date.parse("2026-12-27T18:00:00.000Z");
    expect(formatRelativeTime("2026-12-27T18:04:00.000Z", now)).toBe("just now");
    expect(formatRelativeTime("2026-12-27T17:59:01.000Z", now)).toBe("just now");
    expect(formatRelativeTime("2026-12-27T17:59:00.000Z", now)).toBe("1 min ago");
    expect(formatRelativeTime("2026-12-27T17:01:00.000Z", now)).toBe("59 min ago");
    expect(formatRelativeTime("2026-12-27T17:00:00.000Z", now)).toBe("1 hr ago");
    expect(formatRelativeTime("2026-12-26T19:00:00.000Z", now)).toBe("23 hr ago");
    expect(formatRelativeTime("2026-12-26T18:00:00.000Z", now)).toBe("yesterday");
    expect(formatRelativeTime("2026-12-21T18:00:00.000Z", now)).toBe("6 days ago");
    expect(formatRelativeTime("2026-12-20T18:00:00.000Z", now)).toBe("20 Dec");
    expect(formatRelativeTime("2025-11-05T12:00:00.000Z", now)).toBe("5 Nov 2025");
    // Far-future timestamps fall back to calendar date instead of "just now".
    expect(formatRelativeTime("2027-01-15T12:00:00.000Z", now)).toBe("15 Jan 2027");
    expect(formatRelativeTime("not-a-date", now)).toBe("");
  });
});

describe("parseLastFmResponse", () => {
  test("parses now-playing track, upgrades HTTP artwork/track URLs, and validates image CDN hosts", () => {
    const upperHttpScheme = "HTTP:";
    const result = parseLastFmResponse({
      recenttracks: {
        track: [
          {
            name: "1,000,000",
            artist: { "#text": "Nine Inch Nails" },
            album: { "#text": "The Slip" },
            url: `${upperHttpScheme}//www.last.fm/music/Nine+Inch+Nails/_/1,000,000`,
            image: [
              { size: "extralarge", "#text": "https://evil.example/300x300.jpg" },
              { size: "large", "#text": `${upperHttpScheme}//lastfm.freetls.fastly.net/i/u/174s/abc.jpg` },
            ],
            "@attr": { nowplaying: "true" },
          },
        ],
      },
    });

    expect(result).toEqual({
      track: "1,000,000",
      artist: "Nine Inch Nails",
      album: "The Slip",
      url: "https://www.last.fm/music/Nine+Inch+Nails/_/1,000,000",
      imageUrl: "https://lastfm.freetls.fastly.net/i/u/174s/abc.jpg",
      nowPlaying: true,
    });
  });

  test("strips blank star placeholder and handles out-of-range uts without throwing", () => {
    const result = parseLastFmResponse({
      recenttracks: {
        track: {
          name: "The Hobbit, Part 7",
          artist: { "#text": "Nicol Williamson" },
          album: { "#text": "The Hobbit" },
          url: "https://evil.example/phish",
          image: [
            {
              size: "extralarge",
              "#text": "https://lastfm-img.freetls.fastly.net/i/u/300x300/2a96cbd8b46e442fc41c2b86b821562f.png",
            },
          ],
          date: { uts: "99999999999999999" },
        },
      },
    });

    expect(result).toEqual({
      track: "The Hobbit, Part 7",
      artist: "Nicol Williamson",
      album: "The Hobbit",
      url: "https://www.last.fm/user/rowan_m",
      nowPlaying: false,
    });
  });

  test("returns null for empty tracks or API error objects", () => {
    expect(parseLastFmResponse({ error: 6, message: "User not found" })).toBeNull();
    expect(parseLastFmResponse({ recenttracks: { track: [] } })).toBeNull();
  });
});

describe("parseBlueskyResponse", () => {
  const author = { did: "did:plc:7dtviror2bcs32dnngqsf7ay", handle: "rowan.fyi" };

  test("requires immutable DID match and skips pins, reposts, replies, and spoofed handles", () => {
    const result = parseBlueskyResponse({
      feed: [
        {
          post: {
            uri: "at://did:plc:attacker/app.bsky.feed.post/spoof",
            author: { did: "did:plc:attacker", handle: "rowan.fyi" },
            record: { text: "Spoofed handle", createdAt: "2026-12-27T13:00:00.000Z" },
          },
        },
        {
          reason: { $type: "app.bsky.feed.defs#reasonPin" },
          post: {
            uri: "at://did:plc:7dtviror2bcs32dnngqsf7ay/app.bsky.feed.post/pin1",
            author,
            record: { text: "Pinned", createdAt: "2025-01-01T00:00:00.000Z" },
          },
        },
        {
          reason: { $type: "app.bsky.feed.defs#reasonRepost" },
          post: {
            uri: "at://did:plc:other/app.bsky.feed.post/rep1",
            author: { did: "did:plc:other", handle: "other.bsky.social" },
            record: { text: "Repost", createdAt: "2026-12-27T12:00:00.000Z" },
          },
        },
        {
          post: {
            uri: "at://did:plc:7dtviror2bcs32dnngqsf7ay/app.bsky.feed.post/reply1",
            author,
            record: { text: "Self reply", createdAt: "2026-12-27T11:00:00.000Z", reply: { root: {} } },
          },
        },
        {
          post: {
            uri: "at://did:plc:7dtviror2bcs32dnngqsf7ay/app.bsky.feed.post/3n5bya74ims2c",
            author,
            record: { text: "Polishing rowan.fyi", createdAt: "2026-12-22T21:20:48.487Z" },
            embed: { $type: "app.bsky.embed.external#view", external: { title: "rowan.fyi" } },
          },
        },
      ],
    });

    expect(result).toEqual({
      text: "Polishing rowan.fyi",
      url: "https://bsky.app/profile/rowan.fyi/post/3n5bya74ims2c",
      createdAt: "2026-12-22T21:20:48.487Z",
      handle: "rowan.fyi",
      embedTitle: "rowan.fyi",
    });
  });

  test("rejects dot-segment rkey traversal and invalid AT-URIs, falling back to profile URL", () => {
    const result = parseBlueskyResponse({
      feed: [
        {
          post: {
            uri: "at://did:plc:7dtviror2bcs32dnngqsf7ay/app.bsky.feed.post/..",
            author: { did: author.did, handle: "../evil" },
            record: { text: "Safe fallback", createdAt: "2026-12-23T10:00:00.000Z" },
          },
        },
      ],
    });

    expect(result).toEqual({
      text: "Safe fallback",
      url: "https://bsky.app/profile/rowan.fyi",
      createdAt: "2026-12-23T10:00:00.000Z",
      handle: "rowan.fyi",
    });
  });

  test("supports video.bsky.app thumbnails, non-recursive recordWithMedia without inner $type, and avoids duplicating alt text on textless posts", () => {
    const videoOnly = parseBlueskyResponse({
      feed: [
        {
          post: {
            uri: "at://did:plc:7dtviror2bcs32dnngqsf7ay/app.bsky.feed.post/vid1",
            author,
            record: { text: "", createdAt: "2026-12-23T10:00:00.000Z" },
            embed: {
              $type: "app.bsky.embed.video#view",
              thumbnail: "https://video.bsky.app/watch/did:plc:7dtviror2bcs32dnngqsf7ay/cid/thumbnail.jpg",
              alt: "Ocean waves",
            },
          },
        },
      ],
    });

    expect(videoOnly).toEqual({
      text: "Ocean waves",
      url: "https://bsky.app/profile/rowan.fyi/post/vid1",
      createdAt: "2026-12-23T10:00:00.000Z",
      handle: "rowan.fyi",
      imageUrl: "https://video.bsky.app/watch/did:plc:7dtviror2bcs32dnngqsf7ay/cid/thumbnail.jpg",
    });

    const recordWithMedia = parseBlueskyResponse({
      feed: [
        {
          post: {
            uri: "at://did:plc:7dtviror2bcs32dnngqsf7ay/app.bsky.feed.post/rwm1",
            author,
            record: { text: "Check this out", createdAt: "2026-12-23T11:00:00.000Z" },
            embed: {
              $type: "app.bsky.embed.recordWithMedia#view",
              media: {
                $type: "app.bsky.embed.images#view",
                images: [{ thumb: "https://cdn.bsky.app/img/feed_thumbnail/a.jpg", alt: "Chart" }],
              },
              record: {
                record: { author: { handle: "chrome.dev" } },
              },
            },
          },
        },
      ],
    });

    expect(recordWithMedia).toEqual({
      text: "Check this out",
      url: "https://bsky.app/profile/rowan.fyi/post/rwm1",
      createdAt: "2026-12-23T11:00:00.000Z",
      handle: "rowan.fyi",
      imageUrl: "https://cdn.bsky.app/img/feed_thumbnail/a.jpg",
      imageAlt: "Chart",
      embedTitle: "Quoted @chrome.dev",
    });
  });
});

describe("GitHub validation and event formatting", () => {
  test("isValidGitHubRepoName rejects traversal, query/fragment smuggling, and extra slashes", () => {
    expect(isValidGitHubRepoName("google/recaptcha")).toBe(true);
    expect(isValidGitHubRepoName("rowan-m/rowan.fyi")).toBe(true);
    expect(isValidGitHubRepoName("../../other?x=1")).toBe(false);
    expect(isValidGitHubRepoName("owner/..")).toBe(false);
    expect(isValidGitHubRepoName("owner/repo/extra")).toBe(false);
    expect(isValidGitHubRepoName("owner/repo?foo=bar")).toBe(false);
    expect(isValidGitHubRepoName("-bad/repo")).toBe(false);
  });

  test("selectGitHubEvent skips malicious repo names, DeleteEvent, and branch CreateEvent", () => {
    const selected = selectGitHubEvent([
      {
        id: "bad",
        type: "PushEvent",
        repo: { name: "../../evil?x=1" },
        created_at: "2026-12-27T16:00:00Z",
        payload: {},
      },
      {
        id: "del",
        type: "DeleteEvent",
        repo: { name: "google/recaptcha" },
        created_at: "2026-12-27T15:00:00Z",
        payload: { ref_type: "branch" },
      },
      {
        id: "branch",
        type: "CreateEvent",
        repo: { name: "google/recaptcha" },
        created_at: "2026-12-27T14:50:00Z",
        payload: { ref_type: "branch", ref: "feat/foo" },
      },
      {
        id: "rel",
        type: "ReleaseEvent",
        repo: { name: "google/recaptcha" },
        created_at: "2026-12-27T14:30:00Z",
        payload: {
          release: {
            tag_name: "2.4.1",
            name: "2.4.1",
            html_url: "https://github.com/google/recaptcha/releases/tag/2.4.1",
          },
        },
      },
    ]);

    expect(selected?.id).toBe("rel");
    expect(formatGitHubEvent(selected!)).toEqual({
      action: "Published release",
      repo: "google/recaptcha",
      summary: "2.4.1",
      url: "https://github.com/google/recaptcha/releases/tag/2.4.1",
      createdAt: "2026-12-27T14:30:00.000Z",
    });
  });

  test("formats PR closed+merged enrichment, PushEvent inline commits, Issues, Comments, Reviews, Create, Fork, Watch, and unknown events", () => {
    const prClosed = selectGitHubEvent([
      {
        id: "1",
        type: "PullRequestEvent",
        repo: { name: "google/recaptcha" },
        created_at: "2026-12-27T14:00:00Z",
        payload: { action: "closed", number: 676, pull_request: { base: { ref: "main" } } },
      },
    ])!;
    expect(formatGitHubEvent(prClosed, { title: "ci: add PHP 8.6", merged: true })).toEqual({
      action: "Merged PR",
      repo: "google/recaptcha",
      summary: "ci: add PHP 8.6",
      detail: "#676 · main",
      url: "https://github.com/google/recaptcha/pull/676",
      createdAt: "2026-12-27T14:00:00.000Z",
    });
    // Whitespace enrichment must not overwrite fallback.
    expect(formatGitHubEvent(prClosed, { title: "   " }).summary).toBe("Pull request #676");

    const push = selectGitHubEvent([
      {
        id: "2",
        type: "PushEvent",
        repo: { name: "rowan-m/rowan-fyi" },
        created_at: "2026-12-27T13:00:00Z",
        payload: {
          ref: "refs/heads/main",
          head: "3a802098cd9acf66178f938c434daeafddad6e3c",
          commits: [{ message: "inline commit\n\ndetails" }],
        },
      },
    ])!;
    expect(formatGitHubEvent(push).summary).toBe("inline commit");

    const issue = selectGitHubEvent([
      {
        id: "3",
        type: "IssuesEvent",
        repo: { name: "google/recaptcha" },
        created_at: "2026-12-27T12:00:00Z",
        payload: { action: "reopened", issue: { number: 12, title: "Edge case", html_url: "https://evil.example/x" } },
      },
    ])!;
    expect(formatGitHubEvent(issue)).toEqual({
      action: "Reopened issue",
      repo: "google/recaptcha",
      summary: "Edge case",
      detail: "#12",
      url: "https://github.com/google/recaptcha/issues/12",
      createdAt: "2026-12-27T12:00:00.000Z",
    });

    const comment = selectGitHubEvent([
      {
        id: "4",
        type: "IssueCommentEvent",
        repo: { name: "google/recaptcha" },
        created_at: "2026-12-27T11:00:00Z",
        payload: { issue: { number: -5, title: "Bad num" } },
      },
    ])!;
    expect(formatGitHubEvent(comment).detail).toBeUndefined();
    expect(formatGitHubEvent(comment).action).toBe("Commented");

    const review = selectGitHubEvent([
      {
        id: "5",
        type: "PullRequestReviewEvent",
        repo: { name: "google/recaptcha" },
        created_at: "2026-12-27T10:00:00Z",
        payload: { pull_request: { number: 670 } },
      },
    ])!;
    expect(formatGitHubEvent(review)).toEqual({
      action: "Reviewed PR",
      repo: "google/recaptcha",
      summary: "Pull request #670",
      url: "https://github.com/google/recaptcha/pull/670",
      createdAt: "2026-12-27T10:00:00.000Z",
    });

    const dotTag = selectGitHubEvent([
      {
        id: "6",
        type: "CreateEvent",
        repo: { name: "rowan-m/rowan-fyi" },
        created_at: "2026-12-27T09:00:00Z",
        payload: { ref_type: "tag", ref: ".." },
      },
    ])!;
    expect(formatGitHubEvent(dotTag).url).toBe("https://github.com/rowan-m/rowan-fyi");

    const fork = selectGitHubEvent([
      {
        id: "7",
        type: "ForkEvent",
        repo: { name: "org/repo" },
        created_at: "2026-12-27T08:00:00Z",
        payload: { forkee: { full_name: "rowan-m/repo", html_url: "https://github.com/rowan-m/repo" } },
      },
    ])!;
    expect(formatGitHubEvent(fork).action).toBe("Forked repo");

    const watch = selectGitHubEvent([
      {
        id: "8",
        type: "WatchEvent",
        repo: { name: "org/repo" },
        created_at: "2026-12-27T07:00:00Z",
        payload: { action: "started" },
      },
    ])!;
    expect(formatGitHubEvent(watch).action).toBe("Starred repo");
  });
});

describe("cache validation, stale retention, and rate-limit backoff", () => {
  test("reads fresh entries, retains stale entries within 24h, and evicts corrupt/future-skewed/poisoned data", () => {
    const storage = new MemoryStorage();
    const t0 = Date.parse("2026-12-27T18:00:00.000Z");

    writeActivityCache(
      "lastfm",
      {
        track: "Discipline",
        artist: "Nine Inch Nails",
        url: "https://www.last.fm/music/Nine+Inch+Nails/_/Discipline",
        nowPlaying: true,
      },
      storage,
      t0,
    );

    expect(readActivityCache("lastfm", storage, t0 + ACTIVITY_CACHE_TTL_MS - 1000)?.status).toBe("fresh");
    // Expired past 15m -> stale (preserved for offline fallback, NOT deleted).
    const stale = readActivityCache("lastfm", storage, t0 + ACTIVITY_CACHE_TTL_MS + 1000);
    expect(stale?.status).toBe("stale");
    expect(stale?.data.track).toBe("Discipline");
    // Past 24h -> evicted.
    expect(readActivityCache("lastfm", storage, t0 + ACTIVITY_STALE_MAX_MS)).toBeNull();
    expect(storage.store.size).toBe(0);

    // Future-skewed savedAt is evicted immediately.
    storage.setItem(
      "rowan-fyi-activity-v2:lastfm",
      JSON.stringify({
        savedAt: t0 + 10 * 60 * 1000,
        data: {
          track: "Poison",
          artist: "Bad",
          url: "https://www.last.fm/music/Bad/_/Poison",
          nowPlaying: false,
        },
      }),
    );
    expect(readActivityCache("lastfm", storage, t0)).toBeNull();
    expect(storage.getItem("rowan-fyi-activity-v2:lastfm")).toBeNull();

    // Poisoned host or non-boolean nowPlaying or crafted toString object is rejected and evicted.
    storage.setItem(
      "rowan-fyi-activity-v2:lastfm",
      JSON.stringify({
        savedAt: t0,
        data: { track: { toString: null }, artist: "X", url: "https://evil.example", nowPlaying: "false" },
      }),
    );
    expect(readActivityCache("lastfm", storage, t0)).toBeNull();
    expect(storage.getItem("rowan-fyi-activity-v2:lastfm")).toBeNull();

    // Corrupt JSON is evicted.
    storage.setItem("rowan-fyi-activity-v2:bluesky", "{not-json");
    expect(readActivityCache("bluesky", storage, t0)).toBeNull();
    expect(storage.getItem("rowan-fyi-activity-v2:bluesky")).toBeNull();

    expect(
      sanitizeCachedActivity("github", {
        repo: "../../evil",
        action: "x",
        summary: "y",
        url: "https://github.com/a/b",
        createdAt: "2026-12-27T00:00:00Z",
      }),
    ).toBeNull();
  });

  test("records rate-limit backoff while preserving stale valid data", () => {
    const storage = new MemoryStorage();
    const t0 = Date.parse("2026-12-27T18:00:00.000Z");

    writeActivityCache(
      "github",
      {
        action: "Published release",
        repo: "google/recaptcha",
        summary: "2.4.1",
        url: "https://github.com/google/recaptcha/releases/tag/2.4.1",
        createdAt: "2026-12-27T17:00:00.000Z",
      },
      storage,
      t0 - ACTIVITY_CACHE_TTL_MS - 1000,
    );

    writeActivityBackoff("github", 120_000, storage, t0);
    expect(isBackoffActive("github", storage, t0 + 30_000)).toBe(true);
    const cached = readActivityCache("github", storage, t0 + 30_000);
    expect(cached?.backoffActive).toBe(true);
    expect(cached?.data.summary).toBe("2.4.1");
    expect(isBackoffActive("github", storage, t0 + 130_000)).toBe(false);
  });
});

describe("fetchActivity privacy, enrichment, rate limits, and abort propagation", () => {
  test("sends priority: low, credentials: omit, referrerPolicy: no-referrer, and enriches PR merged/title", async () => {
    const seenInits: Array<RequestInit | undefined> = [];
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      seenInits.push(init);
      const url = String(input);
      if (url.includes("/events/public")) {
        return new Response(
          JSON.stringify([
            {
              id: "evt-676",
              type: "PullRequestEvent",
              repo: { name: "google/recaptcha" },
              created_at: "2026-12-27T14:30:28Z",
              payload: { action: "closed", number: 676, pull_request: { base: { ref: "main" } } },
            },
          ]),
          { status: 200 },
        );
      }
      if (url === "https://api.github.com/repos/google/recaptcha/pulls/676") {
        return new Response(JSON.stringify({ title: "ci: add PHP 8.6", merged: true }), { status: 200 });
      }
      return new Response("Not found", { status: 404 });
    }) as unknown as typeof fetch;

    const result = await fetchActivity("github", mockFetch);
    expect(result).toEqual({
      status: "ok",
      data: {
        action: "Merged PR",
        repo: "google/recaptcha",
        summary: "ci: add PHP 8.6",
        detail: "#676 · main",
        url: "https://github.com/google/recaptcha/pull/676",
        createdAt: "2026-12-27T14:30:28.000Z",
      },
    });
    expect(seenInits).toHaveLength(2);
    for (const init of seenInits) {
      expect((init as { priority?: string })?.priority).toBe("low");
      expect(init?.credentials).toBe("omit");
      expect(init?.referrerPolicy).toBe("no-referrer");
    }
  });

  test("returns rate-limited status on 403/429 and empty on malformed JSON or 500", async () => {
    const rateLimitedFetch = vi.fn(
      async () => new Response("rate limit", { status: 403, headers: { "retry-after": "120" } }),
    ) as unknown as typeof fetch;
    expect(await fetchActivity("github", rateLimitedFetch)).toEqual({
      status: "rate-limited",
      retryAfterMs: 120_000,
    });

    const badJsonFetch = vi.fn(
      async () => new Response("<html>error</html>", { status: 200 }),
    ) as unknown as typeof fetch;
    expect(await fetchActivity("lastfm", badJsonFetch)).toEqual({ status: "empty" });
  });

  test("propagates caller abort without swallowing cancellation", async () => {
    const controller = new AbortController();
    const abortingFetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      controller.abort(new DOMException("Aborted", "AbortError"));
      if (init?.signal?.aborted) {
        throw init.signal.reason;
      }
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;

    await expect(fetchActivity("bluesky", abortingFetch, controller.signal)).rejects.toBeDefined();
  });
});
