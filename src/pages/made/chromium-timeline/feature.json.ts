export const prerender = false;

import type { APIRoute } from "astro";
import type { LiveActivityItem, LiveFeatureDetail, LiveSignal } from "./_types";

const FEATURE_ID_RE = /^\d{1,20}$/;
const URL_RE = /https?:\/\/[^\s),;]+/;
const CACHE_TTL_MS = 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 256;
const API_OWNER_GATE_TYPES = new Set([1, 2, 3, 4, 5]);
const JSON_CONTENT_TYPE = "application/json";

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

const detailCache = new Map<string, CacheEntry>();

function pruneCache(): void {
  const now = Date.now();
  for (const [key, entry] of detailCache) {
    if (entry.expiresAt <= now) detailCache.delete(key);
  }
  while (detailCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = detailCache.keys().next().value;
    if (!oldest) break;
    detailCache.delete(oldest);
  }
}

async function fetchChromeStatusJson(path: string): Promise<unknown> {
  const res = await fetch(`https://chromestatus.com/api/v0${path}`, {
    headers: { Accept: JSON_CONTENT_TYPE, "User-Agent": "rowan.fyi/chromium-timeline" },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return null;
  let text = await res.text();
  if (text.startsWith(")]}'")) {
    const nl = text.indexOf("\n");
    text = nl >= 0 ? text.slice(nl + 1) : text.slice(4);
  }
  return JSON.parse(text) as unknown;
}

function shortEmail(raw: unknown): string {
  if (typeof raw !== "string" || !raw) return "reviewer";
  return raw.split("@", 1)[0] || "reviewer";
}

function parseSignal(browsers: Record<string, unknown>, key: string): LiveSignal | null {
  const br = browsers[key];
  if (!br || typeof br !== "object") return null;
  const view = (br as Record<string, unknown>).view;
  if (!view || typeof view !== "object") return null;
  const v = view as Record<string, unknown>;
  const text = typeof v.text === "string" ? v.text : "";
  const url = typeof v.url === "string" && v.url.startsWith("http") ? v.url : null;
  if (!text && !url) return null;
  return { text: text || "No signal", url };
}

function indexGates(gatesRaw: unknown): Map<number, GateMeta> {
  const gateById = new Map<number, GateMeta>();
  const gates = (gatesRaw as { gates?: unknown[] } | null)?.gates;
  if (!Array.isArray(gates)) return gateById;
  for (const g of gates) {
    if (!g || typeof g !== "object") continue;
    const obj = g as Record<string, unknown>;
    if (typeof obj.id !== "number") continue;
    gateById.set(obj.id, {
      type: typeof obj.gate_type === "number" ? obj.gate_type : 0,
      team: typeof obj.team_name === "string" ? obj.team_name : "Review",
      name: typeof obj.gate_name === "string" ? obj.gate_name : "Gate",
    });
  }
  return gateById;
}

function extractVoteItems(votesRaw: unknown, gateById: Map<number, GateMeta>): LiveActivityItem[] {
  const items: LiveActivityItem[] = [];
  const votes = (votesRaw as { votes?: unknown[] } | null)?.votes;
  if (!Array.isArray(votes)) return items;

  for (const v of votes) {
    if (!v || typeof v !== "object") continue;
    const obj = v as Record<string, unknown>;
    const state = typeof obj.state === "number" ? obj.state : 0;
    const setOn = typeof obj.set_on === "string" ? obj.set_on.slice(0, 10) : "";
    if (!setOn) continue;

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

  for (const c of comments) {
    if (!c || typeof c !== "object") continue;
    const obj = c as Record<string, unknown>;
    const content = typeof obj.content === "string" ? obj.content.trim() : "";
    const created = typeof obj.created === "string" ? obj.created.slice(0, 10) : "";
    if (!created || !content || content === "Feature entry created" || content.startsWith('An "N/A"')) continue;
    items.push({ date: created, kind: "comment", author: shortEmail(obj.author), text: content.slice(0, 140) });
  }
  return items;
}

function extractBlinkDevUrls(stages: unknown[]): { stage: string; url: string }[] {
  const result: { stage: string; url: string }[] = [];
  const seen = new Set<string>();
  for (const s of stages) {
    if (!s || typeof s !== "object") continue;
    const so = s as Record<string, unknown>;
    const turl = typeof so.intent_thread_url === "string" ? so.intent_thread_url.trim() : "";
    if (!turl.startsWith("https://groups.google.com/") || seen.has(turl)) continue;
    seen.add(turl);
    const stype = typeof so.stage_type === "number" ? so.stage_type : 0;
    result.push({ stage: STAGE_LABELS.get(stype) ?? "Intent", url: turl });
  }
  return result;
}

function buildFeatureDetailPayload(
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

  return {
    id,
    summary: typeof d.summary === "string" ? d.summary.trim().slice(0, 500) : "",
    blinkComponents: Array.isArray(d.blink_components)
      ? d.blink_components.filter((x): x is string => typeof x === "string")
      : [],
    starCount: typeof d.star_count === "number" ? d.star_count : 0,
    specUrl: typeof d.spec_link === "string" && d.spec_link.startsWith("http") ? d.spec_link : null,
    explainerUrls: Array.isArray(d.explainer_links)
      ? d.explainer_links.filter((x): x is string => typeof x === "string" && x.startsWith("http")).slice(0, 3)
      : [],
    bugUrl: typeof d.bug_url === "string" && d.bug_url.startsWith("http") ? d.bug_url : null,
    tagReviewUrl: tagMatch ? tagMatch[0] : null,
    blinkDevUrls: extractBlinkDevUrls(stages),
    signals: {
      firefox: parseSignal(browsers, "ff"),
      safari: parseSignal(browsers, "safari"),
      webdev: parseSignal(browsers, "webdev"),
      baseline: null,
    },
    recentActivity,
    source: "live",
  };
}

export function validateFeatureId(raw: string | null): string | null {
  if (!raw || !FEATURE_ID_RE.test(raw)) return null;
  return raw;
}

export const GET: APIRoute = async ({ url }) => {
  const id = validateFeatureId(url.searchParams.get("id"));
  if (!id) {
    return new Response(JSON.stringify({ error: "Invalid feature id" }), {
      status: 400,
      headers: { "Content-Type": JSON_CONTENT_TYPE, "Cache-Control": "no-store" },
    });
  }

  const cached = detailCache.get(id);
  if (cached && cached.expiresAt > Date.now()) {
    return new Response(JSON.stringify(cached.payload), {
      status: 200,
      headers: { "Content-Type": JSON_CONTENT_TYPE, "Cache-Control": "public, max-age=3600" },
    });
  }

  try {
    const [detailRaw, gatesRaw, votesRaw, commentsRaw] = await Promise.all([
      fetchChromeStatusJson(`/features/${id}`),
      fetchChromeStatusJson(`/features/${id}/gates`),
      fetchChromeStatusJson(`/features/${id}/votes`),
      fetchChromeStatusJson(`/features/${id}/approvals/comments`),
    ]);

    if (!detailRaw || typeof detailRaw !== "object") {
      return new Response(JSON.stringify({ error: "Feature not found" }), {
        status: 404,
        headers: { "Content-Type": JSON_CONTENT_TYPE, "Cache-Control": "no-store" },
      });
    }

    const payload = buildFeatureDetailPayload(
      Number(id),
      detailRaw as Record<string, unknown>,
      gatesRaw,
      votesRaw,
      commentsRaw,
    );
    pruneCache();
    detailCache.set(id, { expiresAt: Date.now() + CACHE_TTL_MS, payload });

    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "Content-Type": JSON_CONTENT_TYPE, "Cache-Control": "public, max-age=3600" },
    });
  } catch {
    return new Response(JSON.stringify({ error: "Upstream ChromeStatus unavailable" }), {
      status: 502,
      headers: { "Content-Type": JSON_CONTENT_TYPE, "Cache-Control": "no-store" },
    });
  }
};
