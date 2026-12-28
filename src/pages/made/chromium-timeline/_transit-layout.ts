/**
 * Shared 3D Voxel Transit world-space coordinate math.
 * Exact parity between CPU hit-testing / spotlight routes and the GPU InstancedMesh vertex shader.
 *
 * Coordinate convention:
 *   X: Timeline axis (left = startDay at -HALF_SPAN_X, right = endDay at +HALF_SPAN_X)
 *   Y: Elevation (0 = desert ground/rail bed, +Y = voxel height, hops, adoption towers, event bubbles)
 *   Z: Subway trunks (back-to-front: OT Loop -> Incubate -> I2P -> I2S Sent -> Approved -> Shipped -> Dino Rail)
 */

import { STAGE_INDEX_MAP } from "./_data";
import type { DatasetSlice, Feature, Milestone, StageKey } from "./_types";

export const HALF_SPAN_X = 76;
export const WORLD_SPAN_X = HALF_SPAN_X * 2;
export const SWITCH_DAYS = 5.5;
export const LANE_SPREAD_Z = 3.1;

/** Z-coordinates of the 6 Subway Lines (back-to-front -> top-to-bottom in isometric & flat views). */
export const STAGE_Z: Readonly<Record<StageKey, number>> = {
  origin_trial: -27,
  incubating: -16,
  prototype: -5,
  shipping: 6,
  approved: 16,
  shipped: 27,
};

/** Array indexed by STAGE_INDEX_MAP (0..5) for uniform upload to GLSL! */
export const STAGE_Z_ARRAY: readonly number[] = [
  STAGE_Z.incubating, // 0
  STAGE_Z.prototype, // 1
  STAGE_Z.origin_trial, // 2
  STAGE_Z.shipping, // 3
  STAGE_Z.approved, // 4
  STAGE_Z.shipped, // 5
];

export const TRUNK_DISPLAY_ORDER: readonly StageKey[] = [
  "origin_trial",
  "incubating",
  "prototype",
  "shipping",
  "approved",
  "shipped",
];

export const DINO_RAIL_Z = 37;

export function dayToWorldX(day: number, startDay: number, endDay: number): number {
  const span = Math.max(1, endDay - startDay);
  return -HALF_SPAN_X + ((day - startDay) / span) * WORLD_SPAN_X;
}

export function worldXToDay(x: number, startDay: number, endDay: number): number {
  const frac = (x + HALF_SPAN_X) / WORLD_SPAN_X;
  return startDay + frac * Math.max(1, endDay - startDay);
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

/** Deterministic normalized lane value in [-1, 1] for spreading trains across each trunk's multi-rail bed. */
export function computeLaneJitter(featureId: number): number {
  return (hashFeatureId(featureId, 0x243f6a88) / 0xffffffff) * 2 - 1;
}

/** Deterministic easing exponent in [1.12, 2.8] so individual trains cruise at distinct paces toward transitions. */
export function computePaceExp(featureId: number): number {
  return 1.12 + (hashFeatureId(featureId, 0x85a308d3) / 0xffffffff) * 1.68;
}

export interface MilestoneStation {
  milestone: Milestone;
  x: number;
  z: number;
  shippedFeatures: Feature[];
}

export interface DockSlot {
  offsetX: number;
  offsetZ: number;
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
  dockOffsetX: number;
  dockOffsetZ: number;
}

export interface TransitWorldLayout {
  startDay: number;
  endDay: number;
  stations: MilestoneStation[];
  packed: PackedFeatureLayout[];
  packedByFid: Map<number, PackedFeatureLayout>;
}

function assignStationDockSlots(shippedFeatures: readonly Feature[]): Map<number, DockSlot> {
  const slots = new Map<number, DockSlot>();
  const cols = 4;
  const rows = Math.max(1, Math.ceil(shippedFeatures.length / cols));
  for (let idx = 0; idx < shippedFeatures.length; idx++) {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const offsetX = (col - (cols - 1) * 0.5) * 1.02;
    const offsetZ = (row - (rows - 1) * 0.5) * 0.84;
    slots.set(shippedFeatures[idx].id, { offsetX, offsetZ });
  }
  return slots;
}

export function buildTransitWorldLayout(slice: DatasetSlice): TransitWorldLayout {
  const { startDay, endDay, milestones, features } = slice;

  // Group features shipped within [startDay, endDay] by milestone
  const byMstone = new Map<number, Feature[]>();
  for (const f of features) {
    if (f.shippedMilestone && f.shippedDay !== null && f.shippedDay >= startDay && f.shippedDay <= endDay) {
      const list = byMstone.get(f.shippedMilestone);
      if (list) list.push(f);
      else byMstone.set(f.shippedMilestone, [f]);
    }
  }

  const stations: MilestoneStation[] = [];
  const allDockSlots = new Map<number, DockSlot>();

  for (const m of milestones) {
    if (m.stableDay < startDay || m.stableDay > endDay) continue;
    const shippedFeatures = (byMstone.get(m.mstone) ?? []).sort(
      (a, b) => b.counts.totalActivity - a.counts.totalActivity || a.name.localeCompare(b.name),
    );
    stations.push({
      milestone: m,
      x: dayToWorldX(m.stableDay, startDay, endDay),
      z: STAGE_Z.shipped,
      shippedFeatures,
    });
    const slots = assignStationDockSlots(shippedFeatures);
    for (const [fid, slot] of slots) {
      allDockSlots.set(fid, slot);
    }
  }

  // Assign neat dock slots to any pre-range shipped features (e.g., M143 with 2026 activity)
  const preRangeShipped = features.filter((f) => f.shippedDay !== null && f.shippedDay < startDay);
  for (const [fid, slot] of assignStationDockSlots(preRangeShipped)) {
    allDockSlots.set(fid, slot);
  }

  const packed: PackedFeatureLayout[] = [];
  const packedByFid = new Map<number, PackedFeatureLayout>();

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
    const laneJitter = computeLaneJitter(f.id);
    const paceExp = computePaceExp(f.id);
    const slot = allDockSlots.get(f.id);

    const item: PackedFeatureLayout = {
      feature: f,
      index: i,
      times,
      stageIds,
      shipDay,
      laneJitter,
      paceExp,
      dockOffsetX: slot ? slot.offsetX : laneJitter * 1.8,
      dockOffsetZ: slot ? slot.offsetZ : laneJitter * 2.2,
    };
    packed.push(item);
    packedByFid.set(f.id, item);
  }

  return { startDay, endDay, stations, packed, packedByFid };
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
  docked: boolean;
}

/**
 * Evaluates a feature train's exact 3D position at `playheadDay`.
 * Matches the GLSL GPU vertex shader line-for-line so CPU hit-testing aligns identically with rendered voxels!
 */
export function evaluateTrainWorldPos(
  p: PackedFeatureLayout,
  playheadDay: number,
  startDay: number,
  endDay: number,
): EvaluatedTrainPos {
  const t0 = p.times[0];
  if (playheadDay < t0) {
    return { visible: false, x: 0, y: 0, z: 0, stageIdx: 0, docked: false };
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
  const switchFrac = activeIdx > 0 ? smoothstep(0, SWITCH_DAYS, playheadDay - enteredDay) : 1;

  const isShippedNow = p.shipDay > -1e8 && playheadDay >= p.shipDay;
  const shipSurgeFrac = isShippedNow ? smoothstep(0, SWITCH_DAYS, playheadDay - p.shipDay) : 0;

  // Individual train pace: cruises organically along its current subway trunk and converges onto exact transition dates!
  const segStart = Math.max(startDay, enteredDay);
  const segEnd = Math.max(segStart + 1, nextDay);
  const segFrac = Math.max(0, Math.min(1, (playheadDay - segStart) / (segEnd - segStart)));
  const xDay = segStart + (segEnd - segStart) * Math.pow(segFrac, p.paceExp);

  let x = dayToWorldX(xDay, startDay, endDay);
  let z =
    STAGE_Z_ARRAY[prevStage] +
    (STAGE_Z_ARRAY[curStage] - STAGE_Z_ARRAY[prevStage]) * switchFrac +
    p.laneJitter * LANE_SPREAD_Z;
  let y = 0.72 + Math.sin(switchFrac * Math.PI) * (activeIdx > 0 && prevStage !== curStage ? 2.4 : 0);

  if (isShippedNow) {
    const stationX = dayToWorldX(Math.max(startDay, p.shipDay), startDay, endDay);
    const targetX = stationX + p.dockOffsetX;
    const targetZ = STAGE_Z.shipped + p.dockOffsetZ;
    const fromZ = STAGE_Z_ARRAY[prevStage] + p.laneJitter * LANE_SPREAD_Z;
    x = stationX + (targetX - stationX) * shipSurgeFrac;
    z = fromZ + (targetZ - fromZ) * shipSurgeFrac;
    y = 0.72 + Math.sin(shipSurgeFrac * Math.PI) * 3.1;
  }

  return {
    visible: true,
    x,
    y,
    z,
    stageIdx: curStage,
    docked: isShippedNow && shipSurgeFrac >= 0.99,
  };
}

export interface SpotlightWaypoint {
  x: number;
  y: number;
  z: number;
  stage: StageKey;
  date: string;
  milestone: number | null;
}

/** Builds crisp 45° octilinear 3D spotlight waypoints (Start -> Stage Stops -> Launch/Active) for a single feature. */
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
  const yRail = 1.15;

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
    const rampW = Math.min(dz * 0.7, dxAvail * 0.65, 8);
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

  // If unshipped inside range, extend cleanly to endDay
  if (curStage !== "shipped" && p.shipDay < -1e8) {
    const endX = dayToWorldX(endDay, startDay, endDay);
    if (endX > curX + 0.1) {
      points.push({ x: endX, y: yRail, z: curZ, stage: curStage });
    }
  }

  return { points, stops, startedBefore };
}
