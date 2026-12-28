/**
 * Full-Bleed Endless 16-bit SNES Overworld Island & High-Contrast Grand Prix Circuit Map.
 *
 * Key upgrades:
 *  - Endless island continent surrounded by deep ocean extending past every viewport edge (ZERO floating trapezoid seams!)
 *  - High-contrast unified dark SNES Grand Prix roadbed (#384052 Day / #171c2b Night) framed by red-and-cream Mario Kart
 *    outer kerbs, vibrant 2-px stage-colored lane dividers, and an emerald victory lane for Shipped — so colorful Micro Machines,
 *    slipstream wakes, LGTM badges, and brick stacks POP with 10x figure-ground clarity!
 *  - Alpha-channel terrain encoding (255=land, 220=ocean/lake, 180=river, 140=waterfall) driving animated GPU water & waterfall
 *    shimmer at 60fps with ZERO extra draw calls!
 *  - Sculpted geographic seasonal boundaries (Snowline Ridge, Great River & Waterfall + Mirror Lake, Sandstone Escarpment,
 *    Frosted Citadel Fortress) + deeper SNES Light World & jewel-toned Dark World palettes + clustered groves.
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

/** Large full-bleed world plane so surrounding ocean extends cleanly beyond every frustum edge! */
export const MODE7_PLANE_W = 460;
export const MODE7_PLANE_D = 260;
export const MODE7_ORIGIN_X = -4;
export const MODE7_ORIGIN_Z = 2;

const TEX_W = 1520;
const TEX_H = 860;
const PX_PER_UNIT = TEX_H / MODE7_PLANE_D;

// Alpha channel water masks read by the animated GPU Mode 7 floor shader!
const ALPHA_LAND = 255;
const ALPHA_OCEAN = 220;
const ALPHA_RIVER = 180;
const ALPHA_WATERFALL = 140;

function packRgba(hex: number, a = ALPHA_LAND): number {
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

/* ==================== FAST 2-LEVEL COURSE LUT FOR RAZOR-CLEAN GRAND PRIX ROAD SDF ==================== */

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
  d: number;
}

function projectOntoCourse(lut: CourseLut, wx: number, wz: number): CourseProjection | null {
  if (wx < -135 || wx > 135) return null;
  const guess = Math.round((wx / HALF_SPAN_X - LUT_U0) / LUT_DU);
  const clampedGuess = Math.max(0, Math.min(LUT_N, guess));
  if (Math.abs(wz - lut.z[clampedGuess]) > 36) return null;

  const lo = Math.max(0, clampedGuess - 28);
  const hi = Math.min(LUT_N - 1, clampedGuess + 28);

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

  if (bestD2 > 576) return null;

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

/* ==================== PALETTES (RICHER SNES LIGHT WORLD & JEWEL-TONED DARK WORLD) ==================== */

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
  // Unified high-contrast SNES Grand Prix Highway colors
  highwayAsphalt: number;
  highwayAsphaltAlt: number;
  highwayShippedLane: number;
  highwayVergeShadow: number;
  kerbRed: number;
  kerbCream: number;
  laneDivider: number;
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
  stageStripe: Record<StageKey, number>;
}

function getOverworldPalette(isNight: boolean): OverworldPalette {
  const stageStripe = {} as Record<StageKey, number>;
  for (const k of TRUNK_DISPLAY_ORDER) {
    // Always use bright legible stage stripes against the dark Grand Prix asphalt!
    stageStripe[k] = packRgba(STAGE_LINES[k].hexNight);
  }

  if (isNight) {
    // Jewel-toned SNES Dark World / Starlight Overworld palette
    return {
      ink: packRgba(0x0b101d),
      softInk: packRgba(0x161f33),
      waterAbyss: packRgba(0x0f1f38, ALPHA_OCEAN),
      waterDeep: packRgba(0x142b4a, ALPHA_OCEAN),
      waterMid: packRgba(0x1c3d63, ALPHA_OCEAN),
      waterShallow: packRgba(0x29597d, ALPHA_OCEAN),
      waterFoam: packRgba(0x7bc4de, ALPHA_OCEAN),
      waterBridgeShadow: packRgba(0x0b1829, ALPHA_RIVER),
      waterfallWhite: packRgba(0x9ee0f2, ALPHA_WATERFALL),
      shoreSand: packRgba(0x3a3752),
      shoreRim: packRgba(0x28263d),
      dirtPath: packRgba(0x4b4052),
      dirtPathEdge: packRgba(0x332b3b),
      highwayAsphalt: packRgba(0x181e2d),
      highwayAsphaltAlt: packRgba(0x1d2436),
      highwayShippedLane: packRgba(0x142e24),
      highwayVergeShadow: packRgba(0x0c101a),
      kerbRed: packRgba(0xd94848),
      kerbCream: packRgba(0xcbd5e1),
      laneDivider: packRgba(0x36425e),
      plankA: packRgba(0x6e4a2f),
      plankB: packRgba(0x5b3c25),
      plankSeam: packRgba(0x26170d),
      railTop: packRgba(0xa6794d),
      castleWallLight: packRgba(0x636f8c),
      castleWallDark: packRgba(0x3c455e),
      castleFloorA: packRgba(0x31394f),
      castleFloorB: packRgba(0x283042),
      castleShadow: packRgba(0x171c2b),
      milestoneTick: packRgba(0x4a5b7a),
      expressTick: packRgba(0xf87171),
      padFill: packRgba(0x1b4733),
      padHi: packRgba(0x2a694c),
      padBorder: packRgba(0x4ade80),
      dinoDash: packRgba(0x94a3b8),
      snowEdgeRim: packRgba(0x547099),
      snowEdgeShadow: packRgba(0x182236),
      escarpmentLight: packRgba(0x5c3e52),
      escarpmentMid: packRgba(0x432b3e),
      escarpmentDark: packRgba(0x2a1a29),
      biomes: {
        winter: {
          base: packRgba(0x20314f),
          light: packRgba(0x2b4066),
          shade: packRgba(0x18253d),
          rim: packRgba(0x121c30),
          detail: packRgba(0x3b5582),
          flower: packRgba(0x88b0e0),
          cliffLip: packRgba(0x3e5885),
          cliffLight: packRgba(0x2b3b5c),
          cliffMid: packRgba(0x1e2a45),
          cliffDark: packRgba(0x131b2e),
        },
        spring: {
          base: packRgba(0x193836),
          light: packRgba(0x234a45),
          shade: packRgba(0x132c2b),
          rim: packRgba(0x0d2020),
          detail: packRgba(0x2d5e54),
          flower: packRgba(0xb86d98),
          cliffLip: packRgba(0x295750),
          cliffLight: packRgba(0x263847),
          cliffMid: packRgba(0x1b2936),
          cliffDark: packRgba(0x121c26),
        },
        summer: {
          base: packRgba(0x332542),
          light: packRgba(0x423154),
          shade: packRgba(0x281c36),
          rim: packRgba(0x1d1429),
          detail: packRgba(0x543e66),
          flower: packRgba(0x82658f),
          cliffLip: packRgba(0x4c385e),
          cliffLight: packRgba(0x422d4a),
          cliffMid: packRgba(0x301f38),
          cliffDark: packRgba(0x201426),
        },
        autumn: {
          base: packRgba(0x3b2236),
          light: packRgba(0x4c2d44),
          shade: packRgba(0x2e1a2b),
          rim: packRgba(0x21121f),
          detail: packRgba(0x61384a),
          flower: packRgba(0xb85b42),
          cliffLip: packRgba(0x593446),
          cliffLight: packRgba(0x47283a),
          cliffMid: packRgba(0x331b2b),
          cliffDark: packRgba(0x21111c),
        },
      },
      stageStripe,
    };
  }

  // Rich SNES Light World (deeper Link to the Past terrain + dark Grand Prix highway so vehicles pop 10x!)
  return {
    ink: packRgba(0x1f283b),
    softInk: packRgba(0x384863),
    waterAbyss: packRgba(0x2a66ad, ALPHA_OCEAN),
    waterDeep: packRgba(0x3376bf, ALPHA_OCEAN),
    waterMid: packRgba(0x458fd6, ALPHA_OCEAN),
    waterShallow: packRgba(0x6eb6ea, ALPHA_OCEAN),
    waterFoam: packRgba(0xe6f7ff, ALPHA_OCEAN),
    waterBridgeShadow: packRgba(0x225185, ALPHA_RIVER),
    waterfallWhite: packRgba(0xf2fbff, ALPHA_WATERFALL),
    shoreSand: packRgba(0xe8d095),
    shoreRim: packRgba(0xbfa367),
    dirtPath: packRgba(0xd4b67c),
    dirtPathEdge: packRgba(0xa68752),
    highwayAsphalt: packRgba(0x394154),
    highwayAsphaltAlt: packRgba(0x414a5e),
    highwayShippedLane: packRgba(0x244a37),
    highwayVergeShadow: packRgba(0x262d3b),
    kerbRed: packRgba(0xd93838),
    kerbCream: packRgba(0xf7f1e1),
    laneDivider: packRgba(0x5b6782),
    plankA: packRgba(0xc48649),
    plankB: packRgba(0xa86e37),
    plankSeam: packRgba(0x57341a),
    railTop: packRgba(0xeabf82),
    castleWallLight: packRgba(0xd5dde8),
    castleWallDark: packRgba(0x8e9cb0),
    castleFloorA: packRgba(0xc4cddb),
    castleFloorB: packRgba(0xb6c1d1),
    castleShadow: packRgba(0x8491a6),
    milestoneTick: packRgba(0x6a7894),
    expressTick: packRgba(0xf87171),
    padFill: packRgba(0x276143),
    padHi: packRgba(0x348259),
    padBorder: packRgba(0x4ade80),
    dinoDash: packRgba(0xdbe4f0),
    snowEdgeRim: packRgba(0x8ca9c9),
    snowEdgeShadow: packRgba(0x526e8f),
    escarpmentLight: packRgba(0xc28953),
    escarpmentMid: packRgba(0x9e683b),
    escarpmentDark: packRgba(0x704726),
    biomes: {
      winter: {
        base: packRgba(0xd2e1ef),
        light: packRgba(0xe4eff8),
        shade: packRgba(0xbad0e4),
        rim: packRgba(0x9db8d4),
        detail: packRgba(0xaec6de),
        flower: packRgba(0xf7fbff),
        cliffLip: packRgba(0xe8f2fa),
        cliffLight: packRgba(0x8ea4bd),
        cliffMid: packRgba(0x6f85a1),
        cliffDark: packRgba(0x4e617a),
      },
      spring: {
        base: packRgba(0x67a852),
        light: packRgba(0x7ec065),
        shade: packRgba(0x529140),
        rim: packRgba(0x3f7831),
        detail: packRgba(0x4b873b),
        flower: packRgba(0xf9a8cc),
        cliffLip: packRgba(0x7cc064),
        cliffLight: packRgba(0xb89060),
        cliffMid: packRgba(0x997349),
        cliffDark: packRgba(0x705130),
      },
      summer: {
        base: packRgba(0xdcb870),
        light: packRgba(0xebd08c),
        shade: packRgba(0xc99f56),
        rim: packRgba(0xb0843e),
        detail: packRgba(0xba8f49),
        flower: packRgba(0xf5e0a6),
        cliffLip: packRgba(0xe8c982),
        cliffLight: packRgba(0xc2884c),
        cliffMid: packRgba(0xa16b36),
        cliffDark: packRgba(0x784c23),
      },
      autumn: {
        base: packRgba(0xc9884a),
        light: packRgba(0xdca05d),
        shade: packRgba(0xb37137),
        rim: packRgba(0x945826),
        detail: packRgba(0xa3622d),
        flower: packRgba(0xd94830),
        cliffLip: packRgba(0xd99b59),
        cliffLight: packRgba(0xab7144),
        cliffMid: packRgba(0x8a5631),
        cliffDark: packRgba(0x633c20),
      },
    },
    stageStripe,
  };
}

/* ==================== ENDLESS ISLAND COASTLINE & SCULPTED GEOGRAPHIC BOUNDARIES ==================== */

/**
 * Signed distance to the main Overworld Continent coastline (negative = land, positive = surrounding ocean!).
 * Wraps the entire seasonal island cleanly so surrounding ocean flows off every viewport edge with ZERO trapezoid seams.
 */
function islandCoastSignedDist(wx: number, wz: number): number {
  const rx = 144;
  const rz = 73;
  const nx = (wx + 3) / rx;
  const nz = (wz - 1) / rz;
  const r = Math.hypot(nx, nz);
  // Organic bays, coves, and headlands around the island perimeter
  const ang = Math.atan2(nz, nx);
  const cove =
    Math.sin(ang * 3 + 0.4) * 0.055 +
    Math.cos(ang * 5 - 1.1) * 0.032 +
    Math.sin(wx * 0.065) * 0.022 +
    Math.cos(wz * 0.08) * 0.02;
  // Carve out the iconic Eastern Sapphire Bay in the SE corner!
  const seBay = Math.max(0, (wx - 74) * 0.0055 + (wz - 18) * 0.0082 - 0.14);
  return (r + cove + seBay - 1.0) * 78;
}

function riverCenterX(wz: number): number {
  const cross = courseFrame(RIVER_CROSS_U);
  const dz = wz - cross.z;
  return cross.x - dz * 0.48 + Math.sin(wz * 0.082) * 3.8;
}

function riverSignedDist(wx: number, wz: number): number {
  if (wz > 36 || wz < -74) return 99;
  const rx = riverCenterX(wz);
  const halfW = wz < -24 ? 3.1 : 3.8;
  return Math.abs(wx - rx) - halfW;
}

function mirrorLakeSignedDist(wx: number, wz: number): number {
  const d1 = (Math.hypot((wx + 54) / 22.5, (wz - 37) / 13.5) - 1) * 15;
  const d2 = (Math.hypot((wx + 37) / 14.5, (wz - 45) / 10.5) - 1) * 11.5;
  const lake = Math.min(d1, d2) + Math.sin(wx * 0.22 + wz * 0.16) * 1.1;
  const isl = Math.hypot((wx + 55) / 5.5, (wz - 37) / 3.9) - 1;
  if (isl < 0) return Math.max(lake, -isl * 4.5);
  return lake;
}

/** Signed distance to any water body (negative = water). */
export function overworldWaterDist(wx: number, wz: number): number {
  const oceanD = -islandCoastSignedDist(wx, wz); // negative when outside island (ocean)
  return Math.min(oceanD, riverSignedDist(wx, wz), mirrorLakeSignedDist(wx, wz));
}

interface RegionQuery {
  zoneIdx: number;
  snowEdgeDist: number;
  canyonEdgeDist: number;
  citadelEdgeDist: number;
}

function queryGeographicRegion(wx: number, wz: number): RegionQuery {
  const snowBorderX = -68 - wz * 0.22 + Math.sin(wz * 0.085) * 6.5 + Math.cos(wz * 0.17) * 2.4;
  const snowEdgeDist = wx - snowBorderX;
  const riverEastX = wz > 32 ? -24 + (wz - 32) * 0.25 : riverCenterX(wz);
  const canyonBorderX = 50 + wz * 0.26 + Math.sin(wz * 0.075 + 0.8) * 6.0 + Math.cos(wz * 0.15) * 2.2;
  const canyonEdgeDist = wx - canyonBorderX;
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

function buildZoneSeasons(layout: TransitWorldLayout): readonly SeasonKey[] {
  const anchors = [-0.84, -0.45, 0.12, 0.64, 0.94];
  return anchors.map((u) => getSeasonAtU(u, layout.baseMs, layout.startDay, layout.endDay).primary);
}

function queryCliffBand(wx: number, wz: number): { kind: "none" | "lip" | "face" | "shadow"; depth: number } {
  const northRidgeZ = -53.5 + Math.sin(wx * 0.045) * 4.2 + Math.cos(wx * 0.095 + 1.1) * 2.0;
  const dzN = wz - northRidgeZ;
  if (dzN >= -1.2 && dzN < 0) return { kind: "lip", depth: (dzN + 1.2) / 1.2 };
  if (dzN >= 0 && dzN < 4.6) return { kind: "face", depth: dzN / 4.6 };
  if (dzN >= 4.6 && dzN < 5.8) return { kind: "shadow", depth: (dzN - 4.6) / 1.2 };

  if (wx > 6 && wx < 58) {
    const endTaper = Math.min(1, Math.min(wx - 6, 58 - wx) / 7);
    const mesaTopZ = 59.5 - endTaper * 2.2 + Math.sin(wx * 0.11) * 1.4;
    const dzS = wz - mesaTopZ;
    if (dzS >= -1.0 && dzS < 0) return { kind: "lip", depth: (dzS + 1.0) / 1.0 };
    if (dzS >= 0 && dzS < 4.2) return { kind: "face", depth: dzS / 4.2 };
    if (dzS >= 4.2 && dzS < 5.2) return { kind: "shadow", depth: (dzS - 4.2) / 1.0 };
  }
  return { kind: "none", depth: 0 };
}

function isStartVillagePath(wx: number, wz: number): "none" | "edge" | "fill" {
  if (wx < -128 || wx > -98 || wz < 12 || wz > 46) return "none";
  const pathX = -121 + Math.max(0, 38 - wz) * 0.72 + Math.sin(wz * 0.2) * 2.2;
  const d = Math.abs(wx - pathX);
  if (d < 1.35) return "fill";
  if (d < 1.8) return "edge";
  return "none";
}

function sampleCitadelFortress(wx: number, wz: number, px: number, py: number, pal: OverworldPalette): number | null {
  const x0 = 109;
  const x1 = 131;
  const z0 = -43;
  const z1 = -16;
  if (wx >= x0 + 1.5 && wx <= x1 + 1.8 && wz >= z0 + 1.5 && wz <= z1 + 1.8 && (wx > x1 || wz > z1)) {
    return pal.castleShadow;
  }
  if (wx < x0 || wx > x1 || wz < z0 || wz > z1) return null;

  const dx = Math.min(wx - x0, x1 - wx);
  const dz = Math.min(wz - z0, z1 - wz);
  const wallT = 2.0;

  const isGateOpening = wx < x0 + wallT && wz > -33.5 && wz < -25.5;
  if (!isGateOpening && (dx < wallT || dz < wallT)) {
    if (dx < 0.35 || dz < 0.35) return pal.ink;
    return (((px >> 2) + (py >> 2)) & 1) === 0 ? pal.castleWallLight : pal.castleWallDark;
  }
  if (wz < z0 + wallT + 1.4 || (!isGateOpening && wx < x0 + wallT + 1.2)) {
    return pal.castleShadow;
  }
  const fx = px % 11;
  const fy = py % 11;
  if (fx === 0 || fy === 0) return pal.castleWallDark;
  return ((Math.floor(px / 11) + Math.floor(py / 11)) & 1) === 0 ? pal.castleFloorA : pal.castleFloorB;
}

/* ==================== PIXEL SAMPLERS ==================== */

function setAlpha(rgba: number, alpha: number): number {
  return (rgba & 0x00ffffff) | ((alpha & 0xff) << 24);
}

function sampleWaterPixel(
  waterDist: number,
  wx: number,
  wz: number,
  px: number,
  py: number,
  pal: OverworldPalette,
): number {
  const isRiver = riverSignedDist(wx, wz) < 0;
  const northRidgeZ = -53.5 + Math.sin(wx * 0.045) * 4.2 + Math.cos(wx * 0.095 + 1.1) * 2.0;
  if (isRiver && wz >= northRidgeZ - 0.8 && wz <= northRidgeZ + 5.6) {
    const col = wz > northRidgeZ + 4.4 ? pal.waterfallWhite : pal.waterShallow;
    return setAlpha((px & 3) === 1 || ((px + py) & 5) === 0 ? pal.waterfallWhite : col, ALPHA_WATERFALL);
  }

  const waterAlpha = isRiver ? ALPHA_RIVER : ALPHA_OCEAN;
  if (waterDist > -0.38) return pal.ink;
  if (waterDist > -1.1) return setAlpha(pal.waterFoam, waterAlpha);
  if (waterDist > -3.8) return setAlpha(pal.waterShallow, waterAlpha);
  if (waterDist > -9.0) return setAlpha(pal.waterMid, waterAlpha);
  if (waterDist > -20.0) return setAlpha(pal.waterDeep, waterAlpha);
  return setAlpha(pal.waterAbyss, waterAlpha);
}

function sampleCliffFacePixel(bp: BiomePalette, depth: number, px: number, pal: OverworldPalette): number {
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

function sampleSpringAccent(
  bp: BiomePalette,
  lx: number,
  ly: number,
  ox: number,
  oy: number,
  h: number,
): number | null {
  if (h % 3 === 0 && ly === oy && (lx === ox || lx === ox + 2)) return bp.detail;
  if (h % 3 === 0 && ly === oy + 1 && lx === ox + 1) return bp.detail;
  return h % 7 === 0 && lx === ox && ly === oy ? bp.flower : null;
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
  if (season === "spring") return sampleSpringAccent(bp, lx, ly, ox, oy, h);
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

  const gx = Math.floor(px / 16);
  const gy = Math.floor(py / 16);
  const h = hash2i(gx * 13 + 5, gy * 29 + 11);
  const accent = sampleMicroAccent(season, bp, px - gx * 16, py - gy * 16, 3 + (h % 8), 3 + ((h >>> 4) % 8), h);
  return accent ?? col;
}

function sampleBridgeHighwayPixel(d: number, s: number, pal: OverworldPalette): number {
  const minD = STAGE_Z.incubating - 2.3;
  const maxD = STAGE_Z.shipped + 2.6;
  if (d < minD || d > maxD) return pal.waterBridgeShadow;
  if (d < minD + 0.35 || d > maxD - 0.35) return pal.ink;
  if (d < minD + 0.72 || d > maxD - 0.72) return pal.railTop;

  // Stage-colored inlaid wood runner stripes across the grand timber bridge!
  for (const stage of TRUNK_DISPLAY_ORDER) {
    if (Math.abs(d - STAGE_Z[stage]) < 0.24) return pal.stageStripe[stage];
  }
  if ((s / 1.25) % 1 < 0.16) return pal.plankSeam;
  return (Math.floor(s / 1.25) & 1) === 0 ? pal.plankA : pal.plankB;
}

function sampleMilestoneTickPixel(
  proj: CourseProjection,
  layout: TransitWorldLayout,
  pal: OverworldPalette,
): number | null {
  let expressMarked = false;
  for (let i = 0; i < layout.stations.length; i++) {
    const st = layout.stations[i];
    const isExpressStart = !expressMarked && st.milestone.cadenceDays <= 16 && i > 0;
    if (isExpressStart) expressMarked = true;
    const tol = isExpressStart ? 0.0024 : 0.0014;
    if (Math.abs(proj.u - st.u) >= tol) continue;
    const dashStep = Math.floor((proj.d + 30) / (isExpressStart ? 1.0 : 1.5));
    const dashOn = isExpressStart ? dashStep % 3 !== 2 : (dashStep & 1) === 0;
    if (dashOn) return isExpressStart ? pal.expressTick : pal.milestoneTick;
  }
  return null;
}

const LANE_DIVIDERS = [-12.1, -6.3, -0.5, 5.3, 11.7] as const;

function sampleHighwayMarkings(d: number, s: number, pal: OverworldPalette): number | null {
  for (const stage of TRUNK_DISPLAY_ORDER) {
    if (Math.abs(d - STAGE_Z[stage]) >= 0.24) continue;
    if (stage === "origin_trial" && Math.floor(s / 2.2) % 2 === 1) break;
    if (stage === "incubating" && Math.floor(s / 3.0) % 3 === 2) break;
    return pal.stageStripe[stage];
  }
  for (const divD of LANE_DIVIDERS) {
    if (Math.abs(d - divD) < 0.16 && Math.floor(s / 2.4) % 2 === 0) {
      return pal.laneDivider;
    }
  }
  return null;
}

/**
 * Unified High-Contrast Dark SNES Grand Prix Highway SDF:
 *  - Red-and-cream Mario Kart outer kerbs framing ONE sleek charcoal-slate race circuit
 *  - Bright stage-colored racing lane guide stripes (Origin Trial dashed!) so colorful cars & trails POP 10x!
 *  - Distinct emerald victory lane for Shipped + timber grand bridge over the river!
 */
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
  const minD = STAGE_Z.incubating - 2.3;
  const maxD = STAGE_Z.shipped + 2.6;

  if (riverSignedDist(wx, wz) < 1.25) {
    return d >= minD && d <= maxD + 1.1 ? sampleBridgeHighwayPixel(d, s, pal) : null;
  }
  if (d > maxD && d <= maxD + 0.9) return pal.highwayVergeShadow;
  if (Math.abs(d - (DINO_RAIL_OFFSET + 0.45)) < 0.14 && Math.floor(s / 1.9) % 2 === 0) return pal.dinoDash;
  if (d < minD || d > maxD) return null;

  if (d < minD + 0.3 || d > maxD - 0.3) return pal.ink;
  if (d < minD + 0.92 || d > maxD - 0.92) {
    return (Math.floor(s / 2.8) & 1) === 0 ? pal.kerbRed : pal.kerbCream;
  }

  const tick = sampleMilestoneTickPixel(proj, layout, pal);
  if (tick !== null) return tick;
  const mark = sampleHighwayMarkings(d, s, pal);
  if (mark !== null) return mark;

  // 6. Distinct emerald victory lane for Shipped; subtle alternating slate tones for the 5 upper tracks
  if (d > 11.7) return pal.highwayShippedLane;
  const laneBand = Math.floor((d + 18) / 5.8) & 1;
  return laneBand === 0 ? pal.highwayAsphalt : pal.highwayAsphaltAlt;
}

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
  const proj = projectOntoCourse(lut, wx, wz);
  if (proj) {
    const roadCol = sampleCleanRoadPixel(proj, wx, wz, layout, pal);
    if (roadCol !== null) return roadCol;
  }

  const waterD = overworldWaterDist(wx, wz);
  if (waterD < 0) return sampleWaterPixel(waterD, wx, wz, px, py, pal);

  if (waterD < 1.65) {
    return waterD > 1.3 ? pal.shoreRim : pal.shoreSand;
  }

  const citadelCol = sampleCitadelFortress(wx, wz, px, py, pal);
  if (citadelCol !== null) return citadelCol;

  const reg = queryGeographicRegion(wx, wz);
  const season = zoneSeasons[reg.zoneIdx] ?? "spring";

  const cliff = queryCliffBand(wx, wz);
  if (cliff.kind === "lip") return pal.biomes[season].cliffLip;
  if (cliff.kind === "face") return sampleCliffFacePixel(pal.biomes[season], cliff.depth, px, pal);
  if (cliff.kind === "shadow") return pal.biomes[season].rim;

  const borderCol = sampleSculptedBoundary(reg, wz, px, pal);
  if (borderCol !== null) return borderCol;

  const villagePath = isStartVillagePath(wx, wz);
  if (villagePath === "fill") return pal.dirtPath;
  if (villagePath === "edge") return pal.dirtPathEdge;

  return sampleOrganicBiomeGround(season, wx, wz, px, py, pal);
}

/** Generates the full-bleed 1520x860 16-bit SNES seasonal island overworld texture with alpha water masks. */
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
    ctx.putImageData(imgData, 0, 0);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.LinearMipmapNearestFilter;
  tex.anisotropy = Math.min(4, maxAnisotropy);
  tex.colorSpace = THREE.SRGBColorSpace;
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

/** Places clustered 3-5 canopy forest groves, cacti, Start Village cottages, and NE Castle bastions safely on land. */
export function buildOverworldProps(layout: TransitWorldLayout): OverworldPropSpec[] {
  const props: OverworldPropSpec[] = [];
  const zoneSeasons = buildZoneSeasons(layout);

  // 1. Hand-placed iconic overworld landmarks
  props.push({ x: -124, z: 36, kind: 4, scale: 6.4 });
  props.push({ x: -111, z: 46, kind: 4, scale: 5.6 });
  props.push({ x: -55, z: 37, kind: 1, scale: 5.2 });
  props.push({ x: 110.5, z: -41.5, kind: 5, scale: 7.2 });
  props.push({ x: 129.5, z: -41.5, kind: 5, scale: 7.2 });
  props.push({ x: 120.0, z: -38.0, kind: 5, scale: 8.6 });
  props.push({ x: 129.5, z: -18.5, kind: 5, scale: 6.6 });

  // 2. Clustered forest groves (tighter natural Hyrule tree clusters instead of lonely scattered icons!)
  const candidates: readonly [number, number][] = [
    // NW Frostpine cluster + snowline treeline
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
    // Spring Hyrule Meadow oak groves
    [-64, -50],
    [-58, -47],
    [-48, -51],
    [-36, -50],
    [-30, -47],
    [-20, -47],
    [-28, 52],
    [-22, 55],
    [-13, 56],
    // Summer Desert Canyon cacti clusters
    [16, -35],
    [24, -41],
    [35, -45],
    [12, 61],
    [21, 64],
    [34, 62],
    [46, 59],
    [20, 53],
    [42, 53],
    // Autumn Amberwood Maple groves framing the escarpment & north highlands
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
    // Late Winter Frost pines flanking the NE Castle Citadel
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
    const jx = ((h & 0xff) / 255 - 0.5) * 2.2;
    const jz = (((h >>> 8) & 0xff) / 255 - 0.5) * 2.2;
    const wx = cx + jx;
    const wz = cz + jz;

    if (overworldWaterDist(wx, wz) < 3.0) continue;
    if (wx >= 107 && wx <= 133 && wz >= -45 && wz <= -14) continue;
    if (minDistToCourseCenter(wx, wz) < 23.0) continue;

    const reg = queryGeographicRegion(wx, wz);
    const season = zoneSeasons[reg.zoneIdx] ?? "spring";
    const kind = seasonTreeKind(season);
    const scale = 4.6 + (((h >>> 20) & 15) / 15) * 2.0;
    props.push({ x: wx, z: wz, kind, scale });
  }

  return props;
}
