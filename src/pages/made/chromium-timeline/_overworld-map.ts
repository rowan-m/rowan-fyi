/**
 * Hand-crafted 16-bit SNES / Mega Drive Overworld Map Generator (Zelda: A Link to the Past x Super Mario World x Micro Machines).
 *
 * Key visual upgrades over flat tile grids & forward-splatted strokes:
 *  - Exact signed-distance projection onto the winding 2D course LUT for razor-clean, uniform-width pixel road lines,
 *    crisp alternating kerbs, bevelled solid roadbeds (zero checkerboard static), timber river bridges with cast water shadows,
 *    and clean rotated 2x2 milestone stone landing pads.
 *  - Real sculpted geographic boundaries between seasonal biomes (zero lazy vertical dither curtains!):
 *      1. Snowline Ridge & Alpine Stone Pass (Winter -> Spring)
 *      2. The Great Overworld River & Waterfall + Mirror Lake (Spring -> Summer)
 *      3. Stepped Sandstone Canyon Escarpment near M152-M153 (Summer -> Autumn)
 *      4. Frosted Highland Terrace & Stone Castle Citadel (Autumn -> Late Winter)
 *  - Smooth organic Nintendo-style contoured ground patches (zero raw 8x8 chessboard tiles!), grounded grove turf shadows,
 *    multi-band Zelda rock cliffs, Start Village footpath, Eastern Sapphire Bay with sailboat, and Light/Dark World palettes.
 */

import * as THREE from "three";
import { STAGE_LINES } from "./_data";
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
  TRUNK_DISPLAY_ORDER,
  courseFrame,
  getSeasonAtU,
  type SeasonKey,
  type TransitWorldLayout,
} from "./_transit-layout";
import type { StageKey } from "./_types";

export const MODE7_PLANE_W = 280;
export const MODE7_PLANE_D = 148;
export const MODE7_ORIGIN_X = -4;
export const MODE7_ORIGIN_Z = 2;

const TEX_W = 1400;
const TEX_H = 740;
const PX_PER_UNIT = TEX_H / MODE7_PLANE_D; // exact 5.0 px per world unit!

function packRgba(hex: number, a = 255): number {
  const r = (hex >>> 16) & 0xff;
  const g = (hex >>> 8) & 0xff;
  const b = hex & 0xff;
  return ((a & 0xff) << 24) | (b << 16) | (g << 8) | r;
}

function hash2i(x: number, y: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/** Smooth 2D value noise in [0, 1] for organic Nintendo-style contoured meadows, snowdrifts, and desert dunes. */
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

function pxToWorldX(px: number): number {
  return MODE7_ORIGIN_X - MODE7_PLANE_W * 0.5 + ((px + 0.5) / TEX_W) * MODE7_PLANE_W;
}

function pyToWorldZ(py: number): number {
  return MODE7_ORIGIN_Z - MODE7_PLANE_D * 0.5 + ((py + 0.5) / TEX_H) * MODE7_PLANE_D;
}

function worldToPx(wx: number): number {
  return Math.floor(((wx - (MODE7_ORIGIN_X - MODE7_PLANE_W * 0.5)) / MODE7_PLANE_W) * TEX_W);
}

function worldToPy(wz: number): number {
  return Math.floor(((wz - (MODE7_ORIGIN_Z - MODE7_PLANE_D * 0.5)) / MODE7_PLANE_D) * TEX_H);
}

function setPixelSafe(buf: Uint32Array, px: number, py: number, col: number): void {
  if (px >= 0 && px < TEX_W && py >= 0 && py < TEX_H) {
    buf[py * TEX_W + px] = col;
  }
}

/* ==================== FAST 2-LEVEL COURSE LUT FOR RAZOR-CLEAN PIXEL ROAD SDF ==================== */

const LUT_N = 280;
const LUT_U0 = -1.06;
const LUT_U1 = 1.06;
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

interface CourseProjection {
  u: number;
  s: number;
  d: number; // signed perpendicular offset (+ = Shipped/foreground, - = Incubating/background)
}

/** Fast coarse-to-fine exact closest-point projection onto the analytical 2D winding course. */
function projectOntoCourse(lut: CourseLut, wx: number, wz: number): CourseProjection | null {
  const guess = Math.round((wx / HALF_SPAN_X - LUT_U0) / LUT_DU);
  const clampedGuess = Math.max(0, Math.min(LUT_N, guess));
  if (Math.abs(wz - lut.z[clampedGuess]) > 38) return null;

  const lo = Math.max(0, clampedGuess - 28);
  const hi = Math.min(LUT_N - 1, clampedGuess + 28);

  // Coarse pass (step 4)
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

  // Fine exact segment projection in [bestK - 4, bestK + 4]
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

  if (bestD2 > 576) return null; // > 24 units from center = strictly outside road corridor

  const ax = lut.x[segK];
  const az = lut.z[segK];
  const bx = lut.x[segK + 1] - ax;
  const bz = lut.z[segK + 1] - az;
  const len = Math.hypot(bx, bz);
  const nx = -bz / len;
  const nz = bx / len;
  const rx = wx - (ax + bx * segT);
  const rz = wz - (az + bz * segT);

  return {
    u: lut.u[segK] + segT * LUT_DU,
    s: lut.s[segK] + (lut.s[segK + 1] - lut.s[segK]) * segT,
    d: rx * nx + rz * nz,
  };
}

/* ==================== PALETTES (SNES LIGHT WORLD & DARK WORLD) ==================== */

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

interface OverworldPalette {
  ink: number;
  softInk: number;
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
  vergeFill: number;
  vergeEdge: number;
  plankA: number;
  plankB: number;
  plankSeam: number;
  railTop: number;
  castleWallLight: number;
  castleWallDark: number;
  castleFloorA: number;
  castleFloorB: number;
  castleShadow: number;
  curbLight: number;
  dashLight: number;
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
  tarmac: Record<StageKey, number>;
  tarmacHi: Record<StageKey, number>;
  tarmacLo: Record<StageKey, number>;
  stageBorder: Record<StageKey, number>;
}

function tintHex(hex: number, mult: number, add = 0): number {
  const r = Math.max(0, Math.min(255, Math.round(((hex >>> 16) & 0xff) * mult + add)));
  const g = Math.max(0, Math.min(255, Math.round(((hex >>> 8) & 0xff) * mult + add)));
  const b = Math.max(0, Math.min(255, Math.round((hex & 0xff) * mult + add)));
  return packRgba((r << 16) | (g << 8) | b);
}

function buildStageRoadColors(isNight: boolean): {
  tarmac: Record<StageKey, number>;
  tarmacHi: Record<StageKey, number>;
  tarmacLo: Record<StageKey, number>;
  stageBorder: Record<StageKey, number>;
} {
  const raw: Record<StageKey, number> = isNight
    ? {
        incubating: 0x282e3e,
        prototype: 0x1e3247,
        origin_trial: 0x3b2f1f,
        shipping: 0x3e222a,
        approved: 0x1c3a3a,
        shipped: 0x1b3928,
      }
    : {
        incubating: 0xe4e9f0,
        prototype: 0xd5ecfc,
        origin_trial: 0xfcecc7,
        shipping: 0xfadbd9,
        approved: 0xcbf0e9,
        shipped: 0xcfefd9,
      };

  const tarmac = {} as Record<StageKey, number>;
  const tarmacHi = {} as Record<StageKey, number>;
  const tarmacLo = {} as Record<StageKey, number>;
  const stageBorder = {} as Record<StageKey, number>;

  for (const k of TRUNK_DISPLAY_ORDER) {
    tarmac[k] = packRgba(raw[k]);
    tarmacHi[k] = tintHex(raw[k], isNight ? 1.18 : 1.04, isNight ? 10 : 8);
    tarmacLo[k] = tintHex(raw[k], isNight ? 0.8 : 0.91);
    stageBorder[k] = packRgba(isNight ? STAGE_LINES[k].hexNight : STAGE_LINES[k].hexDay);
  }
  return { tarmac, tarmacHi, tarmacLo, stageBorder };
}

function getOverworldPalette(isNight: boolean): OverworldPalette {
  const roads = buildStageRoadColors(isNight);
  if (isNight) {
    return {
      ink: packRgba(0x101522),
      softInk: packRgba(0x1b2236),
      waterDeep: packRgba(0x162d47),
      waterMid: packRgba(0x204263),
      waterShallow: packRgba(0x2d5c78),
      waterFoam: packRgba(0x7cc0d6),
      waterBridgeShadow: packRgba(0x0f1f33),
      waterfallWhite: packRgba(0x9bd7e8),
      shoreSand: packRgba(0x3a3748),
      shoreRim: packRgba(0x292736),
      dirtPath: packRgba(0x4a3d42),
      dirtPathEdge: packRgba(0x332a30),
      vergeFill: packRgba(0x212735),
      vergeEdge: packRgba(0x131722),
      plankA: packRgba(0x704b2f),
      plankB: packRgba(0x5d3d26),
      plankSeam: packRgba(0x2b1a0f),
      railTop: packRgba(0xa6794d),
      castleWallLight: packRgba(0x5d6782),
      castleWallDark: packRgba(0x3b4359),
      castleFloorA: packRgba(0x32394d),
      castleFloorB: packRgba(0x2a3042),
      castleShadow: packRgba(0x1a1f2e),
      curbLight: packRgba(0x7b8ca4),
      dashLight: packRgba(0x9fb0c7),
      milestoneTick: packRgba(0x4b5b75),
      expressTick: packRgba(0xf87171),
      padFill: packRgba(0x1b4230),
      padHi: packRgba(0x285c44),
      padBorder: packRgba(0x34d399),
      dinoDash: packRgba(0x94a3b8),
      snowEdgeRim: packRgba(0x526b91),
      snowEdgeShadow: packRgba(0x1c2538),
      escarpmentLight: packRgba(0x59424b),
      escarpmentMid: packRgba(0x43303a),
      escarpmentDark: packRgba(0x2b1e28),
      biomes: {
        winter: {
          base: packRgba(0x2a3752),
          light: packRgba(0x344463),
          shade: packRgba(0x212c42),
          rim: packRgba(0x192234),
          detail: packRgba(0x43577d),
          flower: packRgba(0x7ea0cc),
          cliffLip: packRgba(0x4a6085),
          cliffLight: packRgba(0x313e59),
          cliffMid: packRgba(0x242e45),
          cliffDark: packRgba(0x171e2e),
        },
        spring: {
          base: packRgba(0x223b37),
          light: packRgba(0x2b4a43),
          shade: packRgba(0x1a302d),
          rim: packRgba(0x132422),
          detail: packRgba(0x345950),
          flower: packRgba(0xa66b8c),
          cliffLip: packRgba(0x32574f),
          cliffLight: packRgba(0x2c3a44),
          cliffMid: packRgba(0x212c36),
          cliffDark: packRgba(0x161e26),
        },
        summer: {
          base: packRgba(0x3e323f),
          light: packRgba(0x4b3d4a),
          shade: packRgba(0x322734),
          rim: packRgba(0x261d29),
          detail: packRgba(0x5c4a55),
          flower: packRgba(0x7a625e),
          cliffLip: packRgba(0x594652),
          cliffLight: packRgba(0x45333f),
          cliffMid: packRgba(0x332530),
          cliffDark: packRgba(0x221821),
        },
        autumn: {
          base: packRgba(0x3e2a36),
          light: packRgba(0x4c3440),
          shade: packRgba(0x32212c),
          rim: packRgba(0x241720),
          detail: packRgba(0x5e3d44),
          flower: packRgba(0x9e573e),
          cliffLip: packRgba(0x593a43),
          cliffLight: packRgba(0x422b35),
          cliffMid: packRgba(0x301f28),
          cliffDark: packRgba(0x20141b),
        },
      },
      ...roads,
    };
  }

  return {
    ink: packRgba(0x263248),
    softInk: packRgba(0x3d4e68),
    waterDeep: packRgba(0x397ec4),
    waterMid: packRgba(0x4c96da),
    waterShallow: packRgba(0x77bced),
    waterFoam: packRgba(0xebf8ff),
    waterBridgeShadow: packRgba(0x275b91),
    waterfallWhite: packRgba(0xf4fbff),
    shoreSand: packRgba(0xeedaa4),
    shoreRim: packRgba(0xc9b075),
    dirtPath: packRgba(0xd9be8a),
    dirtPathEdge: packRgba(0xb3945f),
    vergeFill: packRgba(0xcfc8b4),
    vergeEdge: packRgba(0x8e8674),
    plankA: packRgba(0xc4894d),
    plankB: packRgba(0xad733b),
    plankSeam: packRgba(0x5c391d),
    railTop: packRgba(0xe8bc80),
    castleWallLight: packRgba(0xd8e0eb),
    castleWallDark: packRgba(0x97a4b8),
    castleFloorA: packRgba(0xcbd3df),
    castleFloorB: packRgba(0xbfc8d6),
    castleShadow: packRgba(0x8d99ad),
    curbLight: packRgba(0xfdfbf5),
    dashLight: packRgba(0xf8fafc),
    milestoneTick: packRgba(0x64748b),
    expressTick: packRgba(0xc92a2a),
    padFill: packRgba(0xc0efd1),
    padHi: packRgba(0xdff9e8),
    padBorder: packRgba(0x166534),
    dinoDash: packRgba(0x475569),
    snowEdgeRim: packRgba(0x9db8d4),
    snowEdgeShadow: packRgba(0x5d7a99),
    escarpmentLight: packRgba(0xc7925c),
    escarpmentMid: packRgba(0xa67242),
    escarpmentDark: packRgba(0x784f2c),
    biomes: {
      winter: {
        base: packRgba(0xe6eff7),
        light: packRgba(0xf2f7fc),
        shade: packRgba(0xd3e1ee),
        rim: packRgba(0xb8cde0),
        detail: packRgba(0xc4d6e8),
        flower: packRgba(0xffffff),
        cliffLip: packRgba(0xf5f9fd),
        cliffLight: packRgba(0x9fb2c7),
        cliffMid: packRgba(0x7f93ab),
        cliffDark: packRgba(0x5c6e85),
      },
      spring: {
        base: packRgba(0x84bd68),
        light: packRgba(0x98cc7a),
        shade: packRgba(0x6ea854),
        rim: packRgba(0x588c42),
        detail: packRgba(0x62994b),
        flower: packRgba(0xf7b2cc),
        cliffLip: packRgba(0x95c977),
        cliffLight: packRgba(0xc29e70),
        cliffMid: packRgba(0xa68256),
        cliffDark: packRgba(0x7d5e3b),
      },
      summer: {
        base: packRgba(0xe8cd88),
        light: packRgba(0xf2db9c),
        shade: packRgba(0xd8b86e),
        rim: packRgba(0xc29c53),
        detail: packRgba(0xcba75c),
        flower: packRgba(0xf7e7b7),
        cliffLip: packRgba(0xf0d692),
        cliffLight: packRgba(0xcb9459),
        cliffMid: packRgba(0xad7741),
        cliffDark: packRgba(0x82552b),
      },
      autumn: {
        base: packRgba(0xd9a662),
        light: packRgba(0xe5b775),
        shade: packRgba(0xc68e4c),
        rim: packRgba(0xa87139),
        detail: packRgba(0xb87e40),
        flower: packRgba(0xd15036),
        cliffLip: packRgba(0xe3b16c),
        cliffLight: packRgba(0xb58152),
        cliffMid: packRgba(0x96663d),
        cliffDark: packRgba(0x6e4829),
      },
    },
    ...roads,
  };
}

/* ==================== SCULPTED GEOGRAPHIC BOUNDARIES & LANDMARKS ==================== */

/** Winding Overworld River centerline x(z), passing cleanly between M148 and M149 straight into Mirror Lake. */
function riverCenterX(wz: number): number {
  const cross = courseFrame(RIVER_CROSS_U);
  const dz = wz - cross.z;
  return cross.x - dz * 0.48 + Math.sin(wz * 0.082) * 3.8;
}

function riverSignedDist(wx: number, wz: number): number {
  if (wz > 36) return 99;
  const rx = riverCenterX(wz);
  const halfW = wz < -24 ? 3.1 : 3.8;
  return Math.abs(wx - rx) - halfW;
}

/** Organic 2-lobe Zelda Mirror Lake nestled inside the northern bend's southern pocket, with emerald shrine island. */
function mirrorLakeSignedDist(wx: number, wz: number): number {
  const d1 = (Math.hypot((wx + 54) / 22.5, (wz - 37) / 13.5) - 1) * 15;
  const d2 = (Math.hypot((wx + 37) / 14.5, (wz - 45) / 10.5) - 1) * 11.5;
  const lake = Math.min(d1, d2) + Math.sin(wx * 0.22 + wz * 0.16) * 1.1;
  const isl = Math.hypot((wx + 55) / 5.5, (wz - 37) / 3.9) - 1;
  if (isl < 0) return Math.max(lake, -isl * 4.5);
  return lake;
}

/** Eastern Sapphire Sea Bay tucked beneath the NE autumn/winter coastal climb. */
function easternBaySignedDist(wx: number, wz: number): number {
  const coast = (wx - 92) * 0.58 + (wz - 34) * 0.82;
  const coves = Math.sin(wx * 0.11) * 2.8 + Math.cos(wz * 0.14) * 2.1;
  return -(coast + coves - 14.5);
}

export function overworldWaterDist(wx: number, wz: number): number {
  return Math.min(riverSignedDist(wx, wz), mirrorLakeSignedDist(wx, wz), easternBaySignedDist(wx, wz));
}

/**
 * Four sculpted geographic region borders (smooth organic ridges/cliffs + the River itself!)
 * Returns which geographic zone index (0..4) owns (wx, wz) plus signed distance to the nearest ridge border.
 */
interface RegionQuery {
  zoneIdx: number; // 0=West Winter, 1=Spring Meadow, 2=Summer Canyon, 3=Autumn Highlands, 4=NE Winter Citadel
  snowEdgeDist: number; // signed distance to Snowline Ridge (0..2.2 = crisp snowbank shadow ledge!)
  canyonEdgeDist: number; // signed distance to Summer->Autumn Stepped Escarpment
  citadelEdgeDist: number; // signed distance to Autumn->Winter Frost Terrace
}

function queryGeographicRegion(wx: number, wz: number): RegionQuery {
  // Border 1 (Winter -> Spring): Organic snowline ridge sweeping NW down past Mirror Lake's western shore
  const snowBorderX = -68 - wz * 0.22 + Math.sin(wz * 0.085) * 6.5 + Math.cos(wz * 0.17) * 2.4;
  const snowEdgeDist = wx - snowBorderX;

  // Border 2 (Spring -> Summer): Literally the Great Overworld River & Mirror Lake's east shore!
  const riverEastX = wz > 32 ? -24 + (wz - 32) * 0.25 : riverCenterX(wz);

  // Border 3 (Summer -> Autumn): Sculpted sandstone canyon escarpment curving diagonally from N ridge to SE bay cove!
  const canyonBorderX = 50 + wz * 0.26 + Math.sin(wz * 0.075 + 0.8) * 6.0 + Math.cos(wz * 0.15) * 2.2;
  const canyonEdgeDist = wx - canyonBorderX;

  // Border 4 (Autumn -> Late Winter Citadel): Frosted highland terrace sweeping around M158-M159 in the NE!
  const citadelBorderX = 96 - wz * 0.18 + Math.sin(wz * 0.09 - 0.5) * 4.5;
  const citadelEdgeDist = wx - citadelBorderX;

  let zoneIdx: number;
  if (snowEdgeDist < 0) zoneIdx = 0;
  else if (wx < riverEastX) zoneIdx = 1;
  else if (canyonEdgeDist < 0) zoneIdx = 2;
  else if (citadelEdgeDist < 0) zoneIdx = 3;
  else zoneIdx = 4;

  return { zoneIdx, snowEdgeDist, canyonEdgeDist, citadelEdgeDist };
}

/** Resolves the calendar season for each of the 5 geographic zones dynamically from the user's selected date range! */
function buildZoneSeasons(layout: TransitWorldLayout): readonly SeasonKey[] {
  const anchors = [-0.84, -0.45, 0.12, 0.64, 0.94];
  return anchors.map((u) => getSeasonAtU(u, layout.baseMs, layout.startDay, layout.endDay).primary);
}

/** Northern stepped Zelda Highland Cliff wall + Southern Summer Desert Mesa (clean 3-band rock architecture!). */
function queryCliffBand(wx: number, wz: number): { kind: "none" | "lip" | "face" | "shadow"; depth: number } {
  // Smooth organic northern highland ridge (zero skinny black stripes!)
  const northRidgeZ = -53.5 + Math.sin(wx * 0.045) * 4.2 + Math.cos(wx * 0.095 + 1.1) * 2.0;
  const dzN = wz - northRidgeZ;
  if (dzN >= -1.2 && dzN < 0) return { kind: "lip", depth: (dzN + 1.2) / 1.2 };
  if (dzN >= 0 && dzN < 4.8) return { kind: "face", depth: dzN / 4.8 };
  if (dzN >= 4.8 && dzN < 6.0) return { kind: "shadow", depth: (dzN - 4.8) / 1.2 };

  // Sculpted rounded Desert Mesa plateau in the southern Summer valley
  if (wx > 6 && wx < 58) {
    const endTaper = Math.min(1, Math.min(wx - 6, 58 - wx) / 7);
    const mesaTopZ = 60.5 - endTaper * 2.2 + Math.sin(wx * 0.11) * 1.4;
    const dzS = wz - mesaTopZ;
    if (dzS >= -1.0 && dzS < 0) return { kind: "lip", depth: (dzS + 1.0) / 1.0 };
    if (dzS >= 0 && dzS < 4.4) return { kind: "face", depth: dzS / 4.4 };
    if (dzS >= 4.4 && dzS < 5.4) return { kind: "shadow", depth: (dzS - 4.4) / 1.0 };
  }
  return { kind: "none", depth: 0 };
}

/** Warm dirt village lane connecting Start Village cottages in the SW corner right up to the track entrance! */
function isStartVillagePath(wx: number, wz: number): "none" | "edge" | "fill" {
  // Path runs from cottage (-122, 36) through (-112, 38) curving NE to track entry (-105, 16)
  if (wx < -128 || wx > -98 || wz < 12 || wz > 46) return "none";
  const pathX = -121 + Math.max(0, 38 - wz) * 0.72 + Math.sin(wz * 0.2) * 2.2;
  const d = Math.abs(wx - pathX);
  if (d < 1.35) return "fill";
  if (d < 1.8) return "edge";
  return "none";
}

/** Cohesive 16-bit Stone Castle Fortress in the NE summit with crenellated walls, inner shadow & courtyard flagstones. */
function sampleCitadelFortress(wx: number, wz: number, px: number, py: number, pal: OverworldPalette): number | null {
  const x0 = 110;
  const x1 = 132;
  const z0 = -43;
  const z1 = -16;
  // Exterior drop shadow along east & south walls
  if (wx >= x0 + 1.5 && wx <= x1 + 1.8 && wz >= z0 + 1.5 && wz <= z1 + 1.8 && (wx > x1 || wz > z1)) {
    return pal.castleShadow;
  }
  if (wx < x0 || wx > x1 || wz < z0 || wz > z1) return null;

  const dx = Math.min(wx - x0, x1 - wx);
  const dz = Math.min(wz - z0, z1 - wz);
  const wallT = 2.0;

  // West gatehouse opening facing M159 track finish!
  const isGateOpening = wx < x0 + wallT && wz > -33.5 && wz < -25.5;
  if (!isGateOpening && (dx < wallT || dz < wallT)) {
    if (dx < 0.35 || dz < 0.35) return pal.ink;
    // Crenellated stone battlements along perimeter walls
    const merlon = ((px >> 2) + (py >> 2)) & 1;
    return merlon === 0 ? pal.castleWallLight : pal.castleWallDark;
  }
  // Inner courtyard wall shadow along north & west walls
  if (wz < z0 + wallT + 1.4 || (!isGateOpening && wx < x0 + wallT + 1.2)) {
    return pal.castleShadow;
  }
  // Clean 16-bit stone flagstone courtyard (large 12x12 paving slabs with subtle 1-px mortar lines!)
  const fx = px % 12;
  const fy = py % 12;
  if (fx === 0 || fy === 0) return pal.castleWallDark;
  return ((Math.floor(px / 12) + Math.floor(py / 12)) & 1) === 0 ? pal.castleFloorA : pal.castleFloorB;
}

/* ==================== PIXEL SAMPLERS ==================== */

function sampleWaterPixel(
  waterDist: number,
  wx: number,
  wz: number,
  px: number,
  py: number,
  pal: OverworldPalette,
): number {
  // Sparkling 16-bit Waterfall where the river plunges down the northern highland cliff!
  const northRidgeZ = -53.5 + Math.sin(wx * 0.045) * 4.2 + Math.cos(wx * 0.095 + 1.1) * 2.0;
  if (riverSignedDist(wx, wz) < 0 && wz >= northRidgeZ - 0.8 && wz <= northRidgeZ + 5.6) {
    if (wz > northRidgeZ + 4.4) return (px + py) % 2 === 0 ? pal.waterfallWhite : pal.waterShallow;
    return (px & 3) === 1 || ((px + py) & 5) === 0 ? pal.waterfallWhite : pal.waterShallow;
  }

  // Crisp 1-px dark bank ink line
  if (waterDist > -0.35) return pal.ink;
  // Clean white shore highlight
  if (waterDist > -0.95) return pal.waterFoam;
  // Clean layered SNES water contour bands (zero noisy speckle!)
  if (waterDist > -3.2) return pal.waterShallow;
  if (waterDist > -7.2) {
    const wxTile = (px + ((py >> 3) & 1) * 8) % 22;
    const wyTile = py % 14;
    if (wyTile === 5 && wxTile >= 3 && wxTile <= 7) return pal.waterFoam;
    return pal.waterMid;
  }
  const wxTile = (px + ((py >> 3) & 1) * 9) % 26;
  const wyTile = py % 18;
  if (wyTile === 7 && wxTile >= 4 && wxTile <= 8) return pal.waterShallow;
  return pal.waterDeep;
}

function sampleCliffFacePixel(bp: BiomePalette, depth: number, px: number, pal: OverworldPalette): number {
  if (depth < 0.09 || depth > 0.92) return pal.softInk;
  const colIdx = px % 10;
  if (colIdx === 0) return bp.cliffDark;
  if (depth < 0.32) return colIdx < 4 ? bp.cliffLight : bp.cliffMid;
  if (depth < 0.68) {
    if (colIdx < 3) return bp.cliffLight;
    return colIdx < 7 ? bp.cliffMid : bp.cliffDark;
  }
  return colIdx < 5 ? bp.cliffMid : bp.cliffDark;
}

function sampleCanyonEscarpment(canyonDist: number, wz: number, px: number, pal: OverworldPalette): number | null {
  if (canyonDist < -1.4 || canyonDist > 2.8) return null;
  if (Math.abs(wz - 14) < 19) {
    return Math.abs(canyonDist) < 0.5 ? pal.escarpmentMid : null;
  }
  if (canyonDist < -0.5) return pal.biomes.autumn.cliffLip;
  if (canyonDist < 0.0) return pal.softInk;
  if (canyonDist < 2.2) {
    const col = px % 8;
    if (col === 0) return pal.escarpmentDark;
    return col < 3 ? pal.escarpmentLight : pal.escarpmentMid;
  }
  return pal.softInk;
}

function sampleSculptedBoundary(reg: RegionQuery, wz: number, px: number, pal: OverworldPalette): number | null {
  if (reg.snowEdgeDist >= -1.8 && reg.snowEdgeDist <= 1.2) {
    if (reg.snowEdgeDist < -0.7) return pal.biomes.winter.light;
    if (reg.snowEdgeDist < 0.0) return pal.snowEdgeRim;
    return reg.snowEdgeDist < 0.45 ? pal.softInk : pal.snowEdgeShadow;
  }

  const canyonCol = sampleCanyonEscarpment(reg.canyonEdgeDist, wz, px, pal);
  if (canyonCol !== null) return canyonCol;

  if (reg.citadelEdgeDist >= -1.2 && reg.citadelEdgeDist <= 1.0) {
    if (reg.citadelEdgeDist < -0.4) return pal.biomes.winter.light;
    return reg.citadelEdgeDist < 0.15 ? pal.snowEdgeRim : pal.biomes.autumn.shade;
  }
  return null;
}

function sampleMicroAccent(
  season: SeasonKey,
  bp: BiomePalette,
  lx: number,
  ly: number,
  ox: number,
  oy: number,
  h: number,
): number | null {
  if (season === "spring") {
    if (h % 3 === 0 && ly === oy && (lx === ox || lx === ox + 2)) return bp.detail;
    if (h % 3 === 0 && ly === oy + 1 && lx === ox + 1) return bp.detail;
    return h % 7 === 0 && lx === ox && ly === oy ? bp.flower : null;
  }
  if (season === "summer") {
    if (h % 3 === 0 && ly === oy && lx >= ox && lx <= ox + 3) return bp.detail;
    return h % 6 === 0 && lx === ox + 1 && ly === oy - 1 ? bp.flower : null;
  }
  if (season === "autumn") {
    if (h % 4 === 0 && ly === oy && (lx === ox || lx === ox + 1)) return bp.flower;
    return h % 3 === 1 && ly === oy && lx === ox ? bp.detail : null;
  }
  if (h % 4 === 0 && ly === oy && lx >= ox && lx <= ox + 2) return bp.detail;
  return h % 9 === 0 && lx === ox && ly === oy ? bp.flower : null;
}

function sampleOrganicBiomeGround(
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

  const gx = Math.floor(px / 18);
  const gy = Math.floor(py / 18);
  const h = hash2i(gx * 13 + 5, gy * 29 + 11);
  const accent = sampleMicroAccent(season, bp, px - gx * 18, py - gy * 18, 4 + (h % 9), 4 + ((h >>> 4) % 9), h);
  return accent ?? col;
}

function sampleBridgeLanePixel(absLd: number, halfW: number, s: number, pal: OverworldPalette): number {
  if (absLd > halfW) return pal.ink;
  if (absLd > halfW - 0.28) return pal.railTop;
  if ((s / 1.12) % 1 < 0.16) return pal.plankSeam;
  return (Math.floor(s / 1.12) & 1) === 0 ? pal.plankA : pal.plankB;
}

function sampleTarmacLanePixel(
  ld: number,
  absLd: number,
  halfW: number,
  s: number,
  stage: StageKey,
  pal: OverworldPalette,
): number {
  const kerbW = 0.26;
  if (absLd > halfW) return pal.ink;
  if (absLd > halfW - kerbW) {
    return (Math.floor(s / 2.5) & 1) === 0 ? pal.stageBorder[stage] : pal.curbLight;
  }
  if (ld < -(halfW - kerbW - 0.22)) return pal.tarmacHi[stage];
  if (ld > halfW - kerbW - 0.22) return pal.tarmacLo[stage];
  if (absLd < 0.11 && Math.floor(s / 2.1) % 3 === 0) {
    return stage === "origin_trial" || stage === "approved" ? pal.stageBorder[stage] : pal.dashLight;
  }
  return pal.tarmac[stage];
}

function sampleMilestoneTickPixel(
  proj: CourseProjection,
  layout: TransitWorldLayout,
  pal: OverworldPalette,
): number | null {
  if (proj.d < STAGE_Z.incubating - 2.3 || proj.d > DINO_RAIL_OFFSET + 0.9) return null;
  let expressMarked = false;
  for (let i = 0; i < layout.stations.length; i++) {
    const st = layout.stations[i];
    const isExpressStart = !expressMarked && st.milestone.cadenceDays <= 16 && i > 0;
    if (isExpressStart) expressMarked = true;
    const tol = isExpressStart ? 0.0022 : 0.0014;
    if (Math.abs(proj.u - st.u) >= tol) continue;
    const dashStep = Math.floor((proj.d + 30) / (isExpressStart ? 1.1 : 1.6));
    const dashOn = isExpressStart ? dashStep % 3 !== 2 : (dashStep & 1) === 0;
    if (dashOn) return isExpressStart ? pal.expressTick : pal.milestoneTick;
  }
  return null;
}

function sampleBridgeShadowPixel(d: number, pal: OverworldPalette): number | null {
  for (const stage of TRUNK_DISPLAY_ORDER) {
    const halfW = stage === "shipped" ? 2.15 : 1.48;
    const ld = d - STAGE_Z[stage];
    if (ld > halfW + 0.24 && ld < halfW + 1.05) return pal.waterBridgeShadow;
  }
  return null;
}

/** Razor-clean exact-SDF pixel evaluator for all 6 lanes, wooden river bridges, shoulders, and Dino track! */
function sampleCleanRoadPixel(
  proj: CourseProjection,
  wx: number,
  wz: number,
  layout: TransitWorldLayout,
  pal: OverworldPalette,
): number | null {
  if (proj.u < -1.045 || proj.u > 1.045) return null;

  const d = proj.d;
  const s = proj.s;
  const overRiver = riverSignedDist(wx, wz) < 1.25;

  for (const stage of TRUNK_DISPLAY_ORDER) {
    const halfW = stage === "shipped" ? 2.15 : 1.48;
    const ld = d - STAGE_Z[stage];
    const absLd = Math.abs(ld);
    if (absLd > halfW + 0.24) continue;
    return overRiver
      ? sampleBridgeLanePixel(absLd, halfW, s, pal)
      : sampleTarmacLanePixel(ld, absLd, halfW, s, stage, pal);
  }

  if (overRiver) return sampleBridgeShadowPixel(d, pal);
  if (Math.abs(d - (DINO_RAIL_OFFSET + 0.55)) < 0.14 && Math.floor(s / 1.8) % 2 === 0) return pal.dinoDash;

  const tick = sampleMilestoneTickPixel(proj, layout, pal);
  if (tick !== null) return tick;

  const outerBack = STAGE_Z.incubating - 1.72;
  const outerFront = STAGE_Z.shipped + 2.39;
  if ((d < outerBack && d > outerBack - 0.85) || (d > outerFront && d < outerFront + 0.85)) {
    return d < outerBack - 0.65 || d > outerFront + 0.65 ? pal.vergeEdge : pal.vergeFill;
  }
  return null;
}

/** Paints crisp, rotated 2x2 stone brick landing pads at each Milestone station on the Shipped lane. */
function paintCleanMilestonePads(buf: Uint32Array, layout: TransitWorldLayout, pal: OverworldPalette): void {
  const halfT = Math.round(1.75 * PX_PER_UNIT);
  const halfN = Math.round(1.65 * PX_PER_UNIT);

  for (const st of layout.stations) {
    for (let it = -halfT; it <= halfT; it++) {
      for (let jn = -halfN; jn <= halfN; jn++) {
        const wt = it / PX_PER_UNIT;
        const wn = jn / PX_PER_UNIT;
        const px = worldToPx(st.x + st.tx * wt + st.nx * wn);
        const py = worldToPy(st.z + st.tz * wt + st.nz * wn);
        const isOuter = Math.abs(it) === halfT || Math.abs(jn) === halfN;
        const isRim = Math.abs(it) === halfT - 1 || Math.abs(jn) === halfN - 1 || it === 0 || jn === 0;
        const isBevel = it === -halfT + 2 || jn === -halfN + 2;
        let col: number;
        if (isOuter) col = pal.ink;
        else if (isRim) col = pal.padBorder;
        else if (isBevel) col = pal.padHi;
        else col = pal.padFill;
        setPixelSafe(buf, px, py, col);
      }
    }
  }
}

function paintPixelSailboat(buf: Uint32Array, cx: number, cy: number, pal: OverworldPalette, isNight: boolean): void {
  const hull = packRgba(isNight ? 0x7a4c2d : 0xa66335);
  const sail = packRgba(isNight ? 0xcbd5e1 : 0xfffdf5);
  const flag = packRgba(0xdc2626);
  for (let dy = -9; dy <= 0; dy++) setPixelSafe(buf, cx, cy + dy, pal.ink);
  for (let dx = 1; dx <= 3; dx++) setPixelSafe(buf, cx + dx, cy - 9, flag);
  for (let row = 0; row < 7; row++) {
    for (let dx = 1; dx <= row + 1; dx++) {
      setPixelSafe(buf, cx + dx, cy - 8 + row, dx === row + 1 ? pal.ink : sail);
    }
  }
  for (let dx = -5; dx <= 6; dx++) setPixelSafe(buf, cx + dx, cy, hull);
  for (let dx = -4; dx <= 5; dx++) setPixelSafe(buf, cx + dx, cy + 1, pal.ink);
  for (let dx = -7; dx <= 7; dx += 2) setPixelSafe(buf, cx + dx, cy + 2, pal.waterFoam);
}

function sampleWorldPixel(
  wx: number,
  wz: number,
  px: number,
  py: number,
  lut: CourseLut,
  zoneSeasons: readonly SeasonKey[],
  layout: TransitWorldLayout,
  pal: OverworldPalette,
): number {
  // 1. Razor-clean SDF road & wooden bridges take top priority!
  const proj = projectOntoCourse(lut, wx, wz);
  if (proj) {
    const roadCol = sampleCleanRoadPixel(proj, wx, wz, layout, pal);
    if (roadCol !== null) return roadCol;
  }

  // 2. Water bodies (Waterfall, River, Mirror Lake, Eastern Sapphire Bay)
  const waterD = overworldWaterDist(wx, wz);
  if (waterD < 0) return sampleWaterPixel(waterD, wx, wz, px, py, pal);

  // Clean sandy beach / riverbank rim (no jagged speckles)
  if (waterD < 1.55) {
    return waterD > 1.25 ? pal.shoreRim : pal.shoreSand;
  }

  // 3. Cohesive NE Year-End Stone Castle Fortress
  const citadelCol = sampleCitadelFortress(wx, wz, px, py, pal);
  if (citadelCol !== null) return citadelCol;

  // 4. Sculpted geographic region & seasonal biome
  const reg = queryGeographicRegion(wx, wz);
  const season = zoneSeasons[reg.zoneIdx] ?? "spring";

  // 5. Stepped Northern Highland Cliffs & Southern Summer Desert Mesa
  const cliff = queryCliffBand(wx, wz);
  if (cliff.kind === "lip") return pal.biomes[season].cliffLip;
  if (cliff.kind === "face") return sampleCliffFacePixel(pal.biomes[season], cliff.depth, px, pal);
  if (cliff.kind === "shadow") return pal.biomes[season].rim;

  // 6. Sculpted inter-biome ridge borders (Snowline Ridge, Sandstone Escarpment, Frost Terrace)
  const borderCol = sampleSculptedBoundary(reg, wz, px, pal);
  if (borderCol !== null) return borderCol;

  // 7. Start Village winding dirt lane
  const villagePath = isStartVillagePath(wx, wz);
  if (villagePath === "fill") return pal.dirtPath;
  if (villagePath === "edge") return pal.dirtPathEdge;

  // 8. Calm organic Nintendo-style biome terrain
  return sampleOrganicBiomeGround(season, wx, wz, px, py, pal);
}

/** Generates a crisp 1400x740 16-bit SNES/Mega Drive seasonal overworld circuit texture (NearestFilter). */
export function createMode7GroundTexture(
  layout: TransitWorldLayout,
  isNight: boolean,
  maxAnisotropy = 4,
): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = TEX_W;
  canvas.height = TEX_H;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    const imgData = ctx.createImageData(TEX_W, TEX_H);
    const buf = new Uint32Array(imgData.data.buffer);
    const pal = getOverworldPalette(isNight);
    const lut = getCourseLut();
    const zoneSeasons = buildZoneSeasons(layout);

    for (let py = 0; py < TEX_H; py++) {
      const wz = pyToWorldZ(py);
      const rowOff = py * TEX_W;
      for (let px = 0; px < TEX_W; px++) {
        buf[rowOff + px] = sampleWorldPixel(pxToWorldX(px), wz, px, py, lut, zoneSeasons, layout, pal);
      }
    }

    paintCleanMilestonePads(buf, layout, pal);
    paintPixelSailboat(buf, worldToPx(118), worldToPy(54), pal, isNight);
    ctx.putImageData(imgData, 0, 0);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.LinearMipmapNearestFilter;
  tex.anisotropy = Math.min(4, maxAnisotropy);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/* ==================== DETERMINISTIC SEASONAL 16-BIT OVERWORLD PROPS ==================== */

/** Sprite column indices in the 6x1 seasonal prop atlas. */
export type OverworldPropKind = 0 | 1 | 2 | 3 | 4 | 5;
// 0 = Snowy Alpine Pine, 1 = Spring Blossom Oak, 2 = Summer Desert Cactus,
// 3 = Autumn Fiery Maple, 4 = Hyrule Red-Roof Cottage, 5 = Stone Castle Turret

export interface OverworldPropSpec {
  x: number;
  z: number;
  kind: OverworldPropKind;
  scale: number;
}

function minDistToCourseCenter(wx: number, wz: number): number {
  let minD = 999;
  for (let i = 0; i <= 84; i++) {
    const u = -1.05 + (2.1 * i) / 84;
    const fr = courseFrame(u);
    const d = Math.hypot(wx - fr.x, wz - fr.z);
    if (d < minD) minD = d;
  }
  return minD;
}

function seasonTreeKind(season: SeasonKey): OverworldPropKind {
  if (season === "winter") return 0;
  if (season === "spring") return 1;
  if (season === "summer") return 2;
  return 3;
}

/** Places seasonal groves, boundary treelines, desert cacti, Start Village cottages, and NE Castle bastions. */
export function buildOverworldProps(layout: TransitWorldLayout): OverworldPropSpec[] {
  const props: OverworldPropSpec[] = [];
  const zoneSeasons = buildZoneSeasons(layout);

  // 1. Hand-placed iconic overworld landmarks
  props.push({ x: -124, z: 36, kind: 4, scale: 6.4 });
  props.push({ x: -111, z: 46, kind: 4, scale: 5.6 });
  // Tiny shrine tree on Mirror Lake's central emerald island
  props.push({ x: -55, z: 37, kind: 1, scale: 5.2 });
  // Four corner bastions + central keep framing the NE Stone Castle Fortress!
  props.push({ x: 111.5, z: -41.5, kind: 5, scale: 7.2 });
  props.push({ x: 130.5, z: -41.5, kind: 5, scale: 7.2 });
  props.push({ x: 121.0, z: -38.0, kind: 5, scale: 8.6 });
  props.push({ x: 130.5, z: -18.5, kind: 5, scale: 6.6 });

  // 2. Clustered seasonal groves reinforcing each geographic boundary & framing the course cleanly
  const candidates: readonly [number, number][] = [
    // Winter Alpine Pine groves & Snowline treeline (West)
    [-132, -40],
    [-124, -46],
    [-114, -42],
    [-102, -46],
    [-86, -48],
    [-76, -44],
    [-132, -16],
    [-130, 22],
    [-130, 50],
    [-118, 58],
    [-98, 52],
    [-86, 48],
    [-82, 34],
    [-78, 22],
    // Spring Meadow & Northern Highland Oak groves
    [-64, -50],
    [-50, -52],
    [-36, -50],
    [-22, -48],
    [-8, -42],
    [-28, 52],
    [-14, 56],
    // Summer Canyon Cacti (east of river, safely clear of M151..M154 label stems!)
    [16, -34],
    [26, -40],
    [38, -44],
    [12, 62],
    [24, 65],
    [36, 63],
    [48, 60],
    [20, 54],
    [44, 54],
    // Autumn Harvest Maple groves crowning the Sandstone Escarpment & Coastal Ridge
    [54, -44],
    [64, -48],
    [76, -46],
    [88, -48],
    [60, -34],
    [70, -36],
    [58, 56],
    [68, 50],
    [76, 42],
    // Late Winter Frost pines flanking the NE Castle Citadel
    [102, -50],
    [126, -52],
    [126, -6],
    [118, 8],
    [108, 16],
  ];

  for (let i = 0; i < candidates.length; i++) {
    const [cx, cz] = candidates[i];
    const h = hash2i(i * 19 + 7, Math.round(cx + cz));
    const jx = ((h & 0xff) / 255 - 0.5) * 2.6;
    const jz = (((h >>> 8) & 0xff) / 255 - 0.5) * 2.6;
    const wx = cx + jx;
    const wz = cz + jz;

    if (overworldWaterDist(wx, wz) < 2.4) continue;
    if (wx >= 108 && wx <= 134 && wz >= -45 && wz <= -14) continue;
    if (minDistToCourseCenter(wx, wz) < 23.5) continue;

    // Match each prop's exact geographic biome region (zero stray cacti in autumn or pines in summer!)
    const reg = queryGeographicRegion(wx, wz);
    const season = zoneSeasons[reg.zoneIdx] ?? "spring";
    const kind = seasonTreeKind(season);
    const scale = 4.5 + (((h >>> 20) & 15) / 15) * 1.8;
    props.push({ x: wx, z: wz, kind, scale });
  }

  return props;
}
