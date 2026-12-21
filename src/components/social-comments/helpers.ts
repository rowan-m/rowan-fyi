interface BlueskyFacetFeature {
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

interface BlueskyExternalEmbed {
  uri: string;
  thumb?: string;
  title?: string;
}

interface BlueskyEmbed {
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
  replyCount?: number;
  indexedAt: string;
}

interface BlueskyThreadNode {
  post?: BlueskyPost;
  replies?: BlueskyThreadNode[];
}

interface MastodonMediaAttachment {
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

export type BlueskySegment =
  { type: "text"; text: string } | { type: "break" } | { type: "link"; text: string; href: string };

const BSKY_API_BASE = "https://api.bsky.app/xrpc";
const BSKY_PROFILE_BASE = "https://bsky.app/profile";
const MY_BSKY_HANDLE = "rowan.fyi";
const MY_BSKY_DID = "did:plc:7dtviror2bcs32dnngqsf7ay";
const MY_MASTODON_URL = "https://mastodon.social/@rowan_m";
const IGNORED_HANDLES = new Set(["rowan.fyi.web.brid.gy"]);
const FETCH_TIMEOUT_MS = 8_000;

// Linear-time URL matcher (no lookaheads or nested quantifiers)
const URL_REGEX = /https?:\/\/[^\s<>"'`]+/g;
const SAFE_DID_REGEX = /^did:[a-z]+:[a-zA-Z0-9._:%-]+$/;
const TRAILING_PUNCTUATION = new Set([".", ",", ";", ":", "!", "?"]);
const OPEN_BRACKETS = new Map([
  [")", "("],
  ["]", "["],
  ["}", "{"],
]);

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

function buildFetchInit(signal?: AbortSignal): RequestInit {
  const timeoutSignal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  return { signal: combinedSignal };
}

function stripTrailingPunctuation(rawUrl: string): { url: string; trailing: string } {
  const balance = new Map<string, number>();
  for (const ch of rawUrl) {
    if (ch === "(" || ch === "[" || ch === "{") {
      balance.set(ch, (balance.get(ch) ?? 0) + 1);
    } else {
      const open = OPEN_BRACKETS.get(ch);
      if (open) {
        balance.set(open, (balance.get(open) ?? 0) - 1);
      }
    }
  }

  let end = rawUrl.length;
  while (end > 0) {
    const lastChar = rawUrl.charAt(end - 1);
    if (TRAILING_PUNCTUATION.has(lastChar)) {
      end--;
      continue;
    }
    const open = OPEN_BRACKETS.get(lastChar);
    if (open && (balance.get(open) ?? 0) < 0) {
      balance.set(open, (balance.get(open) ?? 0) + 1);
      end--;
      continue;
    }
    break;
  }

  return { url: rawUrl.slice(0, end), trailing: rawUrl.slice(end) };
}

function pushText(segments: BlueskySegment[], text: string): void {
  if (!text) return;
  const last = segments.at(-1);
  if (last?.type === "text") {
    last.text += text;
  } else {
    segments.push({ type: "text", text });
  }
}

function pushTextWithBreaks(segments: BlueskySegment[], text: string): void {
  const parts = text.split(/\r\n|\n|\r/);
  for (let i = 0; i < parts.length; i++) {
    if (i > 0) {
      segments.push({ type: "break" });
    }
    if (parts[i]) {
      pushText(segments, parts[i]);
    }
  }
}

function pushPlainTextSegments(segments: BlueskySegment[], text: string): void {
  let lastIndex = 0;

  for (const match of text.matchAll(URL_REGEX)) {
    const rawUrl = match[0];
    const matchIndex = match.index;
    if (matchIndex > lastIndex) {
      pushTextWithBreaks(segments, text.slice(lastIndex, matchIndex));
    }

    const { url, trailing } = stripTrailingPunctuation(rawUrl);
    if (isSafeUrl(url)) {
      segments.push({ type: "link", text: url, href: url });
      if (trailing) {
        pushTextWithBreaks(segments, trailing);
      }
    } else {
      pushTextWithBreaks(segments, rawUrl);
    }

    lastIndex = matchIndex + rawUrl.length;
  }

  if (lastIndex < text.length) {
    pushTextWithBreaks(segments, text.slice(lastIndex));
  }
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

/**
 * Tokenizes Bluesky post text + UTF-8 byte-offset facets into XSS-safe DOM segments
 * (plain text, line breaks, and validated http/https links).
 */
export function tokenizeBlueskyText(text: string, facets?: BlueskyFacet[]): BlueskySegment[] {
  if (!text) return [];
  const segments: BlueskySegment[] = [];

  if (!facets || facets.length === 0) {
    pushPlainTextSegments(segments, text);
    return segments;
  }

  const bytes = textEncoder.encode(text);
  const sortedFacets = facets
    .filter(
      (f): f is BlueskyFacet =>
        Boolean(f?.index) && Number.isInteger(f.index.byteStart) && Number.isInteger(f.index.byteEnd),
    )
    .toSorted((a, b) => a.index.byteStart - b.index.byteStart);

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
      pushPlainTextSegments(segments, textDecoder.decode(bytes.subarray(cursor, byteStart)));
    }

    const facetText = textDecoder.decode(bytes.subarray(byteStart, byteEnd));
    if (href) {
      segments.push({ type: "link", text: facetText, href });
    } else {
      pushTextWithBreaks(segments, facetText);
    }
    cursor = byteEnd;
  }

  if (cursor < bytes.length) {
    pushPlainTextSegments(segments, textDecoder.decode(bytes.subarray(cursor)));
  }

  return segments;
}

function addSlashVariants(target: string[], base: string, hasExtension: boolean): void {
  target.push(base);
  if (base.endsWith("/")) {
    target.push(base.slice(0, -1));
  } else if (!hasExtension) {
    target.push(`${base}/`);
  }
}

export function getSearchQueries(urlStr: string, blogHostname = MY_BSKY_HANDLE): string[] {
  try {
    const url = new URL(urlStr);
    if (url.hostname !== blogHostname) {
      const trimmedPath = url.pathname === "/" ? "" : url.pathname.replace(/\/$/, "");
      return [`${url.host}${trimmedPath}`];
    }

    const hasExtension = url.pathname.includes(".");
    const queries: string[] = [];
    addSlashVariants(queries, urlStr, hasExtension);
    addSlashVariants(queries, url.host + url.pathname + url.search, hasExtension);
    return Array.from(new Set(queries));
  } catch {
    return [urlStr];
  }
}

function unwrapUserComments(comments: Comment[]): Comment[] {
  const result: Comment[] = [];
  for (const comment of comments) {
    const isMe =
      (comment.source === "bluesky" &&
        (comment.authorHandle === MY_BSKY_HANDLE || comment.id.startsWith(`at://${MY_BSKY_DID}/`))) ||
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

function filterIgnoredAccounts(comments: Comment[]): Comment[] {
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

function isGifHostUrl(rawUrl: string): boolean {
  try {
    const { hostname } = new URL(rawUrl);
    return (
      hostname === "tenor.com" ||
      hostname.endsWith(".tenor.com") ||
      hostname === "giphy.com" ||
      hostname.endsWith(".giphy.com")
    );
  } catch {
    return false;
  }
}

function extractBlueskyEmbedImages(embed: BlueskyEmbed | undefined): { url: string; alt?: string }[] | undefined {
  if (!embed) return undefined;

  if (embed.$type === "app.bsky.embed.images#view" && embed.images) {
    return embed.images.map((img) => ({ url: img.thumb, alt: img.alt }));
  }
  if (embed.$type === "app.bsky.embed.video#view" && embed.thumbnail) {
    return [{ url: embed.thumbnail, alt: "Video thumbnail" }];
  }
  if (embed.$type === "app.bsky.embed.external#view" && embed.external?.thumb && isGifHostUrl(embed.external.uri)) {
    return [{ url: embed.external.thumb, alt: embed.external.title || "GIF" }];
  }
  return undefined;
}

function mapBlueskyPost(post: BlueskyPost): Comment {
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
  const encodedHandle = encodeURIComponent(post.author.handle);
  const encodedRkey = encodeURIComponent(rkey);

  const comment: Comment = {
    id: post.uri,
    authorName: post.author.displayName || post.author.handle,
    authorHandle: post.author.handle,
    authorAvatar: post.author.avatar ?? "",
    authorUrl: `${BSKY_PROFILE_BASE}/${encodedHandle}`,
    content,
    facets: post.record?.facets,
    publishedAt: post.indexedAt,
    url: `${BSKY_PROFILE_BASE}/${encodedHandle}/post/${encodedRkey}`,
    source: "bluesky",
  };

  const images = extractBlueskyEmbedImages(post.embed);
  if (images) {
    comment.images = images;
  }
  return comment;
}

function mapBlueskyThread(thread: BlueskyThreadNode | null | undefined, visited = new Set<string>()): Comment | null {
  if (!thread?.post?.uri || visited.has(thread.post.uri)) return null;
  visited.add(thread.post.uri);

  const comment = mapBlueskyPost(thread.post);
  if (thread.replies && thread.replies.length > 0) {
    comment.replies = thread.replies
      .filter((r) => Boolean(r.post))
      .map((r) => mapBlueskyThread(r, visited))
      .filter((c): c is Comment => c !== null);
  }
  return comment;
}

async function fetchBlueskyThreadByUri(
  uri: string,
  fetchFn: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<Comment | null> {
  try {
    const threadRes = await fetchFn(
      `${BSKY_API_BASE}/app.bsky.feed.getPostThread?uri=${encodeURIComponent(uri)}`,
      buildFetchInit(signal),
    );
    if (!threadRes.ok) return null;
    const data = (await threadRes.json()) as { thread?: BlueskyThreadNode };
    return mapBlueskyThread(data.thread);
  } catch (e) {
    console.warn("Error in fetchBlueskyThreadByUri", e);
    return null;
  }
}

async function fetchBlueskyThread(
  url: string,
  fetchFn: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<Comment | null> {
  const trimmed = url.trim();
  if (trimmed.startsWith("at://")) {
    return fetchBlueskyThreadByUri(trimmed, fetchFn, signal);
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.hostname !== "bsky.app" && !parsed.hostname.endsWith(".bsky.app")) {
      return null;
    }
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments.length < 4 || segments[0] !== "profile" || segments[2] !== "post") {
      return null;
    }
    const [, handle, , rkey] = segments;

    let did = handle;
    if (!handle.startsWith("did:")) {
      if (handle === MY_BSKY_HANDLE) {
        did = MY_BSKY_DID;
      } else {
        const resolveRes = await fetchFn(
          `${BSKY_API_BASE}/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(handle)}`,
          buildFetchInit(signal),
        );
        if (!resolveRes.ok) return null;
        const resolveData = (await resolveRes.json()) as { did?: string };
        if (!resolveData.did) return null;
        did = resolveData.did;
      }
    }

    const uri = `at://${did}/app.bsky.feed.post/${rkey}`;
    return fetchBlueskyThreadByUri(uri, fetchFn, signal);
  } catch (e) {
    console.warn("Error fetching Bluesky thread", e);
    return null;
  }
}

async function searchBlueskyPosts(
  urlToSearch: string,
  fetchFn: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<BlueskyPost[]> {
  try {
    const searchUrl = `${BSKY_API_BASE}/app.bsky.feed.searchPosts?q=${encodeURIComponent(urlToSearch)}&limit=20`;
    const searchRes = await fetchFn(searchUrl, buildFetchInit(signal));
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
  signal?: AbortSignal,
): Promise<Comment[]> {
  const comments: Comment[] = [];
  if (linkedUrl) {
    const thread = await fetchBlueskyThread(linkedUrl, fetchFn, signal);
    if (thread) comments.push(thread);
  }

  let blogHostname = MY_BSKY_HANDLE;
  try {
    blogHostname = new URL(canonicalUrl).hostname;
  } catch (e) {
    console.warn("Error parsing canonical url", e);
  }

  const searchUrls: string[] = [...getSearchQueries(canonicalUrl, blogHostname)];
  if (locationUrl) searchUrls.push(...getSearchQueries(locationUrl, blogHostname));
  const uniqueSearchUrls = Array.from(new Set(searchUrls));

  const searchPostBatches = await Promise.all(uniqueSearchUrls.map((url) => searchBlueskyPosts(url, fetchFn, signal)));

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
      if (post.replyCount === 0) {
        return mapBlueskyPost(post);
      }
      const thread = await fetchBlueskyThreadByUri(post.uri, fetchFn, signal);
      return thread ?? mapBlueskyPost(post);
    }),
  );

  return [...comments, ...discoveredComments];
}

export function parseMastodonUrl(url: string): { host: string; id: string } | null {
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    const parts = parsed.pathname.split("/").filter(Boolean);

    let id: string | undefined;
    if (parts.length >= 2 && parts[0].startsWith("@")) {
      id = parts[1];
    } else if (parts.length >= 4 && parts[0] === "users" && parts[2] === "statuses") {
      id = parts[3];
    } else if (parts.length >= 3 && parts[0] === "web" && parts[1] === "statuses") {
      id = parts[2];
    } else if (parts.length >= 2 && (parts[0] === "notes" || parts[0] === "notice")) {
      id = parts[1];
    }

    if (!id || !/^[a-zA-Z0-9]+$/.test(id)) return null;
    return { host: parsed.host, id };
  } catch {
    return null;
  }
}

function mapMastodonStatus(status: MastodonStatus): Comment {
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
    const images = status.media_attachments
      .filter((m) => m.type === "image" || ((m.type === "gifv" || m.type === "video") && Boolean(m.preview_url)))
      .map((m) => ({ url: m.preview_url || m.url, alt: m.description }))
      .filter((m) => Boolean(m.url));
    if (images.length > 0) {
      comment.images = images;
    }
  }
  return comment;
}

function buildMastodonTree(
  parentId: string,
  descendantsByParent: Map<string, MastodonStatus[]>,
  visited: Set<string>,
): Comment[] {
  const children = descendantsByParent.get(parentId) ?? [];
  const mapped: Comment[] = [];
  for (const d of children) {
    if (visited.has(d.id)) continue;
    visited.add(d.id);
    const c = mapMastodonStatus(d);
    c.replies = buildMastodonTree(d.id, descendantsByParent, visited);
    mapped.push(c);
  }
  return mapped;
}

async function fetchMastodonThread(
  id: string,
  host: string,
  fetchFn: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<Comment | null> {
  try {
    const init = buildFetchInit(signal);
    const [statusRes, contextRes] = await Promise.all([
      fetchFn(`https://${host}/api/v1/statuses/${encodeURIComponent(id)}`, init),
      fetchFn(`https://${host}/api/v1/statuses/${encodeURIComponent(id)}/context`, init),
    ]);

    if (!statusRes.ok) return null;
    const status = (await statusRes.json()) as MastodonStatus;

    if (!contextRes.ok) return mapMastodonStatus(status);
    const context = (await contextRes.json()) as { descendants?: MastodonStatus[] };

    const rootComment = mapMastodonStatus(status);
    const descendants = context.descendants ?? [];
    const knownIds = new Set<string>([id, ...descendants.map((d) => d.id)]);
    const descendantsByParent = new Map<string, MastodonStatus[]>();

    for (const d of descendants) {
      const parentId = d.in_reply_to_id && knownIds.has(d.in_reply_to_id) ? d.in_reply_to_id : id;
      const list = descendantsByParent.get(parentId) ?? [];
      list.push(d);
      descendantsByParent.set(parentId, list);
    }

    const visited = new Set<string>([id]);
    rootComment.replies = buildMastodonTree(id, descendantsByParent, visited);
    return rootComment;
  } catch (e) {
    console.warn("Error fetching Mastodon thread", e);
    return null;
  }
}

export async function fetchMastodonComments(
  linkedUrl?: string,
  fetchFn: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<Comment[]> {
  if (!linkedUrl) return [];

  const urlData = parseMastodonUrl(linkedUrl);
  if (!urlData) return [];

  const thread = await fetchMastodonThread(urlData.id, urlData.host, fetchFn, signal);
  return thread ? [thread] : [];
}

function parseTimestamp(iso: string): number {
  const ts = Date.parse(iso);
  return Number.isNaN(ts) ? 0 : ts;
}

function sortCommentTree(comments: Comment[]): Comment[] {
  return comments
    .map((comment) =>
      comment.replies && comment.replies.length > 0
        ? { ...comment, replies: sortCommentTree(comment.replies) }
        : comment,
    )
    .toSorted((a, b) => parseTimestamp(a.publishedAt) - parseTimestamp(b.publishedAt));
}

function collectNestedReplyIds(comments: Comment[], nestedIds: Set<string>): void {
  for (const comment of comments) {
    if (comment.replies) {
      for (const reply of comment.replies) {
        nestedIds.add(reply.id);
      }
      collectNestedReplyIds(comment.replies, nestedIds);
    }
  }
}

export async function fetchAllComments(
  canonicalUrl: string,
  locationUrl?: string,
  bskyUrl?: string,
  mastodonUrl?: string,
  fetchFn: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<Comment[]> {
  const [blueskyComments, mastodonComments] = await Promise.all([
    fetchBlueskyComments(canonicalUrl, locationUrl, bskyUrl, fetchFn, signal),
    fetchMastodonComments(mastodonUrl, fetchFn, signal),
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

  const deduped = Array.from(uniqueMap.values());
  const nestedReplyIds = new Set<string>();
  collectNestedReplyIds(deduped, nestedReplyIds);

  const topLevel = deduped.filter((comment) => !nestedReplyIds.has(comment.id));
  return sortCommentTree(topLevel);
}
