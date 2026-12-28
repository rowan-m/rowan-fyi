/**
 * Authentic 16-bit SNES / Mega Drive Overworld Map Generator (Zelda: A Link to the Past x Micro Machines).
 * Rasterizes directly onto a crisp pixel buffer (ImageData + NearestFilter, zero blurry vector strokes):
 *  - Calendar-driven seasonal biomes (Winter Snow -> Spring Meadow -> Summer Golden Desert -> Autumn Harvest -> Winter Frost)
 *  - 4x4 Bayer ordered dithering across biome borders & water contours
 *  - Mirror Lake, winding Overworld River with 16-bit Wooden Plank Bridges across all 6 lanes, Eastern Sea Bay, & NE Citadel Plaza
 *  - Pixel-stepped 6-lane winding tracks with 1-px dark outlines, alternating pixel kerbs, dithered roadbeds, & brick pads
 *  - Light World (Day) <-> Dark World (Night) palettes
 */

import * as THREE from "three";
import { STAGE_LINES } from "./_data";
import {
  DINO_RAIL_OFFSET,
  HALF_SPAN_X,
  RIVER_CROSS_U,
  STAGE_Z,
  TRUNK_DISPLAY_ORDER,
  courseFrame,
  coursePoint,
  getSeasonAtU,
  type SeasonKey,
  type TransitWorldLayout,
} from "./_transit-layout";
import type { StageKey } from "./_types";

export const MODE7_PLANE_W = 280;
export const MODE7_PLANE_D = 148;
export const MODE7_ORIGIN_X = -4;
export const MODE7_ORIGIN_Z = 2;

const TEX_W = 1344;
const TEX_H = 704;

// Classic 4x4 Bayer ordered dithering matrix (values 0..15)
const BAYER4: readonly (readonly number[])[] = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

function packRgba(hex: number, a = 255): number {
  const r = (hex >>> 16) & 0xff;
  const g = (hex >>> 8) & 0xff;
  const b = hex & 0xff;
  // Little-endian ABGR for Uint32Array view over ImageData
  return ((a & 0xff) << 24) | (b << 16) | (g << 8) | r;
}

function hash2i(x: number, y: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function worldToPx(wx: number): number {
  return Math.floor(((wx - (MODE7_ORIGIN_X - MODE7_PLANE_W * 0.5)) / MODE7_PLANE_W) * TEX_W);
}

function worldToPy(wz: number): number {
  return Math.floor(((wz - (MODE7_ORIGIN_Z - MODE7_PLANE_D * 0.5)) / MODE7_PLANE_D) * TEX_H);
}

function pxToWorldX(px: number): number {
  return MODE7_ORIGIN_X - MODE7_PLANE_W * 0.5 + ((px + 0.5) / TEX_W) * MODE7_PLANE_W;
}

function pyToWorldZ(py: number): number {
  return MODE7_ORIGIN_Z - MODE7_PLANE_D * 0.5 + ((py + 0.5) / TEX_H) * MODE7_PLANE_D;
}

interface BiomeColors {
  baseA: number;
  baseB: number;
  detail: number;
  accent: number;
  cliffTop: number;
  cliffFaceA: number;
  cliffFaceB: number;
}

interface OverworldPalette {
  ink: number;
  waterDeep: number;
  waterMid: number;
  waterShallow: number;
  waterFoam: number;
  shoreSand: number;
  plankA: number;
  plankB: number;
  plankSeam: number;
  railTop: number;
  cobbleA: number;
  cobbleB: number;
  curbLight: number;
  dashLight: number;
  milestoneTick: number;
  expressTick: number;
  padFillA: number;
  padFillB: number;
  padBorder: number;
  dinoDash: number;
  biomes: Record<SeasonKey, BiomeColors>;
  tarmacA: Record<StageKey, number>;
  tarmacB: Record<StageKey, number>;
  stageBorder: Record<StageKey, number>;
}

function getOverworldPalette(isNight: boolean): OverworldPalette {
  const stageBorder = {} as Record<StageKey, number>;
  for (const k of TRUNK_DISPLAY_ORDER) {
    stageBorder[k] = packRgba(isNight ? STAGE_LINES[k].hexNight : STAGE_LINES[k].hexDay);
  }

  if (isNight) {
    // Legend of Zelda "Dark World" twilight 16-bit palette!
    return {
      ink: packRgba(0x0b0e18),
      waterDeep: packRgba(0x162b42),
      waterMid: packRgba(0x1f3d58),
      waterShallow: packRgba(0x2a546d),
      waterFoam: packRgba(0x7fb8cc),
      shoreSand: packRgba(0x3a3545),
      plankA: packRgba(0x6b472b),
      plankB: packRgba(0x573822),
      plankSeam: packRgba(0x28180d),
      railTop: packRgba(0x9a6d43),
      cobbleA: packRgba(0x32374a),
      cobbleB: packRgba(0x272b3b),
      curbLight: packRgba(0x64748b),
      dashLight: packRgba(0x94a3b8),
      milestoneTick: packRgba(0x475569),
      expressTick: packRgba(0xf87171),
      padFillA: packRgba(0x173a29),
      padFillB: packRgba(0x1e4a35),
      padBorder: packRgba(0x34d399),
      dinoDash: packRgba(0x94a3b8),
      biomes: {
        winter: {
          baseA: packRgba(0x2a354d),
          baseB: packRgba(0x242e43),
          detail: packRgba(0x3b4d6e),
          accent: packRgba(0x6c88b0),
          cliffTop: packRgba(0x394866),
          cliffFaceA: packRgba(0x1b2233),
          cliffFaceB: packRgba(0x141926),
        },
        spring: {
          baseA: packRgba(0x223834),
          baseB: packRgba(0x1d302c),
          detail: packRgba(0x2d4c45),
          accent: packRgba(0x885c78),
          cliffTop: packRgba(0x2d4842),
          cliffFaceA: packRgba(0x1c252c),
          cliffFaceB: packRgba(0x141b22),
        },
        summer: {
          baseA: packRgba(0x3b303c),
          baseB: packRgba(0x322834),
          detail: packRgba(0x4f3f4c),
          accent: packRgba(0x6a5552),
          cliffTop: packRgba(0x4b3b47),
          cliffFaceA: packRgba(0x281f29),
          cliffFaceB: packRgba(0x1e1720),
        },
        autumn: {
          baseA: packRgba(0x3c2833),
          baseB: packRgba(0x32202a),
          detail: packRgba(0x52343d),
          accent: packRgba(0x8c4e38),
          cliffTop: packRgba(0x4d313b),
          cliffFaceA: packRgba(0x261922),
          cliffFaceB: packRgba(0x1b1219),
        },
      },
      tarmacA: {
        incubating: packRgba(0x252a38),
        prototype: packRgba(0x1e2e3f),
        origin_trial: packRgba(0x352b1d),
        shipping: packRgba(0x382027),
        approved: packRgba(0x1a3435),
        shipped: packRgba(0x193326),
      },
      tarmacB: {
        incubating: packRgba(0x202532),
        prototype: packRgba(0x192838),
        origin_trial: packRgba(0x2e2518),
        shipping: packRgba(0x301b21),
        approved: packRgba(0x162c2d),
        shipped: packRgba(0x142a1f),
      },
      stageBorder,
    };
  }

  // Classic SNES Zelda: A Link to the Past "Light World" 16-bit overworld palette!
  return {
    ink: packRgba(0x1d2536),
    waterDeep: packRgba(0x3b7ec2),
    waterMid: packRgba(0x4e96d8),
    waterShallow: packRgba(0x74b8ea),
    waterFoam: packRgba(0xe6f6ff),
    shoreSand: packRgba(0xe6d49e),
    plankA: packRgba(0xbf8448),
    plankB: packRgba(0xa66d37),
    plankSeam: packRgba(0x59361a),
    railTop: packRgba(0xe2b478),
    cobbleA: packRgba(0xcbd1dc),
    cobbleB: packRgba(0xb8c0ce),
    curbLight: packRgba(0xfaf8f2),
    dashLight: packRgba(0xf8fafc),
    milestoneTick: packRgba(0x64748b),
    expressTick: packRgba(0xc92a2a),
    padFillA: packRgba(0xc2efd1),
    padFillB: packRgba(0xa9e4be),
    padBorder: packRgba(0x166534),
    dinoDash: packRgba(0x475569),
    biomes: {
      winter: {
        baseA: packRgba(0xe4edf5),
        baseB: packRgba(0xd7e4ef),
        detail: packRgba(0xc2d4e4),
        accent: packRgba(0xf8fcff),
        cliffTop: packRgba(0xd0dfec),
        cliffFaceA: packRgba(0x8899ad),
        cliffFaceB: packRgba(0x6e7f94),
      },
      spring: {
        baseA: packRgba(0x8ec074),
        baseB: packRgba(0x7fb265),
        detail: packRgba(0x6fa156),
        accent: packRgba(0xf5b4cb), // soft sakura blossom flecks
        cliffTop: packRgba(0x74a65a),
        cliffFaceA: packRgba(0xb3946c),
        cliffFaceB: packRgba(0x967852),
      },
      summer: {
        baseA: packRgba(0xe7ce8d),
        baseB: packRgba(0xdcc07a),
        detail: packRgba(0xcba962),
        accent: packRgba(0xf2dfa8),
        cliffTop: packRgba(0xd2b068),
        cliffFaceA: packRgba(0xb88651),
        cliffFaceB: packRgba(0x9b6d3f),
      },
      autumn: {
        baseA: packRgba(0xd9a768),
        baseB: packRgba(0xcb9656),
        detail: packRgba(0xb87e42),
        accent: packRgba(0xc95238), // crimson autumn leaf flecks
        cliffTop: packRgba(0xc28a4c),
        cliffFaceA: packRgba(0x9e714c),
        cliffFaceB: packRgba(0x825a3b),
      },
    },
    tarmacA: {
      incubating: packRgba(0xe2e8f0),
      prototype: packRgba(0xd6ecfc),
      origin_trial: packRgba(0xfbeccb),
      shipping: packRgba(0xf9dbda),
      approved: packRgba(0xcdf0ea),
      shipped: packRgba(0xd0efda),
    },
    tarmacB: {
      incubating: packRgba(0xd8e0ea),
      prototype: packRgba(0xc8e3f8),
      origin_trial: packRgba(0xf4e1b8),
      shipping: packRgba(0xf3cecc),
      approved: packRgba(0xbce6df),
      shipped: packRgba(0xc1e6ce),
    },
    stageBorder,
  };
}

/**
 * Signed distance to the winding Overworld River (negative = inside water).
 * Flows from northern highland spring (x=+12, z=-74) cleanly through the gap between M148 & M149
 * at u = RIVER_CROSS_U (-0.155, center ≈ (-16.1, -3.7)) and empties into Mirror Lake at (-52, +34)!
 */
function riverSignedDist(wx: number, wz: number): number {
  const cross = courseFrame(RIVER_CROSS_U);
  // Centerline x(z): passes through (cross.x, cross.z) with gentle natural meander
  const dz = wz - cross.z;
  const riverX = cross.x - dz * 0.48 + Math.sin(wz * 0.085) * 4.2;
  const halfW = wz < -18 ? 3.2 : 3.9;
  // River stops inside Mirror Lake around z > 32
  if (wz > 34) return 99;
  return Math.abs(wx - riverX) - halfW;
}

/** Signed distance to Mirror Lake in the southern pocket beneath the NW curve (negative = water). */
function mirrorLakeSignedDist(wx: number, wz: number): number {
  // Organic 2-lobe Zelda Lake Hylia shape at (-54, +36) with a tiny shrine island at (-55, +37)
  const dx1 = (wx + 54) / 23;
  const dz1 = (wz - 37) / 14;
  const d1 = (Math.hypot(dx1, dz1) - 1) * 16;

  const dx2 = (wx + 37) / 15;
  const dz2 = (wz - 45) / 11;
  const d2 = (Math.hypot(dx2, dz2) - 1) * 12;

  const lake = Math.min(d1, d2) + Math.sin(wx * 0.25 + wz * 0.18) * 1.4;
  // Tiny emerald shrine island in center of lake!
  const isl = Math.hypot((wx + 55) / 5.4, (wz - 37) / 3.8) - 1;
  if (isl < 0) return Math.max(lake, -isl * 4.5);
  return lake;
}

/** Signed distance to the Eastern Sea Bay tucked into the SE corner below M153..M159 (negative = water). */
function easternBaySignedDist(wx: number, wz: number): number {
  // Diagonal coastline running smoothly parallel to the NE climb of M153..M159
  const coastLine = (wx - 92) * 0.58 + (wz - 34) * 0.82;
  const wave = Math.sin(wx * 0.14) * 2.6 + Math.cos(wz * 0.16) * 2.2;
  return -(coastLine + wave - 14);
}

/** Signed distance to any overworld water body (negative = water). */
export function overworldWaterDist(wx: number, wz: number): number {
  return Math.min(riverSignedDist(wx, wz), mirrorLakeSignedDist(wx, wz), easternBaySignedDist(wx, wz));
}

/** True when pixel sits inside the stone Year-End Citadel Courtyard perched past M159 in the NE corner. */
function isCitadelPlaza(wx: number, wz: number): boolean {
  return wx >= 111 && wx <= 130 && wz >= -42 && wz <= -17;
}

/** True when pixel sits on a stepped Zelda highland cliff ledge near the north or south edge. */
function getCliffZone(wx: number, wz: number): "none" | "top" | "face" {
  // Northern stepped cliff wall behind the course (varies organically along X)
  const northCliffZ = -51 + Math.sin(wx * 0.055) * 4.2 + Math.cos(wx * 0.11) * 1.8;
  if (wz < northCliffZ - 4.2) return "top";
  if (wz < northCliffZ) return "face";

  // Small stepped desert mesa outcrop in the south-central valley (under summer desert)
  if (wx > 8 && wx < 54) {
    const mesaZ = 60 + Math.sin(wx * 0.12) * 2.2;
    if (wz > mesaZ + 3.2) return "top";
    if (wz > mesaZ) return "face";
  }
  return "none";
}

function sampleWaterColor(waterDist: number, px: number, py: number, pal: OverworldPalette): number {
  const bayer = BAYER4[py & 3][px & 3];
  // 1-px dark pixel bank edge right at shore
  if (waterDist > -0.65) return pal.ink;
  // Crisp white pixel shore foam band
  if (waterDist > -1.75) {
    return (px + py) % 3 === 0 || bayer < 9 ? pal.waterFoam : pal.waterShallow;
  }
  // Shallow turquoise -> mid -> deep with Bayer 4x4 ordered dithering
  if (waterDist > -4.6) {
    const t = (-waterDist - 1.75) / 2.85;
    return t * 16 > bayer ? pal.waterMid : pal.waterShallow;
  }
  if (waterDist > -9.5) {
    const t = (-waterDist - 4.6) / 4.9;
    const base = t * 16 > bayer ? pal.waterDeep : pal.waterMid;
    // Classic 16-bit staggered horizontal 3-pixel wave sparkles!
    const tileX = (px + ((py >> 3) & 1) * 6) & 15;
    const tileY = py & 11;
    if (tileY === 4 && (tileX === 3 || tileX === 4 || tileX === 5)) return pal.waterFoam;
    return base;
  }
  const tileX = (px + ((py >> 3) & 1) * 7) & 15;
  const tileY = py & 15;
  if (tileY === 6 && (tileX === 2 || tileX === 3 || tileX === 4)) return pal.waterShallow;
  return pal.waterDeep;
}

function sampleSeasonTileDetail(
  season: SeasonKey,
  bc: BiomeColors,
  tx: number,
  ty: number,
  cellH: number,
): number | null {
  if (season === "spring") {
    if (cellH % 5 === 0 && ty === 4 && (tx === 2 || tx === 4)) return bc.detail;
    return cellH % 13 === 0 && tx === 3 && ty === 3 ? bc.accent : null;
  }
  if (season === "summer") {
    if (cellH % 4 === 0 && ty === 3 && tx >= 2 && tx <= 5) return bc.detail;
    return cellH % 11 === 0 && tx === 5 && ty === 6 ? bc.accent : null;
  }
  if (season === "autumn") {
    if (cellH % 5 === 0 && ty === 5 && (tx === 1 || tx === 2)) return bc.detail;
    return cellH % 9 === 0 && (tx === 4 || tx === 5) && ty === 2 ? bc.accent : null;
  }
  if (cellH % 5 === 0 && ty === 4 && tx >= 1 && tx <= 4) return bc.detail;
  return cellH % 10 === 0 && tx === 6 && ty === 2 ? bc.accent : null;
}

function sampleBiomePixel(
  season: SeasonKey,
  px: number,
  py: number,
  pal: OverworldPalette,
  cliff: "none" | "top" | "face",
): number {
  const bc = pal.biomes[season];
  if (cliff === "face") {
    if (py % 6 === 0) return pal.ink;
    return ((px >> 2) + (py >> 2)) % 2 === 0 ? bc.cliffFaceA : bc.cliffFaceB;
  }
  const detail = sampleSeasonTileDetail(season, bc, px & 7, py & 7, hash2i(px >> 3, py >> 3));
  if (detail !== null) return detail;
  if (cliff === "top") return bc.cliffTop;
  return (((px >> 3) + (py >> 3)) & 1) === 0 ? bc.baseA : bc.baseB;
}

function sampleTerrainPixel(
  wx: number,
  wz: number,
  px: number,
  py: number,
  bayer: number,
  colPrimary: readonly SeasonKey[],
  colSecondary: readonly SeasonKey[],
  colMix: Float32Array,
  pal: OverworldPalette,
): number {
  const waterD = overworldWaterDist(wx, wz);
  if (waterD < 0) return sampleWaterColor(waterD, px, py, pal);

  if (waterD < 2.2) {
    if (waterD < 1.15 || (1 - (waterD - 1.15) / 1.05) * 16 > bayer) return pal.shoreSand;
  }

  if (isCitadelPlaza(wx, wz)) {
    const border = wx < 112 || wx > 129 || wz < -41 || wz > -18;
    if (border) return pal.ink;
    return (((px >> 2) + (py >> 2)) & 1) === 0 ? pal.cobbleA : pal.cobbleB;
  }

  const wavePx = Math.max(0, Math.min(TEX_W - 1, px + Math.round(Math.sin(wz * 0.09) * 18)));
  const season = colMix[wavePx] * 16 > bayer ? colSecondary[wavePx] : colPrimary[wavePx];
  return sampleBiomePixel(season, px, py, pal, getCliffZone(wx, wz));
}

function paintOverworldTerrain(buf: Uint32Array, layout: TransitWorldLayout, pal: OverworldPalette): void {
  const colPrimary = new Array<SeasonKey>(TEX_W);
  const colSecondary = new Array<SeasonKey>(TEX_W);
  const colMix = new Float32Array(TEX_W);

  for (let px = 0; px < TEX_W; px++) {
    const uClamped = Math.max(-1, Math.min(1, pxToWorldX(px) / HALF_SPAN_X));
    const sb = getSeasonAtU(uClamped, layout.baseMs, layout.startDay, layout.endDay);
    colPrimary[px] = sb.primary;
    colSecondary[px] = sb.secondary;
    colMix[px] = sb.mix;
  }

  for (let py = 0; py < TEX_H; py++) {
    const wz = pyToWorldZ(py);
    const rowOff = py * TEX_W;
    const bayerRow = BAYER4[py & 3];
    for (let px = 0; px < TEX_W; px++) {
      buf[rowOff + px] = sampleTerrainPixel(
        pxToWorldX(px),
        wz,
        px,
        py,
        bayerRow[px & 3],
        colPrimary,
        colSecondary,
        colMix,
        pal,
      );
    }
  }
}

function setPixelSafe(buf: Uint32Array, px: number, py: number, col: number): void {
  if (px >= 0 && px < TEX_W && py >= 0 && py < TEX_H) {
    buf[py * TEX_W + px] = col;
  }
}

function resolveBridgePixel(
  absStep: number,
  halfPx: number,
  plankIdx: number,
  isPlankSeam: boolean,
  pal: OverworldPalette,
): number {
  if (absStep >= halfPx + 1) return pal.ink;
  if (absStep === halfPx) return pal.railTop;
  if (isPlankSeam) return pal.plankSeam;
  return (plankIdx & 1) === 0 ? pal.plankA : pal.plankB;
}

function resolveRoadPixel(
  absStep: number,
  halfPx: number,
  kerbParity: number,
  dashOn: boolean,
  px: number,
  py: number,
  stage: StageKey,
  pal: OverworldPalette,
): number {
  if (absStep >= halfPx + 1) return pal.ink;
  const kerbCol = pal.stageBorder[stage];
  if (absStep === halfPx) return kerbParity === 0 ? kerbCol : pal.curbLight;
  if (absStep === 0 && dashOn) {
    return stage === "origin_trial" || stage === "approved" ? kerbCol : pal.dashLight;
  }
  return ((px ^ py) & 1) === 0 ? pal.tarmacA[stage] : pal.tarmacB[stage];
}

function paintSingleRoadLane(buf: Uint32Array, stage: StageKey, pal: OverworldPalette): void {
  const uStart = -1.045;
  const uEnd = 1.045;
  const samples = 2100;
  const pxPerUnit = TEX_H / MODE7_PLANE_D;
  const laneCenterOff = STAGE_Z[stage];
  const halfPx = Math.ceil((stage === "shipped" ? 2.15 : 1.48) * pxPerUnit);

  let arcDist = 0;
  let prevPt = coursePoint(uStart, laneCenterOff);

  for (let i = 0; i <= samples; i++) {
    const u = uStart + ((uEnd - uStart) * i) / samples;
    const pt = coursePoint(u, laneCenterOff);
    arcDist += Math.hypot(pt.x - prevPt.x, pt.z - prevPt.z);
    prevPt = pt;

    const onBridge = riverSignedDist(pt.x, pt.z) < 1.3;
    const kerbParity = Math.floor(arcDist / 2.2) & 1;
    const dashOn = Math.floor(arcDist / 1.9) % 3 === 0;
    const plankIdx = Math.floor(arcDist / 1.05);
    const isPlankSeam = (arcDist / 1.05) % 1 < 0.22;

    for (let step = -halfPx - 1; step <= halfPx + 1; step++) {
      const offWorld = step / pxPerUnit;
      const px = worldToPx(pt.x + pt.frame.nx * offWorld);
      const py = worldToPy(pt.z + pt.frame.nz * offWorld);
      const absStep = Math.abs(step);
      const col = onBridge
        ? resolveBridgePixel(absStep, halfPx, plankIdx, isPlankSeam, pal)
        : resolveRoadPixel(absStep, halfPx, kerbParity, dashOn, px, py, stage, pal);
      setPixelSafe(buf, px, py, col);
    }
  }
}

/** Rasterizes all 6 winding pixel-art SNES/Mega Drive tracks + wooden plank river bridges onto the pixel buffer! */
function paintPixelArtRoads(buf: Uint32Array, pal: OverworldPalette): void {
  for (const stage of TRUNK_DISPLAY_ORDER) {
    paintSingleRoadLane(buf, stage, pal);
  }

  const uStart = -1.045;
  const uEnd = 1.045;
  let dinoArc = 0;
  let prevD = coursePoint(uStart, DINO_RAIL_OFFSET + 0.6);
  for (let i = 0; i <= 1400; i++) {
    const u = uStart + ((uEnd - uStart) * i) / 1400;
    const pt = coursePoint(u, DINO_RAIL_OFFSET + 0.6);
    dinoArc += Math.hypot(pt.x - prevD.x, pt.z - prevD.z);
    prevD = pt;
    if (Math.floor(dinoArc / 1.7) % 2 === 0) {
      const px = worldToPx(pt.x);
      const py = worldToPy(pt.z);
      setPixelSafe(buf, px, py, pal.dinoDash);
      setPixelSafe(buf, px, py + 1, pal.dinoDash);
    }
  }
}

function paintMilestonePad(buf: Uint32Array, st: TransitWorldLayout["stations"][number], pal: OverworldPalette): void {
  const pxPerUnit = TEX_H / MODE7_PLANE_D;
  const halfT = Math.ceil(1.85 * pxPerUnit);
  const halfN = Math.ceil(1.75 * pxPerUnit);
  for (let it = -halfT; it <= halfT; it++) {
    for (let jn = -halfN; jn <= halfN; jn++) {
      const wt = it / pxPerUnit;
      const wn = jn / pxPerUnit;
      const px = worldToPx(st.x + st.tx * wt + st.nx * wn);
      const py = worldToPy(st.z + st.tz * wt + st.nz * wn);
      const isEdge = Math.abs(it) === halfT || Math.abs(jn) === halfN;
      const isRim = Math.abs(it) === halfT - 1 || Math.abs(jn) === halfN - 1 || it === 0 || jn === 0;
      let col: number;
      if (isEdge) col = pal.ink;
      else if (isRim) col = pal.padBorder;
      else col = ((px ^ py) & 1) === 0 ? pal.padFillA : pal.padFillB;
      setPixelSafe(buf, px, py, col);
    }
  }
}

/** Paints crisp perpendicular 16-bit milestone crossing ticks & rotated 2x2 brick landing pads along the curve! */
function paintPixelMilestones(buf: Uint32Array, layout: TransitWorldLayout, pal: OverworldPalette): void {
  let expressMarked = false;

  for (let i = 0; i < layout.stations.length; i++) {
    const st = layout.stations[i];
    const isExpressStart = !expressMarked && st.milestone.cadenceDays <= 16 && i > 0;
    if (isExpressStart) expressMarked = true;

    const fr = courseFrame(st.u);
    const tickCol = isExpressStart ? pal.expressTick : pal.milestoneTick;
    for (let off = STAGE_Z.incubating - 2.6; off <= DINO_RAIL_OFFSET + 1.1; off += 0.28) {
      const dashStep = Math.floor((off + 30) / (isExpressStart ? 0.9 : 1.4));
      if (!isExpressStart && (dashStep & 1) === 1) continue;
      if (isExpressStart && dashStep % 3 === 2) continue;
      const px = worldToPx(fr.x + fr.nx * off);
      const py = worldToPy(fr.z + fr.nz * off);
      setPixelSafe(buf, px, py, tickCol);
      if (isExpressStart) setPixelSafe(buf, px + 1, py, tickCol);
    }
    paintMilestonePad(buf, st, pal);
  }
}

function paintPixelSailboat(buf: Uint32Array, cx: number, cy: number, pal: OverworldPalette, isNight: boolean): void {
  const hull = packRgba(isNight ? 0x7a4c2d : 0xa66335);
  const sail = packRgba(isNight ? 0xcbd5e1 : 0xfffdf5);
  const flag = packRgba(0xdc2626);
  // Mast + tiny flag
  for (let dy = -9; dy <= 0; dy++) setPixelSafe(buf, cx, cy + dy, pal.ink);
  for (let dx = 1; dx <= 3; dx++) setPixelSafe(buf, cx + dx, cy - 9, flag);
  // Triangular pixel sail
  for (let row = 0; row < 7; row++) {
    for (let dx = 1; dx <= row + 1; dx++) {
      setPixelSafe(buf, cx + dx, cy - 8 + row, dx === row + 1 ? pal.ink : sail);
    }
  }
  // Wooden boat hull + white water wake
  for (let dx = -5; dx <= 6; dx++) setPixelSafe(buf, cx + dx, cy, hull);
  for (let dx = -4; dx <= 5; dx++) setPixelSafe(buf, cx + dx, cy + 1, pal.ink);
  for (let dx = -7; dx <= 7; dx += 2) setPixelSafe(buf, cx + dx, cy + 2, pal.waterFoam);
}

/** Generates a crisp 1344x704 16-bit SNES/Mega Drive seasonal overworld circuit texture (NearestFilter). */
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

    paintOverworldTerrain(buf, layout, pal);
    paintPixelArtRoads(buf, pal);
    paintPixelMilestones(buf, layout, pal);
    // Cute tiny 16-bit pixel sailboat gliding across the Eastern Sea Bay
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

/** Computes minimum distance from (wx, wz) to the course centerline across sampled u in [-1.05, 1.05]. */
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

/** Places seasonal trees, desert cacti, start village cottages, and NE citadel turrets safely outside the road corridor. */
export function buildOverworldProps(layout: TransitWorldLayout): OverworldPropSpec[] {
  const props: OverworldPropSpec[] = [];

  // 1. Hand-placed iconic overworld landmarks (strictly outside track & label zones!)
  // Start Village cottages near SW meadow entrance
  props.push({ x: -124, z: 36, kind: 4, scale: 6.4 });
  props.push({ x: -112, z: 46, kind: 4, scale: 5.6 });
  // Tiny shrine tree on Mirror Lake's central emerald island!
  props.push({ x: -55, z: 37, kind: 1, scale: 5.0 });
  // Stone Castle Turrets flanking the Year-End Citadel Courtyard in the NE corner!
  props.push({ x: 114, z: -39, kind: 5, scale: 7.4 });
  props.push({ x: 127, z: -39, kind: 5, scale: 7.4 });
  props.push({ x: 120.5, z: -35, kind: 5, scale: 8.6 });

  // 2. Deterministic seasonal groves & desert cacti scattered cleanly outside the track + water
  const candidates: readonly [number, number][] = [
    // NW & West woods
    [-132, -38],
    [-124, -46],
    [-114, -42],
    [-102, -48],
    [-132, -16],
    [-126, 20],
    [-130, 48],
    [-118, 56],
    [-98, 52],
    [-86, 48],
    // North highland crest woods
    [-88, -50],
    [-72, -52],
    [-54, -54],
    [-36, -52],
    [-18, -50],
    [-4, -44],
    [16, -42],
    [32, -38],
    [44, -46],
    [58, -42],
    [74, -48],
    [92, -52],
    // Mid-map pocket north of the southern valley bend (kept cleanly north of M151..M154 label tiers!)
    [16, -24],
    [28, -32],
    [40, -34],
    [22, -38],
    [36, -42],
    [52, -36],
    // Around Mirror Lake & River banks
    [-78, 22],
    [-68, 12],
    [-26, 48],
    [-14, 54],
    [-2, 58],
    // Southern Dino Desert Valley (cacti & desert shrubs!)
    [12, 62],
    [24, 64],
    [36, 62],
    [48, 60],
    [60, 56],
    [70, 52],
    [28, 54],
    [44, 52],
    // Eastern Coastal Ridge & Citadel Woods
    [104, -50],
    [128, -50],
    [130, -24],
    [124, -10],
    [118, 4],
    [106, 14],
  ];

  for (let i = 0; i < candidates.length; i++) {
    const [cx, cz] = candidates[i];
    const h = hash2i(i * 19 + 7, Math.round(cx + cz));
    const jx = ((h & 0xff) / 255 - 0.5) * 3.2;
    const jz = (((h >>> 8) & 0xff) / 255 - 0.5) * 3.2;
    const wx = cx + jx;
    const wz = cz + jz;

    if (overworldWaterDist(wx, wz) < 2.2) continue;
    if (isCitadelPlaza(wx, wz)) continue;
    // Stay well clear of all 6 lanes (max 15.2), Dino rail (18.2), and back milestone labels (-21)
    if (minDistToCourseCenter(wx, wz) < 23.5) continue;

    const uApprox = Math.max(-1, Math.min(1, wx / HALF_SPAN_X));
    const sb = getSeasonAtU(uApprox, layout.baseMs, layout.startDay, layout.endDay);
    const chosenSeason = ((h >>> 16) & 15) < sb.mix * 16 ? sb.secondary : sb.primary;
    const kind = seasonTreeKind(chosenSeason);
    const scale = 4.4 + (((h >>> 20) & 15) / 15) * 1.9;
    props.push({ x: wx, z: wz, kind, scale });
  }

  return props;
}
