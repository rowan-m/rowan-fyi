import { ACTIVITY_HANDLES, type ActivityDataMap, type ActivityKind } from "@/utils/activity-types";
import { asNonEmptyString, asPositiveInt, asRecord } from "./format";
import {
  firstLine,
  formatGitHubEvent,
  isValidGitHubRepoName,
  parseBlueskyResponse,
  parseLastFmResponse,
  selectGitHubEvent,
  type GitHubEnrichment,
  type RawGitHubEvent,
} from "./parsers";

// Intentionally public, read-only Last.fm client API key (no shared secret or write scopes).
const LASTFM_API_KEY = "edcf3d9e6ada6d0b9f565d83c92b6724";
const GITHUB_API_BASE = "https://api.github.com";
const GIT_SHA_RE = /^[0-9a-f]{7,40}$/i;

const TOTAL_FETCH_TIMEOUT_MS = 6000;
const ENRICHMENT_TIMEOUT_CAP_MS = 2500;
const RATE_LIMIT_STATUSES = new Set([403, 429]);

type LowPriorityRequestInit = RequestInit & { priority?: "low" | "high" | "auto" };

export type ActivityFetchResult<K extends ActivityKind> =
  { status: "ok"; data: ActivityDataMap[K] } | { status: "rate-limited"; retryAfterMs?: number } | { status: "empty" };

interface JsonFetchOutcome {
  ok: boolean;
  status: number;
  data: unknown;
  retryAfterMs?: number;
}

function parseRetryAfterMs(headers: Headers | undefined): number | undefined {
  if (!headers) return undefined;
  const retryAfter = headers.get("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds > 0) {
      return seconds * 1000;
    }
  }
  const reset = headers.get("x-ratelimit-reset");
  if (reset) {
    const resetEpoch = Number(reset);
    if (Number.isFinite(resetEpoch) && resetEpoch > 0) {
      const delta = resetEpoch * 1000 - Date.now();
      if (delta > 0) return delta;
    }
  }
  return undefined;
}

function createTimedSignal(
  timeoutMs: number,
  callerSignal?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(
    () => {
      controller.abort(new DOMException("The operation timed out.", "TimeoutError"));
    },
    Math.max(timeoutMs, 1),
  );

  const onCallerAbort = () => {
    controller.abort(callerSignal?.reason);
  };

  if (callerSignal) {
    if (callerSignal.aborted) {
      clearTimeout(timer);
      controller.abort(callerSignal.reason);
    } else {
      callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onCallerAbort);
    },
  };
}

async function fetchLowPriorityJson(
  url: string,
  fetchFn: typeof fetch,
  timeoutMs: number,
  callerSignal?: AbortSignal,
): Promise<JsonFetchOutcome> {
  const { signal, cleanup } = createTimedSignal(timeoutMs, callerSignal);
  try {
    // Omit custom headers so cross-origin GETs remain simple CORS requests without preflight.
    const init: LowPriorityRequestInit = {
      priority: "low",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal,
    };
    const response = await fetchFn(url, init);
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        data: null,
        retryAfterMs: parseRetryAfterMs(response.headers),
      };
    }

    try {
      const data: unknown = await response.json();
      return { ok: true, status: response.status, data };
    } catch {
      return { ok: false, status: response.status, data: null };
    }
  } catch (err) {
    if (callerSignal?.aborted) {
      throw err;
    }
    return { ok: false, status: 0, data: null };
  } finally {
    cleanup();
  }
}

function buildSafeGitHubApiUrl(repoName: string, suffix: string): string | null {
  if (!isValidGitHubRepoName(repoName)) return null;
  const candidate = `${GITHUB_API_BASE}/repos/${repoName}/${suffix}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.origin !== GITHUB_API_BASE) return null;
    if (!parsed.pathname.startsWith(`/repos/${repoName}/`)) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function resolveGitHubEnrichmentEndpoint(event: RawGitHubEvent): { endpoint: string; isPrEvent: boolean } | null {
  const isPrEvent = event.type === "PullRequestEvent" || event.type === "PullRequestReviewEvent";
  if (isPrEvent) {
    const pr = asRecord(event.payload.pull_request);
    const hasTitle = Boolean(asNonEmptyString(pr?.title));
    const needsMergedCheck =
      event.type === "PullRequestEvent" &&
      asNonEmptyString(event.payload.action) === "closed" &&
      typeof pr?.merged !== "boolean";
    if (hasTitle && !needsMergedCheck) return null;
    const num = asPositiveInt(event.payload.number) ?? asPositiveInt(pr?.number);
    const endpoint = num ? buildSafeGitHubApiUrl(event.repoName, `pulls/${num}`) : null;
    return endpoint ? { endpoint, isPrEvent: true } : null;
  }

  if (event.type === "PushEvent") {
    const commits = Array.isArray(event.payload.commits) ? event.payload.commits : [];
    const lastCommit = commits.length > 0 ? asRecord(commits[commits.length - 1]) : null;
    if (asNonEmptyString(lastCommit?.message)) return null;
    const head = asNonEmptyString(event.payload.head);
    const endpoint = head && GIT_SHA_RE.test(head) ? buildSafeGitHubApiUrl(event.repoName, `commits/${head}`) : null;
    return endpoint ? { endpoint, isPrEvent: false } : null;
  }

  return null;
}

async function enrichGitHubEvent(
  event: RawGitHubEvent,
  fetchFn: typeof fetch,
  remainingMs: number,
  callerSignal?: AbortSignal,
): Promise<GitHubEnrichment | undefined> {
  const budgetMs = Math.min(remainingMs, ENRICHMENT_TIMEOUT_CAP_MS);
  if (budgetMs <= 200) return undefined;

  const target = resolveGitHubEnrichmentEndpoint(event);
  if (!target) return undefined;

  const res = await fetchLowPriorityJson(target.endpoint, fetchFn, budgetMs, callerSignal);
  if (!res.ok) return undefined;

  const rec = asRecord(res.data);
  if (target.isPrEvent) {
    const title = asNonEmptyString(rec?.title);
    const merged = rec?.merged === true;
    return {
      ...(title ? { title: firstLine(title) } : {}),
      ...(merged ? { merged: true } : {}),
    };
  }

  const msg = asNonEmptyString(asRecord(rec?.commit)?.message);
  return msg ? { title: firstLine(msg) } : undefined;
}

async function fetchLastFm(fetchFn: typeof fetch, signal?: AbortSignal): Promise<ActivityFetchResult<"lastfm">> {
  const url = `https://ws.audioscrobbler.com/2.0/?method=user.getrecenttracks&user=${encodeURIComponent(ACTIVITY_HANDLES.lastfm)}&api_key=${encodeURIComponent(LASTFM_API_KEY)}&format=json&limit=2`;
  const res = await fetchLowPriorityJson(url, fetchFn, TOTAL_FETCH_TIMEOUT_MS, signal);
  if (!res.ok) {
    return RATE_LIMIT_STATUSES.has(res.status)
      ? { status: "rate-limited", retryAfterMs: res.retryAfterMs }
      : { status: "empty" };
  }
  const parsed = parseLastFmResponse(res.data);
  return parsed ? { status: "ok", data: parsed } : { status: "empty" };
}

async function fetchBluesky(fetchFn: typeof fetch, signal?: AbortSignal): Promise<ActivityFetchResult<"bluesky">> {
  const url = `https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(ACTIVITY_HANDLES.bluesky)}&filter=posts_no_replies&limit=20`;
  const res = await fetchLowPriorityJson(url, fetchFn, TOTAL_FETCH_TIMEOUT_MS, signal);
  if (!res.ok) {
    return RATE_LIMIT_STATUSES.has(res.status)
      ? { status: "rate-limited", retryAfterMs: res.retryAfterMs }
      : { status: "empty" };
  }
  const parsed = parseBlueskyResponse(res.data);
  return parsed ? { status: "ok", data: parsed } : { status: "empty" };
}

async function fetchGitHub(fetchFn: typeof fetch, signal?: AbortSignal): Promise<ActivityFetchResult<"github">> {
  const deadline = Date.now() + TOTAL_FETCH_TIMEOUT_MS;
  const url = `${GITHUB_API_BASE}/users/${encodeURIComponent(ACTIVITY_HANDLES.github)}/events/public?per_page=20`;
  const res = await fetchLowPriorityJson(url, fetchFn, TOTAL_FETCH_TIMEOUT_MS, signal);
  if (!res.ok) {
    return RATE_LIMIT_STATUSES.has(res.status)
      ? { status: "rate-limited", retryAfterMs: res.retryAfterMs }
      : { status: "empty" };
  }
  const selected = selectGitHubEvent(res.data);
  if (!selected) return { status: "empty" };

  const remainingMs = deadline - Date.now();
  const enrichment = await enrichGitHubEvent(selected, fetchFn, remainingMs, signal);
  return { status: "ok", data: formatGitHubEvent(selected, enrichment) };
}

type ActivityFetcherMap = {
  [K in ActivityKind]: (fetchFn: typeof fetch, signal?: AbortSignal) => Promise<ActivityFetchResult<K>>;
};

const ACTIVITY_FETCHERS: ActivityFetcherMap = {
  lastfm: fetchLastFm,
  bluesky: fetchBluesky,
  github: fetchGitHub,
};

export function fetchActivity<K extends ActivityKind>(
  kind: K,
  fetchFn: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<ActivityFetchResult<K>> {
  return ACTIVITY_FETCHERS[kind](fetchFn, signal);
}
