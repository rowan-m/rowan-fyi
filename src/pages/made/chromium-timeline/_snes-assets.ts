/**
 * High-res Micro Machines + Super Mario procedural textures, winding circuit canvas,
 * official Chromium offline Dino sprite loader, and WebAudio retro SFX.
 *
 * Official T-Rex sprite (`public/data/chromium-timeline/dino-trex.png`) is extracted from
 * the open-source Chromium project (BSD-3-Clause license, The Chromium Authors).
 */

import * as THREE from "three";
import { STAGE_LINES } from "./_data";
import {
  HALF_SPAN_X,
  STAGE_Z,
  TRUNK_DISPLAY_ORDER,
  dinoTrackZ,
  laneWorldZ,
  type TransitWorldLayout,
} from "./_transit-layout";
import type { StageKey } from "./_types";

export const MODE7_PLANE_W = 224;
export const MODE7_PLANE_D = 118;
export const MODE7_ORIGIN_X = -10;
export const MODE7_ORIGIN_Z = 2;

export const OFFICIAL_DINO_SPRITE_URL = "/data/chromium-timeline/dino-trex.png";

/** Loads the exact official HiDPI Chromium offline T-Rex 6-frame sheet (120x96 cells, NearestFilter). */
export function loadOfficialDinoTexture(onLoaded?: () => void): THREE.Texture {
  const loader = new THREE.TextureLoader();
  const tex = loader.load(OFFICIAL_DINO_SPRITE_URL, () => {
    tex.needsUpdate = true;
    onLoaded?.();
  });
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/* ==================== CRISP 64x64 MICRO MACHINES MINIATURE VEHICLES (6 stages x 2 frames) ==================== */

interface VehicleColors {
  body: string;
  light: string;
  dark: string;
  outline: string;
  glass: string;
}

function getVehicleColors(stage: StageKey, isNight: boolean): VehicleColors {
  const base = new THREE.Color(isNight ? STAGE_LINES[stage].hexNight : STAGE_LINES[stage].hexDay);
  const light = base.clone().lerp(new THREE.Color(0xffffff), 0.42);
  const dark = base.clone().multiplyScalar(0.58);
  return {
    body: `#${base.getHexString()}`,
    light: `#${light.getHexString()}`,
    dark: `#${dark.getHexString()}`,
    outline: isNight ? "#0f172a" : "#1e293b",
    glass: isNight ? "#e0f2fe" : "#f8fafc",
  };
}

function fillRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fill: string,
  stroke?: string,
  lineW = 2.5,
): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lineW;
    ctx.stroke();
  }
}

function drawMicroWheels(ctx: CanvasRenderingContext2D, ox: number, oy: number, frame: number, xs: number[]): void {
  for (const wx of xs) {
    ctx.beginPath();
    ctx.arc(ox + wx, oy + 50, 7.2, 0, Math.PI * 2);
    ctx.fillStyle = "#1e293b";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(ox + wx, oy + 50, 3.4, 0, Math.PI * 2);
    ctx.fillStyle = frame === 0 ? "#f8fafc" : "#cbd5e1";
    ctx.fill();
    // Subtle spoke tick
    ctx.strokeStyle = "#475569";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    if (frame === 0) {
      ctx.moveTo(ox + wx - 2.6, oy + 50);
      ctx.lineTo(ox + wx + 2.6, oy + 50);
    } else {
      ctx.moveTo(ox + wx, oy + 47.4);
      ctx.lineTo(ox + wx, oy + 52.6);
    }
    ctx.stroke();
  }
}

function drawMicroVehicle(
  ctx: CanvasRenderingContext2D,
  stageIdx: number,
  ox: number,
  oy: number,
  frame: number,
  c: VehicleColors,
): void {
  const bob = frame === 1 ? -1.2 : 0;
  const by = oy + bob;

  if (stageIdx === 0) {
    // Incubating: compact micro blueprint buggy with glowing idea lamp
    fillRoundedRect(ctx, ox + 12, by + 26, 40, 20, 8, c.body, c.outline, 2.5);
    fillRoundedRect(ctx, ox + 18, by + 16, 24, 13, 5, c.light, c.outline, 2.2);
    fillRoundedRect(ctx, ox + 28, by + 19, 11, 8, 2, c.glass);
    // Pulsing roof spark lamp
    ctx.beginPath();
    ctx.arc(ox + 26, by + 11, frame === 0 ? 4.5 : 3.2, 0, Math.PI * 2);
    ctx.fillStyle = "#facc15";
    ctx.fill();
    ctx.strokeStyle = c.outline;
    ctx.lineWidth = 1.8;
    ctx.stroke();
    drawMicroWheels(ctx, ox, oy, frame, [21, 43]);
    return;
  }

  if (stageIdx === 1) {
    // Prototyping: Micro Machines blue workshop van / pickup
    fillRoundedRect(ctx, ox + 7, by + 25, 50, 21, 5, c.body, c.outline, 2.5);
    fillRoundedRect(ctx, ox + 14, by + 13, 28, 15, 4, c.light, c.outline, 2.2);
    fillRoundedRect(ctx, ox + 27, by + 16, 12, 9, 2, c.glass, c.outline, 1.4);
    fillRoundedRect(ctx, ox + 17, by + 16, 7, 9, 2, c.glass, c.outline, 1.4);
    // Headlight + dark bumper stripe
    fillRoundedRect(ctx, ox + 10, by + 38, 44, 5, 2, c.dark);
    fillRoundedRect(ctx, ox + 52, by + 29, 5, 5, 1.5, "#fef08a");
    drawMicroWheels(ctx, ox, oy, frame, [19, 45]);
    return;
  }

  if (stageIdx === 2) {
    // Origin Trial: sleek Micro Machines open-wheel test kart + fluttering checkered pennant
    ctx.strokeStyle = c.outline;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(ox + 13, by + 26);
    ctx.lineTo(ox + 13, by + 6);
    ctx.stroke();
    fillRoundedRect(ctx, ox + 13, by + 6 + (frame === 1 ? 1 : 0), 14, 9, 1.5, "#ffffff", c.outline, 1.6);
    ctx.fillStyle = c.outline;
    ctx.fillRect(ox + 14, by + 7 + (frame === 1 ? 1 : 0), 5, 4);
    ctx.fillRect(ox + 20, by + 11 + (frame === 1 ? 1 : 0), 5, 3);

    fillRoundedRect(ctx, ox + 8, by + 28, 48, 18, 6, c.body, c.outline, 2.5);
    fillRoundedRect(ctx, ox + 22, by + 19, 20, 12, 5, c.light, c.outline, 2.2);
    fillRoundedRect(ctx, ox + 30, by + 21, 9, 7, 2, c.glass);
    fillRoundedRect(ctx, ox + 11, by + 35, 42, 4, 2, "#fef08a");
    drawMicroWheels(ctx, ox, oy, frame, [18, 46]);
    return;
  }

  if (stageIdx === 3) {
    // Intent to Ship: sleek crimson express turbo-racer with animated exhaust puff
    ctx.beginPath();
    ctx.arc(ox + (frame === 0 ? 7 : 4), by + 34, frame === 0 ? 4.2 : 3.2, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    ctx.fill();
    fillRoundedRect(ctx, ox + 9, by + 24, 48, 22, 6, c.body, c.outline, 2.5);
    fillRoundedRect(ctx, ox + 19, by + 14, 26, 13, 5, c.light, c.outline, 2.2);
    fillRoundedRect(ctx, ox + 31, by + 16, 11, 8, 2, c.glass);
    // Bold racing stripe & nose badge
    fillRoundedRect(ctx, ox + 12, by + 33, 42, 4.5, 2, "#ffffff");
    fillRoundedRect(ctx, ox + 52, by + 28, 5, 5, 2, "#fef08a");
    drawMicroWheels(ctx, ox, oy, frame, [19, 45]);
    return;
  }

  if (stageIdx === 4) {
    // Approved (3x LGTM): teal-and-gold express launch truck with 3 bright green LGTM roof lamps!
    fillRoundedRect(ctx, ox + 7, by + 24, 50, 22, 5, c.body, c.outline, 2.5);
    fillRoundedRect(ctx, ox + 12, by + 15, 38, 12, 4, c.light, c.outline, 2.2);
    fillRoundedRect(ctx, ox + 36, by + 17, 11, 8, 2, c.glass);
    fillRoundedRect(ctx, ox + 10, by + 34, 44, 4.5, 2, "#facc15");
    // Three unmistakable emerald LGTM pips on the roof!
    for (let i = 0; i < 3; i++) {
      ctx.beginPath();
      ctx.arc(ox + 18 + i * 9, by + 10, frame === 0 ? 3.8 : 4.2, 0, Math.PI * 2);
      ctx.fillStyle = "#22c55e";
      ctx.fill();
      ctx.strokeStyle = c.outline;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
    drawMicroWheels(ctx, ox, oy, frame, [18, 46]);
    return;
  }

  // Shipped: emerald victory cargo crate
  fillRoundedRect(ctx, ox + 12, by + 16, 40, 32, 5, c.body, c.outline, 2.6);
  fillRoundedRect(ctx, ox + 16, by + 20, 32, 10, 3, c.light);
  fillRoundedRect(ctx, ox + 26, by + 26, 12, 12, 3, "#facc15", c.outline, 1.8);
}

/** Builds a high-res 6x2 (384x128) crisp Micro Machines vehicle sprite atlas. */
export function createFeatureAtlasTexture(isNight: boolean): THREE.CanvasTexture {
  const cell = 64;
  const canvas = document.createElement("canvas");
  canvas.width = cell * 6;
  canvas.height = cell * 2;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    for (let s = 0; s < TRUNK_DISPLAY_ORDER.length; s++) {
      const c = getVehicleColors(TRUNK_DISPLAY_ORDER[s], isNight);
      drawMicroVehicle(ctx, s, s * cell, 0, 0, c);
      drawMicroVehicle(ctx, s, s * cell, cell, 1, c);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/* ==================== CRISP 32x32 ACTIVITY POPUP ICONS (LGTM / blink-dev / GitHub / Gate) ==================== */

export function createEventAtlasTexture(isNight: boolean): THREE.CanvasTexture {
  const cell = 32;
  const canvas = document.createElement("canvas");
  canvas.width = cell * 4;
  canvas.height = cell;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    const outline = "#0f172a";
    const cols = isNight ? ["#4ade80", "#60a5fa", "#fbbf24", "#c084fc"] : ["#16a34a", "#2563eb", "#d97706", "#64748b"];

    // 0: LGTM Check-Circle
    ctx.beginPath();
    ctx.arc(16, 16, 11.5, 0, Math.PI * 2);
    ctx.fillStyle = cols[0];
    ctx.fill();
    ctx.strokeStyle = outline;
    ctx.lineWidth = 2.4;
    ctx.stroke();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(10.5, 16.5);
    ctx.lineTo(14.5, 20.5);
    ctx.lineTo(22, 12);
    ctx.stroke();

    // 1: blink-dev Speech Bubble
    fillRoundedRect(ctx, 32 + 5, 6, 22, 16, 5, cols[1], outline, 2.2);
    ctx.beginPath();
    ctx.moveTo(32 + 11, 22);
    ctx.lineTo(32 + 9, 27);
    ctx.lineTo(32 + 16, 22);
    ctx.closePath();
    ctx.fillStyle = cols[1];
    ctx.fill();
    ctx.strokeStyle = outline;
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    for (let i = 0; i < 3; i++) {
      ctx.beginPath();
      ctx.arc(32 + 11 + i * 5, 14, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }

    // 2: GitHub Amber Gear / PR Dot
    ctx.beginPath();
    ctx.arc(64 + 16, 16, 10.5, 0, Math.PI * 2);
    ctx.fillStyle = cols[2];
    ctx.fill();
    ctx.strokeStyle = outline;
    ctx.lineWidth = 2.2;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(64 + 16, 16, 4.2, 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.fill();

    // 3: ChromeStatus Gate Shield
    ctx.beginPath();
    ctx.moveTo(96 + 16, 5);
    ctx.lineTo(96 + 26, 9);
    ctx.lineTo(96 + 24, 21);
    ctx.lineTo(96 + 16, 27);
    ctx.lineTo(96 + 8, 21);
    ctx.lineTo(96 + 6, 9);
    ctx.closePath();
    ctx.fillStyle = cols[3];
    ctx.fill();
    ctx.strokeStyle = outline;
    ctx.lineWidth = 2.2;
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/* ==================== HIGH-RES WINDING MICRO MACHINES CIRCUIT FLOOR (3072 x 1536) ==================== */

function worldToTexX(wx: number, texW: number): number {
  return ((wx - (MODE7_ORIGIN_X - MODE7_PLANE_W * 0.5)) / MODE7_PLANE_W) * texW;
}

function worldToTexY(wz: number, texH: number): number {
  return ((wz - (MODE7_ORIGIN_Z - MODE7_PLANE_D * 0.5)) / MODE7_PLANE_D) * texH;
}

interface CircuitPalette {
  bg: string;
  grid: string;
  subtleTick: string;
  expressTick: string;
  dash: string;
  curbLight: string;
  dinoLine: string;
  tarmacByStage: Record<StageKey, string>;
}

function getCircuitPalette(isNight: boolean): CircuitPalette {
  if (isNight) {
    return {
      bg: "#1b1e27",
      grid: "#222633",
      subtleTick: "rgba(148, 163, 184, 0.22)",
      expressTick: "rgba(248, 113, 113, 0.42)",
      dash: "rgba(226, 232, 240, 0.32)",
      curbLight: "#334155",
      dinoLine: "#64748b",
      tarmacByStage: {
        incubating: "#242834",
        prototype: "#1c2a38",
        origin_trial: "#30281b",
        shipping: "#331e24",
        approved: "#1a2f2f",
        shipped: "#1a2d22",
      },
    };
  }
  return {
    bg: "#f4f0e6",
    grid: "#eae4d6",
    subtleTick: "rgba(100, 116, 139, 0.22)",
    expressTick: "rgba(220, 38, 38, 0.32)",
    dash: "rgba(255, 255, 255, 0.85)",
    curbLight: "#ffffff",
    dinoLine: "#64748b",
    tarmacByStage: {
      incubating: "#e6ebf1",
      prototype: "#dceffb",
      origin_trial: "#fcf0d3",
      shipping: "#fbe0de",
      approved: "#d4f3ee",
      shipped: "#d8f2e0",
    },
  };
}

function traceCurvePath(
  ctx: CanvasRenderingContext2D,
  zBase: number,
  xStart: number,
  xEnd: number,
  texW: number,
  texH: number,
): void {
  ctx.beginPath();
  const steps = 160;
  for (let i = 0; i <= steps; i++) {
    const wx = xStart + ((xEnd - xStart) * i) / steps;
    const wz = laneWorldZ(zBase, wx);
    const tx = worldToTexX(wx, texW);
    const ty = worldToTexY(wz, texH);
    if (i === 0) ctx.moveTo(tx, ty);
    else ctx.lineTo(tx, ty);
  }
}

function paintWindingLanes(
  ctx: CanvasRenderingContext2D,
  texW: number,
  texH: number,
  pal: CircuitPalette,
  isNight: boolean,
): void {
  const pxPerUnit = texH / MODE7_PLANE_D;
  const xStart = -HALF_SPAN_X - 4;
  const xEnd = HALF_SPAN_X + 4;

  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  for (const stage of TRUNK_DISPLAY_ORDER) {
    const zBase = STAGE_Z[stage];
    const lineCol = isNight ? STAGE_LINES[stage].colorNight : STAGE_LINES[stage].colorDay;
    const roadHalfW = stage === "shipped" ? 2.45 : 1.7;

    // 1. Sleek slim road ribbon (nearly half as thick as before!)
    traceCurvePath(ctx, zBase, xStart, xEnd, texW, texH);
    ctx.strokeStyle = pal.tarmacByStage[stage];
    ctx.lineWidth = roadHalfW * 2 * pxPerUnit;
    ctx.stroke();

    // 2. Refined thin Micro Machines rim edges (delicate dashed kerbs, not clunky blocks)
    for (const side of [-1, 1]) {
      traceCurvePath(ctx, zBase + side * roadHalfW, xStart, xEnd, texW, texH);
      ctx.strokeStyle = pal.curbLight;
      ctx.lineWidth = 3.2;
      ctx.setLineDash([]);
      ctx.stroke();

      traceCurvePath(ctx, zBase + side * roadHalfW, xStart, xEnd, texW, texH);
      ctx.strokeStyle = lineCol;
      ctx.lineWidth = 3.2;
      ctx.setLineDash([14, 14]);
      ctx.stroke();
    }

    // 3. Whisper-thin centerline marking
    traceCurvePath(ctx, zBase, xStart, xEnd, texW, texH);
    ctx.strokeStyle = stage === "origin_trial" || stage === "approved" ? lineCol : pal.dash;
    ctx.lineWidth = stage === "origin_trial" ? 2.2 : 1.8;
    ctx.globalAlpha = stage === "origin_trial" || stage === "approved" ? 0.35 : 0.75;
    ctx.setLineDash(stage === "origin_trial" ? [8, 18] : [14, 22]);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);
  }

  // Subtle dashed Chrome Dino running line along the foreground Shipped curve
  ctx.beginPath();
  for (let i = 0; i <= 160; i++) {
    const wx = xStart + ((xEnd - xStart) * i) / 160;
    const tx = worldToTexX(wx, texW);
    const ty = worldToTexY(dinoTrackZ(wx) + 0.55, texH);
    if (i === 0) ctx.moveTo(tx, ty);
    else ctx.lineTo(tx, ty);
  }
  ctx.strokeStyle = pal.dinoLine;
  ctx.lineWidth = 2.2;
  ctx.setLineDash([10, 8]);
  ctx.stroke();
  ctx.setLineDash([]);
}

function paintWindingMilestones(
  ctx: CanvasRenderingContext2D,
  layout: TransitWorldLayout,
  texW: number,
  texH: number,
  pal: CircuitPalette,
  isNight: boolean,
): void {
  const pxPerUnit = texH / MODE7_PLANE_D;
  let expressMarked = false;

  for (let i = 0; i < layout.stations.length; i++) {
    const st = layout.stations[i];
    const isExpressStart = !expressMarked && st.milestone.cadenceDays <= 16 && i > 0;
    if (isExpressStart) expressMarked = true;

    // Understated subtle vertical milestone line across the winding lanes (NO giant checkered wall!)
    const sx = worldToTexX(st.x, texW);
    const yTop = worldToTexY(laneWorldZ(STAGE_Z.incubating - 3.6, st.x), texH);
    const yBot = worldToTexY(dinoTrackZ(st.x) + 1.2, texH);

    ctx.strokeStyle = isExpressStart ? pal.expressTick : pal.subtleTick;
    ctx.lineWidth = isExpressStart ? 2.4 : 1.6;
    ctx.setLineDash(isExpressStart ? [7, 5] : []);
    ctx.beginPath();
    ctx.moveTo(sx, yTop);
    ctx.lineTo(sx, yBot);
    ctx.stroke();
    ctx.setLineDash([]);

    // Crisp 2x2 brick landing pad along the Shipped curve
    const padW = 3.6 * pxPerUnit;
    const padH = 3.4 * pxPerUnit;
    const sy = worldToTexY(st.z, texH);
    fillRoundedRect(
      ctx,
      sx - padW * 0.5,
      sy - padH * 0.5,
      padW,
      padH,
      5,
      isNight ? "#163524" : "#c7f2d4",
      isNight ? "#34d399" : "#15803d",
      2.2,
    );
  }
}

/** Generates a crisp 3072x1536 high-DPI winding Micro Machines circuit floor texture. */
export function createMode7GroundTexture(
  layout: TransitWorldLayout,
  isNight: boolean,
  maxAnisotropy = 8,
): THREE.CanvasTexture {
  const texW = 3072;
  const texH = 1536;
  const canvas = document.createElement("canvas");
  canvas.width = texW;
  canvas.height = texH;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    const pal = getCircuitPalette(isNight);
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, texW, texH);

    // Subtle fine drafting/tabletop grid (clean, non-clumsy)
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1.5;
    const step = 48;
    ctx.beginPath();
    for (let x = 0; x <= texW; x += step) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, texH);
    }
    for (let y = 0; y <= texH; y += step) {
      ctx.moveTo(0, y);
      ctx.lineTo(texW, y);
    }
    ctx.stroke();

    paintWindingLanes(ctx, texW, texH, pal, isNight);
    paintWindingMilestones(ctx, layout, texW, texH, pal, isNight);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.anisotropy = Math.min(8, maxAnisotropy);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Crisp Super Mario / Micro Machines horizon sky backdrop (soft daytime bands; pinpoint stars & moon at night). */
export function createSnesSkyTexture(isNight: boolean): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    const grad = ctx.createLinearGradient(0, 0, 0, canvas.height);
    if (isNight) {
      grad.addColorStop(0, "#12151d");
      grad.addColorStop(0.65, "#191d28");
      grad.addColorStop(1, "#212634");
    } else {
      grad.addColorStop(0, "#d2e7f7");
      grad.addColorStop(0.6, "#e8f2fa");
      grad.addColorStop(1, "#f4f0e6");
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    if (isNight) {
      ctx.fillStyle = "rgba(226, 232, 240, 0.85)";
      for (let i = 0; i < 80; i++) {
        const sx = (i * 137 + 29) % 1004;
        const sy = (i * 53 + 18) % 150;
        const r = i % 7 === 0 ? 1.8 : 1.1;
        ctx.beginPath();
        ctx.arc(sx, sy, r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = "#f8fafc";
      ctx.beginPath();
      ctx.arc(845, 52, 12, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#141822";
      ctx.beginPath();
      ctx.arc(851, 49, 10, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Crisp Super Mario-style puffy cloud sprite texture. */
export function createPixelCloudTexture(isNight: boolean): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 48;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = isNight ? "#2a2f3d" : "#ffffff";
    ctx.strokeStyle = isNight ? "#3a4154" : "#cbd5e1";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(38, 30, 14, Math.PI * 0.5, Math.PI * 1.5);
    ctx.arc(54, 20, 16, Math.PI, Math.PI * 1.9);
    ctx.arc(78, 22, 14, Math.PI * 1.1, Math.PI * 1.95);
    ctx.arc(92, 30, 13, Math.PI * 1.5, Math.PI * 0.5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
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
