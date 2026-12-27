export type ActivityKind = "lastfm" | "bluesky" | "github";

export interface LastFmActivity {
  track: string;
  artist: string;
  album?: string;
  url: string;
  imageUrl?: string;
  nowPlaying: boolean;
  playedAt?: string;
}

export interface BlueskyActivity {
  text: string;
  url: string;
  createdAt: string;
  handle: string;
  imageUrl?: string;
  imageAlt?: string;
  embedTitle?: string;
}

export interface GitHubActivity {
  action: string;
  repo: string;
  summary: string;
  detail?: string;
  url: string;
  createdAt: string;
}

export type ActivityData = LastFmActivity | BlueskyActivity | GitHubActivity;

export interface ActivityDataMap {
  lastfm: LastFmActivity;
  bluesky: BlueskyActivity;
  github: GitHubActivity;
}

export const ACTIVITY_PROFILE_URLS: Readonly<Record<ActivityKind, string>> = {
  lastfm: "https://www.last.fm/user/rowan_m",
  bluesky: "https://bsky.app/profile/rowan.fyi",
  github: "https://github.com/rowan-m",
};

export const ACTIVITY_CACHE_TTL_MS = 15 * 60 * 1000;

const CACHE_KEY_PREFIX = "rowan-fyi-activity-v2:";
const LASTFM_USER = "rowan_m";
const LASTFM_API_KEY = "edcf3d9e6ada6d0b9f565d83c92b6724";
const LASTFM_PLACEHOLDER_HASH = "2a96cbd8b46e442fc41c2b86b821562f";

const BLUESKY_ACTOR = "rowan.fyi";
const BLUESKY_DID = "did:plc:7dtviror2bcs32dnngqsf7ay";
const RKEY_RE = /^[a-zA-Z0-9._-]+$/;

const GITHUB_USER = "rowan-m";
const GITHUB_WEB_BASE = "https://github.com";
const GITHUB_API_BASE = "https://api.github.com";

const FETCH_TIMEOUT_MS = 6000;
const NOISE_GITHUB_EVENTS = new Set(["DeleteEvent", "MemberEvent", "GollumEvent"]);
const PREFERRED_LASTFM_SIZES = ["extralarge", "large", "medium"] as const;

const relativeTimeFormat = new Intl.RelativeTimeFormat("en-GB", {
  style: "narrow",
  numeric: "auto",
});

type UnknownRecord = Record<string, unknown>;
type LowPriorityRequestInit = RequestInit & { priority?: "low" | "high" | "auto" };

function asRecord(value: unknown): UnknownRecord | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as UnknownRecord) : null;
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Validates that a value is a well-formed `https:` URL string.
 */
export function isSafeHttpsUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    return new URL(trimmed).protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Formats an ISO timestamp using `Intl.RelativeTimeFormat` for recent events
 * and a concise en-GB calendar date for entries older than a week.
 */
export function formatRelativeTime(isoDate: string, nowMs = Date.now()): string {
  const parsed = Date.parse(isoDate);
  if (Number.isNaN(parsed)) return "";

  const diffSeconds = Math.floor((nowMs - parsed) / 1000);
  if (diffSeconds < 60) return "just now";

  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) return relativeTimeFormat.format(-diffMinutes, "minute");

  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return relativeTimeFormat.format(-diffHours, "hour");

  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 7) return relativeTimeFormat.format(-diffDays, "day");

  const date = new Date(parsed);
  const sameYear = date.getUTCFullYear() === new Date(nowMs).getUTCFullYear();
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
    timeZone: "UTC",
  }).format(date);
}

function normalizeLastFmImage(images: unknown): string | undefined {
  if (!Array.isArray(images)) return undefined;

  const bySize = new Map<string, string>();
  for (const item of images) {
    const rec = asRecord(item);
    const size = asNonEmptyString(rec?.size);
    const rawUrl = asNonEmptyString(rec?.["#text"]);
    if (!size || !rawUrl || rawUrl.includes(LASTFM_PLACEHOLDER_HASH)) continue;
    const httpsUrl = rawUrl.startsWith("http://") ? `https://${rawUrl.slice("http://".length)}` : rawUrl;
    if (isSafeHttpsUrl(httpsUrl)) {
      bySize.set(size, httpsUrl);
    }
  }

  for (const preferred of PREFERRED_LASTFM_SIZES) {
    const match = bySize.get(preferred);
    if (match) return match;
  }
  return undefined;
}

export function parseLastFmResponse(data: unknown): LastFmActivity | null {
  const recent = asRecord(asRecord(data)?.recenttracks);
  const rawTracks = recent?.track;
  const firstTrack = Array.isArray(rawTracks) ? asRecord(rawTracks[0]) : asRecord(rawTracks);
  if (!firstTrack) return null;

  const track = asNonEmptyString(firstTrack.name);
  const artist = asNonEmptyString(asRecord(firstTrack.artist)?.["#text"]);
  if (!track || !artist) return null;

  const rawAlbum = asNonEmptyString(asRecord(firstTrack.album)?.["#text"]);
  const album = rawAlbum && rawAlbum.toLowerCase() !== track.toLowerCase() ? rawAlbum : undefined;
  const nowPlaying = asRecord(firstTrack["@attr"])?.nowplaying === "true";

  let playedAt: string | undefined;
  if (!nowPlaying) {
    const utsRaw = asNonEmptyString(asRecord(firstTrack.date)?.uts);
    const uts = utsRaw ? Number(utsRaw) : Number.NaN;
    if (Number.isFinite(uts) && uts > 0) {
      playedAt = new Date(uts * 1000).toISOString();
    }
  }

  const url = isSafeHttpsUrl(firstTrack.url) ? firstTrack.url.trim() : ACTIVITY_PROFILE_URLS.lastfm;
  const imageUrl = normalizeLastFmImage(firstTrack.image);

  return {
    track,
    artist,
    ...(album ? { album } : {}),
    url,
    ...(imageUrl ? { imageUrl } : {}),
    nowPlaying,
    ...(playedAt ? { playedAt } : {}),
  };
}

function extractBlueskyEmbed(embed: unknown): { imageUrl?: string; imageAlt?: string; embedTitle?: string } {
  const rec = asRecord(embed);
  if (!rec) return {};
  const type = asNonEmptyString(rec.$type);

  if (type === "app.bsky.embed.images#view" && Array.isArray(rec.images)) {
    const first = asRecord(rec.images[0]);
    const thumb = isSafeHttpsUrl(first?.thumb) ? first.thumb.trim() : undefined;
    const alt = asNonEmptyString(first?.alt);
    return {
      ...(thumb ? { imageUrl: thumb } : {}),
      ...(alt ? { imageAlt: alt } : {}),
    };
  }

  if (type === "app.bsky.embed.recordWithMedia#view") {
    return extractBlueskyEmbed(rec.media);
  }

  if (type === "app.bsky.embed.external#view") {
    const title = asNonEmptyString(asRecord(rec.external)?.title);
    return title ? { embedTitle: title } : {};
  }

  if (type === "app.bsky.embed.record#view") {
    const handle = asNonEmptyString(asRecord(asRecord(rec.record)?.author)?.handle);
    return handle ? { embedTitle: `Quoted @${handle}` } : {};
  }

  return {};
}

function isOriginalAuthorPost(item: UnknownRecord): boolean {
  if (item.reason || item.reply) return false;

  const post = asRecord(item.post);
  const record = asRecord(post?.record);
  const author = asRecord(post?.author);
  if (!post || !record || !author || record.reply) return false;

  const did = asNonEmptyString(author.did);
  const handle = asNonEmptyString(author.handle)?.toLowerCase();
  return did === BLUESKY_DID || handle === BLUESKY_ACTOR;
}

export function parseBlueskyResponse(data: unknown): BlueskyActivity | null {
  const feed = asRecord(data)?.feed;
  if (!Array.isArray(feed)) return null;

  for (const rawItem of feed) {
    const item = asRecord(rawItem);
    if (!item || !isOriginalAuthorPost(item)) continue;

    const post = asRecord(item.post)!;
    const record = asRecord(post.record)!;
    const author = asRecord(post.author)!;

    const rawText = typeof record.text === "string" ? record.text.replaceAll(/\r\n?/g, "\n").trim() : "";
    const embedInfo = extractBlueskyEmbed(post.embed);
    if (!rawText && !embedInfo.imageUrl && !embedInfo.embedTitle) continue;

    const handle = asNonEmptyString(author.handle) ?? BLUESKY_ACTOR;
    const rkey = (asNonEmptyString(post.uri) ?? "").split("/").pop() ?? "";
    const url =
      rkey && RKEY_RE.test(rkey)
        ? `https://bsky.app/profile/${encodeURIComponent(handle)}/post/${encodeURIComponent(rkey)}`
        : ACTIVITY_PROFILE_URLS.bluesky;

    const createdAt = asNonEmptyString(record.createdAt) ?? asNonEmptyString(post.indexedAt);
    if (!createdAt || Number.isNaN(Date.parse(createdAt))) continue;

    return {
      text: rawText || embedInfo.imageAlt || embedInfo.embedTitle || "Shared a post on Bluesky",
      url,
      createdAt,
      handle,
      ...embedInfo,
    };
  }

  return null;
}

interface RawGitHubEvent {
  id: string;
  type: string;
  repoName: string;
  createdAt: string;
  payload: UnknownRecord;
}

function normalizeGitHubEvents(events: unknown): RawGitHubEvent[] {
  if (!Array.isArray(events)) return [];

  const normalized: RawGitHubEvent[] = [];
  for (const item of events) {
    const rec = asRecord(item);
    const id = asNonEmptyString(rec?.id);
    const type = asNonEmptyString(rec?.type);
    const repoName = asNonEmptyString(asRecord(rec?.repo)?.name);
    const createdAt = asNonEmptyString(rec?.created_at);
    const payload = asRecord(rec?.payload);
    if (!id || !type || !repoName || !createdAt || !payload || Number.isNaN(Date.parse(createdAt))) {
      continue;
    }
    normalized.push({ id, type, repoName, createdAt, payload });
  }

  return normalized.toSorted((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export function selectGitHubEvent(events: unknown): RawGitHubEvent | null {
  const sorted = normalizeGitHubEvents(events);
  if (sorted.length === 0) return null;

  const meaningful = sorted.find((ev) => {
    if (NOISE_GITHUB_EVENTS.has(ev.type)) return false;
    if (ev.type === "CreateEvent" && asNonEmptyString(ev.payload.ref_type) === "branch") return false;
    return true;
  });

  return meaningful ?? sorted.find((ev) => !NOISE_GITHUB_EVENTS.has(ev.type)) ?? null;
}

function firstLine(text: string): string {
  return text.replaceAll(/\r\n?/g, "\n").split("\n")[0]?.trim() ?? "";
}

function stripBranchPrefix(ref: string): string {
  return ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
}

function describePullRequestAction(rawAction: string | undefined, merged: boolean): string {
  if (rawAction === "merged" || (rawAction === "closed" && merged)) return "Merged PR";
  if (rawAction === "opened") return "Opened PR";
  if (rawAction === "reopened") return "Reopened PR";
  if (rawAction === "closed") return "Closed PR";
  return "Updated PR";
}

function buildPullRequestActivity(event: RawGitHubEvent, enrichedTitle?: string): GitHubActivity {
  const pr = asRecord(event.payload.pull_request);
  const rawAction = asNonEmptyString(event.payload.action);
  const merged = pr?.merged === true;
  const numVal = typeof event.payload.number === "number" ? event.payload.number : pr?.number;
  const prNum = typeof numVal === "number" && Number.isInteger(numVal) && numVal > 0 ? numVal : undefined;

  const title = enrichedTitle ?? asNonEmptyString(pr?.title);
  const headRef = asNonEmptyString(asRecord(pr?.head)?.ref);
  const baseRef = asNonEmptyString(asRecord(pr?.base)?.ref);
  const fallbackSummary = prNum ? `Pull request #${prNum}` : "Pull request";
  const summary = title ?? (headRef ? headRef.replaceAll(/[-_/]+/g, " ") : fallbackSummary);

  const rawHtmlUrl = asNonEmptyString(pr?.html_url);
  const fallbackUrl = prNum
    ? `${GITHUB_WEB_BASE}/${event.repoName}/pull/${prNum}`
    : `${GITHUB_WEB_BASE}/${event.repoName}`;
  const url = isSafeHttpsUrl(rawHtmlUrl) ? rawHtmlUrl : fallbackUrl;

  const detailParts: string[] = [];
  if (prNum && summary !== fallbackSummary) detailParts.push(`#${prNum}`);
  if (baseRef) detailParts.push(baseRef);

  return {
    action: describePullRequestAction(rawAction, merged),
    repo: event.repoName,
    summary,
    ...(detailParts.length > 0 ? { detail: detailParts.join(" · ") } : {}),
    url,
    createdAt: event.createdAt,
  };
}

function buildPushActivity(event: RawGitHubEvent, enrichedCommitMessage?: string): GitHubActivity {
  const ref = asNonEmptyString(event.payload.ref);
  const branch = ref ? stripBranchPrefix(ref) : undefined;
  const headSha = asNonEmptyString(event.payload.head);

  const commits = Array.isArray(event.payload.commits) ? event.payload.commits : [];
  const lastCommit = commits.length > 0 ? asRecord(commits[commits.length - 1]) : null;
  const commitTitle = firstLine(enrichedCommitMessage ?? asNonEmptyString(lastCommit?.message) ?? "");

  const summary = commitTitle || (branch ? `Pushed updates to ${branch}` : "Pushed new commits");
  const isSha = Boolean(headSha && /^[0-9a-f]{7,40}$/i.test(headSha));
  const url = isSha ? `${GITHUB_WEB_BASE}/${event.repoName}/commit/${headSha}` : `${GITHUB_WEB_BASE}/${event.repoName}`;

  const detailParts: string[] = [];
  if (branch) detailParts.push(branch);
  if (isSha && headSha) detailParts.push(headSha.slice(0, 7));

  return {
    action: "Pushed commit",
    repo: event.repoName,
    summary,
    ...(detailParts.length > 0 ? { detail: detailParts.join(" · ") } : {}),
    url,
    createdAt: event.createdAt,
  };
}

function buildReleaseActivity(event: RawGitHubEvent, repoUrl: string): GitHubActivity {
  const rel = asRecord(event.payload.release);
  const tag = asNonEmptyString(rel?.tag_name);
  const name = asNonEmptyString(rel?.name) ?? tag ?? "New release";
  const url = isSafeHttpsUrl(rel?.html_url) ? rel.html_url.trim() : repoUrl;
  return {
    action: "Published release",
    repo: event.repoName,
    summary: name,
    ...(tag && tag !== name ? { detail: tag } : {}),
    url,
    createdAt: event.createdAt,
  };
}

function buildIssueActivity(event: RawGitHubEvent, repoUrl: string): GitHubActivity {
  const issue = asRecord(event.payload.issue);
  const comment = asRecord(event.payload.comment);
  const num = typeof issue?.number === "number" ? issue.number : undefined;
  const title = asNonEmptyString(issue?.title) ?? (num ? `Issue #${num}` : "Issue update");
  const rawUrl = asNonEmptyString(comment?.html_url) ?? asNonEmptyString(issue?.html_url);

  let action = "Opened issue";
  if (event.type === "IssueCommentEvent") {
    action = "Commented";
  } else if (asNonEmptyString(event.payload.action) === "closed") {
    action = "Closed issue";
  }

  return {
    action,
    repo: event.repoName,
    summary: title,
    ...(num ? { detail: `#${num}` } : {}),
    url: isSafeHttpsUrl(rawUrl) ? rawUrl : repoUrl,
    createdAt: event.createdAt,
  };
}

function buildReviewActivity(event: RawGitHubEvent, repoUrl: string, enrichedTitle?: string): GitHubActivity {
  const pr = asRecord(event.payload.pull_request);
  const review = asRecord(event.payload.review);
  const num = typeof pr?.number === "number" ? pr.number : undefined;
  const fallbackSummary = num ? `Pull request #${num}` : "Pull request review";
  const title = enrichedTitle ?? asNonEmptyString(pr?.title);
  const rawUrl = asNonEmptyString(review?.html_url) ?? asNonEmptyString(pr?.html_url);
  return {
    action: "Reviewed PR",
    repo: event.repoName,
    summary: title ?? fallbackSummary,
    ...(num && title ? { detail: `#${num}` } : {}),
    url: isSafeHttpsUrl(rawUrl) ? rawUrl : repoUrl,
    createdAt: event.createdAt,
  };
}

function buildCreateActivity(event: RawGitHubEvent, repoUrl: string): GitHubActivity {
  const refType = asNonEmptyString(event.payload.ref_type);
  const ref = asNonEmptyString(event.payload.ref);
  const desc = asNonEmptyString(event.payload.description);
  if (refType === "tag" && ref) {
    return {
      action: "Tagged release",
      repo: event.repoName,
      summary: ref,
      url: `${repoUrl}/releases/tag/${encodeURIComponent(ref)}`,
      createdAt: event.createdAt,
    };
  }
  return {
    action: refType === "repository" ? "Created repo" : "Created branch",
    repo: event.repoName,
    summary: desc ?? ref ?? event.repoName,
    url: repoUrl,
    createdAt: event.createdAt,
  };
}

function buildForkActivity(event: RawGitHubEvent, repoUrl: string): GitHubActivity {
  const forkee = asRecord(event.payload.forkee);
  const forkName = asNonEmptyString(forkee?.full_name);
  const url = isSafeHttpsUrl(forkee?.html_url) ? forkee.html_url.trim() : repoUrl;
  return {
    action: "Forked repo",
    repo: event.repoName,
    summary: forkName ? `Forked to ${forkName}` : `Forked ${event.repoName}`,
    url,
    createdAt: event.createdAt,
  };
}

function buildOtherGitHubActivity(event: RawGitHubEvent, enrichedText?: string): GitHubActivity {
  const repoUrl = `${GITHUB_WEB_BASE}/${event.repoName}`;

  if (event.type === "ReleaseEvent") return buildReleaseActivity(event, repoUrl);
  if (event.type === "IssuesEvent" || event.type === "IssueCommentEvent") return buildIssueActivity(event, repoUrl);
  if (event.type === "PullRequestReviewEvent") return buildReviewActivity(event, repoUrl, enrichedText);
  if (event.type === "CreateEvent") return buildCreateActivity(event, repoUrl);
  if (event.type === "ForkEvent") return buildForkActivity(event, repoUrl);

  if (event.type === "WatchEvent") {
    return {
      action: "Starred repo",
      repo: event.repoName,
      summary: `Starred ${event.repoName}`,
      url: repoUrl,
      createdAt: event.createdAt,
    };
  }

  return {
    action: "Recent activity",
    repo: event.repoName,
    summary: `Updated ${event.repoName}`,
    url: repoUrl,
    createdAt: event.createdAt,
  };
}

export function formatGitHubEvent(event: RawGitHubEvent, enrichedText?: string): GitHubActivity {
  if (event.type === "PullRequestEvent") return buildPullRequestActivity(event, enrichedText);
  if (event.type === "PushEvent") return buildPushActivity(event, enrichedText);
  return buildOtherGitHubActivity(event, enrichedText);
}

function combineSignals(callerSignal?: AbortSignal): AbortSignal | undefined {
  const hasTimeout = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function";
  if (!hasTimeout) return callerSignal;
  const timeoutSignal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  if (!callerSignal) return timeoutSignal;
  if (typeof AbortSignal.any === "function") {
    return AbortSignal.any([callerSignal, timeoutSignal]);
  }
  return callerSignal;
}

async function fetchLowPriorityJson(url: string, fetchFn: typeof fetch, signal?: AbortSignal): Promise<unknown> {
  // Omit custom headers so cross-origin GETs stay simple CORS requests without preflight.
  const init: LowPriorityRequestInit = {
    priority: "low",
    signal: combineSignals(signal),
  };
  const response = await fetchFn(url, init);
  if (!response.ok) return null;
  return response.json();
}

async function enrichGitHubEvent(
  event: RawGitHubEvent,
  fetchFn: typeof fetch,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const isPrEvent = event.type === "PullRequestEvent" || event.type === "PullRequestReviewEvent";
  let endpoint: string | null = null;

  if (isPrEvent) {
    const pr = asRecord(event.payload.pull_request);
    if (asNonEmptyString(pr?.title)) return asNonEmptyString(pr?.title);
    const num = typeof event.payload.number === "number" ? event.payload.number : pr?.number;
    if (typeof num === "number" && Number.isInteger(num) && num > 0) {
      endpoint = `${GITHUB_API_BASE}/repos/${event.repoName}/pulls/${num}`;
    }
  } else if (event.type === "PushEvent") {
    const commits = Array.isArray(event.payload.commits) ? event.payload.commits : [];
    if (commits.length > 0) return undefined;
    const head = asNonEmptyString(event.payload.head);
    if (head && /^[0-9a-f]{7,40}$/i.test(head)) {
      endpoint = `${GITHUB_API_BASE}/repos/${event.repoName}/commits/${head}`;
    }
  }

  if (!endpoint) return undefined;

  try {
    const data = await fetchLowPriorityJson(endpoint, fetchFn, signal);
    const rec = asRecord(data);
    const text = isPrEvent ? asNonEmptyString(rec?.title) : asNonEmptyString(asRecord(rec?.commit)?.message);
    return text ? firstLine(text) : undefined;
  } catch {
    return undefined;
  }
}

export async function fetchActivity<K extends ActivityKind>(
  kind: K,
  fetchFn: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<ActivityDataMap[K] | null> {
  if (kind === "lastfm") {
    const url = `https://ws.audioscrobbler.com/2.0/?method=user.getrecenttracks&user=${encodeURIComponent(LASTFM_USER)}&api_key=${encodeURIComponent(LASTFM_API_KEY)}&format=json&limit=2`;
    const data = await fetchLowPriorityJson(url, fetchFn, signal);
    return (data ? parseLastFmResponse(data) : null) as ActivityDataMap[K] | null;
  }

  if (kind === "bluesky") {
    const url = `https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(BLUESKY_ACTOR)}&filter=posts_no_replies&limit=20`;
    const data = await fetchLowPriorityJson(url, fetchFn, signal);
    return (data ? parseBlueskyResponse(data) : null) as ActivityDataMap[K] | null;
  }

  const url = `${GITHUB_API_BASE}/users/${encodeURIComponent(GITHUB_USER)}/events/public?per_page=20`;
  const data = await fetchLowPriorityJson(url, fetchFn, signal);
  const selected = data ? selectGitHubEvent(data) : null;
  if (!selected) return null;
  const enriched = await enrichGitHubEvent(selected, fetchFn, signal);
  return formatGitHubEvent(selected, enriched) as ActivityDataMap[K];
}

export function readActivityCache<K extends ActivityKind>(
  kind: K,
  storage?: Pick<Storage, "getItem" | "removeItem">,
  nowMs = Date.now(),
): ActivityDataMap[K] | null {
  try {
    const store = storage ?? window.localStorage;
    const raw = store.getItem(`${CACHE_KEY_PREFIX}${kind}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: unknown; data?: unknown };
    if (typeof parsed.savedAt !== "number" || !parsed.data || typeof parsed.data !== "object") {
      return null;
    }
    if (nowMs - parsed.savedAt >= ACTIVITY_CACHE_TTL_MS) {
      store.removeItem(`${CACHE_KEY_PREFIX}${kind}`);
      return null;
    }
    return parsed.data as ActivityDataMap[K];
  } catch {
    return null;
  }
}

export function writeActivityCache<K extends ActivityKind>(
  kind: K,
  data: ActivityDataMap[K],
  storage?: Pick<Storage, "setItem">,
  nowMs = Date.now(),
): void {
  try {
    const store = storage ?? window.localStorage;
    store.setItem(`${CACHE_KEY_PREFIX}${kind}`, JSON.stringify({ savedAt: nowMs, data }));
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}
