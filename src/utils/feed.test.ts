import { describe, expect, test } from "vitest";
import { buildHomeGridEntries, type FeedItem } from "./feed";

function makeFeedItem(index: number): FeedItem {
  return {
    slug: `item-${index}`,
    href: `/posts/item-${index}/`,
    title: `Item ${index}`,
    description: `Description ${index}`,
    pubDate: new Date(`2026-12-${String(20 - index).padStart(2, "0")}T00:00:00.000Z`),
  };
}

describe("buildHomeGridEntries", () => {
  test("interleaves activity cards after feed items 1, 2, and 3 for staggered masonry", () => {
    const items = [0, 1, 2, 3, 4, 5].map(makeFeedItem);
    const entries = buildHomeGridEntries(items);

    expect(
      entries.map((entry) => (entry.type === "activity" ? `activity:${entry.kind}` : `feed:${entry.feedIndex}`)),
    ).toEqual([
      "feed:0",
      "feed:1",
      "activity:lastfm",
      "feed:2",
      "activity:bluesky",
      "feed:3",
      "activity:github",
      "feed:4",
      "feed:5",
    ]);
  });

  test("appends remaining activity cards when feed has fewer items than slots", () => {
    const items = [0, 1].map(makeFeedItem);
    const entries = buildHomeGridEntries(items);

    expect(
      entries.map((entry) => (entry.type === "activity" ? `activity:${entry.kind}` : `feed:${entry.feedIndex}`)),
    ).toEqual(["feed:0", "feed:1", "activity:lastfm", "activity:bluesky", "activity:github"]);
  });

  test("handles empty feed, featured-only feed, and empty activityKinds", () => {
    expect(buildHomeGridEntries([]).map((e) => (e.type === "activity" ? e.kind : e.feedIndex))).toEqual([
      "lastfm",
      "bluesky",
      "github",
    ]);

    expect(
      buildHomeGridEntries([makeFeedItem(0)]).map((e) =>
        e.type === "activity" ? `activity:${e.kind}` : `feed:${e.feedIndex}`,
      ),
    ).toEqual(["feed:0", "activity:lastfm", "activity:bluesky", "activity:github"]);

    expect(
      buildHomeGridEntries([makeFeedItem(0), makeFeedItem(1)], []).map((e) =>
        e.type === "activity" ? e.kind : `feed:${e.feedIndex}`,
      ),
    ).toEqual(["feed:0", "feed:1"]);
  });
});
