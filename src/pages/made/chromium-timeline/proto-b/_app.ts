/**
 * Prototype B — Sankey Minimap + Precision Swimlanes
 *
 * Top (~24%): Full-range stacked stage-flow streamgraph/Sankey minimap (Canvas 2D)
 *   with Chrome milestone markers (highlighting the Sep 2026 4-wk -> 2-wk cadence shift),
 *   pipeline transition pills, interactive date viewport brush, and playhead scrubber.
 * Bottom (~76%): Virtualized DPR-scaled Feature Swimlanes (Canvas 2D) with adaptive
 *   left gutter (Compact Barcode -> Balanced -> Detailed semantic zoom), hatched Origin Trial
 *   bands, shipped adoption sparkline ribbons, event pips, LinkAge-style rising bubbles,
 *   hover tooltips, and click-to-follow inspector integration.
 */

import {
  DAY_MS,
  EVENT_META,
  STAGE_META,
  computeStageFlows,
  formatPct,
  getAdoptionAtTime,
  getMilestoneAtTime,
  getStageAtTime,
  loadTimelineData,
  parseMs,
  sliceDataset,
} from "../_data";
import {
  PlaybackEngine,
  createSharedShell,
  el,
  readUrlState,
  writeUrlState,
  type SharedShellHandle,
} from "../_chrome-ui";
import type {
  DatasetSlice,
  EventType,
  Feature,
  Milestone,
  SignalView,
  StageEntry,
  StageFlowSummary,
  StageKey,
  TimelineDataset,
  TimelineEvent,
} from "../_types";

type SortMode = "ship" | "activity" | "adoption" | "category" | "ot";
type DensityKey = "compact" | "balanced" | "detailed";
type BrushMode = "create" | "move" | "left" | "right";
type Point2D = readonly [number, number];

interface FeatureSegment {
  stage: StageKey;
  startMs: number;
  endMs: number;
  meta: StageEntry | null;
  bridge: boolean;
}

interface TrackBounds {
  gutterW: number;
  trackX0: number;
  trackX1: number;
  trackW: number;
  hasScrollbar: boolean;
}

interface BrushDragState {
  mode: BrushMode;
  downX: number;
  moved: boolean;
  anchorMs: number;
  origStart: number;
  origEnd: number;
}

interface ScrollbarDragState {
  downY: number;
  startScrollY: number;
}

interface BubbleParticle {
  tMs: number;
  rowIdx: number;
  type: EventType;
  color: string;
  featureId: number;
  age: number;
  life: number;
  vy: number;
  wobbleAmp: number;
  wobbleFreq: number;
  phase: number;
  radius: number;
  showTag: boolean;
}

interface TrackRipple {
  tMs: number;
  rowIdx: number;
  color: string;
  age: number;
  life: number;
  maxR: number;
}

interface HatchPatterns {
  active: CanvasPattern | null;
  ghost: CanvasPattern | null;
}

interface ExtraControlRefs {
  container: HTMLDivElement;
  sortSelectEl: HTMLSelectElement;
  densityBtns: HTMLButtonElement[];
  adoptedCheckboxEl: HTMLInputElement;
  adoptedLabelEl: HTMLLabelElement;
}

interface ProtoBState {
  data: TimelineDataset;
  startStr: string;
  endStr: string;
  startMs: number;
  endMs: number;
  category: string;
  onlyAdopted: boolean;
  sortMode: SortMode;
  selectedFeatureId: number | null;

  sliced: DatasetSlice | null;
  sortedFeatures: Feature[];
  featureSegments: Map<number, FeatureSegment[]>;
  featureRowIndex: Map<number, number>;
  shippedMsSorted: number[];
  eventTimesSorted: number[];
  flows: StageFlowSummary | null;
  maxFlowTotal: number;
  twoWeekStartMilestone: Milestone | null;

  viewStartMs: number;
  viewEndMs: number;

  rowH: number;
  targetRowH: number;
  scrollY: number;
  targetScrollY: number;
  smoothScroll: boolean;
  hasInteracted: boolean;

  playheadMs: number;

  minimapW: number;
  minimapH: number;
  lanesW: number;
  lanesH: number;
  dpr: number;

  hoveredRow: number;
  hoveredEvent: TimelineEvent | null;
  hoverCanvasX: number;
  hoverCanvasY: number;
  isPointerInLanes: boolean;
  isPointerInMinimap: boolean;
  minimapHoverX: number;
  minimapHoverY: number;

  brushDrag: BrushDragState | null;
  scrollbarDrag: ScrollbarDragState | null;

  particles: BubbleParticle[];
  ripples: TrackRipple[];

  lastStatsText: string;
}

interface ProtoBRefs {
  minimapPane: HTMLElement;
  lanesPane: HTMLElement;
  minimapCanvas: HTMLCanvasElement;
  lanesCanvas: HTMLCanvasElement;
  minimapCtx: CanvasRenderingContext2D;
  lanesCtx: CanvasRenderingContext2D;
  zoomPillEl: HTMLElement;
  zoomRangeEl: HTMLElement;
  zoomResetBtn: HTMLButtonElement;
  minimapHintEl: HTMLElement;
  flowsLeftEl: HTMLElement;
  flowsRightEl: HTMLElement;
  emptyStateEl: HTMLElement;
  resetFiltersBtn: HTMLButtonElement;
  lanesHintEl: HTMLElement;
}

interface ProtoBContext {
  state: ProtoBState;
  refs: ProtoBRefs;
  extra: ExtraControlRefs;
  patterns: HatchPatterns;
  shell: SharedShellHandle;
  engine: PlaybackEngine | null;
}

// Stack order bottom -> top so Shipped rises steadily as a base wave
const STACK_ORDER: readonly StageKey[] = ["shipped", "shipping", "origin_trial", "prototype", "incubating"];

const DENSITY_PRESETS: Record<DensityKey, number> = {
  compact: 7,
  balanced: 19,
  detailed: 36,
};

const ROW_H_MIN = 5;
const ROW_H_MAX = 38;
const AXIS_H = 28;
const MINIMAP_AXIS_H = 22;
const SCROLLBAR_W = 10;
const MIN_ZOOM_SPAN_MS = 7 * DAY_MS;
const MAX_PARTICLES = 260;

const STAGE_ORIGIN_TRIAL: StageKey = "origin_trial";
const STAGE_SHIPPED: StageKey = "shipped";
const STAGE_INCUBATING: StageKey = "incubating";
const STAGE_PROTOTYPE: StageKey = "prototype";
const EVENT_LGTM: EventType = "lgtm";

const STAGE_RANK: Record<StageKey, number> = {
  shipped: 4,
  shipping: 3,
  origin_trial: 2,
  prototype: 1,
  incubating: 0,
};

const FONT_MONO_FAMILY = 'ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace';
const FONT_SANS_FAMILY = 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
const FONT_MONO_8_5_BOLD = `700 8.5px ${FONT_MONO_FAMILY}`;
const FONT_MONO_9_SEMI = `600 9px ${FONT_MONO_FAMILY}`;
const FONT_MONO_9_5_MED = `500 9.5px ${FONT_MONO_FAMILY}`;
const FONT_MONO_9_5_SEMI = `600 9.5px ${FONT_MONO_FAMILY}`;
const FONT_MONO_9_5_BOLD = `700 9.5px ${FONT_MONO_FAMILY}`;
const FONT_MONO_10_MED = `500 10px ${FONT_MONO_FAMILY}`;
const FONT_MONO_10_SEMI = `600 10px ${FONT_MONO_FAMILY}`;
const FONT_MONO_10_BOLD = `700 10px ${FONT_MONO_FAMILY}`;
const FONT_MONO_10_5_BOLD = `700 10.5px ${FONT_MONO_FAMILY}`;
const FONT_SANS_9_5_MED = `500 9.5px ${FONT_SANS_FAMILY}`;

const COLOR_BG = "#070b12";
const COLOR_ACCENT = "#38bdf8";
const COLOR_SHIPPED = "#10b981";
const COLOR_LGTM = "#34d399";
const COLOR_MUTED = "#64748b";
const COLOR_SLATE_SUBTLE = "rgba(148, 163, 184, 0.2)";
const COLOR_SKY_TINT_HEADER = "rgba(56, 189, 248, 0.08)";

const ALIGN_LEFT: CanvasTextAlign = "left";
const ALIGN_CENTER: CanvasTextAlign = "center";
const ALIGN_RIGHT: CanvasTextAlign = "right";
const BASELINE_MIDDLE: CanvasTextBaseline = "middle";
const BASELINE_TOP: CanvasTextBaseline = "top";

const CURSOR_GRAB = "grab";
const CURSOR_GRABBING = "grabbing";
const CURSOR_EW_RESIZE = "ew-resize";
const CURSOR_CROSSHAIR = "crosshair";
const CURSOR_POINTER = "pointer";
const CURSOR_DEFAULT = "default";

const SIGNAL_POSITIVE = ["positive", "shipped", "in development"];
const SIGNAL_NEGATIVE = ["negative", "harmful", "oppose"];
const SIGNAL_NEUTRAL = ["neutral", "defer", "worth", "under", "mixed"];

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  const n = Number.parseInt(clean, 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r},${g},${b},${alpha})`;
}

function formatShortDate(ms: number): string {
  return new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
}

function formatMonthOnly(ms: number): string {
  return new Date(ms).toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" });
}

function formatMonthYear(ms: number): string {
  return new Date(ms).toLocaleDateString("en-GB", { month: "short", year: "2-digit", timeZone: "UTC" });
}

function createHatchPatterns(ctx: CanvasRenderingContext2D): HatchPatterns {
  const makePattern = (bgFill: string, stripeStroke: string, lineWidth: number): CanvasPattern | null => {
    const c = document.createElement("canvas");
    c.width = 8;
    c.height = 8;
    const g = c.getContext("2d");
    if (!g) return null;
    g.fillStyle = bgFill;
    g.fillRect(0, 0, 8, 8);
    g.strokeStyle = stripeStroke;
    g.lineWidth = lineWidth;
    g.beginPath();
    g.moveTo(-2, 8);
    g.lineTo(8, -2);
    g.moveTo(2, 12);
    g.lineTo(12, 2);
    g.stroke();
    return ctx.createPattern(c, "repeat");
  };

  return {
    active: makePattern("rgba(245, 158, 11, 0.28)", "rgba(251, 191, 36, 0.62)", 1.35),
    ghost: makePattern("rgba(245, 158, 11, 0.08)", "rgba(245, 158, 11, 0.22)", 1.0),
  };
}

function classifySignal(sig: SignalView | null | undefined): { color: string; tone: string } {
  if (!sig || !sig.text) return { color: "#475569", tone: "none" };
  const t = sig.text.toLowerCase();
  if (SIGNAL_POSITIVE.some((k) => t.includes(k))) return { color: COLOR_SHIPPED, tone: "pos" };
  if (SIGNAL_NEGATIVE.some((k) => t.includes(k))) return { color: "#fb7185", tone: "neg" };
  if (SIGNAL_NEUTRAL.some((k) => t.includes(k))) return { color: "#f59e0b", tone: "mid" };
  return { color: COLOR_MUTED, tone: "none" };
}

function computeGutterWidth(rowH: number, canvasW: number): number {
  const maxW = Math.min(228, Math.max(152, Math.round(canvasW * 0.22)));
  if (rowH <= 9.5) return 26;
  if (rowH >= 15) return maxW;
  const t = (rowH - 9.5) / (15 - 9.5);
  const s = t * t * (3 - 2 * t);
  return Math.round(26 + (maxW - 26) * s);
}

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (maxWidth <= 8) return "";
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ellipsis = "…";
  const ellW = ctx.measureText(ellipsis).width;
  let lo = 0;
  let hi = text.length;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (ctx.measureText(text.slice(0, mid)).width + ellW <= maxWidth) lo = mid;
    else hi = mid;
  }
  return text.slice(0, lo).trimEnd() + ellipsis;
}

function computeSegmentEndMs(
  cur: StageEntry,
  next: StageEntry | undefined,
  lastActiveMs: number,
  rangeEndMs: number,
): number {
  const segStart = cur.tMs;
  if (next) return Math.max(segStart, next.tMs);
  if (cur.stage === STAGE_SHIPPED) return Math.max(segStart + 7 * DAY_MS, rangeEndMs);
  if (cur.stage === STAGE_ORIGIN_TRIAL && cur.endMs !== null) {
    return Math.max(segStart + 7 * DAY_MS, cur.endMs, lastActiveMs || segStart);
  }
  return Math.max(segStart + 10 * DAY_MS, lastActiveMs || segStart + 10 * DAY_MS);
}

function buildFeatureSegments(feature: Feature, rangeEndMs: number): FeatureSegment[] {
  const stages = feature.stages;
  if (!stages.length) {
    const s0 = Number.isFinite(feature.createdMs) ? feature.createdMs : rangeEndMs - 30 * DAY_MS;
    const s1 = Math.max(s0 + 10 * DAY_MS, feature.lastActiveMs || s0 + 10 * DAY_MS);
    return [{ stage: feature.currentStage || STAGE_INCUBATING, startMs: s0, endMs: s1, meta: null, bridge: false }];
  }

  const segs: FeatureSegment[] = [];
  for (let i = 0; i < stages.length; i++) {
    const cur = stages[i];
    const next = stages[i + 1];
    const segStart = cur.tMs;
    const segEnd = computeSegmentEndMs(cur, next, feature.lastActiveMs, rangeEndMs);

    if (
      cur.stage === STAGE_ORIGIN_TRIAL &&
      cur.endMs !== null &&
      next &&
      cur.endMs > segStart + DAY_MS &&
      cur.endMs < next.tMs - 3 * DAY_MS
    ) {
      segs.push({ stage: STAGE_ORIGIN_TRIAL, startMs: segStart, endMs: cur.endMs, meta: cur, bridge: false });
      segs.push({ stage: STAGE_PROTOTYPE, startMs: cur.endMs, endMs: next.tMs, meta: cur, bridge: true });
    } else {
      segs.push({ stage: cur.stage, startMs: segStart, endMs: segEnd, meta: cur, bridge: false });
    }
  }
  return segs;
}

function getOriginTrialStartMs(feature: Feature): number | null {
  const st = feature.stages.find((s) => s.stage === STAGE_ORIGIN_TRIAL);
  return st ? st.tMs : null;
}

function getShipBand(f: Feature, startMs: number, endMs: number): number {
  if (f.shippedMs !== null && f.shippedMs >= startMs && f.shippedMs <= endMs) return 0;
  if (f.shippedMs === null || f.shippedMs > endMs) return 1;
  return 2;
}

function compareByShip(a: Feature, b: Feature, startMs: number, endMs: number): number {
  const ba = getShipBand(a, startMs, endMs);
  const bb = getShipBand(b, startMs, endMs);
  if (ba !== bb) return ba - bb;
  if (ba === 0) {
    if (a.shippedMs !== b.shippedMs) return (a.shippedMs ?? 0) - (b.shippedMs ?? 0);
    const actDiff = b.counts.totalActivity - a.counts.totalActivity;
    if (actDiff !== 0) return actDiff;
  } else if (ba === 1) {
    const rankDiff = (STAGE_RANK[b.currentStage] ?? 0) - (STAGE_RANK[a.currentStage] ?? 0);
    if (rankDiff !== 0) return rankDiff;
    const actDiff = b.counts.totalActivity - a.counts.totalActivity;
    if (actDiff !== 0) return actDiff;
  } else if (a.shippedMs !== b.shippedMs) {
    return (b.shippedMs ?? 0) - (a.shippedMs ?? 0);
  }
  return a.name.localeCompare(b.name);
}

function compareByActivity(a: Feature, b: Feature): number {
  const actDiff = b.counts.totalActivity - a.counts.totalActivity;
  if (actDiff !== 0) return actDiff;
  const lgtmDiff = b.counts.lgtms - a.counts.lgtms;
  if (lgtmDiff !== 0) return lgtmDiff;
  return a.name.localeCompare(b.name);
}

function compareByAdoption(a: Feature, b: Feature): number {
  const aHas = a.adoption ? 1 : 0;
  const bHas = b.adoption ? 1 : 0;
  if (aHas !== bHas) return bHas - aHas;
  if (a.adoption && b.adoption) {
    const aPct = a.adoption.latestPct ?? a.adoption.peakPct ?? 0;
    const bPct = b.adoption.latestPct ?? b.adoption.peakPct ?? 0;
    if (aPct !== bPct) return bPct - aPct;
  }
  const shipDiff = (a.shippedMs ?? Infinity) - (b.shippedMs ?? Infinity);
  if (shipDiff !== 0) return shipDiff;
  return b.counts.totalActivity - a.counts.totalActivity;
}

function compareByCategory(a: Feature, b: Feature): number {
  const catDiff = (a.category || "Miscellaneous").localeCompare(b.category || "Miscellaneous");
  if (catDiff !== 0) return catDiff;
  const shipDiff = (a.shippedMs ?? Infinity) - (b.shippedMs ?? Infinity);
  if (shipDiff !== 0) return shipDiff;
  return a.firstMs - b.firstMs;
}

function compareByOriginTrial(a: Feature, b: Feature): number {
  const aOt = getOriginTrialStartMs(a);
  const bOt = getOriginTrialStartMs(b);
  const aHas = aOt !== null || a.otMilestones ? 1 : 0;
  const bHas = bOt !== null || b.otMilestones ? 1 : 0;
  if (aHas !== bHas) return bHas - aHas;
  if (aHas && bHas) {
    const tDiff = (aOt ?? Infinity) - (bOt ?? Infinity);
    if (tDiff !== 0) return tDiff;
  }
  const shipDiff = (a.shippedMs ?? Infinity) - (b.shippedMs ?? Infinity);
  if (shipDiff !== 0) return shipDiff;
  return a.name.localeCompare(b.name);
}

function sortFeaturesList(features: readonly Feature[], sortMode: SortMode, startMs: number, endMs: number): Feature[] {
  const arr = [...features];
  switch (sortMode) {
    case "ship":
      arr.sort((a, b) => compareByShip(a, b, startMs, endMs));
      break;
    case "activity":
      arr.sort(compareByActivity);
      break;
    case "adoption":
      arr.sort(compareByAdoption);
      break;
    case "category":
      arr.sort(compareByCategory);
      break;
    case "ot":
      arr.sort(compareByOriginTrial);
      break;
  }
  return arr;
}

function countSortedLE(sortedArr: readonly number[], target: number): number {
  let lo = 0;
  let hi = sortedArr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sortedArr[mid] <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function drawSmoothPolyline(ctx: CanvasRenderingContext2D, pts: readonly Point2D[], reverse = false): void {
  const n = pts.length;
  if (!n) return;
  if (!reverse) {
    ctx.moveTo(pts[0][0], pts[0][1]);
    if (n === 1) return;
    if (n === 2) {
      ctx.lineTo(pts[1][0], pts[1][1]);
      return;
    }
    for (let i = 1; i < n - 1; i++) {
      const mx = (pts[i][0] + pts[i + 1][0]) * 0.5;
      const my = (pts[i][1] + pts[i + 1][1]) * 0.5;
      ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
    }
    ctx.lineTo(pts[n - 1][0], pts[n - 1][1]);
    return;
  }

  ctx.lineTo(pts[n - 1][0], pts[n - 1][1]);
  if (n === 1) return;
  if (n === 2) {
    ctx.lineTo(pts[0][0], pts[0][1]);
    return;
  }
  for (let i = n - 2; i >= 1; i--) {
    const mx = (pts[i][0] + pts[i - 1][0]) * 0.5;
    const my = (pts[i][1] + pts[i - 1][1]) * 0.5;
    ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
  }
  ctx.lineTo(pts[0][0], pts[0][1]);
}

function drawRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  if (rad <= 0.4) {
    ctx.rect(x, y, w, h);
    return;
  }
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

// ---- Coordinate & Layout Helpers ----

function isZoomed(state: ProtoBState): boolean {
  return state.viewStartMs > state.startMs + 60_000 || state.viewEndMs < state.endMs - 60_000;
}

function maxScrollY(state: ProtoBState, rowH = state.rowH): number {
  const viewportH = Math.max(1, state.lanesH - AXIS_H);
  return Math.max(0, state.sortedFeatures.length * rowH - viewportH);
}

function timeToMinimapX(state: ProtoBState, tMs: number): number {
  const span = Math.max(1, state.endMs - state.startMs);
  return ((tMs - state.startMs) / span) * state.minimapW;
}

function minimapXToTime(state: ProtoBState, x: number): number {
  const frac = clamp(x / Math.max(1, state.minimapW), 0, 1);
  return state.startMs + frac * (state.endMs - state.startMs);
}

function getTrackBounds(state: ProtoBState): TrackBounds {
  const gutterW = computeGutterWidth(state.rowH, state.lanesW);
  const hasScrollbar = state.sortedFeatures.length * state.rowH > Math.max(1, state.lanesH - AXIS_H);
  const rightPad = hasScrollbar ? SCROLLBAR_W + 6 : 8;
  const trackX0 = gutterW;
  const trackX1 = Math.max(trackX0 + 40, state.lanesW - rightPad);
  return { gutterW, trackX0, trackX1, trackW: trackX1 - trackX0, hasScrollbar };
}

function timeToLaneX(state: ProtoBState, tMs: number, trackX0: number, trackW: number): number {
  const span = Math.max(1, state.viewEndMs - state.viewStartMs);
  return trackX0 + ((tMs - state.viewStartMs) / span) * trackW;
}

function laneXToTime(state: ProtoBState, x: number, trackX0: number, trackW: number): number {
  const frac = clamp((x - trackX0) / Math.max(1, trackW), 0, 1);
  return state.viewStartMs + frac * (state.viewEndMs - state.viewStartMs);
}

function getScrollbarMetrics(state: ProtoBState) {
  const viewportH = Math.max(1, state.lanesH - AXIS_H);
  const contentH = Math.max(viewportH, state.sortedFeatures.length * state.rowH);
  const trackTop = AXIS_H + 4;
  const trackH = Math.max(20, viewportH - 8);
  const thumbH = clamp((viewportH / contentH) * trackH, 24, trackH);
  const maxS = Math.max(1, contentH - viewportH);
  const thumbY = trackTop + (state.scrollY / maxS) * (trackH - thumbH);
  return { trackTop, trackH, thumbY, thumbH, maxS };
}

function getMinimapHitZone(state: ProtoBState, x: number): BrushMode {
  if (!isZoomed(state)) return "create";
  const bx0 = timeToMinimapX(state, state.viewStartMs);
  const bx1 = timeToMinimapX(state, state.viewEndMs);
  if (Math.abs(x - bx0) <= 8) return "left";
  if (Math.abs(x - bx1) <= 8) return "right";
  if (x > bx0 + 8 && x < bx1 - 8) return "move";
  return "create";
}

function getCursorForMinimapZone(zone: BrushMode): string {
  if (zone === "left" || zone === "right") return CURSOR_EW_RESIZE;
  if (zone === "move") return CURSOR_GRAB;
  return CURSOR_CROSSHAIR;
}

// ---- Minimap Rendering ----

function drawMinimapCadenceShift(ctx: CanvasRenderingContext2D, state: ProtoBState, W: number, H: number): void {
  const twoWkM = state.twoWeekStartMilestone;
  if (!twoWkM) return;
  const shiftX = timeToMinimapX(state, twoWkM.stableMs);
  if (shiftX <= 0 || shiftX >= W) return;

  ctx.fillStyle = COLOR_SKY_TINT_HEADER;
  ctx.fillRect(shiftX, 0, W - shiftX, MINIMAP_AXIS_H);
  ctx.fillStyle = "rgba(56, 189, 248, 0.032)";
  ctx.fillRect(shiftX, MINIMAP_AXIS_H, W - shiftX, H - MINIMAP_AXIS_H);

  ctx.fillStyle = "rgba(56, 189, 248, 0.55)";
  ctx.fillRect(shiftX, 0, W - shiftX, 2);

  ctx.save();
  ctx.strokeStyle = "rgba(56, 189, 248, 0.48)";
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(Math.round(shiftX) + 0.5, 0);
  ctx.lineTo(Math.round(shiftX) + 0.5, H);
  ctx.stroke();
  ctx.restore();

  ctx.font = FONT_MONO_9_5_SEMI;
  const badgeTxt = `2-wk cadence · M${twoWkM.mstone}→`;
  const bw = ctx.measureText(badgeTxt).width + 10;
  if (W - shiftX > bw + 14) {
    const bx = shiftX + 6;
    const by = MINIMAP_AXIS_H + 5;
    ctx.fillStyle = "rgba(8, 15, 28, 0.82)";
    ctx.beginPath();
    drawRoundedRect(ctx, bx, by, bw, 15, 3);
    ctx.fill();
    ctx.strokeStyle = "rgba(56, 189, 248, 0.35)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = "#7dd3fc";
    ctx.textBaseline = BASELINE_MIDDLE;
    ctx.textAlign = ALIGN_LEFT;
    ctx.fillText(badgeTxt, bx + 5, by + 8);
  }
  if (shiftX > 100) {
    ctx.fillStyle = "rgba(148, 163, 184, 0.42)";
    ctx.textAlign = ALIGN_RIGHT;
    ctx.textBaseline = BASELINE_MIDDLE;
    ctx.fillText("4-wk cadence", shiftX - 7, MINIMAP_AXIS_H + 12.5);
  }
}

function drawMinimapMilestones(ctx: CanvasRenderingContext2D, state: ProtoBState, W: number, H: number): void {
  const milestones = state.sliced?.milestones ?? [];
  const twoWkM = state.twoWeekStartMilestone;
  ctx.font = FONT_MONO_10_SEMI;
  ctx.textBaseline = BASELINE_MIDDLE;
  ctx.textAlign = ALIGN_LEFT;
  let lastLabelRight = -40;

  for (const m of milestones) {
    if (m.stableMs < state.startMs || m.stableMs > state.endMs) continue;
    const mx = timeToMinimapX(state, m.stableMs);
    const isTwoWk = twoWkM !== null && m.stableMs >= twoWkM.stableMs;
    const gx = Math.round(mx) + 0.5;

    ctx.strokeStyle = isTwoWk ? "rgba(56, 189, 248, 0.2)" : "rgba(148, 163, 184, 0.12)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(gx, MINIMAP_AXIS_H);
    ctx.lineTo(gx, H);
    ctx.stroke();

    ctx.strokeStyle = isTwoWk ? "rgba(56, 189, 248, 0.6)" : "rgba(148, 163, 184, 0.35)";
    ctx.beginPath();
    ctx.moveTo(gx, MINIMAP_AXIS_H - 5);
    ctx.lineTo(gx, MINIMAP_AXIS_H);
    ctx.stroke();

    const lbl = `M${m.mstone}`;
    const lw = ctx.measureText(lbl).width;
    if (mx + 3 >= lastLabelRight + 4 && mx + lw + 5 <= W) {
      ctx.fillStyle = isTwoWk ? "#bae6fd" : "#94a3b8";
      ctx.fillText(lbl, mx + 3, MINIMAP_AXIS_H * 0.5 + 0.5);
      lastLabelRight = mx + 3 + lw;
    }
  }
}

function drawMinimapRibbons(
  ctx: CanvasRenderingContext2D,
  state: ProtoBState,
  W: number,
  H: number,
  plotTop: number,
  plotBottom: number,
  plotH: number,
): void {
  const series = state.flows?.series ?? [];
  if (series.length < 2 || !state.sortedFeatures.length) return;

  const maxTotal = Math.max(1, state.maxFlowTotal * 1.08);
  const n = series.length;
  const xs = series.map((pt) => timeToMinimapX(state, pt.tMs));
  const cum = new Float64Array(n);

  const layers = STACK_ORDER.map((stageKey) => {
    const bottomPts: Point2D[] = [];
    const topPts: Point2D[] = [];
    for (let i = 0; i < n; i++) {
      const yBot = plotBottom - (cum[i] / maxTotal) * plotH;
      cum[i] += series[i].counts[stageKey] || 0;
      const yTop = plotBottom - (cum[i] / maxTotal) * plotH;
      bottomPts.push([xs[i], yBot]);
      topPts.push([xs[i], yTop]);
    }
    return { color: STAGE_META[stageKey].color, bottomPts, topPts };
  });

  const renderPass = (fillAlpha: number, strokeAlpha: number) => {
    for (const layer of layers) {
      ctx.beginPath();
      drawSmoothPolyline(ctx, layer.topPts, false);
      drawSmoothPolyline(ctx, layer.bottomPts, true);
      ctx.closePath();
      ctx.fillStyle = hexToRgba(layer.color, fillAlpha);
      ctx.fill();

      ctx.beginPath();
      drawSmoothPolyline(ctx, layer.topPts, false);
      ctx.strokeStyle = hexToRgba(layer.color, strokeAlpha);
      ctx.lineWidth = 1.25;
      ctx.stroke();
    }
  };

  const playX = clamp(timeToMinimapX(state, state.playheadMs), 0, W);

  ctx.save();
  ctx.beginPath();
  ctx.rect(playX, MINIMAP_AXIS_H, W - playX, H - MINIMAP_AXIS_H);
  ctx.clip();
  renderPass(0.22, 0.46);
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, MINIMAP_AXIS_H, playX, H - MINIMAP_AXIS_H);
  ctx.clip();
  renderPass(0.5, 0.92);
  ctx.restore();

  ctx.font = FONT_MONO_9_5_MED;
  ctx.fillStyle = "rgba(148, 163, 184, 0.46)";
  ctx.textAlign = ALIGN_LEFT;
  ctx.textBaseline = BASELINE_TOP;
  ctx.fillText(`${state.maxFlowTotal} active`, 8, plotTop);
}

function drawMinimapBrush(ctx: CanvasRenderingContext2D, state: ProtoBState, W: number, H: number): void {
  if (!isZoomed(state)) return;
  const bx0 = clamp(timeToMinimapX(state, state.viewStartMs), 0, W);
  const bx1 = clamp(timeToMinimapX(state, state.viewEndMs), 0, W);

  ctx.fillStyle = "rgba(4, 7, 13, 0.56)";
  if (bx0 > 0) ctx.fillRect(0, MINIMAP_AXIS_H, bx0, H - MINIMAP_AXIS_H);
  if (bx1 < W) ctx.fillRect(bx1, MINIMAP_AXIS_H, W - bx1, H - MINIMAP_AXIS_H);

  ctx.fillStyle = "rgba(56, 189, 248, 0.06)";
  ctx.fillRect(bx0, MINIMAP_AXIS_H, bx1 - bx0, H - MINIMAP_AXIS_H);

  ctx.strokeStyle = "rgba(56, 189, 248, 0.88)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(Math.round(bx0) + 0.5, MINIMAP_AXIS_H);
  ctx.lineTo(Math.round(bx0) + 0.5, H);
  ctx.moveTo(Math.round(bx1) + 0.5, MINIMAP_AXIS_H);
  ctx.lineTo(Math.round(bx1) + 0.5, H);
  ctx.stroke();

  ctx.strokeStyle = "rgba(56, 189, 248, 0.45)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(bx0, MINIMAP_AXIS_H + 0.5);
  ctx.lineTo(bx1, MINIMAP_AXIS_H + 0.5);
  ctx.moveTo(bx0, H - 0.5);
  ctx.lineTo(bx1, H - 0.5);
  ctx.stroke();

  const handleH = Math.min(26, Math.max(16, (H - MINIMAP_AXIS_H) * 0.24));
  const handleY = MINIMAP_AXIS_H + (H - MINIMAP_AXIS_H - handleH) * 0.5;
  for (const hx of [bx0, bx1]) {
    const clampedX = clamp(hx, 3, W - 3);
    ctx.fillStyle = "#0d1729";
    ctx.strokeStyle = COLOR_ACCENT;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    drawRoundedRect(ctx, clampedX - 3.5, handleY, 7, handleH, 3);
    ctx.fill();
    ctx.stroke();

    ctx.strokeStyle = "rgba(186, 230, 253, 0.7)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(clampedX, handleY + 5);
    ctx.lineTo(clampedX, handleY + handleH - 5);
    ctx.stroke();
  }
}

function drawMinimapPlayhead(ctx: CanvasRenderingContext2D, state: ProtoBState, W: number, H: number): void {
  const phX = timeToMinimapX(state, state.playheadMs);
  if (phX < -1 || phX > W + 1) return;
  const px = Math.round(phX) + 0.5;
  ctx.strokeStyle = COLOR_ACCENT;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(px, 0);
  ctx.lineTo(px, H);
  ctx.stroke();

  ctx.fillStyle = COLOR_ACCENT;
  ctx.beginPath();
  ctx.moveTo(px - 4.5, 0);
  ctx.lineTo(px + 4.5, 0);
  ctx.lineTo(px, 6.5);
  ctx.closePath();
  ctx.fill();
}

function drawMinimapHover(ctx: CanvasRenderingContext2D, state: ProtoBState, W: number, H: number): void {
  const series = state.flows?.series ?? [];
  if (!state.isPointerInMinimap || state.brushDrag || state.minimapHoverX < 0 || series.length < 2) return;

  const hx = clamp(state.minimapHoverX, 0, W);
  const hMs = minimapXToTime(state, hx);

  ctx.strokeStyle = "rgba(237, 242, 247, 0.32)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(Math.round(hx) + 0.5, MINIMAP_AXIS_H);
  ctx.lineTo(Math.round(hx) + 0.5, H);
  ctx.stroke();

  const frac = clamp((hMs - state.startMs) / Math.max(1, state.endMs - state.startMs), 0, 1);
  const bIdx = Math.min(series.length - 1, Math.round(frac * (series.length - 1)));
  const bucket = series[bIdx];
  if (!bucket) return;

  const milestones = state.sliced?.milestones ?? [];
  const m = getMilestoneAtTime(milestones, hMs);
  const milestoneSuffix = m ? ` · M${m.mstone}` : "";
  const parts = [
    { txt: `${formatShortDate(hMs)}${milestoneSuffix}`, color: "#edf2f7" },
    { txt: `Ship ${bucket.counts.shipped}`, color: STAGE_META.shipped.color },
    { txt: `I2S ${bucket.counts.shipping}`, color: STAGE_META.shipping.color },
    { txt: `OT ${bucket.counts.origin_trial}`, color: STAGE_META.origin_trial.color },
    { txt: `I2P ${bucket.counts.prototype}`, color: STAGE_META.prototype.color },
  ];

  ctx.font = FONT_MONO_10_SEMI;
  const gap = 8;
  let totalW = 12;
  const widths = parts.map((p) => {
    const w = ctx.measureText(p.txt).width;
    totalW += w + gap;
    return w;
  });
  totalW -= gap;

  const boxH = 19;
  let bx = hx + 10;
  if (bx + totalW > W - 8) bx = Math.max(8, hx - totalW - 10);
  const by = clamp(state.minimapHoverY - 26, MINIMAP_AXIS_H + 4, H - boxH - 28);

  ctx.fillStyle = "rgba(9, 14, 24, 0.92)";
  ctx.strokeStyle = "rgba(148, 163, 184, 0.34)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  drawRoundedRect(ctx, bx, by, totalW, boxH, 4);
  ctx.fill();
  ctx.stroke();

  let cx = bx + 6;
  ctx.textAlign = ALIGN_LEFT;
  ctx.textBaseline = BASELINE_MIDDLE;
  for (let i = 0; i < parts.length; i++) {
    ctx.fillStyle = parts[i].color;
    ctx.fillText(parts[i].txt, cx, by + boxH * 0.5 + 0.5);
    cx += widths[i] + gap;
  }
}

function drawMinimap(ctx: CanvasRenderingContext2D, state: ProtoBState): void {
  const W = state.minimapW;
  const H = state.minimapH;
  ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);

  ctx.fillStyle = "#080d16";
  ctx.fillRect(0, 0, W, H);

  ctx.fillStyle = "#0b111d";
  ctx.fillRect(0, 0, W, MINIMAP_AXIS_H);
  ctx.strokeStyle = "rgba(148, 163, 184, 0.16)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, MINIMAP_AXIS_H + 0.5);
  ctx.lineTo(W, MINIMAP_AXIS_H + 0.5);
  ctx.stroke();

  const plotTop = MINIMAP_AXIS_H + 8;
  const plotBottom = H - 2;
  const plotH = Math.max(20, plotBottom - plotTop);

  drawMinimapCadenceShift(ctx, state, W, H);

  ctx.strokeStyle = "rgba(148, 163, 184, 0.08)";
  ctx.lineWidth = 1;
  const midY = Math.round(plotTop + plotH * 0.5) + 0.5;
  ctx.beginPath();
  ctx.moveTo(0, midY);
  ctx.lineTo(W, midY);
  ctx.stroke();

  drawMinimapMilestones(ctx, state, W, H);
  drawMinimapRibbons(ctx, state, W, H, plotTop, plotBottom, plotH);
  drawMinimapBrush(ctx, state, W, H);
  drawMinimapPlayhead(ctx, state, W, H);
  drawMinimapHover(ctx, state, W, H);
}

// ---- Swimlanes Rendering Helpers ----

function getBaseBarHeight(rowH: number): number {
  if (rowH <= 8.5) return Math.max(2.5, rowH - 2);
  if (rowH < 24) return clamp(rowH * 0.36, 4.5, 8);
  return 9;
}

function getRowAlpha(hasFollow: boolean, isSelected: boolean, isHovered: boolean): number {
  if (!hasFollow || isSelected) return 1;
  return isHovered ? 0.92 : 0.34;
}

function getSegmentHeight(
  seg: FeatureSegment,
  baseBarH: number,
  rowH: number,
  isDetailed: boolean,
  hasAdoption: boolean,
): number {
  if (seg.stage === STAGE_INCUBATING) return Math.max(2, baseBarH * 0.62);
  if (seg.stage === STAGE_ORIGIN_TRIAL) return Math.min(rowH - 2, baseBarH * 1.48);
  if (seg.bridge) return Math.max(1.8, baseBarH * 0.38);
  if (seg.stage === STAGE_SHIPPED && isDetailed && hasAdoption) return 5;
  return baseBarH;
}

function getSegmentFillAlpha(seg: FeatureSegment): number {
  if (seg.bridge) return 0.45;
  if (seg.stage === STAGE_SHIPPED) return 0.72;
  if (seg.stage === STAGE_INCUBATING) return 0.75;
  return 0.9;
}

function getGutterBg(isSelected: boolean, isHovered: boolean, rowIdx: number, rowH: number): string {
  if (isSelected) return "#0e1a2d";
  if (isHovered) return "#111927";
  if ((rowIdx & 1) === 1 && rowH >= 16) return "#090f1a";
  return COLOR_BG;
}

function getTitleColor(isSelected: boolean, isHovered: boolean): string {
  if (isSelected) return "#f0f9ff";
  if (isHovered) return "#ffffff";
  return "#dbe4f0";
}

function getGithubDotRadius(type: EventType, rowH: number, isDetailed: boolean): number {
  const isIssue = type === "github_issue";
  if (rowH <= 9) return isIssue ? 1.5 : 1.15;
  if (isDetailed) return isIssue ? 3.0 : 2.2;
  return isIssue ? 2.2 : 1.65;
}

function getTickHeight(type: EventType, rowH: number, isDetailed: boolean): number {
  const isBlink = type === "blink_dev";
  if (rowH <= 9) {
    const minH = isBlink ? 3 : 2.5;
    const scale = isBlink ? 0.65 : 0.55;
    return Math.max(minH, rowH * scale);
  }
  if (isDetailed) return isBlink ? 11 : 9;
  return isBlink ? 7 : 6;
}

function getLgtmDiamondRadius(rowH: number, isDetailed: boolean): number {
  if (rowH <= 9) return 2.4;
  return isDetailed ? 5.2 : 3.7;
}

function getParticleRadius(type: EventType): number {
  if (type === EVENT_LGTM) return 5.2;
  if (type === "blink_dev") return 3.7;
  if (type === "github_issue") return 3.5;
  return 2.9;
}

function drawSwimlanesMilestones(
  ctx: CanvasRenderingContext2D,
  state: ProtoBState,
  bounds: TrackBounds,
  H: number,
): void {
  const twoWkM = state.twoWeekStartMilestone;
  const { trackX0, trackX1, trackW } = bounds;
  if (twoWkM) {
    const shiftX = timeToLaneX(state, twoWkM.stableMs, trackX0, trackW);
    if (shiftX < trackX1) {
      const rx = Math.max(trackX0, shiftX);
      ctx.fillStyle = "rgba(56, 189, 248, 0.025)";
      ctx.fillRect(rx, AXIS_H, trackX1 - rx, Math.max(1, H - AXIS_H));
    }
  }

  const milestones = state.sliced?.milestones ?? [];
  for (const m of milestones) {
    if (m.stableMs < state.viewStartMs || m.stableMs > state.viewEndMs) continue;
    const gx = Math.round(timeToLaneX(state, m.stableMs, trackX0, trackW)) + 0.5;
    const isTwoWk = twoWkM !== null && m.stableMs >= twoWkM.stableMs;
    const isShiftBoundary = twoWkM !== null && m.mstone === twoWkM.mstone;

    if (isShiftBoundary) {
      ctx.save();
      ctx.strokeStyle = "rgba(56, 189, 248, 0.34)";
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(gx, AXIS_H);
      ctx.lineTo(gx, H);
      ctx.stroke();
      ctx.restore();
    } else {
      ctx.strokeStyle = isTwoWk ? "rgba(56, 189, 248, 0.11)" : "rgba(148, 163, 184, 0.075)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(gx, AXIS_H);
      ctx.lineTo(gx, H);
      ctx.stroke();
    }
  }
}

function drawRowBackground(
  ctx: CanvasRenderingContext2D,
  state: ProtoBState,
  f: Feature,
  prev: Feature | undefined,
  rowIdx: number,
  y: number,
  isSelected: boolean,
  isHovered: boolean,
  trackX1: number,
): void {
  const rowH = state.rowH;
  if (isSelected) {
    ctx.fillStyle = "rgba(56, 189, 248, 0.11)";
    ctx.fillRect(0, y, trackX1, rowH);
  } else if (isHovered) {
    ctx.fillStyle = "rgba(148, 163, 184, 0.085)";
    ctx.fillRect(0, y, trackX1, rowH);
  } else if (rowH >= 16 && (rowIdx & 1) === 1) {
    ctx.fillStyle = "rgba(255, 255, 255, 0.014)";
    ctx.fillRect(0, y, trackX1, rowH);
  }

  if (!prev || rowH < 10) return;
  const groupChanged =
    (state.sortMode === "category" && prev.category !== f.category) ||
    (state.sortMode === "ship" && prev.shippedMilestone !== f.shippedMilestone);
  if (groupChanged) {
    ctx.strokeStyle = "rgba(148, 163, 184, 0.18)";
  } else if (rowH >= 15) {
    ctx.strokeStyle = "rgba(148, 163, 184, 0.055)";
  } else {
    return;
  }
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, Math.round(y) + 0.5);
  ctx.lineTo(trackX1, Math.round(y) + 0.5);
  ctx.stroke();
}

function drawSingleSegmentGhost(
  ctx: CanvasRenderingContext2D,
  seg: FeatureSegment,
  gx0: number,
  gx1: number,
  by: number,
  bh: number,
  radius: number,
  stageColor: string,
  patterns: HatchPatterns,
): void {
  if (seg.stage === STAGE_ORIGIN_TRIAL) {
    ctx.fillStyle = patterns.ghost ?? "rgba(245, 158, 11, 0.12)";
    ctx.fillRect(gx0, by, gx1 - gx0, bh);
    ctx.strokeStyle = "rgba(245, 158, 11, 0.2)";
    ctx.lineWidth = 0.75;
    ctx.strokeRect(gx0 + 0.5, by + 0.5, Math.max(0, gx1 - gx0 - 1), Math.max(0, bh - 1));
    return;
  }
  ctx.fillStyle = hexToRgba(stageColor, seg.stage === STAGE_SHIPPED ? 0.16 : 0.2);
  ctx.beginPath();
  drawRoundedRect(ctx, gx0, by, gx1 - gx0, bh, radius);
  ctx.fill();
}

function drawSingleSegmentRevealed(
  ctx: CanvasRenderingContext2D,
  seg: FeatureSegment,
  sx0: number,
  rx1: number,
  by: number,
  bh: number,
  trackCenterY: number,
  radius: number,
  stageColor: string,
  isDetailed: boolean,
  patterns: HatchPatterns,
): void {
  if (seg.stage === STAGE_ORIGIN_TRIAL) {
    ctx.fillStyle = patterns.active ?? "rgba(245, 158, 11, 0.35)";
    ctx.fillRect(sx0, by, rx1 - sx0, bh);
    ctx.strokeStyle = "rgba(245, 158, 11, 0.85)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(sx0, by + 0.5);
    ctx.lineTo(rx1, by + 0.5);
    ctx.moveTo(sx0, by + bh - 0.5);
    ctx.lineTo(rx1, by + bh - 0.5);
    ctx.stroke();

    if (isDetailed && rx1 - sx0 > 52 && seg.meta?.milestone) {
      const endTag = seg.meta.endMilestone ? `–${seg.meta.endMilestone}` : "";
      const otTxt = `OT M${seg.meta.milestone}${endTag}`;
      ctx.font = FONT_MONO_9_5_BOLD;
      if (ctx.measureText(otTxt).width + 8 < rx1 - sx0) {
        ctx.fillStyle = "#fef3c7";
        ctx.textAlign = ALIGN_LEFT;
        ctx.textBaseline = BASELINE_MIDDLE;
        ctx.fillText(otTxt, sx0 + 4, trackCenterY + 0.5);
      }
    }
    return;
  }

  ctx.fillStyle = hexToRgba(stageColor, getSegmentFillAlpha(seg));
  ctx.beginPath();
  drawRoundedRect(ctx, sx0, by, rx1 - sx0, bh, radius);
  ctx.fill();
}

function drawRowSegments(
  ctx: CanvasRenderingContext2D,
  state: ProtoBState,
  f: Feature,
  trackCenterY: number,
  baseBarH: number,
  isDetailed: boolean,
  bounds: TrackBounds,
  patterns: HatchPatterns,
): void {
  const segs = state.featureSegments.get(f.id) ?? [];
  const { trackX0, trackW } = bounds;
  const vStart = state.viewStartMs;
  const vEnd = state.viewEndMs;
  const playMs = state.playheadMs;
  const hasAdoption = f.adoption !== null;

  for (const seg of segs) {
    if (seg.endMs < vStart || seg.startMs > vEnd) continue;
    const sClamped = Math.max(vStart, seg.startMs);
    const eClamped = Math.min(vEnd, seg.endMs);
    const sx0 = timeToLaneX(state, sClamped, trackX0, trackW);
    const sx1 = Math.max(sx0 + 1.5, timeToLaneX(state, eClamped, trackX0, trackW));

    const stageColor = (STAGE_META[seg.stage] ?? STAGE_META.incubating).color;
    const bh = getSegmentHeight(seg, baseBarH, state.rowH, isDetailed, hasAdoption);
    const by = trackCenterY - bh * 0.5;
    const radius = state.rowH <= 9 ? 1 : Math.min(2.5, bh * 0.4);

    if (eClamped > Math.max(sClamped, playMs)) {
      const gx0 = timeToLaneX(state, Math.max(sClamped, playMs), trackX0, trackW);
      const gx1 = Math.max(gx0 + 1, sx1);
      drawSingleSegmentGhost(ctx, seg, gx0, gx1, by, bh, radius, stageColor, patterns);
    }

    const revealedEndMs = Math.min(eClamped, playMs);
    if (revealedEndMs > sClamped) {
      const rx1 = Math.max(sx0 + 1.5, timeToLaneX(state, revealedEndMs, trackX0, trackW));
      drawSingleSegmentRevealed(ctx, seg, sx0, rx1, by, bh, trackCenterY, radius, stageColor, isDetailed, patterns);
    }
  }
}

function drawAdoptionSlice(
  ctx: CanvasRenderingContext2D,
  visiblePts: readonly Point2D[],
  baselineY: number,
  y: number,
  rowH: number,
  clipX0: number,
  clipX1: number,
  areaAlpha: number,
  lineAlpha: number,
  lineW: number,
): void {
  if (clipX1 <= clipX0) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(clipX0, y, clipX1 - clipX0, rowH);
  ctx.clip();

  ctx.beginPath();
  ctx.moveTo(visiblePts[0][0], baselineY);
  for (const pt of visiblePts) {
    ctx.lineTo(pt[0], pt[1]);
  }
  ctx.lineTo(visiblePts[visiblePts.length - 1][0], baselineY);
  ctx.closePath();
  ctx.fillStyle = `rgba(16, 185, 129, ${areaAlpha})`;
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(visiblePts[0][0], visiblePts[0][1]);
  for (let k = 1; k < visiblePts.length; k++) {
    ctx.lineTo(visiblePts[k][0], visiblePts[k][1]);
  }
  ctx.strokeStyle = `rgba(52, 211, 153, ${lineAlpha})`;
  ctx.lineWidth = lineW;
  ctx.stroke();
  ctx.restore();
}

function drawRowAdoption(
  ctx: CanvasRenderingContext2D,
  state: ProtoBState,
  f: Feature,
  y: number,
  trackCenterY: number,
  baseBarH: number,
  isDetailed: boolean,
  bounds: TrackBounds,
): void {
  const pts = f.adoption?.pts;
  if (!f.adoption || !pts || pts.length < 2) return;

  const { trackX0, trackX1, trackW } = bounds;
  const peak = Math.max(0.0001, f.adoption.peakPct ?? 0.0001);
  const logScale = clamp(0.35 + 0.65 * (Math.log10(1 + peak * 25) / Math.log10(1 + 30 * 25)), 0.35, 1);
  const ribbonMaxH = Math.max(3, (isDetailed ? state.rowH * 0.54 : state.rowH * 0.44) * logScale);
  const baselineY = trackCenterY + (isDetailed ? 2.5 : baseBarH * 0.5);

  const visiblePts: Point2D[] = [];
  for (const p of pts) {
    if (p.tMs < state.viewStartMs - 15 * DAY_MS) continue;
    if (p.tMs > state.viewEndMs + 15 * DAY_MS) break;
    const px = timeToLaneX(state, p.tMs, trackX0, trackW);
    const py = baselineY - (p.pct / peak) * ribbonMaxH;
    visiblePts.push([px, py]);
  }
  if (visiblePts.length < 2) return;

  const playLaneX = clamp(timeToLaneX(state, state.playheadMs, trackX0, trackW), trackX0, trackX1);
  drawAdoptionSlice(ctx, visiblePts, baselineY, y, state.rowH, playLaneX, trackX1, 0.14, 0.36, 1);
  drawAdoptionSlice(ctx, visiblePts, baselineY, y, state.rowH, trackX0, playLaneX, 0.38, 0.95, isDetailed ? 1.5 : 1.15);

  if (!isDetailed) return;
  const livePct = getAdoptionAtTime(f, Math.min(state.playheadMs, state.viewEndMs));
  const displayPct = livePct ?? f.adoption.latestPct;
  if (displayPct == null) return;

  const lastVisible = visiblePts[visiblePts.length - 1];
  const pctTxt = formatPct(displayPct);
  ctx.font = FONT_MONO_10_BOLD;
  const tw = ctx.measureText(pctTxt).width;
  const anchorX = clamp(Math.min(playLaneX, lastVisible[0]) + 6, trackX0 + 4, trackX1 - tw - 6);
  const labelY = y + 9.5;
  ctx.fillStyle = "rgba(7, 11, 18, 0.78)";
  ctx.beginPath();
  drawRoundedRect(ctx, anchorX - 3, labelY - 6.5, tw + 6, 13, 3);
  ctx.fill();
  ctx.fillStyle = livePct === null ? "rgba(110, 231, 183, 0.52)" : "#6ee7b7";
  ctx.textAlign = ALIGN_LEFT;
  ctx.textBaseline = BASELINE_MIDDLE;
  ctx.fillText(pctTxt, anchorX, labelY);
}

function drawRowShippedDot(
  ctx: CanvasRenderingContext2D,
  state: ProtoBState,
  f: Feature,
  trackCenterY: number,
  isDetailed: boolean,
  bounds: TrackBounds,
): void {
  if (f.shippedMs === null || f.shippedMs < state.viewStartMs || f.shippedMs > state.viewEndMs) return;
  const sx = timeToLaneX(state, f.shippedMs, bounds.trackX0, bounds.trackW);
  const revealed = f.shippedMs <= state.playheadMs;
  let r = 3.2;
  if (state.rowH <= 9) r = 2.1;
  else if (isDetailed) r = 4.2;

  ctx.fillStyle = revealed ? COLOR_SHIPPED : "rgba(16, 185, 129, 0.32)";
  ctx.beginPath();
  ctx.arc(sx, trackCenterY, r, 0, Math.PI * 2);
  ctx.fill();
  if (revealed && state.rowH >= 13) {
    ctx.strokeStyle = COLOR_BG;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}

function drawRowNonLgtmPip(
  ctx: CanvasRenderingContext2D,
  ev: TimelineEvent,
  ex: number,
  trackCenterY: number,
  rowH: number,
  isDetailed: boolean,
  playMs: number,
  hoveredId: string | null,
): void {
  const revealed = ev.tMs <= playMs;
  const isHovEv = hoveredId === ev.id;
  const em = EVENT_META[ev.type] ?? EVENT_META.gate_review;
  let alpha = 0.2;
  if (isHovEv) alpha = 1;
  else if (revealed) alpha = 0.92;

  ctx.fillStyle = hexToRgba(em.color, alpha);
  ctx.strokeStyle = hexToRgba(em.color, alpha);

  if (ev.type === "blink_dev" || ev.type === "gate_review") {
    const th = getTickHeight(ev.type, rowH, isDetailed);
    const baseLineW = ev.type === "blink_dev" ? 1.3 : 1.15;
    ctx.lineWidth = isHovEv ? 2 : baseLineW;
    ctx.beginPath();
    ctx.moveTo(ex, trackCenterY - th * 0.5);
    ctx.lineTo(ex, trackCenterY + th * 0.5);
    ctx.stroke();
    return;
  }

  const r = getGithubDotRadius(ev.type, rowH, isDetailed);
  ctx.beginPath();
  ctx.arc(ex, trackCenterY, isHovEv ? r + 1.5 : r, 0, Math.PI * 2);
  ctx.fill();
}

function drawRowLgtmPip(
  ctx: CanvasRenderingContext2D,
  ev: TimelineEvent,
  ex: number,
  trackCenterY: number,
  rowH: number,
  isDetailed: boolean,
  playMs: number,
  hoveredId: string | null,
): void {
  const revealed = ev.tMs <= playMs;
  const isHovEv = hoveredId === ev.id;
  const d = getLgtmDiamondRadius(rowH, isDetailed) + (isHovEv ? 1.8 : 0);

  ctx.fillStyle = revealed ? COLOR_LGTM : "rgba(52, 211, 153, 0.25)";
  ctx.beginPath();
  ctx.moveTo(ex, trackCenterY - d);
  ctx.lineTo(ex + d, trackCenterY);
  ctx.lineTo(ex, trackCenterY + d);
  ctx.lineTo(ex - d, trackCenterY);
  ctx.closePath();
  ctx.fill();

  if (revealed && rowH >= 14) {
    ctx.strokeStyle = isHovEv ? "#ffffff" : "#06281e";
    ctx.lineWidth = isHovEv ? 1.4 : 0.9;
    ctx.stroke();
  }
  if (revealed && isDetailed && d >= 5) {
    ctx.strokeStyle = "#042219";
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(ex - 2.1, trackCenterY + 0.1);
    ctx.lineTo(ex - 0.5, trackCenterY + 1.7);
    ctx.lineTo(ex + 2.3, trackCenterY - 1.6);
    ctx.stroke();
  }
}

function drawRowEvents(
  ctx: CanvasRenderingContext2D,
  state: ProtoBState,
  f: Feature,
  trackCenterY: number,
  isDetailed: boolean,
  bounds: TrackBounds,
): void {
  if (!f.events.length) return;
  const hoveredId = state.hoveredEvent?.id ?? null;
  const lgtmQueue: TimelineEvent[] = [];
  let lastNonLgtmX = -999;

  for (const ev of f.events) {
    if (ev.tMs < state.viewStartMs) continue;
    if (ev.tMs > state.viewEndMs) break;
    if (ev.type === EVENT_LGTM) {
      lgtmQueue.push(ev);
      continue;
    }
    const ex = timeToLaneX(state, ev.tMs, bounds.trackX0, bounds.trackW);
    if (ex - lastNonLgtmX < 2.2) continue;
    lastNonLgtmX = ex;
    drawRowNonLgtmPip(ctx, ev, ex, trackCenterY, state.rowH, isDetailed, state.playheadMs, hoveredId);
  }

  for (const ev of lgtmQueue) {
    const ex = timeToLaneX(state, ev.tMs, bounds.trackX0, bounds.trackW);
    drawRowLgtmPip(ctx, ev, ex, trackCenterY, state.rowH, isDetailed, state.playheadMs, hoveredId);
  }
}

function drawRowDetailedMeta(
  ctx: CanvasRenderingContext2D,
  f: Feature,
  y: number,
  rowH: number,
  gutterW: number,
): void {
  const subY = y + rowH - 9.5;
  let sx = 12;

  if (f.counts.lgtms > 0) {
    const lTxt = `✓${f.counts.lgtms}`;
    ctx.font = FONT_MONO_9_5_BOLD;
    const lw = ctx.measureText(lTxt).width + 6;
    ctx.fillStyle = "rgba(52, 211, 153, 0.16)";
    ctx.beginPath();
    drawRoundedRect(ctx, sx, subY - 6, lw, 12, 3);
    ctx.fill();
    ctx.fillStyle = COLOR_LGTM;
    ctx.textAlign = ALIGN_LEFT;
    ctx.textBaseline = BASELINE_MIDDLE;
    ctx.fillText(lTxt, sx + 3, subY + 0.2);
    sx += lw + 5;
  }

  const signals: [string, { color: string; tone: string }][] = [
    ["FF", classifySignal(f.signals.firefox)],
    ["SF", classifySignal(f.signals.safari)],
  ];
  ctx.font = FONT_MONO_9_SEMI;
  for (const [code, s] of signals) {
    ctx.fillStyle = s.color;
    ctx.beginPath();
    ctx.arc(sx + 3, subY, 2.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = s.tone === "none" ? COLOR_MUTED : "#94a3b8";
    ctx.fillText(code, sx + 8, subY + 0.4);
    sx += 22;
  }

  const catMaxW = Math.max(0, gutterW - sx - 8);
  if (catMaxW > 24) {
    ctx.font = FONT_SANS_9_5_MED;
    ctx.fillStyle = COLOR_MUTED;
    ctx.textAlign = ALIGN_LEFT;
    ctx.fillText(truncateText(ctx, f.category || "Misc", catMaxW), sx + 2, subY + 0.3);
  }
}

function drawRowGutter(
  ctx: CanvasRenderingContext2D,
  state: ProtoBState,
  f: Feature,
  rowIdx: number,
  y: number,
  cy: number,
  isSelected: boolean,
  isHovered: boolean,
  isDetailed: boolean,
  labelAlpha: number,
  rowAlpha: number,
  gutterW: number,
): void {
  const rowH = state.rowH;
  ctx.fillStyle = getGutterBg(isSelected, isHovered, rowIdx, rowH);
  ctx.fillRect(0, y, gutterW, rowH);

  const stageNow = getStageAtTime(f, state.playheadMs) ?? f.currentStage ?? STAGE_INCUBATING;
  const stMeta = STAGE_META[stageNow] ?? STAGE_META.incubating;

  let stripW = 3;
  if (isSelected) stripW = 4;
  else if (rowH <= 9.5) stripW = 6;
  const stripPadY = rowH <= 9.5 ? 1 : 2;
  ctx.fillStyle = stMeta.color;
  ctx.fillRect(isSelected ? 0 : 4, y + stripPadY, stripW, Math.max(2, rowH - stripPadY * 2));

  if (rowH <= 11.5) {
    let dotX = 14;
    if (f.otMilestones) {
      ctx.fillStyle = STAGE_META.origin_trial.color;
      ctx.fillRect(dotX, cy - 1.5, 3, 3);
      dotX += 5;
    }
    if (f.adoption) {
      ctx.fillStyle = STAGE_META.shipped.color;
      ctx.fillRect(dotX, cy - 1.5, 3, 3);
    }
  }

  if (rowH < 12.5 || labelAlpha <= 0.02) return;

  ctx.save();
  ctx.globalAlpha = rowAlpha * labelAlpha;

  const badgeTxt = f.shippedMilestone ? `M${f.shippedMilestone}` : stMeta.short;
  ctx.font = FONT_MONO_10_BOLD;
  const badgeW = ctx.measureText(badgeTxt).width + 8;
  const badgeX = gutterW - badgeW - 6;
  const topLineY = isDetailed ? y + 11.5 : cy + 0.5;

  ctx.fillStyle = hexToRgba(stMeta.color, 0.16);
  ctx.beginPath();
  drawRoundedRect(ctx, badgeX, topLineY - 7, badgeW, 14, 3);
  ctx.fill();

  ctx.fillStyle = stMeta.color;
  ctx.textAlign = ALIGN_CENTER;
  ctx.textBaseline = BASELINE_MIDDLE;
  ctx.fillText(badgeTxt, badgeX + badgeW * 0.5, topLineY + 0.2);

  const titleMaxW = Math.max(20, badgeX - 16);
  const weight = isSelected || isHovered ? 600 : 500;
  const size = isDetailed ? 11.5 : 11;
  ctx.font = `${weight} ${size}px ${FONT_SANS_FAMILY}`;
  ctx.fillStyle = getTitleColor(isSelected, isHovered);
  ctx.textAlign = ALIGN_LEFT;
  ctx.textBaseline = BASELINE_MIDDLE;
  ctx.fillText(truncateText(ctx, f.name, titleMaxW), 12, topLineY);

  if (isDetailed) {
    drawRowDetailedMeta(ctx, f, y, rowH, gutterW);
  }

  ctx.restore();
}

function buildCalendarTicks(vStart: number, vEnd: number, vSpanDays: number): { t: number; label: string }[] {
  const ticks: { t: number; label: string }[] = [];
  if (vSpanDays <= 35) {
    const stepDays = vSpanDays <= 14 ? 1 : 3;
    const startDay = Math.ceil(vStart / DAY_MS) * DAY_MS;
    for (let t = startDay; t <= vEnd; t += stepDays * DAY_MS) {
      ticks.push({ t, label: formatShortDate(t) });
    }
    return ticks;
  }
  if (vSpanDays <= 130) {
    let t = Math.ceil(vStart / DAY_MS) * DAY_MS;
    while (new Date(t).getUTCDay() !== 1 && t <= vEnd) t += DAY_MS;
    for (; t <= vEnd; t += 7 * DAY_MS) {
      ticks.push({ t, label: formatShortDate(t) });
    }
    return ticks;
  }
  const d = new Date(vStart);
  let y = d.getUTCFullYear();
  let mo = d.getUTCMonth();
  while (true) {
    const t = Date.UTC(y, mo, 1);
    if (t > vEnd) break;
    if (t >= vStart) {
      ticks.push({ t, label: vSpanDays > 420 ? formatMonthYear(t) : formatMonthOnly(t) });
    }
    mo++;
    if (mo > 11) {
      mo = 0;
      y++;
    }
  }
  return ticks;
}

function drawAxisPlayheadBadge(
  ctx: CanvasRenderingContext2D,
  state: ProtoBState,
  trackX0: number,
  trackX1: number,
  trackW: number,
): void {
  const phMs = state.playheadMs;
  if (phMs >= state.viewStartMs && phMs <= state.viewEndMs) {
    const phX = timeToLaneX(state, phMs, trackX0, trackW);
    const pTxt = formatShortDate(phMs);
    ctx.font = FONT_MONO_10_BOLD;
    const pw = ctx.measureText(pTxt).width + 10;
    const px = clamp(phX - pw * 0.5, trackX0 + 2, trackX1 - pw - 2);
    ctx.fillStyle = "rgba(14, 116, 144, 0.92)";
    ctx.beginPath();
    drawRoundedRect(ctx, px, 4, pw, AXIS_H - 8, 3);
    ctx.fill();
    ctx.strokeStyle = COLOR_ACCENT;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = "#f0f9ff";
    ctx.textAlign = ALIGN_CENTER;
    ctx.textBaseline = BASELINE_MIDDLE;
    ctx.fillText(pTxt, px + pw * 0.5, AXIS_H * 0.5 + 0.4);
    return;
  }

  if (!isZoomed(state)) return;
  const left = phMs < state.viewStartMs;
  const pTxt = left ? `◀ ${formatShortDate(phMs)}` : `${formatShortDate(phMs)} ▶`;
  ctx.font = FONT_MONO_9_5_BOLD;
  const pw = ctx.measureText(pTxt).width + 10;
  const px = left ? trackX0 + 4 : trackX1 - pw - 4;
  ctx.fillStyle = "rgba(14, 24, 42, 0.92)";
  ctx.strokeStyle = "rgba(56, 189, 248, 0.55)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  drawRoundedRect(ctx, px, 5, pw, AXIS_H - 10, 3);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#7dd3fc";
  ctx.textAlign = ALIGN_CENTER;
  ctx.textBaseline = BASELINE_MIDDLE;
  ctx.fillText(pTxt, px + pw * 0.5, AXIS_H * 0.5 + 0.4);
}

function drawAxisHoverBadge(
  ctx: CanvasRenderingContext2D,
  state: ProtoBState,
  trackX0: number,
  trackX1: number,
  trackW: number,
): void {
  if (!state.isPointerInLanes || state.hoverCanvasX < trackX0 || state.hoverCanvasX > trackX1) return;
  const hMs = laneXToTime(state, state.hoverCanvasX, trackX0, trackW);
  const hTxt = formatShortDate(hMs);
  ctx.font = FONT_MONO_10_SEMI;
  const hw = ctx.measureText(hTxt).width + 10;
  const hx = clamp(state.hoverCanvasX - hw * 0.5, trackX0 + 2, trackX1 - hw - 2);
  ctx.fillStyle = "rgba(17, 25, 39, 0.96)";
  ctx.strokeStyle = "rgba(148, 163, 184, 0.55)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  drawRoundedRect(ctx, hx, 4, hw, AXIS_H - 8, 3);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#edf2f7";
  ctx.textAlign = ALIGN_CENTER;
  ctx.textBaseline = BASELINE_MIDDLE;
  ctx.fillText(hTxt, hx + hw * 0.5, AXIS_H * 0.5 + 0.4);
}

function drawSwimlanesAxis(ctx: CanvasRenderingContext2D, state: ProtoBState, bounds: TrackBounds): void {
  const { gutterW, trackX0, trackX1, trackW } = bounds;
  const W = state.lanesW;
  const vStart = state.viewStartMs;
  const vEnd = state.viewEndMs;
  const vSpanDays = (vEnd - vStart) / DAY_MS;
  const twoWkM = state.twoWeekStartMilestone;

  ctx.fillStyle = "#0a101b";
  ctx.fillRect(0, 0, W, AXIS_H);
  ctx.fillStyle = "#0b1220";
  ctx.fillRect(0, 0, gutterW, AXIS_H);

  ctx.fillStyle = COLOR_MUTED;
  ctx.textBaseline = BASELINE_MIDDLE;
  if (gutterW >= 110) {
    ctx.font = FONT_MONO_10_BOLD;
    ctx.textAlign = ALIGN_LEFT;
    ctx.fillText(truncateText(ctx, `FEATURES (${state.sortedFeatures.length})`, gutterW - 16), 10, AXIS_H * 0.5 + 0.5);
  } else {
    ctx.font = FONT_MONO_9_5_BOLD;
    ctx.textAlign = ALIGN_CENTER;
    ctx.fillText("#", gutterW * 0.5, AXIS_H * 0.5 + 0.5);
  }

  if (twoWkM) {
    const shiftX = timeToLaneX(state, twoWkM.stableMs, trackX0, trackW);
    if (shiftX < trackX1) {
      const rx = Math.max(trackX0, shiftX);
      ctx.fillStyle = COLOR_SKY_TINT_HEADER;
      ctx.fillRect(rx, 0, trackX1 - rx, AXIS_H);
      ctx.fillStyle = "rgba(56, 189, 248, 0.45)";
      ctx.fillRect(rx, AXIS_H - 2, trackX1 - rx, 2);
    }
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(trackX0, 0, trackW, AXIS_H);
  ctx.clip();

  const occupied: [number, number][] = [];
  const canPlace = (x0: number, x1: number): boolean => occupied.every(([a, b]) => x0 >= b + 6 || x1 <= a - 6);

  ctx.font = FONT_MONO_10_5_BOLD;
  ctx.textBaseline = BASELINE_MIDDLE;
  ctx.textAlign = ALIGN_LEFT;

  for (const m of state.sliced?.milestones ?? []) {
    if (m.stableMs < vStart || m.stableMs > vEnd) continue;
    const mx = timeToLaneX(state, m.stableMs, trackX0, trackW);
    const isTwoWk = twoWkM !== null && m.stableMs >= twoWkM.stableMs;

    ctx.strokeStyle = isTwoWk ? "rgba(56, 189, 248, 0.72)" : "rgba(148, 163, 184, 0.45)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(mx) + 0.5, AXIS_H - 8);
    ctx.lineTo(Math.round(mx) + 0.5, AXIS_H);
    ctx.stroke();

    const lbl = vSpanDays <= 140 ? `M${m.mstone} · ${formatShortDate(m.stableMs)}` : `M${m.mstone}`;
    const lw = ctx.measureText(lbl).width;
    if (mx + 4 + lw <= trackX1 - 4 && canPlace(mx + 4, mx + 4 + lw)) {
      ctx.fillStyle = isTwoWk ? "#bae6fd" : "#cbd5e1";
      ctx.fillText(lbl, mx + 4, AXIS_H * 0.5 + 0.5);
      occupied.push([mx + 4, mx + 4 + lw]);
    }
  }

  ctx.font = FONT_MONO_10_MED;
  for (const tk of buildCalendarTicks(vStart, vEnd, vSpanDays)) {
    const tx = timeToLaneX(state, tk.t, trackX0, trackW);
    ctx.strokeStyle = "rgba(148, 163, 184, 0.22)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(tx) + 0.5, AXIS_H - 4);
    ctx.lineTo(Math.round(tx) + 0.5, AXIS_H);
    ctx.stroke();

    const lw = ctx.measureText(tk.label).width;
    if (tx + 3 + lw <= trackX1 - 4 && canPlace(tx + 3, tx + 3 + lw)) {
      ctx.fillStyle = COLOR_MUTED;
      ctx.fillText(tk.label, tx + 3, AXIS_H * 0.5 + 0.5);
      occupied.push([tx + 3, tx + 3 + lw]);
    }
  }

  drawAxisPlayheadBadge(ctx, state, trackX0, trackX1, trackW);
  drawAxisHoverBadge(ctx, state, trackX0, trackX1, trackW);
  ctx.restore();

  ctx.strokeStyle = "rgba(148, 163, 184, 0.22)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, AXIS_H - 0.5);
  ctx.lineTo(W, AXIS_H - 0.5);
  ctx.moveTo(Math.round(gutterW) + 0.5, 0);
  ctx.lineTo(Math.round(gutterW) + 0.5, AXIS_H);
  ctx.stroke();
}

function drawRipples(
  ctx: CanvasRenderingContext2D,
  state: ProtoBState,
  trackX0: number,
  trackW: number,
  H: number,
): void {
  if (!state.ripples.length) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(trackX0, AXIS_H, trackW, H - AXIS_H);
  ctx.clip();

  for (const rp of state.ripples) {
    if (rp.tMs < state.viewStartMs || rp.tMs > state.viewEndMs) continue;
    const p = rp.age / rp.life;
    const x = timeToLaneX(state, rp.tMs, trackX0, trackW);
    const y = AXIS_H + rp.rowIdx * state.rowH - state.scrollY + state.rowH * 0.5;
    if (y < AXIS_H - 20 || y > H + 20) continue;

    const r = 3 + (rp.maxR - 3) * (1 - Math.pow(1 - p, 2));
    ctx.strokeStyle = hexToRgba(rp.color, (1 - p) * 0.72);
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

function drawParticles(
  ctx: CanvasRenderingContext2D,
  state: ProtoBState,
  trackX0: number,
  trackW: number,
  H: number,
): void {
  if (!state.particles.length) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(trackX0, 0, trackW, H);
  ctx.clip();

  for (const pt of state.particles) {
    if (pt.tMs < state.viewStartMs || pt.tMs > state.viewEndMs) continue;
    const frac = clamp(pt.age / pt.life, 0, 1);
    const originX = timeToLaneX(state, pt.tMs, trackX0, trackW);
    const originY = AXIS_H + pt.rowIdx * state.rowH - state.scrollY + state.rowH * 0.5;
    if (originY < AXIS_H - 40 || originY > H + 40) continue;

    const popScale = pt.age < 0.12 ? 0.4 + 0.6 * (pt.age / 0.12) : 1 - frac * 0.18;
    const alpha = frac < 0.15 ? frac / 0.15 : Math.pow(1 - (frac - 0.15) / 0.85, 1.35);
    const wobble = Math.sin(pt.age * pt.wobbleFreq + pt.phase) * pt.wobbleAmp * Math.min(1, pt.age * 3.5);
    const px = originX + wobble;
    const py = originY + pt.vy * pt.age;
    const r = pt.radius * popScale;
    if (py < -16 || py > H + 16) continue;

    ctx.fillStyle = hexToRgba(pt.color, alpha * 0.24);
    ctx.beginPath();
    ctx.arc(px, py, r * 2.1, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = hexToRgba(pt.color, alpha * 0.95);
    ctx.beginPath();
    if (pt.type === EVENT_LGTM) {
      ctx.moveTo(px, py - r * 1.15);
      ctx.lineTo(px + r * 1.15, py);
      ctx.lineTo(px, py + r * 1.15);
      ctx.lineTo(px - r * 1.15, py);
      ctx.closePath();
    } else {
      ctx.arc(px, py, r, 0, Math.PI * 2);
    }
    ctx.fill();

    ctx.fillStyle = `rgba(255, 255, 255, ${alpha * 0.55})`;
    ctx.beginPath();
    ctx.arc(px - r * 0.25, py - r * 0.25, Math.max(0.8, r * 0.3), 0, Math.PI * 2);
    ctx.fill();

    if (pt.showTag && alpha > 0.25) {
      ctx.font = FONT_MONO_8_5_BOLD;
      ctx.fillStyle = hexToRgba("#a7f3d0", alpha * 0.9);
      ctx.textAlign = ALIGN_LEFT;
      ctx.textBaseline = BASELINE_MIDDLE;
      ctx.fillText("LGTM", px + r + 4, py + 0.5);
    }
  }
  ctx.restore();
}

function drawScrollbar(ctx: CanvasRenderingContext2D, state: ProtoBState, W: number): void {
  const { trackTop, trackH, thumbY, thumbH } = getScrollbarMetrics(state);
  const x = W - SCROLLBAR_W - 2;

  ctx.fillStyle = "rgba(148, 163, 184, 0.08)";
  ctx.beginPath();
  drawRoundedRect(ctx, x, trackTop, SCROLLBAR_W - 2, trackH, 4);
  ctx.fill();

  if (state.selectedFeatureId !== null && state.sortedFeatures.length > 0) {
    const idx = state.featureRowIndex.get(state.selectedFeatureId);
    if (idx !== undefined) {
      const my = trackTop + ((idx + 0.5) / state.sortedFeatures.length) * trackH;
      ctx.fillStyle = COLOR_ACCENT;
      ctx.fillRect(x - 1, my - 1.5, SCROLLBAR_W, 3);
    }
  }

  ctx.fillStyle = state.scrollbarDrag ? "rgba(56, 189, 248, 0.72)" : "rgba(148, 163, 184, 0.34)";
  ctx.beginPath();
  drawRoundedRect(ctx, x, thumbY, SCROLLBAR_W - 2, thumbH, 4);
  ctx.fill();
}

function drawSwimlanes(ctx: CanvasRenderingContext2D, state: ProtoBState, patterns: HatchPatterns): void {
  const W = state.lanesW;
  const H = state.lanesH;
  ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);

  ctx.fillStyle = COLOR_BG;
  ctx.fillRect(0, 0, W, H);

  const bounds = getTrackBounds(state);
  const { gutterW, trackX0, trackX1, trackW, hasScrollbar } = bounds;
  const rowH = state.rowH;
  const features = state.sortedFeatures;
  const viewportH = Math.max(1, H - AXIS_H);
  const hasFollow = state.selectedFeatureId !== null;

  drawSwimlanesMilestones(ctx, state, bounds, H);

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, AXIS_H, W, viewportH);
  ctx.clip();

  const firstRow = Math.max(0, Math.floor(state.scrollY / rowH) - 1);
  const lastRow = Math.min(features.length - 1, Math.ceil((state.scrollY + viewportH) / rowH) + 1);
  const isDetailed = rowH >= 26;
  const labelAlpha = clamp((rowH - 11.5) / 4, 0, 1);
  const baseBarH = getBaseBarHeight(rowH);

  for (let i = firstRow; i <= lastRow; i++) {
    const f = features[i];
    const y = AXIS_H + i * rowH - state.scrollY;
    const cy = y + rowH * 0.5;
    const isSelected = f.id === state.selectedFeatureId;
    const isHovered = i === state.hoveredRow;

    drawRowBackground(ctx, state, f, i > 0 ? features[i - 1] : undefined, i, y, isSelected, isHovered, trackX1);

    const rowAlpha = getRowAlpha(hasFollow, isSelected, isHovered);
    ctx.save();
    ctx.globalAlpha = rowAlpha;

    ctx.save();
    ctx.beginPath();
    ctx.rect(trackX0, y, trackW, rowH);
    ctx.clip();

    const trackCenterY = isDetailed && f.adoption ? y + rowH * 0.62 : cy;
    drawRowSegments(ctx, state, f, trackCenterY, baseBarH, isDetailed, bounds, patterns);
    drawRowAdoption(ctx, state, f, y, trackCenterY, baseBarH, isDetailed, bounds);
    drawRowShippedDot(ctx, state, f, trackCenterY, isDetailed, bounds);
    drawRowEvents(ctx, state, f, trackCenterY, isDetailed, bounds);
    ctx.restore();

    drawRowGutter(ctx, state, f, i, y, cy, isSelected, isHovered, isDetailed, labelAlpha, rowAlpha, gutterW);

    if (isSelected) {
      ctx.strokeStyle = "rgba(56, 189, 248, 0.55)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(trackX1, y + 0.5);
      ctx.moveTo(0, y + rowH - 0.5);
      ctx.lineTo(trackX1, y + rowH - 0.5);
      ctx.stroke();
    }

    ctx.restore();
  }

  ctx.strokeStyle = COLOR_SLATE_SUBTLE;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(Math.round(gutterW) + 0.5, AXIS_H);
  ctx.lineTo(Math.round(gutterW) + 0.5, H);
  ctx.stroke();

  if (state.playheadMs >= state.viewStartMs && state.playheadMs <= state.viewEndMs) {
    const phX = Math.round(timeToLaneX(state, state.playheadMs, trackX0, trackW)) + 0.5;
    ctx.strokeStyle = "rgba(56, 189, 248, 0.85)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(phX, AXIS_H);
    ctx.lineTo(phX, H);
    ctx.stroke();
  }

  if (state.isPointerInLanes && state.hoverCanvasX >= trackX0 && state.hoverCanvasX <= trackX1) {
    const hx = Math.round(state.hoverCanvasX) + 0.5;
    ctx.strokeStyle = "rgba(237, 242, 247, 0.22)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(hx, AXIS_H);
    ctx.lineTo(hx, H);
    ctx.stroke();
  }

  ctx.restore();

  drawSwimlanesAxis(ctx, state, bounds);
  drawRipples(ctx, state, trackX0, trackW, H);
  drawParticles(ctx, state, trackX0, trackW, H);
  if (hasScrollbar) {
    drawScrollbar(ctx, state, W);
  }
}

// ---- DOM Builders & Flow Pills (DOM-constructed via el()) ----

function buildExtraControls(): ExtraControlRefs {
  const sortOptions: [SortMode, string][] = [
    ["ship", "Ship Milestone"],
    ["activity", "Most Activity"],
    ["adoption", "Adoption %"],
    ["category", "Category"],
    ["ot", "Origin Trials First"],
  ];

  const sortSelectEl = el(
    "select",
    { className: "ct-select pb-sort-select", id: "pb-sort", "aria-label": "Sort features", title: "Sort features" },
    sortOptions.map(([val, label]) => el("option", { value: val }, [label])),
  );

  const densitySpecs: [DensityKey, string, string, boolean][] = [
    ["compact", "Compact", "Compact barcode view (1)", false],
    ["balanced", "Balanced", "Balanced swimlanes (2)", true],
    ["detailed", "Detailed", "Detailed feature cards (3)", false],
  ];
  const densityBtns = densitySpecs.map(([key, label, title, active]) =>
    el(
      "button",
      {
        type: "button",
        className: active ? "pb-density-btn active" : "pb-density-btn",
        "data-density": key,
        title,
      },
      [label],
    ),
  );
  const densityGroup = el(
    "div",
    { className: "pb-density-group", role: "group", "aria-label": "Row density zoom" },
    densityBtns,
  );

  const adoptedCheckboxEl = el("input", { type: "checkbox", id: "pb-adopted-only" });
  const adoptedLabelEl = el(
    "label",
    {
      className: "pb-adopted-toggle",
      id: "pb-adopted-label",
      title: "Show only features with Chrome page-load adoption data",
    },
    [
      adoptedCheckboxEl,
      el("span", { className: "pb-adopted-dot", "aria-hidden": "true" }),
      el("span", {}, ["Adopted only"]),
    ],
  );

  const container = el("div", { className: "pb-extra-controls", "aria-label": "Swimlanes display controls" }, [
    sortSelectEl,
    densityGroup,
    adoptedLabelEl,
    el("span", { className: "pb-divider-v", "aria-hidden": "true" }),
  ]);

  return { container, sortSelectEl, densityBtns, adoptedCheckboxEl, adoptedLabelEl };
}

function createFlowPill(
  fromColor: string,
  fromLbl: string,
  toColor: string,
  toLbl: string,
  count: number,
  title: string,
): HTMLElement {
  return el("span", { className: "pb-flow-pill", title }, [
    el("span", { className: "pb-flow-dot", style: `background:${fromColor}` }),
    el("span", {}, [fromLbl]),
    el("span", { className: "pb-flow-arrow" }, ["→"]),
    el("span", { className: "pb-flow-dot", style: `background:${toColor}` }),
    el("span", {}, [toLbl]),
    el("span", { className: "pb-flow-count" }, [String(count)]),
  ]);
}

function renderFlowPills(state: ProtoBState, refs: ProtoBRefs): void {
  const t = state.flows?.transitions ?? new Map<string, number>();
  const getCount = (key: string): number => t.get(key) ?? 0;
  const i2pToOt = getCount("prototype->origin_trial") + getCount("incubating->origin_trial");
  const i2pToI2s = getCount("prototype->shipping") + getCount("incubating->shipping");
  const otToI2s = getCount("origin_trial->shipping");
  const i2sToShip = getCount("shipping->shipped") + getCount("origin_trial->shipped") + getCount("prototype->shipped");

  refs.flowsLeftEl.replaceChildren(
    createFlowPill(
      STAGE_META.prototype.color,
      "I2P",
      STAGE_META.origin_trial.color,
      "OT",
      i2pToOt,
      "Features transitioning into Origin Trial during selected range",
    ),
    createFlowPill(
      STAGE_META.prototype.color,
      "I2P",
      STAGE_META.shipping.color,
      "I2S",
      i2pToI2s,
      "Features advancing from Incubation/Prototype to Intent to Ship",
    ),
  );

  const rightPills: HTMLElement[] = [];
  if (otToI2s > 0) {
    rightPills.push(
      createFlowPill(
        STAGE_META.origin_trial.color,
        "OT",
        STAGE_META.shipping.color,
        "I2S",
        otToI2s,
        "Origin Trial features graduating to Intent to Ship",
      ),
    );
  }
  rightPills.push(
    createFlowPill(
      STAGE_META.shipping.color,
      "I2S",
      STAGE_META.shipped.color,
      "Ship",
      i2sToShip,
      "Features reaching Stable release during selected range",
    ),
  );
  refs.flowsRightEl.replaceChildren(...rightPills);
}

// ---- Controller Helpers (low cognitive complexity) ----

function syncUrlState(state: ProtoBState): void {
  writeUrlState({
    start: state.startStr,
    end: state.endStr,
    featureId: state.selectedFeatureId,
    category: state.category,
  });
}

function syncZoomUi(state: ProtoBState, refs: ProtoBRefs): void {
  const zoomed = isZoomed(state);
  refs.zoomPillEl.classList.toggle("hidden", !zoomed);
  refs.minimapHintEl.classList.toggle("hidden", zoomed);
  if (zoomed) {
    refs.zoomRangeEl.textContent = `${formatShortDate(state.viewStartMs)} – ${formatShortDate(state.viewEndMs)}`;
  }
}

function syncDensityButtons(densityBtns: readonly HTMLButtonElement[], rowH: number): void {
  let active: DensityKey = "balanced";
  if (rowH <= 11.5) active = "compact";
  else if (rowH >= 27) active = "detailed";
  for (const btn of densityBtns) {
    btn.classList.toggle("active", btn.dataset.density === active);
  }
}

function setDensityPreset(ctx: ProtoBContext, key: DensityKey): void {
  const target = DENSITY_PRESETS[key];
  const viewportH = Math.max(1, ctx.state.lanesH - AXIS_H);
  const centerRow = (ctx.state.scrollY + viewportH * 0.5) / ctx.state.rowH;
  ctx.state.targetRowH = target;
  ctx.state.targetScrollY = clamp(centerRow * target - viewportH * 0.5, 0, maxScrollY(ctx.state, target));
  ctx.state.smoothScroll = true;
  syncDensityButtons(ctx.extra.densityBtns, target);
}

function scrollToFeature(state: ProtoBState, featureId: number, immediate = false): void {
  const idx = state.featureRowIndex.get(featureId);
  if (idx === undefined) return;
  const viewportH = Math.max(1, state.lanesH - AXIS_H);
  const rh = state.targetRowH;
  const desired = clamp(idx * rh - viewportH * 0.42 + rh * 0.5, 0, maxScrollY(state, rh));
  state.targetScrollY = desired;
  if (immediate) {
    state.scrollY = desired;
    state.smoothScroll = false;
  } else {
    state.smoothScroll = true;
  }
}

function selectFeature(ctx: ProtoBContext, feature: Feature, scroll = true, open = true): void {
  ctx.state.selectedFeatureId = feature.id;
  if (scroll) scrollToFeature(ctx.state, feature.id, false);
  if (open) ctx.shell.openInspector(feature, true);
  syncUrlState(ctx.state);
}

function updateInlineStats(ctx: ProtoBContext): void {
  const n = ctx.state.sortedFeatures.length;
  const shipped = countSortedLE(ctx.state.shippedMsSorted, ctx.state.playheadMs);
  const evCount = countSortedLE(ctx.state.eventTimesSorted, ctx.state.playheadMs);
  const text = `${n} features · ${shipped} shipped by playhead · ${evCount.toLocaleString()} events`;
  if (text !== ctx.state.lastStatsText) {
    ctx.state.lastStatsText = text;
    ctx.shell.setInlineStats(text);
  }
}

function rebuildSliceData(ctx: ProtoBContext, resetPlayhead: boolean): void {
  const { state, refs, shell } = ctx;
  const sliced = sliceDataset(state.data, state.startMs, state.endMs, {
    category: state.category,
    onlyAdopted: state.onlyAdopted,
  });
  state.sliced = sliced;
  state.sortedFeatures = sortFeaturesList(sliced.features, state.sortMode, state.startMs, state.endMs);

  state.featureRowIndex.clear();
  state.featureSegments.clear();
  const shippedDates: number[] = [];
  state.sortedFeatures.forEach((f, idx) => {
    state.featureRowIndex.set(f.id, idx);
    state.featureSegments.set(f.id, buildFeatureSegments(f, state.endMs));
    if (f.shippedMs !== null && f.shippedMs >= state.startMs && f.shippedMs <= state.endMs) {
      shippedDates.push(f.shippedMs);
    }
  });
  shippedDates.sort((a, b) => a - b);
  state.shippedMsSorted = shippedDates;
  state.eventTimesSorted = sliced.allEvents.map((e) => e.tMs);

  const flows = computeStageFlows(state.sortedFeatures, state.startMs, state.endMs, 76);
  state.flows = flows;
  state.maxFlowTotal = flows.series.reduce((acc, pt) => Math.max(acc, pt.total), 1);

  state.twoWeekStartMilestone =
    sliced.milestones.find((m) => m.cadenceDays <= 18 && m.stableMs >= state.startMs) ?? null;

  state.viewStartMs = clamp(state.viewStartMs, state.startMs, state.endMs);
  state.viewEndMs = clamp(state.viewEndMs, state.startMs, state.endMs);
  if (state.viewEndMs - state.viewStartMs < MIN_ZOOM_SPAN_MS) {
    state.viewStartMs = state.startMs;
    state.viewEndMs = state.endMs;
  }

  const maxS = maxScrollY(state);
  state.scrollY = clamp(state.scrollY, 0, maxS);
  state.targetScrollY = clamp(state.targetScrollY, 0, maxS);
  state.particles.length = 0;
  state.ripples.length = 0;

  shell.setFeaturesForSearch(state.sortedFeatures);
  refs.emptyStateEl.classList.toggle("hidden", state.sortedFeatures.length > 0);
  renderFlowPills(state, refs);
  syncZoomUi(state, refs);

  ctx.engine?.updateSlice({
    startMs: state.startMs,
    endMs: state.endMs,
    milestones: sliced.milestones,
    allEvents: sliced.allEvents,
    resetToStart: resetPlayhead,
  });
  updateInlineStats(ctx);
}

// ---- Interaction Handlers ----

function findNearestEventOnRow(
  state: ProtoBState,
  feature: Feature,
  canvasX: number,
  trackX0: number,
  trackW: number,
): TimelineEvent | null {
  if (!feature.events.length || canvasX < trackX0) return null;
  let best: TimelineEvent | null = null;
  let bestDist = 11;
  let bestLgtm: TimelineEvent | null = null;
  let bestLgtmDist = 13;

  for (const ev of feature.events) {
    if (ev.tMs < state.viewStartMs || ev.tMs > state.viewEndMs) continue;
    const dist = Math.abs(timeToLaneX(state, ev.tMs, trackX0, trackW) - canvasX);
    if (ev.type === EVENT_LGTM && dist <= bestLgtmDist) {
      bestLgtmDist = dist;
      bestLgtm = ev;
    } else if (dist <= bestDist) {
      bestDist = dist;
      best = ev;
    }
  }
  return bestLgtm ?? best;
}

function getWheelModeScale(deltaMode: number, pageH: number): number {
  if (deltaMode === 1) return 24;
  if (deltaMode === 2) return pageH;
  return 1;
}

function applyHorizontalWheelZoom(state: ProtoBState, mx: number, dy: number, trackX0: number, trackW: number): void {
  const curSpan = state.viewEndMs - state.viewStartMs;
  const fullSpan = state.endMs - state.startMs;
  const zoomFactor = Math.exp(clamp(dy, -220, 220) * 0.0028);
  const nextSpan = clamp(curSpan * zoomFactor, MIN_ZOOM_SPAN_MS, fullSpan);

  const frac = mx >= trackX0 ? clamp((mx - trackX0) / Math.max(1, trackW), 0, 1) : 0.5;
  const pivotMs = state.viewStartMs + frac * curSpan;
  let nextStart = pivotMs - frac * nextSpan;
  let nextEnd = nextStart + nextSpan;

  if (nextStart < state.startMs) {
    nextStart = state.startMs;
    nextEnd = Math.min(state.endMs, nextStart + nextSpan);
  }
  if (nextEnd > state.endMs) {
    nextEnd = state.endMs;
    nextStart = Math.max(state.startMs, nextEnd - nextSpan);
  }
  state.viewStartMs = nextStart;
  state.viewEndMs = nextEnd;
}

function applyRowHeightWheelZoom(state: ProtoBState, my: number, dx: number, dy: number): number {
  const zoomDelta = Math.abs(dy) >= Math.abs(dx) ? dy : dx;
  const nextRowH = clamp(state.rowH * Math.exp(-clamp(zoomDelta, -220, 220) * 0.0022), ROW_H_MIN, ROW_H_MAX);
  const anchorY = Math.max(0, my - AXIS_H);
  const anchorRow = (state.scrollY + anchorY) / state.rowH;
  state.rowH = nextRowH;
  state.targetRowH = nextRowH;
  const nextMaxScroll = maxScrollY(state, nextRowH);
  state.smoothScroll = false;
  state.scrollY = clamp(anchorRow * nextRowH - anchorY, 0, nextMaxScroll);
  state.targetScrollY = state.scrollY;
  return nextRowH;
}

function applyBrushDrag(state: ProtoBState, drag: BrushDragState, x: number): void {
  const fullSpan = Math.max(1, state.endMs - state.startMs);
  if (drag.mode === "create") {
    const curMs = minimapXToTime(state, x);
    let a = Math.min(drag.anchorMs, curMs);
    let b = Math.max(drag.anchorMs, curMs);
    if (b - a < MIN_ZOOM_SPAN_MS) {
      if (curMs >= drag.anchorMs) b = Math.min(state.endMs, a + MIN_ZOOM_SPAN_MS);
      else a = Math.max(state.startMs, b - MIN_ZOOM_SPAN_MS);
    }
    state.viewStartMs = clamp(a, state.startMs, state.endMs - MIN_ZOOM_SPAN_MS);
    state.viewEndMs = clamp(b, state.viewStartMs + MIN_ZOOM_SPAN_MS, state.endMs);
    return;
  }
  if (drag.mode === "left") {
    state.viewStartMs = clamp(minimapXToTime(state, x), state.startMs, drag.origEnd - MIN_ZOOM_SPAN_MS);
    return;
  }
  if (drag.mode === "right") {
    state.viewEndMs = clamp(minimapXToTime(state, x), drag.origStart + MIN_ZOOM_SPAN_MS, state.endMs);
    return;
  }
  const deltaMs = ((x - drag.downX) / Math.max(1, state.minimapW)) * fullSpan;
  const span = drag.origEnd - drag.origStart;
  const nextS = clamp(drag.origStart + deltaMs, state.startMs, state.endMs - span);
  state.viewStartMs = nextS;
  state.viewEndMs = nextS + span;
}

function bindMinimapInteractions(ctx: ProtoBContext): void {
  const { state, refs } = ctx;
  const { minimapCanvas } = refs;

  minimapCanvas.addEventListener("pointerdown", (ev) => {
    if (ev.button !== 0) return;
    const rect = minimapCanvas.getBoundingClientRect();
    const x = ev.clientX - rect.left;
    const mode = getMinimapHitZone(state, x);
    minimapCanvas.setPointerCapture(ev.pointerId);
    state.brushDrag = {
      mode,
      downX: x,
      moved: false,
      anchorMs: minimapXToTime(state, x),
      origStart: state.viewStartMs,
      origEnd: state.viewEndMs,
    };
    if (mode === "move") minimapCanvas.style.cursor = CURSOR_GRABBING;
  });

  minimapCanvas.addEventListener("pointermove", (ev) => {
    const rect = minimapCanvas.getBoundingClientRect();
    const x = clamp(ev.clientX - rect.left, 0, state.minimapW);
    const y = clamp(ev.clientY - rect.top, 0, state.minimapH);
    state.isPointerInMinimap = true;
    state.minimapHoverX = x;
    state.minimapHoverY = y;

    const drag = state.brushDrag;
    if (!drag) {
      minimapCanvas.style.cursor = getCursorForMinimapZone(getMinimapHitZone(state, x));
      return;
    }
    if (!drag.moved && Math.abs(x - drag.downX) >= 4) {
      drag.moved = true;
    }
    if (!drag.moved) return;
    applyBrushDrag(state, drag, x);
    syncZoomUi(state, refs);
  });

  minimapCanvas.addEventListener("pointerup", (ev) => {
    const drag = state.brushDrag;
    if (!drag) return;
    state.brushDrag = null;
    if (minimapCanvas.hasPointerCapture(ev.pointerId)) {
      minimapCanvas.releasePointerCapture(ev.pointerId);
    }
    if (!drag.moved) ctx.engine?.seek(drag.anchorMs);
    const rect = minimapCanvas.getBoundingClientRect();
    minimapCanvas.style.cursor = getCursorForMinimapZone(getMinimapHitZone(state, ev.clientX - rect.left));
  });

  minimapCanvas.addEventListener("pointerleave", () => {
    state.isPointerInMinimap = false;
    state.minimapHoverX = -1;
  });

  minimapCanvas.addEventListener("dblclick", () => {
    state.viewStartMs = state.startMs;
    state.viewEndMs = state.endMs;
    syncZoomUi(state, refs);
  });
}

function updateLanesHover(ctx: ProtoBContext, clientX: number, clientY: number): void {
  const { state, refs, shell } = ctx;
  const { lanesCanvas } = refs;
  state.isPointerInMinimap = false;
  state.minimapHoverX = -1;
  const rect = lanesCanvas.getBoundingClientRect();
  const x = clientX - rect.left;
  const y = clientY - rect.top;
  state.hoverCanvasX = x;
  state.hoverCanvasY = y;
  state.isPointerInLanes = true;

  const { trackX0, trackX1, trackW, hasScrollbar } = getTrackBounds(state);
  if (hasScrollbar && x >= state.lanesW - SCROLLBAR_W - 6 && y >= AXIS_H) {
    lanesCanvas.style.cursor = state.scrollbarDrag ? CURSOR_GRABBING : CURSOR_POINTER;
    state.hoveredRow = -1;
    state.hoveredEvent = null;
    shell.hideTooltip();
    return;
  }

  if (y < AXIS_H) {
    lanesCanvas.style.cursor = x >= trackX0 && x <= trackX1 ? CURSOR_EW_RESIZE : CURSOR_DEFAULT;
    state.hoveredRow = -1;
    state.hoveredEvent = null;
    shell.hideTooltip();
    return;
  }

  const rowIdx = Math.floor((y - AXIS_H + state.scrollY) / state.rowH);
  if (rowIdx >= 0 && rowIdx < state.sortedFeatures.length) {
    const f = state.sortedFeatures[rowIdx];
    state.hoveredRow = rowIdx;
    state.hoveredEvent = findNearestEventOnRow(state, f, x, trackX0, trackW);
    lanesCanvas.style.cursor = CURSOR_POINTER;
    shell.showTooltip(f, clientX, clientY, state.hoveredEvent);
    return;
  }

  state.hoveredRow = -1;
  state.hoveredEvent = null;
  lanesCanvas.style.cursor = CURSOR_DEFAULT;
  shell.hideTooltip();
}

function handleLanesPointerDown(ctx: ProtoBContext, ev: PointerEvent): void {
  if (ev.button !== 0) return;
  const { state, refs } = ctx;
  const { lanesCanvas } = refs;
  const rect = lanesCanvas.getBoundingClientRect();
  const x = ev.clientX - rect.left;
  const y = ev.clientY - rect.top;
  const { trackX0, trackX1, trackW, hasScrollbar } = getTrackBounds(state);

  if (hasScrollbar && x >= state.lanesW - SCROLLBAR_W - 6 && y >= AXIS_H) {
    lanesCanvas.setPointerCapture(ev.pointerId);
    const sb = getScrollbarMetrics(state);
    if (y < sb.thumbY || y > sb.thumbY + sb.thumbH) {
      const frac = clamp((y - sb.trackTop - sb.thumbH * 0.5) / Math.max(1, sb.trackH - sb.thumbH), 0, 1);
      state.smoothScroll = false;
      state.scrollY = frac * sb.maxS;
      state.targetScrollY = state.scrollY;
    }
    state.scrollbarDrag = { downY: y, startScrollY: state.scrollY };
    lanesCanvas.style.cursor = CURSOR_GRABBING;
    return;
  }

  if (y < AXIS_H && x >= trackX0 && x <= trackX1) {
    ctx.engine?.seek(laneXToTime(state, x, trackX0, trackW));
    return;
  }

  const rowIdx = Math.floor((y - AXIS_H + state.scrollY) / state.rowH);
  if (rowIdx >= 0 && rowIdx < state.sortedFeatures.length) {
    selectFeature(ctx, state.sortedFeatures[rowIdx], true, true);
  }
}

function handleLanesWheel(ctx: ProtoBContext, ev: WheelEvent): void {
  ev.preventDefault();
  const { state, refs, extra } = ctx;
  if (!state.hasInteracted) {
    state.hasInteracted = true;
    refs.lanesHintEl.classList.add("faded");
  }

  const rect = refs.lanesCanvas.getBoundingClientRect();
  const mx = ev.clientX - rect.left;
  const my = ev.clientY - rect.top;
  const modeScale = getWheelModeScale(ev.deltaMode, state.lanesH);
  const dy = ev.deltaY * modeScale;
  const dx = ev.deltaX * modeScale;
  const { trackX0, trackW } = getTrackBounds(state);

  if (ev.ctrlKey || ev.metaKey) {
    applyHorizontalWheelZoom(state, mx, dy, trackX0, trackW);
    syncZoomUi(state, refs);
    return;
  }

  if (ev.shiftKey || ev.altKey) {
    const nextRowH = applyRowHeightWheelZoom(state, my, dx, dy);
    syncDensityButtons(extra.densityBtns, nextRowH);
    updateLanesHover(ctx, ev.clientX, ev.clientY);
    return;
  }

  if (Math.abs(dx) > Math.abs(dy) * 1.2 && isZoomed(state)) {
    const curSpan = state.viewEndMs - state.viewStartMs;
    const panMs = (dx / Math.max(1, trackW)) * curSpan;
    const nextStart = clamp(state.viewStartMs + panMs, state.startMs, state.endMs - curSpan);
    state.viewStartMs = nextStart;
    state.viewEndMs = nextStart + curSpan;
    syncZoomUi(state, refs);
    return;
  }

  state.smoothScroll = false;
  state.scrollY = clamp(state.scrollY + dy, 0, maxScrollY(state));
  state.targetScrollY = state.scrollY;
  updateLanesHover(ctx, ev.clientX, ev.clientY);
}

function bindLanesInteractions(ctx: ProtoBContext): void {
  const { state, refs, shell } = ctx;
  const { lanesCanvas } = refs;

  lanesCanvas.addEventListener("pointerdown", (ev) => handleLanesPointerDown(ctx, ev));

  lanesCanvas.addEventListener("pointermove", (ev) => {
    if (state.scrollbarDrag) {
      const rect = lanesCanvas.getBoundingClientRect();
      const y = ev.clientY - rect.top;
      const sb = getScrollbarMetrics(state);
      const scrollDelta = ((y - state.scrollbarDrag.downY) / Math.max(1, sb.trackH - sb.thumbH)) * sb.maxS;
      state.smoothScroll = false;
      state.scrollY = clamp(state.scrollbarDrag.startScrollY + scrollDelta, 0, sb.maxS);
      state.targetScrollY = state.scrollY;
      return;
    }
    updateLanesHover(ctx, ev.clientX, ev.clientY);
  });

  lanesCanvas.addEventListener("pointerup", (ev) => {
    if (!state.scrollbarDrag) return;
    state.scrollbarDrag = null;
    if (lanesCanvas.hasPointerCapture(ev.pointerId)) {
      lanesCanvas.releasePointerCapture(ev.pointerId);
    }
    lanesCanvas.style.cursor = CURSOR_DEFAULT;
  });

  lanesCanvas.addEventListener("pointerleave", () => {
    state.isPointerInLanes = false;
    state.hoveredRow = -1;
    state.hoveredEvent = null;
    shell.hideTooltip();
  });

  lanesCanvas.addEventListener("wheel", (ev) => handleLanesWheel(ctx, ev), { passive: false });
}

function handleKeyDown(ctx: ProtoBContext, ev: KeyboardEvent): void {
  const tag = document.activeElement?.tagName ?? "";
  if (["INPUT", "SELECT", "TEXTAREA"].includes(tag)) return;

  const { state, refs, shell } = ctx;
  if (ev.key === "Escape") {
    if (state.selectedFeatureId !== null) {
      state.selectedFeatureId = null;
      shell.openInspector(null);
      syncUrlState(state);
    } else if (isZoomed(state)) {
      state.viewStartMs = state.startMs;
      state.viewEndMs = state.endMs;
      syncZoomUi(state, refs);
    }
    return;
  }

  if (ev.key === "1") setDensityPreset(ctx, "compact");
  else if (ev.key === "2") setDensityPreset(ctx, "balanced");
  else if (ev.key === "3") setDensityPreset(ctx, "detailed");
  else if (ev.key === "0") {
    state.viewStartMs = state.startMs;
    state.viewEndMs = state.endMs;
    syncZoomUi(state, refs);
  } else if ((ev.key === "ArrowDown" || ev.key === "ArrowUp") && state.sortedFeatures.length) {
    ev.preventDefault();
    const curIdx = state.selectedFeatureId === null ? -1 : (state.featureRowIndex.get(state.selectedFeatureId) ?? -1);
    const nextIdx =
      ev.key === "ArrowDown" ? Math.min(state.sortedFeatures.length - 1, curIdx + 1) : Math.max(0, curIdx - 1);
    selectFeature(ctx, state.sortedFeatures[nextIdx], true, true);
  }
}

function bindExtraControlListeners(ctx: ProtoBContext): void {
  const { state, refs, extra, shell } = ctx;

  extra.sortSelectEl.addEventListener("change", () => {
    state.sortMode = extra.sortSelectEl.value as SortMode;
    if (!state.sliced) return;
    state.sortedFeatures = sortFeaturesList(state.sliced.features, state.sortMode, state.startMs, state.endMs);
    state.featureRowIndex.clear();
    state.sortedFeatures.forEach((f, idx) => state.featureRowIndex.set(f.id, idx));
    state.particles.length = 0;
    state.ripples.length = 0;
    if (state.selectedFeatureId !== null) {
      scrollToFeature(state, state.selectedFeatureId, false);
    } else {
      state.scrollY = 0;
      state.targetScrollY = 0;
    }
    shell.setFeaturesForSearch(state.sortedFeatures);
  });

  for (const btn of extra.densityBtns) {
    btn.addEventListener("click", () => {
      const key = btn.dataset.density as DensityKey | undefined;
      if (key) setDensityPreset(ctx, key);
    });
  }

  extra.adoptedCheckboxEl.addEventListener("change", () => {
    state.onlyAdopted = extra.adoptedCheckboxEl.checked;
    extra.adoptedLabelEl.classList.toggle("active", state.onlyAdopted);
    rebuildSliceData(ctx, false);
  });

  refs.zoomResetBtn.addEventListener("click", () => {
    state.viewStartMs = state.startMs;
    state.viewEndMs = state.endMs;
    syncZoomUi(state, refs);
  });

  refs.resetFiltersBtn.addEventListener("click", () => {
    state.category = "all";
    state.onlyAdopted = false;
    extra.adoptedCheckboxEl.checked = false;
    extra.adoptedLabelEl.classList.remove("active");
    const catSelect = document.getElementById("ct-category") as HTMLSelectElement | null;
    if (catSelect) catSelect.value = "all";
    rebuildSliceData(ctx, false);
    syncUrlState(state);
  });
}

// ---- Particle Spawner ----

function prioritizeEventBatch(batch: readonly TimelineEvent[], selectedId: number | null): readonly TimelineEvent[] {
  if (batch.length <= 24) return batch;
  const scoreOf = (ev: TimelineEvent): number => {
    const selScore = ev.featureId === selectedId ? 2 : 0;
    const lgtmScore = ev.type === EVENT_LGTM ? 1 : 0;
    return selScore + lgtmScore;
  };
  return [...batch].sort((a, b) => scoreOf(b) - scoreOf(a));
}

function spawnEventParticles(state: ProtoBState, batch: readonly TimelineEvent[], engine: PlaybackEngine | null): void {
  if (!batch.length || !engine?.playing) return;
  const viewportH = Math.max(1, state.lanesH - AXIS_H);
  const { trackX0, trackW } = getTrackBounds(state);
  const ordered = prioritizeEventBatch(batch, state.selectedFeatureId);

  let spawned = 0;
  for (const ev of ordered) {
    if (spawned >= 22) break;
    if (ev.tMs < state.viewStartMs || ev.tMs > state.viewEndMs) continue;
    const rowIdx = state.featureRowIndex.get(ev.featureId);
    if (rowIdx === undefined) continue;

    const rowCenterY = AXIS_H + rowIdx * state.rowH - state.scrollY + state.rowH * 0.5;
    if (rowCenterY < AXIS_H - 8 || rowCenterY > AXIS_H + viewportH + 8) continue;

    const px = timeToLaneX(state, ev.tMs, trackX0, trackW);
    if (px < trackX0 || px > trackX0 + trackW) continue;

    if (state.particles.length >= MAX_PARTICLES) {
      const dropIdx = state.particles.findIndex((p) => p.type !== EVENT_LGTM);
      state.particles.splice(dropIdx >= 0 ? dropIdx : 0, 1);
    }

    const em = EVENT_META[ev.type] ?? EVENT_META.gate_review;
    const isLgtm = ev.type === EVENT_LGTM;
    const isSelected = ev.featureId === state.selectedFeatureId;

    state.particles.push({
      tMs: ev.tMs,
      rowIdx,
      type: ev.type,
      color: em.color,
      featureId: ev.featureId,
      age: 0,
      life: 1.4,
      vy: -(isLgtm ? 36 + Math.random() * 18 : 26 + Math.random() * 20),
      wobbleAmp: 3.5 + Math.random() * 4.5,
      wobbleFreq: 3.2 + Math.random() * 2.0,
      phase: Math.random() * Math.PI * 2,
      radius: getParticleRadius(ev.type),
      showTag: isLgtm && (isSelected || state.rowH >= 14),
    });

    if (isLgtm || isSelected) {
      state.ripples.push({
        tMs: ev.tMs,
        rowIdx,
        color: em.color,
        age: 0,
        life: 0.55,
        maxR: isLgtm ? 15 : 11,
      });
    }
    spawned++;
  }
}

// ---- DOM Element Lookup & Bootstrap ----

function queryRefs(): ProtoBRefs | null {
  const minimapPane = document.getElementById("minimap-pane");
  const lanesPane = document.getElementById("lanes-pane");
  const minimapCanvas = document.getElementById("minimap-canvas") as HTMLCanvasElement | null;
  const lanesCanvas = document.getElementById("lanes-canvas") as HTMLCanvasElement | null;
  const zoomPillEl = document.getElementById("pb-zoom-pill");
  const zoomRangeEl = document.getElementById("pb-zoom-range");
  const zoomResetBtn = document.getElementById("pb-zoom-reset") as HTMLButtonElement | null;
  const minimapHintEl = document.getElementById("pb-minimap-hint");
  const flowsLeftEl = document.getElementById("pb-flows-left");
  const flowsRightEl = document.getElementById("pb-flows-right");
  const emptyStateEl = document.getElementById("pb-empty-state");
  const resetFiltersBtn = document.getElementById("pb-reset-filters-btn") as HTMLButtonElement | null;
  const lanesHintEl = document.getElementById("pb-lanes-hint");

  if (
    !minimapPane ||
    !lanesPane ||
    !minimapCanvas ||
    !lanesCanvas ||
    !zoomPillEl ||
    !zoomRangeEl ||
    !zoomResetBtn ||
    !minimapHintEl ||
    !flowsLeftEl ||
    !flowsRightEl ||
    !emptyStateEl ||
    !resetFiltersBtn ||
    !lanesHintEl
  ) {
    return null;
  }

  const minimapCtx = minimapCanvas.getContext("2d");
  const lanesCtx = lanesCanvas.getContext("2d");
  if (!minimapCtx || !lanesCtx) return null;

  return {
    minimapPane,
    lanesPane,
    minimapCanvas,
    lanesCanvas,
    minimapCtx,
    lanesCtx,
    zoomPillEl,
    zoomRangeEl,
    zoomResetBtn,
    minimapHintEl,
    flowsLeftEl,
    flowsRightEl,
    emptyStateEl,
    resetFiltersBtn,
    lanesHintEl,
  };
}

function resizeCanvasSurface(
  pane: HTMLElement,
  canvas: HTMLCanvasElement,
  state: ProtoBState,
  target: "minimap" | "lanes",
): void {
  const rect = pane.getBoundingClientRect();
  const w = Math.max(100, Math.round(rect.width));
  const h = Math.max(80, Math.round(rect.height));
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  state.dpr = dpr;
  if (target === "minimap") {
    state.minimapW = w;
    state.minimapH = h;
  } else {
    state.lanesW = w;
    state.lanesH = h;
  }
  const bw = Math.round(w * dpr);
  const bh = Math.round(h * dpr);
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw;
    canvas.height = bh;
  }
}

function stepAnimations(state: ProtoBState, dtSec: number): void {
  if (Math.abs(state.targetRowH - state.rowH) > 0.04) {
    const k = 1 - Math.exp(-14 * (dtSec || 0.016));
    state.rowH += (state.targetRowH - state.rowH) * k;
  } else {
    state.rowH = state.targetRowH;
  }

  if (state.smoothScroll) {
    const maxS = maxScrollY(state);
    state.targetScrollY = clamp(state.targetScrollY, 0, maxS);
    if (Math.abs(state.targetScrollY - state.scrollY) > 0.4) {
      const k = 1 - Math.exp(-13 * (dtSec || 0.016));
      state.scrollY += (state.targetScrollY - state.scrollY) * k;
    } else {
      state.scrollY = state.targetScrollY;
      state.smoothScroll = false;
    }
  }

  if (dtSec <= 0) return;
  for (let i = state.particles.length - 1; i >= 0; i--) {
    state.particles[i].age += dtSec;
    if (state.particles[i].age >= state.particles[i].life) {
      state.particles.splice(i, 1);
    }
  }
  for (let i = state.ripples.length - 1; i >= 0; i--) {
    state.ripples[i].age += dtSec;
    if (state.ripples[i].age >= state.ripples[i].life) {
      state.ripples.splice(i, 1);
    }
  }
}

function createInitialState(
  data: TimelineDataset,
  startStr: string,
  endStr: string,
  category: string,
  featureId: number | null,
): ProtoBState {
  const startMs = parseMs(startStr);
  const endMs = parseMs(endStr);
  return {
    data,
    startStr,
    endStr,
    startMs,
    endMs,
    category,
    onlyAdopted: false,
    sortMode: "ship",
    selectedFeatureId: featureId,

    sliced: null,
    sortedFeatures: [],
    featureSegments: new Map(),
    featureRowIndex: new Map(),
    shippedMsSorted: [],
    eventTimesSorted: [],
    flows: null,
    maxFlowTotal: 1,
    twoWeekStartMilestone: null,

    viewStartMs: startMs,
    viewEndMs: endMs,

    rowH: DENSITY_PRESETS.balanced,
    targetRowH: DENSITY_PRESETS.balanced,
    scrollY: 0,
    targetScrollY: 0,
    smoothScroll: false,
    hasInteracted: false,

    playheadMs: startMs,

    minimapW: 800,
    minimapH: 180,
    lanesW: 800,
    lanesH: 520,
    dpr: Math.min(window.devicePixelRatio || 1, 2.5),

    hoveredRow: -1,
    hoveredEvent: null,
    hoverCanvasX: -1,
    hoverCanvasY: -1,
    isPointerInLanes: false,
    isPointerInMinimap: false,
    minimapHoverX: -1,
    minimapHoverY: -1,

    brushDrag: null,
    scrollbarDrag: null,
    particles: [],
    ripples: [],
    lastStatsText: "",
  };
}

async function startProtoB(): Promise<void> {
  const loadingEl = document.getElementById("loading");
  const loadingTextEl = document.getElementById("loading-text");
  const refs = queryRefs();
  if (!refs) return;

  let data: TimelineDataset;
  try {
    data = await loadTimelineData();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (loadingTextEl) loadingTextEl.textContent = `Failed to load timeline data: ${msg}`;
    return;
  }

  const urlState = readUrlState(data.defaultRange.start || "2026-01-01", data.defaultRange.end || "2026-12-28");
  const state = createInitialState(data, urlState.start, urlState.end, urlState.category || "all", urlState.featureId);
  const patterns = createHatchPatterns(refs.lanesCtx);
  const extra = buildExtraControls();

  let ctxRef: ProtoBContext | null = null;

  const shell = createSharedShell({
    protoId: "b",
    data,
    initialState: urlState,
    extraControls: [extra.container],
    onRangeChange(startStr, endStr) {
      if (!ctxRef) return;
      state.startStr = startStr;
      state.endStr = endStr;
      state.startMs = parseMs(startStr);
      state.endMs = parseMs(endStr);
      state.viewStartMs = state.startMs;
      state.viewEndMs = state.endMs;
      rebuildSliceData(ctxRef, true);
      syncUrlState(state);
    },
    onFilterChange({ category }) {
      if (!ctxRef || category === undefined) return;
      state.category = category;
      rebuildSliceData(ctxRef, false);
      syncUrlState(state);
    },
    onSelectFeature(feature) {
      if (ctxRef) selectFeature(ctxRef, feature, true, true);
    },
    onClearFollow() {
      state.selectedFeatureId = null;
      syncUrlState(state);
    },
  });

  const ctx: ProtoBContext = { state, refs, extra, patterns, shell, engine: null };
  ctxRef = ctx;

  bindExtraControlListeners(ctx);
  bindMinimapInteractions(ctx);
  bindLanesInteractions(ctx);
  window.addEventListener("keydown", (ev) => handleKeyDown(ctx, ev));

  const ro = new ResizeObserver(() => {
    resizeCanvasSurface(refs.minimapPane, refs.minimapCanvas, state, "minimap");
    resizeCanvasSurface(refs.lanesPane, refs.lanesCanvas, state, "lanes");
    const maxS = maxScrollY(state);
    state.scrollY = clamp(state.scrollY, 0, maxS);
    state.targetScrollY = clamp(state.targetScrollY, 0, maxS);
    if (state.sliced) {
      drawMinimap(refs.minimapCtx, state);
      drawSwimlanes(refs.lanesCtx, state, patterns);
    }
  });
  ro.observe(refs.minimapPane);
  ro.observe(refs.lanesPane);

  resizeCanvasSurface(refs.minimapPane, refs.minimapCanvas, state, "minimap");
  resizeCanvasSurface(refs.lanesPane, refs.lanesCanvas, state, "lanes");
  rebuildSliceData(ctx, true);
  syncUrlState(state);

  ctx.engine = new PlaybackEngine({
    startMs: state.startMs,
    endMs: state.endMs,
    milestones: state.sliced?.milestones ?? [],
    allEvents: state.sliced?.allEvents ?? [],
    durationSec: 36,
    onTick(playheadMs, dtSec) {
      state.playheadMs = playheadMs;
      stepAnimations(state, dtSec);
      updateInlineStats(ctx);
      drawMinimap(refs.minimapCtx, state);
      drawSwimlanes(refs.lanesCtx, state, patterns);
    },
    onEvents(batch) {
      spawnEventParticles(state, batch, ctx.engine);
    },
  });

  if (state.selectedFeatureId !== null) {
    const initialFeat = data.featureById.get(state.selectedFeatureId);
    if (initialFeat) {
      selectFeature(ctx, initialFeat, true, true);
      scrollToFeature(state, initialFeat.id, true);
    } else {
      state.selectedFeatureId = null;
    }
  }

  loadingEl?.classList.add("hidden");
}

export function initProtoB(): void {
  void startProtoB();
}
