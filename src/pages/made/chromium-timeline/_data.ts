import type {
  AdoptionData,
  DatasetSlice,
  EventType,
  Feature,
  Milestone,
  RawTimelineDataset,
  SliceFilters,
  StageEntry,
  StageFlowPoint,
  StageFlowSummary,
  StageKey,
  TimelineDataset,
  TimelineEvent,
} from "./_types";

export const STAGE_ORDER: readonly StageKey[] = ["incubating", "prototype", "origin_trial", "shipping", "shipped"];

export interface StageMetaItem {
  label: string;
  short: string;
  color: string;
  hex: number;
}

export const STAGE_META: Record<StageKey, StageMetaItem> = {
  incubating: { label: "Incubating", short: "Incubate", color: "#64748b", hex: 0x64748b },
  prototype: { label: "Prototype (I2P)", short: "I2P", color: "#38bdf8", hex: 0x38bdf8 },
  origin_trial: { label: "Origin Trial (I2E)", short: "OT / I2E", color: "#f59e0b", hex: 0xf59e0b },
  shipping: { label: "Intent to Ship (I2S)", short: "I2S", color: "#fb7185", hex: 0xfb7185 },
  shipped: { label: "Shipped", short: "Shipped", color: "#10b981", hex: 0x10b981 },
};

export const EVENT_META: Record<EventType, StageMetaItem> = {
  lgtm: { label: "API Owner LGTM", short: "LGTM", color: "#34d399", hex: 0x34d399 },
  gate_review: { label: "Gate Review", short: "Review", color: "#7dd3fc", hex: 0x7dd3fc },
  blink_dev: { label: "blink-dev Reply", short: "blink-dev", color: "#22d3ee", hex: 0x22d3ee },
  github_issue: { label: "GitHub Issue / PR", short: "GH Issue", color: "#fbbf24", hex: 0xfbbf24 },
  github_comment: { label: "GitHub Comment", short: "GH Comment", color: "#f59e0b", hex: 0xf59e0b },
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
  { id: "2025-2026", label: "2025–2026 Full Arc", start: "2025-01-01", end: "2026-12-28" },
];

export const DAY_MS = 86_400_000;

export function parseMs(iso: string | null | undefined): number {
  if (!iso) return Number.NaN;
  const s = iso.length === 10 ? `${iso}T00:00:00Z` : iso;
  return Date.parse(s);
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

export function formatPct(pct: number | null | undefined): string {
  if (pct == null || Number.isNaN(pct)) return "—";
  if (pct >= 10) return `${pct.toFixed(1)}%`;
  if (pct >= 1) return `${pct.toFixed(2)}%`;
  if (pct >= 0.01) return `${pct.toFixed(3)}%`;
  return `${pct.toFixed(4)}%`;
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

export function hydrateTimelineData(raw: RawTimelineDataset): TimelineDataset {
  const milestones: Milestone[] = raw.milestones.map((m) => ({
    ...m,
    branchMs: parseMs(m.branch),
    betaMs: parseMs(m.beta),
    earlyStableMs: parseMs(m.earlyStable),
    stableMs: parseMs(m.stable),
  }));

  const categoriesSet = new Set<string>();
  const features: Feature[] = raw.features.map((f) => {
    categoriesSet.add(f.category || "Miscellaneous");
    const stages: StageEntry[] = (f.stages || [])
      .map((s) => ({
        ...s,
        tMs: parseMs(s.date),
        endMs: s.endDate ? parseMs(s.endDate) : null,
      }))
      .filter((s) => !Number.isNaN(s.tMs))
      .sort((a, b) => a.tMs - b.tMs);

    const defaultBlinkUrl = f.links.blinkDevThreads?.[0]?.url || f.links.chromestatus;
    const events: TimelineEvent[] = (f.events || [])
      .map((e, idx) => ({
        ...e,
        id: `${f.id}-${idx}`,
        featureId: f.id,
        featureName: f.name,
        tMs: parseMs(e.t),
        url: e.url || (e.type === "blink_dev" ? defaultBlinkUrl : f.links.chromestatus),
      }))
      .filter((e) => !Number.isNaN(e.tMs))
      .sort((a, b) => a.tMs - b.tMs);

    const adoption: AdoptionData | null = f.adoption
      ? {
          ...f.adoption,
          pts: (f.adoption.points || [])
            .map(([d, p]) => ({ tMs: parseMs(d), pct: p }))
            .filter((pt) => !Number.isNaN(pt.tMs)),
        }
      : null;

    const firstMs = stages.length ? stages[0].tMs : parseMs(f.createdAt);
    const lastEventMs = events.length ? events[events.length - 1].tMs : firstMs;
    const lastStageMs = stages.length ? stages[stages.length - 1].tMs : firstMs;
    const updatedMs = parseMs(f.updatedAt);

    return {
      ...f,
      createdMs: parseMs(f.createdAt),
      updatedMs,
      shippedMs: f.shippedDate ? parseMs(f.shippedDate) : null,
      firstMs,
      lastActiveMs: Math.max(firstMs, lastStageMs, lastEventMs, updatedMs || 0),
      stages,
      events,
      adoption,
    };
  });

  const featureById = new Map<number, Feature>(features.map((f) => [f.id, f]));
  const categories = Array.from(categoriesSet).sort((a, b) => a.localeCompare(b));

  return {
    generatedAt: raw.generatedAt,
    defaultRange: raw.defaultRange,
    coverage: raw.coverage,
    milestones,
    features,
    featureById,
    categories,
  };
}

let cachedPromise: Promise<TimelineDataset> | null = null;

export function loadTimelineData(): Promise<TimelineDataset> {
  if (cachedPromise) return cachedPromise;
  cachedPromise = fetch("/data/chromium-timeline.json")
    .then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status} loading chromium-timeline.json`);
      return r.json() as Promise<RawTimelineDataset>;
    })
    .then(hydrateTimelineData);
  return cachedPromise;
}

export function getStageAtTime(feature: Feature, tMs: number): StageKey | null {
  const stages = feature.stages;
  if (!stages.length || tMs < stages[0].tMs) return null;
  let active: StageKey = stages[0].stage;
  for (let i = 1; i < stages.length; i++) {
    if (stages[i].tMs <= tMs) {
      active = stages[i].stage;
    } else {
      break;
    }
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

export function sliceDataset(
  data: TimelineDataset,
  startMs: number,
  endMs: number,
  filters: SliceFilters = {},
): DatasetSlice {
  const { category = "all", featureType = "all", onlyAdopted = false } = filters;

  const milestones = data.milestones.filter(
    (m) => m.stableMs >= startMs - 20 * DAY_MS && m.stableMs <= endMs + 20 * DAY_MS,
  );

  const features: Feature[] = [];
  const allEvents: TimelineEvent[] = [];

  for (const f of data.features) {
    if (category !== "all" && f.category !== category) continue;
    if (featureType !== "all" && f.featureType !== featureType) continue;
    if (onlyAdopted && !f.adoption) continue;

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
    startMs,
    endMs,
    milestones,
    features,
    allEvents,
  };
}

export function computeStageFlows(
  features: readonly Feature[],
  startMs: number,
  endMs: number,
  buckets = 48,
): StageFlowSummary {
  const step = Math.max(DAY_MS, (endMs - startMs) / Math.max(1, buckets - 1));
  const series: StageFlowPoint[] = [];

  for (let i = 0; i < buckets; i++) {
    const tMs = Math.min(endMs, startMs + i * step);
    const counts: Record<StageKey, number> = {
      incubating: 0,
      prototype: 0,
      origin_trial: 0,
      shipping: 0,
      shipped: 0,
    };
    for (const f of features) {
      const st = getStageAtTime(f, tMs);
      if (st) counts[st]++;
    }
    const total = counts.incubating + counts.prototype + counts.origin_trial + counts.shipping + counts.shipped;
    series.push({ tMs, counts, total });
  }

  const transitions = new Map<string, number>();
  for (const f of features) {
    for (let i = 1; i < f.stages.length; i++) {
      const prev = f.stages[i - 1];
      const cur = f.stages[i];
      if (cur.tMs >= startMs && cur.tMs <= endMs) {
        const key = `${prev.stage}->${cur.stage}`;
        transitions.set(key, (transitions.get(key) || 0) + 1);
      }
    }
  }

  return { series, transitions };
}
