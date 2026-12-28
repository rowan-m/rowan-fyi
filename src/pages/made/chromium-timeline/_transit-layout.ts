/**
 * Shared 3D Micro Machines / Super Mario winding circuit world-space math.
 * Exact parity between CPU hit-testing, permanent active-feature trails, stacked Milestone feature piles,
 * Dino Mini-Game physics, and GPU InstancedMesh shaders.
 *
 * Coordinate convention:
 *   X: Timeline axis (left = startDay at -HALF_SPAN_X, right = endDay at +HALF_SPAN_X)
 *   Y: Elevation (0 = track surface, +Y = stacked feature bricks, parabolic stage jumps, Dino leap)
 *   Z: Winding S-curve trackOffsetZ(x) + 6 slim lifecycle lanes ordered top-to-bottom:
 *        Incubating -> Prototyping -> Origin Trial -> Intent to Ship -> Approved (3x LGTM) -> Shipped
 */

import { STAGE_INDEX_MAP } from "./_data";
import type { DatasetSlice, Feature, Milestone, StageKey } from "./_types";

export const HALF_SPAN_X = 76;
export const WORLD_SPAN_X = HALF_SPAN_X * 2;

export const SWITCH_DAYS = 13.0;
export const SHIP_SURGE_DAYS = 7.0;
export const LANE_SPREAD_Z = 1.15;

/** Dino trails 16 days behind the active frontier so every Milestone feature pile finishes stacking before Dino leaps it! */
export const DINO_LAG_DAYS = 16.0;

/** Individual shipped brick dimensions in each 2x2 Milestone pile. */
export const BRICK_W = 1.48;
export const BRICK_H = 0.84;
export const BRICK_D = 1.38;
export const BRICK_LAYER_STEP = 0.88;
export const BRICK_STAGGER_DAYS = 0.14;

/** Standard chronological Chromium lifecycle ordered top-to-bottom (sleek 10-unit spacing). */
export const STAGE_Z: Readonly<Record<StageKey, number>> = {
  incubating: -25,
  prototype: -15,
  origin_trial: -5,
  shipping: 5,
  approved: 15,
  shipped: 26,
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
export const DINO_RAIL_Z_OFFSET = 2.85;

/** Graceful Micro Machines S-curve winding along the timeline (shared identically between CPU & GLSL!). */
export function trackCurveZ(worldX: number): number {
  const u = worldX / HALF_SPAN_X;
  return Math.sin(u * Math.PI * 1.1) * 7.8 + Math.cos(u * Math.PI * 0.55) * 2.2 - 1.2;
}

export function laneWorldZ(stageBaseZ: number, worldX: number): number {
  return stageBaseZ + trackCurveZ(worldX);
}

export function dinoTrackZ(worldX: number): number {
  return STAGE_Z.shipped + DINO_RAIL_Z_OFFSET + trackCurveZ(worldX);
}

export function dayToWorldX(day: number, startDay: number, endDay: number): number {
  const span = Math.max(1, endDay - startDay);
  return -HALF_SPAN_X + ((day - startDay) / span) * WORLD_SPAN_X;
}

export function worldXToDay(x: number, startDay: number, endDay: number): number {
  const frac = (x + HALF_SPAN_X) / WORLD_SPAN_X;
  return startDay + frac * Math.max(1, endDay - startDay);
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
  x: number;
  z: number;
  pileWidth: number;
  pileHeight: number;
  layers: number;
  shippedFeatures: Feature[];
}

export interface StackedBrickSpec {
  feature: Feature;
  featureIndex: number;
  stationX: number;
  stationZ: number;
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
 * Matches the GLSL billboard & shadow shaders identically along the winding S-curve.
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
    // Once a feature starts shipping, its individual 3D StackedBrickSpec flies into the Milestone pile!
    const stationX = dayToWorldX(Math.max(startDay, p.shipDay), startDay, endDay);
    return {
      visible: false,
      x: stationX,
      y: p.pileHeight,
      z: laneWorldZ(STAGE_Z.shipped, stationX),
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

  const arcSwayX = stageChanged ? Math.sin(switchFrac * Math.PI) * p.laneJitter * 1.6 : 0;
  const x = dayToWorldX(xDay, startDay, endDay) + arcSwayX;
  const curveZ = trackCurveZ(x);

  const fromZ = STAGE_Z_ARRAY[prevStage] + p.laneJitter * LANE_SPREAD_Z;
  const toZ = STAGE_Z_ARRAY[curStage] + p.laneJitter * LANE_SPREAD_Z;
  const z = fromZ + (toZ - fromZ) * switchFrac + curveZ;
  const laneSpan = Math.abs(toZ - fromZ);
  const arcH = stageChanged ? Math.min(9.5, 4.0 + laneSpan * 0.16) : 0;
  const y = 0.48 + Math.sin(switchFrac * Math.PI) * arcH;

  return { visible: true, x, y, z, stageIdx: curStage, airborne, docked: false };
}

function collectTrailSampleDays(p: PackedFeatureLayout, beginDay: number, stopDay: number): number[] {
  const daySet = new Set<number>([beginDay, stopDay]);
  for (let d = beginDay + 14; d < stopDay; d += 14) {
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

/** Pre-samples crisp, permanent curved past trails for every feature (rendered in 1 GPU draw call, zero future trails!). */
function buildFeatureTrailSegments(p: PackedFeatureLayout, startDay: number, endDay: number): ActiveTrailSegment[] {
  const segs: ActiveTrailSegment[] = [];
  const t0 = p.times[0];
  if (t0 > endDay) return segs;

  const beginDay = Math.max(startDay, t0);
  const stopDay = p.shipDay > -1e8 ? Math.min(endDay, p.shipDay) : endDay;
  if (stopDay <= beginDay + 0.5) return segs;

  const days = collectTrailSampleDays(p, beginDay, stopDay);
  let prev = evaluateTrainWorldPos(p, days[0], startDay, endDay);
  for (let i = 1; i < days.length; i++) {
    const curDay = days[i];
    const cur = evaluateTrainWorldPos(p, curDay - 0.001, startDay, endDay);
    if (prev.visible && cur.visible && Math.hypot(cur.x - prev.x, cur.z - prev.z) > 0.06) {
      const isTrans = prev.airborne || cur.airborne || prev.stageIdx !== cur.stageIdx;
      segs.push({
        featureIndex: p.index,
        x1: prev.x,
        y1: isTrans ? Math.max(0.26, prev.y * 0.42) : 0.22,
        z1: prev.z,
        x2: cur.x,
        y2: isTrans ? Math.max(0.26, cur.y * 0.42) : 0.22,
        z2: cur.z,
        day1: days[i - 1],
        day2: curDay,
        stageIdx: cur.stageIdx,
        shipDay: p.shipDay,
        isTransition: isTrans,
      });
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
    const fromX = dayToWorldX(Math.max(startDay, cur.day), startDay, endDay);
    const fromZ = laneWorldZ(STAGE_Z_ARRAY[fromStageIdx] + p.laneJitter * LANE_SPREAD_Z, fromX);

    const nextStageDay = k + 1 < stages.length ? stages[k + 1].day : endDay + 45;
    const segStart = Math.max(startDay, cur.day);
    const segEnd = Math.max(segStart + 1, nextStageDay);
    const landDay = Math.min(segEnd, segStart + SWITCH_DAYS);
    const segFrac = Math.max(0, Math.min(1, (landDay - segStart) / (segEnd - segStart)));
    const eased = 0.38 * segFrac + 0.62 * Math.pow(segFrac, p.paceExp);
    const toX = dayToWorldX(Math.min(endDay, segStart + (segEnd - segStart) * eased), startDay, endDay);
    const toZ = laneWorldZ(STAGE_Z_ARRAY[toStageIdx] + p.laneJitter * LANE_SPREAD_Z, toX);

    const laneSpan = Math.abs(STAGE_Z_ARRAY[toStageIdx] - STAGE_Z_ARRAY[fromStageIdx]);
    const peakY = Math.min(9.5, 4.0 + laneSpan * 0.16);
    arcs.push({
      featureIndex: p.index,
      fromStageIdx,
      toStageIdx,
      startDay: cur.day,
      durationDays: SWITCH_DAYS,
      fromX,
      fromZ,
      toX,
      toZ,
      peakY,
      swayX: p.laneJitter * 1.6,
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

      const jitterX = computeLaneJitter(f.id + 17) * 0.08;
      const jitterZ = computeLaneJitter(f.id + 31) * 0.08;
      const yawRad = computeLaneJitter(f.id + 53) * 0.09;
      const tintMix = hashFeatureId(f.id, 0x517cc1b7) / 0xffffffff;

      const preStage = f.stages.length >= 2 ? f.stages[f.stages.length - 2].stage : "approved";
      const fromZ = laneWorldZ(STAGE_Z[preStage] + p.laneJitter * LANE_SPREAD_Z, st.x);
      const launchDay = st.milestone.stableDay + rank * BRICK_STAGGER_DAYS;
      const landDay = launchDay + SHIP_SURGE_DAYS;

      bricks.push({
        feature: f,
        featureIndex: p.index,
        stationX: st.x,
        stationZ: st.z,
        fromZ,
        launchDay,
        landDay,
        targetX: st.x + (col - 0.5) * (BRICK_W + 0.14) + jitterX,
        targetY: 0.14 + layer * BRICK_LAYER_STEP + BRICK_H * 0.5,
        targetZ: st.z + (row - 0.5) * (BRICK_D + 0.14) + jitterZ,
        yawRad,
        tintMix,
      });
    }
  }
  return bricks;
}

export function buildTransitWorldLayout(slice: DatasetSlice): TransitWorldLayout {
  const { startDay, endDay, milestones, features } = slice;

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
    const x = dayToWorldX(m.stableDay, startDay, endDay);
    const z = laneWorldZ(STAGE_Z.shipped, x);
    const layers = Math.max(1, Math.ceil(shippedFeatures.length / 4));
    const pileHeight = shippedFeatures.length > 0 ? layers * BRICK_LAYER_STEP + 0.18 : 0.35;
    const st: MilestoneStation = {
      milestone: m,
      x,
      z,
      pileWidth: 3.3,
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
  return { startDay, endDay, stations, packed, packedByFid, bricks, trailSegments, transitions };
}

export interface SpotlightWaypoint {
  x: number;
  y: number;
  z: number;
  stage: StageKey;
  date: string;
  milestone: number | null;
}

/** Builds crisp elevated Start -> Stage Stops -> Launch waypoints following the winding S-curve. */
export function buildSpotlightWaypoints(
  p: PackedFeatureLayout,
  startDay: number,
  endDay: number,
): {
  points: { x: number; y: number; z: number; stage: StageKey }[];
  stops: SpotlightWaypoint[];
  startedBefore: boolean;
} {
  const stages = p.feature.stages;
  if (!stages.length) return { points: [], stops: [], startedBefore: false };

  const startedBefore = stages[0].day < startDay;
  const clampedStart = Math.max(startDay, stages[0].day);
  let curStage: StageKey = stages[0].stage;
  for (const s of stages) {
    if (s.day <= clampedStart) curStage = s.stage;
  }

  let curDay = clampedStart;
  const startX = dayToWorldX(curDay, startDay, endDay);
  const yRail = 1.25;

  const points: { x: number; y: number; z: number; stage: StageKey }[] = [
    { x: startX, y: yRail, z: laneWorldZ(STAGE_Z[curStage], startX), stage: curStage },
  ];
  const stops: SpotlightWaypoint[] = [
    {
      x: startX,
      y: yRail,
      z: laneWorldZ(STAGE_Z[curStage], startX),
      stage: curStage,
      date: stages[0].date,
      milestone: stages[0].milestone,
    },
  ];

  const appendCurvedRun = (dStart: number, dEnd: number, stage: StageKey) => {
    const steps = Math.max(1, Math.ceil((dEnd - dStart) / 14));
    for (let i = 1; i <= steps; i++) {
      const d = dStart + ((dEnd - dStart) * i) / steps;
      const x = dayToWorldX(d, startDay, endDay);
      points.push({ x, y: yRail, z: laneWorldZ(STAGE_Z[stage], x), stage });
    }
  };

  for (const s of stages) {
    if (s.day <= clampedStart || s.day > endDay || s.stage === curStage) continue;
    const rampDays = Math.min(12, Math.max(2, (s.day - curDay) * 0.45));
    const elbowDay = Math.max(curDay, s.day - rampDays);
    if (elbowDay > curDay + 0.5) {
      appendCurvedRun(curDay, elbowDay, curStage);
    }
    const nextX = dayToWorldX(s.day, startDay, endDay);
    const nextZ = laneWorldZ(STAGE_Z[s.stage], nextX);
    points.push({ x: nextX, y: yRail + 0.5, z: nextZ, stage: s.stage });
    stops.push({ x: nextX, y: yRail, z: nextZ, stage: s.stage, date: s.date, milestone: s.milestone });
    curDay = s.day;
    curStage = s.stage;
  }

  if (curStage !== "shipped" && p.shipDay < -1e8 && endDay > curDay + 0.5) {
    appendCurvedRun(curDay, endDay, curStage);
  }

  return { points, stops, startedBefore };
}
