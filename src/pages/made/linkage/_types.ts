export type Platform = "bluesky" | "mastodon";
export type NodeType = "root" | "reply" | "quote";
export type InteractionType = "like" | "repost";
export type EventType = NodeType | InteractionType;

export interface PostAuthor {
  handle: string;
  displayName: string;
  avatar?: string;
}

export interface NormalizedPost {
  uri: string;
  id: string;
  webUrl: string;
  createdAt: string;
  text: string;
  author: PostAuthor;
  likeCount: number;
  repostCount: number;
  quoteCount: number;
  replyCount: number;
  platform: Platform;
  quotedUri?: string;
}

export interface ThreadNode {
  post: NormalizedPost;
  replies: ThreadNode[];
}

export interface InteractionItem {
  id: string;
  createdAt: string | null;
}

export interface PostInteractions {
  quotes: NormalizedPost[];
  likes: InteractionItem[];
  reposts: InteractionItem[];
}

export interface ParsedBskyUrl {
  handle: string;
  postId: string;
}

export interface ParsedMastodonUrl {
  domain: string;
  handle: string | null;
  statusId: string;
}

export type ParsedPostUrl = ({ platform: "bluesky" } & ParsedBskyUrl) | ({ platform: "mastodon" } & ParsedMastodonUrl);

export interface TimelineEvent {
  id: string;
  type: EventType;
  time: number;
  parentId: string | null;
  post?: NormalizedPost;
}

export interface NetworkNode {
  id: string;
  type: NodeType;
  time: number;
  data: NormalizedPost;
  connections: string[];
  metrics: { likes: number; reposts: number };
  isSelected: boolean;
}

export interface NetworkEdge {
  source: string;
  target: string;
  type: NodeType;
}

export interface GraphStats {
  totalPosts: number;
  replies: number;
  quotes: number;
  likes: number;
  reposts: number;
}

export interface GraphLoadResult {
  threads: ThreadNode[];
  interactionMap: Map<string, PostInteractions>;
  rootUri: string;
  selectedUri: string;
  walkedBackwards: boolean;
  platform: Platform;
}

export type ProgressCallback = (message: string) => void;
export type FetchLike = typeof fetch;
