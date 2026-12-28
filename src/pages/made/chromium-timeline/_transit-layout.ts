/**
 * Pure Harry Beck octilinear (0° / 45°) Subway Map layout engine for Chromium features.
 * Computes:
 *  - Horizontal time mapping across [startMs, endMs]
 *  - 5 schematic trunk Y-lanes (OT Express Loop, Incubate, I2P, I2S, Shipped Mainline)
 *  - Macro bundled trunk population ribbons & milestone-to-milestone 45° transfer flows
 *  - Exact 45° octilinear per-feature polylines with explicit START caps, stage stops, and LAUNCH roundels
 *  - Deterministic per-trunk lane offsets for smooth multi-track fanning when zooming in
 */

import { DAY_MS, STAGE_ORDER, getStageAtTime } from "./_data";
import type { Feature, Milestone, StageKey } from "./_types";

export interface MapMetrics {
  width: number;
  height: number;
  leftPad: number;
  rightPad: number;
  topPad: number;
  groundY: number;
  trunkY: Record<StageKey, number>;
}

/** Normalized vertical positions of the 5 Subway Lines between topPad and groundY. */
const TRUNK_FRAC: Record<StageKey, number> = {
  origin_trial: 0.14,
  incubating: 0.33,
  prototype: 0.51,
  shipping: 0.69,
  shipped: 0.87,
};

export const TRUNK_DISPLAY_ORDER: readonly StageKey[] = [
  "origin_trial",
  "incubating",
  "prototype",
  "shipping",
  "shipped",
];

export function computeMapMetrics(width: number, height: number): MapMetrics {
  const leftPad = Math.max(154, Math.min(170, width * 0.12));
  const rightPad = 36;
  const topPad = 82;
  const groundY = Math.max(topPad + 220, height - 42);
  const usableH = groundY - topPad - 20;

  const trunkY: Record<StageKey, number> = {
    origin_trial: topPad + usableH * TRUNK_FRAC.origin_trial,
    incubating: topPad + usableH * TRUNK_FRAC.incubating,
    prototype: topPad + usableH * TRUNK_FRAC.prototype,
    shipping: topPad + usableH * TRUNK_FRAC.shipping,
    shipped: topPad + usableH * TRUNK_FRAC.shipped,
  };

  return { width, height, leftPad, rightPad, topPad, groundY, trunkY };
}

export function timeToMapX(tMs: number, startMs: number, endMs: number, metrics: MapMetrics): number {
  const span = Math.max(DAY_MS, endMs - startMs);
  const usableW = Math.max(100, metrics.width - metrics.leftPad - metrics.rightPad);
  return metrics.leftPad + ((tMs - startMs) / span) * usableW;
}

export function mapXToTime(x: number, startMs: number, endMs: number, metrics: MapMetrics): number {
  const usableW = Math.max(100, metrics.width - metrics.leftPad - metrics.rightPad);
  const frac = (x - metrics.leftPad) / usableW;
  return startMs + frac * (endMs - startMs);
}

export interface RouteSegment {
  stage: StageKey;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  startMs: number;
  endMs: number;
  isRamp: boolean;
}

export interface RouteStop {
  x: number;
  y: number;
  stage: StageKey;
  date: string;
  tMs: number;
  milestone: number | null;
}

export interface FeatureRoute {
  feature: Feature;
  startedBeforeRange: boolean;
  startX: number;
  startY: number;
  startDate: string;
  endKind: "shipped" | "active";
  endX: number;
  endY: number;
  endDate: string;
  endMilestone: number | null;
  segments: RouteSegment[];
  stops: RouteStop[];
}

/** Deterministic normalized offset in [-1, 1] for smooth parallel track fanning when zoomed in. */
export function computeLaneOffset(feature: Feature): number {
  let h = (feature.id * 2654435761) >>> 0;
  h ^= h >>> 16;
  return (h % 1001) / 500 - 1;
}

/**
 * Builds an exact 45° octilinear subway route for a feature across [startMs, endMs].
 * `fanSpreadPx` is 0 at macro 1x zoom (bundled trunks) and grows smoothly when zoomed in.
 */
export function buildFeatureRoute(
  feature: Feature,
  startMs: number,
  endMs: number,
  metrics: MapMetrics,
  fanSpreadPx = 0,
): FeatureRoute | null {
  if (!feature.stages.length) return null;

  const laneOff = computeLaneOffset(feature) * fanSpreadPx;
  const yFor = (stage: StageKey): number => metrics.trunkY[stage] + laneOff;
  const xFor = (tMs: number): number => timeToMapX(tMs, startMs, endMs, metrics);

  const firstStage = feature.stages[0];
  const startedBeforeRange = firstStage.tMs < startMs;
  const clampedStartMs = Math.max(startMs, firstStage.tMs);
  if (clampedStartMs > endMs) return null;

  const entryStage: StageKey = getStageAtTime(feature, clampedStartMs) ?? firstStage.stage;
  let curStage: StageKey = entryStage;
  let curMs = clampedStartMs;
  let curX = xFor(curMs);
  let curY = yFor(curStage);

  const startX = curX;
  const startY = curY;
  const segments: RouteSegment[] = [];
  const stops: RouteStop[] = [
    {
      x: curX,
      y: curY,
      stage: curStage,
      date: firstStage.date,
      tMs: clampedStartMs,
      milestone: firstStage.milestone,
    },
  ];

  // Walk every stage transition strictly inside (clampedStartMs, endMs]
  for (const st of feature.stages) {
    if (st.tMs <= clampedStartMs || st.tMs > endMs) continue;
    if (st.stage === curStage) continue;

    const nextX = xFor(st.tMs);
    const nextY = yFor(st.stage);
    const dy = Math.abs(nextY - curY);
    const dxAvail = Math.max(0, nextX - curX);
    // Pure 45° ramp (dx == dy), capped cleanly if transitions happen close together
    const rampW = Math.min(dy, dxAvail * 0.65, 42);
    const rampStartX = Math.max(curX, nextX - rampW);

    if (rampStartX > curX + 0.5) {
      const rampStartMs = curMs + ((rampStartX - curX) / Math.max(1, dxAvail)) * (st.tMs - curMs);
      segments.push({
        stage: curStage,
        fromX: curX,
        fromY: curY,
        toX: rampStartX,
        toY: curY,
        startMs: curMs,
        endMs: rampStartMs,
        isRamp: false,
      });
      segments.push({
        stage: st.stage,
        fromX: rampStartX,
        fromY: curY,
        toX: nextX,
        toY: nextY,
        startMs: rampStartMs,
        endMs: st.tMs,
        isRamp: true,
      });
    } else {
      segments.push({
        stage: st.stage,
        fromX: curX,
        fromY: curY,
        toX: nextX,
        toY: nextY,
        startMs: curMs,
        endMs: st.tMs,
        isRamp: true,
      });
    }

    stops.push({
      x: nextX,
      y: nextY,
      stage: st.stage,
      date: st.date,
      tMs: st.tMs,
      milestone: st.milestone,
    });

    curStage = st.stage;
    curMs = st.tMs;
    curX = nextX;
    curY = nextY;
  }

  // Final leg: shipped features terminate at their ship station (with optional adoption spur drawn separately);
  // in-progress features extend cleanly to endMs.
  const isShippedInRange = curStage === "shipped" && feature.shippedMs !== null && feature.shippedMs <= endMs;
  if (!isShippedInRange && curMs < endMs) {
    const endX = xFor(endMs);
    segments.push({
      stage: curStage,
      fromX: curX,
      fromY: curY,
      toX: endX,
      toY: curY,
      startMs: curMs,
      endMs,
      isRamp: false,
    });
    curX = endX;
  }

  return {
    feature,
    startedBeforeRange,
    startX,
    startY,
    startDate: firstStage.date,
    endKind: isShippedInRange ? "shipped" : "active",
    endX: curX,
    endY: curY,
    endDate: isShippedInRange && feature.shippedDate ? feature.shippedDate : "",
    endMilestone: isShippedInRange ? feature.shippedMilestone : null,
    segments,
    stops,
  };
}

/** Evaluates a feature's exact (x, y, stage) position on its octilinear route at timestamp tMs. */
export function sampleRouteAtTime(
  route: FeatureRoute,
  tMs: number,
): { x: number; y: number; stage: StageKey; launched: boolean } | null {
  if (!route.stops.length) return null;
  if (tMs < route.stops[0].tMs) return null;

  for (const seg of route.segments) {
    if (tMs >= seg.startMs && tMs <= seg.endMs) {
      const span = Math.max(1, seg.endMs - seg.startMs);
      const frac = Math.max(0, Math.min(1, (tMs - seg.startMs) / span));
      return {
        x: seg.fromX + (seg.toX - seg.fromX) * frac,
        y: seg.fromY + (seg.toY - seg.fromY) * frac,
        stage: seg.stage,
        launched: false,
      };
    }
  }

  const lastStop = route.stops[route.stops.length - 1];
  return {
    x: route.endX,
    y: route.endY,
    stage: lastStop.stage,
    launched: route.endKind === "shipped" && tMs >= lastStop.tMs,
  };
}

export interface MacroBucket {
  tMs: number;
  x: number;
  counts: Record<StageKey, number>;
}

export interface TransferCorridor {
  from: StageKey;
  to: StageKey;
  tMs: number;
  x: number;
  count: number;
}

export interface MilestoneStation {
  milestone: Milestone;
  x: number;
  y: number;
  shippedFeatures: Feature[];
}

export interface MacroNetwork {
  buckets: MacroBucket[];
  maxTrunkCount: number;
  transfers: TransferCorridor[];
  stations: MilestoneStation[];
  totalsByFlow: Map<string, number>;
}

function computeStageBuckets(
  features: readonly Feature[],
  startMs: number,
  endMs: number,
  metrics: MapMetrics,
): { buckets: MacroBucket[]; maxTrunkCount: number } {
  const bucketCount = 44;
  const step = Math.max(DAY_MS, (endMs - startMs) / (bucketCount - 1));
  const buckets: MacroBucket[] = [];
  let maxTrunkCount = 1;

  for (let i = 0; i < bucketCount; i++) {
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
    for (const k of STAGE_ORDER) {
      if (counts[k] > maxTrunkCount) maxTrunkCount = counts[k];
    }
    buckets.push({ tMs, x: timeToMapX(tMs, startMs, endMs, metrics), counts });
  }
  return { buckets, maxTrunkCount };
}

function computeTransferCorridors(
  features: readonly Feature[],
  startMs: number,
  endMs: number,
  metrics: MapMetrics,
): { transfers: TransferCorridor[]; totalsByFlow: Map<string, number> } {
  const transferBins = new Map<string, { from: StageKey; to: StageKey; sumMs: number; count: number }>();
  const totalsByFlow = new Map<string, number>();
  const binSpanMs = Math.max(14 * DAY_MS, (endMs - startMs) / 14);

  for (const f of features) {
    for (let i = 1; i < f.stages.length; i++) {
      const prev = f.stages[i - 1];
      const cur = f.stages[i];
      if (cur.tMs < startMs || cur.tMs > endMs || prev.stage === cur.stage) continue;

      const flowKey = `${prev.stage}->${cur.stage}`;
      totalsByFlow.set(flowKey, (totalsByFlow.get(flowKey) ?? 0) + 1);

      const binIdx = Math.floor((cur.tMs - startMs) / binSpanMs);
      const binKey = `${flowKey}@${binIdx}`;
      const existing = transferBins.get(binKey);
      if (existing) {
        existing.sumMs += cur.tMs;
        existing.count += 1;
      } else {
        transferBins.set(binKey, { from: prev.stage, to: cur.stage, sumMs: cur.tMs, count: 1 });
      }
    }
  }

  const transfers: TransferCorridor[] = [];
  for (const bin of transferBins.values()) {
    const avgMs = bin.sumMs / bin.count;
    transfers.push({
      from: bin.from,
      to: bin.to,
      tMs: avgMs,
      x: timeToMapX(avgMs, startMs, endMs, metrics),
      count: bin.count,
    });
  }
  transfers.sort((a, b) => a.tMs - b.tMs);
  return { transfers, totalsByFlow };
}

function computeMilestoneStations(
  features: readonly Feature[],
  milestones: readonly Milestone[],
  startMs: number,
  endMs: number,
  metrics: MapMetrics,
): MilestoneStation[] {
  const byMstone = new Map<number, Feature[]>();
  for (const f of features) {
    if (f.shippedMilestone && f.shippedMs !== null && f.shippedMs >= startMs && f.shippedMs <= endMs) {
      const list = byMstone.get(f.shippedMilestone);
      if (list) list.push(f);
      else byMstone.set(f.shippedMilestone, [f]);
    }
  }

  return milestones
    .filter((m) => m.stableMs >= startMs && m.stableMs <= endMs)
    .map((m) => ({
      milestone: m,
      x: timeToMapX(m.stableMs, startMs, endMs, metrics),
      y: metrics.trunkY.shipped,
      shippedFeatures: (byMstone.get(m.mstone) ?? []).sort(
        (a, b) => b.counts.totalActivity - a.counts.totalActivity || a.name.localeCompare(b.name),
      ),
    }));
}

/** Computes bundled macro subway trunk widths, milestone roundel stations, and 45° transfer corridors. */
export function computeMacroNetwork(
  features: readonly Feature[],
  milestones: readonly Milestone[],
  startMs: number,
  endMs: number,
  metrics: MapMetrics,
): MacroNetwork {
  const { buckets, maxTrunkCount } = computeStageBuckets(features, startMs, endMs, metrics);
  const { transfers, totalsByFlow } = computeTransferCorridors(features, startMs, endMs, metrics);
  const stations = computeMilestoneStations(features, milestones, startMs, endMs, metrics);
  return { buckets, maxTrunkCount, transfers, stations, totalsByFlow };
}
