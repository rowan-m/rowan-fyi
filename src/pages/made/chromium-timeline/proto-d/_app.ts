/**
 * Prototype D — Live Pipeline Archipelago
 *
 * 60fps Canvas 2D interactive visualiser of Chromium's public feature lifecycle:
 *  - Top ~79%: 5 spatial stage islands (Incubating, Prototype, Origin Trial detour,
 *    Intent to Ship, Shipped bay) linked by cumulative Sankey conduits, smooth Bezier
 *    comet flights with fading trails, LinkAge-style bubbling activity particles,
 *    milestone stable release shockwaves, Chrome adoption halos, pan/zoom, collision-
 *    avoided semantic labels, and followed feature journey overlay + linear mini-bar.
 *  - Bottom ~21%: Interactive stacked stage population streamgraph with M144..M159
 *    release ticks (marking the Sep 2-week cadence shift) and direct click/drag scrubbing.
 */

import {
  DAY_MS,
  EVENT_META,
  STAGE_META,
  computeStageFlows,
  formatNiceDate,
  formatPct,
  getAdoptionAtTime,
  getStageAtTime,
  isSafeHttpUrl,
  loadTimelineData,
  parseMs,
  sliceDataset,
} from "../_data";
import { PlaybackEngine, createSharedShell, el, readUrlState, writeUrlState } from "../_chrome-ui";
import type { SharedShellHandle } from "../_chrome-ui";
import type {
  DatasetSlice,
  EventType,
  Feature,
  Milestone,
  StageFlowPoint,
  StageKey,
  TimelineDataset,
  TimelineEvent,
} from "../_types";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type Rgb = readonly [number, number, number];
type Point2D = readonly [number, number];
type Box2D = readonly [number, number, number, number];

interface IslandDef {
  id: StageKey;
  title: string;
  subtitle: string;
  x: number;
  y: number;
  r: number;
  seed: number;
  rgb: Rgb;
  color: string;
  ringInner: Point2D[];
  ringShelf: Point2D[];
  ringOuter: Point2D[];
}

interface ConduitGeom {
  sx: number;
  sy: number;
  cx: number;
  cy: number;
  ex: number;
  ey: number;
  labelX: number;
  labelY: number;
  endAngle: number;
  nx: number;
  ny: number;
}

interface ConduitDef {
  key: string;
  from: StageKey;
  to: StageKey;
  bend: number;
  labelT?: number;
  label?: string;
  geom: ConduitGeom | null;
}

interface SlotPos {
  x: number;
  y: number;
}

interface SliceTransition {
  tMs: number;
  from: StageKey;
  to: StageKey;
  key: string;
  featureId: number;
}

interface NodeState {
  feature: Feature;
  slots: Map<StageKey, SlotPos>;
  baseRadius: number;
  seed: number;
  stage: StageKey | null;
  x: number;
  y: number;
  flying: boolean;
  fromX: number;
  fromY: number;
  ctrlX: number;
  ctrlY: number;
  toX: number;
  toY: number;
  flightT: number;
  flightDur: number;
  fromRgb: Rgb;
  toRgb: Rgb;
  trail: Point2D[];
  entryAlpha: number;
  pulseAlpha: number;
  pulseColor: Rgb;
  launchFlash: number;
  adoptPct: number;
}

interface BubbleParticle {
  type: EventType;
  rgb: Rgb;
  priority: boolean;
  x: number;
  y: number;
  vy: number;
  swayAmp: number;
  swayFreq: number;
  phase: number;
  age: number;
  dur: number;
  size: number;
}

interface FadingTrail {
  pts: Point2D[];
  fromRgb: Rgb;
  toRgb: Rgb;
  age: number;
  dur: number;
}

interface Shockwave {
  x: number;
  y: number;
  r: number;
  maxR: number;
  age: number;
  dur: number;
  rgb: Rgb;
  ring2: boolean;
  label: string;
}

interface CameraState {
  fitScale: number;
  fitTx: number;
  fitTy: number;
  scale: number;
  tx: number;
  ty: number;
  targetScale: number;
  targetTx: number;
  targetTy: number;
  initialized: boolean;
}

interface CanvasMetrics {
  w: number;
  h: number;
  dpr: number;
}

interface LabelCandidate {
  n: NodeState;
  sx: number;
  sy: number;
  priority: number;
  isFollowed: boolean;
  isHovered: boolean;
}

interface StreamPlotBounds {
  padLeft: number;
  plotW: number;
  topRailH: number;
  plotTop: number;
  plotBottom: number;
  plotH: number;
  bottomAxisH: number;
}

interface StreamLayer {
  stageKey: StageKey;
  upper: Point2D[];
  lower: Point2D[];
  rgb: Rgb;
}

interface AppState {
  start: string;
  end: string;
  category: string;
  followedId: number | null;
  showTrails: boolean;
  showHalos: boolean;
}

interface DomRefs {
  loadingEl: HTMLElement;
  loadingTextEl: HTMLElement;
  stageRoot: HTMLElement;
  archPane: HTMLElement;
  archCanvas: HTMLCanvasElement;
  archCtx: CanvasRenderingContext2D;
  streamPane: HTMLElement;
  streamCanvas: HTMLCanvasElement;
  streamCtx: CanvasRenderingContext2D;
  milestoneBadgeEl: HTMLElement;
  featureTimelineEl: HTMLElement;
  zoomReadoutEl: HTMLElement;
  streamHoverEl: HTMLElement;
}

interface PlacedSlotSeed {
  f: Feature;
  x: number;
  y: number;
  padR: number;
}

// ---------------------------------------------------------------------------
// Constants & Canonical Archipelago World Geometry
// ---------------------------------------------------------------------------

const WORLD_W = 1280;
const WORLD_H = 600;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const MAX_BUBBLES = 420;
const MAX_FADING_TRAILS = 180;

const STAGE_INCUBATING: StageKey = "incubating";
const STAGE_PROTOTYPE: StageKey = "prototype";
const STAGE_ORIGIN_TRIAL: StageKey = "origin_trial";
const STAGE_SHIPPING: StageKey = "shipping";
const STAGE_SHIPPED: StageKey = "shipped";

const CLS_INSPECTOR_OPEN = "inspector-open";
const CLS_VISIBLE = "visible";
const CLS_HIDDEN = "hidden";
const CLS_ACTIVE = "active";
const CLS_PANNING = "panning";
const CLS_HOVERING_NODE = "hovering-node";
const ATTR_ARIA_PRESSED = "aria-pressed";
const SCRUB_HINT_TEXT = "Click or drag strip to scrub";
const EV_POINTER_DOWN = "pointerdown";
const EV_POINTER_MOVE = "pointermove";
const EV_POINTER_UP = "pointerup";
const EV_POINTER_CANCEL = "pointercancel";

const FONT_MONO_9_5 = '500 9.5px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace';
const FONT_MONO_9_5_BOLD = '700 9.5px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace';
const FONT_MONO_10 = '600 10px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace';
const FONT_MONO_10_MED = '500 10px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace';
const FONT_MONO_10_5 = '600 10.5px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace';
const FONT_MONO_12_BOLD = '700 12px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace';
const FONT_SANS_10_5 = '500 10.5px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const FONT_SANS_10_5_BOLD = '700 10.5px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const FONT_SANS_11_BOLD = '700 11px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const FONT_SANS_11_5_BOLD = '700 11.5px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

const STAGE_RGB: Record<StageKey, Rgb> = {
  incubating: [100, 116, 139],
  prototype: [56, 189, 248],
  origin_trial: [245, 158, 11],
  shipping: [251, 113, 133],
  shipped: [16, 185, 129],
};

const EVENT_RGB: Record<EventType, Rgb> = {
  lgtm: [52, 211, 153],
  gate_review: [125, 211, 252],
  blink_dev: [34, 211, 238],
  github_issue: [251, 191, 36],
  github_comment: [245, 158, 11],
};

const COLOR_MINT_GLINT: Rgb = [236, 253, 245];
const COLOR_EMERALD_LIGHT: Rgb = [52, 211, 153];
const COLOR_EMERALD_FLASH: Rgb = [110, 231, 183];
const COLOR_WHITE: Rgb = [255, 255, 255];

const STREAM_STACK_ORDER: readonly StageKey[] = [
  STAGE_SHIPPED,
  STAGE_SHIPPING,
  STAGE_ORIGIN_TRIAL,
  STAGE_PROTOTYPE,
  STAGE_INCUBATING,
];

function buildOrganicRing(cx: number, cy: number, radius: number, seed: number, steps = 84): Point2D[] {
  const pts: Point2D[] = [];
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    const wobble =
      1 + 0.028 * Math.sin(3 * a + seed) + 0.018 * Math.cos(5 * a - seed * 1.6) + 0.01 * Math.sin(7 * a + seed * 0.7);
    const rr = radius * wobble;
    pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]);
  }
  return pts;
}

function makeIsland(
  id: StageKey,
  title: string,
  subtitle: string,
  x: number,
  y: number,
  r: number,
  seed: number,
): IslandDef {
  return {
    id,
    title,
    subtitle,
    x,
    y,
    r,
    seed,
    rgb: STAGE_RGB[id],
    color: STAGE_META[id].color,
    ringInner: buildOrganicRing(x, y, r, seed),
    ringShelf: buildOrganicRing(x, y, r * 1.1, seed + 0.25),
    ringOuter: buildOrganicRing(x, y, r * 1.21, seed + 0.5),
  };
}

const ISLAND_DEFS: readonly IslandDef[] = [
  makeIsland(STAGE_INCUBATING, "INCUBATING", "Early proposals", 132, 338, 86, 0.7),
  makeIsland(STAGE_PROTOTYPE, "PROTOTYPE · I2P", "Behind flag / Dev Trial", 366, 346, 100, 2.1),
  makeIsland(STAGE_ORIGIN_TRIAL, "ORIGIN TRIAL · I2E", "Detour experimentation", 586, 146, 82, 4.3),
  makeIsland(STAGE_SHIPPING, "INTENT TO SHIP · I2S", "API Owner review", 780, 346, 96, 1.5),
  makeIsland(STAGE_SHIPPED, "SHIPPED", "Stable bay + adoption", 1094, 316, 160, 3.4),
];

const ISLAND_BY_ID = new Map<StageKey, IslandDef>(ISLAND_DEFS.map((isl) => [isl.id, isl]));

// ---------------------------------------------------------------------------
// Math & Geometry Helpers
// ---------------------------------------------------------------------------

function rgba(rgb: Rgb, a: number): string {
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a.toFixed(3)})`;
}

function lerpRgb(c1: Rgb, c2: Rgb, t: number): Rgb {
  return [
    Math.round(c1[0] + (c2[0] - c1[0]) * t),
    Math.round(c1[1] + (c2[1] - c1[1]) * t),
    Math.round(c1[2] + (c2[2] - c1[2]) * t),
  ];
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function quadPoint(ax: number, ay: number, cx: number, cy: number, bx: number, by: number, t: number): Point2D {
  const mt = 1 - t;
  return [mt * mt * ax + 2 * mt * t * cx + t * t * bx, mt * mt * ay + 2 * mt * t * cy + t * t * by];
}

function quadTangent(ax: number, ay: number, cx: number, cy: number, bx: number, by: number, t: number): number {
  const dx = 2 * (1 - t) * (cx - ax) + 2 * t * (bx - cx);
  const dy = 2 * (1 - t) * (cy - ay) + 2 * t * (by - cy);
  return Math.atan2(dy, dx);
}

function computeConduitGeometry(fromId: StageKey, toId: StageKey, bend = 0, labelT = 0.5): ConduitGeom | null {
  const a = ISLAND_BY_ID.get(fromId);
  const b = ISLAND_BY_ID.get(toId);
  if (!a || !b) return null;

  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dist = Math.hypot(dx, dy) || 1;
  const nx = -(dy / dist);
  const ny = dx / dist;

  const midX = (a.x + b.x) * 0.5 + nx * bend;
  const midY = (a.y + b.y) * 0.5 + ny * bend;

  const aAngle = Math.atan2(midY - a.y, midX - a.x);
  const bAngle = Math.atan2(midY - b.y, midX - b.x);

  const sx = a.x + Math.cos(aAngle) * (a.r + 3);
  const sy = a.y + Math.sin(aAngle) * (a.r + 3);
  const ex = b.x + Math.cos(bAngle) * (b.r + 3);
  const ey = b.y + Math.sin(bAngle) * (b.r + 3);

  const [labelX, labelY] = quadPoint(sx, sy, midX, midY, ex, ey, labelT);
  const endAngle = quadTangent(sx, sy, midX, midY, ex, ey, 0.96);

  return { sx, sy, cx: midX, cy: midY, ex, ey, labelX, labelY, endAngle, nx, ny };
}

function makeConduit(from: StageKey, to: StageKey, bend: number, labelT = 0.5, label?: string): ConduitDef {
  return {
    key: `${from}->${to}`,
    from,
    to,
    bend,
    labelT,
    label,
    geom: computeConduitGeometry(from, to, bend, labelT),
  };
}

const PRIMARY_CONDUITS: readonly ConduitDef[] = [
  makeConduit(STAGE_INCUBATING, STAGE_PROTOTYPE, 20, 0.5, "I2P"),
  makeConduit(STAGE_PROTOTYPE, STAGE_ORIGIN_TRIAL, -46, 0.56, "OT"),
  makeConduit(STAGE_ORIGIN_TRIAL, STAGE_SHIPPING, -46, 0.36, "I2S"),
  makeConduit(STAGE_PROTOTYPE, STAGE_SHIPPING, 66, 0.5, "Direct I2S"),
  makeConduit(STAGE_SHIPPING, STAGE_SHIPPED, -12, 0.5, "Ship"),
];

const SECONDARY_CONDUITS: readonly ConduitDef[] = [
  makeConduit(STAGE_INCUBATING, STAGE_ORIGIN_TRIAL, -88),
  makeConduit(STAGE_INCUBATING, STAGE_SHIPPING, 310),
  makeConduit(STAGE_PROTOTYPE, STAGE_SHIPPED, 245),
  makeConduit(STAGE_ORIGIN_TRIAL, STAGE_SHIPPED, -82),
  makeConduit(STAGE_INCUBATING, STAGE_SHIPPED, 360),
];

const CONDUIT_META_MAP = new Map<string, ConduitDef>(
  [...PRIMARY_CONDUITS, ...SECONDARY_CONDUITS].map((c) => [c.key, c]),
);

function hash01(n: number): number {
  let x = n ^ 61 ^ (n >>> 16);
  x = x + (x << 3);
  x = x ^ (x >>> 4);
  x = Math.imul(x, 0x27d4eb2d);
  x = x ^ (x >>> 15);
  return (x >>> 0) / 4294967296;
}

function formatShortMonthDay(ms: number): string {
  return new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

function formatMonthOnly(ms: number): string {
  return new Date(ms).toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
}

function truncateText(str: string, maxLen: number): string {
  if (!str) return "";
  return str.length <= maxLen ? str : `${str.slice(0, maxLen - 1)}…`;
}

function emptyStageCounts(): Record<StageKey, number> {
  return { incubating: 0, prototype: 0, origin_trial: 0, shipping: 0, shipped: 0 };
}

function worldToScreen(cam: CameraState, wx: number, wy: number): Point2D {
  return [wx * cam.scale + cam.tx, wy * cam.scale + cam.ty];
}

function screenToWorld(cam: CameraState, sx: number, sy: number): Point2D {
  return [(sx - cam.tx) / cam.scale, (sy - cam.ty) / cam.scale];
}

function getRelativeZoom(cam: CameraState): number {
  return cam.fitScale > 0 ? cam.scale / cam.fitScale : 1;
}

// ---------------------------------------------------------------------------
// Deterministic Organic Phyllotaxis + Category-Sector Packing per Island
// ---------------------------------------------------------------------------

function groupMembersByCategory(members: readonly Feature[]): { cat: string; items: Feature[] }[] {
  const groups: { cat: string; items: Feature[] }[] = [];
  for (const f of members) {
    const cat = f.category || "Miscellaneous";
    const last = groups[groups.length - 1];
    if (!last || last.cat !== cat) {
      groups.push({ cat, items: [f] });
    } else {
      last.items.push(f);
    }
  }
  return groups;
}

function relaxPair(a: PlacedSlotSeed, b: PlacedSlotSeed): void {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const minD = a.padR + b.padR;
  const d2 = dx * dx + dy * dy;
  if (d2 >= minD * minD) return;
  const d = Math.sqrt(d2) || 0.01;
  const push = (minD - d) * 0.42;
  const ux = dx / d;
  const uy = dy / d;
  a.x -= ux * push;
  a.y -= uy * push;
  b.x += ux * push;
  b.y += uy * push;
}

function relaxIslandPlacements(placed: PlacedSlotSeed[], usableR: number, iters: number): void {
  for (let step = 0; step < iters; step++) {
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        relaxPair(placed[i], placed[j]);
      }
    }
    for (const a of placed) {
      const maxR = usableR - a.padR * 0.45;
      const d = Math.hypot(a.x, a.y);
      if (d > maxR && d > 0) {
        const k = maxR / d;
        a.x *= k;
        a.y *= k;
      }
    }
  }
}

function seedIslandPlacements(isl: IslandDef, members: readonly Feature[], usableR: number): PlacedSlotSeed[] {
  const groups = groupMembersByCategory(members);
  const totalN = members.length;
  const placed: PlacedSlotSeed[] = [];
  let angleCursor = -Math.PI * 0.85 + isl.seed * 0.4;

  for (const g of groups) {
    const span = (g.items.length / totalN) * Math.PI * 2;
    const count = g.items.length;
    const wedgePad = Math.min(0.14, span * 0.12);
    const innerSpan = Math.max(0.02, span - wedgePad * 2);

    for (let i = 0; i < count; i++) {
      const f = g.items[i];
      const radialFrac = Math.sqrt((i + 0.55) / (count + 0.5));
      const r = usableR * (0.12 + 0.85 * radialFrac);
      const goldenPhase = ((i * GOLDEN_ANGLE) % (Math.PI * 2)) / (Math.PI * 2);
      const theta = angleCursor + wedgePad + goldenPhase * innerSpan;

      const baseNodeR = 2.9 + Math.min(2.6, Math.log1p(f.counts.totalActivity) * 0.52);
      const peakPct = f.adoption?.peakPct ?? 0;
      const adoptPad = isl.id === STAGE_SHIPPED && peakPct > 0 ? Math.min(4.2, Math.log10(1 + peakPct * 25) * 1.8) : 0;

      placed.push({
        f,
        x: Math.cos(theta) * r,
        y: Math.sin(theta) * r,
        padR: baseNodeR + adoptPad + (totalN > 240 ? 2.1 : 3.2),
      });
    }
    angleCursor += span;
  }

  return placed;
}

function buildIslandSlots(
  features: readonly Feature[],
  categories: readonly string[],
): Map<number, Map<StageKey, SlotPos>> {
  const catOrder = new Map<string, number>(categories.map((c, idx) => [c, idx]));
  const slotsByFeature = new Map<number, Map<StageKey, SlotPos>>();
  for (const f of features) {
    slotsByFeature.set(f.id, new Map<StageKey, SlotPos>());
  }

  for (const isl of ISLAND_DEFS) {
    const members = features.filter((f) => f.stages.some((s) => s.stage === isl.id) || f.currentStage === isl.id);
    if (!members.length) continue;

    members.sort((a, b) => {
      const ca = catOrder.get(a.category) ?? 999;
      const cb = catOrder.get(b.category) ?? 999;
      if (ca !== cb) return ca - cb;
      const aa = (a.adoption?.peakPct ?? 0) * 100 + a.counts.totalActivity;
      const ab = (b.adoption?.peakPct ?? 0) * 100 + b.counts.totalActivity;
      if (ab !== aa) return ab - aa;
      return a.id - b.id;
    });

    const usableR = isl.r * 0.84;
    const placed = seedIslandPlacements(isl, members, usableR);
    relaxIslandPlacements(placed, usableR, members.length > 260 ? 10 : 14);

    for (const p of placed) {
      slotsByFeature.get(p.f.id)?.set(isl.id, { x: isl.x + p.x, y: isl.y + p.y });
    }
  }

  return slotsByFeature;
}

// ---------------------------------------------------------------------------
// Canvas Drawing Helpers (Archipelago + Overlays)
// ---------------------------------------------------------------------------

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

function traceClosedPoly(ctx: CanvasRenderingContext2D, pts: readonly Point2D[]): void {
  if (!pts.length) return;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) {
    ctx.lineTo(pts[i][0], pts[i][1]);
  }
  ctx.closePath();
}

function drawCometTrail(
  ctx: CanvasRenderingContext2D,
  pts: readonly Point2D[],
  fromRgb: Rgb,
  toRgb: Rgb,
  masterAlpha: number,
  relZoom: number,
): void {
  if (pts.length < 2 || masterAlpha <= 0.01) return;
  ctx.lineCap = "round";
  const lastIdx = pts.length - 1;
  const zoomDiv = Math.max(0.85, Math.sqrt(relZoom));
  for (let i = 1; i < pts.length; i++) {
    const t = i / lastIdx;
    const rgb = lerpRgb(fromRgb, toRgb, t);
    ctx.beginPath();
    ctx.moveTo(pts[i - 1][0], pts[i - 1][1]);
    ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.strokeStyle = rgba(rgb, t * t * 0.72 * masterAlpha);
    ctx.lineWidth = (0.7 + t * 2.6) / zoomDiv;
    ctx.stroke();
  }
}

function drawBackgroundGrid(
  ctx: CanvasRenderingContext2D,
  cam: CameraState,
  archSize: CanvasMetrics,
  relZoom: number,
): void {
  ctx.fillStyle = "rgba(148, 163, 184, 0.075)";
  const gridStep = 40;
  const dotSize = Math.max(0.8, 1.1 / Math.sqrt(relZoom));
  const [wx0, wy0] = screenToWorld(cam, 0, 0);
  const [wx1, wy1] = screenToWorld(cam, archSize.w, archSize.h);
  const gx0 = Math.floor(Math.max(-160, wx0) / gridStep) * gridStep;
  const gx1 = Math.ceil(Math.min(WORLD_W + 160, wx1) / gridStep) * gridStep;
  const gy0 = Math.floor(Math.max(-120, wy0) / gridStep) * gridStep;
  const gy1 = Math.ceil(Math.min(WORLD_H + 120, wy1) / gridStep) * gridStep;
  for (let gx = gx0; gx <= gx1; gx += gridStep) {
    for (let gy = gy0; gy <= gy1; gy += gridStep) {
      ctx.fillRect(gx, gy, dotSize, dotSize);
    }
  }
}

function drawSecondaryConduits(
  ctx: CanvasRenderingContext2D,
  cumTransitions: ReadonlyMap<string, number>,
  animClockSec: number,
): void {
  for (const c of SECONDARY_CONDUITS) {
    const cnt = cumTransitions.get(c.key) ?? 0;
    if (cnt <= 0 || !c.geom) continue;
    const g = c.geom;
    const grad = ctx.createLinearGradient(g.sx, g.sy, g.ex, g.ey);
    grad.addColorStop(0, rgba(STAGE_RGB[c.from], 0.2));
    grad.addColorStop(1, rgba(STAGE_RGB[c.to], 0.25));

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(g.sx, g.sy);
    ctx.quadraticCurveTo(g.cx, g.cy, g.ex, g.ey);
    ctx.strokeStyle = grad;
    ctx.lineWidth = Math.min(6, 1.2 + Math.sqrt(cnt) * 0.55);
    ctx.setLineDash([3, 7]);
    ctx.lineDashOffset = -animClockSec * 14;
    ctx.stroke();
    ctx.restore();
  }
}

function drawPrimaryConduits(
  ctx: CanvasRenderingContext2D,
  cumTransitions: ReadonlyMap<string, number>,
  maxPrimaryFlow: number,
  animClockSec: number,
  hasFollow: boolean,
): void {
  const dimMul = hasFollow ? 0.55 : 1.0;

  for (const c of PRIMARY_CONDUITS) {
    if (!c.geom) continue;
    const g = c.geom;
    const cnt = cumTransitions.get(c.key) ?? 0;
    const ratio = Math.min(1, cnt / maxPrimaryFlow);
    const ribbonW = cnt > 0 ? 2.6 + Math.sqrt(ratio) * 19.5 : 1.6;
    const fromRgb = STAGE_RGB[c.from];
    const toRgb = STAGE_RGB[c.to];

    const grad = ctx.createLinearGradient(g.sx, g.sy, g.ex, g.ey);
    grad.addColorStop(0, rgba(fromRgb, (cnt > 0 ? 0.16 : 0.06) * dimMul));
    grad.addColorStop(1, rgba(toRgb, (cnt > 0 ? 0.26 : 0.09) * dimMul));

    ctx.beginPath();
    ctx.moveTo(g.sx, g.sy);
    ctx.quadraticCurveTo(g.cx, g.cy, g.ex, g.ey);
    ctx.strokeStyle = grad;
    ctx.lineWidth = ribbonW;
    ctx.lineCap = "round";
    ctx.stroke();

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(g.sx, g.sy);
    ctx.quadraticCurveTo(g.cx, g.cy, g.ex, g.ey);
    ctx.strokeStyle = rgba(toRgb, (cnt > 0 ? 0.34 : 0.12) * dimMul);
    ctx.lineWidth = cnt > 0 ? 1.35 : 0.9;
    ctx.setLineDash([5, 11]);
    ctx.lineDashOffset = -animClockSec * (cnt > 0 ? 22 + ratio * 18 : 8);
    ctx.stroke();
    ctx.restore();

    const arrowSize = cnt > 0 ? 5.5 : 4;
    ctx.save();
    ctx.translate(g.ex, g.ey);
    ctx.rotate(g.endAngle);
    ctx.beginPath();
    ctx.moveTo(-arrowSize * 1.4, -arrowSize * 0.72);
    ctx.lineTo(0, 0);
    ctx.lineTo(-arrowSize * 1.4, arrowSize * 0.72);
    ctx.strokeStyle = rgba(toRgb, (cnt > 0 ? 0.65 : 0.25) * dimMul);
    ctx.lineWidth = 1.4;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.stroke();
    ctx.restore();
  }
}

function drawIslands(ctx: CanvasRenderingContext2D): void {
  for (const isl of ISLAND_DEFS) {
    const rgb = isl.rgb;

    traceClosedPoly(ctx, isl.ringOuter);
    ctx.strokeStyle = rgba(rgb, 0.075);
    ctx.lineWidth = 1;
    ctx.stroke();

    traceClosedPoly(ctx, isl.ringShelf);
    ctx.strokeStyle = rgba(rgb, 0.13);
    ctx.lineWidth = 1;
    ctx.stroke();

    const radGrad = ctx.createRadialGradient(isl.x, isl.y - isl.r * 0.14, isl.r * 0.08, isl.x, isl.y, isl.r * 1.04);
    radGrad.addColorStop(0, rgba(rgb, 0.145));
    radGrad.addColorStop(0.65, rgba(rgb, 0.075));
    radGrad.addColorStop(1, rgba(rgb, 0.025));

    traceClosedPoly(ctx, isl.ringInner);
    ctx.fillStyle = radGrad;
    ctx.fill();
    ctx.strokeStyle = rgba(rgb, 0.36);
    ctx.lineWidth = 1.35;
    ctx.stroke();

    ctx.strokeStyle = rgba(rgb, 0.26);
    ctx.lineWidth = 1;
    for (let k = 0; k < 4; k++) {
      const ang = k * (Math.PI * 0.5);
      const r0 = isl.r * 0.91;
      const r1 = isl.r * 0.98;
      ctx.beginPath();
      ctx.moveTo(isl.x + Math.cos(ang) * r0, isl.y + Math.sin(ang) * r0);
      ctx.lineTo(isl.x + Math.cos(ang) * r1, isl.y + Math.sin(ang) * r1);
      ctx.stroke();
    }
  }
}

function drawShockwaves(ctx: CanvasRenderingContext2D, shockwaves: readonly Shockwave[]): void {
  for (const sw of shockwaves) {
    const p = sw.age / sw.dur;
    const alpha = Math.pow(1 - p, 1.5);
    ctx.beginPath();
    ctx.arc(sw.x, sw.y, sw.r, 0, Math.PI * 2);
    ctx.strokeStyle = rgba(sw.rgb, alpha * 0.78);
    ctx.lineWidth = 2.6 * (1 - p * 0.45);
    ctx.stroke();

    if (sw.ring2 && sw.r > 24) {
      ctx.beginPath();
      ctx.arc(sw.x, sw.y, sw.r * 0.84, 0, Math.PI * 2);
      ctx.strokeStyle = rgba(sw.rgb, alpha * 0.35);
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
  }
}

function drawFollowedPath(
  ctx: CanvasRenderingContext2D,
  fNode: NodeState,
  tMs: number,
  relZoom: number,
  animClockSec: number,
): void {
  const stages = fNode.feature.stages;
  const invSqrtZoom = 1 / Math.sqrt(relZoom);

  for (let i = 1; i < stages.length; i++) {
    const prev = stages[i - 1];
    const cur = stages[i];
    const pSlot = fNode.slots.get(prev.stage) ?? ISLAND_BY_ID.get(prev.stage);
    const cSlot = fNode.slots.get(cur.stage) ?? ISLAND_BY_ID.get(cur.stage);
    if (!pSlot || !cSlot) continue;

    const conduit = CONDUIT_META_MAP.get(`${prev.stage}->${cur.stage}`);
    const dx = cSlot.x - pSlot.x;
    const dy = cSlot.y - pSlot.y;
    const dist = Math.hypot(dx, dy) || 1;
    const nx = -(dy / dist);
    const ny = dx / dist;
    const bend = (conduit ? conduit.bend : -42) + (fNode.seed - 0.5) * 34;
    const cx = (pSlot.x + cSlot.x) * 0.5 + nx * bend;
    const cy = (pSlot.y + cSlot.y) * 0.5 + ny * bend;

    const isCompleted = cur.tMs <= tMs;
    const toRgb = STAGE_RGB[cur.stage];

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(pSlot.x, pSlot.y);
    ctx.quadraticCurveTo(cx, cy, cSlot.x, cSlot.y);
    if (isCompleted) {
      ctx.strokeStyle = rgba(toRgb, 0.25);
      ctx.lineWidth = 6.5 * invSqrtZoom;
      ctx.stroke();
      ctx.strokeStyle = rgba(toRgb, 0.92);
      ctx.lineWidth = 2.0 * invSqrtZoom;
      ctx.stroke();
    } else {
      ctx.strokeStyle = rgba(toRgb, 0.48);
      ctx.lineWidth = 1.6 * invSqrtZoom;
      ctx.setLineDash([5, 6]);
      ctx.lineDashOffset = -animClockSec * 16;
      ctx.stroke();
    }
    ctx.restore();
  }

  for (const s of stages) {
    const slot = fNode.slots.get(s.stage);
    if (!slot) continue;
    const sRgb = STAGE_RGB[s.stage];
    const reached = s.tMs <= tMs;
    ctx.beginPath();
    ctx.arc(slot.x, slot.y, 7 * invSqrtZoom, 0, Math.PI * 2);
    ctx.strokeStyle = rgba(sRgb, reached ? 0.85 : 0.4);
    ctx.lineWidth = 1.5 * invSqrtZoom;
    ctx.stroke();
  }
}

function drawAdoptionHalos(
  ctx: CanvasRenderingContext2D,
  nodes: readonly NodeState[],
  followedId: number | null,
  hoveredNode: NodeState | null,
  hasFollow: boolean,
  relZoom: number,
): void {
  const invSqrtZoom = 1 / Math.sqrt(relZoom);
  for (const n of nodes) {
    if (n.stage !== STAGE_SHIPPED || n.adoptPct <= 0 || n.flying) continue;
    const isFocus = n.feature.id === followedId || n === hoveredNode;
    const dim = hasFollow && !isFocus ? 0.36 : 1.0;
    const hScale = Math.log10(1 + n.adoptPct * 25);
    const rInner = n.baseRadius + 1.8 + hScale * 2.8;
    const rOuter = n.baseRadius + 3.2 + hScale * 4.8;

    ctx.beginPath();
    ctx.arc(n.x, n.y, rOuter, 0, Math.PI * 2);
    ctx.fillStyle = rgba(STAGE_RGB.shipped, (0.045 + Math.min(0.085, hScale * 0.028)) * dim);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(n.x, n.y, rInner, 0, Math.PI * 2);
    ctx.strokeStyle = rgba(COLOR_EMERALD_LIGHT, (0.46 + Math.min(0.28, hScale * 0.09)) * dim);
    ctx.lineWidth = (isFocus ? 1.45 : 0.85) * invSqrtZoom;
    ctx.stroke();

    if (n.adoptPct >= 0.25) {
      ctx.beginPath();
      ctx.arc(n.x, n.y, rOuter, 0, Math.PI * 2);
      ctx.strokeStyle = rgba(STAGE_RGB.shipped, 0.3 * dim);
      ctx.lineWidth = 0.8 * invSqrtZoom;
      ctx.stroke();
    }
  }
}

function nodeRadiusScale(isFollowed: boolean, isHovered: boolean): number {
  if (isFollowed) return 1.35;
  if (isHovered) return 1.25;
  return 1;
}

function drawStaticNode(
  ctx: CanvasRenderingContext2D,
  n: NodeState,
  stage: StageKey,
  isFollowed: boolean,
  isHovered: boolean,
  hasFollow: boolean,
  invSqrtZoom: number,
): void {
  const dim = hasFollow && !isFollowed && !isHovered ? 0.36 : 1.0;
  const alpha = n.entryAlpha * dim;
  const rgb = STAGE_RGB[stage];
  const r = n.baseRadius * (0.75 + 0.25 * n.entryAlpha) * nodeRadiusScale(isFollowed, isHovered);

  if (n.pulseAlpha > 0.02) {
    ctx.beginPath();
    ctx.arc(n.x, n.y, r + (1 - n.pulseAlpha) * 11 + 2, 0, Math.PI * 2);
    ctx.strokeStyle = rgba(n.pulseColor, n.pulseAlpha * 0.72 * dim);
    ctx.lineWidth = 1.4 * invSqrtZoom;
    ctx.stroke();
  }

  if (n.launchFlash > 0.02) {
    ctx.beginPath();
    ctx.arc(n.x, n.y, r + (1 - n.launchFlash) * 16 + 3, 0, Math.PI * 2);
    ctx.fillStyle = rgba(COLOR_EMERALD_FLASH, n.launchFlash * 0.28);
    ctx.fill();
  }

  ctx.beginPath();
  ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
  ctx.fillStyle = rgba(rgb, (n.adoptPct > 0 ? 0.96 : 0.86) * alpha);
  ctx.fill();

  const hasGlint = n.adoptPct > 0 || n.pulseAlpha > 0.25 || isFollowed || isHovered;
  if (hasGlint) {
    ctx.beginPath();
    ctx.arc(n.x, n.y, r * 0.45, 0, Math.PI * 2);
    ctx.fillStyle = rgba(COLOR_MINT_GLINT, (n.adoptPct > 0 ? 0.88 : 0.7) * alpha);
    ctx.fill();
  }

  if (isHovered && !isFollowed) {
    ctx.beginPath();
    ctx.arc(n.x, n.y, r + 4.2 * invSqrtZoom, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(241, 245, 249, 0.92)";
    ctx.lineWidth = 1.4 * invSqrtZoom;
    ctx.stroke();
  }
}

function drawStaticNodes(
  ctx: CanvasRenderingContext2D,
  nodes: readonly NodeState[],
  followedId: number | null,
  hoveredNode: NodeState | null,
  hasFollow: boolean,
  relZoom: number,
): NodeState[] {
  const flyingNodes: NodeState[] = [];
  const invSqrtZoom = 1 / Math.sqrt(relZoom);

  for (const n of nodes) {
    if (!n.stage) continue;
    if (n.flying) {
      flyingNodes.push(n);
      continue;
    }
    drawStaticNode(ctx, n, n.stage, n.feature.id === followedId, n === hoveredNode, hasFollow, invSqrtZoom);
  }

  return flyingNodes;
}

function drawFlyingNodes(
  ctx: CanvasRenderingContext2D,
  flyingNodes: readonly NodeState[],
  followedId: number | null,
  hasFollow: boolean,
  showTrails: boolean,
  relZoom: number,
): void {
  for (const n of flyingNodes) {
    const isFollowed = n.feature.id === followedId;
    const dim = hasFollow && !isFollowed ? 0.45 : 1.0;

    if (showTrails && n.trail.length > 1) {
      drawCometTrail(ctx, n.trail, n.fromRgb, n.toRgb, dim, relZoom);
    }

    const rgb = lerpRgb(n.fromRgb, n.toRgb, n.flightT);
    const r = n.baseRadius * (isFollowed ? 1.45 : 1.18);

    ctx.beginPath();
    ctx.arc(n.x, n.y, r * 2.3, 0, Math.PI * 2);
    ctx.fillStyle = rgba(rgb, 0.24 * dim);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
    ctx.fillStyle = rgba(rgb, 0.96 * dim);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(n.x, n.y, r * 0.5, 0, Math.PI * 2);
    ctx.fillStyle = rgba(COLOR_WHITE, 0.9 * dim);
    ctx.fill();
  }
}

function drawTargetReticle(ctx: CanvasRenderingContext2D, fn: NodeState, relZoom: number, animClockSec: number): void {
  if (!fn.stage) return;
  const invSqrtZoom = 1 / Math.sqrt(relZoom);
  const retR = (11.5 + Math.sin(animClockSec * 4.2) * 1.4) * invSqrtZoom;
  const arm = 4.5 * invSqrtZoom;

  ctx.save();
  ctx.translate(fn.x, fn.y);
  ctx.strokeStyle = "#38bdf8";
  ctx.lineWidth = 1.7 * invSqrtZoom;
  ctx.lineCap = "round";

  for (let q = 0; q < 4; q++) {
    ctx.save();
    ctx.rotate(q * Math.PI * 0.5 + Math.PI * 0.25);
    ctx.beginPath();
    ctx.moveTo(retR - arm, -retR * 0.45);
    ctx.lineTo(retR, -retR * 0.45);
    ctx.lineTo(retR, retR * 0.45);
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

function drawSingleBubble(
  ctx: CanvasRenderingContext2D,
  b: BubbleParticle,
  p: number,
  alpha: number,
  bx: number,
  sz: number,
  invSqrtZoom: number,
): void {
  const by = b.y;
  if (b.type === "lgtm") {
    ctx.beginPath();
    ctx.arc(bx, by, sz * (0.9 + p * 0.35), 0, Math.PI * 2);
    ctx.strokeStyle = rgba(b.rgb, alpha);
    ctx.lineWidth = 1.6 * invSqrtZoom;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(bx, by, sz * 0.28, 0, Math.PI * 2);
    ctx.fillStyle = rgba(COLOR_MINT_GLINT, alpha * 0.85);
    ctx.fill();
  } else if (b.type === "blink_dev") {
    ctx.beginPath();
    ctx.arc(bx, by, sz, 0, Math.PI * 2);
    ctx.fillStyle = rgba(b.rgb, alpha * 0.32);
    ctx.fill();
    ctx.strokeStyle = rgba(b.rgb, alpha * 0.92);
    ctx.lineWidth = 1.1 * invSqrtZoom;
    ctx.stroke();
  } else if (b.type === "github_issue" || b.type === "github_comment") {
    ctx.beginPath();
    ctx.moveTo(bx, by - sz * 1.25);
    ctx.lineTo(bx + sz * 0.9, by);
    ctx.lineTo(bx, by + sz * 1.25);
    ctx.lineTo(bx - sz * 0.9, by);
    ctx.closePath();
    ctx.fillStyle = rgba(b.rgb, alpha * 0.92);
    ctx.fill();
  } else {
    ctx.beginPath();
    ctx.arc(bx, by, sz * 0.78, 0, Math.PI * 2);
    ctx.fillStyle = rgba(b.rgb, alpha * 0.88);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(bx, by, sz * 1.45, 0, Math.PI * 2);
    ctx.strokeStyle = rgba(b.rgb, alpha * 0.35);
    ctx.lineWidth = 0.85 * invSqrtZoom;
    ctx.stroke();
  }
}

function drawBubbles(
  ctx: CanvasRenderingContext2D,
  liveBubbles: readonly BubbleParticle[],
  hasFollow: boolean,
  relZoom: number,
): void {
  const invSqrtZoom = 1 / Math.sqrt(relZoom);
  const sizeDiv = Math.max(0.85, Math.pow(relZoom, 0.35));

  for (const b of liveBubbles) {
    const p = b.age / b.dur;
    const alpha = Math.min(1, p * 5) * Math.pow(1 - p, 1.35) * (hasFollow && !b.priority ? 0.42 : 0.94);
    const bx = b.x + Math.sin(b.age * b.swayFreq + b.phase) * b.swayAmp;
    drawSingleBubble(ctx, b, p, alpha, bx, b.size / sizeDiv, invSqrtZoom);
  }
}

function drawConduitCounterPills(
  ctx: CanvasRenderingContext2D,
  cumTransitions: ReadonlyMap<string, number>,
  cam: CameraState,
  archSize: CanvasMetrics,
): void {
  ctx.font = FONT_MONO_10_5;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  for (const c of PRIMARY_CONDUITS) {
    if (!c.geom) continue;
    const cnt = cumTransitions.get(c.key) ?? 0;
    const [sx, sy] = worldToScreen(cam, c.geom.labelX, c.geom.labelY);
    if (sx < -40 || sx > archSize.w + 40 || sy < -30 || sy > archSize.h + 30) continue;

    const txt = String(cnt);
    const pw = Math.max(24, ctx.measureText(txt).width + 12);
    const ph = 18;
    const toRgb = STAGE_RGB[c.to];

    ctx.fillStyle = "rgba(9, 14, 24, 0.86)";
    roundRectPath(ctx, sx - pw * 0.5, sy - ph * 0.5, pw, ph, 9);
    ctx.fill();
    ctx.strokeStyle = rgba(toRgb, cnt > 0 ? 0.42 : 0.16);
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = cnt > 0 ? "#e2e8f0" : "#64748b";
    ctx.fillText(txt, sx, sy + 0.5);
  }
}

function drawIslandHeaders(
  ctx: CanvasRenderingContext2D,
  islandCounts: Readonly<Record<StageKey, number>>,
  adoptedShippedCount: number,
  cam: CameraState,
  archSize: CanvasMetrics,
  relZoom: number,
): void {
  for (const isl of ISLAND_DEFS) {
    const [hx, hy] = worldToScreen(cam, isl.x, isl.y - isl.r * 1.15);
    if (hx < -120 || hx > archSize.w + 120 || hy < -50 || hy > archSize.h + 50) continue;

    const countText = String(islandCounts[isl.id]);
    const extraText = isl.id === STAGE_SHIPPED && adoptedShippedCount > 0 ? ` · ${adoptedShippedCount} adopted` : "";

    ctx.font = FONT_SANS_11_BOLD;
    const titleW = ctx.measureText(isl.title).width;
    ctx.font = FONT_MONO_12_BOLD;
    const countW = ctx.measureText(countText).width;

    const headerY = Math.max(18, hy - 8);
    const totalW = 10 + titleW + 10 + countW + 14;
    ctx.fillStyle = "rgba(7, 11, 18, 0.72)";
    roundRectPath(ctx, hx - totalW * 0.5, headerY - 11, totalW, 22, 6);
    ctx.fill();
    ctx.strokeStyle = rgba(isl.rgb, 0.24);
    ctx.lineWidth = 1;
    ctx.stroke();

    const leftX = hx - totalW * 0.5 + 8;
    ctx.fillStyle = isl.color;
    ctx.fillRect(leftX, headerY - 3.5, 7, 7);

    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.font = FONT_SANS_10_5_BOLD;
    ctx.fillStyle = "#e2e8f0";
    ctx.fillText(isl.title, leftX + 12, headerY + 0.5);

    ctx.font = FONT_MONO_12_BOLD;
    ctx.fillStyle = isl.color;
    ctx.fillText(countText, leftX + 12 + titleW + 8, headerY + 0.5);

    if (extraText || relZoom >= 1.1) {
      ctx.textAlign = "center";
      ctx.font = FONT_MONO_10_MED;
      ctx.fillStyle = "#64748b";
      ctx.fillText(`${isl.subtitle}${extraText}`, hx, headerY + 18);
    }
  }
}

function collectLabelCandidates(
  nodes: readonly NodeState[],
  followedId: number | null,
  hoveredNode: NodeState | null,
  zoomedIn: boolean,
  cam: CameraState,
  archSize: CanvasMetrics,
): LabelCandidate[] {
  const candidates: LabelCandidate[] = [];

  for (const n of nodes) {
    if (!n.stage) continue;
    const isFollowed = n.feature.id === followedId;
    const isHovered = n === hoveredNode;

    if (!isFollowed && !isHovered && !zoomedIn) {
      const adoptBoost = n.adoptPct > 0 ? 18 + Math.log10(1 + n.adoptPct * 25) * 14 : 0;
      const pulseBoost = n.pulseAlpha > 0.55 ? 25 : 0;
      if (n.feature.counts.totalActivity + adoptBoost + pulseBoost < 26) continue;
    }

    const [sx, sy] = worldToScreen(cam, n.x, n.y);
    if (sx < -20 || sx > archSize.w + 20 || sy < 16 || sy > archSize.h - 16) continue;

    let priority =
      n.feature.counts.totalActivity * 1.2 +
      (n.adoptPct > 0 ? 30 + Math.log10(1 + n.adoptPct * 25) * 20 : 0) +
      (n.flying ? 18 : 0);
    if (isHovered) priority = 1e6;
    if (isFollowed) priority = 2e6;

    candidates.push({ n, sx, sy, priority, isFollowed, isHovered });
  }

  candidates.sort((a, b) => b.priority - a.priority);
  return candidates;
}

function hasBoxCollision(box: Box2D, placedBoxes: readonly Box2D[]): boolean {
  for (const b of placedBoxes) {
    if (box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1]) {
      return true;
    }
  }
  return false;
}

function buildReservedLabelBoxes(cam: CameraState, archSize: CanvasMetrics, hasFollow: boolean): Box2D[] {
  const boxes: Box2D[] = [];
  for (const isl of ISLAND_DEFS) {
    const [hx, hy] = worldToScreen(cam, isl.x, isl.y - isl.r * 1.15);
    const headerY = Math.max(18, hy - 8);
    boxes.push([hx - 98, headerY - 16, hx + 98, headerY + 26]);
  }
  for (const c of PRIMARY_CONDUITS) {
    if (!c.geom) continue;
    const [cx, cy] = worldToScreen(cam, c.geom.labelX, c.geom.labelY);
    boxes.push([cx - 22, cy - 13, cx + 22, cy + 13]);
  }
  if (hasFollow) {
    boxes.push([8, 4, 340, 48]);
    boxes.push([8, archSize.h - 118, 520, archSize.h]);
  }
  return boxes;
}

function labelBorderColor(cand: LabelCandidate, stRgb: Rgb): string {
  if (cand.isFollowed) return "rgba(56, 189, 248, 0.72)";
  return rgba(stRgb, cand.isHovered ? 0.65 : 0.24);
}

function tryPlaceSemanticLabel(
  ctx: CanvasRenderingContext2D,
  cand: LabelCandidate,
  zoomedIn: boolean,
  effectiveRight: number,
  camScale: number,
  placedBoxes: Box2D[],
  seenOverviewPrefixes: Set<string>,
): boolean {
  const isPriority = cand.isFollowed || cand.isHovered;
  const f = cand.n.feature;
  const prefix = f.name.slice(0, 16).toLowerCase();
  if (!zoomedIn && !isPriority && seenOverviewPrefixes.has(prefix)) return false;

  const showAdopt = (zoomedIn || isPriority) && cand.n.adoptPct > 0;
  const adoptSuffix = showAdopt ? ` · ${formatPct(cand.n.adoptPct)}` : "";
  const maxNameLen = zoomedIn || cand.isFollowed ? 28 : 22;
  const label = `${truncateText(f.name, maxNameLen)}${adoptSuffix}`;

  ctx.font = isPriority ? FONT_SANS_11_5_BOLD : FONT_SANS_10_5;
  const boxW = ctx.measureText(label).width + 12;
  const boxH = 18;
  const offsetX = cand.n.baseRadius * camScale + 7;

  if (!isPriority && cand.sx > effectiveRight - 6) return false;
  let lx = cand.sx + offsetX;
  if (lx + boxW > effectiveRight) lx = cand.sx - offsetX - boxW;
  if (!isPriority && (lx < 8 || lx + boxW > effectiveRight)) return false;

  const ly = cand.sy - boxH * 0.5;
  const box: Box2D = [lx - 2, ly - 2, lx + boxW + 2, ly + boxH + 2];
  if (!isPriority && hasBoxCollision(box, placedBoxes)) return false;

  placedBoxes.push(box);
  if (!isPriority) seenOverviewPrefixes.add(prefix);

  const stage = cand.n.stage ?? STAGE_INCUBATING;
  ctx.fillStyle = cand.isFollowed ? "rgba(12, 24, 42, 0.94)" : "rgba(8, 13, 22, 0.82)";
  roundRectPath(ctx, lx, ly, boxW, boxH, 4);
  ctx.fill();
  ctx.strokeStyle = labelBorderColor(cand, STAGE_RGB[stage]);
  ctx.lineWidth = cand.isFollowed ? 1.2 : 0.85;
  ctx.stroke();

  ctx.fillStyle = isPriority ? "#f8fafc" : "#cbd5e1";
  ctx.fillText(label, lx + 6, ly + boxH * 0.5 + 0.5);
  return true;
}

function drawSemanticLabels(
  ctx: CanvasRenderingContext2D,
  nodes: readonly NodeState[],
  followedId: number | null,
  hoveredNode: NodeState | null,
  hasFollow: boolean,
  inspectorOpen: boolean,
  cam: CameraState,
  archSize: CanvasMetrics,
  relZoom: number,
): void {
  const zoomedIn = relZoom > 1.8;
  const candidates = collectLabelCandidates(nodes, followedId, hoveredNode, zoomedIn, cam, archSize);
  const maxLabels = zoomedIn ? Math.min(72, Math.round(24 * relZoom)) : 8;
  const effectiveRight = inspectorOpen ? Math.max(260, archSize.w - 404) : archSize.w - 12;
  const placedBoxes = buildReservedLabelBoxes(cam, archSize, hasFollow);
  const seenOverviewPrefixes = new Set<string>();

  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  let drawnCount = 0;

  for (const cand of candidates) {
    const isPriority = cand.isFollowed || cand.isHovered;
    if (drawnCount >= maxLabels && !isPriority) break;
    if (tryPlaceSemanticLabel(ctx, cand, zoomedIn, effectiveRight, cam.scale, placedBoxes, seenOverviewPrefixes)) {
      drawnCount++;
    }
  }
}

// ---------------------------------------------------------------------------
// Canvas Drawing Helpers (Bottom Streamgraph + Milestone Scrubber)
// ---------------------------------------------------------------------------

function traceSmoothCurve(ctx: CanvasRenderingContext2D, pts: readonly Point2D[], moveFirst = true): void {
  if (!pts.length) return;
  if (moveFirst) ctx.moveTo(pts[0][0], pts[0][1]);
  else ctx.lineTo(pts[0][0], pts[0][1]);
  if (pts.length === 1) return;
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) * 0.5;
    const my = (pts[i][1] + pts[i + 1][1]) * 0.5;
    ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last[0], last[1]);
}

function buildStreamLayers(
  streamSeries: readonly StageFlowPoint[],
  streamMaxTotal: number,
  xForTime: (ms: number) => number,
  plotBottom: number,
  plotH: number,
): StreamLayer[] {
  const nPts = streamSeries.length;
  const prevY = new Array<number>(nPts).fill(plotBottom);
  const layers: StreamLayer[] = [];

  for (const stageKey of STREAM_STACK_ORDER) {
    const upper: Point2D[] = [];
    const lower: Point2D[] = [];
    for (let i = 0; i < nPts; i++) {
      const s = streamSeries[i];
      const x = xForTime(s.tMs);
      const h = (s.counts[stageKey] / streamMaxTotal) * plotH;
      const yTop = prevY[i] - h;
      upper.push([x, yTop]);
      lower.push([x, prevY[i]]);
      prevY[i] = yTop;
    }
    layers.push({ stageKey, upper, lower, rgb: STAGE_RGB[stageKey] });
  }
  return layers;
}

function drawStreamLayersClipped(
  ctx: CanvasRenderingContext2D,
  layers: readonly StreamLayer[],
  clipX: number,
  clipW: number,
  plotTop: number,
  plotH: number,
  fillAlphaMul: number,
  strokeAlpha: number,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(clipX, plotTop - 2, Math.max(0, clipW), plotH + 4);
  ctx.clip();

  for (const layer of layers) {
    ctx.beginPath();
    traceSmoothCurve(ctx, layer.upper, true);
    traceSmoothCurve(ctx, layer.lower.slice().reverse(), false);
    ctx.closePath();
    ctx.fillStyle = rgba(layer.rgb, 0.46 * fillAlphaMul);
    ctx.fill();

    ctx.beginPath();
    traceSmoothCurve(ctx, layer.upper, true);
    ctx.strokeStyle = rgba(layer.rgb, strokeAlpha);
    ctx.lineWidth = 1.15;
    ctx.stroke();
  }
  ctx.restore();
}

function drawStreamTwoWeekOverlay(
  ctx: CanvasRenderingContext2D,
  firstTwoWeek: Milestone | undefined,
  xForTime: (ms: number) => number,
  bounds: StreamPlotBounds,
): void {
  if (!firstTwoWeek) return;
  const shiftX = xForTime(firstTwoWeek.stableMs);
  const topY = bounds.topRailH - 12;
  ctx.fillStyle = "rgba(245, 158, 11, 0.065)";
  ctx.fillRect(shiftX, topY, bounds.padLeft + bounds.plotW - shiftX, bounds.plotBottom - topY);

  ctx.strokeStyle = "rgba(245, 158, 11, 0.45)";
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.moveTo(shiftX, topY);
  ctx.lineTo(shiftX, bounds.plotBottom);
  ctx.stroke();

  const tagText = "2-wk cadence →";
  ctx.font = FONT_MONO_9_5_BOLD;
  const tw = ctx.measureText(tagText).width;
  const tagX = Math.min(bounds.padLeft + bounds.plotW - tw - 10, shiftX + 6);
  ctx.fillStyle = "rgba(245, 158, 11, 0.16)";
  roundRectPath(ctx, tagX, bounds.plotTop + 2, tw + 10, 15, 4);
  ctx.fill();
  ctx.fillStyle = "#fcd34d";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(tagText, tagX + 5, bounds.plotTop + 9.5);
}

function milestoneLineColor(isTwoWeek: boolean, passed: boolean): string {
  if (isTwoWeek) return passed ? "rgba(251, 191, 36, 0.34)" : "rgba(251, 191, 36, 0.2)";
  return passed ? "rgba(148, 163, 184, 0.24)" : "rgba(148, 163, 184, 0.13)";
}

function milestoneTextColor(isTwoWeek: boolean, passed: boolean): string {
  if (isTwoWeek) return passed ? "#fcd34d" : "#b48a3b";
  return passed ? "#cbd5e1" : "#64748b";
}

function drawStreamMilestones(
  ctx: CanvasRenderingContext2D,
  milestones: readonly Milestone[],
  tMs: number,
  startMs: number,
  endMs: number,
  twoWeekStartMstone: number,
  xForTime: (ms: number) => number,
  bounds: StreamPlotBounds,
): void {
  ctx.font = FONT_MONO_10;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  let lastLabelX = -100;

  for (const m of milestones) {
    if (m.stableMs < startMs || m.stableMs > endMs) continue;
    const mx = xForTime(m.stableMs);
    const isTwoWeek = m.mstone >= twoWeekStartMstone;
    const passed = m.stableMs <= tMs;

    ctx.strokeStyle = milestoneLineColor(isTwoWeek, passed);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(mx, bounds.topRailH);
    ctx.lineTo(mx, bounds.plotBottom);
    ctx.stroke();

    if (mx - lastLabelX >= 32 && mx > bounds.padLeft + 14 && mx < bounds.padLeft + bounds.plotW - 14) {
      ctx.fillStyle = milestoneTextColor(isTwoWeek, passed);
      ctx.fillText(`M${m.mstone}`, mx, bounds.topRailH - 7);
      lastLabelX = mx;
    }
  }
}

function drawStreamMonthAxis(
  ctx: CanvasRenderingContext2D,
  startMs: number,
  endMs: number,
  xForTime: (ms: number) => number,
  bounds: StreamPlotBounds,
): void {
  ctx.font = FONT_MONO_9_5;
  ctx.fillStyle = "#64748b";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const startDate = new Date(startMs);
  const cur = new Date(Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), 1));
  let lastMonthX = -100;

  while (cur.getTime() <= endMs) {
    const ms = cur.getTime();
    if (ms >= startMs) {
      const mx = xForTime(ms);
      if (mx - lastMonthX >= 42 && mx > bounds.padLeft + 16 && mx < bounds.padLeft + bounds.plotW - 16) {
        const lbl = cur.getUTCMonth() === 0 ? `${formatMonthOnly(ms)} ${cur.getUTCFullYear()}` : formatMonthOnly(ms);
        ctx.fillText(lbl, mx, bounds.plotBottom + bounds.bottomAxisH * 0.55);
        lastMonthX = mx;
      }
    }
    cur.setUTCMonth(cur.getUTCMonth() + 1);
  }
}

// ---------------------------------------------------------------------------
// DOM-Safe UI Builders
// ---------------------------------------------------------------------------

function buildExtraControls(): {
  controls: HTMLElement[];
  btnTrails: HTMLButtonElement;
  btnHalos: HTMLButtonElement;
  btnResetZoom: HTMLButtonElement;
} {
  const btnTrails = el(
    "button",
    {
      type: "button",
      className: "ct-btn proto-d-ctrl active",
      id: "btn-trails",
      title: "Toggle luminous comet trails",
      [ATTR_ARIA_PRESSED]: "true",
    },
    [el("span", { className: "ctrl-dot", style: "background:var(--accent);" }), "Trails"],
  );

  const btnHalos = el(
    "button",
    {
      type: "button",
      className: "ct-btn proto-d-ctrl active",
      id: "btn-halos",
      title: "Toggle Chrome UseCounter adoption halos",
      [ATTR_ARIA_PRESSED]: "true",
    },
    [el("span", { className: "ctrl-dot", style: "background:var(--stage-shipped);" }), "Adoption Halos"],
  );

  const btnResetZoom = el(
    "button",
    {
      type: "button",
      className: "ct-btn proto-d-ctrl",
      id: "btn-reset-zoom",
      title: "Reset pan and zoom (or double-click canvas)",
    },
    ["Reset Zoom"],
  );

  return { controls: [btnTrails, btnHalos, btnResetZoom], btnTrails, btnHalos, btnResetZoom };
}

function buildMilestoneBadgeNodes(milestone: Milestone, isTwoWeek: boolean, shippedCount: number): HTMLElement[] {
  const cadenceLabel = isTwoWeek ? "2-week cadence" : "4-week cadence";
  const dateShort = formatShortMonthDay(milestone.stableMs);
  const shipSummary = shippedCount > 0 ? ` · ${shippedCount} shipped` : "";

  return [
    el("span", { className: "ms-dot" }),
    el("span", { className: "ms-title" }, [`Chrome ${milestone.mstone} Stable`]),
    el("span", { className: "ms-sep" }, ["·"]),
    el("span", { className: "ms-meta" }, [`${dateShort}${shipSummary}`]),
    el("span", { className: "ms-cadence" }, [cadenceLabel]),
  ];
}

function buildTimelineSegments(feature: Feature, startMs: number, endMs: number, span: number): HTMLElement[] {
  const segEls: HTMLElement[] = [];
  for (let i = 0; i < feature.stages.length; i++) {
    const s = feature.stages[i];
    const segStart = s.tMs;
    const segEnd = i + 1 < feature.stages.length ? feature.stages[i + 1].tMs : endMs;
    if (segEnd < startMs || segStart > endMs) continue;
    const leftPct = Math.max(0, Math.min(100, ((Math.max(segStart, startMs) - startMs) / span) * 100));
    const rightPct = Math.max(leftPct + 0.6, Math.min(100, ((Math.min(segEnd, endMs) - startMs) / span) * 100));
    const sm = STAGE_META[s.stage];
    segEls.push(
      el("div", {
        className: "ft-seg",
        style: `left:${leftPct.toFixed(2)}%;width:${(rightPct - leftPct).toFixed(2)}%;background:${sm.color};`,
        title: `${sm.label} (${s.date})`,
      }),
    );
  }
  return segEls;
}

function buildTimelineEventDots(feature: Feature, startMs: number, endMs: number, span: number): HTMLElement[] {
  const dotEls: HTMLElement[] = [];
  for (const ev of feature.events) {
    if (ev.tMs < startMs || ev.tMs > endMs) continue;
    const pct = ((ev.tMs - startMs) / span) * 100;
    const em = EVENT_META[ev.type];
    const rawHref = isSafeHttpUrl(ev.url) ? ev.url : feature.links.chromestatus;
    const safeHref = isSafeHttpUrl(rawHref) ? rawHref : undefined;
    dotEls.push(
      el("a", {
        className: ev.type === "lgtm" ? "ft-ev-dot is-lgtm" : "ft-ev-dot",
        href: safeHref,
        target: "_blank",
        rel: "noopener noreferrer",
        style: `left:${pct.toFixed(2)}%;background:${em.color};`,
        title: `${em.short} · ${ev.label} (${ev.t.slice(0, 10)})`,
      }),
    );
  }
  return dotEls;
}

function bindTimelineTrackScrub(
  trackWrap: HTMLElement,
  startMs: number,
  endMs: number,
  onSeek: (tMs: number) => void,
): void {
  let draggingTrack = false;
  const isDotTarget = (target: EventTarget | null) =>
    target instanceof Element && Boolean(target.closest(".ft-ev-dot"));

  const seekFromEvent = (ev: PointerEvent) => {
    if (isDotTarget(ev.target)) return;
    const rect = trackWrap.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (ev.clientX - rect.left) / Math.max(1, rect.width)));
    onSeek(startMs + frac * (endMs - startMs));
  };

  trackWrap.addEventListener(EV_POINTER_DOWN, (ev) => {
    if (isDotTarget(ev.target)) return;
    draggingTrack = true;
    trackWrap.setPointerCapture(ev.pointerId);
    seekFromEvent(ev);
  });
  trackWrap.addEventListener(EV_POINTER_MOVE, (ev) => {
    if (draggingTrack) seekFromEvent(ev);
  });
  const stopDrag = () => {
    draggingTrack = false;
  };
  trackWrap.addEventListener(EV_POINTER_UP, stopDrag);
  trackWrap.addEventListener(EV_POINTER_CANCEL, stopDrag);
}

function buildFeatureTimelineNodes(
  feature: Feature,
  slice: DatasetSlice,
  onClose: () => void,
  onSeek: (tMs: number) => void,
): {
  children: HTMLElement[];
  needleEl: HTMLElement;
  stagePillEl: HTMLElement;
  adoptPillEl: HTMLElement;
} {
  const { startMs, endMs } = slice;
  const span = Math.max(DAY_MS, endMs - startMs);

  const stagesSummary = feature.stages
    .map((s) => {
      const mTag = s.milestone ? ` M${s.milestone}` : "";
      return `${STAGE_META[s.stage].short}${mTag}`;
    })
    .join(" → ");
  const priorPrefix = feature.firstMs < startMs ? "← " : "";
  const footSummary = `${priorPrefix}${stagesSummary || "No stage history"}`;

  const stagePillEl = el("span", { className: "ft-live-pill", id: "ft-live-pill" });
  const adoptPillEl = el("span", { className: "ft-adopt-pill", id: "ft-adopt-pill", style: "display:none;" });
  const closeBtn = el(
    "button",
    { type: "button", className: "ft-close", id: "ft-close-btn", "aria-label": "Unfollow feature" },
    ["✕"],
  );
  closeBtn.addEventListener("click", onClose);

  const needleEl = el("div", { className: "ft-needle", id: "ft-needle" });
  const trackWrap = el(
    "div",
    { className: "ft-track-wrap", id: "ft-track-wrap", title: "Click or drag to jump along feature timeline" },
    [
      el("div", { className: "ft-segments" }, buildTimelineSegments(feature, startMs, endMs, span)),
      el("div", { className: "ft-events-layer" }, buildTimelineEventDots(feature, startMs, endMs, span)),
      needleEl,
    ],
  );
  bindTimelineTrackScrub(trackWrap, startMs, endMs, onSeek);

  const head = el("div", { className: "ft-head" }, [
    el("div", { className: "ft-title-group" }, [
      el("span", { className: "ft-title", title: feature.name }, [feature.name]),
      stagePillEl,
      adoptPillEl,
    ]),
    closeBtn,
  ]);

  const foot = el("div", { className: "ft-foot" }, [
    el("span", { className: "ft-stages-text", title: stagesSummary }, [footSummary]),
    el("span", {}, [`${feature.events.length} events`]),
  ]);

  return { children: [head, trackWrap, foot], needleEl, stagePillEl, adoptPillEl };
}

function bubbleSizeForType(type: EventType): number {
  if (type === "lgtm") return 4.4;
  if (type === "blink_dev") return 3.0;
  return 2.6;
}

// ---------------------------------------------------------------------------
// Main Archipelago Controller
// ---------------------------------------------------------------------------

class ArchipelagoApp {
  private readonly dom: DomRefs;
  private readonly data: TimelineDataset;
  private readonly shell: SharedShellHandle;
  private readonly twoWeekStartMstone: number;
  private readonly appState: AppState;
  private readonly btnTrails: HTMLButtonElement;
  private readonly btnHalos: HTMLButtonElement;
  private readonly btnResetZoom: HTMLButtonElement;

  private playback: PlaybackEngine | null = null;
  private slice: DatasetSlice | null = null;
  private streamSeries: StageFlowPoint[] = [];
  private streamMaxTotal = 1;
  private fullRangeTransitions = new Map<string, number>();
  private sliceTransitions: SliceTransition[] = [];
  private cumTransitions = new Map<string, number>();
  private transitionCursor = 0;

  private nodes: NodeState[] = [];
  private nodeById = new Map<number, NodeState>();
  private islandCounts: Record<StageKey, number> = emptyStageCounts();
  private adoptedShippedCount = 0;

  private readonly liveBubbles: BubbleParticle[] = [];
  private readonly fadingTrails: FadingTrail[] = [];
  private readonly shockwaves: Shockwave[] = [];

  private hoveredNode: NodeState | null = null;
  private lastPlayheadMs = Number.NaN;
  private animClockSec = 0;
  private badgeTimer: ReturnType<typeof setTimeout> | null = null;
  private lastStatsText = "";
  private statsThrottleAcc = 0;

  private isScrubbingStream = false;
  private streamHoverX: number | null = null;

  private readonly archSize: CanvasMetrics = { w: 1, h: 1, dpr: 1 };
  private readonly streamSize: CanvasMetrics = { w: 1, h: 1, dpr: 1 };
  private readonly cam: CameraState = {
    fitScale: 1,
    fitTx: 0,
    fitTy: 0,
    scale: 1,
    tx: 0,
    ty: 0,
    targetScale: 1,
    targetTx: 0,
    targetTy: 0,
    initialized: false,
  };

  private ftNeedleEl: HTMLElement | null = null;
  private ftStagePillEl: HTMLElement | null = null;
  private ftAdoptPillEl: HTMLElement | null = null;
  private ftLastStage: StageKey | null | undefined = undefined;
  private ftLastAdoptStr: string | null = null;

  constructor(dom: DomRefs, data: TimelineDataset) {
    this.dom = dom;
    this.data = data;

    const firstTwoWeek = data.milestones.find((m) => (m.cadenceDays || 28) <= 18);
    this.twoWeekStartMstone = firstTwoWeek ? firstTwoWeek.mstone : 153;

    const urlState = readUrlState("2026-01-01", "2026-12-28");
    this.appState = {
      start: urlState.start,
      end: urlState.end,
      category: urlState.category || "all",
      followedId: urlState.featureId,
      showTrails: true,
      showHalos: true,
    };

    const extra = buildExtraControls();
    this.btnTrails = extra.btnTrails;
    this.btnHalos = extra.btnHalos;
    this.btnResetZoom = extra.btnResetZoom;

    this.shell = createSharedShell({
      protoId: "d",
      data,
      initialState: urlState,
      extraControls: extra.controls,
      onRangeChange: (start, end) => {
        this.appState.start = start;
        this.appState.end = end;
        this.syncUrl();
        this.rebuildSlice(true);
      },
      onFilterChange: ({ category }) => {
        this.appState.category = category ?? "all";
        this.syncUrl();
        this.rebuildSlice(false);
      },
      onSelectFeature: (feature, fromSearch) => {
        this.followFeature(feature, fromSearch);
      },
      onClearFollow: () => {
        this.unfollowFeature(false);
      },
    });
  }

  start(): void {
    this.syncUrl();
    this.bindExtraControls();
    this.bindArchInteractions();
    this.bindStreamInteractions();
    this.bindResizeObserver();
    this.rebuildSlice(true);
    this.startPlayback();
    this.restoreFollowedFromUrl();
    this.dom.loadingEl.classList.add(CLS_HIDDEN);
  }

  private syncUrl(): void {
    writeUrlState({
      start: this.appState.start,
      end: this.appState.end,
      featureId: this.appState.followedId,
      category: this.appState.category,
    });
  }

  private bindExtraControls(): void {
    this.btnTrails.addEventListener("click", () => {
      this.appState.showTrails = !this.appState.showTrails;
      this.btnTrails.classList.toggle(CLS_ACTIVE, this.appState.showTrails);
      this.btnTrails.setAttribute(ATTR_ARIA_PRESSED, String(this.appState.showTrails));
      if (!this.appState.showTrails) this.fadingTrails.length = 0;
    });

    this.btnHalos.addEventListener("click", () => {
      this.appState.showHalos = !this.appState.showHalos;
      this.btnHalos.classList.toggle(CLS_ACTIVE, this.appState.showHalos);
      this.btnHalos.setAttribute(ATTR_ARIA_PRESSED, String(this.appState.showHalos));
    });

    this.btnResetZoom.addEventListener("click", () => {
      this.resetCamera(false);
    });
  }

  private startPlayback(): void {
    if (!this.slice) return;
    this.playback = new PlaybackEngine({
      startMs: this.slice.startMs,
      endMs: this.slice.endMs,
      milestones: this.slice.milestones,
      allEvents: this.slice.allEvents,
      durationSec: 36,
      onTick: (tMs, dtSec) => this.stepSimulation(tMs, dtSec),
      onEvents: (batch) => this.handleEvents(batch),
    });
  }

  private restoreFollowedFromUrl(): void {
    if (this.appState.followedId === null) return;
    const f = this.data.featureById.get(this.appState.followedId);
    if (f) {
      this.followFeature(f, false);
    } else {
      this.appState.followedId = null;
    }
  }

  // -------------------------------------------------------------------------
  // Camera & Resize
  // -------------------------------------------------------------------------

  private computeFitTransform(): void {
    const padX = 28;
    const padTop = 36;
    const padBottom = 22;
    const availW = Math.max(100, this.archSize.w - padX * 2);
    const availH = Math.max(100, this.archSize.h - padTop - padBottom);
    const s = Math.min(availW / WORLD_W, availH / WORLD_H);
    this.cam.fitScale = s;
    this.cam.fitTx = (this.archSize.w - WORLD_W * s) * 0.5;
    this.cam.fitTy = padTop + (availH - WORLD_H * s) * 0.5;
  }

  private resetCamera(instant: boolean): void {
    this.computeFitTransform();
    this.cam.targetScale = this.cam.fitScale;
    this.cam.targetTx = this.cam.fitTx;
    this.cam.targetTy = this.cam.fitTy;
    if (instant || !this.cam.initialized) {
      this.cam.scale = this.cam.targetScale;
      this.cam.tx = this.cam.targetTx;
      this.cam.ty = this.cam.targetTy;
      this.cam.initialized = true;
    }
  }

  private clampCameraTargets(): void {
    const minS = this.cam.fitScale * 0.8;
    const maxS = this.cam.fitScale * 5.0;
    this.cam.targetScale = Math.max(minS, Math.min(maxS, this.cam.targetScale));

    const marginX = this.archSize.w * 0.35;
    const marginY = this.archSize.h * 0.35;
    const minTx = this.archSize.w - marginX - WORLD_W * this.cam.targetScale;
    const maxTx = marginX;
    const minTy = this.archSize.h - marginY - WORLD_H * this.cam.targetScale;
    const maxTy = marginY;
    if (minTx <= maxTx) this.cam.targetTx = Math.max(minTx, Math.min(maxTx, this.cam.targetTx));
    if (minTy <= maxTy) this.cam.targetTy = Math.max(minTy, Math.min(maxTy, this.cam.targetTy));
  }

  private focusCameraOnWorldPoint(wx: number, wy: number, desiredRelZoom = 2.0): void {
    const targetRel = Math.max(getRelativeZoom(this.cam), desiredRelZoom);
    this.cam.targetScale = Math.min(this.cam.fitScale * 5.0, this.cam.fitScale * targetRel);
    const inspectorOpen = this.dom.stageRoot.classList.contains(CLS_INSPECTOR_OPEN);
    const visualCenterX = inspectorOpen
      ? (this.archSize.w - Math.min(380, this.archSize.w * 0.38)) * 0.5
      : this.archSize.w * 0.5;
    this.cam.targetTx = visualCenterX - wx * this.cam.targetScale;
    this.cam.targetTy = this.archSize.h * 0.46 - wy * this.cam.targetScale;
    this.clampCameraTargets();
  }

  private resizeCanvases(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const aRect = this.dom.archPane.getBoundingClientRect();
    const prevFitScale = this.cam.fitScale;
    const prevRelZoom = getRelativeZoom(this.cam);
    const prevCenterWorld: Point2D = this.cam.initialized
      ? screenToWorld(this.cam, this.archSize.w * 0.5, this.archSize.h * 0.5)
      : [WORLD_W * 0.5, WORLD_H * 0.5];

    this.archSize.w = Math.max(1, aRect.width);
    this.archSize.h = Math.max(1, aRect.height);
    this.archSize.dpr = dpr;
    this.dom.archCanvas.width = Math.round(this.archSize.w * dpr);
    this.dom.archCanvas.height = Math.round(this.archSize.h * dpr);

    this.computeFitTransform();
    if (!this.cam.initialized || Math.abs(prevRelZoom - 1) < 0.03) {
      this.resetCamera(true);
    } else if (prevFitScale > 0) {
      const nextScale = this.cam.fitScale * prevRelZoom;
      this.cam.scale = nextScale;
      this.cam.targetScale = nextScale;
      this.cam.tx = this.archSize.w * 0.5 - prevCenterWorld[0] * nextScale;
      this.cam.targetTx = this.cam.tx;
      this.cam.ty = this.archSize.h * 0.5 - prevCenterWorld[1] * nextScale;
      this.cam.targetTy = this.cam.ty;
      this.clampCameraTargets();
    }

    const sRect = this.dom.streamPane.getBoundingClientRect();
    this.streamSize.w = Math.max(1, sRect.width);
    this.streamSize.h = Math.max(1, sRect.height);
    this.streamSize.dpr = dpr;
    this.dom.streamCanvas.width = Math.round(this.streamSize.w * dpr);
    this.dom.streamCanvas.height = Math.round(this.streamSize.h * dpr);
  }

  private bindResizeObserver(): void {
    const ro = new ResizeObserver(() => this.resizeCanvases());
    ro.observe(this.dom.archPane);
    ro.observe(this.dom.streamPane);
    this.resizeCanvases();
  }

  // -------------------------------------------------------------------------
  // Following & Inline Linear Feature Timeline Bar
  // -------------------------------------------------------------------------

  private followFeature(feature: Feature, gentlyPan: boolean): void {
    this.appState.followedId = feature.id;
    this.syncUrl();
    this.dom.stageRoot.classList.add(CLS_INSPECTOR_OPEN);
    this.shell.openInspector(feature, true);
    this.renderFeatureTimelineBar(feature);

    const playheadMs = this.playback?.currentMs ?? this.slice?.startMs ?? 0;
    this.updateFeatureTimelinePlayhead(playheadMs);

    if (!gentlyPan) return;
    const n = this.nodeById.get(feature.id);
    if (n?.stage) {
      this.focusCameraOnWorldPoint(n.x, n.y, 1.85);
    } else if (feature.stages.length) {
      const firstSlot = n?.slots.get(feature.stages[0].stage);
      if (firstSlot) this.focusCameraOnWorldPoint(firstSlot.x, firstSlot.y, 1.6);
    }
  }

  private unfollowFeature(closeInspector: boolean): void {
    this.appState.followedId = null;
    this.dom.stageRoot.classList.remove(CLS_INSPECTOR_OPEN);
    this.dom.featureTimelineEl.classList.add(CLS_HIDDEN);
    this.ftNeedleEl = null;
    this.ftStagePillEl = null;
    this.ftAdoptPillEl = null;
    this.ftLastStage = undefined;
    this.ftLastAdoptStr = null;
    this.syncUrl();
    if (closeInspector) this.shell.openInspector(null, false);
  }

  private renderFeatureTimelineBar(feature: Feature): void {
    if (!this.slice) {
      this.dom.featureTimelineEl.classList.add(CLS_HIDDEN);
      return;
    }
    const built = buildFeatureTimelineNodes(
      feature,
      this.slice,
      () => this.unfollowFeature(true),
      (tMs) => this.playback?.seek(tMs),
    );
    this.dom.featureTimelineEl.replaceChildren(...built.children);
    this.dom.featureTimelineEl.classList.remove(CLS_HIDDEN);
    this.ftNeedleEl = built.needleEl;
    this.ftStagePillEl = built.stagePillEl;
    this.ftAdoptPillEl = built.adoptPillEl;
    this.ftLastStage = undefined;
    this.ftLastAdoptStr = null;
  }

  private updateFeatureTimelinePlayhead(tMs: number): void {
    if (this.appState.followedId === null || !this.ftNeedleEl || !this.slice) return;
    const f = this.data.featureById.get(this.appState.followedId);
    if (!f) return;

    const span = Math.max(1, this.slice.endMs - this.slice.startMs);
    const frac = Math.max(0, Math.min(1, (tMs - this.slice.startMs) / span));
    this.ftNeedleEl.style.left = `${(frac * 100).toFixed(2)}%`;

    const st = getStageAtTime(f, tMs);
    if (st !== this.ftLastStage && this.ftStagePillEl) {
      this.ftLastStage = st;
      if (st) {
        const sm = STAGE_META[st];
        this.ftStagePillEl.textContent = sm.short;
        this.ftStagePillEl.style.background = `${sm.color}26`;
        this.ftStagePillEl.style.color = sm.color;
      } else {
        this.ftStagePillEl.textContent = "Pre-entry";
        this.ftStagePillEl.style.background = "rgba(148,163,184,0.14)";
        this.ftStagePillEl.style.color = "#94a3b8";
      }
    }

    const adopt = getAdoptionAtTime(f, tMs);
    const adoptStr = adopt !== null && adopt > 0 ? `${formatPct(adopt)} loads` : "";
    if (adoptStr !== this.ftLastAdoptStr && this.ftAdoptPillEl) {
      this.ftLastAdoptStr = adoptStr;
      this.ftAdoptPillEl.textContent = adoptStr;
      this.ftAdoptPillEl.style.display = adoptStr ? "inline-block" : "none";
    }
  }

  // -------------------------------------------------------------------------
  // Milestone Pulse & Dataset Slicing
  // -------------------------------------------------------------------------

  private triggerMilestonePulse(milestone: Milestone): void {
    const shippedBay = ISLAND_BY_ID.get(STAGE_SHIPPED);
    if (!shippedBay) return;
    const isTwoWeek = milestone.mstone >= this.twoWeekStartMstone;
    const shippedInM = this.nodes.filter((n) => n.feature.shippedMilestone === milestone.mstone);

    this.shockwaves.push({
      x: shippedBay.x,
      y: shippedBay.y,
      r: 18,
      maxR: shippedBay.r * 1.48,
      age: 0,
      dur: 1.45,
      rgb: isTwoWeek ? COLOR_EMERALD_LIGHT : STAGE_RGB.shipped,
      ring2: true,
      label: `M${milestone.mstone}`,
    });

    for (const n of shippedInM) {
      n.launchFlash = 1.0;
    }

    this.dom.milestoneBadgeEl.className = `milestone-badge ${CLS_VISIBLE}${isTwoWeek ? " two-week" : ""}`;
    this.dom.milestoneBadgeEl.replaceChildren(...buildMilestoneBadgeNodes(milestone, isTwoWeek, shippedInM.length));

    if (this.badgeTimer) clearTimeout(this.badgeTimer);
    this.badgeTimer = setTimeout(() => {
      this.dom.milestoneBadgeEl.classList.remove(CLS_VISIBLE);
    }, 2700);
  }

  private resetCumulativeTransitions(upToMs: number): void {
    this.cumTransitions = new Map<string, number>();
    let idx = 0;
    while (idx < this.sliceTransitions.length && this.sliceTransitions[idx].tMs <= upToMs) {
      const k = this.sliceTransitions[idx].key;
      this.cumTransitions.set(k, (this.cumTransitions.get(k) ?? 0) + 1);
      idx++;
    }
    this.transitionCursor = idx;
  }

  private advanceCumulativeTransitions(upToMs: number): void {
    while (
      this.transitionCursor < this.sliceTransitions.length &&
      this.sliceTransitions[this.transitionCursor].tMs <= upToMs
    ) {
      const k = this.sliceTransitions[this.transitionCursor].key;
      this.cumTransitions.set(k, (this.cumTransitions.get(k) ?? 0) + 1);
      this.transitionCursor++;
    }
  }

  private rebuildSlice(resetPlaybackToStart: boolean): void {
    const startMs = parseMs(this.appState.start);
    const endMs = parseMs(this.appState.end);
    if (Number.isNaN(startMs) || Number.isNaN(endMs) || startMs >= endMs) return;

    this.slice = sliceDataset(this.data, startMs, endMs, { category: this.appState.category });
    this.shell.setFeaturesForSearch(this.slice.features);

    const flowData = computeStageFlows(this.slice.features, startMs, endMs, 96);
    this.streamSeries = flowData.series;
    this.fullRangeTransitions = flowData.transitions;
    this.streamMaxTotal = Math.max(1, ...this.streamSeries.map((s) => s.total));

    this.sliceTransitions = [];
    for (const f of this.slice.features) {
      for (let i = 1; i < f.stages.length; i++) {
        const prev = f.stages[i - 1];
        const cur = f.stages[i];
        if (cur.tMs >= startMs && cur.tMs <= endMs) {
          this.sliceTransitions.push({
            tMs: cur.tMs,
            from: prev.stage,
            to: cur.stage,
            key: `${prev.stage}->${cur.stage}`,
            featureId: f.id,
          });
        }
      }
    }
    this.sliceTransitions.sort((a, b) => a.tMs - b.tMs);

    const slotsByFeature = buildIslandSlots(this.slice.features, this.data.categories);
    this.nodes = this.slice.features.map((f): NodeState => ({
      feature: f,
      slots: slotsByFeature.get(f.id) ?? new Map<StageKey, SlotPos>(),
      baseRadius: 2.8 + Math.min(2.6, Math.log1p(f.counts.totalActivity) * 0.52),
      seed: hash01(f.id),
      stage: null,
      x: 0,
      y: 0,
      flying: false,
      fromX: 0,
      fromY: 0,
      ctrlX: 0,
      ctrlY: 0,
      toX: 0,
      toY: 0,
      flightT: 1,
      flightDur: 0.65,
      fromRgb: STAGE_RGB.incubating,
      toRgb: STAGE_RGB.incubating,
      trail: [],
      entryAlpha: 1,
      pulseAlpha: 0,
      pulseColor: EVENT_RGB.lgtm,
      launchFlash: 0,
      adoptPct: 0,
    }));
    this.nodeById = new Map<number, NodeState>(this.nodes.map((n) => [n.feature.id, n]));

    this.liveBubbles.length = 0;
    this.fadingTrails.length = 0;
    this.shockwaves.length = 0;
    this.hoveredNode = null;
    this.lastPlayheadMs = Number.NaN;
    this.dom.milestoneBadgeEl.classList.remove(CLS_VISIBLE);

    this.playback?.updateSlice({
      startMs: this.slice.startMs,
      endMs: this.slice.endMs,
      milestones: this.slice.milestones,
      allEvents: this.slice.allEvents,
      resetToStart: resetPlaybackToStart,
    });

    if (this.appState.followedId !== null) {
      const f = this.data.featureById.get(this.appState.followedId);
      if (f) {
        this.renderFeatureTimelineBar(f);
        this.updateFeatureTimelinePlayhead(this.playback?.currentMs ?? this.slice.startMs);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Simulation Step (onTick + onEvents)
  // -------------------------------------------------------------------------

  private launchNodeFlight(node: NodeState, fromStage: StageKey, toStage: StageKey): void {
    const destSlot = node.slots.get(toStage) ?? ISLAND_BY_ID.get(toStage);
    if (!destSlot) return;

    const fromX = node.x;
    const fromY = node.y;
    const toX = destSlot.x;
    const toY = destSlot.y;

    const conduit = CONDUIT_META_MAP.get(`${fromStage}->${toStage}`);
    const dx = toX - fromX;
    const dy = toY - fromY;
    const dist = Math.hypot(dx, dy) || 1;
    const nx = -(dy / dist);
    const ny = dx / dist;
    const bend = (conduit ? conduit.bend : -42) + (node.seed - 0.5) * 34;

    node.flying = true;
    node.fromX = fromX;
    node.fromY = fromY;
    node.ctrlX = (fromX + toX) * 0.5 + nx * bend;
    node.ctrlY = (fromY + toY) * 0.5 + ny * bend;
    node.toX = toX;
    node.toY = toY;
    node.flightT = 0;
    node.flightDur = 0.58 + node.seed * 0.16;
    node.fromRgb = STAGE_RGB[fromStage];
    node.toRgb = STAGE_RGB[toStage];
    node.trail = [[fromX, fromY]];
  }

  private updateNodeAdoption(node: NodeState, tMs: number): void {
    if (node.stage === STAGE_SHIPPED && node.feature.adoption) {
      const pct = getAdoptionAtTime(node.feature, tMs);
      node.adoptPct = pct !== null && pct > 0 ? pct : 0;
      if (node.adoptPct > 0) this.adoptedShippedCount++;
    } else {
      node.adoptPct = 0;
    }
  }

  private snapAllNodesToTime(tMs: number): void {
    this.islandCounts = emptyStageCounts();
    this.adoptedShippedCount = 0;
    this.fadingTrails.length = 0;

    for (const n of this.nodes) {
      const st = getStageAtTime(n.feature, tMs);
      n.stage = st;
      n.flying = false;
      n.flightT = 1;
      n.trail.length = 0;
      n.entryAlpha = 1;
      n.launchFlash = 0;

      if (st) {
        const slot = n.slots.get(st) ?? ISLAND_BY_ID.get(st);
        if (slot) {
          n.x = slot.x;
          n.y = slot.y;
        }
        this.islandCounts[st]++;
      }
      this.updateNodeAdoption(n, tMs);
    }

    this.resetCumulativeTransitions(tMs);
  }

  private handleNodeStageChange(n: NodeState, prevStage: StageKey | null, nextStage: StageKey | null): void {
    n.stage = nextStage;
    if (nextStage === null) return;
    if (prevStage === null) {
      const slot = n.slots.get(nextStage) ?? ISLAND_BY_ID.get(nextStage);
      if (slot) {
        n.x = slot.x;
        n.y = slot.y;
      }
      n.flying = false;
      n.flightT = 1;
      n.entryAlpha = 0.02;
      n.pulseAlpha = 0.65;
      n.pulseColor = STAGE_RGB[nextStage];
      return;
    }
    this.launchNodeFlight(n, prevStage, nextStage);
  }

  private advanceNodesForTime(tMs: number): void {
    if (!this.slice) return;
    for (const m of this.slice.milestones) {
      if (m.stableMs > this.lastPlayheadMs && m.stableMs <= tMs) {
        this.triggerMilestonePulse(m);
      }
    }

    this.advanceCumulativeTransitions(tMs);
    this.islandCounts = emptyStageCounts();
    this.adoptedShippedCount = 0;

    for (const n of this.nodes) {
      const nextStage = getStageAtTime(n.feature, tMs);
      if (nextStage !== n.stage) {
        this.handleNodeStageChange(n, n.stage, nextStage);
      }
      if (n.stage) this.islandCounts[n.stage]++;
      this.updateNodeAdoption(n, tMs);
    }
  }

  private advanceFlyingNode(n: NodeState, safeDt: number): void {
    n.flightT += safeDt / n.flightDur;
    if (n.flightT < 1) {
      const [px, py] = quadPoint(n.fromX, n.fromY, n.ctrlX, n.ctrlY, n.toX, n.toY, easeInOutCubic(n.flightT));
      n.x = px;
      n.y = py;
      if (this.appState.showTrails) {
        n.trail.push([px, py]);
        if (n.trail.length > 26) n.trail.shift();
      }
      return;
    }

    n.flightT = 1;
    n.flying = false;
    n.x = n.toX;
    n.y = n.toY;
    n.trail.push([n.x, n.y]);
    if (this.appState.showTrails && n.trail.length > 1) {
      if (this.fadingTrails.length >= MAX_FADING_TRAILS) this.fadingTrails.shift();
      this.fadingTrails.push({
        pts: n.trail.slice(),
        fromRgb: n.fromRgb,
        toRgb: n.toRgb,
        age: 0,
        dur: 0.82,
      });
    }
    n.trail.length = 0;
    n.pulseAlpha = Math.max(n.pulseAlpha, 0.7);
    n.pulseColor = n.toRgb;
  }

  private advanceNodeAnimations(safeDt: number): void {
    for (const n of this.nodes) {
      if (n.flying) this.advanceFlyingNode(n, safeDt);
      if (n.entryAlpha < 1) n.entryAlpha = Math.min(1, n.entryAlpha + safeDt * 2.8);
      if (n.pulseAlpha > 0) n.pulseAlpha = Math.max(0, n.pulseAlpha - safeDt * 1.15);
      if (n.launchFlash > 0) n.launchFlash = Math.max(0, n.launchFlash - safeDt * 0.9);
    }
  }

  private advanceParticles(safeDt: number): void {
    for (let i = this.fadingTrails.length - 1; i >= 0; i--) {
      this.fadingTrails[i].age += safeDt;
      if (this.fadingTrails[i].age >= this.fadingTrails[i].dur) this.fadingTrails.splice(i, 1);
    }

    for (let i = this.liveBubbles.length - 1; i >= 0; i--) {
      const b = this.liveBubbles[i];
      b.age += safeDt;
      if (b.age >= b.dur) {
        this.liveBubbles.splice(i, 1);
      } else {
        b.y -= b.vy * safeDt;
      }
    }

    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const sw = this.shockwaves[i];
      sw.age += safeDt;
      if (sw.age >= sw.dur) {
        this.shockwaves.splice(i, 1);
      } else {
        const p = 1 - Math.pow(1 - sw.age / sw.dur, 2.2);
        sw.r = 18 + (sw.maxR - 18) * p;
      }
    }
  }

  private handleEvents(batch: TimelineEvent[]): void {
    if (!batch.length) return;
    let spawnedThisFrame = 0;

    for (const ev of batch) {
      const node = this.nodeById.get(ev.featureId);
      if (!node?.stage) continue;

      const isPriority = ev.type === "lgtm" || ev.featureId === this.appState.followedId;
      const rgb = EVENT_RGB[ev.type];

      node.pulseAlpha = Math.max(node.pulseAlpha, ev.type === "lgtm" ? 1.0 : 0.72);
      node.pulseColor = rgb;

      if (!isPriority && spawnedThisFrame >= 36) continue;
      spawnedThisFrame++;

      if (this.liveBubbles.length >= MAX_BUBBLES) {
        const evictIdx = this.liveBubbles.findIndex((b) => !b.priority);
        this.liveBubbles.splice(Math.max(0, evictIdx), 1);
      }

      this.liveBubbles.push({
        type: ev.type,
        rgb,
        priority: isPriority,
        x: node.x + (Math.random() - 0.5) * 6,
        y: node.y + (Math.random() - 0.5) * 4,
        vy: ev.type === "lgtm" ? 26 + Math.random() * 10 : 22 + Math.random() * 14,
        swayAmp: 3.5 + Math.random() * 5.5,
        swayFreq: 2.2 + Math.random() * 2.4,
        phase: Math.random() * Math.PI * 2,
        age: 0,
        dur: ev.type === "lgtm" ? 1.75 : 1.35 + Math.random() * 0.45,
        size: bubbleSizeForType(ev.type),
      });
    }
  }

  private stepSimulation(tMs: number, dtSec: number): void {
    if (!this.slice) return;
    const safeDt = dtSec > 0 ? Math.min(0.06, dtSec) : 0.016;
    this.animClockSec += safeDt;

    const deltaMs = Number.isNaN(this.lastPlayheadMs) ? Number.NaN : tMs - this.lastPlayheadMs;
    const isBigJumpOrReset = Number.isNaN(deltaMs) || deltaMs < 0 || deltaMs > 24 * DAY_MS;

    if (isBigJumpOrReset) {
      this.snapAllNodesToTime(tMs);
      if (deltaMs < 0) {
        this.liveBubbles.length = 0;
        this.shockwaves.length = 0;
        this.dom.milestoneBadgeEl.classList.remove(CLS_VISIBLE);
      }
    } else if (deltaMs > 0) {
      this.advanceNodesForTime(tMs);
    }

    this.lastPlayheadMs = tMs;
    this.advanceNodeAnimations(safeDt);
    this.advanceParticles(safeDt);

    const damp = 1 - Math.exp(-safeDt * 13);
    this.cam.scale += (this.cam.targetScale - this.cam.scale) * damp;
    this.cam.tx += (this.cam.targetTx - this.cam.tx) * damp;
    this.cam.ty += (this.cam.targetTy - this.cam.ty) * damp;

    const zoomStr = `${getRelativeZoom(this.cam).toFixed(1)}×`;
    if (this.dom.zoomReadoutEl.textContent !== zoomStr) {
      this.dom.zoomReadoutEl.textContent = zoomStr;
    }

    this.updateFeatureTimelinePlayhead(tMs);
    this.updateInlineStats(safeDt);
    this.renderArchipelago(tMs);
    this.renderStreamgraph(tMs);
  }

  private updateInlineStats(safeDt: number): void {
    this.statsThrottleAcc += safeDt;
    if (this.statsThrottleAcc < 0.12) return;
    this.statsThrottleAcc = 0;
    const c = this.islandCounts;
    const statsStr =
      `Inc ${c.incubating} · I2P ${c.prototype} · OT ${c.origin_trial} · ` +
      `I2S ${c.shipping} · Shipped ${c.shipped} · ${this.liveBubbles.length} live sparks`;
    if (statsStr !== this.lastStatsText) {
      this.lastStatsText = statsStr;
      this.shell.setInlineStats(statsStr);
    }
  }

  // -------------------------------------------------------------------------
  // Render Passes
  // -------------------------------------------------------------------------

  private renderArchipelago(tMs: number): void {
    const ctx = this.dom.archCtx;
    if (this.archSize.w <= 1 || this.archSize.h <= 1) return;

    ctx.setTransform(this.archSize.dpr, 0, 0, this.archSize.dpr, 0, 0);
    ctx.clearRect(0, 0, this.archSize.w, this.archSize.h);

    const relZoom = getRelativeZoom(this.cam);
    const followedId = this.appState.followedId;
    const followedNode = followedId !== null ? (this.nodeById.get(followedId) ?? null) : null;
    const hasFollow = followedNode !== null;

    ctx.save();
    ctx.translate(this.cam.tx, this.cam.ty);
    ctx.scale(this.cam.scale, this.cam.scale);

    drawBackgroundGrid(ctx, this.cam, this.archSize, relZoom);

    const maxPrimaryFlow = Math.max(14, ...PRIMARY_CONDUITS.map((c) => this.fullRangeTransitions.get(c.key) ?? 0));
    drawSecondaryConduits(ctx, this.cumTransitions, this.animClockSec);
    drawPrimaryConduits(ctx, this.cumTransitions, maxPrimaryFlow, this.animClockSec, hasFollow);
    drawIslands(ctx);
    drawShockwaves(ctx, this.shockwaves);

    if (this.appState.showTrails) {
      for (const tr of this.fadingTrails) {
        const alpha = Math.pow(1 - tr.age / tr.dur, 1.4) * (hasFollow ? 0.5 : 1.0);
        drawCometTrail(ctx, tr.pts, tr.fromRgb, tr.toRgb, alpha, relZoom);
      }
    }

    if (followedNode) drawFollowedPath(ctx, followedNode, tMs, relZoom, this.animClockSec);
    if (this.appState.showHalos) drawAdoptionHalos(ctx, this.nodes, followedId, this.hoveredNode, hasFollow, relZoom);

    const flyingNodes = drawStaticNodes(ctx, this.nodes, followedId, this.hoveredNode, hasFollow, relZoom);
    drawFlyingNodes(ctx, flyingNodes, followedId, hasFollow, this.appState.showTrails, relZoom);

    if (followedNode) drawTargetReticle(ctx, followedNode, relZoom, this.animClockSec);

    drawBubbles(ctx, this.liveBubbles, hasFollow, relZoom);
    ctx.restore();

    drawConduitCounterPills(ctx, this.cumTransitions, this.cam, this.archSize);
    drawIslandHeaders(ctx, this.islandCounts, this.adoptedShippedCount, this.cam, this.archSize, relZoom);
    drawSemanticLabels(
      ctx,
      this.nodes,
      followedId,
      this.hoveredNode,
      hasFollow,
      this.dom.stageRoot.classList.contains(CLS_INSPECTOR_OPEN),
      this.cam,
      this.archSize,
      relZoom,
    );
  }

  private renderStreamgraph(tMs: number): void {
    const ctx = this.dom.streamCtx;
    const W = this.streamSize.w;
    const H = this.streamSize.h;
    if (W <= 1 || H <= 1 || !this.slice || !this.streamSeries.length) return;

    ctx.setTransform(this.streamSize.dpr, 0, 0, this.streamSize.dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    const bounds: StreamPlotBounds = {
      padLeft: 12,
      plotW: Math.max(10, W - 24),
      topRailH: 38,
      plotTop: 42,
      plotBottom: H - 18,
      plotH: Math.max(20, H - 60),
      bottomAxisH: 18,
    };

    const { startMs, endMs } = this.slice;
    const span = Math.max(DAY_MS, endMs - startMs);
    const xForTime = (ms: number) => bounds.padLeft + ((ms - startMs) / span) * bounds.plotW;
    const playheadX = Math.max(bounds.padLeft, Math.min(bounds.padLeft + bounds.plotW, xForTime(tMs)));

    ctx.strokeStyle = "rgba(148, 163, 184, 0.08)";
    ctx.lineWidth = 1;
    for (const frac of [0.33, 0.66, 1.0]) {
      const gy = bounds.plotBottom - bounds.plotH * frac;
      ctx.beginPath();
      ctx.moveTo(bounds.padLeft, gy);
      ctx.lineTo(bounds.padLeft + bounds.plotW, gy);
      ctx.stroke();
    }

    const firstTwoWeek = this.slice.milestones.find(
      (m) => m.mstone >= this.twoWeekStartMstone && m.stableMs >= startMs && m.stableMs <= endMs,
    );
    drawStreamTwoWeekOverlay(ctx, firstTwoWeek, xForTime, bounds);

    const layers = buildStreamLayers(this.streamSeries, this.streamMaxTotal, xForTime, bounds.plotBottom, bounds.plotH);
    drawStreamLayersClipped(
      ctx,
      layers,
      bounds.padLeft,
      playheadX - bounds.padLeft,
      bounds.plotTop,
      bounds.plotH,
      1.0,
      0.85,
    );
    drawStreamLayersClipped(
      ctx,
      layers,
      playheadX,
      bounds.padLeft + bounds.plotW - playheadX,
      bounds.plotTop,
      bounds.plotH,
      0.42,
      0.34,
    );

    drawStreamMilestones(ctx, this.slice.milestones, tMs, startMs, endMs, this.twoWeekStartMstone, xForTime, bounds);
    drawStreamMonthAxis(ctx, startMs, endMs, xForTime, bounds);

    if (
      this.streamHoverX !== null &&
      this.streamHoverX >= bounds.padLeft &&
      this.streamHoverX <= bounds.padLeft + bounds.plotW
    ) {
      ctx.strokeStyle = "rgba(148, 163, 184, 0.48)";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(this.streamHoverX, bounds.topRailH - 4);
      ctx.lineTo(this.streamHoverX, bounds.plotBottom);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.strokeStyle = "#f8fafc";
    ctx.lineWidth = 1.75;
    ctx.beginPath();
    ctx.moveTo(playheadX, bounds.topRailH - 11);
    ctx.lineTo(playheadX, bounds.plotBottom + 2);
    ctx.stroke();

    ctx.fillStyle = "#38bdf8";
    ctx.beginPath();
    ctx.moveTo(playheadX, bounds.topRailH - 16);
    ctx.lineTo(playheadX + 5, bounds.topRailH - 11);
    ctx.lineTo(playheadX, bounds.topRailH - 6);
    ctx.lineTo(playheadX - 5, bounds.topRailH - 11);
    ctx.closePath();
    ctx.fill();
  }

  // -------------------------------------------------------------------------
  // Pointer & Keyboard Interactions
  // -------------------------------------------------------------------------

  private hitTestNode(screenX: number, screenY: number): NodeState | null {
    let best: NodeState | null = null;
    let bestD2 = Infinity;
    for (const n of this.nodes) {
      if (!n.stage) continue;
      const [sx, sy] = worldToScreen(this.cam, n.x, n.y);
      const hitR = Math.max(10, n.baseRadius * this.cam.scale + 5);
      const dx = screenX - sx;
      const dy = screenY - sy;
      const d2 = dx * dx + dy * dy;
      if (d2 <= hitR * hitR && d2 < bestD2) {
        bestD2 = d2;
        best = n;
      }
    }
    return best;
  }

  private bindArchInteractions(): void {
    const canvas = this.dom.archCanvas;
    let isPanning = false;
    let panMoved = false;
    let panStartX = 0;
    let panStartY = 0;
    let panOrigTx = 0;
    let panOrigTy = 0;

    canvas.addEventListener(
      "wheel",
      (ev) => {
        ev.preventDefault();
        const rect = canvas.getBoundingClientRect();
        const mx = ev.clientX - rect.left;
        const my = ev.clientY - rect.top;

        const zoomFactor = Math.exp(-ev.deltaY * 0.0014);
        const prevScale = this.cam.targetScale;
        const nextScale = Math.max(this.cam.fitScale * 0.8, Math.min(this.cam.fitScale * 5.0, prevScale * zoomFactor));
        const ratio = nextScale / prevScale;

        this.cam.targetScale = nextScale;
        this.cam.targetTx = mx - (mx - this.cam.targetTx) * ratio;
        this.cam.targetTy = my - (my - this.cam.targetTy) * ratio;
        this.clampCameraTargets();
      },
      { passive: false },
    );

    canvas.addEventListener(EV_POINTER_DOWN, (ev) => {
      if (ev.button !== 0) return;
      isPanning = true;
      panMoved = false;
      panStartX = ev.clientX;
      panStartY = ev.clientY;
      panOrigTx = this.cam.targetTx;
      panOrigTy = this.cam.targetTy;
      canvas.setPointerCapture(ev.pointerId);
      canvas.classList.add(CLS_PANNING);
    });

    canvas.addEventListener(EV_POINTER_MOVE, (ev) => {
      const rect = canvas.getBoundingClientRect();
      if (isPanning) {
        const dx = ev.clientX - panStartX;
        const dy = ev.clientY - panStartY;
        if (Math.hypot(dx, dy) > 4) {
          panMoved = true;
          this.shell.hideTooltip(true);
        }
        if (panMoved) {
          this.cam.targetTx = panOrigTx + dx;
          this.cam.targetTy = panOrigTy + dy;
          this.clampCameraTargets();
        }
        return;
      }

      const hit = this.hitTestNode(ev.clientX - rect.left, ev.clientY - rect.top);
      this.hoveredNode = hit;
      canvas.classList.toggle(CLS_HOVERING_NODE, Boolean(hit));
      if (hit) this.shell.showTooltip(hit.feature, ev.clientX, ev.clientY);
      else this.shell.hideTooltip();
    });

    canvas.addEventListener(EV_POINTER_UP, (ev) => {
      if (!isPanning) return;
      isPanning = false;
      canvas.classList.remove(CLS_PANNING);
      if (panMoved) return;

      const rect = canvas.getBoundingClientRect();
      const hit = this.hitTestNode(ev.clientX - rect.left, ev.clientY - rect.top);
      if (hit) this.followFeature(hit.feature, false);
      else if (this.appState.followedId !== null) this.unfollowFeature(true);
    });

    canvas.addEventListener(EV_POINTER_CANCEL, () => {
      isPanning = false;
      canvas.classList.remove(CLS_PANNING);
    });

    canvas.addEventListener("pointerleave", () => {
      if (!isPanning) {
        this.hoveredNode = null;
        canvas.classList.remove(CLS_HOVERING_NODE);
        this.shell.hideTooltip();
      }
    });

    canvas.addEventListener("dblclick", () => this.resetCamera(false));

    window.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && this.appState.followedId !== null) {
        this.unfollowFeature(true);
      }
    });
  }

  private streamClientXToTime(clientX: number): { localX: number; tMs: number } | null {
    if (!this.slice) return null;
    const rect = this.dom.streamCanvas.getBoundingClientRect();
    const pad = 12;
    const plotW = Math.max(10, rect.width - pad * 2);
    const localX = clientX - rect.left;
    const frac = Math.max(0, Math.min(1, (localX - pad) / plotW));
    return {
      localX: Math.max(pad, Math.min(pad + plotW, localX)),
      tMs: this.slice.startMs + frac * (this.slice.endMs - this.slice.startMs),
    };
  }

  private updateStreamHoverReadout(tMs: number): void {
    if (!this.slice || !this.streamSeries.length) return;
    const span = Math.max(1, this.slice.endMs - this.slice.startMs);
    const frac = Math.max(0, Math.min(1, (tMs - this.slice.startMs) / span));
    const idx = Math.min(this.streamSeries.length - 1, Math.round(frac * (this.streamSeries.length - 1)));
    const c = this.streamSeries[idx].counts;
    this.dom.streamHoverEl.textContent =
      `${formatNiceDate(tMs)} · Inc ${c.incubating} · I2P ${c.prototype} · OT ${c.origin_trial} · ` +
      `I2S ${c.shipping} · Ship ${c.shipped}`;
  }

  private bindStreamInteractions(): void {
    const canvas = this.dom.streamCanvas;

    canvas.addEventListener(EV_POINTER_DOWN, (ev) => {
      const hit = this.streamClientXToTime(ev.clientX);
      if (!hit) return;
      this.isScrubbingStream = true;
      canvas.setPointerCapture(ev.pointerId);
      this.streamHoverX = hit.localX;
      this.updateStreamHoverReadout(hit.tMs);
      this.playback?.seek(hit.tMs);
    });

    canvas.addEventListener(EV_POINTER_MOVE, (ev) => {
      const hit = this.streamClientXToTime(ev.clientX);
      if (!hit) return;
      this.streamHoverX = hit.localX;
      this.updateStreamHoverReadout(hit.tMs);
      if (this.isScrubbingStream) this.playback?.seek(hit.tMs);
    });

    const stopScrub = () => {
      this.isScrubbingStream = false;
    };
    canvas.addEventListener(EV_POINTER_UP, stopScrub);
    canvas.addEventListener(EV_POINTER_CANCEL, stopScrub);

    canvas.addEventListener("pointerleave", () => {
      if (!this.isScrubbingStream) {
        this.streamHoverX = null;
        this.dom.streamHoverEl.textContent = SCRUB_HINT_TEXT;
      }
    });
  }
}

// ---------------------------------------------------------------------------
// Entry Point
// ---------------------------------------------------------------------------

function queryDomRefs(): DomRefs | null {
  const loadingEl = document.getElementById("ct-loading");
  const loadingTextEl = document.getElementById("ct-loading-text");
  const stageRoot = document.getElementById("proto-d-stage");
  const archPane = document.getElementById("arch-pane");
  const archCanvas = document.getElementById("arch-canvas");
  const streamPane = document.getElementById("stream-pane");
  const streamCanvas = document.getElementById("stream-canvas");
  const milestoneBadgeEl = document.getElementById("milestone-badge");
  const featureTimelineEl = document.getElementById("feature-timeline");
  const zoomReadoutEl = document.getElementById("arch-zoom-readout");
  const streamHoverEl = document.getElementById("stream-hover-info");

  if (
    !loadingEl ||
    !loadingTextEl ||
    !stageRoot ||
    !archPane ||
    !(archCanvas instanceof HTMLCanvasElement) ||
    !streamPane ||
    !(streamCanvas instanceof HTMLCanvasElement) ||
    !milestoneBadgeEl ||
    !featureTimelineEl ||
    !zoomReadoutEl ||
    !streamHoverEl
  ) {
    return null;
  }

  const archCtx = archCanvas.getContext("2d");
  const streamCtx = streamCanvas.getContext("2d");
  if (!archCtx || !streamCtx) return null;

  return {
    loadingEl,
    loadingTextEl,
    stageRoot,
    archPane,
    archCanvas,
    archCtx,
    streamPane,
    streamCanvas,
    streamCtx,
    milestoneBadgeEl,
    featureTimelineEl,
    zoomReadoutEl,
    streamHoverEl,
  };
}

export function initProtoD(): void {
  const dom = queryDomRefs();
  if (!dom) return;

  loadTimelineData()
    .then((data) => {
      const app = new ArchipelagoApp(dom, data);
      app.start();
    })
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      dom.loadingTextEl.textContent = `Failed to load Chromium timeline data: ${msg}`;
    });
}
