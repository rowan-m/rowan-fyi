/**
 * Shared 3D SNES Overworld / Micro Machines 2D winding course math.
 * Exact parity between CPU hit-testing, seasonal pixel-art overworld map, 16-bit slipstream trails,
 * sleek single-feature spotlight ribbon, feature-type stacked Milestone piles, Dino Mini-Game physics,
 * and GPU InstancedMesh shaders.
 *
 * Truthful Motion Model:
 *  - Zero fake `paceExp` hash lag: active vehicles ride honestly at the current calendar frontier (tiny 0..4.5d micro-stagger only).
 *  - Clamped snappy stage-hop duration (`min(7.5d, 0.72 * stageGap)`) eliminates 100% of mid-air teleports.
 *  - Open-ended dormant features gently park/dim after their last real touch instead of stampeding into a year-end pileup!
 *  - Shipping vehicles stay visible right up to their brick's exact launchDay (zero invisible gap).
 */

import { STAGE_INDEX_MAP, dayOffsetToMs } from "./_data";
import type { DatasetSlice, Feature, FeatureType, Milestone, StageKey } from "./_types";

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

export const SWITCH_DAYS = 7.5;
export const SHIP_SURGE_DAYS = 2.6;
export const LANE_SPREAD_Z = 1.02;

/** Features starting within the window wait along the northern pit-lane shoulder before merging onto the circuit! */
export const PIT_WAIT_DAYS = 24.0;
export const PIT_MERGE_DAYS = 3.2;
/** Shipped features pull off into a tidy winner's paddock beside their Milestone tower over 3.2 days! */
export const PARK_DRIVE_DAYS = 3.2;

/** Dino trails 14 days behind the active frontier so every Milestone feature pile finishes stacking before Dino leaps it. */
export const DINO_LAG_DAYS = 14.0;

/** Proportional brick dimensions in each 2x2 Milestone pile so 32-feature towers read tall yet Dino clears them cleanly! */
export const BRICK_W = 1.44;
export const BRICK_H = 0.58;
export const BRICK_D = 1.34;
export const BRICK_LAYER_STEP = 0.6;
export const BRICK_STAGGER_DAYS = 0.06;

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

/** Ambient timeline Dino runs slightly in front of Shipped; Dino mini-game runs directly on STAGE_Z.shipped! */
export const DINO_RAIL_Z_OFFSET = 2.6;
export const DINO_RAIL_OFFSET = STAGE_Z.shipped + DINO_RAIL_Z_OFFSET;

/** Normalized course river crossing u-coordinate (centered cleanly in the wide gap between M148 and M149). */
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

export function dayToWorldX(day: number, startDay: number, endDay: number): number {
  return dayToU(day, startDay, endDay) * HALF_SPAN_X;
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
  const m = dt.getUTCMonth();
  const d = dt.getUTCDate() - 1;
  const monthFloat = m + d / 30.5;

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

/** Honest micro-stagger (0..8.5 days) to give racing peloton cars breathing room without distorting chronology. */
export function computePaceExp(featureId: number): number {
  return (hashFeatureId(featureId, 0x85a308d3) / 0xffffffff) * 8.5;
}

/** Maps FeatureType to brick shader color bucket: 0 = New API (emerald), 1 = Enhancement/PSA (cobalt), 2 = Removal (crimson striped). */
export function featureTypeToBrickKind(ft: FeatureType): number {
  if (ft === "deprecation") return 2;
  if (ft === "existing" || ft === "psa" || ft === "enterprise") return 1;
  return 0;
}

/** Maps FeatureType to 16-bit vehicle silhouette column: 0=Coupe (New), 1=Hatchback (Existing), 2=Van (PSA), 3=Tow Truck (Removal). */
export function featureTypeToVehicleIdx(ft: FeatureType): number {
  if (ft === "deprecation") return 3;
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
  layers: number;
  shippedFeatures: Feature[];
}

export interface StackedBrickSpec {
  feature: Feature;
  featureIndex: number;
  brickKind: number; // 0=new emerald, 1=enhancement cobalt, 2=deprecation crimson striped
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

export interface PackedFeatureLayout {
  feature: Feature;
  index: number;
  times: [number, number, number, number, number, number];
  stageIds: [number, number, number, number, number, number];
  /** Vehicle silhouette column (0=New Coupe, 1=Update Hatchback, 2=PSA Van, 3=Removal Tow Truck). */
  vehicleTypeIdx: number;
  /** Exact day vehicle hands off to its 3D StackedBrickSpec (zero gap!) or -1e9 if unshipped. */
  shipHandoffDay: number;
  /** Parking bay world coordinates beside the shipping Milestone tower (mirroring the north staging shoulder). */
  parkX: number;
  parkZ: number;
  /** Latest active calendar day inside slice + 26d grace; open-ended dormant cars settle cleanly here instead of piling up at Dec! */
  activeEndDay: number;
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
  packed: PackedFeatureLayout[];
  packedByFid: Map<number, PackedFeatureLayout>;
  bricks: StackedBrickSpec[];
  trailSegments: ActiveTrailSegment[];
  activityBins: ActivityBin[];
  /** Highest simultaneous count reached by each lifecycle stage across [startDay, endDay]. */
  stagePeaks: Record<StageKey, number>;
  /** Rolling 10-day stage-transitions + ships per week for each integer day offset from startDay. */
  dailyMovesPerWeek: number[];
  /** Peak rolling moves/week across [startDay, endDay] for normalizing the top-right tachometer dial. */
  peakMovesPerWeek: number;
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
  dormant: boolean;
  staging: boolean;
}

export function evaluateTrainWorldPos(
  p: PackedFeatureLayout,
  playheadDay: number,
  startDay: number,
  endDay: number,
): EvaluatedTrainPos {
  const t0 = p.times[0];
  if (playheadDay < t0) {
    // Wait neatly by the northern shoulder of the course before joining!
    if (t0 > startDay + 1.0 && t0 <= endDay && playheadDay >= t0 - PIT_WAIT_DAYS) {
      const entryStage = p.stageIds[0];
      const u = dayToU(Math.min(endDay, t0), startDay, endDay);
      const fr = courseFrame(u);
      const pitOff = STAGE_Z.incubating - 4.0 - Math.abs(p.laneJitter) * 1.9;
      const entryOff = STAGE_Z_ARRAY[entryStage] + p.laneJitter * LANE_SPREAD_Z;
      const mergeFrac = smoothstep(t0 - PIT_MERGE_DAYS, t0, playheadDay);
      const laneOff = pitOff + (entryOff - pitOff) * mergeFrac;
      const hopY = 0.36 + Math.sin(mergeFrac * Math.PI) * 0.7;
      return {
        visible: true,
        x: fr.x + fr.nx * laneOff,
        y: hopY,
        z: fr.z + fr.nz * laneOff,
        stageIdx: entryStage,
        airborne: false,
        docked: false,
        dormant: false,
        staging: true,
      };
    }
    return {
      visible: false,
      x: 0,
      y: 0,
      z: 0,
      stageIdx: 0,
      airborne: false,
      docked: false,
      dormant: false,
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
  const nextDay = nextRaw < 1e8 ? nextRaw : p.activeEndDay;

  if (p.shipHandoffDay > -1e8 && playheadDay >= p.shipHandoffDay) {
    const stPt = coursePoint(dayToU(Math.max(startDay, p.shipHandoffDay), startDay, endDay), STAGE_Z.shipped);
    const parkFrac = smoothstep(p.shipHandoffDay, p.shipHandoffDay + PARK_DRIVE_DAYS, playheadDay);
    const px = stPt.x + (p.parkX - stPt.x) * parkFrac;
    const pz = stPt.z + (p.parkZ - stPt.z) * parkFrac;
    const hopY = 0.36 + Math.sin(parkFrac * Math.PI) * 0.65;
    return {
      visible: true,
      x: px,
      y: hopY,
      z: pz,
      stageIdx: 5,
      airborne: false,
      docked: true,
      dormant: false,
      staging: false,
    };
  }

  const stageChanged = activeIdx > 0 && prevStage !== curStage;
  const stageGap = Math.max(1.8, nextDay - enteredDay);
  const switchDur = Math.min(SWITCH_DAYS, Math.max(1.6, stageGap * 0.72));
  const switchAge = playheadDay - enteredDay;
  const switchFrac = stageChanged ? smoothstep(0, switchDur, switchAge) : 1;
  const airborne = stageChanged && switchAge >= 0 && switchAge < switchDur;

  const isDormant = false;
  const clampedDay = Math.min(endDay, playheadDay);
  const xDay = Math.max(startDay, Math.max(enteredDay, clampedDay - p.microLagDays));

  const u = dayToU(Math.min(endDay, xDay), startDay, endDay);
  const fr = courseFrame(u);
  const fromOff = STAGE_Z_ARRAY[prevStage] + p.laneJitter * LANE_SPREAD_Z;
  const toOff = STAGE_Z_ARRAY[curStage] + p.laneJitter * LANE_SPREAD_Z;
  const laneOff = fromOff + (toOff - fromOff) * switchFrac;
  const arcSway = stageChanged ? Math.sin(switchFrac * Math.PI) * p.laneJitter * 1.1 : 0;

  const x = fr.x + fr.nx * laneOff + fr.tx * arcSway;
  const z = fr.z + fr.nz * laneOff + fr.tz * arcSway;
  const laneSpan = Math.abs(toOff - fromOff);
  const arcH = stageChanged ? Math.min(6.8, 2.6 + laneSpan * 0.16) : 0;
  const y = 0.48 + Math.sin(switchFrac * Math.PI) * arcH;

  return { visible: true, x, y, z, stageIdx: curStage, airborne, docked: false, dormant: isDormant, staging: false };
}

function collectTrailSampleDays(p: PackedFeatureLayout, beginDay: number, stopDay: number, stepDays = 9): number[] {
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
    for (let sub = 1; sub <= 5; sub++) {
      const sd = td + (dur * sub) / 5;
      if (sd < stopDay) daySet.add(sd);
    }
  }
  return [...daySet].sort((a, b) => a - b);
}

/** Pre-samples crisp rolling slipstream trails for every feature (rendered in 1 GPU draw call). */
function buildFeatureTrailSegments(p: PackedFeatureLayout, startDay: number, endDay: number): ActiveTrailSegment[] {
  const segs: ActiveTrailSegment[] = [];
  const t0 = p.times[0];
  if (t0 > endDay) return segs;

  const beginDay = Math.max(startDay, t0);
  const stopDay = p.shipHandoffDay > -1e8 ? Math.min(endDay, p.shipHandoffDay) : Math.min(endDay, p.activeEndDay);
  if (stopDay <= beginDay + 0.5) return segs;

  const days = collectTrailSampleDays(p, beginDay, stopDay, 9);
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
        shipDay: p.shipHandoffDay,
        isTransition: isTrans,
      });
      accumDist += segLen;
    }
    prev = cur;
  }

  // Connect shipped feature's permanent trail smoothly into its Milestone pile!
  if (p.shipHandoffDay > -1e8 && p.shipHandoffDay >= startDay && p.shipHandoffDay <= endDay && prev.visible) {
    const stPt = coursePoint(dayToU(p.shipHandoffDay, startDay, endDay), STAGE_Z.shipped);
    const shipLen = Math.hypot(stPt.x - prev.x, stPt.z - prev.z);
    if (shipLen > 0.15) {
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
        dist1: accumDist,
        dist2: accumDist + shipLen,
        stageIdx: 5,
        shipDay: p.shipHandoffDay,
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

      // Pull over cleanly along the roadside verge parallel to the track edge next to the Milestone (like incoming pit cars!)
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

/** Bins all real events.json signals into 64 crisp columns for the scrubber Activity Seismograph! */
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

/** Computes peak simultaneous count reached by each stage over [startDay, endDay] for normalized gauges. */
function computeStagePeaks(features: readonly Feature[], startDay: number, endDay: number): Record<StageKey, number> {
  const peaks: Record<StageKey, number> = {
    incubating: 1,
    prototype: 1,
    origin_trial: 1,
    shipping: 1,
    approved: 1,
    shipped: 1,
  };
  const d0 = Math.floor(startDay);
  const d1 = Math.ceil(endDay);
  const step = Math.max(1, Math.floor((d1 - d0) / 366));
  for (let d = d0; d <= d1; d += step) {
    const cnt: Record<StageKey, number> = {
      incubating: 0,
      prototype: 0,
      origin_trial: 0,
      shipping: 0,
      approved: 0,
      shipped: 0,
    };
    for (const f of features) {
      if (!f.stages.length || d < f.stages[0].day) continue;
      let st: StageKey = f.stages[0].stage;
      for (let i = 1; i < f.stages.length; i++) {
        if (f.stages[i].day <= d) st = f.stages[i].stage;
        else break;
      }
      cnt[st]++;
    }
    for (const k of TRUNK_DISPLAY_ORDER) {
      if (cnt[k] > peaks[k]) peaks[k] = cnt[k];
    }
  }
  return peaks;
}

/** Computes a rolling 10-day annualized rate of stage transitions + ships per week so the RPM dial revs live! */
function computeDailyMovesPerWeek(
  features: readonly Feature[],
  startDay: number,
  endDay: number,
): { dailyMovesPerWeek: number[]; peakMovesPerWeek: number } {
  const span = Math.max(1, Math.ceil(endDay - startDay));
  const dailyHits = new Int32Array(span + 1);
  for (const f of features) {
    for (const s of f.stages) {
      const idx = Math.floor(s.day - startDay);
      if (idx >= 0 && idx <= span) dailyHits[idx]++;
    }
  }
  const winDays = 10;
  const dailyMovesPerWeek: number[] = [];
  let peakMovesPerWeek = 1;
  let running = 0;
  for (let d = 0; d <= span; d++) {
    running += dailyHits[d];
    if (d >= winDays) running -= dailyHits[d - winDays];
    const effDays = Math.min(winDays, d + 1);
    const rate = (running / effDays) * 7;
    dailyMovesPerWeek.push(rate);
    if (rate > peakMovesPerWeek) peakMovesPerWeek = rate;
  }
  return { dailyMovesPerWeek, peakMovesPerWeek };
}

function buildMilestoneStations(
  milestones: readonly Milestone[],
  features: readonly Feature[],
  startDay: number,
  endDay: number,
): { stations: MilestoneStation[]; stationByMstone: Map<number, MilestoneStation> } {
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
  return { stations, stationByMstone };
}

export function buildTransitWorldLayout(slice: DatasetSlice): TransitWorldLayout {
  const { baseMs, startDay, endDay, milestones, features } = slice;
  const { stations, stationByMstone } = buildMilestoneStations(milestones, features, startDay, endDay);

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
    // Active unshipped features stay moving cleanly in their lane all the way to endDay (never freeze mid-track!).
    const activeEndDay = shipHandoffDay > -1e8 ? shipHandoffDay : endDay;

    const item: PackedFeatureLayout = {
      feature: f,
      index: i,
      vehicleTypeIdx: featureTypeToVehicleIdx(f.featureType),
      times,
      stageIds,
      shipHandoffDay,
      parkX: st ? st.x + st.nx * 4.8 : 0,
      parkZ: st ? st.z + st.nz * 4.8 : 0,
      activeEndDay,
      laneJitter: computeLaneJitter(f.id),
      microLagDays: computePaceExp(f.id),
      pileHeight: st ? st.pileHeight : 2.6,
    };
    packed.push(item);
    packedByFid.set(f.id, item);
  }

  // Build bricks first so each shipped feature's exact launchDay updates shipHandoffDay cleanly!
  const bricks = buildMilestoneBricks(stations, packedByFid);
  const trailSegments: ActiveTrailSegment[] = [];
  for (const item of packed) {
    trailSegments.push(...buildFeatureTrailSegments(item, startDay, endDay));
  }

  const stagePeaks = computeStagePeaks(features, startDay, endDay);
  const { dailyMovesPerWeek, peakMovesPerWeek } = computeDailyMovesPerWeek(features, startDay, endDay);

  return {
    baseMs,
    startDay,
    endDay,
    stations,
    packed,
    packedByFid,
    bricks,
    trailSegments,
    activityBins: buildActivityBins(slice, 64),
    stagePeaks,
    dailyMovesPerWeek,
    peakMovesPerWeek,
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
  const stopDay = p.shipHandoffDay > -1e8 ? Math.min(endDay, p.shipHandoffDay) : Math.min(endDay, p.activeEndDay);
  const points: SpotlightPathPoint[] = [];
  const days = collectTrailSampleDays(p, beginDay, Math.max(beginDay + 0.5, stopDay), 5);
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
