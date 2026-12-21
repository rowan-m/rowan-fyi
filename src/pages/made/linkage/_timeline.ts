import type {
  EventType,
  GraphLoadResult,
  InteractionItem,
  NetworkEdge,
  NetworkNode,
  NodeType,
  NormalizedPost,
  PostInteractions,
  ThreadNode,
  TimelineEvent,
} from "./_types";

export const MAX_TIMELINE_EVENTS = 5000;

const EVENT_PRIORITY = new Map<EventType, number>([
  ["root", 0],
  ["reply", 1],
  ["quote", 1],
  ["like", 2],
  ["repost", 2],
]);

const TWO_HOURS_MS = 2 * 3600 * 1000;
const ONE_DAY_MS = 24 * 3600 * 1000;

/**
 * Parses an ISO/date timestamp string to epoch milliseconds, falling back safely on NaN/empty values.
 */
function safeTimestampMs(iso: string | null | undefined, fallback = Date.now()): number {
  if (!iso) return fallback;
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? fallback : parsed;
}

/**
 * Stores and chronologically orders all post and engagement events for timeline playback.
 */
export class EventTimeline {
  events: TimelineEvent[] = [];
  private eventCounter = 0;

  addEvent(type: EventType, timestamp: string, parentId: string | null = null, idOverride?: string): TimelineEvent {
    const time = safeTimestampMs(timestamp);
    const id = idOverride || `${type}-${time}-${this.eventCounter++}`;
    const event: TimelineEvent = {
      id,
      type,
      time,
      parentId,
    };
    this.events.push(event);
    return event;
  }

  sort(): void {
    this.events.sort((a, b) => {
      if (a.time !== b.time) return a.time - b.time;
      const pA = EVENT_PRIORITY.get(a.type) ?? 99;
      const pB = EVENT_PRIORITY.get(b.type) ?? 99;
      if (pA !== pB) return pA - pB;
      if (a.id < b.id) return -1;
      if (a.id > b.id) return 1;
      return 0;
    });
  }
}

/**
 * Represents the logical graph structure of posts and reply/quote connections.
 */
export class InteractionNetwork {
  nodes = new Map<string, NetworkNode>();
  edges: NetworkEdge[] = [];
  parentByTarget = new Map<string, string>();
  private edgeKeys = new Set<string>();

  addNode(id: string, type: NodeType, time: number, data: NormalizedPost, isSelected = false): NetworkNode {
    const existing = this.nodes.get(id);
    if (existing) {
      if (isSelected) existing.isSelected = true;
      return existing;
    }

    const node: NetworkNode = {
      id,
      type,
      time,
      data,
      metrics: { likes: 0, reposts: 0 },
      isSelected,
    };
    this.nodes.set(id, node);
    return node;
  }

  addEdge(sourceId: string, targetId: string, type: NodeType): boolean {
    const key = `${sourceId}\0${targetId}`;
    if (this.edgeKeys.has(key) || sourceId === targetId) {
      return false;
    }
    this.edgeKeys.add(key);
    this.edges.push({ source: sourceId, target: targetId, type });
    if (!this.parentByTarget.has(targetId)) {
      this.parentByTarget.set(targetId, sourceId);
    }
    return true;
  }
}

/**
 * Deterministically distributes items lacking timestamps across `[startIso, endIso]`.
 */
export function spreadInteractionTimestamps(
  items: InteractionItem[],
  startIso: string,
  endIso: string,
): InteractionItem[] {
  const safeStart = safeTimestampMs(startIso);
  const rawEnd = safeTimestampMs(endIso, Number.NaN);
  const safeEnd = Number.isNaN(rawEnd) || rawEnd <= safeStart ? safeStart + TWO_HOURS_MS : rawEnd;
  const duration = safeEnd - safeStart;
  const count = items.length || 1;

  return items.map((item, idx) => {
    const time = safeStart + (duration * (idx + 0.5)) / count;
    return {
      ...item,
      createdAt: new Date(time).toISOString(),
    };
  });
}

function interpolateSortedTimes(sortedTimes: number[], fraction: number): number {
  const maxIdx = sortedTimes.length - 1;
  const pos = Math.min(maxIdx, Math.max(0, fraction * maxIdx));
  const lo = Math.floor(pos);
  const hi = Math.min(maxIdx, lo + 1);
  const t0 = sortedTimes.at(lo) ?? 0;
  const t1 = sortedTimes.at(hi) ?? t0;
  return t0 + (t1 - t0) * (pos - lo);
}

function findMaxThreadTimestamp(threads: ThreadNode[]): number {
  let maxTime = 0;
  const seen = new Set<string>();

  const walk = (node: ThreadNode) => {
    if (!node.post || seen.has(node.post.uri)) return;
    seen.add(node.post.uri);
    const t = safeTimestampMs(node.post.createdAt, Number.NaN);
    if (!Number.isNaN(t) && t > maxTime) {
      maxTime = t;
    }
    for (const reply of node.replies) {
      walk(reply);
    }
  };

  for (const thread of threads) {
    walk(thread);
  }
  return maxTime;
}

function addEngagementInteractions(
  post: NormalizedPost,
  interactions: PostInteractions,
  threadMaxTime: number,
  timeline: EventTimeline,
  maxEvents: number,
): void {
  const postStart = safeTimestampMs(post.createdAt);
  const fallbackIso = new Date(postStart).toISOString();

  for (const like of interactions.likes) {
    if (timeline.events.length >= maxEvents) return;
    const likeIso = like.createdAt && !Number.isNaN(Date.parse(like.createdAt)) ? like.createdAt : fallbackIso;
    timeline.addEvent("like", likeIso, post.uri, `like-${post.uri}-${like.id}`);
  }

  const reposts = interactions.reposts;
  if (reposts.length > 0 && timeline.events.length < maxEvents) {
    const likeTimes = interactions.likes
      .map((l) => safeTimestampMs(l.createdAt, Number.NaN))
      .filter((t) => !Number.isNaN(t))
      .sort((a, b) => a - b);
    const rawFallbackEnd = likeTimes.at(-1) ?? Math.min(Date.now(), postStart + ONE_DAY_MS);
    const safeEnd = rawFallbackEnd > postStart ? rawFallbackEnd : postStart + TWO_HOURS_MS;

    const missingIndices: number[] = [];
    reposts.forEach((repost, idx) => {
      if (!repost.createdAt || Number.isNaN(Date.parse(repost.createdAt))) {
        missingIndices.push(idx);
      }
    });
    const missingTotal = missingIndices.length || 1;
    let missingCursor = 0;

    for (const repost of reposts) {
      if (timeline.events.length >= maxEvents) return;
      let isoTime = repost.createdAt;
      if (!isoTime || Number.isNaN(Date.parse(isoTime))) {
        const fraction = (missingCursor + 0.5) / missingTotal;
        missingCursor++;
        const time =
          likeTimes.length > 1
            ? interpolateSortedTimes(likeTimes, fraction)
            : postStart + (safeEnd - postStart) * fraction;
        isoTime = new Date(time).toISOString();
      }
      timeline.addEvent("repost", isoTime, post.uri, `repost-${post.uri}-${repost.id}`);
    }
  }

  addSyntheticInteractions(post, interactions, postStart, threadMaxTime, timeline, maxEvents);
}

function addSyntheticInteractions(
  post: NormalizedPost,
  interactions: PostInteractions,
  safeStart: number,
  threadMaxTime: number,
  timeline: EventTimeline,
  maxEvents: number,
): void {
  const remainingBudget = maxEvents - timeline.events.length;
  if (remainingBudget <= 0) return;

  const remainingLikes = Math.max(0, (post.likeCount || 0) - interactions.likes.length);
  const remainingReposts = Math.max(0, (post.repostCount || 0) - interactions.reposts.length);
  const totalMissing = remainingLikes + remainingReposts;
  if (totalMissing <= 0) return;

  const spreadEnd = Math.max(threadMaxTime, safeStart + TWO_HOURS_MS);
  const startIso = new Date(safeStart).toISOString();
  const endIso = new Date(spreadEnd).toISOString();

  // Cap synthetic events per post and globally to keep timelines readable without hiding engagement ratio
  const cappedTotal = Math.min(totalMissing, 100, remainingBudget);
  const likeShare = remainingLikes / totalMissing;
  const syntheticLikes = Math.round(cappedTotal * likeShare);
  const syntheticReposts = cappedTotal - syntheticLikes;

  if (syntheticLikes > 0) {
    const spreadLikes = spreadInteractionTimestamps(
      Array.from({ length: syntheticLikes }, (_, i) => ({ id: `syn-like-${post.uri}-${i}`, createdAt: null })),
      startIso,
      endIso,
    );
    for (const item of spreadLikes) {
      timeline.addEvent("like", item.createdAt ?? startIso, post.uri, item.id);
    }
  }

  if (syntheticReposts > 0) {
    const spreadReposts = spreadInteractionTimestamps(
      Array.from({ length: syntheticReposts }, (_, i) => ({ id: `syn-repost-${post.uri}-${i}`, createdAt: null })),
      startIso,
      endIso,
    );
    for (const item of spreadReposts) {
      timeline.addEvent("repost", item.createdAt ?? startIso, post.uri, item.id);
    }
  }
}

/**
 * Converts loaded threads and interaction maps into a sorted EventTimeline
 * and deduplicated InteractionNetwork, enforcing a global event cap while
 * always preserving all structural post/reply/quote events.
 */
export function buildGraphData(
  result: GraphLoadResult,
  maxEvents = MAX_TIMELINE_EVENTS,
): {
  timeline: EventTimeline;
  network: InteractionNetwork;
} {
  const { threads, interactionMap, rootUri, selectedUri } = result;
  if (!threads.length || !threads[0]?.post) {
    throw new Error("No valid thread data to visualize");
  }

  const timeline = new EventTimeline();
  const network = new InteractionNetwork();
  const visitedPosts = new Map<string, NormalizedPost>();
  const threadMaxTime = findMaxThreadTimestamp(threads);

  const registerPost = (post: NormalizedPost, parentUri: string | null) => {
    const alreadyVisited = visitedPosts.has(post.uri);
    const safeTime = safeTimestampMs(post.createdAt);

    let nodeType: NodeType = "quote";
    if (post.uri === rootUri) {
      nodeType = "root";
    } else if (parentUri) {
      nodeType = "reply";
    }
    const existed = network.nodes.has(post.uri);
    network.addNode(post.uri, nodeType, safeTime, post, post.uri === selectedUri);

    if (parentUri) {
      if (network.addEdge(parentUri, post.uri, "reply")) {
        timeline.addEvent("reply", post.createdAt, parentUri, post.uri);
      }
    } else if (!existed && post.uri === rootUri) {
      timeline.addEvent("root", post.createdAt, null, post.uri);
    }

    if (alreadyVisited) {
      return;
    }
    visitedPosts.set(post.uri, post);

    const interactions = interactionMap.get(post.uri);
    if (interactions) {
      for (const quote of interactions.quotes) {
        const qTime = safeTimestampMs(quote.createdAt);
        network.addNode(quote.uri, "quote", qTime, quote, quote.uri === selectedUri);
        if (network.addEdge(post.uri, quote.uri, "quote")) {
          timeline.addEvent("quote", quote.createdAt, post.uri, quote.uri);
        }
      }
    }
  };

  const walkThread = (thread: ThreadNode, parentUri: string | null = null) => {
    if (!thread.post) return;
    registerPost(thread.post, parentUri);
    for (const reply of thread.replies) {
      walkThread(reply, thread.post.uri);
    }
  };

  // Pass 1: register all structural nodes/edges first so topology is never truncated by engagement volume
  for (const thread of threads) {
    walkThread(thread);
  }

  // Pass 2: add real and synthetic engagement events within the global event budget
  for (const post of visitedPosts.values()) {
    if (timeline.events.length >= maxEvents) break;
    const interactions = interactionMap.get(post.uri);
    if (interactions) {
      addEngagementInteractions(post, interactions, threadMaxTime, timeline, maxEvents);
    }
  }

  timeline.sort();
  return { timeline, network };
}
