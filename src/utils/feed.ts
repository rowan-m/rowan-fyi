import type { ImageMetadata } from "astro";
import type { CollectionEntry } from "astro:content";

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
