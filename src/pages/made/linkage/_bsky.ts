import { createConcurrencyLimiter, isAbortError, throwIfAborted } from "./_concurrency";
import type {
  FetchLike,
  GraphLoadResult,
  InteractionItem,
  NormalizedPost,
  ParsedBskyUrl,
  PostInteractions,
  ProgressCallback,
  ThreadNode,
} from "./_types";
import { buildBlueskyWebUrl } from "./_url";

const API_BASE = "https://api.bsky.app/xrpc";
const MAX_BACK_HOPS = 12;
const DEFAULT_MAX_POSTS = 250;

export interface RawBskyPost {
  uri: string;
  cid?: string;
  indexedAt?: string;
  author?: {
    did?: string;
    handle?: string;
    displayName?: string;
    avatar?: string;
  };
  record?: {
    createdAt?: string;
    text?: string;
    reply?: {
      root?: { uri?: string };
      parent?: { uri?: string };
    };
    embed?: RawBskyEmbed;
  };
  embed?: RawBskyEmbed;
  likeCount?: number;
  repostCount?: number;
  quoteCount?: number;
  replyCount?: number;
}

interface RawBskyEmbed {
  $type?: string;
  record?: {
    uri?: string;
    record?: { uri?: string };
  };
  media?: unknown;
}

export interface RawBskyThreadNode {
  post?: RawBskyPost;
  parent?: RawBskyThreadNode;
  replies?: RawBskyThreadNode[];
}

interface RawBskyLike {
  actor?: { did?: string; handle?: string };
  createdAt?: string;
}

interface RawBskyActor {
  did?: string;
  handle?: string;
}

function formatBskyHttpError(status: number, statusText: string, resource: string): Error {
  if (status === 400 || status === 404) {
    return new Error(`Bluesky ${resource} not found (${status}). Check the URL or whether the post was deleted.`);
  }
  if (status === 429) {
    return new Error("Bluesky API rate limit reached. Please wait a moment and try again.");
  }
  if (status >= 500) {
    return new Error(`Bluesky API is temporarily unavailable (${status} ${statusText}).`);
  }
  return new Error(`Bluesky ${resource} request failed: ${status} ${statusText}`);
}

function isPostAtUri(uri: unknown): uri is string {
  return typeof uri === "string" && uri.startsWith("at://") && uri.includes("/app.bsky.feed.post/");
}

/**
 * Extracts a quoted post AT URI from either `post.record.embed` or `post.embed`,
 * ignoring non-post embeds (feeds, lists, starter packs, blocked/deleted records).
 */
export function extractQuotedPostUri(rawPost: RawBskyPost): string | undefined {
  const candidates = [rawPost.record?.embed, rawPost.embed];
  for (const embed of candidates) {
    if (!embed) continue;
    const directUri = embed.record?.uri;
    if (isPostAtUri(directUri)) {
      return directUri;
    }
    const nestedUri = embed.record?.record?.uri;
    if (isPostAtUri(nestedUri)) {
      return nestedUri;
    }
  }
  return undefined;
}

/**
 * Maps a raw ATProto post view into a normalized post object.
 */
export function normalizeBskyPost(rawPost: RawBskyPost): NormalizedPost {
  const handle = rawPost.author?.handle || rawPost.author?.did || "unknown";
  const createdAt = rawPost.record?.createdAt || rawPost.indexedAt || new Date().toISOString();

  return {
    uri: rawPost.uri,
    id: rawPost.uri,
    webUrl: buildBlueskyWebUrl(handle, rawPost.uri),
    createdAt,
    text: rawPost.record?.text || "",
    author: {
      handle,
      displayName: rawPost.author?.displayName || handle,
      avatar: rawPost.author?.avatar,
    },
    likeCount: rawPost.likeCount ?? 0,
    repostCount: rawPost.repostCount ?? 0,
    quoteCount: rawPost.quoteCount ?? 0,
    replyCount: rawPost.replyCount ?? 0,
    platform: "bluesky",
    quotedUri: extractQuotedPostUri(rawPost),
  };
}

/**
 * Recursively converts a raw Bluesky thread node (excluding parent pointers) into a ThreadNode.
 */
export function normalizeBskyThread(rawThread: RawBskyThreadNode, seen = new Set<string>()): ThreadNode | null {
  if (!rawThread.post?.uri || seen.has(rawThread.post.uri)) {
    return null;
  }
  seen.add(rawThread.post.uri);

  const replies: ThreadNode[] = [];
  for (const rawReply of rawThread.replies ?? []) {
    const normalized = normalizeBskyThread(rawReply, seen);
    if (normalized) {
      replies.push(normalized);
    }
  }

  return {
    post: normalizeBskyPost(rawThread.post),
    replies,
  };
}

const defaultFetch: FetchLike = (input, init) => globalThis.fetch(input, init);

/**
 * HTTP client for public Bluesky AppView XRPC endpoints.
 */
export class BskyClient {
  private readonly fetchFn: FetchLike;

  constructor(fetchFn: FetchLike = defaultFetch) {
    this.fetchFn = (input, init) => fetchFn(input, init);
  }

  async resolveHandle(handle: string, signal?: AbortSignal): Promise<string> {
    throwIfAborted(signal);
    if (handle.startsWith("did:")) {
      return handle;
    }

    const url = new URL(`${API_BASE}/com.atproto.identity.resolveHandle`);
    url.searchParams.set("handle", handle);

    const resp = await this.fetchFn(url.toString(), { signal });
    if (!resp.ok) {
      throw formatBskyHttpError(resp.status, resp.statusText, "handle");
    }

    const data = (await resp.json()) as { did?: string } | null;
    if (!data?.did) {
      throw new Error("Handle resolution returned an empty DID");
    }
    return data.did;
  }

  async getThread(uri: string, signal?: AbortSignal, depth = 10, parentHeight = 100): Promise<RawBskyThreadNode> {
    throwIfAborted(signal);
    const url = new URL(`${API_BASE}/app.bsky.feed.getPostThread`);
    url.searchParams.set("uri", uri);
    url.searchParams.set("depth", String(depth));
    url.searchParams.set("parentHeight", String(parentHeight));

    const resp = await this.fetchFn(url.toString(), { signal });
    if (!resp.ok) {
      throw formatBskyHttpError(resp.status, resp.statusText, "post");
    }

    const data = (await resp.json()) as { thread?: RawBskyThreadNode } | null;
    if (!data?.thread?.post?.uri) {
      throw new Error("Post thread is unavailable, deleted, or requires authentication.");
    }
    return data.thread;
  }

  private async fetchPaginatedActors(
    endpoint: string,
    uri: string,
    totalExpected: number,
    maxCount: number,
    extractItems: (data: Record<string, unknown>) => InteractionItem[],
    signal?: AbortSignal,
  ): Promise<InteractionItem[]> {
    if (totalExpected <= 0) return [];
    const target = Math.min(maxCount, totalExpected);
    const items: InteractionItem[] = [];
    let cursor: string | undefined;

    while (items.length < target) {
      throwIfAborted(signal);
      const url = new URL(`${API_BASE}/${endpoint}`);
      url.searchParams.set("uri", uri);
      url.searchParams.set("limit", "100");
      if (cursor) {
        url.searchParams.set("cursor", cursor);
      }

      const resp = await this.fetchFn(url.toString(), { signal });
      if (!resp.ok) {
        break;
      }

      const data = (await resp.json()) as Record<string, unknown>;
      const batch = extractItems(data);
      if (batch.length === 0) break;

      items.push(...batch);
      cursor = typeof data.cursor === "string" && data.cursor ? data.cursor : undefined;
      if (!cursor) break;
    }

    return items.slice(0, target);
  }

  private async fetchQuotes(uri: string, quoteCount: number, signal?: AbortSignal): Promise<NormalizedPost[]> {
    if (quoteCount <= 0) return [];
    throwIfAborted(signal);

    const url = new URL(`${API_BASE}/app.bsky.feed.getQuotes`);
    url.searchParams.set("uri", uri);
    url.searchParams.set("limit", "50");

    const resp = await this.fetchFn(url.toString(), { signal });
    if (!resp.ok) {
      return [];
    }

    const data = (await resp.json()) as { posts?: RawBskyPost[] } | null;
    return (data?.posts ?? []).filter((p) => Boolean(p?.uri)).map((p) => normalizeBskyPost(p));
  }

  async getInteractions(
    uri: string,
    signal: AbortSignal | undefined,
    likeCount = 0,
    repostCount = 0,
    quoteCount = 1,
    maxCount = 100,
  ): Promise<PostInteractions> {
    const fetchLikes = async (): Promise<InteractionItem[]> => {
      try {
        return await this.fetchPaginatedActors(
          "app.bsky.feed.getLikes",
          uri,
          likeCount,
          maxCount,
          (data) => {
            const rawLikes = Array.isArray(data.likes) ? (data.likes as RawBskyLike[]) : [];
            return rawLikes.map((entry, idx) => ({
              id: entry.actor?.did || entry.actor?.handle || `like-${idx}`,
              createdAt: entry.createdAt ?? null,
            }));
          },
          signal,
        );
      } catch (err) {
        if (isAbortError(err)) throw err;
        return [];
      }
    };

    const fetchReposts = async (): Promise<InteractionItem[]> => {
      try {
        return await this.fetchPaginatedActors(
          "app.bsky.feed.getRepostedBy",
          uri,
          repostCount,
          maxCount,
          (data) => {
            const rawActors = Array.isArray(data.repostedBy) ? (data.repostedBy as RawBskyActor[]) : [];
            return rawActors.map((actor, idx) => ({
              id: actor.did || actor.handle || `repost-${idx}`,
              createdAt: null,
            }));
          },
          signal,
        );
      } catch (err) {
        if (isAbortError(err)) throw err;
        return [];
      }
    };

    const fetchQuotePosts = async (): Promise<NormalizedPost[]> => {
      try {
        return await this.fetchQuotes(uri, quoteCount, signal);
      } catch (err) {
        if (isAbortError(err)) throw err;
        return [];
      }
    };

    const [likes, reposts, quotes] = await Promise.all([fetchLikes(), fetchReposts(), fetchQuotePosts()]);
    return { likes, reposts, quotes };
  }
}

interface BackwardWalkResult {
  rootThread: RawBskyThreadNode;
  extraThreads: ThreadNode[];
  guaranteedQuotes: Map<string, NormalizedPost[]>;
}

function buildAncestorChainThread(startNode: RawBskyThreadNode): {
  highestNode: RawBskyThreadNode;
  chainThread: ThreadNode | null;
} {
  let cursor: RawBskyThreadNode = startNode;
  let childThread = normalizeBskyThread(startNode);
  const visited = new Set<string>();
  if (startNode.post?.uri) {
    visited.add(startNode.post.uri);
  }

  while (cursor.parent?.post?.uri && !visited.has(cursor.parent.post.uri)) {
    visited.add(cursor.parent.post.uri);
    const parentRaw = cursor.parent;
    const parentNormalized: ThreadNode = {
      post: normalizeBskyPost(parentRaw.post!),
      replies: childThread ? [childThread] : [],
    };
    childThread = parentNormalized;
    cursor = parentRaw;
  }

  return { highestNode: cursor, chainThread: childThread };
}

function addGuaranteedQuote(
  guaranteedQuotes: Map<string, NormalizedPost[]>,
  quotedUri: string,
  quotingPost: NormalizedPost,
): void {
  const existing = guaranteedQuotes.get(quotedUri) ?? [];
  if (!existing.some((p) => p.uri === quotingPost.uri)) {
    existing.push(quotingPost);
    guaranteedQuotes.set(quotedUri, existing);
  }
}

async function resolveRootBackward(
  client: BskyClient,
  selectedUri: string,
  signal: AbortSignal | undefined,
  onProgress?: ProgressCallback,
): Promise<BackwardWalkResult> {
  const visitedBack = new Set<string>();
  const extraThreads: ThreadNode[] = [];
  const guaranteedQuotes = new Map<string, NormalizedPost[]>();

  let currentUri = selectedUri;
  let lastFetchedUri: string | null = null;
  let rootThread: RawBskyThreadNode | null = null;

  for (let hop = 0; hop < MAX_BACK_HOPS; hop++) {
    throwIfAborted(signal);
    if (visitedBack.has(currentUri)) break;
    visitedBack.add(currentUri);

    const fetchedThread = await client.getThread(currentUri, signal, 10, 100);
    lastFetchedUri = fetchedThread.post?.uri ?? currentUri;
    const { highestNode, chainThread } = buildAncestorChainThread(fetchedThread);
    if (chainThread) {
      extraThreads.push(chainThread);
    }

    let topNode = highestNode;
    const replyRootUri = topNode.post?.record?.reply?.root?.uri;
    if (replyRootUri && replyRootUri !== topNode.post?.uri && !visitedBack.has(replyRootUri)) {
      visitedBack.add(replyRootUri);
      try {
        onProgress?.("Walking reply chain to root post…");
        topNode = await client.getThread(replyRootUri, signal, 10, 100);
        lastFetchedUri = topNode.post?.uri ?? replyRootUri;
      } catch (err) {
        if (isAbortError(err)) throw err;
      }
    }

    const topPost = topNode.post;
    if (!topPost?.uri) {
      rootThread = fetchedThread;
      break;
    }

    const quotedUri = extractQuotedPostUri(topPost);
    if (quotedUri && !visitedBack.has(quotedUri)) {
      onProgress?.("Following quoted post backwards to root…");
      addGuaranteedQuote(guaranteedQuotes, quotedUri, normalizeBskyPost(topPost));
      currentUri = quotedUri;
      rootThread = topNode;
      continue;
    }

    rootThread = topNode;
    break;
  }

  if (!rootThread) {
    rootThread = await client.getThread(selectedUri, signal, 10, 100);
    lastFetchedUri = rootThread.post?.uri ?? selectedUri;
  }

  // Ancestor nodes from `thread.parent` do not include `.replies`; fetch the root thread directly
  if (rootThread.post?.uri && rootThread.post.uri !== lastFetchedUri) {
    try {
      onProgress?.("Fetching full thread from root post…");
      rootThread = await client.getThread(rootThread.post.uri, signal, 10, 100);
    } catch (err) {
      if (isAbortError(err)) throw err;
    }
  }

  return { rootThread, extraThreads, guaranteedQuotes };
}

function mergeInteractions(existing: PostInteractions | undefined, incoming: PostInteractions): PostInteractions {
  if (!existing) return incoming;
  const seenQuotes = new Set(existing.quotes.map((q) => q.uri));
  const mergedQuotes = [...existing.quotes];
  for (const quote of incoming.quotes) {
    if (!seenQuotes.has(quote.uri)) {
      seenQuotes.add(quote.uri);
      mergedQuotes.push(quote);
    }
  }
  return {
    likes: incoming.likes.length > 0 ? incoming.likes : existing.likes,
    reposts: incoming.reposts.length > 0 ? incoming.reposts : existing.reposts,
    quotes: mergedQuotes,
  };
}

/**
 * Loads a Bluesky interaction graph starting from any post URL, walking backwards
 * through parent replies and quoted posts to locate the root post before crawling
 * all replies, quotes, likes, and reposts forward.
 */
export async function loadBlueskyGraph(
  parsed: ParsedBskyUrl,
  options: {
    signal?: AbortSignal;
    onProgress?: ProgressCallback;
    fetchFn?: FetchLike;
    maxPosts?: number;
  } = {},
): Promise<GraphLoadResult> {
  const { signal, onProgress, fetchFn = defaultFetch, maxPosts = DEFAULT_MAX_POSTS } = options;
  const client = new BskyClient(fetchFn);

  onProgress?.("Resolving Bluesky handle…");
  const did = await client.resolveHandle(parsed.handle, signal);
  const selectedUri = `at://${did}/app.bsky.feed.post/${parsed.postId}`;

  onProgress?.("Finding root post…");
  const { rootThread, extraThreads, guaranteedQuotes } = await resolveRootBackward(
    client,
    selectedUri,
    signal,
    onProgress,
  );

  const rootNormalized = normalizeBskyThread(rootThread);
  if (!rootNormalized) {
    throw new Error("Could not normalize root Bluesky thread");
  }

  const rootUri = rootNormalized.post.uri;
  const allThreads: ThreadNode[] = [rootNormalized, ...extraThreads];
  const interactionMap = new Map<string, PostInteractions>();
  for (const [quotedUri, quotingPosts] of guaranteedQuotes) {
    interactionMap.set(quotedUri, { quotes: quotingPosts, likes: [], reposts: [] });
  }

  const processedUris = new Set<string>();
  const limiter = createConcurrencyLimiter(5);

  const crawlThread = async (threadNode: ThreadNode): Promise<void> => {
    throwIfAborted(signal);
    const post = threadNode.post;
    const uri = post.uri;
    if (!uri || processedUris.has(uri)) return;
    processedUris.add(uri);

    if (processedUris.size % 10 === 1 || processedUris.size <= 3) {
      onProgress?.(`Exploring Bluesky graph (${processedUris.size} posts)…`);
    }

    const hasEngagement = post.likeCount + post.repostCount + post.quoteCount > 0;
    if (processedUris.size < maxPosts && hasEngagement) {
      try {
        const isRoot = uri === rootUri;
        const inter = await limiter(
          () =>
            client.getInteractions(uri, signal, post.likeCount, post.repostCount, post.quoteCount, isRoot ? 1000 : 100),
          signal,
        );
        interactionMap.set(uri, mergeInteractions(interactionMap.get(uri), inter));

        const quotePosts = interactionMap.get(uri)?.quotes ?? [];
        if (quotePosts.length > 0) {
          await Promise.all(
            quotePosts.slice(0, 15).map(async (quotePost) => {
              throwIfAborted(signal);
              if (processedUris.size >= maxPosts || processedUris.has(quotePost.uri)) return;
              try {
                if (quotePost.replyCount > 0) {
                  const rawQuoteThread = await limiter(() => client.getThread(quotePost.uri, signal, 10, 0), signal);
                  const normalizedQuoteThread = normalizeBskyThread(rawQuoteThread);
                  if (normalizedQuoteThread) {
                    allThreads.push(normalizedQuoteThread);
                    await crawlThread(normalizedQuoteThread);
                  }
                } else {
                  const leafThread: ThreadNode = { post: quotePost, replies: [] };
                  allThreads.push(leafThread);
                  await crawlThread(leafThread);
                }
              } catch (err) {
                if (isAbortError(err)) throw err;
              }
            }),
          );
        }
      } catch (err) {
        if (isAbortError(err)) throw err;
      }
    }

    if (threadNode.replies.length > 0) {
      await Promise.all(threadNode.replies.map((reply) => crawlThread(reply)));
    }
  };

  for (const thread of [...allThreads]) {
    await crawlThread(thread);
  }

  return {
    threads: allThreads,
    interactionMap,
    rootUri,
    selectedUri,
    walkedBackwards: rootUri !== selectedUri,
    platform: "bluesky",
  };
}
