export const prerender = false;

import { readFileSync } from "node:fs";
import path from "node:path";
import type { APIRoute } from "astro";
import type { LiveActivityItem, LiveFeatureDetail, LiveSignal } from "./_types";

const FEATURE_ID_RE = /^[1-9]\d{0,15}$/;
const URL_RE = /https?:\/\/[^\s),;<>"{}|\\^`[\]]+/;
const CACHE_TTL_MS = 60 * 60 * 1000;
const DEGRADED_TTL_MS = 60 * 1000;
const NEG_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 650;
const MAX_NEG_CACHE_ENTRIES = 256;
const MAX_RESPONSE_BYTES = 512 * 1024;
const MAX_CONCURRENT_UPSTREAM = 10;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_PER_WINDOW = 120;
const API_OWNER_GATE_TYPES = new Set([1, 2, 3, 4, 5]);
const JSON_CONTENT_TYPE = "application/json; charset=utf-8";
const GROUPS_ORIGIN = "https://groups.google.com";

let knownFeatureIds: ReadonlySet<string> | null | undefined;

function getKnownFeatureIds(): ReadonlySet<string> | null {
  if (knownFeatureIds !== undefined) return knownFeatureIds;
  const candidates = [
    path.resolve(process.cwd(), "dist/client/data/chromium-timeline/core.json"),
    path.resolve(process.cwd(), "public/data/chromium-timeline/core.json"),
  ];
  for (const filePath of candidates) {
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed repo-relative static data path
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as { f?: { i?: unknown }[] };
      if (Array.isArray(parsed.f) && parsed.f.length > 0) {
        const ids = new Set<string>();
        for (const rec of parsed.f) {
          if (typeof rec.i === "number" && Number.isSafeInteger(rec.i)) ids.add(String(rec.i));
        }
        knownFeatureIds = ids;
        return knownFeatureIds;
      }
    } catch {
      // Try next static data path
    }
  }
  knownFeatureIds = null;
  return knownFeatureIds;
}

const STAGE_LABELS = new Map<number, string>([
  [120, "I2P"],
  [220, "I2P"],
  [150, "OT"],
  [250, "OT"],
  [450, "Dep. Trial"],
  [160, "I2S"],
  [260, "I2S"],
  [360, "PSA"],
  [460, "Removal"],
]);

const VOTE_LABELS = new Map<number, string>([
  [4, "Needs work"],
  [5, "Approved"],
  [6, "Denied"],
]);

interface GateMeta {
  type: number;
  team: string;
  name: string;
}

interface CacheEntry {
  expiresAt: number;
  payload: LiveFeatureDetail;
}

interface UpstreamOutcome {
  status: 200 | 404 | 502;
  payload?: LiveFeatureDetail;
  ttlSec?: number;
}

const detailCache = new Map<string, CacheEntry>();
const notFoundCache = new Map<string, number>();
const inFlight = new Map<string, Promise<UpstreamOutcome>>();
let activeUpstreamFetches = 0;
let rateWindowStart = Date.now();
let rateWindowCount = 0;

function baseHeaders(cacheControl: string, extra?: Record<string, string>): Record<string, string> {
  return {
    "Content-Type": JSON_CONTENT_TYPE,
    "Cache-Control": cacheControl,
    Vary: "Sec-Fetch-Site",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    ...extra,
  };
}

function jsonResponse(body: unknown, status: number, cacheControl: string, extra?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), { status, headers: baseHeaders(cacheControl, extra) });
}

function allowUpstreamRequest(): boolean {
  const now = Date.now();
  if (now - rateWindowStart >= RATE_WINDOW_MS) {
    rateWindowStart = now;
    rateWindowCount = 0;
  }
  if (rateWindowCount >= RATE_LIMIT_PER_WINDOW || activeUpstreamFetches >= MAX_CONCURRENT_UPSTREAM) {
    return false;
  }
  rateWindowCount++;
  return true;
}

function pruneMap<V>(map: Map<string, V>, maxEntries: number, isExpired: (v: V) => boolean): void {
  for (const [key, entry] of map) {
    if (isExpired(entry)) map.delete(key);
  }
  while (map.size >= maxEntries) {
    const oldest = map.keys().next().value;
    if (!oldest) break;
    map.delete(oldest);
  }
}

function readCachedDetail(id: string): { payload: LiveFeatureDetail; ttlSec: number } | null {
  const entry = detailCache.get(id);
  if (!entry) return null;
  const remainingMs = entry.expiresAt - Date.now();
  if (remainingMs <= 0) {
    detailCache.delete(id);
    return null;
  }
  // Refresh insertion order for true LRU eviction
  detailCache.delete(id);
  detailCache.set(id, entry);
  return { payload: entry.payload, ttlSec: Math.max(1, Math.floor(remainingMs / 1000)) };
}

function isNonPublicHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".corp") ||
    host.includes(".corp.") ||
    host.startsWith("corp.")
  );
}

export function sanitizeExternalUrl(raw: unknown, requiredOrigin?: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    if (parsed.username || parsed.password) return null;
    if (isNonPublicHost(parsed.hostname)) return null;
    if (requiredOrigin && parsed.origin !== requiredOrigin) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

async function readBoundedText(res: Response): Promise<string> {
  const contentLen = Number(res.headers.get("content-length") || "0");
  if (Number.isFinite(contentLen) && contentLen > MAX_RESPONSE_BYTES) {
    await res.body?.cancel();
    throw new Error("Upstream payload exceeded size cap");
  }
  if (!res.body) {
    const txt = await res.text();
    if (txt.length > MAX_RESPONSE_BYTES) throw new Error("Upstream payload exceeded size cap");
    return txt;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error("Upstream payload exceeded size cap");
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } catch (err) {
    await reader.cancel().catch(() => {});
    throw err;
  }
}

async function fetchChromeStatusJson(apiPath: string): Promise<unknown> {
  const res = await fetch(`https://chromestatus.com/api/v0${apiPath}`, {
    headers: { Accept: "application/json", "User-Agent": "rowan.fyi/chromium-timeline" },
    redirect: "error",
    signal: AbortSignal.timeout(7000),
  });
  if (res.status === 404) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`Upstream HTTP ${res.status}`);
  }
  const rawText = await readBoundedText(res);
  let text = rawText;
  if (text.startsWith(")]}'")) {
    const nl = text.indexOf("\n");
    text = nl >= 0 ? text.slice(nl + 1) : text.slice(4);
  }
  return JSON.parse(text) as unknown;
}

function shortEmail(raw: unknown): string {
  if (typeof raw !== "string" || !raw) return "reviewer";
  return (raw.split("@", 1)[0] || "reviewer").slice(0, 64);
}

function getBrowserEntry(browsers: Record<string, unknown>, key: "ff" | "safari"): unknown {
  return key === "ff" ? browsers.ff : browsers.safari;
}

function parseSignal(browsers: Record<string, unknown>, key: "ff" | "safari"): LiveSignal | null {
  const br = getBrowserEntry(browsers, key);
  if (!br || typeof br !== "object") return null;
  const view = (br as Record<string, unknown>).view;
  if (!view || typeof view !== "object") return null;
  const v = view as Record<string, unknown>;
  const text = typeof v.text === "string" ? v.text.trim().slice(0, 80) : "";
  const url = sanitizeExternalUrl(v.url);
  if (!text && !url) return null;
  return { text: text || "No signal", url };
}

function indexGates(gatesRaw: unknown): Map<number, GateMeta> {
  const gateById = new Map<number, GateMeta>();
  const gates = (gatesRaw as { gates?: unknown[] } | null)?.gates;
  if (!Array.isArray(gates)) return gateById;
  for (const g of gates.slice(0, 48)) {
    if (!g || typeof g !== "object") continue;
    const obj = g as Record<string, unknown>;
    if (typeof obj.id !== "number") continue;
    gateById.set(obj.id, {
      type: typeof obj.gate_type === "number" ? obj.gate_type : 0,
      team: typeof obj.team_name === "string" ? obj.team_name.trim().slice(0, 64) : "Review",
      name: typeof obj.gate_name === "string" ? obj.gate_name.trim().slice(0, 64) : "Gate",
    });
  }
  return gateById;
}

function extractVoteItems(votesRaw: unknown, gateById: Map<number, GateMeta>): LiveActivityItem[] {
  const items: LiveActivityItem[] = [];
  const votes = (votesRaw as { votes?: unknown[] } | null)?.votes;
  if (!Array.isArray(votes)) return items;

  for (const v of votes.slice(-120)) {
    if (!v || typeof v !== "object") continue;
    const obj = v as Record<string, unknown>;
    const state = typeof obj.state === "number" ? obj.state : 0;
    const setOn = typeof obj.set_on === "string" ? obj.set_on.slice(0, 10) : "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(setOn)) continue;

    const gate = typeof obj.gate_id === "number" ? gateById.get(obj.gate_id) : undefined;
    if (gate && API_OWNER_GATE_TYPES.has(gate.type) && state === 5) {
      items.push({ date: setOn, kind: "lgtm", author: shortEmail(obj.set_by), text: `LGTM (${gate.name})` });
      continue;
    }
    const label = VOTE_LABELS.get(state);
    if (label) {
      items.push({
        date: setOn,
        kind: "gate",
        author: shortEmail(obj.set_by),
        text: `${gate?.team ?? "Review"}: ${label}`,
      });
    }
  }
  return items;
}

function extractCommentItems(commentsRaw: unknown): LiveActivityItem[] {
  const items: LiveActivityItem[] = [];
  const comments = (commentsRaw as { comments?: unknown[] } | null)?.comments;
  if (!Array.isArray(comments)) return items;

  for (const c of comments.slice(-120)) {
    if (!c || typeof c !== "object") continue;
    const obj = c as Record<string, unknown>;
    const content = typeof obj.content === "string" ? obj.content.trim() : "";
    const created = typeof obj.created === "string" ? obj.created.slice(0, 10) : "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(created) || !content || content === "Feature entry created") continue;
    if (content.startsWith('An "N/A"')) continue;
    items.push({ date: created, kind: "comment", author: shortEmail(obj.author), text: content.slice(0, 140) });
  }
  return items;
}

function extractBlinkDevUrls(stages: unknown[]): { stage: string; url: string }[] {
  const result: { stage: string; url: string }[] = [];
  const seen = new Set<string>();
  for (const s of stages) {
    if (result.length >= 8) break;
    if (!s || typeof s !== "object") continue;
    const so = s as Record<string, unknown>;
    const turl = sanitizeExternalUrl(so.intent_thread_url, GROUPS_ORIGIN);
    if (!turl || seen.has(turl)) continue;
    seen.add(turl);
    const stype = typeof so.stage_type === "number" ? so.stage_type : 0;
    result.push({ stage: STAGE_LABELS.get(stype) ?? "Intent", url: turl });
  }
  return result;
}

function truncateSummary(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (trimmed.length <= maxLen) return trimmed;
  const cut = trimmed.slice(0, maxLen);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > maxLen * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

export function buildFeatureDetailPayload(
  id: number,
  d: Record<string, unknown>,
  gatesRaw: unknown,
  votesRaw: unknown,
  commentsRaw: unknown,
): LiveFeatureDetail {
  const browsers = (d.browsers && typeof d.browsers === "object" ? d.browsers : {}) as Record<string, unknown>;
  const stages = Array.isArray(d.stages) ? d.stages : [];
  const tagRaw = typeof d.tag_review === "string" ? d.tag_review : "";
  const tagMatch = URL_RE.exec(tagRaw);

  const gateById = indexGates(gatesRaw);
  const recentActivity = [...extractVoteItems(votesRaw, gateById), ...extractCommentItems(commentsRaw)]
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 20);

  const explainerUrls: string[] = [];
  if (Array.isArray(d.explainer_links)) {
    for (const rawLink of d.explainer_links) {
      if (explainerUrls.length >= 3) break;
      const safe = sanitizeExternalUrl(rawLink);
      if (safe) explainerUrls.push(safe);
    }
  }

  return {
    id,
    summary: truncateSummary(d.summary, 500),
    specUrl: sanitizeExternalUrl(d.spec_link),
    explainerUrls,
    bugUrl: sanitizeExternalUrl(d.bug_url),
    tagReviewUrl: tagMatch ? sanitizeExternalUrl(tagMatch[0]) : null,
    blinkDevUrls: extractBlinkDevUrls(stages),
    signals: {
      firefox: parseSignal(browsers, "ff"),
      safari: parseSignal(browsers, "safari"),
    },
    recentActivity,
    source: "live",
  };
}

export function validateFeatureId(raw: string | null): string | null {
  if (!raw || !FEATURE_ID_RE.test(raw)) return null;
  const num = Number(raw);
  return Number.isSafeInteger(num) ? raw : null;
}

async function fetchUpstreamDetail(id: string): Promise<UpstreamOutcome> {
  activeUpstreamFetches++;
  try {
    const [detailRes, gatesRes, votesRes, commentsRes] = await Promise.allSettled([
      fetchChromeStatusJson(`/features/${id}`),
      fetchChromeStatusJson(`/features/${id}/gates`),
      fetchChromeStatusJson(`/features/${id}/votes`),
      fetchChromeStatusJson(`/features/${id}/approvals/comments`),
    ]);

    const detailRaw = detailRes.status === "fulfilled" ? detailRes.value : null;
    if (detailRes.status === "rejected") {
      return { status: 502 };
    }
    if (!detailRaw || typeof detailRaw !== "object") {
      pruneMap(notFoundCache, MAX_NEG_CACHE_ENTRIES, (exp) => exp <= Date.now());
      notFoundCache.set(id, Date.now() + NEG_CACHE_TTL_MS);
      return { status: 404 };
    }

    const gatesRaw = gatesRes.status === "fulfilled" ? gatesRes.value : null;
    const votesRaw = votesRes.status === "fulfilled" ? votesRes.value : null;
    const commentsRaw = commentsRes.status === "fulfilled" ? commentsRes.value : null;
    const degraded =
      gatesRes.status === "rejected" || votesRes.status === "rejected" || commentsRes.status === "rejected";

    const payload = buildFeatureDetailPayload(
      Number(id),
      detailRaw as Record<string, unknown>,
      gatesRaw,
      votesRaw,
      commentsRaw,
    );
    const ttlMs = degraded ? DEGRADED_TTL_MS : CACHE_TTL_MS;
    pruneMap(detailCache, MAX_CACHE_ENTRIES, (e) => e.expiresAt <= Date.now());
    detailCache.set(id, { expiresAt: Date.now() + ttlMs, payload });

    return { status: 200, payload, ttlSec: Math.floor(ttlMs / 1000) };
  } finally {
    activeUpstreamFetches--;
  }
}

export const GET: APIRoute = async ({ request, url }) => {
  const fetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    return jsonResponse({ error: "Cross-site requests are not allowed" }, 403, "no-store");
  }

  const id = validateFeatureId(url.searchParams.get("id"));
  if (!id) {
    return jsonResponse({ error: "Invalid feature id" }, 400, "no-store");
  }

  const known = getKnownFeatureIds();
  if (known && !known.has(id)) {
    return jsonResponse({ error: "Feature not found" }, 404, "public, max-age=3600");
  }

  const cached = readCachedDetail(id);
  if (cached) {
    return jsonResponse(cached.payload, 200, `public, max-age=${cached.ttlSec}`);
  }

  const negExp = notFoundCache.get(id);
  if (negExp && negExp > Date.now()) {
    return jsonResponse({ error: "Feature not found" }, 404, "public, max-age=60");
  }

  let job = inFlight.get(id);
  if (!job) {
    if (!allowUpstreamRequest()) {
      return jsonResponse({ error: "Too many requests" }, 429, "no-store", { "Retry-After": "15" });
    }
    job = fetchUpstreamDetail(id).finally(() => {
      inFlight.delete(id);
    });
    inFlight.set(id, job);
  }

  const outcome = await job;
  if (outcome.status === 200 && outcome.payload) {
    return jsonResponse(outcome.payload, 200, `public, max-age=${outcome.ttlSec ?? 60}`);
  }
  if (outcome.status === 404) {
    return jsonResponse({ error: "Feature not found" }, 404, "public, max-age=60");
  }
  return jsonResponse({ error: "Upstream ChromeStatus unavailable" }, 502, "no-store");
};

export const ALL: APIRoute = () =>
  jsonResponse({ error: "Method not allowed" }, 405, "no-store", { Allow: "GET, HEAD" });
