import { afterEach, describe, expect, test, vi } from "vitest";
import { formatRelativeTime, isSafeHttpsUrl } from "./activity-types";
import {
  clearActivityCache,
  formatGitHubEvent,
  getCachedActivity,
  parseBlueskyResponse,
  parseGitHubAtomFeed,
  parseLastFmResponse,
  selectGitHubEvent,
} from "./activity";

afterEach(() => {
  clearActivityCache();
});

describe("activity-types helpers", () => {
  test("isSafeHttpsUrl accepts https URLs and rejects unsafe schemes", () => {
    expect(isSafeHttpsUrl("https://bsky.app/profile/rowan.fyi")).toBe(true);
    expect(isSafeHttpsUrl("  https://github.com/rowan-m  ")).toBe(true);
    expect(isSafeHttpsUrl("http://example.com")).toBe(false);
    expect(isSafeHttpsUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeHttpsUrl("data:text/html,hi")).toBe(false);
    expect(isSafeHttpsUrl("")).toBe(false);
    expect(isSafeHttpsUrl(null)).toBe(false);
  });

  test("formatRelativeTime formats recent durations and calendar dates", () => {
    const now = Date.parse("2026-12-27T18:00:00.000Z");
    expect(formatRelativeTime("2026-12-27T17:59:30.000Z", now)).toBe("just now");
    expect(formatRelativeTime("2026-12-27T17:42:00.000Z", now)).toBe("18m ago");
    expect(formatRelativeTime("2026-12-27T14:00:00.000Z", now)).toBe("4h ago");
    expect(formatRelativeTime("2026-12-24T12:00:00.000Z", now)).toBe("3d ago");
    expect(formatRelativeTime("2026-12-10T12:00:00.000Z", now)).toBe("10 Dec");
    expect(formatRelativeTime("2025-11-05T12:00:00.000Z", now)).toBe("5 Nov 2025");
    expect(formatRelativeTime("not-a-date", now)).toBe("");
  });
});

describe("parseLastFmResponse", () => {
  test("parses a now-playing track with real artwork", () => {
    const result = parseLastFmResponse({
      recenttracks: {
        track: [
          {
            name: "1,000,000",
            artist: { "#text": "Nine Inch Nails" },
            album: { "#text": "The Slip" },
            url: "https://www.last.fm/music/Nine+Inch+Nails/_/1,000,000",
            image: [
              { size: "medium", "#text": "https://lastfm.freetls.fastly.net/i/u/64s/abc.jpg" },
              { size: "extralarge", "#text": "https://lastfm.freetls.fastly.net/i/u/300x300/abc.jpg" },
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
      imageUrl: "https://lastfm.freetls.fastly.net/i/u/300x300/abc.jpg",
      nowPlaying: true,
    });
  });

  test("strips Last.fm default star placeholder image and parses playedAt timestamp", () => {
    const result = parseLastFmResponse({
      recenttracks: {
        track: {
          name: "The Hobbit, Part 7",
          artist: { "#text": "Nicol Williamson" },
          album: { "#text": "The Hobbit" },
          url: "https://www.last.fm/music/Nicol+Williamson/_/The+Hobbit,+Part+7",
          image: [
            {
              size: "extralarge",
              "#text": "https://lastfm-img.freetls.fastly.net/i/u/300x300/2a96cbd8b46e442fc41c2b86b821562f.png",
            },
          ],
          date: { uts: "1798312174" },
        },
      },
    });

    expect(result).toEqual({
      track: "The Hobbit, Part 7",
      artist: "Nicol Williamson",
      album: "The Hobbit",
      url: "https://www.last.fm/music/Nicol+Williamson/_/The+Hobbit,+Part+7",
      nowPlaying: false,
      playedAt: new Date(1798312174 * 1000).toISOString(),
    });
  });

  test("omits album when identical to track name and handles invalid URLs", () => {
    const result = parseLastFmResponse({
      recenttracks: {
        track: [
          {
            name: "Single Track",
            artist: { "#text": "Artist" },
            album: { "#text": "Single Track" },
            url: "javascript:alert(1)",
            image: [],
          },
        ],
      },
    });

    expect(result).toEqual({
      track: "Single Track",
      artist: "Artist",
      url: "https://www.last.fm/user/rowan_m",
      nowPlaying: false,
    });
  });
});

describe("parseBlueskyResponse", () => {
  const author = { did: "did:plc:7dtviror2bcs32dnngqsf7ay", handle: "rowan.fyi" };

  test("skips reposts, pinned posts, and replies to select the latest original post", () => {
    const result = parseBlueskyResponse({
      feed: [
        {
          reason: { $type: "app.bsky.feed.defs#reasonPin" },
          post: {
            uri: "at://did:plc:7dtviror2bcs32dnngqsf7ay/app.bsky.feed.post/pinned1",
            author,
            record: { text: "Old pinned post", createdAt: "2025-01-01T00:00:00.000Z" },
          },
        },
        {
          reason: { $type: "app.bsky.feed.defs#reasonRepost" },
          post: {
            uri: "at://did:plc:other/app.bsky.feed.post/repost1",
            author: { did: "did:plc:other", handle: "someone.bsky.social" },
            record: { text: "Reposted content", createdAt: "2026-12-27T12:00:00.000Z" },
          },
        },
        {
          reply: { parent: {} },
          post: {
            uri: "at://did:plc:7dtviror2bcs32dnngqsf7ay/app.bsky.feed.post/reply1",
            author,
            record: { text: "A reply", createdAt: "2026-12-27T11:00:00.000Z", reply: { root: {} } },
          },
        },
        {
          post: {
            uri: "at://did:plc:7dtviror2bcs32dnngqsf7ay/app.bsky.feed.post/3n5bya74ims2c",
            author,
            record: {
              text: "Did some polishing on my #personalSite rowan.fyi",
              createdAt: "2026-12-22T21:20:48.487Z",
            },
            embed: {
              $type: "app.bsky.embed.external#view",
              external: { title: "rowan.fyi" },
            },
          },
        },
      ],
    });

    expect(result).toEqual({
      text: "Did some polishing on my #personalSite rowan.fyi",
      url: "https://bsky.app/profile/rowan.fyi/post/3n5bya74ims2c",
      createdAt: "2026-12-22T21:20:48.487Z",
      handle: "rowan.fyi",
      embedTitle: "rowan.fyi",
    });
  });

  test("extracts image thumbnail and alt text for photo posts", () => {
    const result = parseBlueskyResponse({
      feed: [
        {
          post: {
            uri: "at://did:plc:7dtviror2bcs32dnngqsf7ay/app.bsky.feed.post/photo123",
            author,
            record: { text: "Sunset walk", createdAt: "2026-12-23T10:00:00.000Z" },
            embed: {
              $type: "app.bsky.embed.images#view",
              images: [{ thumb: "https://cdn.bsky.app/img/feed_thumbnail/test.jpg", alt: "Orange sky" }],
            },
          },
        },
      ],
    });

    expect(result).toEqual({
      text: "Sunset walk",
      url: "https://bsky.app/profile/rowan.fyi/post/photo123",
      createdAt: "2026-12-23T10:00:00.000Z",
      handle: "rowan.fyi",
      imageUrl: "https://cdn.bsky.app/img/feed_thumbnail/test.jpg",
      imageAlt: "Orange sky",
    });
  });
});

describe("GitHub event selection and formatting", () => {
  test("sorts out-of-order events by timestamp and skips DeleteEvent noise", () => {
    const selected = selectGitHubEvent([
      {
        id: "1",
        type: "DeleteEvent",
        repo: { name: "google/recaptcha" },
        created_at: "2026-12-27T15:00:00Z",
        payload: { ref_type: "branch" },
      },
      {
        id: "2",
        type: "PushEvent",
        repo: { name: "rowan-m/rowan-fyi" },
        created_at: "2026-12-27T13:00:00Z",
        payload: { ref: "refs/heads/main", head: "3a802098cd9acf66178f938c434daeafddad6e3c" },
      },
      {
        id: "3",
        type: "PullRequestEvent",
        repo: { name: "google/recaptcha" },
        created_at: "2026-12-27T14:30:00Z",
        payload: {
          action: "merged",
          number: 676,
          pull_request: { head: { ref: "ci/add-php-86" }, base: { ref: "main" } },
        },
      },
    ]);

    expect(selected?.id).toBe("3");
    const formatted = formatGitHubEvent(selected!, "ci: add PHP 8.6 to test matrix");
    expect(formatted).toEqual({
      action: "Merged PR",
      repo: "google/recaptcha",
      summary: "ci: add PHP 8.6 to test matrix",
      detail: "#676 · main",
      url: "https://github.com/google/recaptcha/pull/676",
      createdAt: "2026-12-27T14:30:00Z",
    });
  });

  test("formats PushEvent with enriched commit message and short SHA", () => {
    const selected = selectGitHubEvent([
      {
        id: "42",
        type: "PushEvent",
        repo: { name: "rowan-m/rowan-fyi" },
        created_at: "2026-12-27T13:00:17Z",
        payload: {
          ref: "refs/heads/main",
          head: "3a802098cd9acf66178f938c434daeafddad6e3c",
        },
      },
    ]);

    const formatted = formatGitHubEvent(selected!, "feat: add activity widgets\n\nLonger body");
    expect(formatted).toEqual({
      action: "Pushed commit",
      repo: "rowan-m/rowan-fyi",
      summary: "feat: add activity widgets",
      detail: "main · 3a80209",
      url: "https://github.com/rowan-m/rowan-fyi/commit/3a802098cd9acf66178f938c434daeafddad6e3c",
      createdAt: "2026-12-27T13:00:17Z",
    });
  });

  test("parseGitHubAtomFeed skips delete entries and parses the next entry", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <published>2026-12-27 13:06:06 UTC</published>
    <link type="text/html" rel="alternate" href="https://github.com/google/recaptcha/compare/123...000"/>
    <title type="html">rowan-m deleted</title>
  </entry>
  <entry>
    <published>2026-12-27 06:30:28 -0800</published>
    <link type="text/html" rel="alternate" href="https://github.com/google/recaptcha/pull/676"/>
    <title type="html">rowan-m contributed to google/recaptcha</title>
  </entry>
</feed>`;

    expect(parseGitHubAtomFeed(xml)).toEqual({
      action: "Recent activity",
      repo: "google/recaptcha",
      summary: "Contributed to google/recaptcha",
      url: "https://github.com/google/recaptcha/pull/676",
      createdAt: "2026-12-27T14:30:28.000Z",
    });
  });

  test("enriches PullRequestReviewEvent title and omits redundant #N detail when unenriched", () => {
    const selected = selectGitHubEvent([
      {
        id: "rev-670",
        type: "PullRequestReviewEvent",
        repo: { name: "google/recaptcha" },
        created_at: "2026-12-27T17:32:21Z",
        payload: {
          review: { html_url: "https://github.com/google/recaptcha/pull/670#pullrequestreview-1" },
          pull_request: { number: 670 },
        },
      },
    ]);

    expect(formatGitHubEvent(selected!, "fix: reject NUL bytes in challenge_ts")).toEqual({
      action: "Reviewed PR",
      repo: "google/recaptcha",
      summary: "fix: reject NUL bytes in challenge_ts",
      detail: "#670",
      url: "https://github.com/google/recaptcha/pull/670#pullrequestreview-1",
      createdAt: "2026-12-27T17:32:21Z",
    });

    expect(formatGitHubEvent(selected!)).toEqual({
      action: "Reviewed PR",
      repo: "google/recaptcha",
      summary: "Pull request #670",
      url: "https://github.com/google/recaptcha/pull/670#pullrequestreview-1",
      createdAt: "2026-12-27T17:32:21Z",
    });
  });
});

describe("getCachedActivity", () => {
  test("fetches all three sources, enriches GitHub PR title, and serves cached results within TTL", async () => {
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("audioscrobbler.com")) {
        return new Response(
          JSON.stringify({
            recenttracks: {
              track: [
                {
                  name: "Discipline",
                  artist: { "#text": "Nine Inch Nails" },
                  album: { "#text": "The Slip" },
                  url: "https://www.last.fm/music/Nine+Inch+Nails/_/Discipline",
                  image: [],
                  "@attr": { nowplaying: "true" },
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes("public.api.bsky.app")) {
        return new Response(
          JSON.stringify({
            feed: [
              {
                post: {
                  uri: "at://did:plc:7dtviror2bcs32dnngqsf7ay/app.bsky.feed.post/abc123",
                  author: { did: "did:plc:7dtviror2bcs32dnngqsf7ay", handle: "rowan.fyi" },
                  record: { text: "Hello world", createdAt: "2026-12-27T10:00:00.000Z" },
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes("/events/public")) {
        return new Response(
          JSON.stringify([
            {
              id: "evt-676",
              type: "PullRequestEvent",
              repo: { name: "google/recaptcha" },
              created_at: "2026-12-27T14:30:28Z",
              payload: {
                action: "merged",
                number: 676,
                pull_request: { base: { ref: "main" } },
              },
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes("/repos/google/recaptcha/pulls/676")) {
        return new Response(JSON.stringify({ title: "ci: add PHP 8.6 to test matrix" }), { status: 200 });
      }
      return new Response("Not found", { status: 404 });
    }) as unknown as typeof fetch;

    let clock = Date.parse("2026-12-27T18:00:00.000Z");
    const first = await getCachedActivity({ fetchFn: mockFetch, now: () => clock, env: {} });

    expect(first.lastfm?.track).toBe("Discipline");
    expect(first.lastfm?.nowPlaying).toBe(true);
    expect(first.bluesky?.text).toBe("Hello world");
    expect(first.github?.summary).toBe("ci: add PHP 8.6 to test matrix");
    expect(mockFetch).toHaveBeenCalledTimes(4);

    // Within 60s TTL: zero new upstream calls.
    clock += 30_000;
    const second = await getCachedActivity({ fetchFn: mockFetch, now: () => clock, env: {} });
    expect(second.github?.summary).toBe("ci: add PHP 8.6 to test matrix");
    expect(mockFetch).toHaveBeenCalledTimes(4);

    // After 70s: only Last.fm refreshes; Bluesky & GitHub stay cached.
    clock += 40_000;
    await getCachedActivity({ fetchFn: mockFetch, now: () => clock, env: {} });
    expect(mockFetch).toHaveBeenCalledTimes(5);
  });

  test("falls back to GitHub Atom feed on 403 rate limit and retains stale cache on failure", async () => {
    const atomXml = `<feed><entry><published>2026-12-27T14:30:28Z</published><link href="https://github.com/google/recaptcha/pull/676"/><title>rowan-m contributed to google/recaptcha</title></entry></feed>`;
    let failAll = false;

    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      if (failAll) throw new Error("network down");
      const url = String(input);
      if (url.includes("audioscrobbler.com")) {
        return new Response(
          JSON.stringify({
            recenttracks: {
              track: [{ name: "Echoplex", artist: { "#text": "Nine Inch Nails" }, image: [] }],
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes("public.api.bsky.app")) {
        return new Response("upstream error", { status: 500 });
      }
      if (url.includes("/events/public")) {
        return new Response("rate limited", { status: 403 });
      }
      if (url.endsWith("/rowan-m.atom")) {
        return new Response(atomXml, { status: 200 });
      }
      return new Response("Not found", { status: 404 });
    }) as unknown as typeof fetch;

    let clock = Date.parse("2026-12-27T18:00:00.000Z");
    const first = await getCachedActivity({ fetchFn: mockFetch, now: () => clock, env: {} });
    expect(first.lastfm?.track).toBe("Echoplex");
    expect(first.bluesky).toBeNull();
    expect(first.github?.repo).toBe("google/recaptcha");

    // Advance past Last.fm TTL and simulate outage: stale Last.fm track should be preserved.
    clock += 120_000;
    failAll = true;
    const second = await getCachedActivity({ fetchFn: mockFetch, now: () => clock, env: {} });
    expect(second.lastfm?.track).toBe("Echoplex");
  });
});
