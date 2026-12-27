import type { ImageMetadata } from "astro";
import type { CollectionEntry } from "astro:content";
import type { ActivityKind } from "./activity-types";

export interface FeedItem {
  slug: string;
  href: string;
  title: string;
  description: string;
  pubDate: Date;
  image?: ImageMetadata;
  imageAlt?: string;
  location?: string;
  tags?: string[];
}

export type HomeGridEntry =
  { type: "feed"; item: FeedItem; feedIndex: number } | { type: "activity"; kind: ActivityKind };

/**
 * Interleaves half-height activity widgets into the homepage feed so the 2-column
 * desktop grid forms a staggered masonry rhythm while preserving DOM/focus order:
 * - Featured post (feedIndex 0) spans both columns on row 1
 * - feedIndex 1 (col 1, rows 2-3) + lastfm (col 2, row 2)
 * - feedIndex 2 (col 2, rows 3-4) + bluesky (col 1, row 4)
 * - feedIndex 3 (col 1, rows 5-6) + github (col 2, row 5)
 * - Remaining posts continue staggered by half a card down the grid.
 */
export function buildHomeGridEntries(
  feedItems: ReadonlyArray<FeedItem>,
  activityKinds: ReadonlyArray<ActivityKind> = ["lastfm", "bluesky", "github"],
): HomeGridEntry[] {
  const entries: HomeGridEntry[] = [];
  const slots = new Map<number, ActivityKind>();
  activityKinds.forEach((kind, index) => {
    slots.set(index + 1, kind);
  });

  const placed = new Set<ActivityKind>();
  feedItems.forEach((item, feedIndex) => {
    entries.push({ type: "feed", item, feedIndex });
    const widgetKind = slots.get(feedIndex);
    if (widgetKind) {
      entries.push({ type: "activity", kind: widgetKind });
      placed.add(widgetKind);
    }
  });

  for (const kind of activityKinds) {
    if (!placed.has(kind)) {
      entries.push({ type: "activity", kind });
    }
  }

  return entries;
}

export function buildFeedItems(
  posts: ReadonlyArray<CollectionEntry<"posts">>,
  projects: ReadonlyArray<CollectionEntry<"projects">>,
): FeedItem[] {
  const postItems: FeedItem[] = posts.map((post) => ({
    slug: post.id,
    href: `/posts/${post.id}/`,
    title: post.data.title,
    description: post.data.description,
    pubDate: post.data.pubDate,
    image: post.data.image,
    imageAlt: post.data.imageAlt,
    ...(post.data.location ? { location: post.data.location } : {}),
    ...(post.data.tags ? { tags: post.data.tags } : {}),
  }));

  const projectItems: FeedItem[] = projects
    .filter((project) => project.data.listed)
    .map((project) => ({
      slug: project.data.slug,
      href: `/made/${project.data.slug}/`,
      title: project.data.title,
      description: project.data.description,
      pubDate: project.data.pubDate,
      image: project.data.image,
      imageAlt: project.data.imageAlt,
    }));

  return [...postItems, ...projectItems].toSorted((a, b) => {
    const diff = b.pubDate.valueOf() - a.pubDate.valueOf();
    return diff !== 0 ? diff : a.href.localeCompare(b.href);
  });
}

export function escapeJsonLd(data: unknown): string {
  return JSON.stringify(data).replaceAll("<", "\\u003c");
}
