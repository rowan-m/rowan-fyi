import { createConcurrencyLimiter, isAbortError, throwIfAborted } from "./_concurrency";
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

const MAX_BACK_HOPS = 6;
const MAX_DESCENDANT_INTERACTION_FETCHES = 30;

export interface RawMastodonAccount {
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

export interface RawMastodonContext {
  ancestors: RawMastodonStatus[];
  descendants: RawMastodonStatus[];
}

function formatMastodonHttpError(status: number, statusText: string, domain: string): Error {
  if (status === 404) {
    return new Error(`Post not found on ${domain} (404). It may have been deleted or belong to another instance.`);
  }
  if (status === 401 || status === 403) {
    return new Error(`${domain} restricts public API access for this post (${status}).`);
  }
  if (status >= 500) {
    return new Error(`${domain} returned a server error (${status} ${statusText}).`);
  }
  return new Error(`Failed to load from ${domain}: ${status} ${statusText}`);
}

const BLOCK_TAGS = new Set(["br", "/p", "/div", "/li", "/blockquote", "/h1", "/h2", "/h3", "/h4", "/h5", "/h6"]);

/**
 * Strips HTML tags and normalizes whitespace from Mastodon status content without unsafe regexes.
 */
export function stripHtml(html: string | undefined): string {
  if (!html) return "";
  if (typeof DOMParser !== "undefined") {
    const doc = new DOMParser().parseFromString(html, "text/html");
    return (doc.body.textContent || "").trim();
  }

  let output = "";
  let inTag = false;
  let tagBuffer = "";
  for (let i = 0; i < html.length; i++) {
    const ch = html.charAt(i);
    if (ch === "<") {
      inTag = true;
      tagBuffer = "";
    } else if (ch === ">") {
      inTag = false;
      const trimmed = tagBuffer.trim();
      const isClosing = trimmed.startsWith("/");
      const body = isClosing ? trimmed.slice(1).trimStart() : trimmed;
      const tagName = body.split(/[\s/]+/)[0]?.toLowerCase() ?? "";
      const key = isClosing ? `/${tagName}` : tagName;
      if (BLOCK_TAGS.has(key)) {
        output += " ";
      }
    } else if (inTag) {
      tagBuffer += ch;
    } else {
      output += ch;
    }
  }
  return output.replace(/\s+/g, " ").trim();
}

function getStatusUri(status: RawMastodonStatus, domain: string): string {
  return status.uri || `https://${domain}/@${status.account?.acct || "user"}/${status.id}`;
}

/**
 * Extracts an embedded quoted status from Mastodon 4.5+ status payloads if present.
 */
export function extractMastodonQuotedStatus(status: RawMastodonStatus): RawMastodonStatus | undefined {
  const quoted = status.quote?.quoted_status;
  if (quoted?.id) {
    return quoted;
  }
  return undefined;
}

/**
 * Normalizes a Mastodon status payload into the shared NormalizedPost model.
 */
export function normalizeMastodonStatus(status: RawMastodonStatus, domain: string): NormalizedPost {
  const rawAcct = status.account?.acct;
  const handle = rawAcct?.includes("@") ? rawAcct : `${rawAcct || "user"}@${domain}`;
  const uri = getStatusUri(status, domain);
  const webUrl = status.url || uri;
  const quotedStatus = extractMastodonQuotedStatus(status);

  return {
    uri,
    id: status.id,
    webUrl,
    createdAt: status.created_at,
    text: stripHtml(status.content),
    author: {
      handle,
      displayName: status.account?.display_name || status.account?.username || "Mastodon User",
      avatar: status.account?.avatar,
    },
    likeCount: status.favourites_count ?? 0,
    repostCount: status.reblogs_count ?? 0,
    quoteCount: quotedStatus ? 1 : 0,
    replyCount: status.replies_count ?? 0,
    platform: "mastodon",
    quotedUri: quotedStatus ? getStatusUri(quotedStatus, domain) : undefined,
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
 * Builds a cycle-safe ThreadNode hierarchy rooted at `rootStatus` from a flat list of Mastodon statuses.
 */
export function buildMastodonThreadTree(
  rootStatus: RawMastodonStatus,
  allStatuses: RawMastodonStatus[],
  domain: string,
  excludedIds: Set<string> = new Set(),
): ThreadNode[] {
  const nodesMap = new Map<string, ThreadNode>();
  const rawById = new Map<string, RawMastodonStatus>();

  const rootNode: ThreadNode = { post: normalizeMastodonStatus(rootStatus, domain), replies: [] };
  nodesMap.set(rootStatus.id, rootNode);
  rawById.set(rootStatus.id, rootStatus);

  for (const status of allStatuses) {
    if (status.id === rootStatus.id || excludedIds.has(status.id)) continue;
    if (!nodesMap.has(status.id)) {
      nodesMap.set(status.id, { post: normalizeMastodonStatus(status, domain), replies: [] });
      rawById.set(status.id, status);
    }
  }

  const parentById = new Map<string, string>();
  for (const [id, status] of rawById) {
    if (id === rootStatus.id) continue;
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

  return [rootNode];
}

const defaultFetch: FetchLike = (input, init) => globalThis.fetch(input, init);

/**
 * HTTP client for public Mastodon v1 status & context endpoints.
 */
export class MastodonClient {
  private readonly fetchFn: FetchLike;

  constructor(fetchFn: FetchLike = defaultFetch) {
    this.fetchFn = (input, init) => fetchFn(input, init);
  }

  async getStatus(domain: string, statusId: string, signal?: AbortSignal): Promise<RawMastodonStatus> {
    throwIfAborted(signal);
    const url = `https://${domain}/api/v1/statuses/${encodeURIComponent(statusId)}`;
    let resp: Response;
    try {
      resp = await this.fetchFn(url, { signal });
    } catch (err) {
      if (isAbortError(err)) throw err;
      throw new Error(`Unable to reach ${domain}. Check the domain or instance CORS policy.`, { cause: err });
    }
    if (!resp.ok) {
      throw formatMastodonHttpError(resp.status, resp.statusText, domain);
    }
    return (await resp.json()) as RawMastodonStatus;
  }

  async getContext(domain: string, statusId: string, signal?: AbortSignal): Promise<RawMastodonContext> {
    throwIfAborted(signal);
    const url = `https://${domain}/api/v1/statuses/${encodeURIComponent(statusId)}/context`;
    const resp = await this.fetchFn(url, { signal });
    if (!resp.ok) {
      throw formatMastodonHttpError(resp.status, resp.statusText, domain);
    }
    const data = (await resp.json()) as Partial<RawMastodonContext> | null;
    return {
      ancestors: Array.isArray(data?.ancestors) ? data.ancestors : [],
      descendants: Array.isArray(data?.descendants) ? data.descendants : [],
    };
  }

  async getInteractions(
    domain: string,
    statusId: string,
    signal?: AbortSignal,
  ): Promise<{ favourites: RawMastodonAccount[]; reblogs: RawMastodonAccount[] }> {
    const fetchEndpoint = async (endpoint: "favourited_by" | "reblogged_by"): Promise<RawMastodonAccount[]> => {
      throwIfAborted(signal);
      try {
        const url = `https://${domain}/api/v1/statuses/${encodeURIComponent(statusId)}/${endpoint}?limit=80`;
        const resp = await this.fetchFn(url, { signal });
        if (!resp.ok) return [];
        const data = await resp.json();
        return Array.isArray(data) ? (data as RawMastodonAccount[]) : [];
      } catch (err) {
        if (isAbortError(err)) throw err;
        return [];
      }
    };

    const [favourites, reblogs] = await Promise.all([fetchEndpoint("favourited_by"), fetchEndpoint("reblogged_by")]);

    return { favourites, reblogs };
  }
}

function mergeStatuses(target: Map<string, RawMastodonStatus>, statuses: RawMastodonStatus[]): void {
  for (const status of statuses) {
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
  client: MastodonClient,
  domain: string,
  parentId: string,
  statusesById: Map<string, RawMastodonStatus>,
  signal: AbortSignal | undefined,
  onProgress?: ProgressCallback,
): Promise<RawMastodonStatus | null> {
  try {
    onProgress?.("Walking reply chain to root post…");
    const parentStatus = statusesById.get(parentId) ?? (await client.getStatus(domain, parentId, signal));
    statusesById.set(parentStatus.id, parentStatus);
    const parentContext = await client.getContext(domain, parentStatus.id, signal);
    mergeStatuses(statusesById, parentContext.ancestors);
    mergeStatuses(statusesById, parentContext.descendants);
    return parentContext.ancestors.length > 0
      ? findTopmostAncestor(parentContext.ancestors[0], statusesById)
      : findTopmostAncestor(parentStatus, statusesById);
  } catch (err) {
    if (isAbortError(err)) throw err;
    return null;
  }
}

async function walkMastodonBackward(
  client: MastodonClient,
  domain: string,
  selectedStatus: RawMastodonStatus,
  statusesById: Map<string, RawMastodonStatus>,
  quoteLinks: Map<string, RawMastodonStatus[]>,
  quotedIds: Set<string>,
  signal: AbortSignal | undefined,
  onProgress?: ProgressCallback,
): Promise<RawMastodonStatus> {
  onProgress?.("Finding root post…");
  const initialContext = await client.getContext(domain, selectedStatus.id, signal);
  mergeStatuses(statusesById, initialContext.ancestors);
  mergeStatuses(statusesById, initialContext.descendants);

  let rootStatus =
    initialContext.ancestors.length > 0
      ? findTopmostAncestor(initialContext.ancestors[0], statusesById)
      : findTopmostAncestor(selectedStatus, statusesById);

  const visitedBack = new Set<string>([rootStatus.id]);
  for (let hop = 0; hop < MAX_BACK_HOPS; hop++) {
    throwIfAborted(signal);
    const parentId = rootStatus.in_reply_to_id;
    if (parentId && !visitedBack.has(parentId)) {
      visitedBack.add(parentId);
      const nextRoot = await fetchParentRoot(client, domain, parentId, statusesById, signal, onProgress);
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
      quotedIds.add(rootStatus.id);
      statusesById.set(quotedStatus.id, quotedStatus);
      rootStatus = quotedStatus;
      continue;
    }

    break;
  }

  if (rootStatus.id !== selectedStatus.id) {
    onProgress?.("Fetching full thread from root post…");
    try {
      const rootContext = await client.getContext(domain, rootStatus.id, signal);
      mergeStatuses(statusesById, rootContext.ancestors);
      mergeStatuses(statusesById, rootContext.descendants);
    } catch (err) {
      if (isAbortError(err)) throw err;
    }
  }

  return rootStatus;
}

async function fetchMastodonInteractions(
  client: MastodonClient,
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

  const interactionTargets = [rootStatus, ...engagingDescendants];
  const limiter = createConcurrencyLimiter(4);
  let completed = 0;

  await Promise.all(
    interactionTargets.map((status) =>
      limiter(async () => {
        throwIfAborted(signal);
        const statusUri = getStatusUri(status, domain);
        const { favourites, reblogs } = await client.getInteractions(domain, status.id, signal);
        completed++;
        if (completed === 1 || completed % 5 === 0) {
          onProgress?.(`Fetching Mastodon interactions (${completed}/${interactionTargets.length})…`);
        }

        const fallbackMs = (Date.parse(status.created_at) || Date.now()) + 2 * 3600 * 1000;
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
      }, signal),
    ),
  );

  for (const [parentId, quotingStatuses] of quoteLinks) {
    const parentStatus = statusesById.get(parentId);
    if (!parentStatus) continue;
    const parentUri = getStatusUri(parentStatus, domain);
    if (!interactionMap.has(parentUri)) {
      interactionMap.set(parentUri, {
        quotes: quotingStatuses.map((q) => normalizeMastodonStatus(q, domain)),
        likes: [],
        reposts: [],
      });
    }
  }

  return interactionMap;
}

/**
 * Loads a Mastodon interaction graph starting from any status URL, walking backwards
 * through `ancestors` / `in_reply_to_id` (and quote links where supported) to find
 * the root post, then loading the full forward tree and interactions.
 */
export async function loadMastodonGraph(
  parsed: ParsedMastodonUrl,
  options: {
    signal?: AbortSignal;
    onProgress?: ProgressCallback;
    fetchFn?: FetchLike;
  } = {},
): Promise<GraphLoadResult> {
  const { signal, onProgress, fetchFn = defaultFetch } = options;
  const { domain, statusId } = parsed;
  const client = new MastodonClient(fetchFn);

  onProgress?.(`Fetching post from ${domain}…`);
  const selectedStatus = await client.getStatus(domain, statusId, signal);
  const statusesById = new Map<string, RawMastodonStatus>([[selectedStatus.id, selectedStatus]]);
  const quoteLinks = new Map<string, RawMastodonStatus[]>();
  const quotedIds = new Set<string>();

  const rootStatus = await walkMastodonBackward(
    client,
    domain,
    selectedStatus,
    statusesById,
    quoteLinks,
    quotedIds,
    signal,
    onProgress,
  );

  const allStatuses = Array.from(statusesById.values());
  const interactionMap = await fetchMastodonInteractions(
    client,
    domain,
    rootStatus,
    allStatuses,
    statusesById,
    quoteLinks,
    signal,
    onProgress,
  );

  const threads = buildMastodonThreadTree(rootStatus, allStatuses, domain, quotedIds);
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
