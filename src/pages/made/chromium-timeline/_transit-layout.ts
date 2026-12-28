/**
 * Shared 3D SNES Overworld / Micro Machines 2D winding course math.
 * Exact parity between CPU hit-testing, seasonal pixel-art overworld map, 16-bit active trails,
 * sleek single-feature spotlight ribbon, stacked Milestone feature piles, Dino Mini-Game physics,
 * and GPU InstancedMesh shaders.
 *
 * Coordinate convention:
 *   Course centerline C(u) for u in [-1, 1] (startDay -> endDay):
 *     Sweeps SW Meadow -> NW Highlands around Mirror Lake -> SE River Bridge ->
 *     S Dino Desert Canyon -> NE Autumn/Winter Citadel Coast.
 *   Unit tangent T(u) = (tx, tz) points forward chronologically along the road.
 *   Unit normal  N(u) = (-tz, tx) points across the 6 parallel lanes top-to-bottom:
 *     Incubating (-15.0) -> Prototyping (-9.2) -> Origin Trial (-3.4) ->
 *     Intent to Ship (+2.4) -> Approved (+8.2) -> Shipped (+15.2) -> Dino Rail (+18.2).
 *   Every lane maintains exact constant perpendicular width around every 45-degree sweep!
 */

import { STAGE_INDEX_MAP, dayOffsetToMs } from "./_data";
import type { DatasetSlice, Feature, Milestone, StageKey } from "./_types";

export const HALF_SPAN_X = 104;
export const WORLD_SPAN_X = HALF_SPAN_X * 2;

/** Analytical multi-bend overworld curve constants (mirrored verbatim in GLSL!). */
export const CURVE_AMP1 = 23.5;
export const CURVE_FREQ1 = 1.26;
export const CURVE_PHASE1 = 0.36;
export const CURVE_AMP2 = 4.5;
export const CURVE_FREQ2 = 0.7;
export const CURVE_PHASE2 = 0.1;
export const CURVE_Z_BIAS = -2.0;

export const SWITCH_DAYS = 13.0;
export const SHIP_SURGE_DAYS = 7.0;
export const LANE_SPREAD_Z = 0.85;

/** Dino trails 16 days behind the active frontier so every Milestone feature pile finishes stacking before Dino leaps it. */
export const DINO_LAG_DAYS = 16.0;

/** Individual shipped brick dimensions in each 2x2 Milestone pile. */
export const BRICK_W = 1.44;
export const BRICK_H = 0.82;
export const BRICK_D = 1.34;
export const BRICK_LAYER_STEP = 0.86;
export const BRICK_STAGGER_DAYS = 0.14;

/** Standard chronological Chromium lifecycle normal offsets ordered top-to-bottom. */
export const STAGE_Z: Readonly<Record<StageKey, number>> = {
  incubating: -15.0,
  prototype: -9.2,
  origin_trial: -3.4,
  shipping: 2.4,
  approved: 8.2,
  shipped: 15.2,
};

/** Array indexed by STAGE_INDEX_MAP (0..5) for GLSL parity. */
export const STAGE_Z_ARRAY: readonly number[] = [
  STAGE_Z.incubating, // 0
  STAGE_Z.prototype, // 1
  STAGE_Z.origin_trial, // 2
  STAGE_Z.shipping, // 3
  STAGE_Z.approved, // 4
  STAGE_Z.shipped, // 5
];

export const TRUNK_DISPLAY_ORDER: readonly StageKey[] = [
  "incubating",
  "prototype",
  "origin_trial",
  "shipping",
  "approved",
  "shipped",
];

/** Dino runs cleanly along the front edge of the winding Shipped track, unclipped by the 2x2 feature piles. */
export const DINO_RAIL_Z_OFFSET = 3.0;
export const DINO_RAIL_OFFSET = STAGE_Z.shipped + DINO_RAIL_Z_OFFSET;

/** Normalized course river crossing u-coordinate (sits cleanly in the wide gap between M148 and M149). */
export const RIVER_CROSS_U = -0.155;

export interface CourseFrame {
  x: number;
  z: number;
  tx: number;
  tz: number;
  nx: number;
  nz: number;
  headingRad: number;
}

export function dayToU(day: number, startDay: number, endDay: number): number {
  const span = Math.max(1, endDay - startDay);
  return -1 + ((day - startDay) / span) * 2;
}

export function uToDay(u: number, startDay: number, endDay: number): number {
  return startDay + (u + 1) * 0.5 * Math.max(1, endDay - startDay);
}

/** Exact analytical Frenet frame of the winding 2D overworld circuit at normalized parameter u in [-1, 1]. */
export function courseFrame(u: number): CourseFrame {
  const a1 = u * Math.PI * CURVE_FREQ1 + CURVE_PHASE1;
  const a2 = u * Math.PI * CURVE_FREQ2 + CURVE_PHASE2;
  const x = u * HALF_SPAN_X;
  const z = Math.sin(a1) * CURVE_AMP1 + Math.cos(a2) * CURVE_AMP2 + CURVE_Z_BIAS;

  const dx = HALF_SPAN_X;
  const dz = Math.cos(a1) * (CURVE_AMP1 * Math.PI * CURVE_FREQ1) - Math.sin(a2) * (CURVE_AMP2 * Math.PI * CURVE_FREQ2);
  const invLen = 1 / Math.hypot(dx, dz);
  const tx = dx * invLen;
  const tz = dz * invLen;
  // Normal N = (-tz, tx) points toward +Z (foreground / Shipped side) everywhere since dx > 0
  return { x, z, tx, tz, nx: -tz, nz: tx, headingRad: Math.atan2(tz, tx) };
}

export function coursePoint(u: number, laneOffset: number): { x: number; z: number; frame: CourseFrame } {
  const frame = courseFrame(u);
  return {
    x: frame.x + frame.nx * laneOffset,
    z: frame.z + frame.nz * laneOffset,
    frame,
  };
}

export function dinoTrackPoint(u: number): { x: number; z: number; frame: CourseFrame } {
  return coursePoint(u, DINO_RAIL_OFFSET);
}

export function dayToWorldX(day: number, startDay: number, endDay: number): number {
  return dayToU(day, startDay, endDay) * HALF_SPAN_X;
}

export function worldXToDay(x: number, startDay: number, endDay: number): number {
  return uToDay(x / HALF_SPAN_X, startDay, endDay);
}

export type SeasonKey = "winter" | "spring" | "summer" | "autumn";

/** Maps a UTC calendar timestamp to continuous seasonal blend weights (winter=Dec-Feb, spring=Mar-May, summer=Jun-Aug, autumn=Sep-Nov). */
export function getSeasonBlendAtMs(tMs: number): {
  primary: SeasonKey;
  secondary: SeasonKey;
  mix: number;
  monthFloat: number;
} {
  const dt = new Date(tMs);
  const m = dt.getUTCMonth(); // 0..11
  const d = dt.getUTCDate() - 1;
  const monthFloat = m + d / 30.5; // 0.0 (Jan 1) .. 12.0 (Dec 31)

  // Smooth transition zones spanning ~0.9 months around each seasonal boundary:
  // Winter: [11.0..12.0, 0.0..2.0), Spring: [2.0..5.0), Summer: [5.0..8.0), Autumn: [8.0..11.0)
  const boundaries: readonly { center: number; from: SeasonKey; to: SeasonKey }[] = [
    { center: 2.0, from: "winter", to: "spring" },
    { center: 5.0, from: "spring", to: "summer" },
    { center: 8.0, from: "summer", to: "autumn" },
    { center: 11.0, from: "autumn", to: "winter" },
  ];
  const halfBand = 0.42;
  for (const b of boundaries) {
    if (Math.abs(monthFloat - b.center) < halfBand) {
      const t = (monthFloat - (b.center - halfBand)) / (halfBand * 2);
      return t <= 0.5
        ? { primary: b.from, secondary: b.to, mix: t, monthFloat }
        : { primary: b.to, secondary: b.from, mix: 1 - t, monthFloat };
    }
  }
  let primary: SeasonKey = "winter";
  if (monthFloat >= 2.0 && monthFloat < 5.0) primary = "spring";
  else if (monthFloat >= 5.0 && monthFloat < 8.0) primary = "summer";
  else if (monthFloat >= 8.0 && monthFloat < 11.0) primary = "autumn";
  return { primary, secondary: primary, mix: 0, monthFloat };
}

export function getSeasonAtU(
  u: number,
  baseMs: number,
  startDay: number,
  endDay: number,
): { primary: SeasonKey; secondary: SeasonKey; mix: number; monthFloat: number } {
  const day = uToDay(u, startDay, endDay);
  return getSeasonBlendAtMs(dayOffsetToMs(baseMs, day));
}

function hashFeatureId(featureId: number, salt: number): number {
  const lo = featureId % 4294967296;
  const hi = Math.floor(featureId / 4294967296);
  let h = (lo ^ Math.imul(hi, 0x9e3779b1) ^ salt) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

export function computeLaneJitter(featureId: number): number {
  return (hashFeatureId(featureId, 0x243f6a88) / 0xffffffff) * 2 - 1;
}

export function computePaceExp(featureId: number): number {
  return 1.1 + (hashFeatureId(featureId, 0x85a308d3) / 0xffffffff) * 1.85;
}

export interface MilestoneStation {
  milestone: Milestone;
  u: number;
  x: number;
  z: number;
  tx: number;
  tz: number;
  nx: number;
  nz: number;
  headingRad: number;
  pileWidth: number;
  pileHeight: number;
  layers: number;
  shippedFeatures: Feature[];
}

export interface StackedBrickSpec {
  feature: Feature;
  featureIndex: number;
  fromX: number;
  fromZ: number;
  launchDay: number;
  landDay: number;
  targetX: number;
  targetY: number;
  targetZ: number;
  yawRad: number;
  tintMix: number;
}

export interface ActiveTrailSegment {
  featureIndex: number;
  x1: number;
  y1: number;
  z1: number;
  x2: number;
  y2: number;
  z2: number;
  day1: number;
  day2: number;
  dist1: number;
  dist2: number;
  stageIdx: number;
  shipDay: number;
  isTransition: boolean;
}

export interface StageTransitionArc {
  featureIndex: number;
  fromStageIdx: number;
  toStageIdx: number;
  startDay: number;
  durationDays: number;
  fromX: number;
  fromZ: number;
  toX: number;
  toZ: number;
  peakY: number;
  swayX: number;
  swayZ: number;
}

export interface PackedFeatureLayout {
  feature: Feature;
  index: number;
  times: [number, number, number, number, number, number];
  stageIds: [number, number, number, number, number, number];
  shipDay: number;
  laneJitter: number;
  paceExp: number;
  pileHeight: number;
}

export interface TransitWorldLayout {
  baseMs: number;
  startDay: number;
  endDay: number;
  stations: MilestoneStation[];
  packed: PackedFeatureLayout[];
  packedByFid: Map<number, PackedFeatureLayout>;
  bricks: StackedBrickSpec[];
  trailSegments: ActiveTrailSegment[];
  transitions: StageTransitionArc[];
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(0.0001, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Evaluates a feature vehicle's exact 3D position at `playheadDay`.
 * Matches the GLSL billboard & shadow shaders identically along the winding 2D overworld course.
 */
export interface EvaluatedTrainPos {
  visible: boolean;
  x: number;
  y: number;
  z: number;
  stageIdx: number;
  airborne: boolean;
  docked: boolean;
}

export function evaluateTrainWorldPos(
  p: PackedFeatureLayout,
  playheadDay: number,
  startDay: number,
  endDay: number,
): EvaluatedTrainPos {
  const t0 = p.times[0];
  if (playheadDay < t0) {
    return { visible: false, x: 0, y: 0, z: 0, stageIdx: 0, airborne: false, docked: false };
  }

  let activeIdx = 0;
  for (let k = 1; k < 6; k++) {
    if (playheadDay >= p.times[k]) activeIdx = k;
  }

  const curStage = p.stageIds[activeIdx];
  const prevStage = activeIdx > 0 ? p.stageIds[activeIdx - 1] : curStage;
  const enteredDay = p.times[activeIdx];
  const nextRaw = activeIdx < 5 ? p.times[activeIdx + 1] : 1e9;
  const nextDay = nextRaw < 1e8 ? nextRaw : endDay + 45;

  const isShippedNow = p.shipDay > -1e8 && playheadDay >= p.shipDay;
  if (isShippedNow) {
    const stPt = coursePoint(dayToU(Math.max(startDay, p.shipDay), startDay, endDay), STAGE_Z.shipped);
    return {
      visible: false,
      x: stPt.x,
      y: p.pileHeight,
      z: stPt.z,
      stageIdx: 5,
      airborne: false,
      docked: true,
    };
  }

  const stageChanged = activeIdx > 0 && prevStage !== curStage;
  const switchAge = playheadDay - enteredDay;
  const switchFrac = stageChanged ? smoothstep(0, SWITCH_DAYS, switchAge) : 1;
  const airborne = stageChanged && switchAge >= 0 && switchAge < SWITCH_DAYS;

  const segStart = Math.max(startDay, enteredDay);
  const segEnd = Math.max(segStart + 1, nextDay);
  const segFrac = Math.max(0, Math.min(1, (playheadDay - segStart) / (segEnd - segStart)));
  const eased = 0.38 * segFrac + 0.62 * Math.pow(segFrac, p.paceExp);
  const xDay = segStart + (segEnd - segStart) * eased;

  const u = dayToU(xDay, startDay, endDay);
  const fr = courseFrame(u);
  const fromOff = STAGE_Z_ARRAY[prevStage] + p.laneJitter * LANE_SPREAD_Z;
  const toOff = STAGE_Z_ARRAY[curStage] + p.laneJitter * LANE_SPREAD_Z;
  const laneOff = fromOff + (toOff - fromOff) * switchFrac;
  const arcSway = stageChanged ? Math.sin(switchFrac * Math.PI) * p.laneJitter * 1.4 : 0;

  const x = fr.x + fr.nx * laneOff + fr.tx * arcSway;
  const z = fr.z + fr.nz * laneOff + fr.tz * arcSway;
  const laneSpan = Math.abs(toOff - fromOff);
  const arcH = stageChanged ? Math.min(9.0, 3.6 + laneSpan * 0.2) : 0;
  const y = 0.48 + Math.sin(switchFrac * Math.PI) * arcH;

  return { visible: true, x, y, z, stageIdx: curStage, airborne, docked: false };
}

function collectTrailSampleDays(p: PackedFeatureLayout, beginDay: number, stopDay: number, stepDays = 10): number[] {
  const daySet = new Set<number>([beginDay, stopDay]);
  for (let d = beginDay + stepDays; d < stopDay; d += stepDays) {
    daySet.add(d);
  }
  for (let k = 1; k < 6; k++) {
    const td = p.times[k];
    if (td < beginDay || td > stopDay) continue;
    daySet.add(td);
    for (let sub = 1; sub <= 6; sub++) {
      const sd = td + (SWITCH_DAYS * sub) / 6;
      if (sd < stopDay) daySet.add(sd);
    }
  }
  return [...daySet].sort((a, b) => a - b);
}

/** Pre-samples crisp, permanent curved past trails for every feature (rendered in 1 GPU draw call, zero future trails). */
function buildFeatureTrailSegments(p: PackedFeatureLayout, startDay: number, endDay: number): ActiveTrailSegment[] {
  const segs: ActiveTrailSegment[] = [];
  const t0 = p.times[0];
  if (t0 > endDay) return segs;

  const beginDay = Math.max(startDay, t0);
  const stopDay = p.shipDay > -1e8 ? Math.min(endDay, p.shipDay) : endDay;
  if (stopDay <= beginDay + 0.5) return segs;

  const days = collectTrailSampleDays(p, beginDay, stopDay, 10);
  let prev = evaluateTrainWorldPos(p, days[0], startDay, endDay);
  let accumDist = 0;
  for (let i = 1; i < days.length; i++) {
    const curDay = days[i];
    const cur = evaluateTrainWorldPos(p, curDay - 0.001, startDay, endDay);
    const segLen = Math.hypot(cur.x - prev.x, cur.z - prev.z);
    if (prev.visible && cur.visible && segLen > 0.06) {
      const isTrans = prev.airborne || cur.airborne || prev.stageIdx !== cur.stageIdx;
      segs.push({
        featureIndex: p.index,
        x1: prev.x,
        y1: isTrans ? Math.max(0.24, prev.y * 0.36) : 0.2,
        z1: prev.z,
        x2: cur.x,
        y2: isTrans ? Math.max(0.24, cur.y * 0.36) : 0.2,
        z2: cur.z,
        day1: days[i - 1],
        day2: curDay,
        dist1: accumDist,
        dist2: accumDist + segLen,
        stageIdx: cur.stageIdx,
        shipDay: p.shipDay,
        isTransition: isTrans,
      });
      accumDist += segLen;
    }
    prev = cur;
  }
  return segs;
}

function buildFeatureTransitions(p: PackedFeatureLayout, startDay: number, endDay: number): StageTransitionArc[] {
  const arcs: StageTransitionArc[] = [];
  const stages = p.feature.stages;
  for (let k = 1; k < Math.min(6, stages.length); k++) {
    const prev = stages[k - 1];
    const cur = stages[k];
    if (prev.stage === cur.stage || cur.stage === "shipped") continue;
    if (cur.day < startDay - SWITCH_DAYS || cur.day > endDay) continue;

    const fromStageIdx = STAGE_INDEX_MAP[prev.stage];
    const toStageIdx = STAGE_INDEX_MAP[cur.stage];
    const fromPt = coursePoint(
      dayToU(Math.max(startDay, cur.day), startDay, endDay),
      STAGE_Z_ARRAY[fromStageIdx] + p.laneJitter * LANE_SPREAD_Z,
    );

    const nextStageDay = k + 1 < stages.length ? stages[k + 1].day : endDay + 45;
    const segStart = Math.max(startDay, cur.day);
    const segEnd = Math.max(segStart + 1, nextStageDay);
    const landDay = Math.min(segEnd, segStart + SWITCH_DAYS);
    const segFrac = Math.max(0, Math.min(1, (landDay - segStart) / (segEnd - segStart)));
    const eased = 0.38 * segFrac + 0.62 * Math.pow(segFrac, p.paceExp);
    const toPt = coursePoint(
      dayToU(Math.min(endDay, segStart + (segEnd - segStart) * eased), startDay, endDay),
      STAGE_Z_ARRAY[toStageIdx] + p.laneJitter * LANE_SPREAD_Z,
    );

    const laneSpan = Math.abs(STAGE_Z_ARRAY[toStageIdx] - STAGE_Z_ARRAY[fromStageIdx]);
    const peakY = Math.min(9.0, 3.6 + laneSpan * 0.2);
    arcs.push({
      featureIndex: p.index,
      fromStageIdx,
      toStageIdx,
      startDay: cur.day,
      durationDays: SWITCH_DAYS,
      fromX: fromPt.x,
      fromZ: fromPt.z,
      toX: toPt.x,
      toZ: toPt.z,
      peakY,
      swayX: fromPt.frame.tx * p.laneJitter * 1.4,
      swayZ: fromPt.frame.tz * p.laneJitter * 1.4,
    });
  }
  return arcs;
}

function buildMilestoneBricks(
  stations: readonly MilestoneStation[],
  packedByFid: ReadonlyMap<number, PackedFeatureLayout>,
): StackedBrickSpec[] {
  const bricks: StackedBrickSpec[] = [];
  for (const st of stations) {
    for (let rank = 0; rank < st.shippedFeatures.length; rank++) {
      const f = st.shippedFeatures[rank];
      const p = packedByFid.get(f.id);
      if (!p) continue;
      const col = rank % 2;
      const row = Math.floor(rank / 2) % 2;
      const layer = Math.floor(rank / 4);

      const jitterT = computeLaneJitter(f.id + 17) * 0.08;
      const jitterN = computeLaneJitter(f.id + 31) * 0.08;
      // Align every 2x2 brick pile cleanly to the winding curve's local heading + slight organic stack yaw!
      const yawRad = -st.headingRad + computeLaneJitter(f.id + 53) * 0.09;
      const tintMix = hashFeatureId(f.id, 0x517cc1b7) / 0xffffffff;

      const preStage = f.stages.length >= 2 ? f.stages[f.stages.length - 2].stage : "approved";
      const fromPt = coursePoint(st.u, STAGE_Z[preStage] + p.laneJitter * LANE_SPREAD_Z);
      const launchDay = st.milestone.stableDay + rank * BRICK_STAGGER_DAYS;
      const landDay = launchDay + SHIP_SURGE_DAYS;

      const localT = (col - 0.5) * (BRICK_W + 0.14) + jitterT;
      const localN = (row - 0.5) * (BRICK_D + 0.14) + jitterN;

      bricks.push({
        feature: f,
        featureIndex: p.index,
        fromX: fromPt.x,
        fromZ: fromPt.z,
        launchDay,
        landDay,
        targetX: st.x + st.tx * localT + st.nx * localN,
        targetY: 0.14 + layer * BRICK_LAYER_STEP + BRICK_H * 0.5,
        targetZ: st.z + st.tz * localT + st.nz * localN,
        yawRad,
        tintMix,
      });
    }
  }
  return bricks;
}

export function buildTransitWorldLayout(slice: DatasetSlice): TransitWorldLayout {
  const { baseMs, startDay, endDay, milestones, features } = slice;

  const byMstone = new Map<number, Feature[]>();
  for (const f of features) {
    if (f.shippedMilestone && f.shippedDay !== null && f.shippedDay >= startDay && f.shippedDay <= endDay) {
      const list = byMstone.get(f.shippedMilestone);
      if (list) list.push(f);
      else byMstone.set(f.shippedMilestone, [f]);
    }
  }

  const stations: MilestoneStation[] = [];
  const stationByMstone = new Map<number, MilestoneStation>();
  for (const m of milestones) {
    if (m.stableDay < startDay || m.stableDay > endDay) continue;
    const shippedFeatures = (byMstone.get(m.mstone) ?? []).sort(
      (a, b) => b.counts.totalActivity - a.counts.totalActivity || a.name.localeCompare(b.name),
    );
    const u = dayToU(m.stableDay, startDay, endDay);
    const pt = coursePoint(u, STAGE_Z.shipped);
    const layers = Math.max(1, Math.ceil(shippedFeatures.length / 4));
    const pileHeight = shippedFeatures.length > 0 ? layers * BRICK_LAYER_STEP + 0.18 : 0.35;
    const st: MilestoneStation = {
      milestone: m,
      u,
      x: pt.x,
      z: pt.z,
      tx: pt.frame.tx,
      tz: pt.frame.tz,
      nx: pt.frame.nx,
      nz: pt.frame.nz,
      headingRad: pt.frame.headingRad,
      pileWidth: 3.2,
      pileHeight,
      layers,
      shippedFeatures,
    };
    stations.push(st);
    stationByMstone.set(m.mstone, st);
  }

  const packed: PackedFeatureLayout[] = [];
  const packedByFid = new Map<number, PackedFeatureLayout>();
  const trailSegments: ActiveTrailSegment[] = [];
  const transitions: StageTransitionArc[] = [];

  for (let i = 0; i < features.length; i++) {
    const f = features[i];
    const times: [number, number, number, number, number, number] = [1e9, 1e9, 1e9, 1e9, 1e9, 1e9];
    const stageIds: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0];

    const count = Math.min(6, f.stages.length);
    for (let k = 0; k < count; k++) {
      times[k] = f.stages[k].day;
      stageIds[k] = STAGE_INDEX_MAP[f.stages[k].stage];
    }

    const shipDay = f.shippedDay !== null && f.shippedDay <= endDay ? f.shippedDay : -1e9;
    const st = f.shippedMilestone ? stationByMstone.get(f.shippedMilestone) : undefined;

    const item: PackedFeatureLayout = {
      feature: f,
      index: i,
      times,
      stageIds,
      shipDay,
      laneJitter: computeLaneJitter(f.id),
      paceExp: computePaceExp(f.id),
      pileHeight: st ? st.pileHeight : 2.6,
    };
    packed.push(item);
    packedByFid.set(f.id, item);
    trailSegments.push(...buildFeatureTrailSegments(item, startDay, endDay));
    transitions.push(...buildFeatureTransitions(item, startDay, endDay));
  }

  const bricks = buildMilestoneBricks(stations, packedByFid);
  return { baseMs, startDay, endDay, stations, packed, packedByFid, bricks, trailSegments, transitions };
}

export interface SpotlightPathPoint {
  x: number;
  y: number;
  z: number;
  day: number;
  dist: number;
  stage: StageKey;
}

export interface SpotlightWaypoint {
  x: number;
  y: number;
  z: number;
  day: number;
  stage: StageKey;
  date: string;
  milestone: number | null;
}

function sampleSpotlightPoints(p: PackedFeatureLayout, startDay: number, endDay: number): SpotlightPathPoint[] {
  const beginDay = Math.max(startDay, p.feature.stages[0].day);
  const stopDay = p.shipDay > -1e8 ? Math.min(endDay, p.shipDay) : endDay;
  const points: SpotlightPathPoint[] = [];
  const days = collectTrailSampleDays(p, beginDay, Math.max(beginDay + 0.5, stopDay), 6);
  let accumDist = 0;

  for (const d of days) {
    const pos = evaluateTrainWorldPos(p, Math.min(d, stopDay - 0.001), startDay, endDay);
    if (!pos.visible) continue;
    const prev = points.length > 0 ? points[points.length - 1] : null;
    if (prev) {
      const stepLen = Math.hypot(pos.x - prev.x, pos.z - prev.z);
      if (stepLen < 0.08) continue;
      accumDist += stepLen;
    }
    const stKey = TRUNK_DISPLAY_ORDER[pos.stageIdx] ?? "incubating";
    points.push({ x: pos.x, y: 0.42, z: pos.z, day: d, dist: accumDist, stage: stKey });
  }

  if (p.shipDay > -1e8 && p.shipDay >= startDay && p.shipDay <= endDay) {
    const stPt = coursePoint(dayToU(p.shipDay, startDay, endDay), STAGE_Z.shipped);
    const prev = points.length > 0 ? points[points.length - 1] : null;
    if (!prev) {
      points.push({ x: stPt.x, y: 0.42, z: stPt.z, day: p.shipDay, dist: 0, stage: "shipped" });
      return points;
    }
    for (let step = 1; step <= 4; step++) {
      const f = step / 4;
      const sm = f * f * (3 - 2 * f);
      const mx = prev.x + (stPt.x - prev.x) * sm;
      const mz = prev.z + (stPt.z - prev.z) * sm;
      const last = points[points.length - 1];
      accumDist += Math.hypot(mx - last.x, mz - last.z);
      points.push({ x: mx, y: 0.42, z: mz, day: p.shipDay, dist: accumDist, stage: "shipped" });
    }
  }
  return points;
}

function collectSpotlightStops(p: PackedFeatureLayout, startDay: number, endDay: number): SpotlightWaypoint[] {
  const stops: SpotlightWaypoint[] = [];
  let lastStage: StageKey | null = null;
  for (const s of p.feature.stages) {
    if (s.day > endDay) continue;
    if (s.day < startDay && stops.length > 0) {
      stops[0] = { ...stops[0], stage: s.stage, date: s.date, milestone: s.milestone };
      lastStage = s.stage;
      continue;
    }
    if (s.stage === lastStage) continue;
    const clampedDay = Math.max(startDay, s.day);
    const laneOff = s.stage === "shipped" ? STAGE_Z.shipped : STAGE_Z[s.stage] + p.laneJitter * LANE_SPREAD_Z;
    const pt = coursePoint(dayToU(clampedDay, startDay, endDay), laneOff);
    stops.push({
      x: pt.x,
      y: 0.48,
      z: pt.z,
      day: clampedDay,
      stage: s.stage,
      date: s.date,
      milestone: s.milestone,
    });
    lastStage = s.stage;
  }
  return stops;
}

/**
 * Samples a feature's EXACT smooth curved route (matching laneJitter and stage transitions!)
 * for the sleek single-feature pixel ribbon & delicate waypoint gems — zero blocky planks!
 */
export function buildSpotlightWaypoints(
  p: PackedFeatureLayout,
  startDay: number,
  endDay: number,
): {
  points: SpotlightPathPoint[];
  stops: SpotlightWaypoint[];
  startedBefore: boolean;
} {
  const stages = p.feature.stages;
  if (!stages.length) return { points: [], stops: [], startedBefore: false };
  return {
    points: sampleSpotlightPoints(p, startDay, endDay),
    stops: collectSpotlightStops(p, startDay, endDay),
    startedBefore: stages[0].day < startDay,
  };
}
