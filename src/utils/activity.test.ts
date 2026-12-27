import { describe, expect, test, vi } from "vitest";
import {
  ACTIVITY_CACHE_TTL_MS,
  fetchActivity,
  formatRelativeTime,
  isSafeHttpsUrl,
  parseBlueskyResponse,
  parseLastFmResponse,
  readActivityCache,
  selectGitHubEvent,
  formatGitHubEvent,
  writeActivityCache,
} from "./activity";

class MemoryStorage {
  private readonly store = new Map<string, string>();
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

describe("activity helpers", () => {
  test("isSafeHttpsUrl accepts https URLs and rejects unsafe schemes", () => {
    expect(isSafeHttpsUrl("https://bsky.app/profile/rowan.fyi")).toBe(true);
    expect(isSafeHttpsUrl("  https://github.com/rowan-m  ")).toBe(true);
    expect(isSafeHttpsUrl("http://example.com")).toBe(false);
    expect(isSafeHttpsUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeHttpsUrl("data:text/html,hi")).toBe(false);
    expect(isSafeHttpsUrl("")).toBe(false);
    expect(isSafeHttpsUrl(null)).toBe(false);
  });

  test("formatRelativeTime uses Intl.RelativeTimeFormat for recent dates and en-GB calendar dates beyond a week", () => {
    const now = Date.parse("2026-12-27T18:00:00.000Z");
    expect(formatRelativeTime("2026-12-27T17:59:30.000Z", now)).toBe("just now");
    expect(formatRelativeTime("2026-12-27T17:42:00.000Z", now)).toBe("18 min ago");
    expect(formatRelativeTime("2026-12-27T14:00:00.000Z", now)).toBe("4 hr ago");
    expect(formatRelativeTime("2026-12-26T12:00:00.000Z", now)).toBe("yesterday");
    expect(formatRelativeTime("2026-12-24T12:00:00.000Z", now)).toBe("3 days ago");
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

  test("omits album when identical to track name and falls back on unsafe URLs", () => {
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
    expect(formatGitHubEvent(selected!, "ci: add PHP 8.6 to test matrix")).toEqual({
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

    expect(formatGitHubEvent(selected!, "feat: add activity widgets\n\nBody")).toEqual({
      action: "Pushed commit",
      repo: "rowan-m/rowan-fyi",
      summary: "feat: add activity widgets",
      detail: "main · 3a80209",
      url: "https://github.com/rowan-m/rowan-fyi/commit/3a802098cd9acf66178f938c434daeafddad6e3c",
      createdAt: "2026-12-27T13:00:17Z",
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

describe("client-side fetchActivity and 15-minute cache", () => {
  test("fetches upstream APIs with priority: low and enriches GitHub PR titles", async () => {
    const seenInits: Array<RequestInit | undefined> = [];
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      seenInits.push(init);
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
                  image: [{ size: "extralarge", "#text": "https://lastfm.freetls.fastly.net/i/u/300x300/slip.jpg" }],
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
              id: "rev-670",
              type: "PullRequestReviewEvent",
              repo: { name: "google/recaptcha" },
              created_at: "2026-12-27T17:32:21Z",
              payload: {
                review: { html_url: "https://github.com/google/recaptcha/pull/670#pullrequestreview-1" },
                pull_request: { number: 670 },
              },
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes("/repos/google/recaptcha/pulls/670")) {
        return new Response(JSON.stringify({ title: "fix: keep verify() from throwing on NUL byte" }), { status: 200 });
      }
      return new Response("Not found", { status: 404 });
    }) as unknown as typeof fetch;

    const [lastfm, bluesky, github] = await Promise.all([
      fetchActivity("lastfm", mockFetch),
      fetchActivity("bluesky", mockFetch),
      fetchActivity("github", mockFetch),
    ]);

    expect(lastfm?.track).toBe("Discipline");
    expect(lastfm?.imageUrl).toBe("https://lastfm.freetls.fastly.net/i/u/300x300/slip.jpg");
    expect(bluesky?.text).toBe("Hello world");
    expect(github?.summary).toBe("fix: keep verify() from throwing on NUL byte");
    expect(seenInits.every((init) => (init as { priority?: string } | undefined)?.priority === "low")).toBe(true);
  });

  test("persists entries in client storage for 15 minutes and expires afterward", () => {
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

    expect(readActivityCache("lastfm", storage, t0 + ACTIVITY_CACHE_TTL_MS - 1000)?.track).toBe("Discipline");
    expect(readActivityCache("lastfm", storage, t0 + ACTIVITY_CACHE_TTL_MS)).toBeNull();
  });
});
