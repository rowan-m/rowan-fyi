import type {
  AdoptionData,
  CompactCorePayload,
  CompactEventsPayload,
  DatasetSlice,
  EventType,
  Feature,
  FeatureType,
  LiveFeatureDetail,
  LoadProgress,
  Milestone,
  StageEntry,
  StageKey,
  TimelineDataset,
  TimelineEvent,
  UrlState,
} from "./_types";

export const DAY_MS = 86_400_000;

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
  colorDay: string;
  colorNight: string;
  hexDay: number;
  hexNight: number;
}

/** Flat London Underground inspired line palette for daylight Chrome Dino paper & Dino Night mode. */
export const STAGE_LINES: Record<StageKey, LineVisual> = {
  origin_trial: {
    label: "Origin Trial (I2E)",
    short: "OT / I2E",
    colorDay: "#EE7C0E",
    colorNight: "#F59E0B",
    hexDay: 0xee7c0e,
    hexNight: 0xf59e0b,
  },
  incubating: {
    label: "Incubating",
    short: "Incubate",
    colorDay: "#757575",
    colorNight: "#9E9E9E",
    hexDay: 0x757575,
    hexNight: 0x9e9e9e,
  },
  prototype: {
    label: "Prototype (I2P)",
    short: "I2P",
    colorDay: "#0098D4",
    colorNight: "#38BDF8",
    hexDay: 0x0098d4,
    hexNight: 0x38bdf8,
  },
  shipping: {
    label: "I2S Sent (Review)",
    short: "I2S Sent",
    colorDay: "#E32017",
    colorNight: "#F87171",
    hexDay: 0xe32017,
    hexNight: 0xf87171,
  },
  approved: {
    label: "I2S Approved (3× LGTM)",
    short: "Approved",
    colorDay: "#009688",
    colorNight: "#2DD4BF",
    hexDay: 0x009688,
    hexNight: 0x2dd4bf,
  },
  shipped: {
    label: "Shipped (Live)",
    short: "Shipped",
    colorDay: "#00782A",
    colorNight: "#34D399",
    hexDay: 0x00782a,
    hexNight: 0x34d399,
  },
};

export interface EventVisual {
  label: string;
  short: string;
  colorDay: string;
  colorNight: string;
  hexDay: number;
  hexNight: number;
}

export const EVENT_VISUALS: Record<EventType, EventVisual> = {
  lgtm: {
    label: "API Owner LGTM",
    short: "LGTM",
    colorDay: "#00782A",
    colorNight: "#34D399",
    hexDay: 0x00782a,
    hexNight: 0x34d399,
  },
  gate_review: {
    label: "Gate Review",
    short: "Gate",
    colorDay: "#535353",
    colorNight: "#BDBDBD",
    hexDay: 0x535353,
    hexNight: 0xbdbdbd,
  },
  blink_dev: {
    label: "blink-dev Reply",
    short: "blink-dev",
    colorDay: "#003688",
    colorNight: "#60A5FA",
    hexDay: 0x003688,
    hexNight: 0x60a5fa,
  },
  github_issue: {
    label: "GitHub Issue / PR",
    short: "GitHub",
    colorDay: "#C96A00",
    colorNight: "#FBBF24",
    hexDay: 0xc96a00,
    hexNight: 0xfbbf24,
  },
  github_comment: {
    label: "GitHub Comment",
    short: "GH Note",
    colorDay: "#C96A00",
    colorNight: "#FBBF24",
    hexDay: 0xc96a00,
    hexNight: 0xfbbf24,
  },
};

export interface DatePreset {
  id: string;
  label: string;
  start: string;
  end: string;
}

export const DATE_PRESETS: readonly DatePreset[] = [
  { id: "2026", label: "2026 Year in Review", start: "2026-01-01", end: "2026-12-28" },
  { id: "2026-h2", label: "H2 2026 (2-Week Shift)", start: "2026-07-01", end: "2026-12-28" },
  { id: "2026-h1", label: "H1 2026 (4-Week Cadence)", start: "2026-01-01", end: "2026-06-30" },
  { id: "2025-2026", label: "2025–2026 Two-Year View", start: "2025-01-01", end: "2026-12-28" },
];

/** Modern Web Guidance `break-up-long-tasks`: yields to main thread using scheduler.yield() with setTimeout fallback. */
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
  return new Date(ms).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

const MONTHS_3 = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"] as const;

export function formatShortMon3(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCDate()} ${MONTHS_3[d.getUTCMonth()]}`;
}

export function formatPct(pct: number | null | undefined): string {
  if (pct == null || Number.isNaN(pct)) return "—";
  if (pct >= 10) return `${pct.toFixed(1)}%`;
  if (pct >= 1) return `${pct.toFixed(2)}%`;
  if (pct >= 0.01) return `${pct.toFixed(3)}%`;
  return `${pct.toFixed(4)}%`;
}

export function formatKb(bytes: number): string {
  return `${(bytes / 1024).toFixed(0)} KB`;
}

export function isSafeHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function readUrlState(defaultStart = "2026-01-01", defaultEnd = "2026-12-28"): UrlState {
  const params = new URLSearchParams(window.location.search);
  const start = params.get("start") || defaultStart;
  const end = params.get("end") || defaultEnd;
  const rawFid = params.get("feature");
  const parsedFid = rawFid ? Number(rawFid) : Number.NaN;
  const featureId = Number.isFinite(parsedFid) ? parsedFid : null;
  const category = params.get("cat") || "all";
  const rawAt = params.get("at");
  const at = rawAt && /^\d{4}-\d{2}-\d{2}$/.test(rawAt) ? rawAt : null;
  const view = params.get("view") === "flat" ? "flat" : "3d";
  const theme = params.get("theme") === "night" ? "night" : "day";
  return { start, end, featureId, category, at, view, theme };
}

export function writeUrlState({ start, end, featureId, category }: UrlState): void {
  const params = new URLSearchParams();
  if (start) params.set("start", start);
  if (end) params.set("end", end);
  if (featureId) params.set("feature", String(featureId));
  if (category && category !== "all") params.set("cat", category);
  const qs = params.toString();
  const next = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
  window.history.replaceState(null, "", next);
}

async function fetchJsonWithProgress<T>(
  url: string,
  fallbackBytes: number,
  onBytes: (loaded: number, total: number) => void,
): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  const headerLen = Number(res.headers.get("content-length") || "0");
  const estimatedTotal = headerLen > 0 ? headerLen : fallbackBytes;

  if (!res.body) {
    const text = await res.text();
    onBytes(text.length, text.length);
    return JSON.parse(text) as T;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      onBytes(loaded, Math.max(estimatedTotal, loaded));
    }
  }

  const merged = new Uint8Array(loaded);
  let pos = 0;
  for (const chunk of chunks) {
    merged.set(chunk, pos);
    pos += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(merged)) as T;
}

async function fetchLiveMilestones(baseMs: number): Promise<Milestone[] | null> {
  try {
    const res = await fetch("https://chromiumdash.appspot.com/fetch_milestone_schedule?mstone=132&n=32", {
      signal: AbortSignal.timeout(5500),
    });
    if (!res.ok) return null;
    const raw = (await res.json()) as {
      mstones?: { mstone?: number; branch_point?: string; stable_date?: string }[];
    };
    const list = (raw.mstones ?? [])
      .filter(
        (m): m is { mstone: number; branch_point?: string; stable_date: string } =>
          typeof m.mstone === "number" && typeof m.stable_date === "string" && m.stable_date.length >= 10,
      )
      .sort((a, b) => a.mstone - b.mstone);
    if (!list.length) return null;

    return list.map((m, idx) => {
      const stable = m.stable_date.slice(0, 10);
      const branch = typeof m.branch_point === "string" ? m.branch_point.slice(0, 10) : null;
      const stableMs = parseMs(stable);
      const branchMs = branch ? parseMs(branch) : Number.NaN;
      const prevMs = idx > 0 ? parseMs(list[idx - 1].stable_date.slice(0, 10)) : stableMs - 28 * DAY_MS;
      const cadenceDays = Math.max(7, Math.round((stableMs - prevMs) / DAY_MS));
      return {
        mstone: m.mstone,
        branch,
        stable,
        branchMs,
        stableMs,
        branchDay: branch ? msToDayOffset(baseMs, branchMs) : Number.NaN,
        stableDay: msToDayOffset(baseMs, stableMs),
        cadenceDays,
      };
    });
  } catch {
    return null;
  }
}

export function hydrateCompactData(
  core: CompactCorePayload,
  eventsPayload: CompactEventsPayload | null,
  liveMilestones: Milestone[] | null,
): TimelineDataset {
  const baseMs = parseMs(core.base);

  const milestones: Milestone[] =
    liveMilestones && liveMilestones.length > 0
      ? liveMilestones
      : core.ms.map(([mstone, branchOff, stableOff, cadenceDays]) => {
          const stableMs = dayOffsetToMs(baseMs, stableOff);
          const branchMs = branchOff === null ? Number.NaN : dayOffsetToMs(baseMs, branchOff);
          return {
            mstone,
            branch: branchOff === null ? null : formatIsoDate(branchMs),
            stable: formatIsoDate(stableMs),
            branchMs,
            stableMs,
            branchDay: branchOff ?? Number.NaN,
            stableDay: stableOff,
            cadenceDays,
          };
        });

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
      .map((tuple, idx) => {
        const day = tuple[0];
        const tMs = dayOffsetToMs(baseMs, day);
        const type = EVENT_BY_IDX[tuple[1]] ?? "gate_review";
        const count = tuple.length >= 3 && typeof tuple[2] === "number" ? tuple[2] : 1;
        return {
          id: `${rec.i}-${idx}`,
          featureId: rec.i,
          featureName: rec.n,
          tMs,
          day,
          date: formatIsoDate(tMs),
          type,
          count,
        };
      })
      .sort((a, b) => a.tMs - b.tMs);

    let adoption: AdoptionData | null = null;
    if (rec.a) {
      const [webFeature, latestPct, rawPts] = rec.a;
      const pts = rawPts.map(([dayOff, pct]) => {
        const tMs = dayOffsetToMs(baseMs, dayOff);
        return { tMs, day: dayOff, date: formatIsoDate(tMs), pct };
      });
      const peakPct = pts.reduce((acc, p) => Math.max(acc, p.pct), latestPct);
      adoption = { webFeature, latestPct, peakPct, pts };
    }

    const shippedStage = stages.find((s) => s.stage === "shipped") ?? null;
    const firstStage = stages[0];
    const firstMs = firstStage ? firstStage.tMs : baseMs;
    const firstDay = firstStage ? firstStage.day : 0;
    const lastStageMs = stages.length ? stages[stages.length - 1].tMs : firstMs;
    const lastEventMs = events.length ? events[events.length - 1].tMs : firstMs;
    const [lgtms, gateReviews, blinkDevReplies, githubTotal] = rec.k;

    let githubUrl: string | null = null;
    if (rec.g) githubUrl = `https://github.com/${rec.g}`;
    else if (rec.u && isSafeHttpUrl(rec.u)) githubUrl = rec.u;

    return {
      id: rec.i,
      name: rec.n,
      category: core.cats[rec.c] ?? "Miscellaneous",
      featureType: FTYPE_BY_IDX[rec.t] ?? "new",
      shippedMilestone: rec.m ?? shippedStage?.milestone ?? null,
      shippedDate: shippedStage ? shippedStage.date : null,
      shippedMs: shippedStage ? shippedStage.tMs : null,
      shippedDay: shippedStage ? shippedStage.day : null,
      otMilestones: rec.ot ?? null,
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
      adoption,
      chromestatusUrl: `https://chromestatus.com/feature/${rec.i}`,
      blinkDevUrl: rec.b && isSafeHttpUrl(rec.b) ? rec.b : null,
      githubUrl,
    };
  });

  const featureById = new Map<number, Feature>(features.map((f) => [f.id, f]));
  const categories = [...core.cats].sort((a, b) => a.localeCompare(b));

  return {
    baseMs,
    generatedAt: core.gen,
    defaultRange: core.range,
    coverage: core.cov,
    milestones,
    milestonesSource: liveMilestones ? "live" : "cached",
    features,
    featureById,
    categories,
  };
}

let loadedDatasetPromise: Promise<TimelineDataset> | null = null;

export function loadTimelineProgressive(onProgress: (p: LoadProgress) => void): Promise<TimelineDataset> {
  if (loadedDatasetPromise) return loadedDatasetPromise;

  loadedDatasetPromise = (async () => {
    const baseMsFallback = parseMs("2024-01-01");
    onProgress({
      step: 1,
      totalSteps: 3,
      percent: 8,
      label: "Step 1/3 · Fetching live Chrome release schedule",
      detail: "chromiumdash.appspot.com",
    });

    const liveMilestonesPromise = fetchLiveMilestones(baseMsFallback);
    const corePromise = fetchJsonWithProgress<CompactCorePayload>(
      "/data/chromium-timeline/core.json",
      178_000,
      (loaded, total) => {
        const frac = Math.min(1, loaded / Math.max(1, total));
        onProgress({
          step: 2,
          totalSteps: 3,
          percent: Math.round(16 + frac * 42),
          label: "Step 2/3 · Loading 2026 feature index",
          detail: `${formatKb(loaded)} / ${formatKb(total)}`,
        });
      },
    );

    const [liveMilestones, core] = await Promise.all([liveMilestonesPromise, corePromise]);
    await yieldToMain();

    const eventsPayload = await fetchJsonWithProgress<CompactEventsPayload>(
      "/data/chromium-timeline/events.json",
      143_000,
      (loaded, total) => {
        const frac = Math.min(1, loaded / Math.max(1, total));
        onProgress({
          step: 3,
          totalSteps: 3,
          percent: Math.round(60 + frac * 34),
          label: "Step 3/3 · Streaming LGTM, blink-dev & GitHub ticks",
          detail: `${formatKb(loaded)} / ${formatKb(total)}`,
        });
      },
    );

    onProgress({
      step: 3,
      totalSteps: 3,
      percent: 96,
      label: "Step 3/3 · Uploading GPU voxel buffers",
      detail: `${core.f.length} trains`,
    });
    await yieldToMain();

    const dataset = hydrateCompactData(core, eventsPayload, liveMilestones);
    onProgress({
      step: 3,
      totalSteps: 3,
      percent: 100,
      label: "Ready",
      detail: `${dataset.features.length} features · ${dataset.milestonesSource === "live" ? "live schedule" : "cached"}`,
    });
    return dataset;
  })();

  return loadedDatasetPromise;
}

const liveDetailCache = new Map<number, Promise<LiveFeatureDetail>>();

export function loadLiveFeatureDetail(feature: Feature): Promise<LiveFeatureDetail> {
  const existing = liveDetailCache.get(feature.id);
  if (existing) return existing;

  const p = (async (): Promise<LiveFeatureDetail> => {
    const fallback: LiveFeatureDetail = {
      id: feature.id,
      summary: "",
      blinkComponents: [],
      starCount: 0,
      specUrl: null,
      explainerUrls: [],
      bugUrl: null,
      tagReviewUrl: null,
      blinkDevUrls: feature.blinkDevUrl ? [{ stage: "Intent", url: feature.blinkDevUrl }] : [],
      signals: { firefox: null, safari: null, webdev: null, baseline: null },
      recentActivity: [],
      source: "fallback",
    };

    const [csRes, wsRes] = await Promise.allSettled([
      fetch(`/made/chromium-timeline/feature.json?id=${feature.id}`).then((r) =>
        r.ok ? (r.json() as Promise<LiveFeatureDetail>) : null,
      ),
      feature.adoption?.webFeature
        ? fetch(`https://api.webstatus.dev/v1/features/${encodeURIComponent(feature.adoption.webFeature)}`).then((r) =>
            r.ok ? (r.json() as Promise<{ baseline?: { status?: string; low_date?: string } }>) : null,
          )
        : Promise.resolve(null),
    ]);

    const detail = csRes.status === "fulfilled" && csRes.value ? csRes.value : fallback;
    if (wsRes.status === "fulfilled" && wsRes.value?.baseline?.status) {
      detail.signals.baseline = {
        status: wsRes.value.baseline.status,
        lowDate: wsRes.value.baseline.low_date ?? null,
      };
    }
    return detail;
  })();

  liveDetailCache.set(feature.id, p);
  return p;
}

export function getStageAtTime(feature: Feature, tMs: number): StageKey | null {
  const stages = feature.stages;
  if (!stages.length || tMs < stages[0].tMs) return null;
  let active: StageKey = stages[0].stage;
  for (let i = 1; i < stages.length; i++) {
    if (stages[i].tMs <= tMs) active = stages[i].stage;
    else break;
  }
  return active;
}

export function getAdoptionAtTime(feature: Feature, tMs: number): number | null {
  const pts = feature.adoption?.pts;
  if (!pts || !pts.length) return null;
  if (tMs < pts[0].tMs) return null;
  if (tMs >= pts[pts.length - 1].tMs) return pts[pts.length - 1].pct;

  let lo = 0;
  let hi = pts.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (pts[mid].tMs <= tMs) lo = mid;
    else hi = mid;
  }
  const a = pts[lo];
  const b = pts[hi];
  const frac = b.tMs > a.tMs ? (tMs - a.tMs) / (b.tMs - a.tMs) : 0;
  return a.pct + (b.pct - a.pct) * frac;
}

export function getMilestoneAtTime(milestones: readonly Milestone[], tMs: number): Milestone | null {
  let latest: Milestone | null = null;
  for (const m of milestones) {
    if (m.stableMs <= tMs) latest = m;
    else break;
  }
  return latest;
}

export function sliceDataset(data: TimelineDataset, startMs: number, endMs: number, category = "all"): DatasetSlice {
  const milestones = data.milestones.filter(
    (m) => m.stableMs >= startMs - 14 * DAY_MS && m.stableMs <= endMs + 14 * DAY_MS,
  );

  const features: Feature[] = [];
  const allEvents: TimelineEvent[] = [];

  for (const f of data.features) {
    if (category !== "all" && f.category !== category) continue;

    const hasStageInRange = f.stages.some((s) => s.tMs >= startMs && s.tMs <= endMs);
    const hasEventInRange = f.events.some((e) => e.tMs >= startMs && e.tMs <= endMs);
    const activeThroughRange =
      f.firstMs <= endMs && (f.shippedMs === null || f.shippedMs >= startMs) && f.lastActiveMs >= startMs - 45 * DAY_MS;

    if (!hasStageInRange && !hasEventInRange && !activeThroughRange) continue;
    features.push(f);

    for (const e of f.events) {
      if (e.tMs >= startMs && e.tMs <= endMs) {
        allEvents.push(e);
      }
    }
  }

  allEvents.sort((a, b) => a.tMs - b.tMs);

  return {
    baseMs: data.baseMs,
    startMs,
    endMs,
    startDay: msToDayOffset(data.baseMs, startMs),
    endDay: msToDayOffset(data.baseMs, endMs),
    milestones,
    features,
    allEvents,
  };
}
