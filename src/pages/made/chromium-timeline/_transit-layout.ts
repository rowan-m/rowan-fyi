/**
 * Shared 3D Mode 7 Circuit world-space coordinate math.
 * Exact parity between CPU hit-testing / spotlight routes / Dino Mini-Game and GPU InstancedMesh shaders.
 *
 * Coordinate convention:
 *   X: Timeline axis (left = startDay at -HALF_SPAN_X, right = endDay at +HALF_SPAN_X)
 *   Y: Elevation (0 = Mode 7 road surface, +Y = parabolic stage-jump arcs, rising Milestone bars, Dino jump)
 *   Z: Lifecycle highways ordered top-to-bottom (back-to-front):
 *        Incubating -> Prototyping -> Origin Trial -> Intent to Ship -> Approved (3x LGTM) -> Shipped (Bar Chart + Dino)
 */

import { STAGE_INDEX_MAP } from "./_data";
import type { DatasetSlice, Feature, Milestone, StageKey } from "./_types";

export const HALF_SPAN_X = 76;
export const WORLD_SPAN_X = HALF_SPAN_X * 2;

/** Wide 14-day swooping parabolic flight across medians so mid-cycle stage jumps are unmistakably visible. */
export const SWITCH_DAYS = 14.0;
export const SHIP_SURGE_DAYS = 8.5;
export const LANE_SPREAD_Z = 2.4;

/** Standard chronological Chromium lifecycle top-to-bottom (back-to-front on the Mode 7 plane). */
export const STAGE_Z: Readonly<Record<StageKey, number>> = {
  incubating: -30,
  prototype: -18,
  origin_trial: -6,
  shipping: 6,
  approved: 18,
  shipped: 31,
};

/** Array indexed by STAGE_INDEX_MAP (0..5) for GLSL uniform/constant parity. */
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

/** Dino runs right along the front edge of the Shipped bar-chart boulevard so it never clips into bar faces. */
export const DINO_RAIL_Z = STAGE_Z.shipped + 2.25;

export function dayToWorldX(day: number, startDay: number, endDay: number): number {
  const span = Math.max(1, endDay - startDay);
  return -HALF_SPAN_X + ((day - startDay) / span) * WORLD_SPAN_X;
}

export function worldXToDay(x: number, startDay: number, endDay: number): number {
  const frac = (x + HALF_SPAN_X) / WORLD_SPAN_X;
  return startDay + frac * Math.max(1, endDay - startDay);
}

/** Computes crisp 3D low-poly bar-chart height for a milestone's shipped feature count. */
export function computeMilestoneBarHeight(shippedCount: number, maxCount: number): number {
  if (shippedCount <= 0) return 0.4;
  const norm = shippedCount / Math.max(12, maxCount);
  return 2.0 + norm * 7.2;
}

function hashFeatureId(featureId: number, salt: number): number {
  // Split 53-bit ChromeStatus IDs into 32-bit halves so Math.imul preserves full entropy.
  const lo = featureId % 4294967296;
  const hi = Math.floor(featureId / 4294967296);
  let h = (lo ^ Math.imul(hi, 0x9e3779b1) ^ salt) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/** Deterministic normalized lane value in [-1, 1] for spreading sprites across each highway's tarmac. */
export function computeLaneJitter(featureId: number): number {
  return (hashFeatureId(featureId, 0x243f6a88) / 0xffffffff) * 2 - 1;
}

/** Deterministic easing exponent in [1.08, 3.1] so features progress at their own distinct pace. */
export function computePaceExp(featureId: number): number {
  return 1.08 + (hashFeatureId(featureId, 0x85a308d3) / 0xffffffff) * 2.02;
}

export interface MilestoneStation {
  milestone: Milestone;
  x: number;
  z: number;
  barWidth: number;
  barHeight: number;
  shippedFeatures: Feature[];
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
}

export interface PackedFeatureLayout {
  feature: Feature;
  index: number;
  /** Up to 6 chronological stage day offsets (unused slots = 1e9) */
  times: [number, number, number, number, number, number];
  /** Up to 6 stage indices (0..5) matching STAGE_INDEX_MAP */
  stageIds: [number, number, number, number, number, number];
  /** Exact ship day if shipped inside/before endDay, else -1e9 */
  shipDay: number;
  laneJitter: number;
  paceExp: number;
  barHeight: number;
}

export interface TransitWorldLayout {
  startDay: number;
  endDay: number;
  maxStationShipped: number;
  stations: MilestoneStation[];
  packed: PackedFeatureLayout[];
  packedByFid: Map<number, PackedFeatureLayout>;
  transitions: StageTransitionArc[];
}

function buildFeatureTransitions(p: PackedFeatureLayout, startDay: number, endDay: number): StageTransitionArc[] {
  const arcs: StageTransitionArc[] = [];
  const stages = p.feature.stages;
  for (let k = 1; k < Math.min(6, stages.length); k++) {
    const prev = stages[k - 1];
    const cur = stages[k];
    if (prev.stage === cur.stage) continue;
    if (cur.day < startDay - SWITCH_DAYS || cur.day > endDay) continue;

    const fromStageIdx = STAGE_INDEX_MAP[prev.stage];
    const toStageIdx = STAGE_INDEX_MAP[cur.stage];
    const isShip = cur.stage === "shipped";
    const durationDays = isShip ? SHIP_SURGE_DAYS : SWITCH_DAYS;

    const fromX = dayToWorldX(Math.max(startDay, cur.day), startDay, endDay);
    const fromZ = STAGE_Z_ARRAY[fromStageIdx] + p.laneJitter * LANE_SPREAD_Z;

    let toX = fromX;
    let toZ = STAGE_Z_ARRAY[toStageIdx] + p.laneJitter * LANE_SPREAD_Z;
    if (isShip) {
      toZ = STAGE_Z.shipped;
    } else {
      const nextStageDay = k + 1 < stages.length ? stages[k + 1].day : endDay + 45;
      const segStart = Math.max(startDay, cur.day);
      const segEnd = Math.max(segStart + 1, nextStageDay);
      const landDay = Math.min(segEnd, segStart + durationDays);
      const segFrac = Math.max(0, Math.min(1, (landDay - segStart) / (segEnd - segStart)));
      // Non-zero launch velocity so transitions sweep diagonally forward across the Mode 7 track!
      const eased = 0.35 * segFrac + 0.65 * Math.pow(segFrac, p.paceExp);
      const xLandDay = segStart + (segEnd - segStart) * eased;
      toX = dayToWorldX(Math.min(endDay, xLandDay), startDay, endDay);
    }

    const laneSpan = Math.abs(toZ - fromZ);
    const peakY = isShip ? Math.max(6.5, p.barHeight + 2.8) : Math.min(10.8, 4.8 + laneSpan * 0.17);
    arcs.push({
      featureIndex: p.index,
      fromStageIdx,
      toStageIdx,
      startDay: cur.day,
      durationDays,
      fromX,
      fromZ,
      toX,
      toZ,
      peakY,
    });
  }
  return arcs;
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

  let maxStationShipped = 12;
  for (const list of byMstone.values()) {
    if (list.length > maxStationShipped) maxStationShipped = list.length;
  }

  const stations: MilestoneStation[] = [];
  const barHeightByMstone = new Map<number, number>();
  for (const m of milestones) {
    if (m.stableDay < startDay || m.stableDay > endDay) continue;
    const shippedFeatures = (byMstone.get(m.mstone) ?? []).sort(
      (a, b) => b.counts.totalActivity - a.counts.totalActivity || a.name.localeCompare(b.name),
    );
    const barHeight = computeMilestoneBarHeight(shippedFeatures.length, maxStationShipped);
    barHeightByMstone.set(m.mstone, barHeight);
    stations.push({
      milestone: m,
      x: dayToWorldX(m.stableDay, startDay, endDay),
      z: STAGE_Z.shipped,
      barWidth: m.cadenceDays <= 16 ? 3.2 : 4.2,
      barHeight,
      shippedFeatures,
    });
  }

  const packed: PackedFeatureLayout[] = [];
  const packedByFid = new Map<number, PackedFeatureLayout>();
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
    const barHeight = f.shippedMilestone ? (barHeightByMstone.get(f.shippedMilestone) ?? 3.5) : 3.5;

    const item: PackedFeatureLayout = {
      feature: f,
      index: i,
      times,
      stageIds,
      shipDay,
      laneJitter: computeLaneJitter(f.id),
      paceExp: computePaceExp(f.id),
      barHeight,
    };
    packed.push(item);
    packedByFid.set(f.id, item);
    transitions.push(...buildFeatureTransitions(item, startDay, endDay));
  }

  return { startDay, endDay, maxStationShipped, stations, packed, packedByFid, transitions };
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(0.0001, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export interface EvaluatedTrainPos {
  visible: boolean;
  x: number;
  y: number;
  z: number;
  stageIdx: number;
  airborne: boolean;
  docked: boolean;
}

/**
 * Evaluates a feature sprite's exact 3D position at `playheadDay`.
 * Matches the GLSL GPU billboard shader line-for-line so CPU hit-testing aligns identically with rendered sprites.
 */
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
    const shipAge = playheadDay - p.shipDay;
    if (shipAge > SHIP_SURGE_DAYS + 1.5 || p.shipDay < startDay) {
      // Absorbed into the Milestone Bar-Chart tower!
      const stationX = dayToWorldX(Math.max(startDay, p.shipDay), startDay, endDay);
      return {
        visible: false,
        x: stationX,
        y: p.barHeight,
        z: STAGE_Z.shipped,
        stageIdx: 5,
        airborne: false,
        docked: true,
      };
    }
    const shipFrac = smoothstep(0, SHIP_SURGE_DAYS, shipAge);
    const stationX = dayToWorldX(Math.max(startDay, p.shipDay), startDay, endDay);
    const fromZ = STAGE_Z_ARRAY[prevStage] + p.laneJitter * LANE_SPREAD_Z;
    const z = fromZ + (STAGE_Z.shipped - fromZ) * shipFrac;
    const peakY = Math.max(6.5, p.barHeight + 2.8);
    const y = 0.6 + Math.sin(shipFrac * Math.PI) * peakY + shipFrac * (p.barHeight * 0.45);
    return { visible: true, x: stationX, y, z, stageIdx: 5, airborne: true, docked: false };
  }

  const stageChanged = activeIdx > 0 && prevStage !== curStage;
  const switchAge = playheadDay - enteredDay;
  const switchFrac = stageChanged ? smoothstep(0, SWITCH_DAYS, switchAge) : 1;
  const airborne = stageChanged && switchAge >= 0 && switchAge < SWITCH_DAYS;

  const segStart = Math.max(startDay, enteredDay);
  const segEnd = Math.max(segStart + 1, nextDay);
  const segFrac = Math.max(0, Math.min(1, (playheadDay - segStart) / (segEnd - segStart)));
  const eased = 0.35 * segFrac + 0.65 * Math.pow(segFrac, p.paceExp);
  const xDay = segStart + (segEnd - segStart) * eased;

  const fromZ = STAGE_Z_ARRAY[prevStage] + p.laneJitter * LANE_SPREAD_Z;
  const toZ = STAGE_Z_ARRAY[curStage] + p.laneJitter * LANE_SPREAD_Z;
  const z = fromZ + (toZ - fromZ) * switchFrac;
  const laneSpan = Math.abs(toZ - fromZ);
  const arcH = stageChanged ? Math.min(10.8, 4.8 + laneSpan * 0.17) : 0;
  const arcSwayX = stageChanged ? Math.sin(switchFrac * Math.PI) * p.laneJitter * 2.2 : 0;
  const x = dayToWorldX(xDay, startDay, endDay) + arcSwayX;
  const y = 0.55 + Math.sin(switchFrac * Math.PI) * arcH;

  return { visible: true, x, y, z, stageIdx: curStage, airborne, docked: false };
}

export interface SpotlightWaypoint {
  x: number;
  y: number;
  z: number;
  stage: StageKey;
  date: string;
  milestone: number | null;
}

/** Builds crisp elevated Start -> Stage Stops -> Launch waypoints for a single spotlighted feature. */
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

  let curX = dayToWorldX(clampedStart, startDay, endDay);
  let curZ = STAGE_Z[curStage];
  const yRail = 1.25;

  const points: { x: number; y: number; z: number; stage: StageKey }[] = [
    { x: curX, y: yRail, z: curZ, stage: curStage },
  ];
  const stops: SpotlightWaypoint[] = [
    { x: curX, y: yRail, z: curZ, stage: curStage, date: stages[0].date, milestone: stages[0].milestone },
  ];

  for (const s of stages) {
    if (s.day <= clampedStart || s.day > endDay || s.stage === curStage) continue;
    const nextX = dayToWorldX(s.day, startDay, endDay);
    const nextZ = STAGE_Z[s.stage];
    const dz = Math.abs(nextZ - curZ);
    const dxAvail = Math.max(0, nextX - curX);
    const rampW = Math.min(dz * 0.55, dxAvail * 0.65, 8);
    const elbowX = Math.max(curX, nextX - rampW);

    if (elbowX > curX + 0.1) {
      points.push({ x: elbowX, y: yRail, z: curZ, stage: curStage });
    }
    points.push({ x: nextX, y: yRail, z: nextZ, stage: s.stage });
    stops.push({ x: nextX, y: yRail, z: nextZ, stage: s.stage, date: s.date, milestone: s.milestone });
    curX = nextX;
    curZ = nextZ;
    curStage = s.stage;
  }

  if (curStage !== "shipped" && p.shipDay < -1e8) {
    const endX = dayToWorldX(endDay, startDay, endDay);
    if (endX > curX + 0.1) {
      points.push({ x: endX, y: yRail, z: curZ, stage: curStage });
    }
  }

  return { points, stops, startedBefore };
}
