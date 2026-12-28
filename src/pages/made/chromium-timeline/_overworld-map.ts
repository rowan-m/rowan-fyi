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
  type SeasonKey,
  type TransitWorldLayout,
} from "./_transit-layout";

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

const LUT_N = 300;
const LUT_U0 = -1.06;
const LUT_U1 = 1.18;
const LUT_DU = (LUT_U1 - LUT_U0) / LUT_N;

/** Normalized course parameter where the Castle Finish Plaza sits & Dino concludes the year. */
export const CASTLE_FINISH_U = 1.095;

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
  if (wx < -138 || wx > 154) return null;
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

function getOverworldPalette(isNight: boolean): OverworldPalette {
  if (isNight) {
    // Jewel-toned SNES Dark World with mid-slate roadbed so colored feature trails read vividly!
    return {
      ink: packRgba(0x0b101d),
      softInk: packRgba(0x161f33),
      waterAbyss: packRgba(0x0f1f38, ALPHA_OCEAN),
      waterDeep: packRgba(0x142b4a, ALPHA_OCEAN),
      waterMid: packRgba(0x1c3d63, ALPHA_OCEAN),
      waterShallow: packRgba(0x29597d, ALPHA_OCEAN),
      waterFoam: packRgba(0x7bc4de, ALPHA_OCEAN),
      waterBridgeShadow: packRgba(0x0b1829, ALPHA_RIVER),
      waterfallWhite: packRgba(0xb8ecfa, ALPHA_WATERFALL),
      shoreSand: packRgba(0x3a3752),
      shoreRim: packRgba(0x28263d),
      dirtPath: packRgba(0x4b4052),
      dirtPathEdge: packRgba(0x332b3b),
      highwayAsphalt: packRgba(0x354059),
      highwayAsphaltAlt: packRgba(0x2d374e),
      highwayShippedLane: packRgba(0x24423b),
      highwayVergeShadow: packRgba(0x0c101a),
      kerbRed: packRgba(0xd94848),
      kerbCream: packRgba(0xcbd5e1),
      laneDivider: packRgba(0x526182),
      checkDark: packRgba(0x141926),
      checkLight: packRgba(0xd8e0ee),
      plankA: packRgba(0x465270),
      plankB: packRgba(0x3b4661),
      plankSeam: packRgba(0x283147),
      railTop: packRgba(0x7c8bad),
      castleWallLight: packRgba(0x636f8c),
      castleWallDark: packRgba(0x3c455e),
      castleFloorA: packRgba(0x3a435c),
      castleFloorB: packRgba(0x30384f),
      castleShadow: packRgba(0x171c2b),
      milestoneTick: packRgba(0x5d6e91),
      expressTick: packRgba(0xf87171),
      padFill: packRgba(0x21573f),
      padHi: packRgba(0x307858),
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
    };
  }

  // Rich SNES Light World + bright neutral stone-tarmac circuit so colored feature trails pop with zero interference!
  return {
    ink: packRgba(0x1f283b),
    softInk: packRgba(0x384863),
    waterAbyss: packRgba(0x2a66ad, ALPHA_OCEAN),
    waterDeep: packRgba(0x3376bf, ALPHA_OCEAN),
    waterMid: packRgba(0x458fd6, ALPHA_OCEAN),
    waterShallow: packRgba(0x6eb6ea, ALPHA_OCEAN),
    waterFoam: packRgba(0xe6f7ff, ALPHA_OCEAN),
    waterBridgeShadow: packRgba(0x225185, ALPHA_RIVER),
    waterfallWhite: packRgba(0xf5fcff, ALPHA_WATERFALL),
    shoreSand: packRgba(0xe8d095),
    shoreRim: packRgba(0xbfa367),
    dirtPath: packRgba(0xd4b67c),
    dirtPathEdge: packRgba(0xa68752),
    highwayAsphalt: packRgba(0xd4dae2),
    highwayAsphaltAlt: packRgba(0xc8d0da),
    highwayShippedLane: packRgba(0xc2dbc9),
    highwayVergeShadow: packRgba(0x525c6e),
    kerbRed: packRgba(0xd93838),
    kerbCream: packRgba(0xf7f1e1),
    laneDivider: packRgba(0x9ca7b8),
    checkDark: packRgba(0x232b3a),
    checkLight: packRgba(0xf7f4eb),
    plankA: packRgba(0xd9ccb5),
    plankB: packRgba(0xcbbca3),
    plankSeam: packRgba(0x99876c),
    railTop: packRgba(0xf5efe0),
    castleWallLight: packRgba(0xd8e0eb),
    castleWallDark: packRgba(0x8e9cb0),
    castleFloorA: packRgba(0xc9d2df),
    castleFloorB: packRgba(0xbcc6d6),
    castleShadow: packRgba(0x8491a6),
    milestoneTick: packRgba(0x8f9cb0),
    expressTick: packRgba(0xd93838),
    padFill: packRgba(0x88ba98),
    padHi: packRgba(0xa9d4b7),
    padBorder: packRgba(0x1d6b3c),
    dinoDash: packRgba(0x66748a),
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
  const ang = Math.atan2(nz, nx);
  const cove =
    Math.sin(ang * 3 + 0.4) * 0.055 +
    Math.cos(ang * 5 - 1.1) * 0.032 +
    Math.sin(wx * 0.065) * 0.022 +
    Math.cos(wz * 0.08) * 0.02;
  // Carve out Eastern Sapphire Bay in the SE corner, while extending a solid rocky peninsula for the NE Castle Plaza!
  const seBay = Math.max(0, (wx - 78) * 0.0052 + (wz - 24) * 0.0085 - 0.16);
  const mainIsland = (r + cove + seBay - 1.0) * 78;
  // Castle headland guarantees the track-aligned Finish Plaza and all 5 castle turrets sit solidly on dry land!
  const castlePeninsula = (Math.hypot((wx - 122) / 30, (wz + 22) / 34) - 1.0) * 30;
  return Math.min(mainIsland, castlePeninsula);
}

function riverCenterX(wz: number): number {
  const cross = courseFrame(RIVER_CROSS_U);
  const dz = wz - cross.z;
  // Flow straight & perpendicular all the way through the bridge + cast shadow (dz in [-17, +19]),
  // then smoothly bend north to the cliff waterfall and gently south-southeast far east of the meadow pond!
  const perpSlope = cross.nx / cross.nz;
  let offsetX: number;
  if (dz < -17) {
    offsetX = -17 * perpSlope + (dz + 17) * -0.34;
  } else if (dz > 19) {
    offsetX = 19 * perpSlope + (dz - 19) * 0.14;
  } else {
    offsetX = dz * perpSlope;
  }
  let meander = 0;
  if (dz <= -17) meander = Math.sin((dz + 17) * 0.075) * 2.0;
  else if (dz >= 19) meander = Math.sin((dz - 19) * 0.075) * 2.0;
  return cross.x + offsetX + meander;
}

function riverSignedDist(wx: number, wz: number): number {
  if (wz < -76 || wz > 78) return 99;
  const rx = riverCenterX(wz);
  const northRidgeZ = -53.5 + Math.sin(rx * 0.045) * 4.2 + Math.cos(rx * 0.095 + 1.1) * 2.0;
  const dzPool = wz - (northRidgeZ + 6.4);
  // Natural widened plunge pool right at the foot of the northern cliff waterfall!
  const plungePool = Math.hypot((wx - rx) / 6.2, dzPool / 3.4) - 1;
  // Gentle widening estuary where the river meets the southern ocean
  const estuary = wz > 42 ? (wz - 42) * 0.1 : 0;
  const halfW = (wz < -24 ? 3.2 : 3.8) + estuary;
  return Math.min(Math.abs(wx - rx) - halfW, plungePool * 4.2);
}

/** Modest, natural rounded meadow pond tucked well west of the Great River (~26 units of grass separation). */
function mirrorLakeSignedDist(wx: number, wz: number): number {
  const dx = wx + 66;
  const dz = wz - 32;
  const ang = Math.atan2(dz, dx);
  const organic = 1 + Math.sin(ang * 3 + 0.9) * 0.12 + Math.cos(ang * 2 - 0.5) * 0.08;
  return (Math.hypot(dx / (9.8 * organic), dz / (5.8 * organic)) - 1) * 8.5;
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
  const snowBorderX = -78 - wz * 0.16 + Math.sin(wz * 0.085) * 5.2 + Math.cos(wz * 0.17) * 2.0;
  const snowEdgeDist = wx - snowBorderX;
  const riverEastX = riverCenterX(wz);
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

/* ==================== PIXEL SAMPLERS ==================== */

function setAlpha(rgba: number, alpha: number): number {
  return (rgba & 0x00ffffff) | ((alpha & 0xff) << 24);
}

function sampleWaterfallPixel(
  dzCliff: number,
  waterDist: number,
  px: number,
  py: number,
  pal: OverworldPalette,
): number {
  // Dark rocky cliff edges hugging the waterfall banks
  if (waterDist > -0.75) return pal.ink;
  // Foaming white lip where the upper river spills over the northern cliff
  if (dzCliff < 0.75) {
    return setAlpha((px & 3) !== 0 ? pal.waterfallWhite : pal.waterFoam, ALPHA_WATERFALL);
  }
  // Pure vertical falling waterfall columns (zero crosshatch lattice!)
  if (dzCliff <= 5.0) {
    const colMod = px & 3;
    if (colMod === 0) return setAlpha(pal.waterfallWhite, ALPHA_WATERFALL);
    if (colMod === 1) return setAlpha(pal.waterFoam, ALPHA_WATERFALL);
    if (colMod === 2) return setAlpha(pal.waterShallow, ALPHA_WATERFALL);
    return setAlpha(pal.waterMid, ALPHA_WATERFALL);
  }
  // Bubbling splash mist basin right at the foot of the falls
  const spray = ((px * 5 + py * 3) & 7) < 3 || dzCliff < 6.1;
  return setAlpha(spray ? pal.waterfallWhite : pal.waterShallow, ALPHA_WATERFALL);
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
  const dzCliff = wz - northRidgeZ;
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

const BRIDGE_HALF_U = 0.048;

function sampleBridgeParapetPixel(
  d: number,
  s: number,
  du: number,
  minD: number,
  maxD: number,
  pal: OverworldPalette,
): number | null {
  const edgeDist = Math.min(d - minD, maxD - d);
  // 4 chunky square stone corner bollards anchoring the bridge abutments cleanly onto both banks
  if (du > BRIDGE_HALF_U - 0.0085 && edgeDist < 1.9) {
    if (edgeDist < -0.1 || du > BRIDGE_HALF_U - 0.0018) return pal.ink;
    return edgeDist < 0.8 ? pal.railTop : pal.castleWallLight;
  }
  if (edgeDist < 0) return null;
  if (edgeDist < 0.35) return pal.ink;
  if (edgeDist < 1.45) {
    const post = Math.floor(s / 1.8) % 2 === 0;
    if (edgeDist < 0.9) return post ? pal.railTop : pal.castleWallLight;
    return post ? pal.castleWallLight : pal.castleWallDark;
  }
  return null;
}

/**
 * Clean perpendicular 16-bit SNES Stone Viaduct Bridge over the Great River:
 *  - Bright pale stone deck keeps feature trails crisp across the water crossing
 *  - Raised stone parapet walls with periodic balustrade posts and 4 corner bridgehead piers
 *  - Casts a clear water shadow directly south of the span so the bridge floats above the river
 */
function sampleBridgeHighwayPixel(
  proj: CourseProjection,
  wx: number,
  wz: number,
  pal: OverworldPalette,
): number | null {
  const d = proj.d;
  const s = proj.s;
  const minD = STAGE_Z.incubating - 2.3;
  const maxD = STAGE_Z.shipped + 2.6;
  const du = Math.abs(proj.u - RIVER_CROSS_U);

  // Cast dark water shadow immediately south of the stone viaduct deck onto the flowing river!
  if (d > maxD && d <= maxD + 3.0) {
    return riverSignedDist(wx, wz) < 0 ? pal.waterBridgeShadow : pal.highwayVergeShadow;
  }
  if (d < minD - 0.5 || d > maxD + 0.5) return null;

  const parapet = sampleBridgeParapetPixel(d, s, du, minD, maxD, pal);
  if (parapet !== null) return parapet;
  if (d < minD || d > maxD) return null;

  // Crisp bridgehead expansion seam where tarmac meets stone deck
  if (du > BRIDGE_HALF_U - 0.0024) return pal.castleWallDark;

  // Bright pale sandstone / limestone bridge deck with subtle masonry seams so trails stay super legible!
  const mark = sampleHighwayMarkings(d, s, pal);
  if (mark !== null) return mark;
  if (d > 11.7) return pal.highwayShippedLane;
  if ((s / 2.2) % 1 < 0.09) return pal.plankSeam;
  return (Math.floor(s / 2.2) & 1) === 0 ? pal.plankA : pal.plankB;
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

/** Neutral dashed lane dividers ONLY — zero colored centerlines competing with real feature trails! */
function sampleHighwayMarkings(d: number, s: number, pal: OverworldPalette): number | null {
  for (const divD of LANE_DIVIDERS) {
    if (Math.abs(d - divD) < 0.17 && Math.floor(s / 2.6) % 2 === 0) {
      return pal.laneDivider;
    }
  }
  return null;
}

/** Track-aligned stone Castle Finish Plaza meeting the eastern end of the circuit with zero gap! */
function sampleFinishPlazaPixel(proj: CourseProjection, px: number, py: number, pal: OverworldPalette): number | null {
  const minD = STAGE_Z.incubating - 3.0;
  const maxD = STAGE_Z.shipped + 3.2;
  if (proj.u < 1.02 || proj.u > 1.17 || proj.d < minD || proj.d > maxD) return null;

  // Crisp checkered finish strip right where the tarmac enters the Castle Plaza!
  if (proj.u < 1.045 && proj.d >= STAGE_Z.incubating - 1.8 && proj.d <= STAGE_Z.shipped + 2.0) {
    const cx = Math.floor((proj.u - 1.02) * 140);
    const cy = Math.floor((proj.d + 20) / 1.35);
    return ((cx + cy) & 1) === 0 ? pal.checkLight : pal.checkDark;
  }

  // Stone battlements framing the north, south, and back east walls (completely open on the west track entry!)
  const wallN = proj.d < minD + 1.8;
  const wallS = proj.d > maxD - 1.8;
  const wallE = proj.u > 1.148;
  if (wallN || wallS || wallE) {
    if (proj.d < minD + 0.35 || proj.d > maxD - 0.35 || proj.u > 1.166) return pal.ink;
    return (((px >> 2) + (py >> 2)) & 1) === 0 ? pal.castleWallLight : pal.castleWallDark;
  }

  // Subtle inner cast shadow along the north battlement
  if (proj.d < minD + 3.0) return pal.castleShadow;

  const tx = Math.floor(proj.s / 2.6);
  const ty = Math.floor((proj.d + 30) / 2.6);
  const seam = (proj.s / 2.6) % 1 < 0.08 || ((proj.d + 30) / 2.6) % 1 < 0.08;
  if (seam) return pal.castleWallDark;
  return ((tx + ty) & 1) === 0 ? pal.castleFloorA : pal.castleFloorB;
}

/**
 * Light-tarmac SNES Grand Prix Highway SDF:
 *  - Bright neutral stone tarmac so colored feature trails pop vividly
 *  - Subtle neutral dashed dividers only (no competing colored lines down tracks!)
 *  - Seamlessly joins the Stone Castle Finish Plaza at the eastern end
 */
function sampleCleanRoadPixel(
  proj: CourseProjection,
  wx: number,
  wz: number,
  px: number,
  py: number,
  layout: TransitWorldLayout,
  pal: OverworldPalette,
): number | null {
  const plaza = sampleFinishPlazaPixel(proj, px, py, pal);
  if (plaza !== null) return plaza;
  if (proj.u < -1.045 || proj.u > 1.03) return null;

  const d = proj.d;
  const s = proj.s;
  const minD = STAGE_Z.incubating - 2.3;
  const maxD = STAGE_Z.shipped + 2.6;

  if (Math.abs(proj.u - RIVER_CROSS_U) <= BRIDGE_HALF_U) {
    return sampleBridgeHighwayPixel(proj, wx, wz, pal);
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
    const roadCol = sampleCleanRoadPixel(proj, wx, wz, px, py, layout, pal);
    if (roadCol !== null) return roadCol;
  }

  const waterD = overworldWaterDist(wx, wz);
  if (waterD < 0) return sampleWaterPixel(waterD, wx, wz, px, py, pal);

  if (waterD < 1.65) {
    return waterD > 1.3 ? pal.shoreRim : pal.shoreSand;
  }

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

  // 1. Hand-placed iconic overworld landmarks (track-aligned Castle Gatehouse & Keep turrets — 100% on dry land!)
  props.push({ x: -124, z: 36, kind: 4, scale: 6.4 });
  props.push({ x: -111, z: 46, kind: 4, scale: 5.6 });

  const northGate = coursePoint(1.06, STAGE_Z.incubating - 2.4);
  const southGate = coursePoint(1.06, STAGE_Z.shipped + 2.6);
  const backNorth = coursePoint(1.155, STAGE_Z.incubating - 1.6);
  const backSouth = coursePoint(1.155, STAGE_Z.shipped + 1.8);
  const grandKeep = coursePoint(1.16, 0);
  props.push({ x: northGate.x, z: northGate.z, kind: 5, scale: 6.8 });
  props.push({ x: southGate.x, z: southGate.z, kind: 5, scale: 6.8 });
  props.push({ x: backNorth.x, z: backNorth.z, kind: 5, scale: 6.6 });
  props.push({ x: backSouth.x, z: backSouth.z, kind: 5, scale: 6.6 });
  props.push({ x: grandKeep.x, z: grandKeep.z, kind: 5, scale: 8.8 });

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
    if (wx >= 104 && wz <= -4 && wz >= -52) continue;
    if (minDistToCourseCenter(wx, wz) < 23.0) continue;

    const reg = queryGeographicRegion(wx, wz);
    const season = zoneSeasons[reg.zoneIdx] ?? "spring";
    const kind = seasonTreeKind(season);
    const scale = 4.6 + (((h >>> 20) & 15) / 15) * 2.0;
    props.push({ x: wx, z: wz, kind, scale });
  }

  return props;
}
