/**
 * Shared 3D SNES Overworld / Micro Machines winding course math & CPU feature evaluator.
 * Single source of truth across hit-testing, seasonal overworld map, feature trails,
 * single-feature spotlight ribbon, stacked Milestone piles, Dino physics, and shared GPU buffers.
 */

import { STAGE_INDEX_MAP, STAGE_ORDER, dayOffsetToMs } from "./_data";
import type { DatasetSlice, Feature, FeatureType, Milestone, StageKey } from "./_types";

export const HALF_SPAN_X = 104;

export const CURVE_AMP1 = 23.5;
export const CURVE_FREQ1 = 1.26;
export const CURVE_PHASE1 = 0.36;
export const CURVE_AMP2 = 4.5;
export const CURVE_FREQ2 = 0.7;
export const CURVE_PHASE2 = 0.1;
export const CURVE_Z_BIAS = -2.0;

export const SWITCH_DAYS = 7.5;
export const SHIP_SURGE_DAYS = 2.6;
export const LANE_SPREAD_Z = 1.95;
export const VEHICLE_BASE_SIZE = 2.18;
export const PIT_WAIT_DAYS = 24.0;
export const PIT_MERGE_DAYS = 3.2;
export const PARK_DRIVE_DAYS = 3.2;
export const DINO_LAG_DAYS = 14.0;

export const BRICK_W = 1.44;
export const BRICK_H = 0.58;
export const BRICK_D = 1.34;
export const BRICK_LAYER_STEP = 0.6;
export const BRICK_STAGGER_DAYS = 0.06;

/** Stride in floats for the shared CPU->GPU dynamic feature state buffer (Cars + Shadows + Picking). */
export const FEATURE_DYN_STRIDE = 10;

export const STAGE_Z: Readonly<Record<StageKey, number>> = {
  incubating: -15.0,
  prototype: -9.2,
  origin_trial: -3.4,
  shipping: 2.4,
  approved: 8.2,
  shipped: 15.2,
};

export const STAGE_Z_ARRAY: readonly number[] = [
  STAGE_Z.incubating,
  STAGE_Z.prototype,
  STAGE_Z.origin_trial,
  STAGE_Z.shipping,
  STAGE_Z.approved,
  STAGE_Z.shipped,
];

export const DINO_RAIL_OFFSET = STAGE_Z.shipped + 2.6;
export const RIVER_CROSS_U = -0.235;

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

export function dinoTrackPoint(u: number, onShippedLane = false): { x: number; z: number; frame: CourseFrame } {
  return coursePoint(u, onShippedLane ? STAGE_Z.shipped : DINO_RAIL_OFFSET);
}

export type SeasonKey = "winter" | "spring" | "summer" | "autumn";

/** Maps a UTC calendar timestamp to its primary meteorological season (winter=Dec-Feb, spring=Mar-May, etc.). */
export function getSeasonAtMs(tMs: number): SeasonKey {
  const m = new Date(tMs).getUTCMonth();
  if (m >= 2 && m < 5) return "spring";
  if (m >= 5 && m < 8) return "summer";
  if (m >= 8 && m < 11) return "autumn";
  return "winter";
}

export function getSeasonAtU(u: number, baseMs: number, startDay: number, endDay: number): SeasonKey {
  return getSeasonAtMs(dayOffsetToMs(baseMs, uToDay(u, startDay, endDay)));
}

/** Shared helper identifying the first 2-week release cadence Milestone (M153). */
export function isExpressStartStation(stations: readonly MilestoneStation[], index: number): boolean {
  if (index <= 0 || index >= stations.length) return false;
  const cur = stations[index].milestone;
  const prev = stations[index - 1].milestone;
  return (cur.cadenceDays <= 16 || cur.mstone >= 153) && prev.cadenceDays > 16 && prev.mstone < 153;
}

export function findExpressStartDay(stations: readonly MilestoneStation[]): number | null {
  for (let i = 1; i < stations.length; i++) {
    const m = stations[i].milestone;
    if (m.cadenceDays <= 16 || m.mstone >= 153) return m.stableDay;
  }
  return null;
}

function hashFeatureId(featureId: number, salt: number): number {
  const lo = featureId % 4294967296;
  const hi = Math.floor(featureId / 4294967296);
  let h = (lo ^ Math.imul(hi, 0x9e3779b1) ^ salt) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

const SUB_TRACK_NORM: readonly number[] = [-1.0, -0.34, 0.34, 1.0];

/** Spreads cars across 4 distinct parallel sub-tracks inside each lane with subtle jitter. */
export function computeLaneJitter(featureId: number): number {
  const h = hashFeatureId(featureId, 0x243f6a88);
  const sub = SUB_TRACK_NORM[h & 3];
  const fine = (((h >>> 8) & 0xff) / 255 - 0.5) * 0.22;
  return Math.max(-1.05, Math.min(1.05, sub + fine));
}

/** Deterministic drafting spread (0..24 days) so pelotons race in a readable formation instead of clumping. */
export function computeMicroLagDays(featureId: number): number {
  return (hashFeatureId(featureId, 0x85a308d3) / 0xffffffff) * 24.0;
}

/** Deterministic paint livery variant (0..5) for visual separation between nearby same-type vehicles. */
export function computePaintVariant(featureId: number, vehicleTypeIdx: number): number {
  // Keep hearses solemn dark black
  if (vehicleTypeIdx === 3) return 0;
  return hashFeatureId(featureId, 0x6a09e667) % 6;
}

export function featureTypeToBrickKind(ft: FeatureType): number {
  if (ft === "deprecation") return 2;
  if (ft === "existing" || ft === "psa" || ft === "enterprise") return 1;
  return 0;
}

const DUNE_BUGGY_CATS = new Set(["Graphics", "Multimedia", "WebRTC", "WebAssembly"]);
const QUAD_BIKE_CATS = new Set(["User input", "Device", "Capabilities (Fugu)", "Isolated Web Apps-specific API"]);
const FORMULA_CATS = new Set(["Network / Connectivity", "Performance", "Service Worker", "Realtime / Communication"]);
const VAN_CATS = new Set(["Security", "Offline / Storage"]);
const HATCH_CATS = new Set(["JavaScript", "Web Components"]);

/**
 * Maps feature type + Chrome component to 1 of 8 distinct 4-direction vehicle silhouettes:
 *  0 = Sports Coupe (CSS / default new), 1 = Rally Hatchback (JS / updates),
 *  2 = Armoured Van (Security / Storage / PSA), 3 = Black Hearse (Deprecations & Removals),
 *  4 = Dune Buggy (Graphics / Media / WebRTC / Wasm), 5 = Quad Bike (Input / Device / Capabilities),
 *  6 = Formula Racer (Network / Perf / SW / Realtime), 7 = Pickup Truck (DOM).
 */
export function featureTypeToVehicleIdx(ft: FeatureType, category?: string): number {
  if (ft === "deprecation") return 3;
  if (category) {
    if (DUNE_BUGGY_CATS.has(category)) return 4;
    if (QUAD_BIKE_CATS.has(category)) return 5;
    if (FORMULA_CATS.has(category)) return 6;
    if (VAN_CATS.has(category)) return 2;
    if (category === "DOM") return 7;
    if (HATCH_CATS.has(category)) return 1;
  }
  if (ft === "psa" || ft === "enterprise") return 2;
  if (ft === "existing") return 1;
  return 0;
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
  shippedFeatures: Feature[];
}

export interface StackedBrickSpec {
  feature: Feature;
  featureIndex: number;
  brickKind: number;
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
  stageIdx: number;
  isTransition: boolean;
}

export interface PackedFeatureLayout {
  feature: Feature;
  index: number;
  times: [number, number, number, number, number, number];
  stageIds: [number, number, number, number, number, number];
  vehicleTypeIdx: number;
  paintVariant: number;
  shipHandoffDay: number;
  parkX: number;
  parkZ: number;
  laneJitter: number;
  microLagDays: number;
  pileHeight: number;
}

export interface ActivityBin {
  lgtm: number;
  blinkDev: number;
  github: number;
  total: number;
}

export interface TransitWorldLayout {
  baseMs: number;
  startDay: number;
  endDay: number;
  stations: MilestoneStation[];
  stationDayByMstone: Map<number, number>;
  packed: PackedFeatureLayout[];
  packedByFid: Map<number, PackedFeatureLayout>;
  bricks: StackedBrickSpec[];
  trailSegments: ActiveTrailSegment[];
  activityBins: ActivityBin[];
  stagePeaks: Record<StageKey, number>;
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
  tx: number;
  tz: number;
  stageIdx: number;
  airborne: boolean;
  docked: boolean;
  staging: boolean;
}

function computeEffectiveLag(p: PackedFeatureLayout, playheadDay: number, nextRaw: number): number {
  if (nextRaw >= 1e8) return p.microLagDays;
  const daysToNext = nextRaw - playheadDay;
  if (daysToNext >= 22) return p.microLagDays;
  // Pull forward smoothly toward the front of the pack as a feature approaches its next stage hop!
  const surge = 1 - smoothstep(0, 22, daysToNext);
  return p.microLagDays * (1 - surge * 0.82);
}

export function evaluateTrainWorldPos(
  p: PackedFeatureLayout,
  playheadDay: number,
  startDay: number,
  endDay: number,
): EvaluatedTrainPos {
  const t0 = p.times[0];
  if (playheadDay < t0) {
    if (t0 > startDay + 1.0 && t0 <= endDay && playheadDay >= t0 - PIT_WAIT_DAYS) {
      const entryStage = p.stageIds[0];
      const fr = courseFrame(dayToU(Math.min(endDay, t0), startDay, endDay));
      const pitOff = STAGE_Z.incubating - 4.0 - Math.abs(p.laneJitter) * 1.9;
      const entryOff = STAGE_Z_ARRAY[entryStage] + p.laneJitter * LANE_SPREAD_Z;
      const mergeFrac = smoothstep(t0 - PIT_MERGE_DAYS, t0, playheadDay);
      const laneOff = pitOff + (entryOff - pitOff) * mergeFrac;
      return {
        visible: true,
        x: fr.x + fr.nx * laneOff,
        y: 0.08 + Math.sin(mergeFrac * Math.PI) * 0.7,
        z: fr.z + fr.nz * laneOff,
        tx: fr.tx,
        tz: fr.tz,
        stageIdx: entryStage,
        airborne: false,
        docked: false,
        staging: true,
      };
    }
    return {
      visible: false,
      x: 0,
      y: 0,
      z: 0,
      tx: 1,
      tz: 0,
      stageIdx: 0,
      airborne: false,
      docked: false,
      staging: false,
    };
  }

  let activeIdx = 0;
  for (let k = 1; k < 6; k++) {
    if (playheadDay >= p.times[k]) activeIdx = k;
  }

  const curStage = p.stageIds[activeIdx];
  const prevStage = activeIdx > 0 ? p.stageIds[activeIdx - 1] : curStage;
  const enteredDay = p.times[activeIdx];
  const nextRaw = activeIdx < 5 ? p.times[activeIdx + 1] : 1e9;
  const nextDay = nextRaw < 1e8 ? nextRaw : endDay;

  if (p.shipHandoffDay > -1e8 && playheadDay >= p.shipHandoffDay) {
    const fr = courseFrame(dayToU(Math.max(startDay, p.shipHandoffDay), startDay, endDay));
    const stX = fr.x + fr.nx * STAGE_Z.shipped;
    const stZ = fr.z + fr.nz * STAGE_Z.shipped;
    const parkFrac = smoothstep(p.shipHandoffDay, p.shipHandoffDay + PARK_DRIVE_DAYS, playheadDay);
    return {
      visible: true,
      x: stX + (p.parkX - stX) * parkFrac,
      y: 0.08 + Math.sin(parkFrac * Math.PI) * 0.65,
      z: stZ + (p.parkZ - stZ) * parkFrac,
      tx: fr.tx,
      tz: fr.tz,
      stageIdx: 5,
      airborne: false,
      docked: true,
      staging: false,
    };
  }

  const stageChanged = activeIdx > 0 && prevStage !== curStage;
  const stageGap = Math.max(1.8, nextDay - enteredDay);
  const switchDur = Math.min(SWITCH_DAYS, Math.max(1.6, stageGap * 0.72));
  const switchAge = playheadDay - enteredDay;
  const switchFrac = stageChanged ? smoothstep(0, switchDur, switchAge) : 1;
  const airborne = stageChanged && switchAge >= 0 && switchAge < switchDur;

  const lag = computeEffectiveLag(p, playheadDay, nextRaw);
  const xDay = Math.max(startDay, Math.max(enteredDay, Math.min(endDay, playheadDay) - lag));
  const fr = courseFrame(dayToU(Math.min(endDay, xDay), startDay, endDay));
  const fromOff = STAGE_Z_ARRAY[prevStage] + p.laneJitter * LANE_SPREAD_Z;
  const toOff = STAGE_Z_ARRAY[curStage] + p.laneJitter * LANE_SPREAD_Z;
  const laneOff = fromOff + (toOff - fromOff) * switchFrac;
  const arcSway = stageChanged ? Math.sin(switchFrac * Math.PI) * p.laneJitter * 1.1 : 0;
  const laneSpan = Math.abs(toOff - fromOff);
  const arcH = stageChanged ? Math.min(6.8, 2.6 + laneSpan * 0.16) : 0;

  return {
    visible: true,
    x: fr.x + fr.nx * laneOff + fr.tx * arcSway,
    y: 0.08 + Math.sin(switchFrac * Math.PI) * arcH,
    z: fr.z + fr.nz * laneOff + fr.tz * arcSway,
    tx: fr.tx,
    tz: fr.tz,
    stageIdx: switchFrac > 0.35 ? curStage : prevStage,
    airborne,
    docked: false,
    staging: false,
  };
}

/**
 * Evaluates all features once per frame directly into a flat Float32Array (stride 10)
 * shared by Vehicle billboards, Ground shadows, hover picking, and spotlight cursor.
 * Layout per feature i (offset o = i * 10):
 *  [0..3]: x, y, z, sx (sx <= 0 means hidden)
 *  [4..7]: tx, tz, sy, tiltRad
 *  [8..9]: stageIdx, flags (0 = moving, 1 = staging/parked)
 */
function writeStagingSlot(
  p: PackedFeatureLayout,
  playheadDay: number,
  startDay: number,
  endDay: number,
  invSpan2: number,
  w1: number,
  w2: number,
  dzScale1: number,
  dzScale2: number,
  out: Float32Array,
  o: number,
): void {
  const t0 = p.times[0];
  if (t0 <= startDay + 1.0 || t0 > endDay || playheadDay < t0 - PIT_WAIT_DAYS) {
    out[o + 3] = 0;
    return;
  }
  const entryStage = p.stageIds[0];
  const u = -1 + (Math.min(endDay, t0) - startDay) * invSpan2;
  const a1 = u * w1 + CURVE_PHASE1;
  const a2 = u * w2 + CURVE_PHASE2;
  const cx = u * HALF_SPAN_X;
  const cz = Math.sin(a1) * CURVE_AMP1 + Math.cos(a2) * CURVE_AMP2 + CURVE_Z_BIAS;
  const dz = Math.cos(a1) * dzScale1 - Math.sin(a2) * dzScale2;
  const invL = 1 / Math.hypot(HALF_SPAN_X, dz);
  const tx = HALF_SPAN_X * invL;
  const tz = dz * invL;
  const pitOff = STAGE_Z.incubating - 4.0 - Math.abs(p.laneJitter) * 1.9;
  const entryOff = STAGE_Z_ARRAY[entryStage] + p.laneJitter * LANE_SPREAD_Z;
  const mergeFrac = smoothstep(t0 - PIT_MERGE_DAYS, t0, playheadDay);
  const laneOff = pitOff + (entryOff - pitOff) * mergeFrac;
  const sz = VEHICLE_BASE_SIZE * smoothstep(0, 2.5, playheadDay - (t0 - PIT_WAIT_DAYS)) * 0.82;
  out[o] = cx - tz * laneOff;
  out[o + 1] = 0.08 + Math.sin(mergeFrac * Math.PI) * 0.7;
  out[o + 2] = cz + tx * laneOff;
  out[o + 3] = sz;
  out[o + 4] = tx;
  out[o + 5] = tz;
  out[o + 6] = sz;
  out[o + 7] = -0.14 * (1 - mergeFrac);
  out[o + 8] = entryStage;
  out[o + 9] = 1;
}

function writeParkedSlot(
  p: PackedFeatureLayout,
  playheadDay: number,
  startDay: number,
  invSpan2: number,
  w1: number,
  w2: number,
  dzScale1: number,
  dzScale2: number,
  out: Float32Array,
  o: number,
): void {
  const u = -1 + (Math.max(startDay, p.shipHandoffDay) - startDay) * invSpan2;
  const a1 = u * w1 + CURVE_PHASE1;
  const a2 = u * w2 + CURVE_PHASE2;
  const cx = u * HALF_SPAN_X;
  const cz = Math.sin(a1) * CURVE_AMP1 + Math.cos(a2) * CURVE_AMP2 + CURVE_Z_BIAS;
  const dz = Math.cos(a1) * dzScale1 - Math.sin(a2) * dzScale2;
  const invL = 1 / Math.hypot(HALF_SPAN_X, dz);
  const tx = HALF_SPAN_X * invL;
  const tz = dz * invL;
  const stX = cx - tz * STAGE_Z.shipped;
  const stZ = cz + tx * STAGE_Z.shipped;
  const parkFrac = smoothstep(p.shipHandoffDay, p.shipHandoffDay + PARK_DRIVE_DAYS, playheadDay);
  const sz = VEHICLE_BASE_SIZE * 0.86;
  out[o] = stX + (p.parkX - stX) * parkFrac;
  out[o + 1] = 0.08 + Math.sin(parkFrac * Math.PI) * 0.65;
  out[o + 2] = stZ + (p.parkZ - stZ) * parkFrac;
  out[o + 3] = sz;
  out[o + 4] = tx;
  out[o + 5] = tz;
  out[o + 6] = sz;
  out[o + 7] = 0.14 * (1 - parkFrac);
  out[o + 8] = 5;
  out[o + 9] = 1;
}

function writeMovingSlot(
  p: PackedFeatureLayout,
  playheadDay: number,
  startDay: number,
  endDay: number,
  invSpan2: number,
  w1: number,
  w2: number,
  dzScale1: number,
  dzScale2: number,
  out: Float32Array,
  o: number,
): void {
  let activeIdx = 0;
  for (let k = 1; k < 6; k++) {
    if (playheadDay >= p.times[k]) activeIdx = k;
  }

  const curStage = p.stageIds[activeIdx];
  const prevStage = activeIdx > 0 ? p.stageIds[activeIdx - 1] : curStage;
  const enteredDay = p.times[activeIdx];
  const nextRaw = activeIdx < 5 ? p.times[activeIdx + 1] : 1e9;
  const nextDay = nextRaw < 1e8 ? nextRaw : endDay;

  const stageChanged = activeIdx > 0 && prevStage !== curStage;
  const stageGap = Math.max(1.8, nextDay - enteredDay);
  const switchDur = Math.min(SWITCH_DAYS, Math.max(1.6, stageGap * 0.72));
  const switchAge = playheadDay - enteredDay;
  const switchFrac = stageChanged ? smoothstep(0, switchDur, switchAge) : 1;

  const lag = computeEffectiveLag(p, playheadDay, nextRaw);
  const xDay = Math.max(startDay, Math.max(enteredDay, Math.min(endDay, playheadDay) - lag));
  const u = -1 + (Math.min(endDay, xDay) - startDay) * invSpan2;
  const a1 = u * w1 + CURVE_PHASE1;
  const a2 = u * w2 + CURVE_PHASE2;
  const cx = u * HALF_SPAN_X;
  const cz = Math.sin(a1) * CURVE_AMP1 + Math.cos(a2) * CURVE_AMP2 + CURVE_Z_BIAS;
  const dz = Math.cos(a1) * dzScale1 - Math.sin(a2) * dzScale2;
  const invL = 1 / Math.hypot(HALF_SPAN_X, dz);
  const tx = HALF_SPAN_X * invL;
  const tz = dz * invL;

  const fromOff = STAGE_Z_ARRAY[prevStage] + p.laneJitter * LANE_SPREAD_Z;
  const toOff = STAGE_Z_ARRAY[curStage] + p.laneJitter * LANE_SPREAD_Z;
  const laneOff = fromOff + (toOff - fromOff) * switchFrac;
  const sinArc = stageChanged ? Math.sin(switchFrac * Math.PI) : 0;
  const arcSway = sinArc * p.laneJitter * 1.1;
  const arcH = stageChanged ? Math.min(6.8, 2.6 + Math.abs(toOff - fromOff) * 0.16) : 0;

  let squashX = 1;
  let squashY = 1;
  if (stageChanged && switchAge >= switchDur && switchAge < switchDur + 3.0) {
    const bFrac = (switchAge - switchDur) / 3.0;
    const b = Math.sin(bFrac * Math.PI) * (1 - bFrac);
    squashX = 1 + b * 0.2;
    squashY = 1 - b * 0.16;
  }

  const baseSz = VEHICLE_BASE_SIZE * smoothstep(0, 2.0, playheadDay - p.times[0]) * (1 + sinArc * 0.22);
  out[o] = cx - tz * laneOff + tx * arcSway;
  out[o + 1] = 0.08 + sinArc * arcH;
  out[o + 2] = cz + tx * laneOff + tz * arcSway;
  out[o + 3] = baseSz * squashX;
  out[o + 4] = tx;
  out[o + 5] = tz;
  out[o + 6] = baseSz * squashY;
  out[o + 7] = stageChanged && switchFrac < 0.99 ? (0.5 - switchFrac) * 0.28 : 0;
  out[o + 8] = switchFrac > 0.35 ? curStage : prevStage;
  out[o + 9] = 0;
}

export function evaluateAllFeaturesIntoBuffer(
  layout: TransitWorldLayout,
  playheadDay: number,
  out: Float32Array,
): void {
  const { packed, startDay, endDay } = layout;
  const invSpan2 = 2 / Math.max(1, endDay - startDay);
  const w1 = Math.PI * CURVE_FREQ1;
  const w2 = Math.PI * CURVE_FREQ2;
  const dzScale1 = CURVE_AMP1 * w1;
  const dzScale2 = CURVE_AMP2 * w2;

  for (let i = 0; i < packed.length; i++) {
    const p = packed[i];
    const o = i * FEATURE_DYN_STRIDE;
    if (playheadDay < p.times[0]) {
      writeStagingSlot(p, playheadDay, startDay, endDay, invSpan2, w1, w2, dzScale1, dzScale2, out, o);
    } else if (p.shipHandoffDay > -1e8 && playheadDay >= p.shipHandoffDay) {
      writeParkedSlot(p, playheadDay, startDay, invSpan2, w1, w2, dzScale1, dzScale2, out, o);
    } else {
      writeMovingSlot(p, playheadDay, startDay, endDay, invSpan2, w1, w2, dzScale1, dzScale2, out, o);
    }
  }
}

function collectTrailSampleDays(p: PackedFeatureLayout, beginDay: number, stopDay: number, stepDays = 18): number[] {
  const daySet = new Set<number>([beginDay, stopDay]);
  for (let d = beginDay + stepDays; d < stopDay; d += stepDays) {
    daySet.add(d);
  }
  for (let k = 1; k < 6; k++) {
    const td = p.times[k];
    if (td < beginDay || td > stopDay) continue;
    daySet.add(td);
    const nextTd = k < 5 && p.times[k + 1] < 1e8 ? p.times[k + 1] : stopDay;
    const dur = Math.min(SWITCH_DAYS, Math.max(1.6, (nextTd - td) * 0.72));
    for (let sub = 1; sub <= 4; sub++) {
      const sd = td + (dur * sub) / 4;
      if (sd < stopDay) daySet.add(sd);
    }
  }
  return [...daySet].sort((a, b) => a - b);
}

function buildFeatureTrailSegments(p: PackedFeatureLayout, startDay: number, endDay: number): ActiveTrailSegment[] {
  const segs: ActiveTrailSegment[] = [];
  const t0 = p.times[0];
  if (t0 > endDay) return segs;

  const beginDay = Math.max(startDay, t0);
  const stopDay = p.shipHandoffDay > -1e8 ? Math.min(endDay, p.shipHandoffDay) : endDay;
  if (stopDay <= beginDay + 0.5) return segs;

  const days = collectTrailSampleDays(p, beginDay, stopDay, 18);
  let prev = evaluateTrainWorldPos(p, days[0], startDay, endDay);
  for (let i = 1; i < days.length; i++) {
    const curDay = days[i];
    const cur = evaluateTrainWorldPos(p, curDay - 0.001, startDay, endDay);
    if (prev.visible && cur.visible && Math.hypot(cur.x - prev.x, cur.z - prev.z) > 0.06) {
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
        stageIdx: cur.stageIdx,
        isTransition: isTrans,
      });
    }
    prev = cur;
  }

  if (p.shipHandoffDay > -1e8 && p.shipHandoffDay >= startDay && p.shipHandoffDay <= endDay && prev.visible) {
    const stPt = coursePoint(dayToU(p.shipHandoffDay, startDay, endDay), STAGE_Z.shipped);
    if (Math.hypot(stPt.x - prev.x, stPt.z - prev.z) > 0.15) {
      segs.push({
        featureIndex: p.index,
        x1: prev.x,
        y1: 0.22,
        z1: prev.z,
        x2: stPt.x,
        y2: 0.22,
        z2: stPt.z,
        day1: p.shipHandoffDay,
        day2: p.shipHandoffDay + SHIP_SURGE_DAYS,
        stageIdx: 5,
        isTransition: true,
      });
    }
  }
  return segs;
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

      const jitterT = computeLaneJitter(f.id + 17) * 0.07;
      const jitterN = computeLaneJitter(f.id + 31) * 0.07;
      const yawRad = -st.headingRad + computeLaneJitter(f.id + 53) * 0.08;
      const tintMix = hashFeatureId(f.id, 0x517cc1b7) / 0xffffffff;

      const preStage = f.stages.length >= 2 ? f.stages[f.stages.length - 2].stage : "approved";
      const fromPt = coursePoint(st.u, STAGE_Z[preStage] + p.laneJitter * LANE_SPREAD_Z);
      const launchDay = st.milestone.stableDay + rank * BRICK_STAGGER_DAYS;
      const landDay = launchDay + SHIP_SURGE_DAYS;

      p.shipHandoffDay = launchDay;
      const total = st.shippedFeatures.length;
      const isTight = st.milestone.cadenceDays <= 16;
      const shoulderRows = total > 18 ? 2 : 1;
      const perRow = Math.ceil(total / shoulderRows);
      const pRow = Math.floor(rank / perRow);
      const pSlot = rank % perRow;
      const maxSpan = isTight ? 7.2 : 13.5;
      const stepT = perRow > 1 ? Math.min(1.65, maxSpan / (perRow - 1)) : 0;
      let riverBias = 0;
      if (st.u < RIVER_CROSS_U && RIVER_CROSS_U - st.u < 0.14) riverBias = -4.2;
      else if (st.u > RIVER_CROSS_U && st.u - RIVER_CROSS_U < 0.14) riverBias = 3.6;
      const parkT = (pSlot - (perRow - 1) * 0.5) * stepT + riverBias + computeLaneJitter(f.id + 71) * 0.25;
      const parkN = 4.2 + pRow * 2.0 + Math.abs(p.laneJitter) * 0.75;
      p.parkX = st.x + st.tx * parkT + st.nx * parkN;
      p.parkZ = st.z + st.tz * parkT + st.nz * parkN;

      const localT = (col - 0.5) * (BRICK_W + 0.14) + jitterT;
      const localN = (row - 0.5) * (BRICK_D + 0.14) + jitterN;

      bricks.push({
        feature: f,
        featureIndex: p.index,
        brickKind: featureTypeToBrickKind(f.featureType),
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

function buildActivityBins(slice: DatasetSlice, binCount = 64): ActivityBin[] {
  const bins: ActivityBin[] = Array.from({ length: binCount }, () => ({ lgtm: 0, blinkDev: 0, github: 0, total: 0 }));
  const span = Math.max(1, slice.endDay - slice.startDay);
  for (const ev of slice.allEvents) {
    const idx = Math.max(0, Math.min(binCount - 1, Math.floor(((ev.day - slice.startDay) / span) * binCount)));
    const b = bins[idx];
    if (ev.type === "lgtm") b.lgtm += ev.count;
    else if (ev.type === "blink_dev") b.blinkDev += ev.count;
    else if (ev.type === "github_issue" || ev.type === "github_comment") b.github += ev.count;
    b.total += ev.count;
  }
  return bins;
}

/** O(N + span) sweep-line peak simultaneous count per stage across [startDay, endDay]. */
function computeStagePeaks(features: readonly Feature[], startDay: number, endDay: number): Record<StageKey, number> {
  const d0 = Math.floor(startDay);
  const span = Math.max(1, Math.min(1500, Math.ceil(endDay) - d0));
  const deltas = new Int32Array((span + 2) * 6);

  for (const f of features) {
    if (!f.stages.length) continue;
    let prevStageIdx = -1;
    for (const s of f.stages) {
      const idx = STAGE_INDEX_MAP[s.stage];
      if (idx === prevStageIdx) continue;
      const dayOff = Math.ceil(s.day) - d0;
      if (dayOff > span) break;
      const clamped = Math.max(0, dayOff);
      if (prevStageIdx >= 0) deltas[clamped * 6 + prevStageIdx] -= 1;
      deltas[clamped * 6 + idx] += 1;
      prevStageIdx = idx;
    }
  }

  const running = new Int32Array(6);
  const peakArr = new Int32Array([1, 1, 1, 1, 1, 1]);
  for (let d = 0; d <= span; d++) {
    const off = d * 6;
    for (let k = 0; k < 6; k++) {
      running[k] += deltas[off + k];
      if (running[k] > peakArr[k]) peakArr[k] = running[k];
    }
  }

  return {
    incubating: peakArr[0],
    prototype: peakArr[1],
    origin_trial: peakArr[2],
    shipping: peakArr[3],
    approved: peakArr[4],
    shipped: peakArr[5],
  };
}

function buildMilestoneStations(
  milestones: readonly Milestone[],
  features: readonly Feature[],
  startDay: number,
  endDay: number,
): {
  stations: MilestoneStation[];
  stationByMstone: Map<number, MilestoneStation>;
  stationDayByMstone: Map<number, number>;
} {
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
  const stationDayByMstone = new Map<number, number>();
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
      shippedFeatures,
    };
    stations.push(st);
    stationByMstone.set(m.mstone, st);
    stationDayByMstone.set(m.mstone, m.stableDay);
  }
  return { stations, stationByMstone, stationDayByMstone };
}

export function buildTransitWorldLayout(slice: DatasetSlice): TransitWorldLayout {
  const { baseMs, startDay, endDay, milestones, features } = slice;
  const { stations, stationByMstone, stationDayByMstone } = buildMilestoneStations(
    milestones,
    features,
    startDay,
    endDay,
  );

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

    const st = f.shippedMilestone ? stationByMstone.get(f.shippedMilestone) : undefined;
    const shipHandoffDay = st ? st.milestone.stableDay : -1e9;

    const vehicleTypeIdx = featureTypeToVehicleIdx(f.featureType, f.category);
    const item: PackedFeatureLayout = {
      feature: f,
      index: i,
      vehicleTypeIdx,
      paintVariant: computePaintVariant(f.id, vehicleTypeIdx),
      times,
      stageIds,
      shipHandoffDay,
      parkX: st ? st.x + st.nx * 4.8 : 0,
      parkZ: st ? st.z + st.nz * 4.8 : 0,
      laneJitter: computeLaneJitter(f.id),
      microLagDays: computeMicroLagDays(f.id),
      pileHeight: st ? st.pileHeight : 2.6,
    };
    packed.push(item);
    packedByFid.set(f.id, item);
  }

  const bricks = buildMilestoneBricks(stations, packedByFid);
  const trailSegments: ActiveTrailSegment[] = [];
  for (const item of packed) {
    trailSegments.push(...buildFeatureTrailSegments(item, startDay, endDay));
  }
  // Sort ascending by day1 so the GPU clamps instanceCount to visible segments only (0 on Frame 1!).
  trailSegments.sort((a, b) => a.day1 - b.day1);

  return {
    baseMs,
    startDay,
    endDay,
    stations,
    stationDayByMstone,
    packed,
    packedByFid,
    bricks,
    trailSegments,
    activityBins: buildActivityBins(slice, 64),
    stagePeaks: computeStagePeaks(features, startDay, endDay),
  };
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
  const stopDay = p.shipHandoffDay > -1e8 ? Math.min(endDay, p.shipHandoffDay) : endDay;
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
    const stKey = STAGE_ORDER[pos.stageIdx] ?? "incubating";
    points.push({ x: pos.x, y: 0.44, z: pos.z, day: d, dist: accumDist, stage: stKey });
  }

  if (p.shipHandoffDay > -1e8 && p.shipHandoffDay >= startDay && p.shipHandoffDay <= endDay) {
    const stPt = coursePoint(dayToU(p.shipHandoffDay, startDay, endDay), STAGE_Z.shipped);
    const prev = points.length > 0 ? points[points.length - 1] : null;
    if (!prev) {
      points.push({ x: stPt.x, y: 0.44, z: stPt.z, day: p.shipHandoffDay, dist: 0, stage: "shipped" });
      return points;
    }
    for (let step = 1; step <= 4; step++) {
      const f = step / 4;
      const sm = f * f * (3 - 2 * f);
      const mx = prev.x + (stPt.x - prev.x) * sm;
      const mz = prev.z + (stPt.z - prev.z) * sm;
      const last = points[points.length - 1];
      accumDist += Math.hypot(mx - last.x, mz - last.z);
      points.push({ x: mx, y: 0.44, z: mz, day: p.shipHandoffDay, dist: accumDist, stage: "shipped" });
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
      y: 0.5,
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
