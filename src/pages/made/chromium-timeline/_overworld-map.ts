/**
 * Full-bleed 16-bit SNES Overworld Island & Grand Prix Circuit texture generator.
 * Zero-allocation rasterizer backed by 1D LUTs + THREE.DataTexture (no throwaway 2D canvas,
 * no mipmap generation stalls, mobile-adaptive resolution, and async main-thread yielding).
 */

import * as THREE from "three";
import { yieldToMain } from "./_data";
import {
  CURVE_AMP1,
  CURVE_AMP2,
  CURVE_FREQ1,
  CURVE_FREQ2,
  CURVE_PHASE1,
  CURVE_PHASE2,
  CURVE_Z_BIAS,
  DINO_RAIL_OFFSET,
  HALF_SPAN_X,
  RIVER_CROSS_U,
  STAGE_Z,
  courseFrame,
  coursePoint,
  getSeasonAtU,
  isExpressStartStation,
  type SeasonKey,
  type TransitWorldLayout,
} from "./_transit-layout";

export const MODE7_PLANE_W = 460;
export const MODE7_PLANE_D = 260;
export const MODE7_ORIGIN_X = -4;
export const MODE7_ORIGIN_Z = 2;
export const CASTLE_FINISH_U = 1.095;

const ALPHA_LAND = 255;
const ALPHA_OCEAN = 220;
const ALPHA_RIVER = 180;
const ALPHA_WATERFALL = 140;

const RIVER_CROSS_FRAME = courseFrame(RIVER_CROSS_U);
const RIVER_PERP_SLOPE = RIVER_CROSS_FRAME.nx / RIVER_CROSS_FRAME.nz;
const BRIDGE_HALF_U = 0.048;
const LANE_DIVIDERS = [-12.1, -6.3, -0.5, 5.3, 11.7] as const;

function packRgba(hex: number, a = ALPHA_LAND): number {
  return ((a & 0xff) << 24) | ((hex & 0xff) << 16) | (((hex >>> 8) & 0xff) << 8) | ((hex >>> 16) & 0xff);
}

function setAlpha(rgba: number, alpha: number): number {
  return (rgba & 0x00ffffff) | ((alpha & 0xff) << 24);
}

function hash2i(x: number, y: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function valueNoise2D(x: number, y: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const a = (hash2i(xi, yi) & 1023) / 1023;
  const b = (hash2i(xi + 1, yi) & 1023) / 1023;
  const c = (hash2i(xi, yi + 1) & 1023) / 1023;
  const d = (hash2i(xi + 1, yi + 1) & 1023) / 1023;
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

function fbm2D(wx: number, wz: number, scale: number): number {
  return (
    valueNoise2D(wx * scale, wz * scale) * 0.65 + valueNoise2D(wx * scale * 2.1 + 17.3, wz * scale * 2.1 - 9.1) * 0.35
  );
}

/* ==================== COURSE LUT & ZERO-ALLOC PROJECTION ==================== */

const LUT_N = 260;
const LUT_U0 = -1.06;
const LUT_U1 = 1.18;
const LUT_DU = (LUT_U1 - LUT_U0) / LUT_N;

interface CourseLut {
  x: Float32Array;
  z: Float32Array;
  s: Float32Array;
  u: Float32Array;
}

let cachedLut: CourseLut | null = null;

function getCourseLut(): CourseLut {
  if (cachedLut) return cachedLut;
  const x = new Float32Array(LUT_N + 1);
  const z = new Float32Array(LUT_N + 1);
  const s = new Float32Array(LUT_N + 1);
  const uArr = new Float32Array(LUT_N + 1);
  const w1 = Math.PI * CURVE_FREQ1;
  const w2 = Math.PI * CURVE_FREQ2;

  for (let i = 0; i <= LUT_N; i++) {
    const u = LUT_U0 + i * LUT_DU;
    uArr[i] = u;
    x[i] = u * HALF_SPAN_X;
    z[i] = Math.sin(u * w1 + CURVE_PHASE1) * CURVE_AMP1 + Math.cos(u * w2 + CURVE_PHASE2) * CURVE_AMP2 + CURVE_Z_BIAS;
    s[i] = i === 0 ? 0 : s[i - 1] + Math.hypot(x[i] - x[i - 1], z[i] - z[i - 1]);
  }
  cachedLut = { x, z, s, u: uArr };
  return cachedLut;
}

// Reusable scratch struct — zero allocations across 440k+ pixel evaluations!
const scratchProj = { u: 0, s: 0, d: 0 };

function projectOntoCourse(lut: CourseLut, wx: number, wz: number): boolean {
  if (wx < -138 || wx > 154) return false;
  const clampedGuess = Math.max(0, Math.min(LUT_N, Math.round((wx / HALF_SPAN_X - LUT_U0) / LUT_DU)));
  if (Math.abs(wz - lut.z[clampedGuess]) > 36) return false;

  const lo = Math.max(0, clampedGuess - 24);
  const hi = Math.min(LUT_N - 1, clampedGuess + 24);
  let bestK = lo;
  let bestD2 = 1e9;
  for (let k = lo; k <= hi; k += 4) {
    const dx = wx - lut.x[k];
    const dz = wz - lut.z[k];
    const d2 = dx * dx + dz * dz;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestK = k;
    }
  }

  const fLo = Math.max(lo, bestK - 4);
  const fHi = Math.min(hi, bestK + 4);
  bestD2 = 1e9;
  let segK = fLo;
  let segT = 0;
  for (let k = fLo; k <= fHi; k++) {
    const ax = lut.x[k];
    const az = lut.z[k];
    const bx = lut.x[k + 1] - ax;
    const bz = lut.z[k + 1] - az;
    const len2 = bx * bx + bz * bz;
    let t = ((wx - ax) * bx + (wz - az) * bz) / len2;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const dx = wx - (ax + bx * t);
    const dz = wz - (az + bz * t);
    const d2 = dx * dx + dz * dz;
    if (d2 < bestD2) {
      bestD2 = d2;
      segK = k;
      segT = t;
    }
  }

  if (bestD2 > 576) return false;

  const ax = lut.x[segK];
  const az = lut.z[segK];
  const bx = lut.x[segK + 1] - ax;
  const bz = lut.z[segK + 1] - az;
  const invLen = 1 / Math.hypot(bx, bz);
  const rx = wx - (ax + bx * segT);
  const rz = wz - (az + bz * segT);

  scratchProj.u = lut.u[segK] + segT * LUT_DU;
  scratchProj.s = lut.s[segK] + (lut.s[segK + 1] - lut.s[segK]) * segT;
  scratchProj.d = (rx * -bz + rz * bx) * invLen;
  return true;
}

/* ==================== COMPACT DAY / NIGHT PALETTES ==================== */

interface BiomePalette {
  base: number;
  light: number;
  shade: number;
  rim: number;
  detail: number;
  flower: number;
  cliffLip: number;
  cliffLight: number;
  cliffMid: number;
  cliffDark: number;
}

type BiomeHexTuple = readonly [number, number, number, number, number, number, number, number, number, number];

function buildBiome(t: BiomeHexTuple): BiomePalette {
  return {
    base: packRgba(t[0]),
    light: packRgba(t[1]),
    shade: packRgba(t[2]),
    rim: packRgba(t[3]),
    detail: packRgba(t[4]),
    flower: packRgba(t[5]),
    cliffLip: packRgba(t[6]),
    cliffLight: packRgba(t[7]),
    cliffMid: packRgba(t[8]),
    cliffDark: packRgba(t[9]),
  };
}

interface OverworldPalette {
  ink: number;
  softInk: number;
  waterAbyss: number;
  waterDeep: number;
  waterMid: number;
  waterShallow: number;
  waterFoam: number;
  waterBridgeShadow: number;
  waterfallWhite: number;
  shoreSand: number;
  shoreRim: number;
  dirtPath: number;
  dirtPathEdge: number;
  highwayAsphalt: number;
  highwayAsphaltAlt: number;
  highwayShippedLane: number;
  highwayVergeShadow: number;
  kerbRed: number;
  kerbCream: number;
  laneDivider: number;
  checkDark: number;
  checkLight: number;
  plankA: number;
  plankB: number;
  plankSeam: number;
  railTop: number;
  castleWallLight: number;
  castleWallDark: number;
  castleFloorA: number;
  castleFloorB: number;
  castleShadow: number;
  milestoneTick: number;
  expressTick: number;
  padFill: number;
  padHi: number;
  padBorder: number;
  dinoDash: number;
  snowEdgeRim: number;
  snowEdgeShadow: number;
  escarpmentLight: number;
  escarpmentMid: number;
  escarpmentDark: number;
  biomes: Record<SeasonKey, BiomePalette>;
}

const DAY_HEX: readonly number[] = [
  0x1f283b, 0x384863, 0x2a66ad, 0x3376bf, 0x458fd6, 0x6eb6ea, 0xe6f7ff, 0x225185, 0xf5fcff, 0xe8d095, 0xbfa367,
  0xd4b67c, 0xa68752, 0xd4dae2, 0xc8d0da, 0xc2dbc9, 0x525c6e, 0xd93838, 0xf7f1e1, 0x9ca7b8, 0x232b3a, 0xf7f4eb,
  0xd9ccb5, 0xcbbca3, 0x99876c, 0xf5efe0, 0xd8e0eb, 0x8e9cb0, 0xc9d2df, 0xbcc6d6, 0x8491a6, 0x8f9cb0, 0xd93838,
  0x88ba98, 0xa9d4b7, 0x1d6b3c, 0x66748a, 0x8ca9c9, 0x526e8f, 0xc28953, 0x9e683b, 0x704726,
];

const NIGHT_HEX: readonly number[] = [
  0x0b101d, 0x161f33, 0x0f1f38, 0x142b4a, 0x1c3d63, 0x29597d, 0x7bc4de, 0x0b1829, 0xb8ecfa, 0x3a3752, 0x28263d,
  0x4b4052, 0x332b3b, 0x354059, 0x2d374e, 0x24423b, 0x0c101a, 0xd94848, 0xcbd5e1, 0x526182, 0x141926, 0xd8e0ee,
  0x465270, 0x3b4661, 0x283147, 0x7c8bad, 0x636f8c, 0x3c455e, 0x3a435c, 0x30384f, 0x171c2b, 0x5d6e91, 0xf87171,
  0x21573f, 0x307858, 0x4ade80, 0x94a3b8, 0x547099, 0x182236, 0x5c3e52, 0x432b3e, 0x2a1a29,
];

const DAY_BIOMES: Record<SeasonKey, BiomeHexTuple> = {
  winter: [0xd2e1ef, 0xe4eff8, 0xbad0e4, 0x9db8d4, 0xaec6de, 0xf7fbff, 0xe8f2fa, 0x8ea4bd, 0x6f85a1, 0x4e617a],
  spring: [0x67a852, 0x7ec065, 0x529140, 0x3f7831, 0x4b873b, 0xf9a8cc, 0x7cc064, 0xb89060, 0x997349, 0x705130],
  summer: [0xdcb870, 0xebd08c, 0xc99f56, 0xb0843e, 0xba8f49, 0xf5e0a6, 0xe8c982, 0xc2884c, 0xa16b36, 0x784c23],
  autumn: [0xc9884a, 0xdca05d, 0xb37137, 0x945826, 0xa3622d, 0xd94830, 0xd99b59, 0xab7144, 0x8a5631, 0x633c20],
};

const NIGHT_BIOMES: Record<SeasonKey, BiomeHexTuple> = {
  winter: [0x20314f, 0x2b4066, 0x18253d, 0x121c30, 0x3b5582, 0x88b0e0, 0x3e5885, 0x2b3b5c, 0x1e2a45, 0x131b2e],
  spring: [0x193836, 0x234a45, 0x132c2b, 0x0d2020, 0x2d5e54, 0xb86d98, 0x295750, 0x263847, 0x1b2936, 0x121c26],
  summer: [0x332542, 0x423154, 0x281c36, 0x1d1429, 0x543e66, 0x82658f, 0x4c385e, 0x422d4a, 0x301f38, 0x201426],
  autumn: [0x3b2236, 0x4c2d44, 0x2e1a2b, 0x21121f, 0x61384a, 0xb85b42, 0x593446, 0x47283a, 0x331b2b, 0x21111c],
};

function buildOverworldPalette(isNight: boolean): OverworldPalette {
  const h = isNight ? NIGHT_HEX : DAY_HEX;
  const b = isNight ? NIGHT_BIOMES : DAY_BIOMES;
  return {
    ink: packRgba(h[0]),
    softInk: packRgba(h[1]),
    waterAbyss: packRgba(h[2], ALPHA_OCEAN),
    waterDeep: packRgba(h[3], ALPHA_OCEAN),
    waterMid: packRgba(h[4], ALPHA_OCEAN),
    waterShallow: packRgba(h[5], ALPHA_OCEAN),
    waterFoam: packRgba(h[6], ALPHA_OCEAN),
    waterBridgeShadow: packRgba(h[7], ALPHA_RIVER),
    waterfallWhite: packRgba(h[8], ALPHA_WATERFALL),
    shoreSand: packRgba(h[9]),
    shoreRim: packRgba(h[10]),
    dirtPath: packRgba(h[11]),
    dirtPathEdge: packRgba(h[12]),
    highwayAsphalt: packRgba(h[13]),
    highwayAsphaltAlt: packRgba(h[14]),
    highwayShippedLane: packRgba(h[15]),
    highwayVergeShadow: packRgba(h[16]),
    kerbRed: packRgba(h[17]),
    kerbCream: packRgba(h[18]),
    laneDivider: packRgba(h[19]),
    checkDark: packRgba(h[20]),
    checkLight: packRgba(h[21]),
    plankA: packRgba(h[22]),
    plankB: packRgba(h[23]),
    plankSeam: packRgba(h[24]),
    railTop: packRgba(h[25]),
    castleWallLight: packRgba(h[26]),
    castleWallDark: packRgba(h[27]),
    castleFloorA: packRgba(h[28]),
    castleFloorB: packRgba(h[29]),
    castleShadow: packRgba(h[30]),
    milestoneTick: packRgba(h[31]),
    expressTick: packRgba(h[32]),
    padFill: packRgba(h[33]),
    padHi: packRgba(h[34]),
    padBorder: packRgba(h[35]),
    dinoDash: packRgba(h[36]),
    snowEdgeRim: packRgba(h[37]),
    snowEdgeShadow: packRgba(h[38]),
    escarpmentLight: packRgba(h[39]),
    escarpmentMid: packRgba(h[40]),
    escarpmentDark: packRgba(h[41]),
    biomes: {
      winter: buildBiome(b.winter),
      spring: buildBiome(b.spring),
      summer: buildBiome(b.summer),
      autumn: buildBiome(b.autumn),
    },
  };
}

const PALETTES: readonly [OverworldPalette, OverworldPalette] = [
  buildOverworldPalette(false),
  buildOverworldPalette(true),
];

/* ==================== GEOGRAPHIC SDFs (HOISTED & 1D-LUT ACCELERATED) ==================== */

function northRidgeZAt(wx: number): number {
  return -53.5 + Math.sin(wx * 0.045) * 4.2 + Math.cos(wx * 0.095 + 1.1) * 2.0;
}

function mesaTopZAt(wx: number): number {
  if (wx <= 6 || wx >= 58) return 999;
  const endTaper = Math.min(1, Math.min(wx - 6, 58 - wx) / 7);
  return 59.5 - endTaper * 2.2 + Math.sin(wx * 0.11) * 1.4;
}

function isOnCliffFace(wx: number, wz: number, canyonX: number): boolean {
  const dzN = wz - northRidgeZAt(wx);
  if (dzN >= -2.4 && dzN <= 7.2) return true;
  const dzS = wz - mesaTopZAt(wx);
  if (dzS >= -2.4 && dzS <= 7.2) return true;
  if (Math.abs(wz - 14) >= 19 && wx - canyonX >= -2.6 && wx - canyonX <= 4.0) return true;
  return false;
}

function riverCenterXAt(wz: number): number {
  const dz = wz - RIVER_CROSS_FRAME.z;
  let offsetX: number;
  if (dz < -17) offsetX = -17 * RIVER_PERP_SLOPE + (dz + 17) * -0.34;
  else if (dz > 19) offsetX = 19 * RIVER_PERP_SLOPE + (dz - 19) * 0.14;
  else offsetX = dz * RIVER_PERP_SLOPE;
  let meander = 0;
  if (dz <= -17) meander = Math.sin((dz + 17) * 0.075) * 2.0;
  else if (dz >= 19) meander = Math.sin((dz - 19) * 0.075) * 2.0;
  return RIVER_CROSS_FRAME.x + offsetX + meander;
}

function riverSignedDistWithX(wx: number, wz: number, rx: number): number {
  if (wz < -76 || wz > 78) return 99;
  const dzPool = wz - (northRidgeZAt(rx) + 6.4);
  const plungePool = Math.hypot((wx - rx) / 6.2, dzPool / 3.4) - 1;
  const estuary = wz > 42 ? (wz - 42) * 0.1 : 0;
  const halfW = (wz < -24 ? 3.2 : 3.8) + estuary;
  return Math.min(Math.abs(wx - rx) - halfW, plungePool * 4.2);
}

function islandCoastSignedDist(wx: number, wz: number): number {
  const nx = (wx + 3) / 144;
  const nz = (wz - 1) / 73;
  const r = Math.hypot(nx, nz);
  const ang = Math.atan2(nz, nx);
  const cove =
    Math.sin(ang * 3 + 0.4) * 0.055 +
    Math.cos(ang * 5 - 1.1) * 0.032 +
    Math.sin(wx * 0.065) * 0.022 +
    Math.cos(wz * 0.08) * 0.02;
  const seBay = Math.max(0, (wx - 78) * 0.0052 + (wz - 24) * 0.0085 - 0.16);
  const mainIsland = (r + cove + seBay - 1.0) * 78;
  const castlePeninsula = (Math.hypot((wx - 122) / 30, (wz + 22) / 34) - 1.0) * 30;
  return Math.min(mainIsland, castlePeninsula);
}

function mirrorLakeSignedDist(wx: number, wz: number): number {
  const dx = wx + 66;
  const dz = wz - 32;
  if (dx * dx + dz * dz > 260) return 99;
  const ang = Math.atan2(dz, dx);
  const organic = 1 + Math.sin(ang * 3 + 0.9) * 0.12 + Math.cos(ang * 2 - 0.5) * 0.08;
  return (Math.hypot(dx / (9.8 * organic), dz / (5.8 * organic)) - 1) * 8.5;
}

export function overworldWaterDist(wx: number, wz: number): number {
  return Math.min(
    -islandCoastSignedDist(wx, wz),
    riverSignedDistWithX(wx, wz, riverCenterXAt(wz)),
    mirrorLakeSignedDist(wx, wz),
  );
}

function buildZoneSeasons(layout: TransitWorldLayout): readonly SeasonKey[] {
  return [-0.84, -0.45, 0.12, 0.64, 0.94].map((u) => getSeasonAtU(u, layout.baseMs, layout.startDay, layout.endDay));
}

/* ==================== ZERO-ALLOCATION PIXEL SAMPLERS ==================== */

interface RowColLuts {
  texW: number;
  texH: number;
  wxByPx: Float32Array;
  northRidgeByPx: Float32Array;
  mesaTopByPx: Float32Array;
  wzByPy: Float32Array;
  riverXByPy: Float32Array;
  riverPoolZByPy: Float32Array;
  snowXByPy: Float32Array;
  canyonXByPy: Float32Array;
  citadelXByPy: Float32Array;
  stationU: Float32Array;
  stationExpress: Uint8Array;
}

function buildRowColLuts(texW: number, texH: number, layout: TransitWorldLayout): RowColLuts {
  const wxByPx = new Float32Array(texW);
  const northRidgeByPx = new Float32Array(texW);
  const mesaTopByPx = new Float32Array(texW);
  const wzByPy = new Float32Array(texH);
  const riverXByPy = new Float32Array(texH);
  const riverPoolZByPy = new Float32Array(texH);
  const snowXByPy = new Float32Array(texH);
  const canyonXByPy = new Float32Array(texH);
  const citadelXByPy = new Float32Array(texH);

  for (let px = 0; px < texW; px++) {
    const wx = MODE7_ORIGIN_X - MODE7_PLANE_W * 0.5 + ((px + 0.5) / texW) * MODE7_PLANE_W;
    wxByPx[px] = wx;
    northRidgeByPx[px] = northRidgeZAt(wx);
    mesaTopByPx[px] = mesaTopZAt(wx);
  }

  for (let py = 0; py < texH; py++) {
    const wz = MODE7_ORIGIN_Z - MODE7_PLANE_D * 0.5 + ((py + 0.5) / texH) * MODE7_PLANE_D;
    wzByPy[py] = wz;
    const rx = riverCenterXAt(wz);
    riverXByPy[py] = rx;
    riverPoolZByPy[py] = northRidgeZAt(rx) + 6.4;
    snowXByPy[py] = -78 - wz * 0.16 + Math.sin(wz * 0.085) * 5.2 + Math.cos(wz * 0.17) * 2.0;
    canyonXByPy[py] = 50 + wz * 0.26 + Math.sin(wz * 0.075 + 0.8) * 6.0 + Math.cos(wz * 0.15) * 2.2;
    citadelXByPy[py] = 96 - wz * 0.18 + Math.sin(wz * 0.09 - 0.5) * 4.5;
  }

  const nSt = layout.stations.length;
  const stationU = new Float32Array(nSt);
  const stationExpress = new Uint8Array(nSt);
  for (let i = 0; i < nSt; i++) {
    stationU[i] = layout.stations[i].u;
    stationExpress[i] = isExpressStartStation(layout.stations, i) ? 1 : 0;
  }

  return {
    texW,
    texH,
    wxByPx,
    northRidgeByPx,
    mesaTopByPx,
    wzByPy,
    riverXByPy,
    riverPoolZByPy,
    snowXByPy,
    canyonXByPy,
    citadelXByPy,
    stationU,
    stationExpress,
  };
}

function sampleWaterfallPixel(
  dzCliff: number,
  waterDist: number,
  px: number,
  py: number,
  pal: OverworldPalette,
): number {
  if (waterDist > -0.75) return pal.ink;
  if (dzCliff < 0.75) return setAlpha((px & 3) !== 0 ? pal.waterfallWhite : pal.waterFoam, ALPHA_WATERFALL);
  if (dzCliff <= 5.0) {
    const colMod = px & 3;
    if (colMod === 0) return setAlpha(pal.waterfallWhite, ALPHA_WATERFALL);
    if (colMod === 1) return setAlpha(pal.waterFoam, ALPHA_WATERFALL);
    if (colMod === 2) return setAlpha(pal.waterShallow, ALPHA_WATERFALL);
    return setAlpha(pal.waterMid, ALPHA_WATERFALL);
  }
  const spray = ((px * 5 + py * 3) & 7) < 3 || dzCliff < 6.1;
  return setAlpha(spray ? pal.waterfallWhite : pal.waterShallow, ALPHA_WATERFALL);
}

function sampleWaterPixel(
  waterDist: number,
  isRiver: boolean,
  dzCliff: number,
  px: number,
  py: number,
  pal: OverworldPalette,
): number {
  if (isRiver && dzCliff >= -0.7 && dzCliff <= 7.8) {
    return sampleWaterfallPixel(dzCliff, waterDist, px, py, pal);
  }
  const waterAlpha = isRiver ? ALPHA_RIVER : ALPHA_OCEAN;
  if (waterDist > -0.38) return pal.ink;
  if (waterDist > -1.1) return setAlpha(pal.waterFoam, waterAlpha);
  if (waterDist > -3.8) return setAlpha(pal.waterShallow, waterAlpha);
  if (waterDist > -9.0) return setAlpha(pal.waterMid, waterAlpha);
  if (waterDist > -20.0) return setAlpha(pal.waterDeep, waterAlpha);
  return setAlpha(pal.waterAbyss, waterAlpha);
}

function sampleCliffFace(bp: BiomePalette, depth: number, px: number, pal: OverworldPalette): number {
  if (depth < 0.09 || depth > 0.92) return pal.softInk;
  const colIdx = px % 9;
  if (colIdx === 0) return bp.cliffDark;
  if (depth < 0.34) return colIdx < 4 ? bp.cliffLight : bp.cliffMid;
  if (depth < 0.68) {
    if (colIdx < 3) return bp.cliffLight;
    return colIdx < 7 ? bp.cliffMid : bp.cliffDark;
  }
  return colIdx < 5 ? bp.cliffMid : bp.cliffDark;
}

function sampleHighwayMarkings(d: number, s: number, pal: OverworldPalette): number | null {
  for (const divD of LANE_DIVIDERS) {
    if (Math.abs(d - divD) < 0.17 && (Math.floor(s / 2.6) & 1) === 0) return pal.laneDivider;
  }
  return null;
}

function sampleBridgeRail(edgeDist: number, s: number, pal: OverworldPalette): number {
  if (edgeDist < 0.35) return pal.ink;
  const post = (Math.floor(s / 1.8) & 1) === 0;
  if (edgeDist < 0.9) return post ? pal.railTop : pal.castleWallLight;
  return post ? pal.castleWallLight : pal.castleWallDark;
}

function sampleBridgePixel(u: number, s: number, d: number, riverD: number, pal: OverworldPalette): number | null {
  const minD = STAGE_Z.incubating - 2.3;
  const maxD = STAGE_Z.shipped + 2.6;
  const du = Math.abs(u - RIVER_CROSS_U);
  if (d > maxD && d <= maxD + 3.0) return riverD < 0 ? pal.waterBridgeShadow : pal.highwayVergeShadow;
  if (d < minD - 0.5 || d > maxD + 0.5) return null;

  const edgeDist = Math.min(d - minD, maxD - d);
  if (du > BRIDGE_HALF_U - 0.0085 && edgeDist < 1.9) {
    if (edgeDist < -0.1 || du > BRIDGE_HALF_U - 0.0018) return pal.ink;
    return edgeDist < 0.8 ? pal.railTop : pal.castleWallLight;
  }
  if (edgeDist < 0) return null;
  if (edgeDist < 1.45) return sampleBridgeRail(edgeDist, s, pal);
  if (du > BRIDGE_HALF_U - 0.0024) return pal.castleWallDark;
  const mark = sampleHighwayMarkings(d, s, pal);
  if (mark !== null) return mark;
  if (d > 11.7) return pal.highwayShippedLane;
  if ((s / 2.2) % 1 < 0.09) return pal.plankSeam;
  return (Math.floor(s / 2.2) & 1) === 0 ? pal.plankA : pal.plankB;
}

function sampleFinishPlaza(
  u: number,
  s: number,
  d: number,
  px: number,
  py: number,
  pal: OverworldPalette,
): number | null {
  const minD = STAGE_Z.incubating - 3.0;
  const maxD = STAGE_Z.shipped + 3.2;
  if (u < 1.02 || u > 1.17 || d < minD || d > maxD) return null;
  if (u < 1.045 && d >= STAGE_Z.incubating - 1.8 && d <= STAGE_Z.shipped + 2.0) {
    const cx = Math.floor((u - 1.02) * 140);
    const cy = Math.floor((d + 20) / 1.35);
    return ((cx + cy) & 1) === 0 ? pal.checkLight : pal.checkDark;
  }
  if (d < minD + 1.8 || d > maxD - 1.8 || u > 1.148) {
    if (d < minD + 0.35 || d > maxD - 0.35 || u > 1.166) return pal.ink;
    return (((px >> 2) + (py >> 2)) & 1) === 0 ? pal.castleWallLight : pal.castleWallDark;
  }
  if (d < minD + 3.0) return pal.castleShadow;
  const seam = (s / 2.6) % 1 < 0.08 || ((d + 30) / 2.6) % 1 < 0.08;
  if (seam) return pal.castleWallDark;
  return ((Math.floor(s / 2.6) + Math.floor((d + 30) / 2.6)) & 1) === 0 ? pal.castleFloorA : pal.castleFloorB;
}

function sampleStationTick(luts: RowColLuts, u: number, d: number, pal: OverworldPalette): number | null {
  for (let i = 0; i < luts.stationU.length; i++) {
    const isExp = luts.stationExpress[i] === 1;
    if (Math.abs(u - luts.stationU[i]) >= (isExp ? 0.0024 : 0.0014)) continue;
    const dashStep = Math.floor((d + 30) / (isExp ? 1.0 : 1.5));
    const hit = isExp ? dashStep % 3 !== 2 : (dashStep & 1) === 0;
    if (hit) return isExp ? pal.expressTick : pal.milestoneTick;
  }
  return null;
}

function sampleRoadPixel(
  luts: RowColLuts,
  riverD: number,
  px: number,
  py: number,
  pal: OverworldPalette,
): number | null {
  const { u, s, d } = scratchProj;
  const plaza = sampleFinishPlaza(u, s, d, px, py, pal);
  if (plaza !== null) return plaza;
  if (u < -1.045 || u > 1.03) return null;

  const minD = STAGE_Z.incubating - 2.3;
  const maxD = STAGE_Z.shipped + 2.6;
  if (Math.abs(u - RIVER_CROSS_U) <= BRIDGE_HALF_U) return sampleBridgePixel(u, s, d, riverD, pal);
  if (d > maxD && d <= maxD + 0.9) return pal.highwayVergeShadow;
  if (Math.abs(d - (DINO_RAIL_OFFSET + 0.45)) < 0.14 && (Math.floor(s / 1.9) & 1) === 0) return pal.dinoDash;
  if (d < minD || d > maxD) return null;
  if (d < minD + 0.3 || d > maxD - 0.3) return pal.ink;
  if (d < minD + 0.92 || d > maxD - 0.92) return (Math.floor(s / 2.8) & 1) === 0 ? pal.kerbRed : pal.kerbCream;

  const tick = sampleStationTick(luts, u, d, pal);
  if (tick !== null) return tick;
  const mark = sampleHighwayMarkings(d, s, pal);
  if (mark !== null) return mark;
  if (d > 11.7) return pal.highwayShippedLane;
  return (Math.floor((d + 18) / 5.8) & 1) === 0 ? pal.highwayAsphalt : pal.highwayAsphaltAlt;
}

function sampleCanyonBoundary(canyonD: number, wz: number, px: number, pal: OverworldPalette): number | null {
  if (Math.abs(wz - 14) < 19) return Math.abs(canyonD) < 0.5 ? pal.escarpmentMid : null;
  if (canyonD < -0.5) return pal.biomes.autumn.cliffLip;
  if (canyonD < 0.0) return pal.softInk;
  if (canyonD >= 2.2) return pal.softInk;
  const col = px % 8;
  if (col === 0) return pal.escarpmentDark;
  return col < 3 ? pal.escarpmentLight : pal.escarpmentMid;
}

function sampleBoundary(
  snowD: number,
  canyonD: number,
  citadelD: number,
  wz: number,
  px: number,
  pal: OverworldPalette,
): number | null {
  if (snowD >= -1.8 && snowD <= 1.2) {
    if (snowD < -0.7) return pal.biomes.winter.light;
    if (snowD < 0.0) return pal.snowEdgeRim;
    return snowD < 0.45 ? pal.softInk : pal.snowEdgeShadow;
  }
  if (canyonD >= -1.4 && canyonD <= 2.8) {
    return sampleCanyonBoundary(canyonD, wz, px, pal);
  }
  if (citadelD >= -1.2 && citadelD <= 1.0) {
    if (citadelD < -0.4) return pal.biomes.winter.light;
    return citadelD < 0.15 ? pal.snowEdgeRim : pal.biomes.autumn.shade;
  }
  return null;
}

function sampleSpringDetail(bp: BiomePalette, h: number, dx: number, dy: number): number | null {
  const isClover = (dy === 0 && (dx === 0 || dx === 2)) || (dy === 1 && dx === 1);
  if (h % 3 === 0 && isClover) return bp.detail;
  return h % 7 === 0 && dx === 0 && dy === 0 ? bp.flower : null;
}

function sampleBiomeDetail(
  season: SeasonKey,
  bp: BiomePalette,
  h: number,
  lx: number,
  ly: number,
  ox: number,
  oy: number,
): number | null {
  const dx = lx - ox;
  const dy = ly - oy;
  if (season === "spring") return sampleSpringDetail(bp, h, dx, dy);
  if (season === "summer") {
    if (h % 3 === 0 && dy === 0 && dx >= 0 && dx <= 3) return bp.detail;
    return h % 6 === 0 && dx === 1 && dy === -1 ? bp.flower : null;
  }
  if (season === "autumn") {
    if (h % 4 === 0 && dy === 0 && (dx === 0 || dx === 1)) return bp.flower;
    return h % 3 === 1 && dy === 0 && dx === 0 ? bp.detail : null;
  }
  if (h % 4 === 0 && dy === 0 && dx >= 0 && dx <= 2) return bp.detail;
  return h % 9 === 0 && dx === 0 && dy === 0 ? bp.flower : null;
}

function sampleBiomeGround(
  season: SeasonKey,
  wx: number,
  wz: number,
  px: number,
  py: number,
  pal: OverworldPalette,
): number {
  const bp = pal.biomes[season];
  const n = fbm2D(wx, wz, 0.048);
  let col = bp.base;
  if (n > 0.62) col = bp.light;
  else if (n < 0.37) col = n > 0.345 ? bp.rim : bp.shade;

  const h = hash2i((px >> 4) * 13 + 5, (py >> 4) * 29 + 11);
  const det = sampleBiomeDetail(season, bp, h, px & 15, py & 15, 3 + (h & 7), 3 + ((h >>> 4) & 7));
  return det ?? col;
}

function sampleCliffBands(
  bp: BiomePalette,
  wz: number,
  northRidge: number,
  mesaTop: number,
  px: number,
  pal: OverworldPalette,
): number | null {
  const dzN = wz - northRidge;
  if (dzN >= -1.2 && dzN < 5.8) {
    if (dzN < 0) return bp.cliffLip;
    return dzN < 4.6 ? sampleCliffFace(bp, dzN / 4.6, px, pal) : bp.rim;
  }
  const dzS = wz - mesaTop;
  if (dzS >= -1.0 && dzS < 5.2) {
    if (dzS < 0) return bp.cliffLip;
    return dzS < 4.2 ? sampleCliffFace(bp, dzS / 4.2, px, pal) : bp.rim;
  }
  return null;
}

function sampleRiverSignedDist(
  wx: number,
  rx: number,
  riverHalfW: number,
  inRiverZ: boolean,
  dzPoolNorm2: number,
): number {
  if (!inRiverZ) return 99;
  const dxR = wx - rx;
  const absDx = dxR < 0 ? -dxR : dxR;
  const bankD = absDx - riverHalfW;
  const poolD = absDx < 12 && dzPoolNorm2 < 4 ? (Math.sqrt((dxR / 6.2) * (dxR / 6.2) + dzPoolNorm2) - 1) * 4.2 : 99;
  return bankD < poolD ? bankD : poolD;
}

function resolveZoneSeason(
  wx: number,
  rx: number,
  snowD: number,
  canyonD: number,
  citadelD: number,
  zoneSeasons: readonly SeasonKey[],
): SeasonKey {
  let zoneIdx = 4;
  if (snowD < 0) zoneIdx = 0;
  else if (wx < rx) zoneIdx = 1;
  else if (canyonD < 0) zoneIdx = 2;
  else if (citadelD < 0) zoneIdx = 3;
  return zoneSeasons[zoneIdx] ?? "spring";
}

function sampleLandPixel(
  wx: number,
  wz: number,
  px: number,
  py: number,
  rx: number,
  snowD: number,
  canyonD: number,
  citadelD: number,
  inVillageZ: boolean,
  villagePathX: number,
  luts: RowColLuts,
  zoneSeasons: readonly SeasonKey[],
  pal: OverworldPalette,
): number {
  const season = resolveZoneSeason(wx, rx, snowD, canyonD, citadelD, zoneSeasons);
  const cliff = sampleCliffBands(pal.biomes[season], wz, luts.northRidgeByPx[px], luts.mesaTopByPx[px], px, pal);
  if (cliff !== null) return cliff;

  const bCol = sampleBoundary(snowD, canyonD, citadelD, wz, px, pal);
  if (bCol !== null) return bCol;

  if (inVillageZ && wx >= -128 && wx <= -98) {
    const vd = Math.abs(wx - villagePathX);
    if (vd < 1.35) return pal.dirtPath;
    if (vd < 1.8) return pal.dirtPathEdge;
  }

  return sampleBiomeGround(season, wx, wz, px, py, pal);
}

function rasterizeRow(
  buf: Uint32Array,
  py: number,
  luts: RowColLuts,
  lut: CourseLut,
  zoneSeasons: readonly SeasonKey[],
  pal: OverworldPalette,
): void {
  const wz = luts.wzByPy[py];
  const rx = luts.riverXByPy[py];
  const poolZ = luts.riverPoolZByPy[py];
  const snowX = luts.snowXByPy[py];
  const canyonX = luts.canyonXByPy[py];
  const citadelX = luts.citadelXByPy[py];
  const inRiverZ = wz >= -76 && wz <= 78;
  const riverHalfW = (wz < -24 ? 3.2 : 3.8) + (wz > 42 ? (wz - 42) * 0.1 : 0);
  const dzPoolNorm = (wz - poolZ) / 3.4;
  const dzPoolNorm2 = dzPoolNorm * dzPoolNorm;
  const rowOff = py * luts.texW;
  const inVillageZ = wz >= 12 && wz <= 46;
  const villagePathX = inVillageZ ? -121 + Math.max(0, 38 - wz) * 0.72 + Math.sin(wz * 0.2) * 2.2 : 0;

  for (let px = 0; px < luts.texW; px++) {
    const wx = luts.wxByPx[px];
    const riverD = sampleRiverSignedDist(wx, rx, riverHalfW, inRiverZ, dzPoolNorm2);

    if (projectOntoCourse(lut, wx, wz)) {
      const roadCol = sampleRoadPixel(luts, riverD, px, py, pal);
      if (roadCol !== null) {
        buf[rowOff + px] = roadCol;
        continue;
      }
    }

    const waterD = Math.min(-islandCoastSignedDist(wx, wz), riverD, mirrorLakeSignedDist(wx, wz));
    if (waterD < 0) {
      buf[rowOff + px] = sampleWaterPixel(waterD, riverD < 0, wz - luts.northRidgeByPx[px], px, py, pal);
      continue;
    }
    if (waterD < 1.65) {
      buf[rowOff + px] = waterD > 1.3 ? pal.shoreRim : pal.shoreSand;
      continue;
    }

    buf[rowOff + px] = sampleLandPixel(
      wx,
      wz,
      px,
      py,
      rx,
      wx - snowX,
      wx - canyonX,
      wx - citadelX,
      inVillageZ,
      villagePathX,
      luts,
      zoneSeasons,
      pal,
    );
  }
}

function resolvePadPixelColor(it: number, jn: number, halfT: number, halfN: number, pal: OverworldPalette): number {
  if (Math.abs(it) === halfT || Math.abs(jn) === halfN) return pal.ink;
  if (Math.abs(it) === halfT - 1 || Math.abs(jn) === halfN - 1 || it === 0 || jn === 0) return pal.padBorder;
  if (it === -halfT + 2 || jn === -halfN + 2) return pal.padHi;
  return pal.padFill;
}

function paintMilestonePads(
  buf: Uint32Array,
  texW: number,
  texH: number,
  layout: TransitWorldLayout,
  pal: OverworldPalette,
): void {
  const pxPerUnit = texH / MODE7_PLANE_D;
  const halfT = Math.round(1.75 * pxPerUnit);
  const halfN = Math.round(1.65 * pxPerUnit);

  for (const st of layout.stations) {
    for (let it = -halfT; it <= halfT; it++) {
      for (let jn = -halfN; jn <= halfN; jn++) {
        const wt = it / pxPerUnit;
        const wn = jn / pxPerUnit;
        const wx = st.x + st.tx * wt + st.nx * wn;
        const wz = st.z + st.tz * wt + st.nz * wn;
        const px = Math.floor(((wx - (MODE7_ORIGIN_X - MODE7_PLANE_W * 0.5)) / MODE7_PLANE_W) * texW);
        const py = Math.floor(((wz - (MODE7_ORIGIN_Z - MODE7_PLANE_D * 0.5)) / MODE7_PLANE_D) * texH);
        if (px < 0 || px >= texW || py < 0 || py >= texH) continue;
        buf[py * texW + px] = resolvePadPixelColor(it, jn, halfT, halfN, pal);
      }
    }
  }
}

function wrapGroundDataTexture(bytes: Uint8Array, texW: number, texH: number): THREE.DataTexture {
  const tex = new THREE.DataTexture(bytes, texW, texH, THREE.RGBAFormat);
  tex.flipY = true;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

const groundTexCache = new Map<string, THREE.DataTexture>();

function groundCacheKey(layout: TransitWorldLayout, isNight: boolean, isMobile: boolean): string {
  return `${Math.round(layout.startDay)}:${Math.round(layout.endDay)}:${layout.stations.length}:${isNight ? 1 : 0}:${isMobile ? 1 : 0}`;
}

export function disposeCachedGroundTextures(): void {
  for (const tex of groundTexCache.values()) tex.dispose();
  groundTexCache.clear();
}

function cacheGroundTexture(key: string, tex: THREE.DataTexture): void {
  if (groundTexCache.size >= 4) {
    const oldestKey = groundTexCache.keys().next().value;
    if (oldestKey) {
      groundTexCache.get(oldestKey)?.dispose();
      groundTexCache.delete(oldestKey);
    }
  }
  groundTexCache.set(key, tex);
}

/** Chunked, non-blocking Mode 7 overworld texture builder (yields every ~14ms so mobile never freezes). */
export async function createMode7GroundTextureAsync(
  layout: TransitWorldLayout,
  isNight: boolean,
  isMobile: boolean,
  onProgress?: (frac: number) => void,
): Promise<THREE.DataTexture> {
  const key = groundCacheKey(layout, isNight, isMobile);
  const hit = groundTexCache.get(key);
  if (hit) {
    onProgress?.(1);
    return hit;
  }

  const texW = isMobile ? 768 : 1024;
  const texH = isMobile ? 432 : 576;
  const buf = new Uint32Array(texW * texH);
  const pal = PALETTES[isNight ? 1 : 0];
  const lut = getCourseLut();
  const zoneSeasons = buildZoneSeasons(layout);
  const luts = buildRowColLuts(texW, texH, layout);

  let sliceStart = performance.now();
  for (let py = 0; py < texH; py++) {
    rasterizeRow(buf, py, luts, lut, zoneSeasons, pal);
    if ((py & 31) === 31 && performance.now() - sliceStart >= 14) {
      onProgress?.((py + 1) / texH);
      await yieldToMain();
      sliceStart = performance.now();
    }
  }

  paintMilestonePads(buf, texW, texH, layout, pal);
  const tex = wrapGroundDataTexture(new Uint8Array(buf.buffer), texW, texH);
  cacheGroundTexture(key, tex);
  onProgress?.(1);
  return tex;
}

/* ==================== CLUSTERED SEASONAL 16-BIT OVERWORLD PROPS ==================== */

export type OverworldPropKind = 0 | 1 | 2 | 3 | 4 | 5;

export interface OverworldPropSpec {
  x: number;
  z: number;
  kind: OverworldPropKind;
  scale: number;
}

function minDistToCourseLut(lut: CourseLut, wx: number, wz: number): number {
  let minD2 = 1e9;
  for (let i = 0; i <= LUT_N; i += 3) {
    const dx = wx - lut.x[i];
    const dz = wz - lut.z[i];
    const d2 = dx * dx + dz * dz;
    if (d2 < minD2) minD2 = d2;
  }
  return Math.sqrt(minD2);
}

function seasonTreeKind(season: SeasonKey): OverworldPropKind {
  if (season === "winter") return 0;
  if (season === "spring") return 1;
  if (season === "summer") return 2;
  return 3;
}

export function buildOverworldProps(layout: TransitWorldLayout): OverworldPropSpec[] {
  const props: OverworldPropSpec[] = [];
  const zoneSeasons = buildZoneSeasons(layout);
  const lut = getCourseLut();

  props.push({ x: -124, z: 36, kind: 4, scale: 6.4 }, { x: -111, z: 46, kind: 4, scale: 5.6 });

  const northGate = coursePoint(1.06, STAGE_Z.incubating - 2.4);
  const southGate = coursePoint(1.06, STAGE_Z.shipped + 2.6);
  const backNorth = coursePoint(1.155, STAGE_Z.incubating - 1.6);
  const backSouth = coursePoint(1.155, STAGE_Z.shipped + 1.8);
  const grandKeep = coursePoint(1.16, 0);
  props.push(
    { x: northGate.x, z: northGate.z, kind: 5, scale: 6.8 },
    { x: southGate.x, z: southGate.z, kind: 5, scale: 6.8 },
    { x: backNorth.x, z: backNorth.z, kind: 5, scale: 6.6 },
    { x: backSouth.x, z: backSouth.z, kind: 5, scale: 6.6 },
    { x: grandKeep.x, z: grandKeep.z, kind: 5, scale: 8.8 },
  );

  const candidates: readonly [number, number][] = [
    [-128, -36],
    [-122, -41],
    [-116, -37],
    [-106, -44],
    [-98, -46],
    [-86, -47],
    [-78, -44],
    [-130, -14],
    [-128, 22],
    [-126, 48],
    [-116, 56],
    [-98, 52],
    [-86, 48],
    [-81, 35],
    [-77, 23],
    [-64, -50],
    [-58, -47],
    [-48, -51],
    [-36, -50],
    [-30, -47],
    [-20, -47],
    [-28, 52],
    [-22, 55],
    [-13, 56],
    [11, -34],
    [20, -37],
    [29, -35],
    [12, 46],
    [16, 51],
    [22, 49],
    [28, 51],
    [39, 49],
    [50, 48],
    [54, -44],
    [60, -48],
    [68, -45],
    [76, -47],
    [84, -49],
    [62, -35],
    [71, -37],
    [58, 55],
    [66, 50],
    [74, 43],
    [101, -49],
    [105, -45],
    [125, -51],
    [124, -7],
    [117, 7],
    [109, 14],
  ];

  for (let i = 0; i < candidates.length; i++) {
    const [cx, cz] = candidates[i];
    const h = hash2i(i * 19 + 7, Math.round(cx + cz));
    const wx = cx + ((h & 0xff) / 255 - 0.5) * 2.2;
    const wz = cz + (((h >>> 8) & 0xff) / 255 - 0.5) * 2.2;
    if (overworldWaterDist(wx, wz) < 3.0) continue;
    if (wx >= 104 && wz <= -4 && wz >= -52) continue;
    if (minDistToCourseLut(lut, wx, wz) < 23.0) continue;

    const snowX = -78 - wz * 0.16 + Math.sin(wz * 0.085) * 5.2 + Math.cos(wz * 0.17) * 2.0;
    const canyonX = 50 + wz * 0.26 + Math.sin(wz * 0.075 + 0.8) * 6.0 + Math.cos(wz * 0.15) * 2.2;
    if (isOnCliffFace(wx, wz, canyonX)) continue;
    const citadelX = 96 - wz * 0.18 + Math.sin(wz * 0.09 - 0.5) * 4.5;
    let zoneIdx = 4;
    if (wx < snowX) zoneIdx = 0;
    else if (wx < riverCenterXAt(wz)) zoneIdx = 1;
    else if (wx < canyonX) zoneIdx = 2;
    else if (wx < citadelX) zoneIdx = 3;

    props.push({
      x: wx,
      z: wz,
      kind: seasonTreeKind(zoneSeasons[zoneIdx] ?? "spring"),
      scale: 4.6 + (((h >>> 20) & 15) / 15) * 2.0,
    });
  }
  return props;
}
