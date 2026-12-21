import { createConcurrencyLimiter, fetchWithTimeout, isAbortError, type ConcurrencyLimiter } from "./_concurrency";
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
import { buildBlueskyWebUrl, isSafePublicHttpsUrl } from "./_url";

const API_BASE = "https://api.bsky.app/xrpc";
const MAX_BACK_HOPS = 12;
const DEFAULT_MAX_POSTS = 250;
const MAX_CONCURRENT_REQUESTS = 5;

interface RawBskyPost {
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

interface RawBskyThreadNode {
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

interface BskyRequestContext {
  fetchFn: FetchLike;
  limiter: ConcurrencyLimiter;
  rateLimited: boolean;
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

function normalizeBskyPost(rawPost: RawBskyPost): NormalizedPost {
  const handle = rawPost.author?.handle || rawPost.author?.did || "unknown";
  const createdAt = rawPost.record?.createdAt || rawPost.indexedAt || new Date().toISOString();
  const rawAvatar = rawPost.author?.avatar;

  return {
    uri: rawPost.uri,
    webUrl: buildBlueskyWebUrl(handle, rawPost.uri),
    createdAt,
    text: rawPost.record?.text || "",
    author: {
      handle,
      displayName: rawPost.author?.displayName || handle,
      avatar: isSafePublicHttpsUrl(rawAvatar) ? rawAvatar.trim() : undefined,
    },
    likeCount: rawPost.likeCount ?? 0,
    repostCount: rawPost.repostCount ?? 0,
    quoteCount: rawPost.quoteCount ?? 0,
    replyCount: rawPost.replyCount ?? 0,
    platform: "bluesky",
  };
}

function normalizeBskyThread(rawThread: RawBskyThreadNode, seen = new Set<string>()): ThreadNode | null {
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

async function bskyFetch(ctx: BskyRequestContext, url: URL, signal?: AbortSignal): Promise<Response> {
  return ctx.limiter(() => fetchWithTimeout(ctx.fetchFn, url.toString(), signal), signal);
}

async function resolveHandle(ctx: BskyRequestContext, handle: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  if (handle.startsWith("did:")) {
    return handle;
  }

  const url = new URL(`${API_BASE}/com.atproto.identity.resolveHandle`);
  url.searchParams.set("handle", handle);

  const resp = await bskyFetch(ctx, url, signal);
  if (resp.status === 429) {
    ctx.rateLimited = true;
  }
  if (!resp.ok) {
    throw formatBskyHttpError(resp.status, resp.statusText, "handle");
  }

  const data = (await resp.json()) as { did?: string } | null;
  if (!data?.did) {
    throw new Error("Handle resolution returned an empty DID");
  }
  return data.did;
}

async function getThread(
  ctx: BskyRequestContext,
  uri: string,
  signal?: AbortSignal,
  depth = 10,
  parentHeight = 100,
): Promise<RawBskyThreadNode> {
  signal?.throwIfAborted();
  const url = new URL(`${API_BASE}/app.bsky.feed.getPostThread`);
  url.searchParams.set("uri", uri);
  url.searchParams.set("depth", String(depth));
  url.searchParams.set("parentHeight", String(parentHeight));

  const resp = await bskyFetch(ctx, url, signal);
  if (resp.status === 429) {
    ctx.rateLimited = true;
  }
  if (!resp.ok) {
    throw formatBskyHttpError(resp.status, resp.statusText, "post");
  }

  const data = (await resp.json()) as { thread?: RawBskyThreadNode } | null;
  if (!data?.thread?.post?.uri) {
    throw new Error("Post thread is unavailable, deleted, or requires authentication.");
  }
  return data.thread;
}

async function fetchPaginatedActors(
  ctx: BskyRequestContext,
  endpoint: string,
  uri: string,
  totalExpected: number,
  maxCount: number,
  extractItems: (data: Record<string, unknown>) => InteractionItem[],
  signal?: AbortSignal,
): Promise<InteractionItem[]> {
  if (totalExpected <= 0 || ctx.rateLimited) return [];
  const target = Math.min(maxCount, totalExpected);
  const items: InteractionItem[] = [];
  let cursor: string | undefined;

  while (items.length < target && !ctx.rateLimited) {
    signal?.throwIfAborted();
    const url = new URL(`${API_BASE}/${endpoint}`);
    url.searchParams.set("uri", uri);
    url.searchParams.set("limit", "100");
    if (cursor) {
      url.searchParams.set("cursor", cursor);
    }

    const resp = await bskyFetch(ctx, url, signal);
    if (resp.status === 429) {
      ctx.rateLimited = true;
      break;
    }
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

async function fetchQuotes(
  ctx: BskyRequestContext,
  uri: string,
  quoteCount: number,
  signal?: AbortSignal,
): Promise<NormalizedPost[]> {
  if (quoteCount <= 0 || ctx.rateLimited) return [];
  signal?.throwIfAborted();

  const url = new URL(`${API_BASE}/app.bsky.feed.getQuotes`);
  url.searchParams.set("uri", uri);
  url.searchParams.set("limit", "50");

  const resp = await bskyFetch(ctx, url, signal);
  if (resp.status === 429) {
    ctx.rateLimited = true;
    return [];
  }
  if (!resp.ok) {
    return [];
  }

  const data = (await resp.json()) as { posts?: RawBskyPost[] } | null;
  return (data?.posts ?? []).filter((p) => Boolean(p?.uri)).map((p) => normalizeBskyPost(p));
}

async function getInteractions(
  ctx: BskyRequestContext,
  uri: string,
  signal: AbortSignal | undefined,
  likeCount = 0,
  repostCount = 0,
  quoteCount = 1,
  maxCount = 100,
): Promise<PostInteractions> {
  if (ctx.rateLimited) {
    return { likes: [], reposts: [], quotes: [] };
  }

  const fetchLikes = async (): Promise<InteractionItem[]> => {
    try {
      return await fetchPaginatedActors(
        ctx,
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
      return await fetchPaginatedActors(
        ctx,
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
      return await fetchQuotes(ctx, uri, quoteCount, signal);
    } catch (err) {
      if (isAbortError(err)) throw err;
      return [];
    }
  };

  const [likes, reposts, quotes] = await Promise.all([fetchLikes(), fetchReposts(), fetchQuotePosts()]);
  return { likes, reposts, quotes };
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

async function resolveReplyRootNode(
  ctx: BskyRequestContext,
  highestNode: RawBskyThreadNode,
  visitedBack: Set<string>,
  signal: AbortSignal | undefined,
  onProgress?: ProgressCallback,
): Promise<{ node: RawBskyThreadNode; fetchedUri: string | null }> {
  const replyRootUri = highestNode.post?.record?.reply?.root?.uri;
  if (!replyRootUri || replyRootUri === highestNode.post?.uri || visitedBack.has(replyRootUri)) {
    return { node: highestNode, fetchedUri: null };
  }

  visitedBack.add(replyRootUri);
  try {
    onProgress?.("Walking reply chain to root post…");
    const rootNode = await getThread(ctx, replyRootUri, signal, 10, 100);
    return { node: rootNode, fetchedUri: rootNode.post?.uri ?? replyRootUri };
  } catch (err) {
    if (isAbortError(err)) throw err;
    return { node: highestNode, fetchedUri: null };
  }
}

interface BackwardHopOutcome {
  rootCandidate: RawBskyThreadNode;
  lastFetchedUri: string;
  nextQuotedUri: string | null;
}

async function resolveBackwardHop(
  ctx: BskyRequestContext,
  currentUri: string,
  visitedBack: Set<string>,
  extraThreads: ThreadNode[],
  guaranteedQuotes: Map<string, NormalizedPost[]>,
  signal: AbortSignal | undefined,
  onProgress?: ProgressCallback,
): Promise<BackwardHopOutcome> {
  const fetchedThread = await getThread(ctx, currentUri, signal, 10, 100);
  let lastFetchedUri = fetchedThread.post?.uri ?? currentUri;
  const { highestNode, chainThread } = buildAncestorChainThread(fetchedThread);
  if (chainThread) {
    extraThreads.push(chainThread);
  }

  const replyRoot = await resolveReplyRootNode(ctx, highestNode, visitedBack, signal, onProgress);
  const topNode = replyRoot.node;
  if (replyRoot.fetchedUri) {
    lastFetchedUri = replyRoot.fetchedUri;
  }

  const topPost = topNode.post;
  if (!topPost?.uri) {
    return { rootCandidate: fetchedThread, lastFetchedUri, nextQuotedUri: null };
  }

  const quotedUri = extractQuotedPostUri(topPost);
  if (quotedUri && !visitedBack.has(quotedUri)) {
    onProgress?.("Following quoted post backwards to root…");
    addGuaranteedQuote(guaranteedQuotes, quotedUri, normalizeBskyPost(topPost));
    return { rootCandidate: topNode, lastFetchedUri, nextQuotedUri: quotedUri };
  }

  return { rootCandidate: topNode, lastFetchedUri, nextQuotedUri: null };
}

async function resolveRootBackward(
  ctx: BskyRequestContext,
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
    signal?.throwIfAborted();
    if (visitedBack.has(currentUri)) break;
    visitedBack.add(currentUri);

    const outcome = await resolveBackwardHop(
      ctx,
      currentUri,
      visitedBack,
      extraThreads,
      guaranteedQuotes,
      signal,
      onProgress,
    );
    rootThread = outcome.rootCandidate;
    lastFetchedUri = outcome.lastFetchedUri;
    if (!outcome.nextQuotedUri) break;
    currentUri = outcome.nextQuotedUri;
  }

  if (!rootThread) {
    rootThread = await getThread(ctx, selectedUri, signal, 10, 100);
    lastFetchedUri = rootThread.post?.uri ?? selectedUri;
  }

  // Ancestor nodes from `thread.parent` omit `.replies`; fetch the confirmed root directly without walking parents
  if (rootThread.post?.uri && rootThread.post.uri !== lastFetchedUri) {
    try {
      onProgress?.("Fetching full thread from root post…");
      rootThread = await getThread(ctx, rootThread.post.uri, signal, 10, 0);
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

function pruneThreadToUris(thread: ThreadNode, allowedUris: Set<string>): ThreadNode | null {
  if (!allowedUris.has(thread.post.uri)) {
    return null;
  }
  const replies: ThreadNode[] = [];
  for (const reply of thread.replies) {
    const pruned = pruneThreadToUris(reply, allowedUris);
    if (pruned) {
      replies.push(pruned);
    }
  }
  return { post: thread.post, replies };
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
  const ctx: BskyRequestContext = {
    fetchFn: (input, init) => fetchFn(input, init),
    limiter: createConcurrencyLimiter(MAX_CONCURRENT_REQUESTS),
    rateLimited: false,
  };

  onProgress?.("Resolving Bluesky handle…");
  const did = await resolveHandle(ctx, parsed.handle, signal);
  const selectedUri = `at://${did}/app.bsky.feed.post/${parsed.postId}`;

  onProgress?.("Finding root post…");
  const { rootThread, extraThreads, guaranteedQuotes } = await resolveRootBackward(
    ctx,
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
  const scheduledQuoteUris = new Set<string>();

  const crawlQuotes = async (quotePosts: NormalizedPost[]): Promise<void> => {
    const toCrawl: NormalizedPost[] = [];
    for (const quotePost of quotePosts.slice(0, 15)) {
      if (processedUris.size + toCrawl.length >= maxPosts) break;
      if (processedUris.has(quotePost.uri) || scheduledQuoteUris.has(quotePost.uri)) continue;
      scheduledQuoteUris.add(quotePost.uri);
      toCrawl.push(quotePost);
    }

    await Promise.all(
      toCrawl.map(async (quotePost) => {
        signal?.throwIfAborted();
        if (processedUris.size >= maxPosts || processedUris.has(quotePost.uri)) return;
        try {
          if (quotePost.replyCount > 0 && !ctx.rateLimited) {
            const rawQuoteThread = await getThread(ctx, quotePost.uri, signal, 10, 0);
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
  };

  const crawlThread = async (threadNode: ThreadNode): Promise<void> => {
    signal?.throwIfAborted();
    const post = threadNode.post;
    const uri = post.uri;
    if (!uri || processedUris.has(uri) || processedUris.size >= maxPosts) return;
    processedUris.add(uri);

    if (processedUris.size % 10 === 1 || processedUris.size <= 3) {
      onProgress?.(`Exploring Bluesky graph (${processedUris.size} posts)…`);
    }

    const hasEngagement = post.likeCount + post.repostCount + post.quoteCount > 0;
    if (processedUris.size < maxPosts && hasEngagement && !ctx.rateLimited) {
      try {
        const isRoot = uri === rootUri;
        const inter = await getInteractions(
          ctx,
          uri,
          signal,
          post.likeCount,
          post.repostCount,
          post.quoteCount,
          isRoot ? 1000 : 100,
        );
        interactionMap.set(uri, mergeInteractions(interactionMap.get(uri), inter));

        const quotePosts = interactionMap.get(uri)?.quotes ?? [];
        if (quotePosts.length > 0 && processedUris.size < maxPosts) {
          await crawlQuotes(quotePosts);
        }
      } catch (err) {
        if (isAbortError(err)) throw err;
      }
    }

    if (threadNode.replies.length > 0 && processedUris.size < maxPosts) {
      await Promise.all(threadNode.replies.map((reply) => crawlThread(reply)));
    }
  };

  for (const thread of [...allThreads]) {
    if (processedUris.size >= maxPosts) break;
    await crawlThread(thread);
  }

  const prunedThreads: ThreadNode[] = [];
  for (const thread of allThreads) {
    const pruned = pruneThreadToUris(thread, processedUris);
    if (pruned) {
      prunedThreads.push(pruned);
    }
  }

  return {
    threads: prunedThreads.length > 0 ? prunedThreads : [rootNormalized],
    interactionMap,
    rootUri,
    selectedUri,
    walkedBackwards: rootUri !== selectedUri,
    platform: "bluesky",
  };
}
