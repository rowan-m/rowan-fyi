export interface BlueskyFacetFeature {
  $type: string;
  uri?: string;
  did?: string;
  tag?: string;
}

export interface BlueskyFacet {
  index: {
    byteStart: number;
    byteEnd: number;
  };
  features: BlueskyFacetFeature[];
}

export interface BlueskyExternalEmbed {
  uri: string;
  thumb?: string;
  title?: string;
}

export interface BlueskyEmbed {
  $type: string;
  images?: { thumb: string; alt?: string }[];
  thumbnail?: string;
  external?: BlueskyExternalEmbed;
  media?: {
    $type: string;
    external?: BlueskyExternalEmbed;
  };
}

export interface BlueskyPost {
  uri: string;
  author: {
    displayName?: string;
    handle: string;
    avatar?: string;
  };
  record: {
    text?: string;
    facets?: BlueskyFacet[];
  };
  embed?: BlueskyEmbed;
  indexedAt: string;
}

export interface BlueskyThreadNode {
  post?: BlueskyPost;
  replies?: BlueskyThreadNode[];
}

export interface MastodonMediaAttachment {
  type: string;
  url: string;
  preview_url?: string;
  description?: string;
}

export interface MastodonStatus {
  id: string;
  in_reply_to_id?: string | null;
  account: {
    display_name?: string;
    username: string;
    acct: string;
    avatar?: string;
    url: string;
  };
  content: string;
  created_at: string;
  url: string;
  media_attachments?: MastodonMediaAttachment[];
}

export interface Comment {
  id: string;
  authorName: string;
  authorHandle: string;
  authorAvatar: string;
  authorUrl: string;
  content: string;
  facets?: BlueskyFacet[];
  publishedAt: string;
  url: string;
  source: "bluesky" | "mastodon";
  replies?: Comment[];
  images?: { url: string; alt?: string }[];
}

const BSKY_API_BASE = "https://api.bsky.app/xrpc";
const BSKY_PROFILE_BASE = "https://bsky.app/profile";
const MY_BSKY_HANDLE = "rowan.fyi";
const MY_BSKY_DID = "did:plc:7dtviror2bcs32dnngqsf7ay";
const MY_MASTODON_URL = "https://mastodon.social/@rowan_m";
const IGNORED_HANDLES = new Set(["rowan.fyi.web.brid.gy"]);

// Linear-time URL matcher (no lookaheads or nested quantifiers)
const URL_REGEX = /https?:\/\/[^\s<>"'`]+/g;
const SAFE_DID_REGEX = /^did:[a-z]+:[a-zA-Z0-9._:%-]+$/;
const TRAILING_PUNCTUATION = new Set([".", ",", ";", ":", "!", "?"]);

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function isSafeUrl(url: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function escapeHtmlAttr(value: string): string {
  return escapeHtml(value).replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function escapeHtmlWithBreaks(text: string): string {
  return escapeHtml(text).replaceAll("\r\n", "<br>").replaceAll("\n", "<br>").replaceAll("\r", "<br>");
}

function renderAnchor(href: string, label: string): string {
  return `<a href="${escapeHtmlAttr(href)}" target="_blank" rel="noopener">${escapeHtmlWithBreaks(label)}</a>`;
}

function getMatchingOpenBracket(char: string): string | undefined {
  switch (char) {
    case ")":
      return "(";
    case "]":
      return "[";
    case "}":
      return "{";
    default:
      return undefined;
  }
}

function countChar(str: string, target: string): number {
  let count = 0;
  for (const ch of str) {
    if (ch === target) count++;
  }
  return count;
}

function stripTrailingPunctuation(rawUrl: string): { url: string; trailing: string } {
  let end = rawUrl.length;
  while (end > 0) {
    const lastChar = rawUrl.charAt(end - 1);
    if (TRAILING_PUNCTUATION.has(lastChar)) {
      end--;
      continue;
    }
    const openBracket = getMatchingOpenBracket(lastChar);
    if (openBracket) {
      const candidate = rawUrl.slice(0, end);
      if (countChar(candidate, lastChar) > countChar(candidate, openBracket)) {
        end--;
        continue;
      }
    }
    break;
  }
  return {
    url: rawUrl.slice(0, end),
    trailing: rawUrl.slice(end),
  };
}

function linkifyPlainText(text: string): string {
  let result = "";
  let lastIndex = 0;

  for (const match of text.matchAll(URL_REGEX)) {
    const rawUrl = match[0];
    const matchIndex = match.index;
    if (matchIndex > lastIndex) {
      result += escapeHtmlWithBreaks(text.slice(lastIndex, matchIndex));
    }

    const { url, trailing } = stripTrailingPunctuation(rawUrl);
    if (isSafeUrl(url)) {
      result += renderAnchor(url, url) + escapeHtml(trailing);
    } else {
      result += escapeHtml(rawUrl);
    }

    lastIndex = matchIndex + rawUrl.length;
  }

  if (lastIndex < text.length) {
    result += escapeHtmlWithBreaks(text.slice(lastIndex));
  }

  return result;
}

function resolveFacetHref(features: BlueskyFacetFeature[] | undefined): {
  isKnownFeature: boolean;
  href: string | null;
} {
  if (!Array.isArray(features)) {
    return { isKnownFeature: false, href: null };
  }

  for (const feature of features) {
    if (feature.$type === "app.bsky.richtext.facet#link" && typeof feature.uri === "string") {
      const trimmedUri = feature.uri.trim();
      return { isKnownFeature: true, href: isSafeUrl(trimmedUri) ? trimmedUri : null };
    }
    if (feature.$type === "app.bsky.richtext.facet#mention" && typeof feature.did === "string") {
      const trimmedDid = feature.did.trim();
      return {
        isKnownFeature: true,
        href: SAFE_DID_REGEX.test(trimmedDid) ? `${BSKY_PROFILE_BASE}/${trimmedDid}` : null,
      };
    }
    if (feature.$type === "app.bsky.richtext.facet#tag" && typeof feature.tag === "string" && feature.tag.trim()) {
      return {
        isKnownFeature: true,
        href: `https://bsky.app/hashtag/${encodeURIComponent(feature.tag.trim())}`,
      };
    }
  }

  return { isKnownFeature: false, href: null };
}

function buildBlueskyHtml(text: string, facets?: BlueskyFacet[]): string {
  if (!text) return "";
  if (!facets || facets.length === 0) {
    return linkifyPlainText(text);
  }

  const bytes = textEncoder.encode(text);
  const sortedFacets = [...facets]
    .filter(
      (f): f is BlueskyFacet =>
        Boolean(f?.index) && Number.isInteger(f.index.byteStart) && Number.isInteger(f.index.byteEnd),
    )
    .sort((a, b) => a.index.byteStart - b.index.byteStart);

  let result = "";
  let cursor = 0;

  for (const facet of sortedFacets) {
    const { byteStart, byteEnd } = facet.index;
    if (byteStart < cursor || byteEnd <= byteStart || byteEnd > bytes.length) {
      continue;
    }

    const { isKnownFeature, href } = resolveFacetHref(facet.features);
    if (!isKnownFeature) {
      continue;
    }

    if (byteStart > cursor) {
      result += linkifyPlainText(textDecoder.decode(bytes.subarray(cursor, byteStart)));
    }

    const facetText = textDecoder.decode(bytes.subarray(byteStart, byteEnd));
    result += href ? renderAnchor(href, facetText) : escapeHtmlWithBreaks(facetText);
    cursor = byteEnd;
  }

  if (cursor < bytes.length) {
    result += linkifyPlainText(textDecoder.decode(bytes.subarray(cursor)));
  }

  return result;
}

export function linkifyBlueskyHtml(
  text: string,
  facets?: BlueskyFacet[],
  sanitize?: (dirty: string) => string,
): string {
  const html = buildBlueskyHtml(text, facets);
  return sanitize ? sanitize(html) : html;
}

export function getSearchQueries(urlStr: string, blogHostname = "rowan.fyi"): string[] {
  try {
    const url = new URL(urlStr);
    if (url.hostname !== blogHostname) return [url.hostname];

    const queries = [urlStr];
    if (urlStr.endsWith("/")) {
      queries.push(urlStr.slice(0, -1));
    } else if (!url.pathname.includes(".")) {
      queries.push(urlStr + "/");
    }

    const noProtocol = url.host + url.pathname + url.search;
    queries.push(noProtocol);
    if (noProtocol.endsWith("/")) {
      queries.push(noProtocol.slice(0, -1));
    } else if (!url.pathname.includes(".")) {
      queries.push(noProtocol + "/");
    }

    return Array.from(new Set(queries));
  } catch {
    return [urlStr];
  }
}

export function unwrapUserComments(comments: Comment[]): Comment[] {
  const result: Comment[] = [];
  for (const comment of comments) {
    const isMe =
      (comment.source === "bluesky" && (comment.authorHandle === MY_BSKY_HANDLE || comment.id.includes(MY_BSKY_DID))) ||
      (comment.source === "mastodon" && comment.authorUrl === MY_MASTODON_URL);
    if (isMe) {
      if (comment.replies) {
        result.push(...unwrapUserComments(comment.replies));
      }
    } else {
      result.push(comment);
    }
  }
  return result;
}

export function filterIgnoredAccounts(comments: Comment[]): Comment[] {
  const result: Comment[] = [];
  for (const comment of comments) {
    if (!IGNORED_HANDLES.has(comment.authorHandle)) {
      const filtered: Comment = comment.replies
        ? { ...comment, replies: filterIgnoredAccounts(comment.replies) }
        : comment;
      result.push(filtered);
    }
  }
  return result;
}

function extractBlueskyEmbedImages(embed: BlueskyEmbed | undefined): { url: string; alt?: string }[] | undefined {
  if (!embed) return undefined;

  if (embed.$type === "app.bsky.embed.images#view" && embed.images) {
    return embed.images.map((img) => ({ url: img.thumb, alt: img.alt }));
  }
  if (embed.$type === "app.bsky.embed.video#view" && embed.thumbnail) {
    return [{ url: embed.thumbnail, alt: "Video thumbnail" }];
  }
  if (
    embed.$type === "app.bsky.embed.external#view" &&
    embed.external &&
    (embed.external.uri.includes("tenor.com") || embed.external.uri.includes("giphy.com"))
  ) {
    return [{ url: embed.external.thumb || embed.external.uri, alt: embed.external.title || "GIF" }];
  }
  return undefined;
}

export function mapBlueskyPost(post: BlueskyPost): Comment {
  let content = post.record?.text ?? "";
  if (!content && post.embed?.$type === "app.bsky.embed.external#view" && post.embed.external?.uri) {
    content = post.embed.external.uri;
  } else if (
    !content &&
    post.embed?.$type === "app.bsky.embed.recordWithMedia#view" &&
    post.embed.media?.$type === "app.bsky.embed.external#view" &&
    post.embed.media.external?.uri
  ) {
    content = post.embed.media.external.uri;
  }

  const rkey = post.uri.split("/").pop() ?? "";
  const comment: Comment = {
    id: post.uri,
    authorName: post.author.displayName || post.author.handle,
    authorHandle: post.author.handle,
    authorAvatar: post.author.avatar ?? "",
    authorUrl: `${BSKY_PROFILE_BASE}/${post.author.handle}`,
    content,
    facets: post.record?.facets,
    publishedAt: post.indexedAt,
    url: `${BSKY_PROFILE_BASE}/${post.author.handle}/post/${rkey}`,
    source: "bluesky",
  };

  const images = extractBlueskyEmbedImages(post.embed);
  if (images) {
    comment.images = images;
  }
  return comment;
}

export function mapBlueskyThread(thread: BlueskyThreadNode | null | undefined): Comment | null {
  if (!thread?.post) return null;
  const comment = mapBlueskyPost(thread.post);
  if (thread.replies && thread.replies.length > 0) {
    comment.replies = thread.replies
      .filter((r) => Boolean(r.post))
      .map((r) => mapBlueskyThread(r))
      .filter((c): c is Comment => c !== null);
  }
  return comment;
}

export async function fetchBlueskyThreadByUri(uri: string, fetchFn: typeof fetch = fetch): Promise<Comment | null> {
  try {
    const threadRes = await fetchFn(`${BSKY_API_BASE}/app.bsky.feed.getPostThread?uri=${encodeURIComponent(uri)}`);
    if (!threadRes.ok) return null;
    const data = (await threadRes.json()) as { thread?: BlueskyThreadNode };
    return mapBlueskyThread(data.thread);
  } catch (e) {
    console.warn("Error in fetchBlueskyThreadByUri", e);
    return null;
  }
}

export async function fetchBlueskyThread(url: string, fetchFn: typeof fetch = fetch): Promise<Comment | null> {
  if (url.startsWith("at://")) {
    return fetchBlueskyThreadByUri(url, fetchFn);
  }
  if (!url.includes("bsky.app/profile/")) {
    return null;
  }

  try {
    const parsed = new URL(url);
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments.length < 4 || segments[0] !== "profile" || segments[2] !== "post") {
      return null;
    }
    const [, handle, , rkey] = segments;

    let did = handle;
    if (!handle.startsWith("did:")) {
      const resolveRes = await fetchFn(
        `${BSKY_API_BASE}/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(handle)}`,
      );
      if (!resolveRes.ok) return null;
      const resolveData = (await resolveRes.json()) as { did?: string };
      if (!resolveData.did) return null;
      did = resolveData.did;
    }

    const uri = `at://${did}/app.bsky.feed.post/${rkey}`;
    return fetchBlueskyThreadByUri(uri, fetchFn);
  } catch (e) {
    console.warn("Error fetching Bluesky thread", e);
    return null;
  }
}

async function searchBlueskyPosts(urlToSearch: string, fetchFn: typeof fetch = fetch): Promise<BlueskyPost[]> {
  try {
    const searchUrl = `${BSKY_API_BASE}/app.bsky.feed.searchPosts?q=${encodeURIComponent(urlToSearch)}&limit=20`;
    const searchRes = await fetchFn(searchUrl);
    if (!searchRes.ok) return [];
    const data = (await searchRes.json()) as { posts?: BlueskyPost[] };
    return data.posts ?? [];
  } catch (e) {
    console.warn("BSky search failed for " + urlToSearch, e);
    return [];
  }
}

export async function fetchBlueskyComments(
  canonicalUrl: string,
  locationUrl?: string,
  linkedUrl?: string,
  fetchFn: typeof fetch = fetch,
): Promise<Comment[]> {
  const comments: Comment[] = [];
  if (linkedUrl) {
    try {
      const thread = await fetchBlueskyThread(linkedUrl, fetchFn);
      if (thread) comments.push(thread);
    } catch (e) {
      console.warn("BSky thread fetch failed", e);
    }
  }

  let blogHostname = "rowan.fyi";
  try {
    blogHostname = new URL(canonicalUrl).hostname;
  } catch (e) {
    console.warn("Error parsing canonical url", e);
  }

  const searchUrls: string[] = [...getSearchQueries(canonicalUrl, blogHostname)];
  if (locationUrl) searchUrls.push(...getSearchQueries(locationUrl, blogHostname));
  const uniqueSearchUrls = Array.from(new Set(searchUrls));

  const searchPostBatches = await Promise.all(uniqueSearchUrls.map((url) => searchBlueskyPosts(url, fetchFn)));

  const existingUris = new Set(comments.map((c) => c.id));
  const uniquePostsByUri = new Map<string, BlueskyPost>();
  for (const posts of searchPostBatches) {
    for (const post of posts) {
      if (!post?.uri || existingUris.has(post.uri) || uniquePostsByUri.has(post.uri)) {
        continue;
      }
      uniquePostsByUri.set(post.uri, post);
    }
  }

  const discoveredComments = await Promise.all(
    Array.from(uniquePostsByUri.values()).map(async (post) => {
      try {
        const thread = await fetchBlueskyThreadByUri(post.uri, fetchFn);
        if (thread) return thread;
      } catch (e) {
        console.warn("BSky thread fetch for search result failed", e);
      }
      return mapBlueskyPost(post);
    }),
  );

  const allComments = [...comments, ...discoveredComments];
  return Array.from(new Map(allComments.map((c) => [c.id, c])).values());
}

export function parseMastodonUrl(url: string): { host: string; id: string } | null {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    const host = u.host;
    const pathParts = u.pathname.split("/").filter(Boolean);
    const id = pathParts.pop();
    if (!id || (Number.isNaN(Number(id)) && id.length < 10)) return null;
    return { host, id };
  } catch (e) {
    console.warn("Invalid Mastodon URL", e);
    return null;
  }
}

export function mapMastodonStatus(status: MastodonStatus): Comment {
  const comment: Comment = {
    id: status.id,
    authorName: status.account.display_name || status.account.username,
    authorHandle: status.account.acct,
    authorAvatar: status.account.avatar ?? "",
    authorUrl: status.account.url,
    content: status.content,
    publishedAt: status.created_at,
    url: status.url,
    source: "mastodon",
  };

  if (status.media_attachments) {
    comment.images = status.media_attachments
      .filter((m) => m.type === "image" || m.type === "gifv" || m.type === "video")
      .map((m) => ({ url: m.preview_url || m.url, alt: m.description }));
  }
  return comment;
}

function buildMastodonTree(parentId: string, descendantsByParent: Map<string, MastodonStatus[]>): Comment[] {
  const children = descendantsByParent.get(parentId) ?? [];
  return children.map((d) => {
    const c = mapMastodonStatus(d);
    c.replies = buildMastodonTree(d.id, descendantsByParent);
    return c;
  });
}

export async function fetchMastodonThread(
  id: string,
  host: string,
  fetchFn: typeof fetch = fetch,
): Promise<Comment | null> {
  try {
    const [statusRes, contextRes] = await Promise.all([
      fetchFn(`https://${host}/api/v1/statuses/${encodeURIComponent(id)}`),
      fetchFn(`https://${host}/api/v1/statuses/${encodeURIComponent(id)}/context`),
    ]);

    if (!statusRes.ok) return null;
    const status = (await statusRes.json()) as MastodonStatus;

    if (!contextRes.ok) return mapMastodonStatus(status);
    const context = (await contextRes.json()) as { descendants?: MastodonStatus[] };

    const rootComment = mapMastodonStatus(status);
    const descendants = context.descendants ?? [];
    const descendantsByParent = new Map<string, MastodonStatus[]>();

    for (const d of descendants) {
      if (!d.in_reply_to_id) continue;
      const list = descendantsByParent.get(d.in_reply_to_id) ?? [];
      list.push(d);
      descendantsByParent.set(d.in_reply_to_id, list);
    }

    rootComment.replies = buildMastodonTree(id, descendantsByParent);
    return rootComment;
  } catch (e) {
    console.warn("Error fetching Mastodon thread", e);
    return null;
  }
}

export async function fetchMastodonComments(linkedUrl?: string, fetchFn: typeof fetch = fetch): Promise<Comment[]> {
  if (!linkedUrl) return [];

  const urlData = parseMastodonUrl(linkedUrl);
  if (!urlData) return [];

  try {
    const thread = await fetchMastodonThread(urlData.id, urlData.host, fetchFn);
    return thread ? [thread] : [];
  } catch (e) {
    console.warn("Mastodon thread fetch failed for " + linkedUrl, e);
    return [];
  }
}

export async function fetchAllComments(
  canonicalUrl: string,
  locationUrl?: string,
  bskyUrl?: string,
  mastodonUrl?: string,
  fetchFn: typeof fetch = fetch,
): Promise<Comment[]> {
  const [blueskyComments, mastodonComments] = await Promise.all([
    fetchBlueskyComments(canonicalUrl, locationUrl, bskyUrl, fetchFn),
    fetchMastodonComments(mastodonUrl, fetchFn),
  ]);

  let allComments = [...blueskyComments, ...mastodonComments];
  allComments = unwrapUserComments(allComments);
  allComments = filterIgnoredAccounts(allComments);

  const uniqueMap = new Map<string, Comment>();
  for (const c of allComments) {
    const existing = uniqueMap.get(c.id);
    if (!existing || (c.replies?.length || 0) > (existing.replies?.length || 0)) {
      uniqueMap.set(c.id, c);
    }
  }
  allComments = Array.from(uniqueMap.values());
  allComments.sort((a, b) => new Date(a.publishedAt).getTime() - new Date(b.publishedAt).getTime());

  return allComments;
}
