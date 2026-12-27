import {
  ACTIVITY_PROFILE_URLS,
  isSafeHttpsUrl,
  type ActivityPayload,
  type BlueskyActivity,
  type GitHubActivity,
  type LastFmActivity,
} from "./activity-types";

const LASTFM_USER = "rowan_m";
const DEFAULT_LASTFM_API_KEY = "edcf3d9e6ada6d0b9f565d83c92b6724";
const LASTFM_PLACEHOLDER_HASH = "2a96cbd8b46e442fc41c2b86b821562f";

const BLUESKY_ACTOR = "rowan.fyi";
const BLUESKY_DID = "did:plc:7dtviror2bcs32dnngqsf7ay";
const RKEY_RE = /^[a-zA-Z0-9._-]+$/;

const GITHUB_USER = "rowan-m";
const GITHUB_WEB_BASE = "https://github.com";
const GITHUB_API_BASE = "https://api.github.com";
const USER_AGENT = "rowan.fyi";

const FETCH_TIMEOUT_MS = 4500;
const STALE_GRACE_MS = 15 * 60 * 1000;
const MAX_ENRICHMENT_ENTRIES = 50;

const TTL_MS = {
  lastfm: 60 * 1000,
  bluesky: 5 * 60 * 1000,
  github: 5 * 60 * 1000,
} as const;

const NOISE_GITHUB_EVENTS = new Set(["DeleteEvent", "MemberEvent", "GollumEvent"]);
const PREFERRED_LASTFM_SIZES = ["extralarge", "large", "medium"] as const;

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as UnknownRecord) : null;
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function createTimeoutSignal(ms: number): AbortSignal | undefined {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return AbortSignal.timeout(ms);
  }
  return undefined;
}

function normalizeLastFmImage(images: unknown): string | undefined {
  if (!Array.isArray(images)) return undefined;

  const bySize = new Map<string, string>();
  for (const item of images) {
    const rec = asRecord(item);
    const size = asNonEmptyString(rec?.size);
    const rawUrl = asNonEmptyString(rec?.["#text"]);
    if (!size || !rawUrl) continue;
    if (rawUrl.includes(LASTFM_PLACEHOLDER_HASH)) continue;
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
  const root = asRecord(data);
  const recent = asRecord(root?.recenttracks);
  const rawTracks = recent?.track;
  const firstTrack = Array.isArray(rawTracks) ? asRecord(rawTracks[0]) : asRecord(rawTracks);
  if (!firstTrack) return null;

  const track = asNonEmptyString(firstTrack.name);
  const artist = asNonEmptyString(asRecord(firstTrack.artist)?.["#text"]);
  if (!track || !artist) return null;

  const rawAlbum = asNonEmptyString(asRecord(firstTrack.album)?.["#text"]);
  const album = rawAlbum && rawAlbum.toLowerCase() !== track.toLowerCase() ? rawAlbum : undefined;
  const attr = asRecord(firstTrack["@attr"]);
  const nowPlaying = attr?.nowplaying === "true";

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
    const external = asRecord(rec.external);
    const title = asNonEmptyString(external?.title);
    return title ? { embedTitle: title } : {};
  }

  if (type === "app.bsky.embed.record#view") {
    const quoted = asRecord(rec.record);
    const author = asRecord(quoted?.author);
    const handle = asNonEmptyString(author?.handle);
    return handle ? { embedTitle: `Quoted @${handle}` } : {};
  }

  return {};
}

function isOriginalAuthorPost(item: UnknownRecord): boolean {
  // Exclude reposts and pinned posts (both populate `item.reason`).
  if (item.reason) return false;
  // Exclude replies at both feed-item and record levels.
  if (item.reply) return false;

  const post = asRecord(item.post);
  const record = asRecord(post?.record);
  const author = asRecord(post?.author);
  if (!post || !record || !author) return false;
  if (record.reply) return false;

  const did = asNonEmptyString(author.did);
  const handle = asNonEmptyString(author.handle)?.toLowerCase();
  return did === BLUESKY_DID || handle === BLUESKY_ACTOR;
}

export function parseBlueskyResponse(data: unknown): BlueskyActivity | null {
  const root = asRecord(data);
  if (!Array.isArray(root?.feed)) return null;

  for (const rawItem of root.feed) {
    const item = asRecord(rawItem);
    if (!item || !isOriginalAuthorPost(item)) continue;

    const post = asRecord(item.post)!;
    const record = asRecord(post.record)!;
    const author = asRecord(post.author)!;

    const rawText = typeof record.text === "string" ? record.text.replaceAll(/\r\n?/g, "\n").trim() : "";
    const embedInfo = extractBlueskyEmbed(post.embed);
    if (!rawText && !embedInfo.imageUrl && !embedInfo.embedTitle) continue;

    const handle = asNonEmptyString(author.handle) ?? BLUESKY_ACTOR;
    const uri = asNonEmptyString(post.uri) ?? "";
    const rkey = uri.split("/").pop() ?? "";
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
    if (!id || !type || !repoName || !createdAt || !payload) continue;
    if (Number.isNaN(Date.parse(createdAt))) continue;
    normalized.push({ id, type, repoName, createdAt, payload });
  }

  // GitHub's public events endpoint can return events slightly out of timestamp order across pipelines.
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
  const payloadMessage = asNonEmptyString(lastCommit?.message);
  const commitTitle = firstLine(enrichedCommitMessage ?? payloadMessage ?? "");

  const summary = commitTitle || (branch ? `Pushed updates to ${branch}` : "Pushed new commits");
  const shortSha = headSha && /^[0-9a-f]{7,40}$/i.test(headSha) ? headSha.slice(0, 7) : undefined;
  const url =
    headSha && /^[0-9a-f]{7,40}$/i.test(headSha)
      ? `${GITHUB_WEB_BASE}/${event.repoName}/commit/${headSha}`
      : `${GITHUB_WEB_BASE}/${event.repoName}`;

  const detailParts: string[] = [];
  if (branch) detailParts.push(branch);
  if (shortSha) detailParts.push(shortSha);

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
  const url = isSafeHttpsUrl(rawUrl) ? rawUrl : repoUrl;
  const rawAction = asNonEmptyString(event.payload.action);

  let action = "Opened issue";
  if (event.type === "IssueCommentEvent") {
    action = "Commented";
  } else if (rawAction === "closed") {
    action = "Closed issue";
  }

  return {
    action,
    repo: event.repoName,
    summary: title,
    ...(num ? { detail: `#${num}` } : {}),
    url,
    createdAt: event.createdAt,
  };
}

function buildReviewActivity(event: RawGitHubEvent, repoUrl: string, enrichedTitle?: string): GitHubActivity {
  const pr = asRecord(event.payload.pull_request);
  const review = asRecord(event.payload.review);
  const num = typeof pr?.number === "number" ? pr.number : undefined;
  const fallbackSummary = num ? `Pull request #${num}` : "Pull request review";
  const title = enrichedTitle ?? asNonEmptyString(pr?.title);
  const summary = title ?? fallbackSummary;
  const rawUrl = asNonEmptyString(review?.html_url) ?? asNonEmptyString(pr?.html_url);
  return {
    action: "Reviewed PR",
    repo: event.repoName,
    summary,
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
  if (event.type === "PullRequestEvent") {
    return buildPullRequestActivity(event, enrichedText);
  }
  if (event.type === "PushEvent") {
    return buildPushActivity(event, enrichedText);
  }
  return buildOtherGitHubActivity(event, enrichedText);
}

function decodeXmlEntities(text: string): string {
  return text
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'");
}

function extractTagContent(block: string, tagName: string): string | undefined {
  const openTag = `<${tagName}`;
  const startIdx = block.indexOf(openTag);
  if (startIdx < 0) return undefined;
  const contentStart = block.indexOf(">", startIdx + openTag.length);
  if (contentStart < 0) return undefined;
  const closeIdx = block.indexOf(`</${tagName}>`, contentStart + 1);
  if (closeIdx < 0) return undefined;
  return decodeXmlEntities(block.slice(contentStart + 1, closeIdx)).trim();
}

function extractLinkHref(block: string): string | undefined {
  const linkIdx = block.indexOf("<link ");
  if (linkIdx < 0) return undefined;
  const tagEnd = block.indexOf(">", linkIdx);
  if (tagEnd < 0) return undefined;
  const tag = block.slice(linkIdx, tagEnd);
  const hrefIdx = tag.indexOf('href="');
  if (hrefIdx < 0) return undefined;
  const valStart = hrefIdx + 'href="'.length;
  const valEnd = tag.indexOf('"', valStart);
  if (valEnd < 0) return undefined;
  return decodeXmlEntities(tag.slice(valStart, valEnd)).trim();
}

function extractRepoFromGitHubUrl(rawUrl: string): string | undefined {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname !== "github.com") return undefined;
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments.length >= 2) {
      return `${segments[0]}/${segments[1]}`;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function parseGitHubAtomFeed(xml: string): GitHubActivity | null {
  let cursor = 0;
  while (cursor < xml.length) {
    const entryStart = xml.indexOf("<entry>", cursor);
    if (entryStart < 0) break;
    const entryEnd = xml.indexOf("</entry>", entryStart + 7);
    if (entryEnd < 0) break;

    const entry = xml.slice(entryStart + 7, entryEnd);
    cursor = entryEnd + 8;

    const title = extractTagContent(entry, "title");
    const link = extractLinkHref(entry);
    const published = extractTagContent(entry, "published") ?? extractTagContent(entry, "updated");
    if (!title || !link || !published) continue;
    if (title.toLowerCase().includes(" deleted")) continue;

    const parsedDate = Date.parse(published);
    if (Number.isNaN(parsedDate)) continue;

    const repo = extractRepoFromGitHubUrl(link) ?? GITHUB_USER;
    const cleanTitle = title.startsWith(`${GITHUB_USER} `) ? title.slice(GITHUB_USER.length + 1) : title;
    const summary = cleanTitle.charAt(0).toUpperCase() + cleanTitle.slice(1);

    return {
      action: "Recent activity",
      repo,
      summary,
      url: isSafeHttpsUrl(link) ? link : ACTIVITY_PROFILE_URLS.github,
      createdAt: new Date(parsedDate).toISOString(),
    };
  }

  return null;
}

// Per-source in-memory cache with stale fallback and single-flight deduplication.
interface CacheSlot<T> {
  value: T | null;
  expiresAt: number;
  staleUntil: number;
  inflight: Promise<T | null> | null;
}

function createSlot<T>(): CacheSlot<T> {
  return { value: null, expiresAt: 0, staleUntil: 0, inflight: null };
}

const activityCache = {
  lastfm: createSlot<LastFmActivity>(),
  bluesky: createSlot<BlueskyActivity>(),
  github: createSlot<GitHubActivity>(),
};

const githubEnrichmentCache = new Map<string, string | null>();

export function clearActivityCache(): void {
  activityCache.lastfm = createSlot();
  activityCache.bluesky = createSlot();
  activityCache.github = createSlot();
  githubEnrichmentCache.clear();
}

function rememberGitHubEnrichment(eventId: string, value: string | null): void {
  if (githubEnrichmentCache.size >= MAX_ENRICHMENT_ENTRIES) {
    const oldestKey = githubEnrichmentCache.keys().next().value;
    if (oldestKey !== undefined) {
      githubEnrichmentCache.delete(oldestKey);
    }
  }
  githubEnrichmentCache.set(eventId, value);
}

async function fetchJson(
  url: string,
  fetchFn: typeof fetch,
  headers: Record<string, string> = {},
): Promise<{ status: number; data: unknown } | null> {
  const response = await fetchFn(url, {
    headers: { "User-Agent": USER_AGENT, ...headers },
    signal: createTimeoutSignal(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    return { status: response.status, data: null };
  }
  return { status: response.status, data: await response.json() };
}

async function fetchLastFmLive(
  fetchFn: typeof fetch,
  env: Record<string, string | undefined>,
): Promise<LastFmActivity | null> {
  const apiKey = asNonEmptyString(env.LASTFM_API_KEY) ?? DEFAULT_LASTFM_API_KEY;
  const url = `https://ws.audioscrobbler.com/2.0/?method=user.getrecenttracks&user=${encodeURIComponent(LASTFM_USER)}&api_key=${encodeURIComponent(apiKey)}&format=json&limit=2`;
  const res = await fetchJson(url, fetchFn);
  return res?.data ? parseLastFmResponse(res.data) : null;
}

async function fetchBlueskyLive(fetchFn: typeof fetch): Promise<BlueskyActivity | null> {
  const url = `https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(BLUESKY_ACTOR)}&filter=posts_no_replies&limit=20`;
  const res = await fetchJson(url, fetchFn);
  return res?.data ? parseBlueskyResponse(res.data) : null;
}

async function enrichGitHubEvent(
  event: RawGitHubEvent,
  fetchFn: typeof fetch,
  headers: Record<string, string>,
): Promise<string | undefined> {
  if (githubEnrichmentCache.has(event.id)) {
    return githubEnrichmentCache.get(event.id) ?? undefined;
  }

  let endpoint: string | null = null;
  const isPrEvent = event.type === "PullRequestEvent" || event.type === "PullRequestReviewEvent";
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
    const res = await fetchJson(endpoint, fetchFn, headers);
    const rec = asRecord(res?.data);
    const text = isPrEvent ? asNonEmptyString(rec?.title) : asNonEmptyString(asRecord(rec?.commit)?.message);
    const resolved = text ? firstLine(text) : null;
    rememberGitHubEnrichment(event.id, resolved);
    return resolved ?? undefined;
  } catch {
    return undefined;
  }
}

async function fetchGitHubLive(
  fetchFn: typeof fetch,
  env: Record<string, string | undefined>,
): Promise<GitHubActivity | null> {
  const headers: Record<string, string> = { Accept: "application/vnd.github+json" };
  const token = asNonEmptyString(env.GITHUB_TOKEN);
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const eventsUrl = `${GITHUB_API_BASE}/users/${encodeURIComponent(GITHUB_USER)}/events/public?per_page=20`;
  const res = await fetchJson(eventsUrl, fetchFn, headers);
  if (res?.data) {
    const selected = selectGitHubEvent(res.data);
    if (!selected) return null;
    const enriched = await enrichGitHubEvent(selected, fetchFn, headers);
    return formatGitHubEvent(selected, enriched);
  }

  // Fallback to GitHub's unauthenticated Atom feed if the REST API is rate-limited.
  if (res && (res.status === 403 || res.status === 429)) {
    const atomRes = await fetchFn(`${GITHUB_WEB_BASE}/${encodeURIComponent(GITHUB_USER)}.atom`, {
      headers: { "User-Agent": USER_AGENT },
      signal: createTimeoutSignal(FETCH_TIMEOUT_MS),
    });
    if (atomRes.ok) {
      return parseGitHubAtomFeed(await atomRes.text());
    }
  }

  return null;
}

async function resolveCachedSlot<T>(
  slot: CacheSlot<T>,
  ttlMs: number,
  nowMs: number,
  loader: () => Promise<T | null>,
): Promise<T | null> {
  if (nowMs < slot.expiresAt) {
    return slot.value;
  }

  if (slot.inflight) {
    return slot.inflight;
  }

  const pending = (async () => {
    try {
      const fresh = await loader();
      if (fresh !== null) {
        slot.value = fresh;
        slot.expiresAt = nowMs + ttlMs;
        slot.staleUntil = nowMs + ttlMs + STALE_GRACE_MS;
        return fresh;
      }
      if (slot.value !== null && nowMs < slot.staleUntil) {
        slot.expiresAt = nowMs + Math.min(ttlMs, 30_000);
        return slot.value;
      }
      slot.value = null;
      slot.expiresAt = nowMs + 30_000;
      return null;
    } catch {
      if (slot.value !== null && nowMs < slot.staleUntil) {
        slot.expiresAt = nowMs + Math.min(ttlMs, 30_000);
        return slot.value;
      }
      return null;
    } finally {
      slot.inflight = null;
    }
  })();

  slot.inflight = pending;
  return pending;
}

export interface ActivityFetchOptions {
  fetchFn?: typeof fetch;
  now?: () => number;
  env?: Record<string, string | undefined>;
}

export async function getCachedActivity(options: ActivityFetchOptions = {}): Promise<ActivityPayload> {
  const fetchFn = options.fetchFn ?? fetch;
  const nowMs = (options.now ?? Date.now)();
  const env = options.env ?? process.env;

  const [lastfm, bluesky, github] = await Promise.all([
    resolveCachedSlot(activityCache.lastfm, TTL_MS.lastfm, nowMs, () => fetchLastFmLive(fetchFn, env)),
    resolveCachedSlot(activityCache.bluesky, TTL_MS.bluesky, nowMs, () => fetchBlueskyLive(fetchFn)),
    resolveCachedSlot(activityCache.github, TTL_MS.github, nowMs, () => fetchGitHubLive(fetchFn, env)),
  ]);

  return {
    lastfm,
    bluesky,
    github,
    fetchedAt: new Date(nowMs).toISOString(),
  };
}
