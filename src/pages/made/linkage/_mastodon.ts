import { createConcurrencyLimiter, fetchWithTimeout, isAbortError, type ConcurrencyLimiter } from "./_concurrency";
import { spreadInteractionTimestamps } from "./_timeline";
import type {
  FetchLike,
  GraphLoadResult,
  NormalizedPost,
  ParsedMastodonUrl,
  PostInteractions,
  ProgressCallback,
  ThreadNode,
} from "./_types";
import { isSafePublicHttpsUrl } from "./_url";

const MAX_BACK_HOPS = 6;
const DEFAULT_MAX_POSTS = 250;
const MAX_DESCENDANT_INTERACTION_FETCHES = 30;
const MAX_CONCURRENT_REQUESTS = 4;

interface RawMastodonAccount {
  id: string;
  acct?: string;
  username?: string;
  display_name?: string;
  avatar?: string;
}

export interface RawMastodonStatus {
  id: string;
  uri?: string;
  url?: string;
  created_at: string;
  content?: string;
  in_reply_to_id?: string | null;
  account?: RawMastodonAccount;
  favourites_count?: number;
  reblogs_count?: number;
  replies_count?: number;
  quote?: {
    quoted_status?: RawMastodonStatus;
  } | null;
}

interface RawMastodonContext {
  ancestors: RawMastodonStatus[];
  descendants: RawMastodonStatus[];
}

interface MastodonRequestContext {
  fetchFn: FetchLike;
  limiter: ConcurrencyLimiter;
  rateLimited: boolean;
}

function formatMastodonHttpError(status: number, statusText: string, domain: string): Error {
  if (status === 404) {
    return new Error(`Post not found on ${domain} (404). It may have been deleted or belong to another instance.`);
  }
  if (status === 401 || status === 403) {
    return new Error(`${domain} restricts public API access for this post (${status}).`);
  }
  if (status === 429) {
    return new Error(`${domain} rate limit reached (429). Please wait a moment and try again.`);
  }
  if (status >= 500) {
    return new Error(`${domain} returned a server error (${status} ${statusText}).`);
  }
  return new Error(`Failed to load from ${domain}: ${status} ${statusText}`);
}

const BLOCK_BREAK_SELECTOR = "p, div, li, blockquote, h1, h2, h3, h4, h5, h6";
const CLOSING_BLOCK_TAGS = new Set(["/p", "/div", "/li", "/blockquote", "/h1", "/h2", "/h3", "/h4", "/h5", "/h6"]);
const NAMED_HTML_ENTITIES = new Map<string, string>([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", " "],
]);

function normalizeExtractedText(text: string): string {
  return text
    .replaceAll("\r\n", "\n")
    .replaceAll("\r", "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, token: string) => {
    const lower = token.toLowerCase();
    if (lower.startsWith("#x")) {
      const cp = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
    }
    if (lower.startsWith("#")) {
      const cp = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
    }
    return NAMED_HTML_ENTITIES.get(lower) ?? match;
  });
}

function stripHtmlWithDomParser(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const body = doc.body;
  if (!body) return "";

  for (const el of body.querySelectorAll("script, style")) {
    el.remove();
  }
  for (const br of body.querySelectorAll("br")) {
    br.replaceWith("\n");
  }
  for (const block of body.querySelectorAll(BLOCK_BREAK_SELECTOR)) {
    block.append("\n\n");
  }

  return normalizeExtractedText(body.textContent || "");
}

function parseTagKey(tagBuffer: string): { isClosing: boolean; tagName: string; key: string } {
  const trimmed = tagBuffer.trim();
  const isClosing = trimmed.startsWith("/");
  const body = isClosing ? trimmed.slice(1).trimStart() : trimmed;
  const tagName = body.split(/[\s/]+/)[0]?.toLowerCase() ?? "";
  return { isClosing, tagName, key: isClosing ? `/${tagName}` : tagName };
}

interface HtmlStripState {
  output: string;
  hiddenContainer: "script" | "style" | null;
}

function handleTagToken(tagBuffer: string, state: HtmlStripState): void {
  const { isClosing, tagName, key } = parseTagKey(tagBuffer);
  if (state.hiddenContainer) {
    if (isClosing && tagName === state.hiddenContainer) {
      state.hiddenContainer = null;
    }
    return;
  }
  if (!isClosing && (tagName === "script" || tagName === "style")) {
    state.hiddenContainer = tagName;
  } else if (key === "br") {
    state.output += "\n";
  } else if (CLOSING_BLOCK_TAGS.has(key)) {
    state.output += "\n\n";
  }
}

function stripHtmlFallback(html: string): string {
  const state: HtmlStripState = { output: "", hiddenContainer: null };
  let inTag = false;
  let quote: '"' | "'" | null = null;
  let tagBuffer = "";

  for (let i = 0; i < html.length; i++) {
    const ch = html.charAt(i);
    if (!inTag) {
      if (ch === "<") {
        inTag = true;
        quote = null;
        tagBuffer = "";
      } else if (!state.hiddenContainer) {
        state.output += ch;
      }
      continue;
    }

    if (quote) {
      if (ch === quote) quote = null;
      tagBuffer += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      tagBuffer += ch;
    } else if (ch === ">") {
      inTag = false;
      handleTagToken(tagBuffer, state);
    } else {
      tagBuffer += ch;
    }
  }

  return normalizeExtractedText(decodeHtmlEntities(state.output));
}

/**
 * Strips HTML tags from Mastodon status content while preserving `<br>` line breaks
 * and `\n\n` paragraph/block boundaries, removing `<script>`/`<style>` content safely.
 */
export function stripHtml(html: string | undefined): string {
  if (!html) return "";
  if (typeof DOMParser !== "undefined") {
    return stripHtmlWithDomParser(html);
  }
  return stripHtmlFallback(html);
}

function getStatusUri(status: RawMastodonStatus, domain: string): string {
  return status.uri || `https://${domain}/@${status.account?.acct || "user"}/${status.id}`;
}

function extractMastodonQuotedStatus(status: RawMastodonStatus): RawMastodonStatus | undefined {
  const quoted = status.quote?.quoted_status;
  if (quoted?.id) {
    return quoted;
  }
  return undefined;
}

function normalizeMastodonStatus(status: RawMastodonStatus, domain: string): NormalizedPost {
  const rawAcct = status.account?.acct;
  const handle = rawAcct?.includes("@") ? rawAcct : `${rawAcct || "user"}@${domain}`;
  const uri = getStatusUri(status, domain);
  const webUrl = status.url || uri;
  const quotedStatus = extractMastodonQuotedStatus(status);
  const rawAvatar = status.account?.avatar;

  return {
    uri,
    webUrl,
    createdAt: status.created_at,
    text: stripHtml(status.content),
    author: {
      handle,
      displayName: status.account?.display_name || status.account?.username || "Mastodon User",
      avatar: isSafePublicHttpsUrl(rawAvatar) ? rawAvatar.trim() : undefined,
    },
    likeCount: status.favourites_count ?? 0,
    repostCount: status.reblogs_count ?? 0,
    quoteCount: quotedStatus ? 1 : 0,
    replyCount: status.replies_count ?? 0,
    platform: "mastodon",
  };
}

function createsCycle(childId: string, parentId: string, parentById: Map<string, string>): boolean {
  let cursor: string | undefined = parentId;
  const seen = new Set<string>();
  while (cursor) {
    if (cursor === childId) return true;
    if (seen.has(cursor)) return true;
    seen.add(cursor);
    cursor = parentById.get(cursor);
  }
  return false;
}

/**
 * Builds cycle-safe ThreadNode hierarchies rooted at `rootStatus` (first) plus any quoting
 * root statuses in `quoteRootIds` so replies to a quoting status stay parented under that
 * quote and `buildGraphData()` walks its interactions.
 */
export function buildMastodonThreadTree(
  rootStatus: RawMastodonStatus,
  allStatuses: RawMastodonStatus[],
  domain: string,
  quoteRootIds: Set<string> = new Set(),
): ThreadNode[] {
  const nodesMap = new Map<string, ThreadNode>();
  const rawById = new Map<string, RawMastodonStatus>();

  const rootNode: ThreadNode = { post: normalizeMastodonStatus(rootStatus, domain), replies: [] };
  nodesMap.set(rootStatus.id, rootNode);
  rawById.set(rootStatus.id, rootStatus);

  for (const status of allStatuses) {
    if (status.id === rootStatus.id || nodesMap.has(status.id)) continue;
    nodesMap.set(status.id, { post: normalizeMastodonStatus(status, domain), replies: [] });
    rawById.set(status.id, status);
  }

  const rootIds = new Set<string>([rootStatus.id]);
  const rootNodes: ThreadNode[] = [rootNode];
  for (const quoteId of quoteRootIds) {
    if (quoteId === rootStatus.id) continue;
    const quoteNode = nodesMap.get(quoteId);
    if (quoteNode) {
      rootIds.add(quoteId);
      rootNodes.push(quoteNode);
    }
  }

  const parentById = new Map<string, string>();
  for (const [id, status] of rawById) {
    if (rootIds.has(id)) continue;
    const node = nodesMap.get(id);
    if (!node) continue;

    const parentId = status.in_reply_to_id;
    if (parentId && nodesMap.has(parentId) && parentId !== id && !createsCycle(id, parentId, parentById)) {
      nodesMap.get(parentId)!.replies.push(node);
      parentById.set(id, parentId);
    } else {
      rootNode.replies.push(node);
      parentById.set(id, rootStatus.id);
    }
  }

  return rootNodes;
}

const defaultFetch: FetchLike = (input, init) => globalThis.fetch(input, init);

async function mastodonFetch(ctx: MastodonRequestContext, url: string, signal?: AbortSignal): Promise<Response> {
  return ctx.limiter(() => fetchWithTimeout(ctx.fetchFn, url, signal), signal);
}

async function fetchStatus(
  ctx: MastodonRequestContext,
  domain: string,
  statusId: string,
  signal?: AbortSignal,
): Promise<RawMastodonStatus> {
  signal?.throwIfAborted();
  const url = `https://${domain}/api/v1/statuses/${encodeURIComponent(statusId)}`;
  let resp: Response;
  try {
    resp = await mastodonFetch(ctx, url, signal);
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw new Error(`Unable to reach ${domain}. Check the domain or instance CORS policy.`, { cause: err });
  }
  if (resp.status === 429) {
    ctx.rateLimited = true;
  }
  if (!resp.ok) {
    throw formatMastodonHttpError(resp.status, resp.statusText, domain);
  }
  return (await resp.json()) as RawMastodonStatus;
}

async function fetchContext(
  ctx: MastodonRequestContext,
  domain: string,
  statusId: string,
  signal?: AbortSignal,
): Promise<RawMastodonContext> {
  signal?.throwIfAborted();
  const url = `https://${domain}/api/v1/statuses/${encodeURIComponent(statusId)}/context`;
  const resp = await mastodonFetch(ctx, url, signal);
  if (resp.status === 429) {
    ctx.rateLimited = true;
  }
  if (!resp.ok) {
    throw formatMastodonHttpError(resp.status, resp.statusText, domain);
  }
  const data = (await resp.json()) as Partial<RawMastodonContext> | null;
  return {
    ancestors: Array.isArray(data?.ancestors) ? data.ancestors : [],
    descendants: Array.isArray(data?.descendants) ? data.descendants : [],
  };
}

async function fetchStatusInteractionEndpoint(
  ctx: MastodonRequestContext,
  domain: string,
  statusId: string,
  endpoint: "favourited_by" | "reblogged_by",
  expectedCount: number,
  signal?: AbortSignal,
): Promise<RawMastodonAccount[]> {
  if (expectedCount <= 0 || ctx.rateLimited) return [];
  signal?.throwIfAborted();
  try {
    const url = `https://${domain}/api/v1/statuses/${encodeURIComponent(statusId)}/${endpoint}?limit=80`;
    const resp = await mastodonFetch(ctx, url, signal);
    if (resp.status === 429) {
      ctx.rateLimited = true;
      return [];
    }
    if (!resp.ok) return [];
    const data = await resp.json();
    return Array.isArray(data) ? (data as RawMastodonAccount[]) : [];
  } catch (err) {
    if (isAbortError(err)) throw err;
    return [];
  }
}

function addProtectedStatus(
  target: Map<string, RawMastodonStatus>,
  status: RawMastodonStatus,
  protectedIds: Set<string>,
  maxPosts: number,
): void {
  protectedIds.add(status.id);
  if (target.has(status.id)) return;
  if (target.size >= maxPosts) {
    // Evict an unprotected descendant so the backward chain and root are never dropped
    const keys = Array.from(target.keys());
    for (let i = keys.length - 1; i >= 0; i--) {
      const candidate = keys.at(i);
      if (candidate && !protectedIds.has(candidate)) {
        target.delete(candidate);
        break;
      }
    }
  }
  if (target.size < maxPosts) {
    target.set(status.id, status);
  }
}

function mergeStatuses(target: Map<string, RawMastodonStatus>, statuses: RawMastodonStatus[], maxPosts: number): void {
  for (const status of statuses) {
    if (target.size >= maxPosts) break;
    if (status?.id && !target.has(status.id)) {
      target.set(status.id, status);
    }
  }
}

function findTopmostAncestor(
  startStatus: RawMastodonStatus,
  statusesById: Map<string, RawMastodonStatus>,
): RawMastodonStatus {
  let current = startStatus;
  const seen = new Set<string>([current.id]);

  while (current.in_reply_to_id) {
    const parent = statusesById.get(current.in_reply_to_id);
    if (!parent || seen.has(parent.id)) break;
    seen.add(parent.id);
    current = parent;
  }
  return current;
}

function computeMaxReplyIso(rootStatus: RawMastodonStatus, statuses: RawMastodonStatus[]): string {
  const rootMs = Date.parse(rootStatus.created_at);
  let maxMs = Number.isNaN(rootMs) ? Date.now() : rootMs;

  for (const status of statuses) {
    const t = Date.parse(status.created_at);
    if (!Number.isNaN(t) && t > maxMs) {
      maxMs = t;
    }
  }

  if (maxMs <= (Number.isNaN(rootMs) ? 0 : rootMs)) {
    maxMs = (Number.isNaN(rootMs) ? Date.now() : rootMs) + 2 * 3600 * 1000;
  }
  return new Date(maxMs).toISOString();
}

async function fetchParentRoot(
  ctx: MastodonRequestContext,
  domain: string,
  parentId: string,
  statusesById: Map<string, RawMastodonStatus>,
  protectedIds: Set<string>,
  maxPosts: number,
  signal: AbortSignal | undefined,
  onProgress?: ProgressCallback,
): Promise<RawMastodonStatus | null> {
  try {
    onProgress?.("Walking reply chain to root post…");
    const parentStatus = statusesById.get(parentId) ?? (await fetchStatus(ctx, domain, parentId, signal));
    addProtectedStatus(statusesById, parentStatus, protectedIds, maxPosts);
    const parentContext = await fetchContext(ctx, domain, parentStatus.id, signal);
    for (const ancestor of parentContext.ancestors) {
      addProtectedStatus(statusesById, ancestor, protectedIds, maxPosts);
    }
    mergeStatuses(statusesById, parentContext.descendants, maxPosts);
    return parentContext.ancestors.length > 0
      ? findTopmostAncestor(parentContext.ancestors[0], statusesById)
      : findTopmostAncestor(parentStatus, statusesById);
  } catch (err) {
    if (isAbortError(err)) throw err;
    return null;
  }
}

async function walkMastodonBackward(
  ctx: MastodonRequestContext,
  domain: string,
  selectedStatus: RawMastodonStatus,
  statusesById: Map<string, RawMastodonStatus>,
  protectedIds: Set<string>,
  quoteLinks: Map<string, RawMastodonStatus[]>,
  quoteRootIds: Set<string>,
  maxPosts: number,
  signal: AbortSignal | undefined,
  onProgress?: ProgressCallback,
): Promise<RawMastodonStatus> {
  onProgress?.("Finding root post…");
  const initialContext = await fetchContext(ctx, domain, selectedStatus.id, signal);
  for (const ancestor of initialContext.ancestors) {
    addProtectedStatus(statusesById, ancestor, protectedIds, maxPosts);
  }
  mergeStatuses(statusesById, initialContext.descendants, maxPosts);

  let rootStatus =
    initialContext.ancestors.length > 0
      ? findTopmostAncestor(initialContext.ancestors[0], statusesById)
      : findTopmostAncestor(selectedStatus, statusesById);

  const visitedBack = new Set<string>([rootStatus.id]);
  for (let hop = 0; hop < MAX_BACK_HOPS; hop++) {
    signal?.throwIfAborted();
    const parentId = rootStatus.in_reply_to_id;
    if (parentId && !visitedBack.has(parentId)) {
      visitedBack.add(parentId);
      const nextRoot = await fetchParentRoot(
        ctx,
        domain,
        parentId,
        statusesById,
        protectedIds,
        maxPosts,
        signal,
        onProgress,
      );
      if (nextRoot) {
        rootStatus = nextRoot;
        visitedBack.add(rootStatus.id);
        continue;
      }
    }

    const quotedStatus = extractMastodonQuotedStatus(rootStatus);
    if (quotedStatus && !visitedBack.has(quotedStatus.id)) {
      visitedBack.add(quotedStatus.id);
      const qList = quoteLinks.get(quotedStatus.id) ?? [];
      qList.push(rootStatus);
      quoteLinks.set(quotedStatus.id, qList);
      quoteRootIds.add(rootStatus.id);
      protectedIds.add(rootStatus.id);
      addProtectedStatus(statusesById, quotedStatus, protectedIds, maxPosts);
      rootStatus = quotedStatus;
      continue;
    }

    break;
  }

  if (rootStatus.id !== selectedStatus.id) {
    onProgress?.("Fetching full thread from root post…");
    try {
      const rootContext = await fetchContext(ctx, domain, rootStatus.id, signal);
      for (const ancestor of rootContext.ancestors) {
        addProtectedStatus(statusesById, ancestor, protectedIds, maxPosts);
      }
      mergeStatuses(statusesById, rootContext.descendants, maxPosts);
    } catch (err) {
      if (isAbortError(err)) throw err;
    }
  }

  return rootStatus;
}

async function fetchMastodonInteractions(
  ctx: MastodonRequestContext,
  domain: string,
  rootStatus: RawMastodonStatus,
  allStatuses: RawMastodonStatus[],
  statusesById: Map<string, RawMastodonStatus>,
  quoteLinks: Map<string, RawMastodonStatus[]>,
  signal: AbortSignal | undefined,
  onProgress?: ProgressCallback,
): Promise<Map<string, PostInteractions>> {
  const maxReplyTimeIso = computeMaxReplyIso(rootStatus, allStatuses);
  const interactionMap = new Map<string, PostInteractions>();

  const engagingDescendants = allStatuses
    .filter((s) => s.id !== rootStatus.id && (s.favourites_count || 0) + (s.reblogs_count || 0) > 0)
    .sort(
      (a, b) =>
        (b.favourites_count || 0) + (b.reblogs_count || 0) - ((a.favourites_count || 0) + (a.reblogs_count || 0)),
    )
    .slice(0, MAX_DESCENDANT_INTERACTION_FETCHES);

  const interactionTargets = [rootStatus, ...engagingDescendants].filter(
    (s) => (s.favourites_count || 0) + (s.reblogs_count || 0) > 0,
  );
  let completed = 0;

  await Promise.all(
    interactionTargets.map(async (status) => {
      signal?.throwIfAborted();
      if (ctx.rateLimited) return;
      const statusUri = getStatusUri(status, domain);
      const [favourites, reblogs] = await Promise.all([
        fetchStatusInteractionEndpoint(ctx, domain, status.id, "favourited_by", status.favourites_count ?? 0, signal),
        fetchStatusInteractionEndpoint(ctx, domain, status.id, "reblogged_by", status.reblogs_count ?? 0, signal),
      ]);
      completed++;
      if (completed === 1 || completed % 5 === 0) {
        onProgress?.(`Fetching Mastodon interactions (${completed}/${interactionTargets.length})…`);
      }

      const parsedCreated = Date.parse(status.created_at);
      const fallbackMs = (Number.isNaN(parsedCreated) ? Date.now() : parsedCreated) + 2 * 3600 * 1000;
      const endIso =
        status.id === rootStatus.id
          ? maxReplyTimeIso
          : new Date(Math.max(Date.parse(maxReplyTimeIso), fallbackMs)).toISOString();

      const spreadLikes = spreadInteractionTimestamps(
        favourites.map((acc) => ({ id: acc.id, createdAt: null })),
        status.created_at,
        endIso,
      );
      const spreadReposts = spreadInteractionTimestamps(
        reblogs.map((acc) => ({ id: acc.id, createdAt: null })),
        status.created_at,
        endIso,
      );
      const quotes = (quoteLinks.get(status.id) ?? []).map((q) => normalizeMastodonStatus(q, domain));

      interactionMap.set(statusUri, {
        quotes,
        likes: spreadLikes,
        reposts: spreadReposts,
      });
    }),
  );

  for (const [parentId, quotingStatuses] of quoteLinks) {
    const parentStatus = statusesById.get(parentId);
    if (!parentStatus) continue;
    const parentUri = getStatusUri(parentStatus, domain);
    const normalizedQuotes = quotingStatuses.map((q) => normalizeMastodonStatus(q, domain));
    const existing = interactionMap.get(parentUri);
    if (!existing) {
      interactionMap.set(parentUri, {
        quotes: normalizedQuotes,
        likes: [],
        reposts: [],
      });
    } else if (existing.quotes.length === 0) {
      existing.quotes = normalizedQuotes;
    }
  }

  return interactionMap;
}

/**
 * Loads a Mastodon interaction graph starting from any status URL, walking backwards
 * through `ancestors` / `in_reply_to_id` (and quote links where supported) to find
 * the root post, then loading the full forward tree and interactions up to `maxPosts`.
 */
export async function loadMastodonGraph(
  parsed: ParsedMastodonUrl,
  options: {
    signal?: AbortSignal;
    onProgress?: ProgressCallback;
    fetchFn?: FetchLike;
    maxPosts?: number;
  } = {},
): Promise<GraphLoadResult> {
  const { signal, onProgress, fetchFn = defaultFetch, maxPosts = DEFAULT_MAX_POSTS } = options;
  const { domain, statusId } = parsed;
  const ctx: MastodonRequestContext = {
    fetchFn: (input, init) => fetchFn(input, init),
    limiter: createConcurrencyLimiter(MAX_CONCURRENT_REQUESTS),
    rateLimited: false,
  };

  onProgress?.(`Fetching post from ${domain}…`);
  const selectedStatus = await fetchStatus(ctx, domain, statusId, signal);
  const statusesById = new Map<string, RawMastodonStatus>([[selectedStatus.id, selectedStatus]]);
  const protectedIds = new Set<string>([selectedStatus.id]);
  const quoteLinks = new Map<string, RawMastodonStatus[]>();
  const quoteRootIds = new Set<string>();

  const rootStatus = await walkMastodonBackward(
    ctx,
    domain,
    selectedStatus,
    statusesById,
    protectedIds,
    quoteLinks,
    quoteRootIds,
    maxPosts,
    signal,
    onProgress,
  );

  const allStatuses = Array.from(statusesById.values());
  const interactionMap = await fetchMastodonInteractions(
    ctx,
    domain,
    rootStatus,
    allStatuses,
    statusesById,
    quoteLinks,
    signal,
    onProgress,
  );

  const threads = buildMastodonThreadTree(rootStatus, allStatuses, domain, quoteRootIds);
  const rootUri = getStatusUri(rootStatus, domain);
  const selectedUri = getStatusUri(selectedStatus, domain);

  return {
    threads,
    interactionMap,
    rootUri,
    selectedUri,
    walkedBackwards: rootStatus.id !== selectedStatus.id,
    platform: "mastodon",
  };
}
