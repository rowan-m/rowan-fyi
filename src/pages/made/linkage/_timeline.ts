import type {
  EventType,
  GraphLoadResult,
  GraphStats,
  InteractionItem,
  NetworkEdge,
  NetworkNode,
  NodeType,
  NormalizedPost,
  PostInteractions,
  ThreadNode,
  TimelineEvent,
} from "./_types";

const EVENT_PRIORITY = new Map<EventType, number>([
  ["root", 0],
  ["reply", 1],
  ["quote", 1],
  ["like", 2],
  ["repost", 2],
]);

/**
 * Stores and chronologically orders all post and engagement events for timeline playback.
 */
export class EventTimeline {
  events: TimelineEvent[] = [];
  startTime = Infinity;
  endTime = -Infinity;
  private eventCounter = 0;

  setStart(timestamp: string): void {
    const parsed = new Date(timestamp).getTime();
    if (!Number.isNaN(parsed)) {
      this.startTime = parsed;
    }
  }

  addEvent(
    type: EventType,
    timestamp: string,
    parentId: string | null = null,
    idOverride?: string,
    post?: NormalizedPost,
  ): TimelineEvent {
    let time = new Date(timestamp).getTime();
    if (Number.isNaN(time)) {
      time = Date.now();
    }

    this.startTime = Math.min(this.startTime, time);
    this.endTime = Math.max(this.endTime, time);

    const id = idOverride || `${type}-${time}-${this.eventCounter++}`;
    const event: TimelineEvent = {
      id,
      type,
      time,
      parentId,
      post,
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

  get duration(): number {
    if (!Number.isFinite(this.startTime) || !Number.isFinite(this.endTime)) {
      return 0;
    }
    return this.endTime - this.startTime;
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
      connections: [],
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
    const sourceNode = this.nodes.get(sourceId);
    if (sourceNode) {
      sourceNode.connections.push(targetId);
    }
    return true;
  }
}

/**
 * Evenly distributes items lacking timestamps across `[startIso, endIso]`.
 */
export function spreadInteractionTimestamps(
  items: InteractionItem[],
  startIso: string,
  endIso: string,
): InteractionItem[] {
  const start = new Date(startIso).getTime();
  const rawEnd = new Date(endIso).getTime();
  const safeStart = Number.isNaN(start) ? Date.now() : start;
  const safeEnd = Number.isNaN(rawEnd) || rawEnd <= safeStart ? safeStart + 2 * 3600 * 1000 : rawEnd;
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

function findMaxThreadTimestamp(threads: ThreadNode[]): number {
  let maxTime = 0;
  const seen = new Set<string>();

  const walk = (node: ThreadNode) => {
    if (!node.post || seen.has(node.post.uri)) return;
    seen.add(node.post.uri);
    const t = new Date(node.post.createdAt).getTime();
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

function addPostInteractionsToTimeline(
  post: NormalizedPost,
  interactions: PostInteractions,
  threadMaxTime: number,
  timeline: EventTimeline,
  network: InteractionNetwork,
  selectedUri: string,
  stats: GraphStats,
): void {
  for (const quote of interactions.quotes) {
    const qTime = new Date(quote.createdAt).getTime();
    const isNewQuote = !network.nodes.has(quote.uri);
    network.addNode(quote.uri, "quote", Number.isNaN(qTime) ? Date.now() : qTime, quote, quote.uri === selectedUri);
    if (network.addEdge(post.uri, quote.uri, "quote")) {
      timeline.addEvent("quote", quote.createdAt, post.uri, quote.uri, quote);
      if (isNewQuote) {
        stats.quotes++;
      }
    }
  }

  for (const like of interactions.likes) {
    timeline.addEvent("like", like.createdAt || post.createdAt, post.uri, `like-${post.uri}-${like.id}`);
    stats.likes++;
  }

  const reposts = interactions.reposts;
  if (reposts.length > 0) {
    const start = new Date(post.createdAt).getTime();
    const likeTimes = interactions.likes
      .map((l) => (l.createdAt ? new Date(l.createdAt).getTime() : NaN))
      .filter((t) => !Number.isNaN(t))
      .sort((a, b) => a - b);
    const fallbackEnd = likeTimes.at(-1) ?? Math.min(Date.now(), start + 24 * 3600 * 1000);

    reposts.forEach((repost, idx) => {
      let isoTime = repost.createdAt;
      if (!isoTime || Number.isNaN(new Date(isoTime).getTime())) {
        let time: number;
        if (likeTimes.length > 1) {
          const s = Math.floor(Math.random() * (likeTimes.length - 1));
          const t0 = likeTimes.at(s) ?? start;
          const t1 = likeTimes.at(s + 1) ?? fallbackEnd;
          time = t0 + Math.random() * (t1 - t0);
        } else {
          time = start + (fallbackEnd - start) * ((idx + 0.5) / reposts.length);
        }
        isoTime = new Date(time).toISOString();
      }
      timeline.addEvent("repost", isoTime, post.uri, `repost-${post.uri}-${repost.id}`);
      stats.reposts++;
    });
  }

  addSyntheticInteractions(post, interactions, threadMaxTime, timeline, stats);
}

function addSyntheticInteractions(
  post: NormalizedPost,
  interactions: PostInteractions,
  threadMaxTime: number,
  timeline: EventTimeline,
  stats: GraphStats,
): void {
  const knownLikes = interactions.likes.length;
  const knownReposts = interactions.reposts.length;
  const remainingLikes = Math.max(0, (post.likeCount || 0) - knownLikes);
  const remainingReposts = Math.max(0, (post.repostCount || 0) - knownReposts);
  const totalMissing = remainingLikes + remainingReposts;
  if (totalMissing <= 0) return;

  const start = new Date(post.createdAt).getTime();
  const safeStart = Number.isNaN(start) ? Date.now() : start;
  const spreadEnd = Math.max(threadMaxTime, safeStart + 2 * 3600 * 1000);
  const duration = spreadEnd - safeStart;

  // Cap synthetic events per post to keep timelines readable without hiding engagement ratio
  const cappedTotal = Math.min(totalMissing, 100);
  const likeShare = remainingLikes / totalMissing;
  const syntheticLikes = Math.round(cappedTotal * likeShare);
  const syntheticReposts = cappedTotal - syntheticLikes;

  for (let i = 0; i < syntheticLikes; i++) {
    const time = safeStart + Math.random() * duration;
    timeline.addEvent("like", new Date(time).toISOString(), post.uri, `syn-like-${post.uri}-${i}`);
    stats.likes++;
  }
  for (let i = 0; i < syntheticReposts; i++) {
    const time = safeStart + Math.random() * duration;
    timeline.addEvent("repost", new Date(time).toISOString(), post.uri, `syn-repost-${post.uri}-${i}`);
    stats.reposts++;
  }
}

/**
 * Converts loaded threads and interaction maps into a sorted EventTimeline,
 * deduplicated InteractionNetwork, and aggregate GraphStats.
 */
export function buildGraphData(result: GraphLoadResult): {
  timeline: EventTimeline;
  network: InteractionNetwork;
  stats: GraphStats;
} {
  const { threads, interactionMap, rootUri, selectedUri } = result;
  if (!threads.length || !threads[0]?.post) {
    throw new Error("No valid thread data to visualize");
  }

  const timeline = new EventTimeline();
  const network = new InteractionNetwork();
  const stats: GraphStats = { totalPosts: 0, replies: 0, quotes: 0, likes: 0, reposts: 0 };
  const visitedPosts = new Set<string>();

  timeline.setStart(threads[0].post.createdAt);
  const threadMaxTime = findMaxThreadTimestamp(threads);

  const processPost = (post: NormalizedPost, parentUri: string | null) => {
    const alreadyProcessed = visitedPosts.has(post.uri);
    const postTime = new Date(post.createdAt).getTime();
    const safeTime = Number.isNaN(postTime) ? Date.now() : postTime;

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
        timeline.addEvent("reply", post.createdAt, parentUri, post.uri, post);
        stats.replies++;
      }
    } else if (!existed && post.uri === rootUri) {
      timeline.addEvent("root", post.createdAt, null, post.uri, post);
    }

    if (alreadyProcessed) {
      return;
    }
    visitedPosts.add(post.uri);
    stats.totalPosts = network.nodes.size;

    const interactions = interactionMap.get(post.uri);
    if (interactions) {
      addPostInteractionsToTimeline(post, interactions, threadMaxTime, timeline, network, selectedUri, stats);
    }
    stats.totalPosts = network.nodes.size;
  };

  const walkThread = (thread: ThreadNode, parentUri: string | null = null) => {
    if (!thread.post) return;
    processPost(thread.post, parentUri);
    for (const reply of thread.replies) {
      walkThread(reply, thread.post.uri);
    }
  };

  for (const thread of threads) {
    walkThread(thread);
  }

  timeline.sort();
  return { timeline, network, stats };
}
