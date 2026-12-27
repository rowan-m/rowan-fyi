import {
  ACTIVITY_HANDLES,
  ACTIVITY_PROFILE_URLS,
  type ActivityDataMap,
  type ActivityKind,
  type BlueskyActivity,
  type GitHubActivity,
  type LastFmActivity,
} from "@/utils/activity-types";
import {
  asNonEmptyString,
  asPositiveInt,
  asRecord,
  asValidIsoDate,
  sanitizeAllowedHttpsUrl,
  type UnknownRecord,
} from "./format";

const LASTFM_PLACEHOLDER_HASH = "2a96cbd8b46e442fc41c2b86b821562f";
const PREFERRED_LASTFM_SIZES = ["extralarge", "large", "medium"] as const;

export const ALLOWED_LINK_HOSTS: Readonly<Record<ActivityKind, ReadonlySet<string>>> = {
  lastfm: new Set(["www.last.fm", "last.fm"]),
  bluesky: new Set(["bsky.app"]),
  github: new Set(["github.com"]),
};

export const ALLOWED_IMAGE_HOSTS: Readonly<{ lastfm: ReadonlySet<string>; bluesky: ReadonlySet<string> }> = {
  lastfm: new Set(["lastfm.freetls.fastly.net", "lastfm-img.freetls.fastly.net", "lastfm-img2.akamaized.net"]),
  bluesky: new Set(["cdn.bsky.app", "video.bsky.app", "video.cdn.bsky.app"]),
};

const AT_POST_URI_RE = /^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([a-zA-Z0-9._~:-]{1,512})$/;
const AT_HANDLE_LABEL_RE = /^[a-z0-9-]+$/i;

function isValidAtHandle(handle: string): boolean {
  if (handle.length > 253) return false;
  const labels = handle.split(".");
  return (
    labels.length >= 2 &&
    labels.every(
      (label) =>
        label.length >= 1 &&
        label.length <= 63 &&
        !label.startsWith("-") &&
        !label.endsWith("-") &&
        AT_HANDLE_LABEL_RE.test(label),
    )
  );
}

const GITHUB_WEB_BASE = "https://github.com";
const GITHUB_OWNER_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,38})$/;
const GITHUB_REPO_RE = /^[a-zA-Z0-9._-]{1,100}$/;
const GIT_SHA_RE = /^[0-9a-f]{7,40}$/i;
const NOISE_GITHUB_EVENTS = new Set(["DeleteEvent", "MemberEvent", "GollumEvent"]);

const MAX_SHORT_TEXT = 240;
const MAX_POST_TEXT = 1200;

export function isValidGitHubRepoName(repoName: string): boolean {
  const slashIdx = repoName.indexOf("/");
  if (slashIdx <= 0 || slashIdx !== repoName.lastIndexOf("/")) return false;
  const owner = repoName.slice(0, slashIdx);
  const repo = repoName.slice(slashIdx + 1);
  if (repo === "." || repo === "..") return false;
  return GITHUB_OWNER_RE.test(owner) && GITHUB_REPO_RE.test(repo);
}

function normalizeLastFmImage(images: unknown): string | undefined {
  if (!Array.isArray(images)) return undefined;

  const bySize = new Map<string, string>();
  for (const item of images) {
    const rec = asRecord(item);
    const size = asNonEmptyString(rec?.size);
    const rawUrl = asNonEmptyString(rec?.["#text"]);
    if (!size || !rawUrl || rawUrl.includes(LASTFM_PLACEHOLDER_HASH)) continue;
    const safeUrl = sanitizeAllowedHttpsUrl(rawUrl, ALLOWED_IMAGE_HOSTS.lastfm, { upgradeHttp: true });
    if (safeUrl) {
      bySize.set(size, safeUrl);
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

  const track = asNonEmptyString(firstTrack.name, MAX_SHORT_TEXT);
  const artist = asNonEmptyString(asRecord(firstTrack.artist)?.["#text"], MAX_SHORT_TEXT);
  if (!track || !artist) return null;

  const rawAlbum = asNonEmptyString(asRecord(firstTrack.album)?.["#text"], MAX_SHORT_TEXT);
  const album = rawAlbum && rawAlbum.toLowerCase() !== track.toLowerCase() ? rawAlbum : undefined;
  const nowPlaying = asRecord(firstTrack["@attr"])?.nowplaying === "true";

  let playedAt: string | undefined;
  if (!nowPlaying) {
    const utsRaw = asNonEmptyString(asRecord(firstTrack.date)?.uts);
    const uts = utsRaw ? Number(utsRaw) : Number.NaN;
    if (Number.isFinite(uts) && uts > 0) {
      const parsedDate = new Date(uts * 1000);
      if (!Number.isNaN(parsedDate.getTime())) {
        playedAt = parsedDate.toISOString();
      }
    }
  }

  const url =
    sanitizeAllowedHttpsUrl(firstTrack.url, ALLOWED_LINK_HOSTS.lastfm, { upgradeHttp: true }) ??
    ACTIVITY_PROFILE_URLS.lastfm;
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

interface BlueskyEmbedInfo {
  imageUrl?: string;
  imageAlt?: string;
  embedTitle?: string;
}

function extractQuotedRecordTitle(recordView: unknown): string | undefined {
  const rec = asRecord(recordView);
  if (!rec) return undefined;
  const inner = asRecord(rec.record);
  const rawHandle = asNonEmptyString(asRecord(inner?.author)?.handle, MAX_SHORT_TEXT);
  return rawHandle && isValidAtHandle(rawHandle) ? `Quoted @${rawHandle}` : undefined;
}

function extractLeafBlueskyEmbed(embed: unknown): BlueskyEmbedInfo {
  const rec = asRecord(embed);
  if (!rec) return {};
  const type = asNonEmptyString(rec.$type);

  if (type === "app.bsky.embed.images#view" && Array.isArray(rec.images)) {
    const first = asRecord(rec.images[0]);
    const thumb = sanitizeAllowedHttpsUrl(first?.thumb, ALLOWED_IMAGE_HOSTS.bluesky);
    const alt = asNonEmptyString(first?.alt, MAX_SHORT_TEXT);
    return {
      ...(thumb ? { imageUrl: thumb } : {}),
      ...(alt ? { imageAlt: alt } : {}),
    };
  }

  if (type === "app.bsky.embed.video#view") {
    const thumb = sanitizeAllowedHttpsUrl(rec.thumbnail, ALLOWED_IMAGE_HOSTS.bluesky);
    const alt = asNonEmptyString(rec.alt, MAX_SHORT_TEXT);
    return {
      ...(thumb ? { imageUrl: thumb } : {}),
      ...(alt ? { imageAlt: alt } : {}),
    };
  }

  if (type === "app.bsky.embed.external#view") {
    const title = asNonEmptyString(asRecord(rec.external)?.title, MAX_SHORT_TEXT);
    return title ? { embedTitle: title } : {};
  }

  if (type === "app.bsky.embed.record#view") {
    const quoted = extractQuotedRecordTitle(rec);
    return quoted ? { embedTitle: quoted } : {};
  }

  return {};
}

function extractBlueskyEmbed(embed: unknown): BlueskyEmbedInfo {
  const rec = asRecord(embed);
  if (!rec) return {};
  if (asNonEmptyString(rec.$type) === "app.bsky.embed.recordWithMedia#view") {
    // Non-recursive: ATProto recordWithMedia wraps one leaf media embed and one record ref
    // (whose inner record view may omit $type: "app.bsky.embed.record#view").
    const mediaInfo = extractLeafBlueskyEmbed(rec.media);
    const quotedTitle = extractQuotedRecordTitle(rec.record);
    const embedTitle = mediaInfo.embedTitle ?? quotedTitle;
    return {
      ...mediaInfo,
      ...(embedTitle ? { embedTitle } : {}),
    };
  }
  return extractLeafBlueskyEmbed(rec);
}

function extractOriginalAuthorPost(
  item: UnknownRecord,
): { post: UnknownRecord; record: UnknownRecord; author: UnknownRecord } | null {
  if (item.reason || item.reply) return null;

  const post = asRecord(item.post);
  const record = asRecord(post?.record);
  const author = asRecord(post?.author);
  if (!post || !record || !author || record.reply) return null;

  // Bind strictly to immutable ATProto DID.
  if (asNonEmptyString(author.did) !== ACTIVITY_HANDLES.blueskyDid) return null;

  return { post, record, author };
}

function buildBlueskyPostUrl(uri: unknown, handle: string): string {
  const rawUri = asNonEmptyString(uri);
  if (!rawUri) return ACTIVITY_PROFILE_URLS.bluesky;
  const match = AT_POST_URI_RE.exec(rawUri);
  if (!match) return ACTIVITY_PROFILE_URLS.bluesky;
  const [, uriDid, rkey] = match;
  if (uriDid !== ACTIVITY_HANDLES.blueskyDid || rkey === "." || rkey === "..") {
    return ACTIVITY_PROFILE_URLS.bluesky;
  }
  return `https://bsky.app/profile/${encodeURIComponent(handle)}/post/${encodeURIComponent(rkey)}`;
}

function resolveBlueskyPostContent(
  rawText: string,
  embedInfo: BlueskyEmbedInfo,
): { text: string; imageAlt?: string; embedTitle?: string } {
  const trimmed = rawText.slice(0, MAX_POST_TEXT);
  if (trimmed) {
    return { text: trimmed, imageAlt: embedInfo.imageAlt, embedTitle: embedInfo.embedTitle };
  }
  if (embedInfo.imageAlt) {
    return { text: embedInfo.imageAlt, embedTitle: embedInfo.embedTitle };
  }
  if (embedInfo.embedTitle) {
    return { text: embedInfo.embedTitle };
  }
  return { text: "Shared media on Bluesky" };
}

export function parseBlueskyResponse(data: unknown): BlueskyActivity | null {
  const feed = asRecord(data)?.feed;
  if (!Array.isArray(feed)) return null;

  for (const rawItem of feed) {
    const item = asRecord(rawItem);
    const extracted = item ? extractOriginalAuthorPost(item) : null;
    if (!extracted) continue;

    const { post, record, author } = extracted;
    const rawText = typeof record.text === "string" ? record.text.replaceAll(/\r\n?/g, "\n").trim() : "";
    const embedInfo = extractBlueskyEmbed(post.embed);
    if (!rawText && !embedInfo.imageUrl && !embedInfo.embedTitle) continue;

    const candidateHandle = asNonEmptyString(author.handle, MAX_SHORT_TEXT);
    const handle = candidateHandle && isValidAtHandle(candidateHandle) ? candidateHandle : ACTIVITY_HANDLES.bluesky;
    const url = buildBlueskyPostUrl(post.uri, handle);
    const createdAt = asValidIsoDate(record.createdAt) ?? asValidIsoDate(post.indexedAt);
    if (!createdAt) continue;

    const { text, imageAlt, embedTitle } = resolveBlueskyPostContent(rawText, embedInfo);

    return {
      text,
      url,
      createdAt,
      handle,
      ...(embedInfo.imageUrl ? { imageUrl: embedInfo.imageUrl } : {}),
      ...(imageAlt ? { imageAlt } : {}),
      ...(embedTitle ? { embedTitle } : {}),
    };
  }

  return null;
}

export interface RawGitHubEvent {
  id: string;
  type: string;
  repoName: string;
  createdAt: string;
  payload: UnknownRecord;
}

export interface GitHubEnrichment {
  title?: string;
  merged?: boolean;
}

function normalizeGitHubEvents(events: unknown): RawGitHubEvent[] {
  if (!Array.isArray(events)) return [];

  const normalized: RawGitHubEvent[] = [];
  for (const item of events) {
    const rec = asRecord(item);
    const id = asNonEmptyString(rec?.id, 64);
    const type = asNonEmptyString(rec?.type, 64);
    const repoName = asNonEmptyString(asRecord(rec?.repo)?.name, 140);
    const createdAt = asValidIsoDate(rec?.created_at);
    const payload = asRecord(rec?.payload);
    if (!id || !type || !repoName || !createdAt || !payload) continue;
    if (!isValidGitHubRepoName(repoName)) continue;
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

export function firstLine(text: string): string {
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

function describeIssueAction(eventType: string, rawAction: string | undefined): string {
  if (eventType === "IssueCommentEvent") return "Commented";
  if (rawAction === "opened") return "Opened issue";
  if (rawAction === "closed") return "Closed issue";
  if (rawAction === "reopened") return "Reopened issue";
  return "Updated issue";
}

function buildPullRequestActivity(event: RawGitHubEvent, enrichment?: GitHubEnrichment): GitHubActivity {
  const pr = asRecord(event.payload.pull_request);
  const rawAction = asNonEmptyString(event.payload.action);
  const merged = enrichment?.merged === true || pr?.merged === true;
  const prNum = asPositiveInt(event.payload.number) ?? asPositiveInt(pr?.number);

  const title = asNonEmptyString(enrichment?.title, MAX_SHORT_TEXT) ?? asNonEmptyString(pr?.title, MAX_SHORT_TEXT);
  const headRef = asNonEmptyString(asRecord(pr?.head)?.ref, MAX_SHORT_TEXT);
  const baseRef = asNonEmptyString(asRecord(pr?.base)?.ref, MAX_SHORT_TEXT);
  const fallbackSummary = prNum ? `Pull request #${prNum}` : "Pull request";
  const summary = title ?? (headRef ? headRef.replaceAll(/[-_/]+/g, " ") : fallbackSummary);

  const fallbackUrl = prNum
    ? `${GITHUB_WEB_BASE}/${event.repoName}/pull/${prNum}`
    : `${GITHUB_WEB_BASE}/${event.repoName}`;
  const url = sanitizeAllowedHttpsUrl(pr?.html_url, ALLOWED_LINK_HOSTS.github) ?? fallbackUrl;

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

function buildPushActivity(event: RawGitHubEvent, enrichment?: GitHubEnrichment): GitHubActivity {
  const ref = asNonEmptyString(event.payload.ref, MAX_SHORT_TEXT);
  const branch = ref ? stripBranchPrefix(ref) : undefined;
  const headSha = asNonEmptyString(event.payload.head);

  const commits = Array.isArray(event.payload.commits) ? event.payload.commits : [];
  const lastCommit = commits.length > 0 ? asRecord(commits[commits.length - 1]) : null;
  const rawMessage = asNonEmptyString(enrichment?.title) ?? asNonEmptyString(lastCommit?.message);
  const commitTitle = rawMessage ? firstLine(rawMessage).slice(0, MAX_SHORT_TEXT) : "";

  const summary = commitTitle || (branch ? `Pushed updates to ${branch}` : "Pushed new commits");
  const isSha = Boolean(headSha && GIT_SHA_RE.test(headSha));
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
  const tag = asNonEmptyString(rel?.tag_name, MAX_SHORT_TEXT);
  const name = asNonEmptyString(rel?.name, MAX_SHORT_TEXT) ?? tag ?? "New release";
  const url = sanitizeAllowedHttpsUrl(rel?.html_url, ALLOWED_LINK_HOSTS.github) ?? repoUrl;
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
  const num = asPositiveInt(issue?.number);
  const title = asNonEmptyString(issue?.title, MAX_SHORT_TEXT);
  const fallbackSummary = num ? `Issue #${num}` : "Issue update";
  const fallbackUrl = num ? `${repoUrl}/issues/${num}` : repoUrl;
  const url =
    sanitizeAllowedHttpsUrl(comment?.html_url, ALLOWED_LINK_HOSTS.github) ??
    sanitizeAllowedHttpsUrl(issue?.html_url, ALLOWED_LINK_HOSTS.github) ??
    fallbackUrl;

  return {
    action: describeIssueAction(event.type, asNonEmptyString(event.payload.action)),
    repo: event.repoName,
    summary: title ?? fallbackSummary,
    ...(num && title ? { detail: `#${num}` } : {}),
    url,
    createdAt: event.createdAt,
  };
}

function buildReviewActivity(event: RawGitHubEvent, repoUrl: string, enrichment?: GitHubEnrichment): GitHubActivity {
  const pr = asRecord(event.payload.pull_request);
  const review = asRecord(event.payload.review);
  const num = asPositiveInt(pr?.number);
  const fallbackSummary = num ? `Pull request #${num}` : "Pull request review";
  const title = asNonEmptyString(enrichment?.title, MAX_SHORT_TEXT) ?? asNonEmptyString(pr?.title, MAX_SHORT_TEXT);
  const fallbackUrl = num ? `${repoUrl}/pull/${num}` : repoUrl;
  const url =
    sanitizeAllowedHttpsUrl(review?.html_url, ALLOWED_LINK_HOSTS.github) ??
    sanitizeAllowedHttpsUrl(pr?.html_url, ALLOWED_LINK_HOSTS.github) ??
    fallbackUrl;

  return {
    action: "Reviewed PR",
    repo: event.repoName,
    summary: title ?? fallbackSummary,
    ...(num && title ? { detail: `#${num}` } : {}),
    url,
    createdAt: event.createdAt,
  };
}

function buildCreateActivity(event: RawGitHubEvent, repoUrl: string): GitHubActivity {
  const refType = asNonEmptyString(event.payload.ref_type);
  const ref = asNonEmptyString(event.payload.ref, MAX_SHORT_TEXT);
  const desc = asNonEmptyString(event.payload.description, MAX_SHORT_TEXT);
  if (refType === "tag" && ref) {
    const safeTagUrl = ref !== "." && ref !== ".." ? `${repoUrl}/releases/tag/${encodeURIComponent(ref)}` : repoUrl;
    return {
      action: "Tagged release",
      repo: event.repoName,
      summary: ref,
      url: safeTagUrl,
      createdAt: event.createdAt,
    };
  }
  let action = "Recent activity";
  if (refType === "repository") {
    action = "Created repo";
  } else if (refType === "branch") {
    action = "Created branch";
  }
  return {
    action,
    repo: event.repoName,
    summary: desc ?? ref ?? event.repoName,
    url: repoUrl,
    createdAt: event.createdAt,
  };
}

function buildForkActivity(event: RawGitHubEvent, repoUrl: string): GitHubActivity {
  const forkee = asRecord(event.payload.forkee);
  const forkName = asNonEmptyString(forkee?.full_name, MAX_SHORT_TEXT);
  const url = sanitizeAllowedHttpsUrl(forkee?.html_url, ALLOWED_LINK_HOSTS.github) ?? repoUrl;
  return {
    action: "Forked repo",
    repo: event.repoName,
    summary: forkName ? `Forked to ${forkName}` : `Forked ${event.repoName}`,
    url,
    createdAt: event.createdAt,
  };
}

function buildOtherGitHubActivity(event: RawGitHubEvent, enrichment?: GitHubEnrichment): GitHubActivity {
  const repoUrl = `${GITHUB_WEB_BASE}/${event.repoName}`;

  if (event.type === "ReleaseEvent") return buildReleaseActivity(event, repoUrl);
  if (event.type === "IssuesEvent" || event.type === "IssueCommentEvent") return buildIssueActivity(event, repoUrl);
  if (event.type === "PullRequestReviewEvent") return buildReviewActivity(event, repoUrl, enrichment);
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

export function formatGitHubEvent(event: RawGitHubEvent, enrichment?: GitHubEnrichment): GitHubActivity {
  if (event.type === "PullRequestEvent") return buildPullRequestActivity(event, enrichment);
  if (event.type === "PushEvent") return buildPushActivity(event, enrichment);
  return buildOtherGitHubActivity(event, enrichment);
}

function sanitizeCachedLastFm(rec: UnknownRecord): LastFmActivity | null {
  const track = asNonEmptyString(rec.track, MAX_SHORT_TEXT);
  const artist = asNonEmptyString(rec.artist, MAX_SHORT_TEXT);
  const url = sanitizeAllowedHttpsUrl(rec.url, ALLOWED_LINK_HOSTS.lastfm);
  if (!track || !artist || !url || typeof rec.nowPlaying !== "boolean") return null;

  const album = asNonEmptyString(rec.album, MAX_SHORT_TEXT);
  const imageUrl = sanitizeAllowedHttpsUrl(rec.imageUrl, ALLOWED_IMAGE_HOSTS.lastfm);
  const playedAt = asValidIsoDate(rec.playedAt);

  return {
    track,
    artist,
    ...(album ? { album } : {}),
    url,
    ...(imageUrl ? { imageUrl } : {}),
    nowPlaying: rec.nowPlaying,
    ...(playedAt ? { playedAt } : {}),
  };
}

function sanitizeCachedBluesky(rec: UnknownRecord): BlueskyActivity | null {
  const text = asNonEmptyString(rec.text, MAX_POST_TEXT);
  const url = sanitizeAllowedHttpsUrl(rec.url, ALLOWED_LINK_HOSTS.bluesky);
  const createdAt = asValidIsoDate(rec.createdAt);
  const handle = asNonEmptyString(rec.handle, MAX_SHORT_TEXT);
  if (!text || !url || !createdAt || !handle || !isValidAtHandle(handle)) return null;

  const imageUrl = sanitizeAllowedHttpsUrl(rec.imageUrl, ALLOWED_IMAGE_HOSTS.bluesky);
  const imageAlt = asNonEmptyString(rec.imageAlt, MAX_SHORT_TEXT);
  const embedTitle = asNonEmptyString(rec.embedTitle, MAX_SHORT_TEXT);

  return {
    text,
    url,
    createdAt,
    handle,
    ...(imageUrl ? { imageUrl } : {}),
    ...(imageAlt ? { imageAlt } : {}),
    ...(embedTitle ? { embedTitle } : {}),
  };
}

function sanitizeCachedGitHub(rec: UnknownRecord): GitHubActivity | null {
  const action = asNonEmptyString(rec.action, MAX_SHORT_TEXT);
  const repo = asNonEmptyString(rec.repo, 140);
  const summary = asNonEmptyString(rec.summary, MAX_SHORT_TEXT);
  const url = sanitizeAllowedHttpsUrl(rec.url, ALLOWED_LINK_HOSTS.github);
  const createdAt = asValidIsoDate(rec.createdAt);
  if (!action || !repo || !isValidGitHubRepoName(repo) || !summary || !url || !createdAt) return null;

  const detail = asNonEmptyString(rec.detail, MAX_SHORT_TEXT);

  return {
    action,
    repo,
    summary,
    ...(detail ? { detail } : {}),
    url,
    createdAt,
  };
}

type CacheSanitizerMap = {
  [K in ActivityKind]: (rec: UnknownRecord) => ActivityDataMap[K] | null;
};

const CACHE_SANITIZERS: CacheSanitizerMap = {
  lastfm: sanitizeCachedLastFm,
  bluesky: sanitizeCachedBluesky,
  github: sanitizeCachedGitHub,
};

/**
 * Validates and reconstructs untrusted cached activity payloads from `localStorage`.
 */
export function sanitizeCachedActivity<K extends ActivityKind>(kind: K, raw: unknown): ActivityDataMap[K] | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  return CACHE_SANITIZERS[kind](rec);
}
