/**
 * Procedural 16-bit SNES pixel-art sprite atlases, Mode 7 ground tilemap,
 * banded horizon sky, and zero-dependency WebAudio retro SFX for Chromium Transit.
 * All textures use NearestFilter for razor-sharp pixel-art edges without blur.
 */

import * as THREE from "three";
import { STAGE_LINES } from "./_data";
import { DINO_RAIL_Z, HALF_SPAN_X, STAGE_Z, TRUNK_DISPLAY_ORDER, type TransitWorldLayout } from "./_transit-layout";
import type { StageKey } from "./_types";

export const MODE7_PLANE_W = 220;
export const MODE7_PLANE_D = 110;
export const MODE7_ORIGIN_X = -10;
export const MODE7_ORIGIN_Z = 2;

/* ==================== TRUE-PROPORTION CHROME DINO (20x24 UPRIGHT SILHOUETTE) ==================== */

function grid(art: string): readonly string[] {
  return art.trim().split("\n");
}

const DINO_UPPER = grid(`
.........#########..
........###########.
........##W########.
........###########.
........###########.
........#####.......
........#########...
.......######.......
......#######.......
#....#########......
#...###########.##..
##..###########..#..
###.###########.....
.#############......
..###########.......
...#########........
....#######.........
`);

const DINO_UPPER_BONK = grid(`
.........#########..
........#WWW#######.
........#W#W#######.
........#WWW#######.
........###########.
........#####.......
........#########...
.......######.......
......#######.......
#....#########......
#...###########.##..
##..###########..#..
###.###########.....
.#############......
..###########.......
...#########........
....#######.........
`);

const DINO_LEGS_IDLE = grid(`
....###..##.........
....##...##.........
....##...##.........
....##...##.........
....###..###........
`);

const DINO_LEGS_RUN_A = grid(`
....###..##.........
....##...###........
....##..............
....##..............
....###.............
`);

const DINO_LEGS_RUN_B = grid(`
....###..##.........
....###..##.........
.........##.........
.........##.........
.........###........
`);

const DINO_LEGS_JUMP = grid(`
....###..##.........
...###..###.........
...##...##..........
....................
....................
`);

const DINO_DUCK = grid(`
....................
....................
....................
....................
....................
....................
....................
....................
....................
..........##########
#........##W########
##..################
####################
.#############......
..###########.......
...#########........
....#######.........
....###..##.........
....##...###........
....##..............
....###.............
....................
`);

function paintPixelGrid(
  ctx: CanvasRenderingContext2D,
  rows: readonly string[],
  ox: number,
  oy: number,
  palette: Readonly<Record<string, string>>,
  scale = 1,
): void {
  for (let r = 0; r < rows.length; r++) {
    const line = rows[r];
    for (let c = 0; c < line.length; c++) {
      const ch = line[c];
      const col = palette[ch];
      if (!col) continue;
      ctx.fillStyle = col;
      ctx.fillRect(ox + c * scale, oy + r * scale, scale, scale);
    }
  }
}

/** Draws the slim, upright Chrome Dino directly onto a 2D canvas (header icon & loader — zero Underground logo!). */
export function drawMiniDino(
  ctx: CanvasRenderingContext2D,
  centerX: number,
  groundY: number,
  px: number,
  bodyColor: string,
  eyeColor: string,
): void {
  const rows = [...DINO_UPPER, ...DINO_LEGS_IDLE];
  const left = Math.round(centerX - 10 * px);
  const top = Math.round(groundY - rows.length * px);
  paintPixelGrid(ctx, rows, left, top, { "#": bodyColor, W: eyeColor }, px);
}

/** Builds a 6-frame NearestFilter SNES Chrome Dino sprite sheet (idle, runA, runB, jump, duck, bonk). */
export function createDinoAtlasTexture(isNight: boolean): THREE.CanvasTexture {
  const cellW = 24;
  const cellH = 26;
  const frames = 6;
  const canvas = document.createElement("canvas");
  canvas.width = cellW * frames;
  canvas.height = cellH;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    const body = isNight ? "#e8eaed" : "#535353";
    const eye = isNight ? "#202124" : "#f7f7f7";
    const pal = { "#": body, W: eye };
    const sets: readonly (readonly string[])[] = [
      [...DINO_UPPER, ...DINO_LEGS_IDLE],
      [...DINO_UPPER, ...DINO_LEGS_RUN_A],
      [...DINO_UPPER, ...DINO_LEGS_RUN_B],
      [...DINO_UPPER, ...DINO_LEGS_JUMP],
      DINO_DUCK,
      [...DINO_UPPER_BONK, ...DINO_LEGS_IDLE],
    ];
    for (let i = 0; i < sets.length; i++) {
      paintPixelGrid(ctx, sets[i], i * cellW + 2, 2, pal, 1);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/* ==================== 6-STAGE ANIMATED SNES FEATURE SPRITES (6 cols x 2 frames) ==================== */

const STAGE_SPRITE_A: readonly (readonly string[])[] = [
  grid(`
......YYYY......
.....YWWWWY.....
......YYYY......
.......KK.......
....KKKKKKKK....
...KLLBBBBLLK...
..KBBBBWWBBBBK..
..KBBBBBBBBBBK..
..KBBDDDDDDBBK..
...KKKKKKKKKK...
....KK....KK....
...KWWK..KWWK...
....KK....KK....
................
`),
  grid(`
............YY..
...........K....
....KKKKKKK.....
...KLLBBBLLK....
..KBBWWWWBBBK...
..KBBWWWWBBBK...
.KKKKKKKKKKKKK..
.KLLBBBBBBBBLLK.
.KBBBBBBBBBBBBK.
.KDDDDDDDDDDDDK.
..KKKKKKKKKKKK..
...KKK....KKK...
..KWWK....KWWK..
...KK......KK...
`),
  grid(`
..KWKW..........
..KKWK..........
..K.............
..K....KKKKKK...
..K...KLLBBLLK..
..K..KBBWWWWBBK.
.KKKKKKKKKKKKKK.
.KLLBBBBBBBBBBK.
.KBBYYYYYYYYBBK.
.KDDDDDDDDDDDDK.
..KKKKKKKKKKKK..
..KKKK....KKKK..
..KWWK....KWWK..
...KK......KK...
`),
  grid(`
.....WW.........
...WW...........
.....KKK........
....KLLLK.......
..KKKKKKKKKKK...
.KLLBBBBBBBBKK..
.KBBWWBBWWBBBBK.
.KBBBBBBBBBBBBBK
.KBBYYYYYYYYBBBK
.KDDDDDDDDDDDDK.
..KKKKKKKKKKKK..
..KKK..KK..KKK..
..KWWK....KWWK..
...KK......KK...
`),
  grid(`
...GG..GG..GG...
...GG..GG..GG...
..KKKKKKKKKKKK..
.KYYYYYYYYYYYYK.
.KLLBBBBBBBBLLK.
.KBBWWBBWWBBBBKK
.KBBBBBBBBBBBBBK
.KBBYYYYYYYYBBBK
.KDDDDDDDDDDDDK.
..KKKKKKKKKKKK..
..KKK..KK..KKK..
..KWWK....KWWK..
...KK......KK...
................
`),
  grid(`
......YYYY......
.....YWWWWY.....
....YYWWWWYY....
...KKKKKKKKKK...
..KLLBBBBBBLLK..
..KBBWKWKWWBBK..
..KBBKWKWKKBBK..
..KBBBBBBBBBBK..
..KDDDDDDDDDDK..
...KKKKKKKKKK...
....KK....KK....
...KWWK..KWWK...
....KK....KK....
................
`),
];

const STAGE_SPRITE_B: readonly (readonly string[])[] = [
  grid(`
.......YY.......
......YWWY......
.......YY.......
.......KK.......
....KKKKKKKK....
...KLLBBBBLLK...
..KBBBBWWBBBBK..
..KBBBBBBBBBBK..
..KBBDDDDDDBBK..
...KKKKKKKKKK...
....KK....KK....
...KDDK..KDDK...
....KK....KK....
................
`),
  grid(`
...........YY...
...........K....
....KKKKKKK.....
...KLLBBBLLK....
..KBBWWWWBBBK...
..KBBWWWWBBBK...
.KKKKKKKKKKKKK..
.KLLBBBBBBBBLLK.
.KBBBBBBBBBBBBK.
.KDDDDDDDDDDDDK.
..KKKKKKKKKKKK..
...KKK....KKK...
..KDDK....KDDK..
...KK......KK...
`),
  grid(`
..KKWK..........
..KWKW..........
..K.............
..K....KKKKKK...
..K...KLLBBLLK..
..K..KBBWWWWBBK.
.KKKKKKKKKKKKKK.
.KLLBBBBBBBBBBK.
.KBBYYYYYYYYBBK.
.KDDDDDDDDDDDDK.
..KKKKKKKKKKKK..
..KKKK....KKKK..
..KDDK....KDDK..
...KK......KK...
`),
  grid(`
...WW...........
.....WW.........
.....KKK........
....KLLLK.......
..KKKKKKKKKKK...
.KLLBBBBBBBBKK..
.KBBWWBBWWBBBBK.
.KBBBBBBBBBBBBBK
.KBBYYYYYYYYBBBK
.KDDDDDDDDDDDDK.
..KKKKKKKKKKKK..
..KKK..KK..KKK..
..KDDK....KDDK..
...KK......KK...
`),
  grid(`
..GGGGGGGGGGGG..
...GG..GG..GG...
..KKKKKKKKKKKK..
.KYYYYYYYYYYYYK.
.KLLBBBBBBBBLLK.
.KBBWWBBWWBBBBKK
.KBBBBBBBBBBBBBK
.KBBYYYYYYYYBBBK
.KDDDDDDDDDDDDK.
..KKKKKKKKKKKK..
..KKK..KK..KKK..
..KDDK....KDDK..
...KK......KK...
................
`),
  grid(`
.......YY.......
.....YYWWYY.....
....YWWWWWWY....
...KKKKKKKKKK...
..KLLBBBBBBLLK..
..KBBKWKWKKBBK..
..KBBWKWKWWBBK..
..KBBBBBBBBBBK..
..KDDDDDDDDDDK..
...KKKKKKKKKK...
....KK....KK....
...KDDK..KDDK...
....KK....KK....
................
`),
];

interface StageSpriteColors {
  B: string;
  L: string;
  D: string;
}

function getStageSpriteColors(stage: StageKey, isNight: boolean): StageSpriteColors {
  const base = new THREE.Color(isNight ? STAGE_LINES[stage].hexNight : STAGE_LINES[stage].hexDay);
  const light = base.clone().lerp(new THREE.Color(0xffffff), 0.42);
  const dark = base.clone().multiplyScalar(0.58);
  return {
    B: `#${base.getHexString()}`,
    L: `#${light.getHexString()}`,
    D: `#${dark.getHexString()}`,
  };
}

/** Builds a 6x2 NearestFilter SNES billboard sprite atlas for the 6 lifecycle stages. */
export function createFeatureAtlasTexture(isNight: boolean): THREE.CanvasTexture {
  const cell = 16;
  const canvas = document.createElement("canvas");
  canvas.width = cell * 6;
  canvas.height = cell * 2;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    const outline = isNight ? "#111827" : "#1e293b";
    for (let s = 0; s < TRUNK_DISPLAY_ORDER.length; s++) {
      const c = getStageSpriteColors(TRUNK_DISPLAY_ORDER[s], isNight);
      const pal: Record<string, string> = {
        K: outline,
        W: "#ffffff",
        Y: "#facc15",
        G: isNight ? "#4ade80" : "#16a34a",
        B: c.B,
        L: c.L,
        D: c.D,
      };
      paintPixelGrid(ctx, STAGE_SPRITE_A[s], s * cell, 1, pal, 1);
      paintPixelGrid(ctx, STAGE_SPRITE_B[s], s * cell, cell + 1, pal, 1);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/* ==================== 4-ICON SNES ACTIVITY POPUP ATLAS (LGTM / blink-dev / GitHub / Gate) ==================== */

const EVENT_ICONS: readonly (readonly string[])[] = [
  // 0: LGTM Check-Star
  [
    "......KKKK......",
    "....KKLLLLKK....",
    "...KLLBBBBLLK...",
    "..KLBBBBBBBBK...",
    "..KBBBBBBWWBK...",
    "..KBBBBBWWBBK...",
    "..KBWWBWWBBBK...",
    "..KBBWWWBBBBK...",
    "..KBBBWWBBBBK...",
    "...KDDDDDDDK....",
    "....KKKKKKK.....",
  ],
  // 1: blink-dev Speech Bubble
  [
    "...KKKKKKKKKK...",
    "..KLLBBBBBBLLK..",
    ".KBBBBBBBBBBBBK.",
    ".KBBWWBWWBWWBBK.",
    ".KBBBBBBBBBBBBK.",
    ".KDDDDDDDDDDDDK.",
    "..KKKKKKK.KKKK..",
    ".....KBBK.......",
    "....KDDK........",
    "....KKK.........",
    "................",
  ],
  // 2: GitHub Wrench/Gear Badge
  [
    ".....KKKKKK.....",
    "...KKLLBBLLKK...",
    "..KLLBBBBBBLLK..",
    ".KBBBBWWWWBBBBK.",
    ".KBBBWWKKWWBBBK.",
    ".KBBBWWKKWWBBBK.",
    ".KBBBBWWWWBBBBK.",
    "..KDDDDDDDDDDK..",
    "...KKDDDDDDKK...",
    ".....KKKKKK.....",
    "................",
  ],
  // 3: ChromeStatus Gate Shield
  [
    "...KKKKKKKKKK...",
    "..KLLBBBBBBLLK..",
    "..KBBBBWWBBBBK..",
    "..KBBBWWWWBBBK..",
    "..KBBBBWWBBBBK..",
    "...KBBBBBBBBK...",
    "....KDDDDDDK....",
    ".....KDDDDK.....",
    "......KDDK......",
    ".......KK.......",
    "................",
  ],
];

/** Builds a 4x1 NearestFilter SNES pixel-art popup atlas for activity events. */
export function createEventAtlasTexture(isNight: boolean): THREE.CanvasTexture {
  const cell = 16;
  const canvas = document.createElement("canvas");
  canvas.width = cell * 4;
  canvas.height = cell;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    const colors = isNight
      ? ["#4ade80", "#60a5fa", "#fbbf24", "#c084fc"]
      : ["#16a34a", "#2563eb", "#d97706", "#64748b"];
    const outline = "#111827";
    for (let i = 0; i < 4; i++) {
      const base = new THREE.Color(colors[i]);
      const light = base.clone().lerp(new THREE.Color(0xffffff), 0.45);
      const dark = base.clone().multiplyScalar(0.6);
      const pal = {
        K: outline,
        W: "#ffffff",
        B: `#${base.getHexString()}`,
        L: `#${light.getHexString()}`,
        D: `#${dark.getHexString()}`,
      };
      paintPixelGrid(ctx, EVENT_ICONS[i], i * cell, 2, pal, 1);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/* ==================== SNES MODE 7 GROUND TILEMAP GENERATOR ==================== */

function worldToTexX(wx: number, texW: number): number {
  const u = (wx - (MODE7_ORIGIN_X - MODE7_PLANE_W * 0.5)) / MODE7_PLANE_W;
  return Math.round(u * texW);
}

function worldToTexY(wz: number, texH: number): number {
  const v = (wz - (MODE7_ORIGIN_Z - MODE7_PLANE_D * 0.5)) / MODE7_PLANE_D;
  return Math.round(v * texH);
}

interface Mode7Palette {
  sandA: string;
  sandB: string;
  pebble: string;
  divider: string;
  dash: string;
  curbWhite: string;
  gridLine: string;
  expressRed: string;
  tarmacByStage: Record<StageKey, string>;
}

function getMode7Palette(isNight: boolean): Mode7Palette {
  if (isNight) {
    return {
      sandA: "#22252d",
      sandB: "#1e2028",
      pebble: "#2e323d",
      divider: "#343844",
      dash: "#6b7280",
      curbWhite: "#cbd5e1",
      gridLine: "#3b404e",
      expressRed: "#f87171",
      tarmacByStage: {
        incubating: "#2a2e38",
        prototype: "#1d2c3a",
        origin_trial: "#332a1c",
        shipping: "#382125",
        approved: "#1b3332",
        shipped: "#1b3124",
      },
    };
  }
  return {
    sandA: "#f2eee4",
    sandB: "#ebe6d9",
    pebble: "#dfd8c6",
    divider: "#d8d1be",
    dash: "#ffffff",
    curbWhite: "#ffffff",
    gridLine: "#cfc7b4",
    expressRed: "#dc2626",
    tarmacByStage: {
      incubating: "#e2e7ee",
      prototype: "#d7eefc",
      origin_trial: "#fcecc7",
      shipping: "#fbdad8",
      approved: "#cbf2ec",
      shipped: "#d0f0da",
    },
  };
}

function paintLaneCenterline(
  ctx: CanvasRenderingContext2D,
  stage: StageKey,
  xLeft: number,
  xRight: number,
  yMid: number,
  lineCol: string,
  dashCol: string,
): void {
  if (stage === "origin_trial") {
    ctx.fillStyle = lineCol;
    for (let x = xLeft + 24; x < xRight - 24; x += 48) {
      for (let k = -8; k <= 8; k += 2) {
        ctx.fillRect(x - Math.abs(k), yMid + k - 1, 5, 2);
      }
    }
    return;
  }
  if (stage === "approved") {
    ctx.fillStyle = lineCol;
    for (let x = xLeft + 16; x < xRight - 16; x += 28) {
      ctx.fillRect(x, yMid - 4, 8, 4);
      ctx.fillRect(x + 8, yMid, 8, 4);
    }
    return;
  }
  ctx.fillStyle = dashCol;
  for (let x = xLeft + 14; x < xRight - 14; x += 34) {
    ctx.fillRect(x, yMid - 1, 16, 3);
  }
}

function paintMode7Lanes(
  ctx: CanvasRenderingContext2D,
  texW: number,
  texH: number,
  pal: Mode7Palette,
  isNight: boolean,
): void {
  const xLeft = worldToTexX(-HALF_SPAN_X - 4, texW);
  const xRight = worldToTexX(HALF_SPAN_X + 5, texW);
  const roadW = xRight - xLeft;

  for (const stage of TRUNK_DISPLAY_ORDER) {
    const z = STAGE_Z[stage];
    const halfBand = stage === "shipped" ? 4.4 : 3.2;
    const yTop = worldToTexY(z - halfBand, texH);
    const yBot = worldToTexY(z + halfBand, texH);
    const laneH = yBot - yTop;
    const lineCol = isNight ? STAGE_LINES[stage].colorNight : STAGE_LINES[stage].colorDay;

    ctx.fillStyle = pal.tarmacByStage[stage];
    ctx.fillRect(xLeft, yTop, roadW, laneH);

    const curbH = 5;
    const segW = 18;
    for (let x = xLeft; x < xRight; x += segW) {
      const alt = Math.floor((x - xLeft) / segW) % 2 === 0;
      ctx.fillStyle = alt ? lineCol : pal.curbWhite;
      ctx.fillRect(x, yTop, Math.min(segW, xRight - x), curbH);
      ctx.fillRect(x, yBot - curbH, Math.min(segW, xRight - x), curbH);
    }

    const yMid = Math.round((yTop + yBot) * 0.5);
    paintLaneCenterline(ctx, stage, xLeft, xRight, yMid, lineCol, pal.dash);
  }

  const dinoY = worldToTexY(DINO_RAIL_Z + 1.4, texH);
  ctx.fillStyle = isNight ? "#94a3b8" : "#535353";
  ctx.fillRect(xLeft - 16, dinoY, roadW + 32, 3);
  for (let x = xLeft; x < xRight; x += 26) {
    ctx.fillRect(x, dinoY + 6, 8, 2);
    ctx.fillRect(x + 14, dinoY + 9, 4, 2);
  }
}

function paintMode7Milestones(
  ctx: CanvasRenderingContext2D,
  layout: TransitWorldLayout,
  texW: number,
  texH: number,
  pal: Mode7Palette,
  isNight: boolean,
): void {
  const yStart = worldToTexY(STAGE_Z.incubating - 5.5, texH);
  const yEnd = worldToTexY(DINO_RAIL_Z + 2.2, texH);
  const shipYTop = worldToTexY(STAGE_Z.shipped - 3.6, texH);
  const shipYBot = worldToTexY(STAGE_Z.shipped + 3.6, texH);

  let expressMarked = false;
  for (let i = 0; i < layout.stations.length; i++) {
    const st = layout.stations[i];
    const sx = worldToTexX(st.x, texW);
    const isExpressStart = !expressMarked && st.milestone.cadenceDays <= 16 && i > 0;
    if (isExpressStart) expressMarked = true;

    if (isExpressStart) {
      // Bold SNES red/white checkered finish-line divider for the Sep 2026 2-week cadence shift!
      const sq = 7;
      for (let y = yStart; y < yEnd; y += sq) {
        const alt = Math.floor((y - yStart) / sq) % 2 === 0;
        ctx.fillStyle = alt ? pal.expressRed : pal.curbWhite;
        ctx.fillRect(sx - sq, y, sq, sq);
        ctx.fillStyle = alt ? pal.curbWhite : pal.expressRed;
        ctx.fillRect(sx, y, sq, sq);
      }
    } else {
      ctx.fillStyle = pal.gridLine;
      ctx.fillRect(sx - 1, yStart, 2, yEnd - yStart);
    }

    // Checkered launch pad right beneath each Milestone Bar-Chart tower
    const padHalfW = Math.round(((st.barWidth * 0.65) / MODE7_PLANE_W) * texW);
    ctx.fillStyle = isNight ? "#153a28" : "#bbf7d0";
    ctx.fillRect(sx - padHalfW, shipYTop, padHalfW * 2, shipYBot - shipYTop);
    ctx.strokeStyle = isNight ? "#4ade80" : "#15803d";
    ctx.lineWidth = 3;
    ctx.strokeRect(sx - padHalfW, shipYTop, padHalfW * 2, shipYBot - shipYTop);
  }
}

/** Generates a crisp NearestFilter 16-bit SNES Mode 7 circuit floor texture. */
export function createMode7GroundTexture(layout: TransitWorldLayout, isNight: boolean): THREE.CanvasTexture {
  const texW = 2048;
  const texH = 1024;
  const canvas = document.createElement("canvas");
  canvas.width = texW;
  canvas.height = texH;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    const pal = getMode7Palette(isNight);
    // 1. Classic SNES Mode 7 tiled desert checker floor
    const tile = 32;
    ctx.fillStyle = pal.sandA;
    ctx.fillRect(0, 0, texW, texH);
    ctx.fillStyle = pal.sandB;
    for (let y = 0; y < texH; y += tile) {
      for (let x = 0; x < texW; x += tile) {
        if (((x / tile + y / tile) & 1) === 1) {
          ctx.fillRect(x, y, tile, tile);
        }
      }
    }
    // Subtle 16-bit desert pebbles scattered across medians
    ctx.fillStyle = pal.pebble;
    for (let i = 0; i < 420; i++) {
      const px = ((i * 397) % (texW - 12)) + 6;
      const py = ((i * 613) % (texH - 12)) + 6;
      ctx.fillRect(px, py, 4, 3);
      ctx.fillRect(px + 5, py + 2, 2, 2);
    }

    // 2. Paint the 6 lifecycle highways & milestone finish lines
    paintMode7Lanes(ctx, texW, texH, pal, isNight);
    paintMode7Milestones(ctx, layout, texW, texH, pal, isNight);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Builds a banded 16-bit SNES sky backdrop texture (soft retro horizon stripes; pixel stars + moon in night). */
export function createSnesSkyTexture(isNight: boolean): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    const bands = isNight
      ? ["#14161d", "#181b24", "#1d202b", "#222633", "#262b38"]
      : ["#d7e8f6", "#e1eef8", "#ebf3fa", "#f3f5f4", "#f5f3ec"];
    const bandH = Math.ceil(canvas.height / bands.length);
    for (let i = 0; i < bands.length; i++) {
      ctx.fillStyle = bands[i];
      ctx.fillRect(0, i * bandH, canvas.width, bandH);
    }
    if (isNight) {
      // Fine 16-bit pixel stars + Chrome Dino crescent moon!
      ctx.fillStyle = "#cbd5e1";
      for (let i = 0; i < 65; i++) {
        const sx = (i * 137 + 29) % 1004;
        const sy = (i * 53 + 18) % 156;
        const sz = i % 6 === 0 ? 3 : 2;
        ctx.fillRect(sx, sy, sz, sz);
      }
      ctx.fillStyle = "#f8fafc";
      ctx.fillRect(830, 42, 16, 22);
      ctx.fillStyle = bands[0];
      ctx.fillRect(838, 45, 10, 16);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Builds a crisp NearestFilter SNES pixel-art cloud sprite texture. */
export function createPixelCloudTexture(isNight: boolean): THREE.CanvasTexture {
  const grid: readonly string[] = [
    "........########........",
    "......##WWWWWWWW##......",
    "....##WWWWWWWWWWWW##....",
    "...#WWWWWWWWWWWWWWWW#...",
    ".##WWWWWWWWWWWWWWWWWW##.",
    "#WWWWWWWWWWWWWWWWWWWWWW#",
    "#SSSSSSSSSSSSSSSSSSSSSS#",
    ".######################.",
  ];
  const canvas = document.createElement("canvas");
  canvas.width = 24;
  canvas.height = 8;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const pal = isNight
      ? { "#": "#383d4d", W: "#2f3340", S: "#262a35" }
      : { "#": "#cbd5e1", W: "#ffffff", S: "#e2e8f0" };
    paintPixelGrid(ctx, grid, 0, 0, pal, 1);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/* ==================== TINY ZERO-DEPENDENCY WEBAUDIO RETRO SFX ==================== */

export type RetroSfxKind = "jump" | "clear" | "bonk" | "start";

export class RetroSfx {
  private ctx: AudioContext | null = null;
  muted = false;

  play(kind: RetroSfxKind): void {
    if (this.muted || typeof window === "undefined") return;
    try {
      this.ctx ??= new AudioContext();
      if (this.ctx.state === "suspended") {
        void this.ctx.resume();
      }
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = "square";
      osc.connect(gain);
      gain.connect(this.ctx.destination);

      if (kind === "jump") {
        osc.frequency.setValueAtTime(320, now);
        osc.frequency.exponentialRampToValueAtTime(640, now + 0.09);
        gain.gain.setValueAtTime(0.06, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
        osc.start(now);
        osc.stop(now + 0.12);
      } else if (kind === "clear") {
        osc.frequency.setValueAtTime(587, now);
        osc.frequency.setValueAtTime(880, now + 0.06);
        gain.gain.setValueAtTime(0.055, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
        osc.start(now);
        osc.stop(now + 0.17);
      } else if (kind === "start") {
        osc.frequency.setValueAtTime(440, now);
        osc.frequency.setValueAtTime(554, now + 0.06);
        osc.frequency.setValueAtTime(659, now + 0.12);
        gain.gain.setValueAtTime(0.06, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
        osc.start(now);
        osc.stop(now + 0.23);
      } else {
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(190, now);
        osc.frequency.exponentialRampToValueAtTime(70, now + 0.22);
        gain.gain.setValueAtTime(0.08, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
        osc.start(now);
        osc.stop(now + 0.25);
      }
    } catch {
      // Ignore WebAudio restrictions in headless/muted environments
    }
  }
}
