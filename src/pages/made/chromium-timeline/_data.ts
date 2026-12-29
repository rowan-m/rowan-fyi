import { matchCategoryOrLens } from "./_stories";
import type {
  CompactCorePayload,
  CompactEventsPayload,
  DatasetSlice,
  EventType,
  Feature,
  FeatureType,
  LiveActivityItem,
  LiveFeatureDetail,
  LiveSignal,
  LoadProgress,
  Milestone,
  StageEntry,
  StageKey,
  TimelineDataset,
  TimelineEvent,
  UrlState,
} from "./_types";

export const DAY_MS = 86_400_000;
export const MIN_RANGE_DATE = "2024-01-01";
export const MAX_RANGE_DATE = "2026-12-31";
const MIN_RANGE_MS = Date.parse(`${MIN_RANGE_DATE}T00:00:00Z`);
const MAX_RANGE_MS = Date.parse(`${MAX_RANGE_DATE}T00:00:00Z`);
const MAX_SLICE_SPAN_MS = 1461 * DAY_MS;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const FEATURE_ID_RE = /^[1-9]\d{0,15}$/;
const GITHUB_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export const STAGE_ORDER: readonly StageKey[] = [
  "incubating",
  "prototype",
  "origin_trial",
  "shipping",
  "approved",
  "shipped",
];

export const STAGE_INDEX_MAP: Readonly<Record<StageKey, number>> = {
  incubating: 0,
  prototype: 1,
  origin_trial: 2,
  shipping: 3,
  approved: 4,
  shipped: 5,
};

const STAGE_BY_IDX: readonly StageKey[] = STAGE_ORDER;
const EVENT_BY_IDX: readonly EventType[] = ["lgtm", "gate_review", "blink_dev", "github_issue", "github_comment"];
const FTYPE_BY_IDX: readonly FeatureType[] = ["new", "existing", "psa", "deprecation", "enterprise"];

export interface LineVisual {
  label: string;
  short: string;
  compact: string;
  colorDay: string;
  colorNight: string;
  hexDay: number;
  hexNight: number;
}

/** Human-readable 16-bit SNES circuit palette ordered top-to-bottom along Chromium's standard lifecycle. */
export const STAGE_LINES: Record<StageKey, LineVisual> = {
  incubating: {
    label: "Incubating",
    short: "Incubating",
    compact: "Incub.",
    colorDay: "#475569",
    colorNight: "#94A3B8",
    hexDay: 0x64748b,
    hexNight: 0x94a3b8,
  },
  prototype: {
    label: "Prototyping",
    short: "Prototyping",
    compact: "Proto",
    colorDay: "#036099",
    colorNight: "#38BDF8",
    hexDay: 0x0284c7,
    hexNight: 0x38bdf8,
  },
  origin_trial: {
    label: "Origin Trial",
    short: "Origin Trial",
    compact: "Trial",
    colorDay: "#B45309",
    colorNight: "#FBBF24",
    hexDay: 0xd97706,
    hexNight: 0xfbbf24,
  },
  shipping: {
    label: "Intent to Ship",
    short: "Intent to Ship",
    compact: "I2S",
    colorDay: "#B21818",
    colorNight: "#F87171",
    hexDay: 0xdc2626,
    hexNight: 0xf87171,
  },
  approved: {
    label: "Approved (3× LGTM)",
    short: "Approved",
    compact: "Appr.",
    colorDay: "#0F766E",
    colorNight: "#2DD4BF",
    hexDay: 0x0d9488,
    hexNight: 0x2dd4bf,
  },
  shipped: {
    label: "Shipped",
    short: "Shipped",
    compact: "Shipped",
    colorDay: "#146330",
    colorNight: "#4ADE80",
    hexDay: 0x15803d,
    hexNight: 0x4ade80,
  },
};

const NICE_DATE_FMT = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

const MONTH_YEAR_FMT = new Intl.DateTimeFormat("en-GB", {
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

const MONTHS_3 = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"] as const;

/** Yields to the main thread using `scheduler.yield()` with a `setTimeout` fallback. */
export async function yieldToMain(): Promise<void> {
  const win =
    typeof window !== "undefined" ? (window as Window & { scheduler?: { yield?: () => Promise<void> } }) : null;
  if (win?.scheduler?.yield) {
    await win.scheduler.yield();
    return;
  }
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

export function parseMs(iso: string | null | undefined): number {
  if (!iso) return Number.NaN;
  const s = iso.length === 10 ? `${iso}T00:00:00Z` : iso;
  return Date.parse(s);
}

export function msToDayOffset(baseMs: number, tMs: number): number {
  return (tMs - baseMs) / DAY_MS;
}

export function dayOffsetToMs(baseMs: number, offset: number): number {
  return baseMs + offset * DAY_MS;
}

export function formatIsoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function formatNiceDate(ms: number): string {
  return NICE_DATE_FMT.format(ms);
}

export function formatMonthYearUpper(ms: number): string {
  return MONTH_YEAR_FMT.format(ms).toUpperCase();
}

export function formatShortMon3(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCDate()} ${MONTHS_3[d.getUTCMonth()]}`;
}

export function formatKb(bytes: number): string {
  return `${(bytes / 1024).toFixed(0)} KB`;
}

export function normalizeSafeUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 512) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    if (parsed.username || parsed.password) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export function isSafeHttpUrl(url: string | null | undefined): url is string {
  return normalizeSafeUrl(url) !== null;
}

function parseClampedDateParam(raw: string | null, fallback: string): { iso: string; ms: number } {
  if (raw && ISO_DATE_RE.test(raw)) {
    const ms = parseMs(raw);
    if (Number.isFinite(ms)) {
      const clamped = Math.max(MIN_RANGE_MS, Math.min(MAX_RANGE_MS, ms));
      return { iso: formatIsoDate(clamped), ms: clamped };
    }
  }
  return { iso: fallback, ms: parseMs(fallback) };
}

export function readUrlState(defaultStart = "2026-01-01", defaultEnd = "2026-12-29"): UrlState {
  const params = new URLSearchParams(window.location.search);
  let s = parseClampedDateParam(params.get("start"), defaultStart);
  let e = parseClampedDateParam(params.get("end"), defaultEnd);
  if (s.ms >= e.ms) {
    s = { iso: defaultStart, ms: parseMs(defaultStart) };
    e = { iso: defaultEnd, ms: parseMs(defaultEnd) };
  }

  const rawFid = params.get("feature");
  let featureId: number | null = null;
  if (rawFid && FEATURE_ID_RE.test(rawFid)) {
    const parsed = Number(rawFid);
    if (Number.isSafeInteger(parsed)) featureId = parsed;
  }

  const category = params.get("cat") || "all";
  const rawAt = params.get("at");
  const at = rawAt && ISO_DATE_RE.test(rawAt) && Number.isFinite(parseMs(rawAt)) ? rawAt : null;
  const view = params.get("view") === "flat" ? "flat" : "3d";
  const rawTheme = params.get("theme");
  const theme = rawTheme === "night" || rawTheme === "day" ? rawTheme : null;
  const dinoGame = params.get("dino") === "play";
  return { start: s.iso, end: e.iso, featureId, category, at, view, theme, dinoGame };
}

export function writeUrlState(
  { start, end, featureId, category, view, theme }: UrlState,
  defaultRange?: { start: string; end: string },
): void {
  const params = new URLSearchParams();
  const isDefaultDates = Boolean(defaultRange && start === defaultRange.start && end === defaultRange.end);
  if (!isDefaultDates) {
    if (start) params.set("start", start);
    if (end) params.set("end", end);
  }
  if (featureId) params.set("feature", String(featureId));
  if (category && category !== "all") params.set("cat", category);
  if (view === "flat") params.set("view", "flat");
  if (theme === "night" || theme === "day") params.set("theme", theme);
  const qs = params.toString();
  const next = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
  try {
    window.history.replaceState(null, "", next);
  } catch {
    // Ignore SecurityError in opaque/sandboxed contexts
  }
}

async function fetchJsonWithProgress<T>(
  url: string,
  uncompressedEstBytes: number,
  onBytes: (loaded: number, total: number) => void,
): Promise<T> {
  const res = await fetch(url, { credentials: "same-origin", signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  const isEncoded = Boolean(res.headers.get("content-encoding"));
  const headerLen = Number(res.headers.get("content-length") || "0");
  // When gzip/br encoded, Content-Length is compressed bytes while reader yields decompressed bytes.
  const estimatedTotal = !isEncoded && headerLen > 0 ? headerLen : uncompressedEstBytes;

  if (!res.body) {
    const text = await res.text();
    onBytes(text.length, text.length);
    return JSON.parse(text) as T;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      loaded += value.byteLength;
      text += decoder.decode(value, { stream: true });
      onBytes(loaded, Math.max(estimatedTotal, loaded));
    }
  }
  text += decoder.decode();
  return JSON.parse(text) as T;
}

function reconcileShippedStage(
  recMilestone: number | undefined,
  stages: StageEntry[],
  milestoneByNum: ReadonlyMap<number, Milestone>,
): number | null {
  const shippedStage = stages.find((s) => s.stage === "shipped") ?? null;
  if (!shippedStage) return null;

  const recM = recMilestone ?? null;
  const stM = shippedStage.milestone;
  let shippedMilestone: number | null;
  if (recM !== null && stM !== null && recM !== stM) {
    const recInfo = milestoneByNum.get(recM);
    const stInfo = milestoneByNum.get(stM);
    const stCloser = Boolean(
      stInfo &&
      (!recInfo || Math.abs(shippedStage.day - stInfo.stableDay) < Math.abs(shippedStage.day - recInfo.stableDay)),
    );
    shippedMilestone = stCloser ? stM : recM;
  } else {
    shippedMilestone = recM ?? stM ?? null;
  }
  shippedStage.milestone = shippedMilestone;

  // Reconcile retroactively logged shipped dates with the actual Chrome release stable date
  const mInfo = shippedMilestone !== null ? milestoneByNum.get(shippedMilestone) : undefined;
  if (mInfo && Math.abs(shippedStage.day - mInfo.stableDay) > 2) {
    const alignedDate = formatIsoDate(mInfo.stableMs);
    shippedStage.day = mInfo.stableDay;
    shippedStage.tMs = mInfo.stableMs;
    shippedStage.date = alignedDate;
    for (const st of stages) {
      if (st.day > mInfo.stableDay) {
        st.day = mInfo.stableDay;
        st.tMs = mInfo.stableMs;
        st.date = alignedDate;
      }
    }
  }
  return shippedMilestone;
}

export function hydrateCompactData(
  core: CompactCorePayload,
  eventsPayload: CompactEventsPayload | null,
): TimelineDataset {
  const baseMs = parseMs(core.base);

  const milestones: Milestone[] = core.ms.map(([mstone, , stableOff, cadenceDays]) => ({
    mstone,
    stableMs: dayOffsetToMs(baseMs, stableOff),
    stableDay: stableOff,
    cadenceDays,
  }));
  const milestoneByNum = new Map<number, Milestone>(milestones.map((m) => [m.mstone, m]));

  const eventsByFid = new Map<number, CompactEventsPayload["e"][number][1]>();
  if (eventsPayload) {
    for (const [fid, tuples] of eventsPayload.e) {
      eventsByFid.set(fid, tuples);
    }
  }

  const features: Feature[] = core.f.map((rec) => {
    const stages: StageEntry[] = rec.s
      .map((tuple) => {
        const stage = STAGE_BY_IDX[tuple[0]] ?? "incubating";
        const day = tuple[1];
        const tMs = dayOffsetToMs(baseMs, day);
        const milestone = tuple.length >= 3 && typeof tuple[2] === "number" ? tuple[2] : null;
        return { stage, date: formatIsoDate(tMs), tMs, day, milestone };
      })
      .sort((a, b) => a.tMs - b.tMs);

    const rawEvents = eventsByFid.get(rec.i) ?? [];
    const events: TimelineEvent[] = rawEvents
      .map((tuple) => {
        const day = tuple[0];
        const tMs = dayOffsetToMs(baseMs, day);
        const type = EVENT_BY_IDX[tuple[1]] ?? "gate_review";
        const count = tuple.length >= 3 && typeof tuple[2] === "number" ? tuple[2] : 1;
        return { tMs, day, type, count };
      })
      .sort((a, b) => a.tMs - b.tMs);

    const shippedStage = stages.find((s) => s.stage === "shipped") ?? null;
    const targetMilestone = rec.m ?? null;
    const shippedMilestone = reconcileShippedStage(rec.m, stages, milestoneByNum);

    const firstStage = stages[0];
    const firstMs = firstStage ? firstStage.tMs : baseMs;
    const firstDay = firstStage ? firstStage.day : 0;
    const lastStageMs = stages.length ? stages[stages.length - 1].tMs : firstMs;
    const lastEventMs = events.length ? events[events.length - 1].tMs : firstMs;
    const [lgtms, gateReviews, blinkDevReplies, githubTotal] = rec.k;

    let githubUrl: string | null = null;
    if (rec.g && GITHUB_SLUG_RE.test(rec.g)) githubUrl = `https://github.com/${rec.g}`;
    else if (rec.u) githubUrl = normalizeSafeUrl(rec.u);

    return {
      id: rec.i,
      name: rec.n,
      category: core.cats[rec.c] ?? "Miscellaneous",
      featureType: FTYPE_BY_IDX[rec.t] ?? "new",
      targetMilestone,
      shippedMilestone,
      shippedDate: shippedStage ? shippedStage.date : null,
      shippedMs: shippedStage ? shippedStage.tMs : null,
      shippedDay: shippedStage ? shippedStage.day : null,
      currentStage: stages.length ? stages[stages.length - 1].stage : "incubating",
      firstMs,
      firstDay,
      firstDate: formatIsoDate(firstMs),
      lastActiveMs: Math.max(firstMs, lastStageMs, lastEventMs),
      stages,
      events,
      counts: {
        lgtms,
        gateReviews,
        blinkDevReplies,
        githubTotal,
        totalActivity: lgtms + gateReviews + blinkDevReplies + githubTotal,
      },
      chromestatusUrl: `https://chromestatus.com/feature/${rec.i}`,
      blinkDevUrl: normalizeSafeUrl(rec.b),
      githubUrl,
    };
  });

  const featureById = new Map<number, Feature>(features.map((f) => [f.id, f]));
  const categories = core.cats.toSorted((a, b) => a.localeCompare(b));

  return {
    baseMs,
    defaultRange: core.range,
    milestones,
    features,
    featureById,
    categories,
  };
}

let loadedDatasetPromise: Promise<TimelineDataset> | null = null;

/** Loads `core.json` and `events.json` concurrently (zero external blocking fetches). */
export function loadTimelineProgressive(onProgress: (p: LoadProgress) => void): Promise<TimelineDataset> {
  if (loadedDatasetPromise) return loadedDatasetPromise;

  const p = (async () => {
    const coreEst = 141_000;
    const eventsEst = 141_000;
    let coreLoaded = 0;
    let coreTotal = coreEst;
    let evLoaded = 0;
    let evTotal = eventsEst;

    const emitNetProgress = () => {
      const loaded = coreLoaded + evLoaded;
      const total = coreTotal + evTotal;
      const frac = Math.min(1, loaded / Math.max(1, total));
      onProgress({
        percent: Math.round(8 + frac * 64),
        label: "Step 1/2 · Loading 2026 ChromeStatus data",
        detail: `${formatKb(loaded)} / ${formatKb(total)}`,
      });
    };

    emitNetProgress();

    const [core, eventsPayload] = await Promise.all([
      fetchJsonWithProgress<CompactCorePayload>("/data/chromium-timeline/core.json", coreEst, (l, t) => {
        coreLoaded = l;
        coreTotal = t;
        emitNetProgress();
      }),
      fetchJsonWithProgress<CompactEventsPayload>("/data/chromium-timeline/events.json", eventsEst, (l, t) => {
        evLoaded = l;
        evTotal = t;
        emitNetProgress();
      }),
    ]);

    onProgress({
      percent: 78,
      label: "Step 2/2 · Building circuit & seasonal map",
      detail: `${core.f.length} features`,
    });
    await yieldToMain();

    return hydrateCompactData(core, eventsPayload);
  })().catch((err: unknown) => {
    loadedDatasetPromise = null;
    throw err;
  });

  loadedDatasetPromise = p;
  return p;
}

const liveDetailCache = new Map<number, Promise<LiveFeatureDetail>>();

function parseLiveSignal(raw: unknown): LiveSignal | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const text = typeof obj.text === "string" ? obj.text : "";
  const url = typeof obj.url === "string" ? normalizeSafeUrl(obj.url) : null;
  return text || url ? { text: text || "No signal", url } : null;
}

function parseBlinkDevUrls(raw: unknown): { stage: string; url: string }[] {
  const result: { stage: string; url: string }[] = [];
  if (!Array.isArray(raw)) return result;
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const safe = typeof rec.url === "string" ? normalizeSafeUrl(rec.url) : null;
    if (safe) result.push({ stage: typeof rec.stage === "string" ? rec.stage : "Intent", url: safe });
  }
  return result;
}

function parseExplainerUrls(raw: unknown): string[] {
  const result: string[] = [];
  if (!Array.isArray(raw)) return result;
  for (const u of raw) {
    const safe = typeof u === "string" ? normalizeSafeUrl(u) : null;
    if (safe) result.push(safe);
  }
  return result;
}

function parseRecentActivity(raw: unknown): LiveActivityItem[] {
  const result: LiveActivityItem[] = [];
  if (!Array.isArray(raw)) return result;
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.date !== "string" || typeof rec.text !== "string") continue;
    const kind = rec.kind === "lgtm" || rec.kind === "gate" || rec.kind === "comment" ? rec.kind : "comment";
    const author = typeof rec.author === "string" ? rec.author : "reviewer";
    result.push({ date: rec.date, kind, author, text: rec.text });
  }
  return result;
}

function parseLiveDetailResponse(raw: unknown, fallback: LiveFeatureDetail): LiveFeatureDetail {
  if (!raw || typeof raw !== "object") return fallback;
  const d = raw as Record<string, unknown>;
  const signals = (d.signals && typeof d.signals === "object" ? d.signals : {}) as Record<string, unknown>;
  const blinkDevUrls = parseBlinkDevUrls(d.blinkDevUrls);
  return {
    id: fallback.id,
    summary: typeof d.summary === "string" ? d.summary : "",
    specUrl: typeof d.specUrl === "string" ? normalizeSafeUrl(d.specUrl) : null,
    explainerUrls: parseExplainerUrls(d.explainerUrls),
    bugUrl: typeof d.bugUrl === "string" ? normalizeSafeUrl(d.bugUrl) : null,
    tagReviewUrl: typeof d.tagReviewUrl === "string" ? normalizeSafeUrl(d.tagReviewUrl) : null,
    blinkDevUrls: blinkDevUrls.length ? blinkDevUrls : fallback.blinkDevUrls,
    signals: {
      firefox: parseLiveSignal(signals.firefox),
      safari: parseLiveSignal(signals.safari),
    },
    recentActivity: parseRecentActivity(d.recentActivity),
    source: "live",
  };
}

export function loadLiveFeatureDetail(feature: Feature): Promise<LiveFeatureDetail> {
  const existing = liveDetailCache.get(feature.id);
  if (existing) return existing;

  const p = (async (): Promise<LiveFeatureDetail> => {
    const fallback: LiveFeatureDetail = {
      id: feature.id,
      summary: "",
      specUrl: null,
      explainerUrls: [],
      bugUrl: null,
      tagReviewUrl: null,
      blinkDevUrls: feature.blinkDevUrl ? [{ stage: "Intent", url: feature.blinkDevUrl }] : [],
      signals: { firefox: null, safari: null },
      recentActivity: [],
      source: "fallback",
    };

    try {
      const res = await fetch(`/made/chromium-timeline/feature.json?id=${encodeURIComponent(String(feature.id))}`, {
        credentials: "omit",
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) {
        liveDetailCache.delete(feature.id);
        return fallback;
      }
      const parsed = parseLiveDetailResponse(await res.json(), fallback);
      if (parsed.source !== "live") liveDetailCache.delete(feature.id);
      return parsed;
    } catch {
      liveDetailCache.delete(feature.id);
      return fallback;
    }
  })();

  liveDetailCache.set(feature.id, p);
  return p;
}

export function sliceDataset(
  data: TimelineDataset,
  rawStartMs: number,
  rawEndMs: number,
  category = "all",
): DatasetSlice {
  const safeStart = Number.isFinite(rawStartMs)
    ? Math.max(MIN_RANGE_MS, Math.min(MAX_RANGE_MS, rawStartMs))
    : parseMs(data.defaultRange.start);
  const rawSafeEnd = Number.isFinite(rawEndMs)
    ? Math.max(MIN_RANGE_MS, Math.min(MAX_RANGE_MS, rawEndMs))
    : parseMs(data.defaultRange.end);
  const startMs = safeStart < rawSafeEnd ? safeStart : parseMs(data.defaultRange.start);
  const endMs = Math.min(
    startMs + MAX_SLICE_SPAN_MS,
    safeStart < rawSafeEnd ? rawSafeEnd : parseMs(data.defaultRange.end),
  );

  const milestones = data.milestones.filter(
    (m) => m.stableMs >= startMs - 14 * DAY_MS && m.stableMs <= endMs + 14 * DAY_MS,
  );
  const inRangeMilestones = data.milestones.filter((m) => m.stableMs >= startMs && m.stableMs <= endMs);
  const firstAtOrAfterStart = data.milestones.find((m) => m.stableMs >= startMs);
  const minValidMstone =
    inRangeMilestones.length > 0
      ? Math.min(...inRangeMilestones.map((m) => m.mstone))
      : (firstAtOrAfterStart?.mstone ?? 0);

  const features = data.features.filter((f) => {
    if (!matchCategoryOrLens(f, category)) return false;
    if (f.firstMs > endMs) return false;
    if (f.shippedMs !== null && f.shippedMs < startMs) return false;
    if (f.shippedMilestone !== null && minValidMstone > 0 && f.shippedMilestone < minValidMstone) return false;
    return f.lastActiveMs >= startMs;
  });

  const allEvents: TimelineEvent[] = [];
  for (const f of features) {
    for (const ev of f.events) {
      if (ev.tMs >= startMs && ev.tMs <= endMs) allEvents.push(ev);
    }
  }
  allEvents.sort((a, b) => a.tMs - b.tMs);

  return {
    baseMs: data.baseMs,
    startDay: msToDayOffset(data.baseMs, startMs),
    endDay: msToDayOffset(data.baseMs, endMs),
    milestones,
    features,
    allEvents,
  };
}

export function getStageAtTime(feature: Feature, tMs: number): StageKey | null {
  if (!feature.stages.length || tMs < feature.stages[0].tMs) return null;
  let current: StageKey = feature.stages[0].stage;
  for (let i = 1; i < feature.stages.length; i++) {
    if (feature.stages[i].tMs <= tMs) current = feature.stages[i].stage;
    else break;
  }
  return current;
}

export function getMilestoneAtTime(milestones: readonly Milestone[], tMs: number): Milestone | null {
  let active: Milestone | null = null;
  for (const m of milestones) {
    if (m.stableMs <= tMs) active = m;
    else break;
  }
  return active;
}
