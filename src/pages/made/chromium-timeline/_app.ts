/**
 * Chromium Transit — Harry Beck Subway Map × Chrome Offline Dino visualiser.
 * Modular Canvas 2D renderer with smooth zoom-to-parallel-rails, live pixel trains,
 * Dino runner jumping milestone cacti, pixel event bubbles, and clear Start -> Launch routes.
 */

import {
  DAY_MS,
  EVENT_VISUALS,
  STAGE_LINES,
  formatNiceDate,
  formatPct,
  formatShortMonthDay,
  getAdoptionAtTime,
  getMilestoneAtTime,
  getStageAtTime,
  loadTimelineProgressive,
  parseMs,
  readUrlState,
  sliceDataset,
  writeUrlState,
} from "./_data";
import { createTransitShell, mountQuantifiedLoader, type TransitShellHandle } from "./_panels";
import { drawCactus, drawCloud, drawDino, drawEventSprite, type DinoPose } from "./_sprites";
import {
  TRUNK_DISPLAY_ORDER,
  buildFeatureRoute,
  computeLaneOffset,
  computeMacroNetwork,
  computeMapMetrics,
  mapXToTime,
  sampleRouteAtTime,
  timeToMapX,
  type FeatureRoute,
  type MacroNetwork,
  type MapMetrics,
  type MilestoneStation,
} from "./_transit-layout";
import type { DatasetSlice, EventType, Feature, StageKey, TimelineDataset, TimelineEvent } from "./_types";

const SPEEDS = [0.5, 1, 2, 4] as const;
const DURATION_SEC = 38;
const MAX_BUBBLES = 150;
const FONT_MONO_10 = '700 10px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace';
const FONT_MONO_11 = '700 11px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace';
const FONT_SCORE = '700 13px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace';

interface Palette {
  bg: string;
  zoneAlt: string;
  card: string;
  ink: string;
  inkStrong: string;
  inkMuted: string;
  rule: string;
  cloud: string;
  dimTrack: string;
  lineColor: (stage: StageKey) => string;
  eventColor: (type: EventType) => string;
}

function getPalette(isNight: boolean): Palette {
  return {
    bg: isNight ? "#202124" : "#f7f7f7",
    zoneAlt: isNight ? "#26272b" : "#efefef",
    card: isNight ? "#2b2c30" : "#ffffff",
    ink: isNight ? "#acacac" : "#535353",
    inkStrong: isNight ? "#e8eaed" : "#2b2b2b",
    inkMuted: isNight ? "#8a8f98" : "#767676",
    rule: isNight ? "#3f4147" : "#d6d6d6",
    cloud: isNight ? "#34363b" : "#dcdcdc",
    dimTrack: isNight ? "#3a3c42" : "#dcdcdc",
    lineColor: (stage) => (isNight ? STAGE_LINES[stage].colorNight : STAGE_LINES[stage].colorDay),
    eventColor: (type) => (isNight ? EVENT_VISUALS[type].colorNight : EVENT_VISUALS[type].colorDay),
  };
}

interface PixelBubble {
  x: number;
  y: number;
  vx: number;
  vy: number;
  type: EventType;
  age: number;
  life: number;
  featureId: number;
}

interface TrainPos {
  feature: Feature;
  route: FeatureRoute;
  x: number;
  y: number;
  stage: StageKey;
}

interface StationPulse {
  mstone: number;
  age: number;
}

interface AppState {
  data: TimelineDataset;
  shell: TransitShellHandle;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  dpr: number;
  isNight: boolean;

  startDate: string;
  endDate: string;
  startMs: number;
  endMs: number;
  category: string;
  slice: DatasetSlice;

  metrics: MapMetrics;
  macro: MacroNetwork;
  routes: FeatureRoute[];
  routeByFid: Map<number, FeatureRoute>;
  trains: TrainPos[];

  // Playback
  playing: boolean;
  speedIdx: number;
  playheadMs: number;
  eventCursor: number;
  elapsedSec: number;
  lastPassedMstone: number;

  // Camera (pan + zoom around map coordinates)
  zoom: number;
  panX: number;
  panY: number;
  dragging: boolean;
  dragMoved: boolean;
  dragStartX: number;
  dragStartY: number;
  dragOriginPanX: number;
  dragOriginPanY: number;

  // Selection & hover
  selectedFeature: Feature | null;
  hoveredFeature: Feature | null;
  previewFeature: Feature | null;
  hoveredStation: MilestoneStation | null;

  // Live animations
  bubbles: PixelBubble[];
  stationPulses: StationPulse[];
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function computeFanSpread(zoom: number): number {
  if (zoom <= 1.25) return 0;
  return clamp((zoom - 1.25) / 2.2, 0, 1) * 26;
}

function rebuildGeometry(s: AppState): void {
  s.metrics = computeMapMetrics(s.width, s.height);
  s.macro = computeMacroNetwork(s.slice.features, s.slice.milestones, s.startMs, s.endMs, s.metrics);
  const fanPx = computeFanSpread(s.zoom);
  const routes: FeatureRoute[] = [];
  const byId = new Map<number, FeatureRoute>();
  for (const f of s.slice.features) {
    const r = buildFeatureRoute(f, s.startMs, s.endMs, s.metrics, fanPx);
    if (r) {
      routes.push(r);
      byId.set(f.id, r);
    }
  }
  s.routes = routes;
  s.routeByFid = byId;
}

function realignEventCursor(s: AppState): void {
  let lo = 0;
  let hi = s.slice.allEvents.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (s.slice.allEvents[mid].tMs <= s.playheadMs) lo = mid + 1;
    else hi = mid;
  }
  s.eventCursor = lo;
}

function worldToScreen(s: AppState, wx: number, wy: number): { sx: number; sy: number } {
  const cx = s.metrics.leftPad + (s.width - s.metrics.leftPad - s.metrics.rightPad) * 0.5;
  const cy = s.metrics.topPad + (s.metrics.groundY - s.metrics.topPad) * 0.5;
  return {
    sx: (wx - cx) * s.zoom + cx + s.panX,
    sy: (wy - cy) * s.zoom + cy + s.panY,
  };
}

function screenToWorld(s: AppState, sx: number, sy: number): { wx: number; wy: number } {
  const cx = s.metrics.leftPad + (s.width - s.metrics.leftPad - s.metrics.rightPad) * 0.5;
  const cy = s.metrics.topPad + (s.metrics.groundY - s.metrics.topPad) * 0.5;
  return {
    wx: (sx - cx - s.panX) / s.zoom + cx,
    wy: (sy - cy - s.panY) / s.zoom + cy,
  };
}

function clampPan(s: AppState): void {
  if (s.zoom <= 1.01) {
    s.panX = 0;
    s.panY = 0;
    return;
  }
  const maxX = s.width * 0.55 * (s.zoom - 1);
  const maxY = s.height * 0.5 * (s.zoom - 1);
  s.panX = clamp(s.panX, -maxX, maxX);
  s.panY = clamp(s.panY, -maxY, maxY);
}

function syncPlaybackHud(s: AppState): void {
  s.shell.playBtn.textContent = s.playing ? "⏸ Pause" : "▶ Play";
  const frac = clamp((s.playheadMs - s.startMs) / Math.max(1, s.endMs - s.startMs), 0, 1);
  s.shell.scrubber.value = String(Math.round(frac * 1000));
  const m = getMilestoneAtTime(s.slice.milestones, s.playheadMs);
  const mTag = m ? `M${m.mstone} · ` : "";
  s.shell.playheadReadout.textContent = `${mTag}${formatNiceDate(s.playheadMs)}`;
  s.shell.zoomReadout.textContent = `${s.zoom.toFixed(1)}×`;
}

function spawnEventBubbles(s: AppState, batch: readonly TimelineEvent[]): void {
  const spotlight = s.hoveredFeature ?? s.previewFeature ?? s.selectedFeature;
  const step = batch.length > 18 ? Math.ceil(batch.length / 18) : 1;

  for (let i = 0; i < batch.length; i += step) {
    const ev = batch[i];
    if (spotlight && ev.featureId !== spotlight.id && ev.type !== "lgtm") continue;
    const route = s.routeByFid.get(ev.featureId);
    if (!route) continue;
    const sample = sampleRouteAtTime(route, ev.tMs);
    if (!sample) continue;

    if (s.bubbles.length >= MAX_BUBBLES) s.bubbles.shift();
    const jitter = ((ev.featureId % 17) - 8) * 1.1;
    s.bubbles.push({
      x: sample.x,
      y: sample.y - 4,
      vx: jitter * 0.9,
      vy: -28 - (ev.type === "lgtm" ? 14 : 6),
      type: ev.type,
      age: 0,
      life: ev.type === "lgtm" ? 1.55 : 1.15,
      featureId: ev.featureId,
    });
  }
}

/* ==================== RENDER LAYERS ==================== */

const CANONICAL_RAMPS = new Set([
  "incubating->prototype",
  "prototype->origin_trial",
  "origin_trial->shipping",
  "prototype->shipping",
  "shipping->shipped",
]);

function formatShortMon3(ms: number): string {
  const d = new Date(ms);
  const months = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
  return `${d.getUTCDate()} ${months[d.getUTCMonth()]}`;
}

function drawFareZonesAndSky(s: AppState, pal: Palette): void {
  const { ctx, metrics, macro } = s;
  const stations = macro.stations;

  // Alternating fare-zone shading (London Tube Zones)
  for (let i = 0; i < stations.length; i++) {
    const st = stations[i];
    const nextX = i + 1 < stations.length ? stations[i + 1].x : metrics.width - metrics.rightPad;
    if (i % 2 === 1) {
      ctx.fillStyle = pal.zoneAlt;
      ctx.fillRect(st.x, metrics.topPad - 34, nextX - st.x, metrics.groundY - (metrics.topPad - 34));
    }
  }

  // Subtle pixel clouds in upper sky strip
  const cloudDrift = (s.elapsedSec * 7) % (metrics.width + 120);
  for (let c = 0; c < 4; c++) {
    const cx =
      ((((c * 340 + 180 - cloudDrift) % (metrics.width + 120)) + (metrics.width + 120)) % (metrics.width + 120)) - 60;
    const cy = 12 + (c % 2) * 10;
    drawCloud(ctx, cx, cy, 2, pal.cloud);
  }

  // Vertical milestone lines & headers (clearly below the dedicated Dino sky/scoreboard band)
  let cadenceMarked = false;
  let lastDateX = -999;
  ctx.textAlign = "center";

  for (let i = 0; i < stations.length; i++) {
    const st = stations[i];
    const x = Math.round(st.x) + 0.5;
    const isExpressStart = !cadenceMarked && st.milestone.cadenceDays <= 16 && i > 0;
    if (isExpressStart) cadenceMarked = true;

    ctx.save();
    ctx.strokeStyle = isExpressStart ? pal.lineColor("shipping") : pal.rule;
    ctx.lineWidth = isExpressStart ? 1.5 : 1;
    ctx.setLineDash(isExpressStart ? [5, 3] : [3, 4]);
    ctx.beginPath();
    ctx.moveTo(x, metrics.topPad - 12);
    ctx.lineTo(x, metrics.groundY);
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = isExpressStart ? pal.lineColor("shipping") : pal.inkStrong;
    ctx.font = FONT_MONO_11;
    ctx.fillText(`M${st.milestone.mstone}`, x, metrics.topPad - 26);

    const isLast = i === stations.length - 1;
    if (x - lastDateX >= 48 || isExpressStart || isLast) {
      ctx.fillStyle = pal.inkMuted;
      ctx.font = FONT_MONO_10;
      ctx.fillText(formatShortMon3(st.milestone.stableMs), x, metrics.topPad - 14);
      lastDateX = x;
    }

    if (isExpressStart) {
      const label = "2-WK EXPRESS SERVICE →";
      ctx.font = FONT_MONO_10;
      const tw = ctx.measureText(label).width + 10;
      ctx.fillStyle = pal.card;
      ctx.fillRect(x + 4, metrics.topPad - 4, tw, 15);
      ctx.strokeStyle = pal.lineColor("shipping");
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x + 4, metrics.topPad - 4, tw, 15);
      ctx.fillStyle = pal.lineColor("shipping");
      ctx.textAlign = "left";
      ctx.fillText(label, x + 9, metrics.topPad + 7);
      ctx.textAlign = "center";
    }
  }
}

function drawMacroTrunksAndRamps(s: AppState, pal: Palette, playX: number, dimmed: boolean): void {
  const { ctx, metrics, macro } = s;
  const buckets = macro.buckets;
  if (buckets.length < 2) return;

  const zoomFade = clamp(1 - (s.zoom - 1.35) / 1.4, 0.14, 1);
  const baseAlpha = dimmed ? 0.16 : zoomFade;

  ctx.save();

  // 1. Clean Harry Beck 45° diagonal transfer ramps (canonical adjacent/express flows only)
  for (const tr of macro.transfers) {
    const flowKey = `${tr.from}->${tr.to}`;
    if (!CANONICAL_RAMPS.has(flowKey) || tr.count < 2) continue;
    const y1 = metrics.trunkY[tr.from];
    const y2 = metrics.trunkY[tr.to];
    const dy = Math.abs(y2 - y1);
    const rampW = Math.min(dy * 0.72, 68);
    const rx1 = Math.max(metrics.leftPad + 6, tr.x - rampW);
    const rx2 = tr.x;
    const lw = clamp(1.8 + Math.sqrt(tr.count) * 1.05, 1.8, 6.5);
    const reached = tr.tMs <= s.playheadMs;

    ctx.strokeStyle = dimmed ? pal.dimTrack : pal.lineColor(tr.to);
    ctx.globalAlpha = baseAlpha * (reached ? 0.5 : 0.16);
    ctx.lineWidth = lw;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(rx1, y1);
    ctx.lineTo(rx2, y2);
    ctx.stroke();

    if (reached && !dimmed && tr.count >= 4) {
      ctx.globalAlpha = baseAlpha * 0.9;
      ctx.fillStyle = pal.card;
      ctx.strokeStyle = pal.lineColor(tr.to);
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(rx2, y2, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }

  // 2. The 5 horizontal Subway Trunk ribbons (width scales with live stage population!)
  const maxC = Math.max(12, macro.maxTrunkCount);
  for (const stage of TRUNK_DISPLAY_ORDER) {
    const cy = metrics.trunkY[stage];
    const color = dimmed ? pal.dimTrack : pal.lineColor(stage);

    // Draw full-year faint preview trunk first, then crisp revealed trunk clipped to playheadX
    for (let pass = 0; pass < 2; pass++) {
      const isFuture = pass === 0;
      ctx.save();
      if (!isFuture) {
        ctx.beginPath();
        ctx.rect(metrics.leftPad - 4, 0, Math.max(0, playX - (metrics.leftPad - 4)), metrics.height);
        ctx.clip();
      }
      ctx.fillStyle = color;
      ctx.globalAlpha = baseAlpha * (isFuture ? 0.18 : 0.86);

      ctx.beginPath();
      for (let i = 0; i < buckets.length; i++) {
        const b = buckets[i];
        const halfH = 2.2 + Math.sqrt(b.counts[stage] / maxC) * 10.5;
        if (i === 0) ctx.moveTo(b.x, cy - halfH);
        else ctx.lineTo(b.x, cy - halfH);
      }
      for (let i = buckets.length - 1; i >= 0; i--) {
        const b = buckets[i];
        const halfH = 2.2 + Math.sqrt(b.counts[stage] / maxC) * 10.5;
        ctx.lineTo(b.x, cy + halfH);
      }
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  ctx.restore();
}

function drawFannedIndividualTracks(s: AppState, pal: Palette, dimmed: boolean): void {
  if (s.zoom < 1.25) return;
  const { ctx } = s;
  const reveal = clamp((s.zoom - 1.25) / 1.1, 0, 1);

  ctx.save();
  ctx.lineWidth = Math.max(1, 1.5 / Math.sqrt(s.zoom));
  ctx.lineJoin = "miter";

  for (const route of s.routes) {
    const isSpot =
      s.selectedFeature?.id === route.feature.id ||
      s.hoveredFeature?.id === route.feature.id ||
      s.previewFeature?.id === route.feature.id;
    if (isSpot) continue;

    ctx.globalAlpha = dimmed ? 0.1 * reveal : 0.55 * reveal;
    for (const seg of route.segments) {
      ctx.strokeStyle = pal.lineColor(seg.stage);
      ctx.beginPath();
      ctx.moveTo(seg.fromX, seg.fromY);
      ctx.lineTo(seg.toX, seg.toY);
      ctx.stroke();
    }

    // Crisp START terminus cap & END dot when zoomed in
    ctx.strokeStyle = pal.ink;
    ctx.beginPath();
    ctx.moveTo(route.startX, route.startY - 3);
    ctx.lineTo(route.startX, route.startY + 3);
    ctx.stroke();

    if (route.endKind === "shipped") {
      ctx.fillStyle = pal.card;
      ctx.strokeStyle = pal.lineColor("shipped");
      ctx.beginPath();
      ctx.arc(route.endX, route.endY, 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawMilestoneRoundels(s: AppState, pal: Palette, dimmed: boolean): void {
  const { ctx, macro } = s;

  for (const st of macro.stations) {
    const count = st.shippedFeatures.length;
    const reached = st.milestone.stableMs <= s.playheadMs;
    const isHovered = s.hoveredStation?.milestone.mstone === st.milestone.mstone;
    const radius = clamp(8 + Math.sqrt(count) * 1.45, 9, 17);

    // Expanding station pulse ring when playhead crosses launch date
    for (const pulse of s.stationPulses) {
      if (pulse.mstone !== st.milestone.mstone) continue;
      const pFrac = pulse.age / 0.9;
      ctx.save();
      ctx.strokeStyle = pal.lineColor("shipped");
      ctx.globalAlpha = Math.max(0, 1 - pFrac) * 0.7;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(st.x, st.y, radius + pFrac * 22, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    ctx.save();
    ctx.globalAlpha = dimmed && !isHovered ? 0.35 : 1;

    // Outer thick Tube roundel ring
    ctx.fillStyle = pal.card;
    ctx.strokeStyle = reached || isHovered ? pal.lineColor("shipped") : pal.inkMuted;
    ctx.lineWidth = isHovered ? 4 : 3;
    ctx.beginPath();
    ctx.arc(st.x, st.y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Inner count label
    ctx.fillStyle = reached || isHovered ? pal.inkStrong : pal.inkMuted;
    ctx.font = FONT_MONO_10;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(count), st.x, st.y + 0.5);
    ctx.restore();
  }
}

function drawActiveTrains(s: AppState, pal: Palette, dimmed: boolean): void {
  const { ctx } = s;
  const trains: TrainPos[] = [];
  const spotlight = s.hoveredFeature ?? s.previewFeature ?? s.selectedFeature;

  for (const route of s.routes) {
    const pos = sampleRouteAtTime(route, s.playheadMs);
    if (!pos) continue;
    if (
      pos.launched &&
      route.feature.shippedMs &&
      s.playheadMs - route.feature.shippedMs > 28 * DAY_MS &&
      spotlight?.id !== route.feature.id &&
      s.zoom < 2.2
    ) {
      continue;
    }
    const isSpot = spotlight?.id === route.feature.id;
    const spreadY = isSpot || s.zoom > 1.6 ? 0 : computeLaneOffset(route.feature) * 7.5;
    const trailLag = isSpot || pos.launched ? 0 : (route.feature.id % 19) * 1.2;
    const tx = Math.max(route.startX, pos.x - trailLag);
    trains.push({ feature: route.feature, route, x: tx, y: pos.y + spreadY, stage: pos.stage });
  }
  s.trains = trains;

  ctx.save();
  for (const tr of trains) {
    const isSpot = spotlight?.id === tr.feature.id;
    ctx.globalAlpha = dimmed && !isSpot ? 0.16 : 1;
    const col = pal.lineColor(tr.stage);

    // Crisp pixel Tube carriage block (zero soft blur!)
    const w = isSpot ? 11 : 7;
    const h = isSpot ? 7 : 4;
    const rx = Math.round(tr.x - w * 0.5);
    const ry = Math.round(tr.y - h * 0.5);

    ctx.fillStyle = pal.card;
    ctx.fillRect(rx - 1, ry - 1, w + 2, h + 2);
    ctx.fillStyle = col;
    ctx.fillRect(rx, ry, w, h);
  }
  ctx.restore();
}

function drawSpotlightEventsAndAdoption(
  s: AppState,
  pal: Palette,
  feature: Feature,
  route: FeatureRoute,
  invZ: number,
): void {
  const { ctx, metrics } = s;
  for (const ev of feature.events) {
    if (ev.tMs < s.startMs || ev.tMs > s.endMs) continue;
    const pt = sampleRouteAtTime(route, ev.tMs);
    if (!pt) continue;
    const ecol = pal.eventColor(ev.type);
    ctx.fillStyle = ecol;
    if (ev.type === "lgtm") {
      drawEventSprite(ctx, "lgtm", pt.x, pt.y - 10 * invZ, 1.4 * invZ, ecol);
    } else {
      ctx.fillRect(Math.round(pt.x - 1), Math.round(pt.y - 6 * invZ), 2, 4);
    }
  }

  if (feature.adoption && feature.adoption.pts.length && route.endKind === "shipped") {
    const lastStopMs = route.stops[route.stops.length - 1].tMs;
    const pts = feature.adoption.pts.filter((p) => p.tMs >= lastStopMs && p.tMs <= s.endMs);
    const maxP = Math.max(0.01, feature.adoption.peakPct);
    ctx.fillStyle = pal.lineColor("shipped");
    ctx.globalAlpha = 0.72;
    for (const pt of pts) {
      const ax = timeToMapX(pt.tMs, s.startMs, s.endMs, metrics);
      const bh = clamp((pt.pct / maxP) * 24, 3, 24);
      ctx.fillRect(Math.round(ax - 2), Math.round(route.endY - bh - 4), 4, Math.round(bh));
    }
    ctx.globalAlpha = 1;
  }
}

function drawSpotlightTerminals(s: AppState, pal: Palette, feature: Feature, route: FeatureRoute, invZ: number): void {
  const { ctx } = s;
  // Explicit START terminus bar + label
  ctx.strokeStyle = pal.inkStrong;
  ctx.lineWidth = 3 * invZ;
  ctx.beginPath();
  ctx.moveTo(route.startX, route.startY - 9 * invZ);
  ctx.lineTo(route.startX, route.startY + 9 * invZ);
  ctx.stroke();

  const startLbl = route.startedBeforeRange
    ? `« START ${route.startDate}`
    : `START ${formatShortMonthDay(route.stops[0].tMs).toUpperCase()}`;
  drawMapTag(ctx, pal, s.metrics, route.startX, route.startY - 14 * invZ, startLbl, pal.inkStrong, "left");

  // Intermediate & launch station stops
  for (let i = 1; i < route.stops.length; i++) {
    const st = route.stops[i];
    const isLaunch = i === route.stops.length - 1 && route.endKind === "shipped";
    const r = (isLaunch ? 8 : 5) * invZ;
    ctx.fillStyle = pal.card;
    ctx.strokeStyle = pal.lineColor(st.stage);
    ctx.lineWidth = 3 * invZ;
    ctx.beginPath();
    ctx.arc(st.x, st.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    const mStr = st.milestone ? ` M${st.milestone}` : "";
    const dateTag = formatShortMonthDay(st.tMs).toUpperCase();
    const tag = isLaunch ? `LAUNCHED${mStr} · ${dateTag}` : `${STAGE_LINES[st.stage].short}${mStr} · ${dateTag}`;
    const yOff = st.stage === "origin_trial" ? -14 * invZ : 16 * invZ;
    drawMapTag(ctx, pal, s.metrics, st.x, st.y + yOff, tag, pal.lineColor(st.stage), "center");
  }

  if (route.endKind === "active") {
    const ex = route.endX;
    const ey = route.endY;
    ctx.fillStyle = pal.lineColor(feature.currentStage);
    ctx.beginPath();
    ctx.moveTo(ex + 6 * invZ, ey);
    ctx.lineTo(ex - 4 * invZ, ey - 5 * invZ);
    ctx.lineTo(ex - 4 * invZ, ey + 5 * invZ);
    ctx.closePath();
    ctx.fill();
    drawMapTag(
      ctx,
      pal,
      s.metrics,
      ex - 6 * invZ,
      ey - 14 * invZ,
      `IN PROGRESS · ${STAGE_LINES[feature.currentStage].short}`,
      pal.inkStrong,
      "right",
    );
  }

  if (feature.adoption) {
    const curAdopt = getAdoptionAtTime(feature, s.playheadMs) ?? feature.adoption.latestPct;
    drawMapTag(
      ctx,
      pal,
      s.metrics,
      route.endX + 12 * invZ,
      route.endY - 18 * invZ,
      `ADOPTION ${formatPct(curAdopt)}`,
      pal.lineColor("shipped"),
      "left",
    );
  }
}

function drawSpotlightRoute(s: AppState, pal: Palette, feature: Feature): void {
  const route = s.routeByFid.get(feature.id);
  if (!route) return;
  const { ctx } = s;
  const invZ = 1 / Math.sqrt(s.zoom);

  ctx.save();
  ctx.lineJoin = "miter";
  ctx.lineCap = "square";

  ctx.strokeStyle = pal.card;
  ctx.lineWidth = 8.5 * invZ;
  for (const seg of route.segments) {
    ctx.beginPath();
    ctx.moveTo(seg.fromX, seg.fromY);
    ctx.lineTo(seg.toX, seg.toY);
    ctx.stroke();
  }

  ctx.lineWidth = 4.5 * invZ;
  for (const seg of route.segments) {
    ctx.strokeStyle = pal.lineColor(seg.stage);
    ctx.beginPath();
    ctx.moveTo(seg.fromX, seg.fromY);
    ctx.lineTo(seg.toX, seg.toY);
    ctx.stroke();
  }

  drawSpotlightEventsAndAdoption(s, pal, feature, route, invZ);
  drawSpotlightTerminals(s, pal, feature, route, invZ);
  ctx.restore();
}

function drawMapTag(
  ctx: CanvasRenderingContext2D,
  pal: Palette,
  metrics: MapMetrics,
  x: number,
  y: number,
  text: string,
  borderColor: string,
  align: "left" | "center" | "right",
): void {
  ctx.save();
  ctx.font = FONT_MONO_10;
  const padX = 5;
  const w = ctx.measureText(text).width + padX * 2;
  const h = 15;
  let left = x - w * 0.5;
  if (align === "left") left = x;
  else if (align === "right") left = x - w;

  left = clamp(left, metrics.leftPad + 2, metrics.width - metrics.rightPad - w - 2);

  ctx.fillStyle = pal.card;
  ctx.fillRect(Math.round(left), Math.round(y - h * 0.5), Math.round(w), h);
  ctx.strokeStyle = borderColor;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(Math.round(left), Math.round(y - h * 0.5), Math.round(w), h);

  ctx.fillStyle = pal.inkStrong;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(text, Math.round(left + padX), Math.round(y + 0.5));
  ctx.restore();
}

function drawPixelBubbles(s: AppState, pal: Palette): void {
  const { ctx } = s;
  ctx.save();
  for (const b of s.bubbles) {
    const alpha = clamp(1 - b.age / b.life, 0, 1);
    ctx.globalAlpha = alpha;
    drawEventSprite(ctx, b.type, b.x, b.y, 1.8 / Math.sqrt(s.zoom), pal.eventColor(b.type));
  }
  ctx.restore();
}

function drawDinoHorizonAndRunner(s: AppState, pal: Palette, playX: number): void {
  const { ctx, metrics, macro } = s;
  const gy = Math.round(metrics.groundY) + 0.5;

  // Solid Chrome Dino ground line
  ctx.strokeStyle = pal.ink;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(metrics.leftPad - 8, gy);
  ctx.lineTo(metrics.width - metrics.rightPad + 8, gy);
  ctx.stroke();

  // Deterministic pixel desert pebbles & dashes below ground line
  ctx.fillStyle = pal.inkMuted;
  for (let px = Math.round(metrics.leftPad); px < metrics.width - metrics.rightPad; px += 19) {
    const hash = (px * 2654435761) >>> 24;
    const len = (hash % 4) + 2;
    const yOff = 4 + (hash % 7);
    ctx.fillRect(px, Math.round(metrics.groundY + yOff), len, 1.5);
  }

  // Milestone cacti along the ground line + jump proximity check for the Dino!
  let jumpLift = 0;
  for (let i = 0; i < macro.stations.length; i++) {
    const st = macro.stations[i];
    const tall = st.milestone.cadenceDays <= 16 || st.shippedFeatures.length >= 25;
    drawCactus(ctx, st.x, metrics.groundY, 1.5, pal.inkMuted, tall);

    const dist = Math.abs(playX - st.x);
    if (dist < 24) {
      const arc = Math.cos((dist / 24) * (Math.PI * 0.5));
      jumpLift = Math.max(jumpLift, arc * 22);
    }
  }

  // Vertical crisp playhead scan rule
  ctx.save();
  ctx.strokeStyle = pal.ink;
  ctx.lineWidth = 1.5;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  ctx.moveTo(Math.round(playX) + 0.5, metrics.topPad - 10);
  ctx.lineTo(Math.round(playX) + 0.5, metrics.groundY - jumpLift - 28);
  ctx.stroke();
  ctx.restore();

  // Animated pixel T-Rex running right at the playhead!
  let pose: DinoPose = "idle";
  if (jumpLift > 3) {
    pose = "jump";
  } else if (s.playing) {
    pose = Math.floor(s.elapsedSec * 11) % 2 === 0 ? "stepA" : "stepB";
  }
  drawDino(ctx, playX, metrics.groundY - jumpLift, 1.6, pal.inkStrong, pose);
}

function drawDinoScoreboard(s: AppState, pal: Palette, shippedCount: number): void {
  const { ctx } = s;
  const m = getMilestoneAtTime(s.slice.milestones, s.playheadMs);
  const mStr = m ? `M${m.mstone}` : "—";
  const shpPad = String(shippedCount).padStart(4, "0");
  const actPad = String(s.slice.features.length).padStart(4, "0");
  const scoreText = `SHP ${shpPad}   TOT ${actPad}   ${mStr}`;

  ctx.save();
  ctx.font = FONT_SCORE;
  const tw = ctx.measureText(scoreText).width + 16;
  const rx = s.width - tw - 14;
  const ry = 10;
  ctx.fillStyle = pal.card;
  ctx.fillRect(rx, ry, tw, 24);
  ctx.strokeStyle = pal.ink;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(rx, ry, tw, 24);
  ctx.fillStyle = pal.inkStrong;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  ctx.fillText(scoreText, rx + tw - 8, ry + 12.5);
  ctx.restore();
}

function drawPinnedLinePlatesAndScoreboard(s: AppState, pal: Palette): void {
  const { ctx, metrics } = s;

  const liveCounts: Record<StageKey, number> = {
    origin_trial: 0,
    incubating: 0,
    prototype: 0,
    shipping: 0,
    shipped: 0,
  };
  for (const f of s.slice.features) {
    const st = getStageAtTime(f, s.playheadMs);
    if (st) liveCounts[st]++;
  }

  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, metrics.leftPad - 8, metrics.height);
  ctx.strokeStyle = pal.rule;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(metrics.leftPad - 8.5, 0);
  ctx.lineTo(metrics.leftPad - 8.5, metrics.height);
  ctx.stroke();

  for (const stage of TRUNK_DISPLAY_ORDER) {
    const { sy } = worldToScreen(s, metrics.leftPad, metrics.trunkY[stage]);
    if (sy < 24 || sy > metrics.height - 24) continue;
    const line = STAGE_LINES[stage];
    const col = pal.lineColor(stage);

    const bx = 8;
    const bw = metrics.leftPad - 24;
    const bh = 26;
    const by = Math.round(sy - bh * 0.5);

    ctx.fillStyle = pal.card;
    ctx.fillRect(bx, by, bw, bh);
    ctx.strokeStyle = pal.ink;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(bx, by, bw, bh);

    ctx.fillStyle = col;
    ctx.fillRect(bx, by, 6, bh);

    ctx.fillStyle = pal.inkStrong;
    ctx.font = FONT_MONO_10;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(line.short.toUpperCase(), bx + 11, by + bh * 0.5 + 0.5);

    ctx.fillStyle = pal.inkMuted;
    ctx.textAlign = "right";
    ctx.fillText(String(liveCounts[stage]), bx + bw - 6, by + bh * 0.5 + 0.5);
  }

  drawDinoScoreboard(s, pal, liveCounts.shipped);
}

function renderFrame(s: AppState): void {
  const { ctx, width, height, metrics } = s;
  const pal = getPalette(s.isNight);

  ctx.save();
  ctx.setTransform(s.dpr, 0, 0, s.dpr, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, width, height);

  const playX = timeToMapX(s.playheadMs, s.startMs, s.endMs, metrics);
  const spotlight = s.hoveredFeature ?? s.previewFeature ?? s.selectedFeature;
  const dimmed = spotlight !== null;

  // World-space transform for zoom + pan
  ctx.save();
  const cx = metrics.leftPad + (width - metrics.leftPad - metrics.rightPad) * 0.5;
  const cy = metrics.topPad + (metrics.groundY - metrics.topPad) * 0.5;
  ctx.translate(cx + s.panX, cy + s.panY);
  ctx.scale(s.zoom, s.zoom);
  ctx.translate(-cx, -cy);

  drawFareZonesAndSky(s, pal);
  drawMacroTrunksAndRamps(s, pal, playX, dimmed);
  drawFannedIndividualTracks(s, pal, dimmed);
  drawMilestoneRoundels(s, pal, dimmed);
  drawActiveTrains(s, pal, dimmed);
  if (spotlight) drawSpotlightRoute(s, pal, spotlight);
  drawPixelBubbles(s, pal);
  drawDinoHorizonAndRunner(s, pal, playX);

  ctx.restore();

  // Screen-space pinned Tube line signage & Dino scoreboard
  drawPinnedLinePlatesAndScoreboard(s, pal);
  ctx.restore();
}

/* ==================== HIT TESTING & INTERACTION ==================== */

function hitTestStation(s: AppState, wx: number, wy: number): MilestoneStation | null {
  let best: MilestoneStation | null = null;
  let bestDist = 20 / Math.sqrt(s.zoom);
  for (const st of s.macro.stations) {
    const d = Math.hypot(wx - st.x, wy - st.y);
    if (d < bestDist) {
      bestDist = d;
      best = st;
    }
  }
  return best;
}

function hitTestTrain(s: AppState, wx: number, wy: number): Feature | null {
  let best: Feature | null = null;
  let bestDist = 14 / Math.sqrt(s.zoom);
  for (const tr of s.trains) {
    const d = Math.hypot(wx - tr.x, wy - tr.y);
    if (d < bestDist) {
      bestDist = d;
      best = tr.feature;
    }
  }
  if (best || s.zoom < 1.35) return best;

  // When zoomed in, also hit-test individual fanned-out segments!
  let segDist = 8 / Math.sqrt(s.zoom);
  for (const route of s.routes) {
    for (const seg of route.segments) {
      const dx = seg.toX - seg.fromX;
      const dy = seg.toY - seg.fromY;
      const lenSq = dx * dx + dy * dy;
      const t = lenSq > 0 ? clamp(((wx - seg.fromX) * dx + (wy - seg.fromY) * dy) / lenSq, 0, 1) : 0;
      const px = seg.fromX + dx * t;
      const py = seg.fromY + dy * t;
      const d = Math.hypot(wx - px, wy - py);
      if (d < segDist) {
        segDist = d;
        best = route.feature;
      }
    }
  }
  return best;
}

function bindCanvasInteractions(s: AppState): void {
  const { canvas } = s;

  canvas.addEventListener("pointerdown", (ev) => {
    s.dragging = true;
    s.dragMoved = false;
    s.dragStartX = ev.clientX;
    s.dragStartY = ev.clientY;
    s.dragOriginPanX = s.panX;
    s.dragOriginPanY = s.panY;
    canvas.classList.add("grabbing");
    canvas.setPointerCapture(ev.pointerId);
  });

  canvas.addEventListener("pointermove", (ev) => {
    const rect = canvas.getBoundingClientRect();
    const sx = ev.clientX - rect.left;
    const sy = ev.clientY - rect.top;

    if (s.dragging) {
      const dx = ev.clientX - s.dragStartX;
      const dy = ev.clientY - s.dragStartY;
      if (Math.hypot(dx, dy) > 4) s.dragMoved = true;
      if (s.zoom > 1.01) {
        s.panX = s.dragOriginPanX + dx;
        s.panY = s.dragOriginPanY + dy;
        clampPan(s);
      }
      return;
    }

    const { wx, wy } = screenToWorld(s, sx, sy);
    const station = hitTestStation(s, wx, wy);
    s.hoveredStation = station;
    if (station) {
      s.hoveredFeature = null;
      s.shell.hideTooltip(true);
      canvas.classList.add("pointer");
      return;
    }

    const feat = hitTestTrain(s, wx, wy);
    s.hoveredFeature = feat;
    canvas.classList.toggle("pointer", feat !== null);
    if (feat) {
      s.shell.showTooltip(feat, ev.clientX, ev.clientY);
    } else {
      s.shell.hideTooltip();
    }
  });

  canvas.addEventListener("pointerup", (ev) => {
    if (canvas.hasPointerCapture(ev.pointerId)) canvas.releasePointerCapture(ev.pointerId);
    s.dragging = false;
    canvas.classList.remove("grabbing");
    if (s.dragMoved) return;

    const rect = canvas.getBoundingClientRect();
    const { wx, wy } = screenToWorld(s, ev.clientX - rect.left, ev.clientY - rect.top);

    const station = hitTestStation(s, wx, wy);
    if (station) {
      s.selectedFeature = null;
      s.shell.hideTooltip(true);
      s.shell.openStationBoard(station);
      return;
    }

    const feat = hitTestTrain(s, wx, wy);
    if (feat) {
      s.selectedFeature = feat;
      s.shell.hideTooltip(true);
      s.shell.openFeatureSheet(feat, s.isNight);
      writeUrlState({ start: s.startDate, end: s.endDate, featureId: feat.id, category: s.category });
      return;
    }

    // Clicking empty map on the timeline scrubs playhead directly!
    if (wx >= s.metrics.leftPad && wx <= s.metrics.width - s.metrics.rightPad) {
      s.playheadMs = clamp(mapXToTime(wx, s.startMs, s.endMs, s.metrics), s.startMs, s.endMs);
      realignEventCursor(s);
      syncPlaybackHud(s);
    }
  });

  canvas.addEventListener("pointerleave", () => {
    s.hoveredFeature = null;
    s.hoveredStation = null;
    s.shell.hideTooltip();
  });

  canvas.addEventListener(
    "wheel",
    (ev) => {
      ev.preventDefault();
      const factor = ev.deltaY < 0 ? 1.18 : 1 / 1.18;
      const prevZoom = s.zoom;
      const nextZoom = clamp(prevZoom * factor, 1, 6);
      if (Math.abs(nextZoom - prevZoom) < 0.001) return;

      const rect = canvas.getBoundingClientRect();
      const mx = ev.clientX - rect.left;
      const my = ev.clientY - rect.top;
      const cx = s.metrics.leftPad + (s.width - s.metrics.leftPad - s.metrics.rightPad) * 0.5;
      const cy = s.metrics.topPad + (s.metrics.groundY - s.metrics.topPad) * 0.5;

      const ratio = nextZoom / prevZoom;
      s.panX = (mx - cx) * (1 - ratio) + s.panX * ratio;
      s.panY = (my - cy) * (1 - ratio) + s.panY * ratio;
      s.zoom = nextZoom;
      clampPan(s);
      rebuildGeometry(s);
      syncPlaybackHud(s);
    },
    { passive: false },
  );

  canvas.addEventListener("dblclick", () => {
    s.zoom = 1;
    s.panX = 0;
    s.panY = 0;
    rebuildGeometry(s);
    syncPlaybackHud(s);
  });
}

function bindPlaybackControls(s: AppState): void {
  s.shell.playBtn.addEventListener("click", () => {
    if (!s.playing && s.playheadMs >= s.endMs) {
      s.playheadMs = s.startMs;
      s.eventCursor = 0;
    }
    s.playing = !s.playing;
    syncPlaybackHud(s);
  });

  s.shell.speedBtn.addEventListener("click", () => {
    s.speedIdx = (s.speedIdx + 1) % SPEEDS.length;
    s.shell.speedBtn.textContent = `${SPEEDS[s.speedIdx]}×`;
  });

  s.shell.restartBtn.addEventListener("click", () => {
    s.playheadMs = s.startMs;
    s.eventCursor = 0;
    s.bubbles.length = 0;
    s.stationPulses.length = 0;
    s.playing = true;
    syncPlaybackHud(s);
  });

  s.shell.scrubber.addEventListener("input", () => {
    const frac = Number(s.shell.scrubber.value) / 1000;
    s.playheadMs = s.startMs + frac * (s.endMs - s.startMs);
    realignEventCursor(s);
    syncPlaybackHud(s);
  });

  window.addEventListener("keydown", (ev) => {
    const tag = document.activeElement?.tagName ?? "";
    if (["INPUT", "SELECT", "TEXTAREA"].includes(tag)) return;
    if (ev.code === "Space") {
      ev.preventDefault();
      if (!s.playing && s.playheadMs >= s.endMs) {
        s.playheadMs = s.startMs;
        s.eventCursor = 0;
      }
      s.playing = !s.playing;
      syncPlaybackHud(s);
    } else if (ev.key === "Escape") {
      s.selectedFeature = null;
      s.previewFeature = null;
      s.shell.closeDrawer();
      writeUrlState({ start: s.startDate, end: s.endDate, featureId: null, category: s.category });
    }
  });
}

function stepAnimation(s: AppState, dtSec: number): void {
  s.elapsedSec += dtSec;

  if (s.playing && dtSec > 0) {
    const speed = SPEEDS[s.speedIdx];
    const msPerSec = (s.endMs - s.startMs) / DURATION_SEC;
    s.playheadMs += dtSec * msPerSec * speed;

    if (s.playheadMs >= s.endMs) {
      s.playheadMs = s.endMs;
      s.playing = false;
    }

    // Drain events crossing playhead
    const batch: TimelineEvent[] = [];
    while (s.eventCursor < s.slice.allEvents.length && s.slice.allEvents[s.eventCursor].tMs <= s.playheadMs) {
      batch.push(s.slice.allEvents[s.eventCursor++]);
    }
    if (batch.length) spawnEventBubbles(s, batch);

    // Fire station pulse when crossing a milestone release date
    const m = getMilestoneAtTime(s.slice.milestones, s.playheadMs);
    if (m && m.mstone !== s.lastPassedMstone) {
      if (s.lastPassedMstone > 0 && m.mstone > s.lastPassedMstone) {
        s.stationPulses.push({ mstone: m.mstone, age: 0 });
      }
      s.lastPassedMstone = m.mstone;
    }

    syncPlaybackHud(s);
  }

  // Advance pixel bubbles with retro hop gravity
  let wIdx = 0;
  for (const b of s.bubbles) {
    b.age += dtSec;
    if (b.age >= b.life) continue;
    b.x += b.vx * dtSec;
    b.y += b.vy * dtSec;
    b.vy += 24 * dtSec;
    s.bubbles[wIdx++] = b;
  }
  s.bubbles.length = wIdx;

  // Advance station pulses
  let pIdx = 0;
  for (const p of s.stationPulses) {
    p.age += dtSec;
    if (p.age < 0.9) s.stationPulses[pIdx++] = p;
  }
  s.stationPulses.length = pIdx;
}

export function initChromiumTransit(): void {
  const canvas = document.getElementById("transit-canvas") as HTMLCanvasElement | null;
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const loader = mountQuantifiedLoader();

  loadTimelineProgressive((progress) => loader.update(progress))
    .then((data) => {
      const initial = readUrlState(data.defaultRange.start, data.defaultRange.end);
      const startMs = parseMs(initial.start);
      const endMs = parseMs(initial.end);
      const slice = sliceDataset(data, startMs, endMs, initial.category);

      const rect = canvas.getBoundingClientRect();
      const width = Math.max(320, rect.width || window.innerWidth);
      const height = Math.max(260, rect.height || window.innerHeight - 112);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);

      const metrics = computeMapMetrics(width, height);
      const macro = computeMacroNetwork(slice.features, slice.milestones, startMs, endMs, metrics);

      const state: AppState = {
        data,
        shell: null as unknown as TransitShellHandle,
        canvas,
        ctx,
        width,
        height,
        dpr,
        isNight: false,
        startDate: initial.start,
        endDate: initial.end,
        startMs,
        endMs,
        category: initial.category,
        slice,
        metrics,
        macro,
        routes: [],
        routeByFid: new Map(),
        trains: [],
        playing: true,
        speedIdx: 1,
        playheadMs: startMs,
        eventCursor: 0,
        elapsedSec: 0,
        lastPassedMstone: 0,
        zoom: 1,
        panX: 0,
        panY: 0,
        dragging: false,
        dragMoved: false,
        dragStartX: 0,
        dragStartY: 0,
        dragOriginPanX: 0,
        dragOriginPanY: 0,
        selectedFeature: null,
        hoveredFeature: null,
        previewFeature: null,
        hoveredStation: null,
        bubbles: [],
        stationPulses: [],
      };

      const applySlice = (newStart: string, newEnd: string, newCat: string) => {
        state.startDate = newStart;
        state.endDate = newEnd;
        state.startMs = parseMs(newStart);
        state.endMs = parseMs(newEnd);
        state.category = newCat;
        state.slice = sliceDataset(data, state.startMs, state.endMs, newCat);
        state.playheadMs = state.startMs;
        state.eventCursor = 0;
        state.lastPassedMstone = 0;
        state.bubbles.length = 0;
        state.stationPulses.length = 0;
        state.shell.setFeaturesForSearch(state.slice.features);
        rebuildGeometry(state);
        syncPlaybackHud(state);
        writeUrlState({
          start: state.startDate,
          end: state.endDate,
          featureId: state.selectedFeature?.id ?? null,
          category: state.category,
        });
      };

      state.shell = createTransitShell(data, initial, {
        onRangeChange: (sDate, eDate) => applySlice(sDate, eDate, state.category),
        onCategoryChange: (cat) => applySlice(state.startDate, state.endDate, cat),
        onSelectFeature: (f) => {
          state.selectedFeature = f;
          state.previewFeature = null;
          state.shell.openFeatureSheet(f, state.isNight);
          writeUrlState({
            start: state.startDate,
            end: state.endDate,
            featureId: f.id,
            category: state.category,
          });
        },
        onHoverFeaturePreview: (f) => {
          state.previewFeature = f;
        },
        onClearSelection: () => {
          state.selectedFeature = null;
          state.previewFeature = null;
          writeUrlState({ start: state.startDate, end: state.endDate, featureId: null, category: state.category });
        },
        onThemeToggle: (night) => {
          state.isNight = night;
          if (state.selectedFeature) {
            state.shell.openFeatureSheet(state.selectedFeature, night);
          }
        },
        onZoomStep: (delta) => {
          state.zoom = clamp(state.zoom + delta, 1, 6);
          clampPan(state);
          rebuildGeometry(state);
          syncPlaybackHud(state);
        },
        onZoomReset: () => {
          state.zoom = 1;
          state.panX = 0;
          state.panY = 0;
          rebuildGeometry(state);
          syncPlaybackHud(state);
        },
      });

      state.shell.setFeaturesForSearch(state.slice.features);
      rebuildGeometry(state);
      bindCanvasInteractions(state);
      bindPlaybackControls(state);
      syncPlaybackHud(state);

      if (initial.featureId) {
        const pre = data.featureById.get(initial.featureId);
        if (pre) {
          state.selectedFeature = pre;
          state.shell.openFeatureSheet(pre, state.isNight);
        }
      }

      const ro = new ResizeObserver((entries) => {
        const cr = entries[0]?.contentRect;
        if (!cr || cr.width < 10 || cr.height < 10) return;
        state.width = cr.width;
        state.height = cr.height;
        state.dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.round(state.width * state.dpr);
        canvas.height = Math.round(state.height * state.dpr);
        clampPan(state);
        rebuildGeometry(state);
      });
      ro.observe(canvas);

      loader.hide();

      let lastTs = performance.now();
      const frame = (ts: number) => {
        const dt = Math.min(0.1, Math.max(0, (ts - lastTs) / 1000));
        lastTs = ts;
        stepAnimation(state, dt);
        renderFrame(state);
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    })
    .catch((err: unknown) => {
      loader.showError(err instanceof Error ? err.message : String(err));
    });
}
