/**
 * Prototype C — 3D Milestone Tunnel (Direct Three.js Sibling to LinkAge)
 *
 * Chronological 3D tunnel along -Z (startMs -> z=0, endMs -> z=-280) with:
 * - Architectural Chrome milestone release gates (highlighting the Sept 2026 4w -> 2w cadence shift)
 * - Category-clustered feature splines climbing concentric stage rings + Chrome UseCounter adoption halo
 * - Single-draw-call batched LineSegments with GPU-accelerated progressive reveal & 3D <-> 2D Flat Sankey morph
 * - InstancedMesh active comet heads + additive glow aura + raycast hover/click inspection
 * - Bright TubeGeometry trajectory highlight + stage milestone nodes for followed/hovered features
 * - Pooled LinkAge-style bubbling event particles (LGTM, blink-dev, GitHub, Gate reviews)
 * - Auto Tour fly-through (yields cleanly on orbit/drag/WASD), 2D Flat Sankey elevation view, Reset View
 */

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import {
  DAY_MS,
  STAGE_META,
  STAGE_ORDER,
  getAdoptionAtTime,
  getMilestoneAtTime,
  loadTimelineData,
  parseMs,
  sliceDataset,
} from "../_data";
import { PlaybackEngine, createSharedShell, el, readUrlState, writeUrlState } from "../_chrome-ui";
import type {
  DatasetSlice,
  EventType,
  Feature,
  Milestone,
  StageEntry,
  StageKey,
  TimelineDataset,
  TimelineEvent,
} from "../_types";

// ---------------------------------------------------------------------------
// Spatial, visual, and shared string constants
// ---------------------------------------------------------------------------
const TUNNEL_LENGTH = 280;
const GATE_OUTER_RADIUS = 46.2;
const PARTICLE_POOL_SIZE = 340;
const MAX_PARTICLE_SPAWNS_PER_TICK = 28;
const BG_COLOR_HEX = 0x070b12;
const BG_COLOR_VEC = new THREE.Color(BG_COLOR_HEX);

const ATTR_POSITION = "position";
const CLASS_HIDDEN = "hidden";
const CLASS_ACTIVE = "active";
const CLASS_DRAGGING = "dragging";
const CLASS_HOVERING = "hovering";
const COLOR_SKY = "#38bdf8";
const COLOR_AMBER = "#f59e0b";
const COLOR_EMERALD = "#34d399";
const CANVAS_PANEL_FILL = "rgba(10, 16, 28, 0.88)";
const FONT_MONO_30 = '700 30px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace';
const FONT_MONO_22 = '700 22px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace';
const FONT_SANS_24 = '700 24px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

const STAGE_RADIUS_3D: Record<StageKey, number> = {
  incubating: 10,
  prototype: 18,
  origin_trial: 28,
  shipping: 34,
  shipped: 42,
};

const STAGE_Y_2D: Record<StageKey, number> = {
  incubating: -34,
  prototype: -19,
  origin_trial: -4,
  shipping: 11,
  shipped: 26,
};

const STAGE_COLOR_OBJ: Record<StageKey, THREE.Color> = {
  incubating: new THREE.Color(STAGE_META.incubating.hex),
  prototype: new THREE.Color(STAGE_META.prototype.hex),
  origin_trial: new THREE.Color(STAGE_META.origin_trial.hex),
  shipping: new THREE.Color(STAGE_META.shipping.hex),
  shipped: new THREE.Color(STAGE_META.shipped.hex),
};

const WHITE_COLOR = new THREE.Color(0xffffff);
const WASD_KEYS = new Set(["KeyW", "KeyA", "KeyS", "KeyD"]);
const FORM_TAGS = new Set(["INPUT", "SELECT", "TEXTAREA"]);

// ---------------------------------------------------------------------------
// Internal interfaces
// ---------------------------------------------------------------------------
interface FeatureMeta {
  index: number;
  feature: Feature;
  category: string;
  theta: number;
  cosT: number;
  sinT: number;
  radialJitter: number;
  flatLaneOffset: number;
  flatDepthX: number;
  headPos: THREE.Vector3;
  activeAtPlayhead: boolean;
  currentStage: StageKey | null;
}

interface KinematicsResult {
  r3D: number;
  y2D: number;
  stage: StageKey;
}

interface OpacityRef {
  obj: THREE.Object3D;
  mat: THREE.Material & { opacity: number };
  baseOpacity: number;
}

interface GateEntry {
  milestone: Milestone;
  z: number;
  isFast: boolean;
  ringGroup: THREE.Group;
  outerMat: THREE.MeshBasicMaterial;
  outerBaseOp: number;
  loopMat: THREE.LineBasicMaterial;
  loopBaseOp: number;
  tickMat: THREE.LineBasicMaterial;
  tickBaseOp: number;
  innerMats: { mat: THREE.LineBasicMaterial; baseOp: number }[];
  vLine: THREE.Line;
  vMat: THREE.LineBasicMaterial;
  vBaseOp: number;
  badgeSprite: THREE.Sprite;
  badgeMat: THREE.SpriteMaterial;
  flatLabelY: number;
  scale3D: readonly [number, number, number];
  scale2D: readonly [number, number, number];
}

interface ParticleSlot {
  active: boolean;
  sprite: THREE.Sprite;
  startTime: number;
  duration: number;
  origin: THREE.Vector3;
  driftDir: THREE.Vector3;
  oscAxis: THREE.Vector3;
  oscPhase: number;
  oscAmp: number;
  baseScale: number;
}

interface CameraTransition {
  startTime: number;
  durationMs: number;
  fromPos: THREE.Vector3;
  toPos: THREE.Vector3;
  fromTarget: THREE.Vector3;
  toTarget: THREE.Vector3;
}

interface TickStats {
  totalFeatures: number;
  activeFeatures: number;
  shippedCount: number;
  activeBubbles: number;
}

interface VisualizerCallbacks {
  onHoverFeature: (
    feature: Feature | null,
    clientX: number,
    clientY: number,
    recentEvent: TimelineEvent | null,
  ) => void;
  onClickFeature: (feature: Feature) => void;
  onTourStateChange: (enabled: boolean) => void;
  onModeChange: (flatMode: boolean) => void;
  onContextLost: () => void;
  onContextRestored: () => void;
}

type HighlightKind = "follow" | "hover";

// ---------------------------------------------------------------------------
// Utility & disposal helpers
// ---------------------------------------------------------------------------
function hashUint32(n: number): number {
  let x = (n | 0) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  x = x ^ (x >>> 16);
  return (x >>> 0) / 4294967295;
}

function smoothstep01(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

function formatShortUtcDate(ms: number): string {
  return new Date(ms).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

function adoptionRadiusBoost3D(pct: number | null): number {
  if (!pct || pct <= 0) return 0;
  return Math.log10(1 + pct * 15) * 7;
}

function adoptionElevationBoost2D(pct: number | null): number {
  if (!pct || pct <= 0) return 0;
  return Math.log10(1 + pct * 15) * 7.2;
}

function disposeMaterial(mat: THREE.Material): void {
  if ("map" in mat && mat.map instanceof THREE.Texture && mat.userData?.ownsMap === true) {
    mat.map.dispose();
  }
  mat.dispose();
}

function disposeObject3D(root: THREE.Object3D | null): void {
  if (!root) return;
  root.traverse((obj) => {
    if (
      obj instanceof THREE.Mesh ||
      obj instanceof THREE.Line ||
      obj instanceof THREE.Points ||
      obj instanceof THREE.Sprite
    ) {
      obj.geometry.dispose();
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        disposeMaterial(m);
      }
    }
  });
}

function clearGroup(group: THREE.Group): void {
  while (group.children.length > 0) {
    const child = group.children[0];
    group.remove(child);
    disposeObject3D(child);
  }
}

// ---------------------------------------------------------------------------
// Procedural CanvasTexture generators (cached, SRGBColorSpace)
// ---------------------------------------------------------------------------
function makeSpriteTexture(drawFn: (ctx: CanvasRenderingContext2D, size: number) => void): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    drawFn(ctx, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createRadialGlowTexture(): THREE.CanvasTexture {
  return makeSpriteTexture((ctx, size) => {
    const c = size / 2;
    const grad = ctx.createRadialGradient(c, c, 2, c, c, c);
    grad.addColorStop(0.0, "rgba(255, 255, 255, 1.0)");
    grad.addColorStop(0.22, "rgba(255, 255, 255, 0.72)");
    grad.addColorStop(0.52, "rgba(255, 255, 255, 0.22)");
    grad.addColorStop(1.0, "rgba(255, 255, 255, 0.0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  });
}

function drawLgtmSprite(ctx: CanvasRenderingContext2D, s: number): void {
  const c = s / 2;
  const g = ctx.createRadialGradient(c, c, 4, c, c, c);
  g.addColorStop(0, "rgba(167, 243, 208, 0.95)");
  g.addColorStop(0.28, "rgba(52, 211, 153, 0.48)");
  g.addColorStop(0.7, "rgba(16, 185, 129, 0.14)");
  g.addColorStop(1, "rgba(16, 185, 129, 0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);

  ctx.strokeStyle = "#6ee7b7";
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(c, c, 34, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = "rgba(167, 243, 208, 0.75)";
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.arc(c, c, 48, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = "#ecfdf5";
  ctx.beginPath();
  ctx.arc(c, c, 10, 0, Math.PI * 2);
  ctx.fill();
}

function drawBlinkDevSprite(ctx: CanvasRenderingContext2D, s: number): void {
  const c = s / 2;
  const g = ctx.createRadialGradient(c, c, 2, c, c, c * 0.9);
  g.addColorStop(0, "rgba(207, 250, 254, 1)");
  g.addColorStop(0.3, "rgba(34, 211, 238, 0.65)");
  g.addColorStop(1, "rgba(34, 211, 238, 0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);

  ctx.fillStyle = "#cffafe";
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const r = i % 2 === 0 ? 48 : 11;
    const a = (i * Math.PI) / 4;
    const x = c + Math.cos(a) * r;
    const y = c + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fill();
}

function drawGithubSprite(ctx: CanvasRenderingContext2D, s: number): void {
  const c = s / 2;
  const g = ctx.createRadialGradient(c, c, 4, c, c, c);
  g.addColorStop(0, "rgba(254, 243, 199, 0.92)");
  g.addColorStop(0.45, "rgba(251, 191, 36, 0.55)");
  g.addColorStop(0.8, "rgba(245, 158, 11, 0.14)");
  g.addColorStop(1, "rgba(245, 158, 11, 0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);

  ctx.strokeStyle = "#fde68a";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(c, c, 28, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = "rgba(255, 251, 235, 0.85)";
  ctx.beginPath();
  ctx.arc(c - 9, c - 9, 6, 0, Math.PI * 2);
  ctx.fill();
}

function drawGateReviewSprite(ctx: CanvasRenderingContext2D, s: number): void {
  const c = s / 2;
  const g = ctx.createRadialGradient(c, c, 2, c, c, c * 0.9);
  g.addColorStop(0, "rgba(224, 242, 254, 0.95)");
  g.addColorStop(0.35, "rgba(125, 211, 252, 0.5)");
  g.addColorStop(1, "rgba(56, 189, 248, 0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);

  ctx.strokeStyle = "#bae6fd";
  ctx.lineWidth = 4.5;
  ctx.beginPath();
  ctx.moveTo(c, c - 34);
  ctx.lineTo(c + 34, c);
  ctx.lineTo(c, c + 34);
  ctx.lineTo(c - 34, c);
  ctx.closePath();
  ctx.stroke();

  ctx.fillStyle = "#e0f2fe";
  ctx.beginPath();
  ctx.arc(c, c, 8, 0, Math.PI * 2);
  ctx.fill();
}

function createEventTextures(): Record<EventType, THREE.CanvasTexture> {
  const github = makeSpriteTexture(drawGithubSprite);
  return {
    lgtm: makeSpriteTexture(drawLgtmSprite),
    blink_dev: makeSpriteTexture(drawBlinkDevSprite),
    github_issue: github,
    github_comment: github,
    gate_review: makeSpriteTexture(drawGateReviewSprite),
  };
}

interface BadgeOptions {
  accent?: string;
  subBadge?: string | null;
  width?: number;
  height?: number;
}

function createBadgeTexture(text: string, options: BadgeOptions = {}): THREE.CanvasTexture {
  const accent = options.accent ?? COLOR_SKY;
  const subBadge = options.subBadge ?? null;
  const width = options.width ?? 384;
  const height = options.height ?? 88;

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    const pad = 10;
    const w = width - pad * 2;
    const h = height - pad * 2;

    ctx.fillStyle = CANVAS_PANEL_FILL;
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.roundRect(pad, pad, w, h, 14);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.roundRect(pad + 6, pad + 10, 6, h - 20, 3);
    ctx.fill();

    ctx.font = FONT_MONO_30;
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#edf2f7";
    ctx.fillText(text, pad + 26, height / 2 + 1);

    if (subBadge) {
      ctx.font = FONT_MONO_22;
      const bw = ctx.measureText(subBadge).width + 20;
      const bx = width - pad - bw - 12;
      const by = pad + 14;
      const bh = h - 28;
      ctx.fillStyle = "rgba(245, 158, 11, 0.24)";
      ctx.strokeStyle = "rgba(245, 158, 11, 0.85)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(bx, by, bw, bh, 8);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#fde68a";
      ctx.fillText(subBadge, bx + 10, height / 2 + 1);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  return tex;
}

function createStageLabelTexture(label: string, colorHex: string): THREE.CanvasTexture {
  const width = 320;
  const height = 64;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    ctx.fillStyle = "rgba(10, 16, 28, 0.82)";
    ctx.strokeStyle = "rgba(148, 163, 184, 0.25)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(4, 6, width - 8, height - 12, 10);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = colorHex;
    ctx.beginPath();
    ctx.arc(26, height / 2, 8, 0, Math.PI * 2);
    ctx.fill();

    ctx.font = FONT_SANS_24;
    ctx.fillStyle = "#e2e8f0";
    ctx.textBaseline = "middle";
    ctx.fillText(label, 44, height / 2 + 1);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  return tex;
}

// ---------------------------------------------------------------------------
// Feature lane assignment & smooth trajectory math
// ---------------------------------------------------------------------------
function compareLaneFeatures(a: Feature, b: Feature): number {
  const ma = a.shippedMilestone ?? 9999;
  const mb = b.shippedMilestone ?? 9999;
  if (ma !== mb) return ma - mb;
  if (a.firstMs !== b.firstMs) return a.firstMs - b.firstMs;
  return a.id - b.id;
}

function assignFeatureLanes(features: readonly Feature[]): {
  metas: FeatureMeta[];
  metaById: Map<number, FeatureMeta>;
} {
  const byCategory = new Map<string, Feature[]>();
  for (const f of features) {
    const cat = f.category || "Miscellaneous";
    const list = byCategory.get(cat);
    if (list) list.push(f);
    else byCategory.set(cat, [f]);
  }

  const sortedCategories = Array.from(byCategory.keys()).sort((a, b) => a.localeCompare(b));
  const sectorPad = 2.2;
  let totalWeight = 0;
  for (const cat of sortedCategories) {
    totalWeight += (byCategory.get(cat)?.length ?? 0) + sectorPad;
  }
  totalWeight = Math.max(1, totalWeight);

  const metas: FeatureMeta[] = [];
  const metaById = new Map<number, FeatureMeta>();
  let cursorWeight = 0;
  let globalIdx = 0;

  for (const cat of sortedCategories) {
    const list = (byCategory.get(cat) ?? []).slice().sort(compareLaneFeatures);
    const catStart = cursorWeight + sectorPad * 0.5;
    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      const frac = (catStart + i + 0.5) / totalWeight;
      const h1 = hashUint32(f.id * 2654435761);
      const h2 = hashUint32(f.id * 2246822519 + 17);
      const theta = frac * Math.PI * 2 + (h1 - 0.5) * 0.014;

      const meta: FeatureMeta = {
        index: globalIdx,
        feature: f,
        category: cat,
        theta,
        cosT: Math.cos(theta),
        sinT: Math.sin(theta),
        radialJitter: (h1 - 0.5) * 3.1,
        flatLaneOffset: (frac - 0.5) * 9.2 + (h2 - 0.5) * 1.2,
        flatDepthX: (h2 - 0.5) * 5.2,
        headPos: new THREE.Vector3(),
        activeAtPlayhead: false,
        currentStage: null,
      };
      metas.push(meta);
      metaById.set(f.id, meta);
      globalIdx++;
    }
    cursorWeight += list.length + sectorPad;
  }

  return { metas, metaById };
}

function findActiveStageIndex(stages: readonly StageEntry[], tMs: number): number {
  let k = 0;
  for (let i = 1; i < stages.length; i++) {
    if (stages[i].tMs <= tMs) k = i;
    else break;
  }
  return k;
}

function evaluateFeatureKinematics(meta: FeatureMeta, tMs: number, outColor: THREE.Color): KinematicsResult {
  const f = meta.feature;
  const stages = f.stages;

  if (!stages.length) {
    outColor.copy(STAGE_COLOR_OBJ.incubating);
    return {
      r3D: STAGE_RADIUS_3D.incubating + meta.radialJitter,
      y2D: STAGE_Y_2D.incubating + meta.flatLaneOffset,
      stage: "incubating",
    };
  }

  if (tMs <= stages[0].tMs) {
    const st = stages[0].stage;
    outColor.copy(STAGE_COLOR_OBJ[st]);
    return {
      r3D: STAGE_RADIUS_3D[st] + meta.radialJitter,
      y2D: STAGE_Y_2D[st] + meta.flatLaneOffset,
      stage: st,
    };
  }

  const k = findActiveStageIndex(stages, tMs);
  const curStage = stages[k].stage;
  let rBase = STAGE_RADIUS_3D[curStage];
  let yBase = STAGE_Y_2D[curStage];
  outColor.copy(STAGE_COLOR_OBJ[curStage]);

  let shippedWeight = curStage === "shipped" ? 1 : 0;
  if (k + 1 < stages.length) {
    const next = stages[k + 1];
    const gap = Math.max(DAY_MS, next.tMs - stages[k].tMs);
    const rampMs = Math.min(11 * DAY_MS, gap * 0.48);
    const rampStart = next.tMs - rampMs;
    if (tMs > rampStart) {
      const u = smoothstep01((tMs - rampStart) / rampMs);
      rBase += (STAGE_RADIUS_3D[next.stage] - rBase) * u;
      yBase += (STAGE_Y_2D[next.stage] - yBase) * u;
      outColor.lerp(STAGE_COLOR_OBJ[next.stage], u);
      if (next.stage === "shipped") {
        shippedWeight = u;
      }
    }
  }

  if (shippedWeight > 0 && f.adoption) {
    const pct = getAdoptionAtTime(f, tMs);
    if (pct && pct > 0) {
      rBase += adoptionRadiusBoost3D(pct) * shippedWeight;
      yBase += adoptionElevationBoost2D(pct) * shippedWeight;
    }
  }

  return {
    r3D: rBase + meta.radialJitter,
    y2D: yBase + meta.flatLaneOffset,
    stage: curStage,
  };
}

function collectRawTimestamps(feature: Feature, tStart: number, tEnd: number): number[] {
  const raw = new Set<number>();
  const baseSteps = 18;
  for (let i = 0; i <= baseSteps; i++) {
    raw.add(Math.round(tStart + ((tEnd - tStart) * i) / baseSteps));
  }

  const stageOffsets = [-11 * DAY_MS, -5.5 * DAY_MS, 0, 2 * DAY_MS];
  for (const st of feature.stages) {
    for (const off of stageOffsets) {
      const t = st.tMs + off;
      if (t >= tStart && t <= tEnd) raw.add(Math.round(t));
    }
  }

  const pts = feature.adoption?.pts;
  if (pts?.length) {
    const stride = Math.max(1, Math.floor(pts.length / 6));
    for (let i = 0; i < pts.length; i += stride) {
      const t = pts[i].tMs;
      if (t >= tStart && t <= tEnd) raw.add(Math.round(t));
    }
  }

  return Array.from(raw).sort((a, b) => a - b);
}

function sampleFeatureTimestamps(feature: Feature, startMs: number, endMs: number): number[] {
  const tStart = Math.max(startMs, feature.firstMs);
  if (endMs <= tStart) return [tStart, Math.min(endMs, tStart + DAY_MS * 0.5)];

  const sorted = collectRawTimestamps(feature, tStart, endMs);
  const minGap = Math.max(DAY_MS * 0.5, (endMs - startMs) / 280);
  const pruned: number[] = [sorted[0]];
  for (let i = 1; i < sorted.length - 1; i++) {
    if (sorted[i] - pruned[pruned.length - 1] >= minGap) {
      pruned.push(sorted[i]);
    }
  }
  const last = sorted[sorted.length - 1];
  if (last > pruned[pruned.length - 1]) {
    pruned.push(last);
  }
  return pruned;
}

// ---------------------------------------------------------------------------
// Batched trajectory ShaderMaterial (pixel-exact playhead reveal + GPU morph)
// ---------------------------------------------------------------------------
function createTrajectoryMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uFlatBlend: { value: 0 },
      uPlayheadZ: { value: 0 },
      uFocusIdx: { value: -1 },
      uHoverIdx: { value: -1 },
      uFogColor: { value: BG_COLOR_VEC.clone() },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aPos2D;
      attribute vec3 aColor;
      attribute float aFeatureIdx;

      uniform float uFlatBlend;

      varying vec3 vColor;
      varying float vWorldZ;
      varying float vCamDist;
      varying float vFeatureIdx;

      void main() {
        vec3 pos = mix(position, aPos2D, uFlatBlend);
        vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
        vColor = aColor;
        vWorldZ = pos.z;
        vCamDist = -mvPosition.z;
        vFeatureIdx = aFeatureIdx;
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uFlatBlend;
      uniform float uPlayheadZ;
      uniform float uFocusIdx;
      uniform float uHoverIdx;
      uniform vec3 uFogColor;

      varying vec3 vColor;
      varying float vWorldZ;
      varying float vCamDist;
      varying float vFeatureIdx;

      void main() {
        float dz = vWorldZ - uPlayheadZ;
        float isRevealed = smoothstep(-0.7, 0.35, dz);
        float wake = exp(-max(0.0, dz) * 0.08) * isRevealed;

        bool hasFocus = (uFocusIdx >= -0.5);
        bool isFocused = hasFocus && (abs(vFeatureIdx - uFocusIdx) < 0.25);
        bool isHovered = (uHoverIdx >= -0.5) && (abs(vFeatureIdx - uHoverIdx) < 0.25);

        float alpha = mix(0.145, 0.86, isRevealed);
        vec3 col = mix(vColor, min(vec3(1.0), vColor * 1.32 + vec3(0.08)), wake * 0.55);

        if (isFocused || isHovered) {
          alpha = mix(0.35, 0.98, isRevealed);
          col = min(vec3(1.0), col * 1.25 + vec3(0.1));
        } else if (hasFocus) {
          alpha *= 0.2;
        } else if (uHoverIdx >= -0.5) {
          alpha *= 0.45;
        }

        float fogFactor = clamp((vCamDist - 90.0) / 340.0, 0.0, 0.72) * (1.0 - uFlatBlend);
        col = mix(col, uFogColor, fogFactor * 0.62);
        alpha *= (1.0 - fogFactor * 0.38);

        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
  });
}

function getEventBaseScale(type: EventType): number {
  if (type === "lgtm") return 4.8;
  if (type === "blink_dev") return 3.8;
  return 3.3;
}

function selectEventsForTick(batch: readonly TimelineEvent[], followedFeatureId: number | null): TimelineEvent[] {
  if (batch.length <= MAX_PARTICLE_SPAWNS_PER_TICK) {
    return batch.slice();
  }
  const priority: TimelineEvent[] = [];
  const rest: TimelineEvent[] = [];
  for (const ev of batch) {
    if (ev.featureId === followedFeatureId || ev.type === "lgtm") {
      priority.push(ev);
    } else {
      rest.push(ev);
    }
  }
  const selected = priority.slice(0, MAX_PARTICLE_SPAWNS_PER_TICK);
  const remaining = Math.max(1, MAX_PARTICLE_SPAWNS_PER_TICK - selected.length);
  const stride = Math.max(1, Math.floor(rest.length / remaining));
  for (let i = 0; i < rest.length && selected.length < MAX_PARTICLE_SPAWNS_PER_TICK; i += stride) {
    selected.push(rest[i]);
  }
  return selected;
}

function buildCirclePoints(radius: number, z: number, segs: number): number[] {
  const pts: number[] = [];
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    pts.push(Math.cos(a) * radius, Math.sin(a) * radius, z);
  }
  return pts;
}

// ---------------------------------------------------------------------------
// Main 3D Milestone Tunnel Visualiser
// ---------------------------------------------------------------------------
class MilestoneTunnelVisualizer {
  private readonly container: HTMLElement;
  private readonly callbacks: VisualizerCallbacks;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly controls: OrbitControls;
  private readonly glowTexture: THREE.CanvasTexture;
  private readonly eventTextures: Record<EventType, THREE.CanvasTexture>;

  private readonly staticArchGroup = new THREE.Group();
  private readonly sliceGroup = new THREE.Group();
  private readonly followHighlightGroup = new THREE.Group();
  private readonly hoverHighlightGroup = new THREE.Group();
  private readonly particleGroup = new THREE.Group();
  private readonly playheadGroup = new THREE.Group();

  private rect = { left: 0, top: 0, width: 1, height: 1 };
  private disposed = false;
  private contextLost = false;

  private slice: DatasetSlice | null = null;
  private metas: FeatureMeta[] = [];
  private metaById = new Map<number, FeatureMeta>();
  private gateEntries: GateEntry[] = [];
  private trajectoryMat: THREE.ShaderMaterial | null = null;
  private cometMesh: THREE.InstancedMesh | null = null;
  private cometGlowPosAttr: THREE.BufferAttribute | null = null;
  private cometGlowColAttr: THREE.BufferAttribute | null = null;
  private cometGlowPosArr: Float32Array | null = null;
  private cometGlowColArr: Float32Array | null = null;

  private readonly tunnel3DRefs: OpacityRef[] = [];
  private readonly flat2DRefs: OpacityRef[] = [];
  private readonly playhead3DParts: OpacityRef[] = [];
  private readonly playhead2DParts: OpacityRef[] = [];

  private followedFeatureId: number | null = null;
  private hoveredFeatureId: number | null = null;
  private lastHighlightBlend = -1;
  private readonly featurePulseTimes = new Map<number, number>();
  private readonly recentFeatureEvent = new Map<number, TimelineEvent>();

  autoTour = true;
  flatMode = false;
  private flatBlend = 0;
  private targetFlatBlend = 0;
  private cameraTransition: CameraTransition | null = null;
  private playheadMs = 0;
  private playheadZ = 0;

  private readonly keysPressed = new Set<string>();
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNDC = new THREE.Vector2();
  private pointerDownPos: { x: number; y: number } | null = null;
  private isPointerDragging = false;
  private pendingPointer: { x: number; y: number } | null = null;

  private readonly dummyObj = new THREE.Object3D();
  private readonly scratchColor = new THREE.Color();
  private readonly scratchVecA = new THREE.Vector3();
  private readonly scratchVecB = new THREE.Vector3();
  private readonly scratchVecC = new THREE.Vector3();
  private readonly scratchProj = new THREE.Vector3();
  private readonly worldUp = new THREE.Vector3(0, 1, 0);

  private readonly particles: ParticleSlot[] = [];
  private particleCursor = 0;
  private activeParticleCount = 0;

  private resizeObserver: ResizeObserver | null = null;
  private readonly onControlsStart: () => void;
  private readonly onPointerDown: (ev: PointerEvent) => void;
  private readonly onPointerMove: (ev: PointerEvent) => void;
  private readonly onPointerUp: (ev: PointerEvent) => void;
  private readonly onPointerLeave: () => void;
  private readonly onWheel: () => void;
  private readonly onKeyDown: (ev: KeyboardEvent) => void;
  private readonly onKeyUp: (ev: KeyboardEvent) => void;
  private readonly onBlur: () => void;
  private readonly onContextLostEvent: (ev: Event) => void;
  private readonly onContextRestoredEvent: () => void;
  private readonly updateSize: () => void;

  constructor(container: HTMLElement, callbacks: VisualizerCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    const r = container.getBoundingClientRect();
    this.rect = {
      left: r.left,
      top: r.top,
      width: Math.max(1, r.width || window.innerWidth),
      height: Math.max(1, r.height || window.innerHeight - 116),
    };

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(BG_COLOR_HEX);

    this.camera = new THREE.PerspectiveCamera(50, this.rect.width / this.rect.height, 0.5, 1600);
    this.camera.position.set(46, 26, 78);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(this.rect.width, this.rect.height, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.065;
    this.controls.minDistance = 8;
    this.controls.maxDistance = 620;
    this.controls.target.set(0, 4, -44);
    this.controls.update();

    this.glowTexture = createRadialGlowTexture();
    this.eventTextures = createEventTextures();

    this.scene.add(
      this.staticArchGroup,
      this.sliceGroup,
      this.playheadGroup,
      this.followHighlightGroup,
      this.hoverHighlightGroup,
      this.particleGroup,
    );

    this.onControlsStart = () => this.interruptAutoTour();
    this.onPointerDown = (ev) => this.handlePointerDown(ev);
    this.onPointerMove = (ev) => this.handlePointerMove(ev);
    this.onPointerUp = (ev) => this.handlePointerUp(ev);
    this.onPointerLeave = () => this.handlePointerLeave();
    this.onWheel = () => this.interruptAutoTour();
    this.onKeyDown = (ev) => this.handleKeyDown(ev);
    this.onKeyUp = (ev) => {
      this.keysPressed.delete(ev.code);
    };
    this.onBlur = () => {
      this.keysPressed.clear();
    };
    this.onContextLostEvent = (ev) => {
      ev.preventDefault();
      this.contextLost = true;
      this.callbacks.onContextLost();
    };
    this.onContextRestoredEvent = () => {
      this.contextLost = false;
      this.callbacks.onContextRestored();
      this.updateSize();
    };
    this.updateSize = () => this.handleResize();

    this.buildStaticArchitecture();
    this.buildPlayheadVisuals();
    this.initParticlePool();
    this.bindEvents();
  }

  // -------------------------------------------------------------------------
  // Coordinate helpers
  // -------------------------------------------------------------------------
  timeToZ(tMs: number): number {
    if (!this.slice) return 0;
    const span = Math.max(1, this.slice.endMs - this.slice.startMs);
    return -((tMs - this.slice.startMs) / span) * TUNNEL_LENGTH;
  }

  computeBlendedPos(meta: FeatureMeta, tMs: number, outVec: THREE.Vector3, outColor: THREE.Color): KinematicsResult {
    const k = evaluateFeatureKinematics(meta, tMs, outColor);
    const z = this.timeToZ(tMs);
    const x3 = k.r3D * meta.cosT;
    const y3 = k.r3D * meta.sinT;
    const b = this.flatBlend;
    outVec.set(x3 + (meta.flatDepthX - x3) * b, y3 + (k.y2D - y3) * b, z);
    return k;
  }

  get2DCameraDistance(): number {
    const vHalfFov = THREE.MathUtils.degToRad(this.camera.fov * 0.5);
    const tanHalf = Math.tan(vHalfFov);
    const distV = (128 * 0.5) / tanHalf;
    const distH = (344 * 0.5) / (tanHalf * Math.max(0.55, this.camera.aspect));
    return Math.max(distV, distH);
  }

  // -------------------------------------------------------------------------
  // Static architectural guides & playhead visuals
  // -------------------------------------------------------------------------
  private buildStaticArchitecture(): void {
    const railPts: number[] = [0, 0, 6, 0, 0, -TUNNEL_LENGTH - 8];
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2;
      const x = Math.cos(a) * GATE_OUTER_RADIUS;
      const y = Math.sin(a) * GATE_OUTER_RADIUS;
      railPts.push(x, y, 4, x, y, -TUNNEL_LENGTH - 4);
    }
    const railGeo = new THREE.BufferGeometry();
    railGeo.setAttribute(ATTR_POSITION, new THREE.Float32BufferAttribute(railPts, 3));
    const railMat = new THREE.LineBasicMaterial({
      color: 0x1e293b,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    });
    const rails = new THREE.LineSegments(railGeo, railMat);
    rails.frustumCulled = false;
    this.staticArchGroup.add(rails);
    this.tunnel3DRefs.push({ obj: rails, mat: railMat, baseOpacity: 0.45 });

    for (const stageKey of STAGE_ORDER) {
      const g = new THREE.BufferGeometry();
      const ringPts = buildCirclePoints(STAGE_RADIUS_3D[stageKey], 2, 72);
      g.setAttribute(ATTR_POSITION, new THREE.Float32BufferAttribute(ringPts, 3));
      const m = new THREE.LineBasicMaterial({
        color: STAGE_META[stageKey].hex,
        transparent: true,
        opacity: 0.24,
        depthWrite: false,
      });
      const loop = new THREE.Line(g, m);
      this.staticArchGroup.add(loop);
      this.tunnel3DRefs.push({ obj: loop, mat: m, baseOpacity: 0.24 });
    }

    const moteCount = 140;
    const motePos = new Float32Array(moteCount * 3);
    for (let i = 0; i < moteCount; i++) {
      const angle = hashUint32(i * 199 + 7) * Math.PI * 2;
      const radius = 56 + hashUint32(i * 313 + 23) * 68;
      motePos[i * 3] = Math.cos(angle) * radius;
      motePos[i * 3 + 1] = Math.sin(angle) * radius;
      motePos[i * 3 + 2] = 40 - hashUint32(i * 577 + 41) * (TUNNEL_LENGTH + 90);
    }
    const moteGeo = new THREE.BufferGeometry();
    moteGeo.setAttribute(ATTR_POSITION, new THREE.BufferAttribute(motePos, 3));
    const moteMat = new THREE.PointsMaterial({
      map: this.glowTexture,
      color: 0x64748b,
      size: 2.2,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.36,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const motes = new THREE.Points(moteGeo, moteMat);
    this.staticArchGroup.add(motes);
    this.tunnel3DRefs.push({ obj: motes, mat: moteMat, baseOpacity: 0.36 });

    const strataDefs = [
      ...STAGE_ORDER.map((k) => ({
        y: STAGE_Y_2D[k],
        label: STAGE_META[k].label,
        color: STAGE_META[k].color,
        hex: STAGE_META[k].hex,
      })),
      { y: 44, label: "Adoption Ridge (%)", color: COLOR_EMERALD, hex: 0x34d399 },
    ];

    for (const st of strataDefs) {
      const g = new THREE.BufferGeometry();
      g.setAttribute(ATTR_POSITION, new THREE.Float32BufferAttribute([0, st.y, 4, 0, st.y, -TUNNEL_LENGTH - 4], 3));
      const m = new THREE.LineBasicMaterial({ color: st.hex, transparent: true, opacity: 0, depthWrite: false });
      const line = new THREE.Line(g, m);
      line.visible = false;
      this.staticArchGroup.add(line);
      this.flat2DRefs.push({ obj: line, mat: m, baseOpacity: 0.28 });

      const tex = createStageLabelTexture(st.label, st.color);
      const smat = new THREE.SpriteMaterial({ map: tex, transparent: true, opacity: 0, depthWrite: false });
      smat.userData.ownsMap = true;
      const sprite = new THREE.Sprite(smat);
      sprite.position.set(0, st.y, 17);
      sprite.scale.set(22, 4.4, 1);
      sprite.visible = false;
      this.staticArchGroup.add(sprite);
      this.flat2DRefs.push({ obj: sprite, mat: smat, baseOpacity: 0.92 });
    }
  }

  private buildPlayheadVisuals(): void {
    const discGeo = new THREE.RingGeometry(8.2, GATE_OUTER_RADIUS + 1.2, 96);
    const discMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.055,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const disc = new THREE.Mesh(discGeo, discMat);
    this.playheadGroup.add(disc);
    this.playhead3DParts.push({ obj: disc, mat: discMat, baseOpacity: 0.055 });

    const rimGeo = new THREE.RingGeometry(GATE_OUTER_RADIUS + 0.5, GATE_OUTER_RADIUS + 1.35, 96);
    const rimMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const rim = new THREE.Mesh(rimGeo, rimMat);
    this.playheadGroup.add(rim);
    this.playhead3DParts.push({ obj: rim, mat: rimMat, baseOpacity: 0.72 });

    const coreGeo = new THREE.RingGeometry(8.8, 9.3, 64);
    const coreMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.3,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const core = new THREE.Mesh(coreGeo, coreMat);
    this.playheadGroup.add(core);
    this.playhead3DParts.push({ obj: core, mat: coreMat, baseOpacity: 0.3 });

    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute(ATTR_POSITION, new THREE.Float32BufferAttribute([0, -44, 0, 0, 57, 0], 3));
    const lineMat = new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0, depthWrite: false });
    const scanLine = new THREE.Line(lineGeo, lineMat);
    scanLine.visible = false;
    this.playheadGroup.add(scanLine);
    this.playhead2DParts.push({ obj: scanLine, mat: lineMat, baseOpacity: 0.92 });

    const barGeo = new THREE.PlaneGeometry(102, 1.4);
    barGeo.rotateZ(Math.PI / 2);
    barGeo.rotateY(Math.PI / 2);
    const barMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const scanBar = new THREE.Mesh(barGeo, barMat);
    scanBar.position.set(0, 6.5, 0);
    scanBar.visible = false;
    this.playheadGroup.add(scanBar);
    this.playhead2DParts.push({ obj: scanBar, mat: barMat, baseOpacity: 0.2 });
  }

  private initParticlePool(): void {
    for (let i = 0; i < PARTICLE_POOL_SIZE; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this.eventTextures.lgtm,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.visible = false;
      sprite.frustumCulled = false;
      this.particleGroup.add(sprite);
      this.particles.push({
        active: false,
        sprite,
        startTime: 0,
        duration: 1600,
        origin: new THREE.Vector3(),
        driftDir: new THREE.Vector3(),
        oscAxis: new THREE.Vector3(),
        oscPhase: 0,
        oscAmp: 0.85,
        baseScale: 3.4,
      });
    }
  }

  // -------------------------------------------------------------------------
  // Slice build & disposal
  // -------------------------------------------------------------------------
  setSlice(slice: DatasetSlice): void {
    this.clearSliceScene();
    this.slice = slice;
    this.featurePulseTimes.clear();
    this.recentFeatureEvent.clear();
    this.resetParticles();

    const { metas, metaById } = assignFeatureLanes(slice.features);
    this.metas = metas;
    this.metaById = metaById;

    this.buildMilestoneGates(slice);

    if (metas.length > 0) {
      this.buildBatchedTrajectories(slice, metas);
      this.buildCometHeads(metas);
    }

    if (this.followedFeatureId !== null && !this.metaById.has(this.followedFeatureId)) {
      this.followedFeatureId = null;
    }
    this.hoveredFeatureId = null;
    this.rebuildHighlightGroup("follow");
    this.rebuildHighlightGroup("hover");
    this.applyFlatBlendToStaticAndGates();
  }

  private clearSliceScene(): void {
    clearGroup(this.sliceGroup);
    this.gateEntries = [];
    this.trajectoryMat = null;
    this.cometMesh = null;
    this.cometGlowPosAttr = null;
    this.cometGlowColAttr = null;
    this.cometGlowPosArr = null;
    this.cometGlowColArr = null;
  }

  private buildMilestoneGates(slice: DatasetSlice): void {
    const { startMs, endMs, milestones } = slice;
    const visibleMilestones = milestones.filter(
      (m) => m.stableMs >= startMs - 6 * DAY_MS && m.stableMs <= endMs + 6 * DAY_MS,
    );

    let fastIdx = 0;
    let firstFastGate: { m: Milestone; z: number } | null = null;
    let sawStandardGate = false;

    for (let idx = 0; idx < visibleMilestones.length; idx++) {
      const m = visibleMilestones[idx];
      const z = this.timeToZ(m.stableMs);
      const isFast = typeof m.cadenceDays === "number" && m.cadenceDays <= 16;
      if (isFast && !firstFastGate) firstFastGate = { m, z };
      if (!isFast) sawStandardGate = true;

      const entry = this.buildSingleMilestoneGate(m, idx, z, isFast, fastIdx);
      this.gateEntries.push(entry);
      if (isFast) fastIdx++;
    }

    if (firstFastGate && sawStandardGate) {
      const calloutTex = createBadgeTexture(`2-WEEK CADENCE BEGINS · M${firstFastGate.m.mstone}`, {
        accent: COLOR_AMBER,
        width: 580,
        height: 84,
      });
      const calloutMat = new THREE.SpriteMaterial({
        map: calloutTex,
        transparent: true,
        opacity: 0.88,
        depthWrite: false,
      });
      calloutMat.userData.ownsMap = true;
      const callout = new THREE.Sprite(calloutMat);
      callout.position.set(0, -52.5, firstFastGate.z);
      callout.scale.set(31, 4.5, 1);
      this.sliceGroup.add(callout);
    }
  }

  private buildGate3DRings(
    gateRoot: THREE.Group,
    idx: number,
    isFast: boolean,
  ): {
    ringGroup: THREE.Group;
    outerMat: THREE.MeshBasicMaterial;
    outerBaseOp: number;
    loopMat: THREE.LineBasicMaterial;
    loopBaseOp: number;
    tickMat: THREE.LineBasicMaterial;
    tickBaseOp: number;
    innerMats: { mat: THREE.LineBasicMaterial; baseOp: number }[];
  } {
    const accentHex = isFast ? 0xf59e0b : 0x38bdf8;
    const ringGroup = new THREE.Group();
    gateRoot.add(ringGroup);

    const outerBaseOp = isFast ? 0.34 : 0.22;
    const outerMat = new THREE.MeshBasicMaterial({
      color: accentHex,
      transparent: true,
      opacity: outerBaseOp,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    ringGroup.add(new THREE.Mesh(new THREE.RingGeometry(GATE_OUTER_RADIUS - 0.55, GATE_OUTER_RADIUS, 96), outerMat));

    const loopBaseOp = isFast ? 0.52 : 0.3;
    const loopGeo = new THREE.BufferGeometry();
    const loopPts = buildCirclePoints(GATE_OUTER_RADIUS, 0, 96);
    loopGeo.setAttribute(ATTR_POSITION, new THREE.Float32BufferAttribute(loopPts, 3));
    const loopMat = new THREE.LineBasicMaterial({
      color: isFast ? 0xfbbf24 : 0x7dd3fc,
      transparent: true,
      opacity: loopBaseOp,
      depthWrite: false,
    });
    ringGroup.add(new THREE.Line(loopGeo, loopMat));

    const tickPts: number[] = [];
    for (let t = 0; t < 4; t++) {
      const a = (t * Math.PI) / 2;
      const c = Math.cos(a);
      const s = Math.sin(a);
      tickPts.push(
        c * GATE_OUTER_RADIUS,
        s * GATE_OUTER_RADIUS,
        0,
        c * (GATE_OUTER_RADIUS + 2.2),
        s * (GATE_OUTER_RADIUS + 2.2),
        0,
      );
    }
    const tickBaseOp = isFast ? 0.5 : 0.3;
    const tickGeo = new THREE.BufferGeometry();
    tickGeo.setAttribute(ATTR_POSITION, new THREE.Float32BufferAttribute(tickPts, 3));
    const tickMat = new THREE.LineBasicMaterial({
      color: accentHex,
      transparent: true,
      opacity: tickBaseOp,
      depthWrite: false,
    });
    ringGroup.add(new THREE.LineSegments(tickGeo, tickMat));

    const innerMats: { mat: THREE.LineBasicMaterial; baseOp: number }[] = [];
    if (idx % 2 === 0 || isFast) {
      const refs = [
        { r: STAGE_RADIUS_3D.origin_trial, col: STAGE_META.origin_trial.hex, op: 0.1 },
        { r: STAGE_RADIUS_3D.shipped, col: STAGE_META.shipped.hex, op: 0.12 },
      ];
      for (const ref of refs) {
        const rg = new THREE.BufferGeometry();
        rg.setAttribute(ATTR_POSITION, new THREE.Float32BufferAttribute(buildCirclePoints(ref.r, 0, 64), 3));
        const rm = new THREE.LineBasicMaterial({
          color: ref.col,
          transparent: true,
          opacity: ref.op,
          depthWrite: false,
        });
        ringGroup.add(new THREE.Line(rg, rm));
        innerMats.push({ mat: rm, baseOp: ref.op });
      }
    }

    return { ringGroup, outerMat, outerBaseOp, loopMat, loopBaseOp, tickMat, tickBaseOp, innerMats };
  }

  private buildSingleMilestoneGate(m: Milestone, idx: number, z: number, isFast: boolean, fastIdx: number): GateEntry {
    const gateRoot = new THREE.Group();
    gateRoot.position.set(0, 0, z);
    this.sliceGroup.add(gateRoot);

    const rings = this.buildGate3DRings(gateRoot, idx, isFast);

    const staggerHigh = isFast && fastIdx % 2 === 0;
    const flatLabelY = staggerHigh ? 64.5 : 58.2;
    const guideTopY = staggerHigh ? 61.5 : 55.2;

    const vGeo = new THREE.BufferGeometry();
    vGeo.setAttribute(ATTR_POSITION, new THREE.Float32BufferAttribute([0, -44, 0, 0, guideTopY, 0], 3));
    const vMat = new THREE.LineBasicMaterial({
      color: isFast ? 0xf59e0b : 0x475569,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    const vLine = new THREE.Line(vGeo, vMat);
    vLine.visible = false;
    gateRoot.add(vLine);

    const badgeTex = createBadgeTexture(`M${m.mstone} · ${formatShortUtcDate(m.stableMs)}`, {
      accent: isFast ? COLOR_AMBER : COLOR_SKY,
      subBadge: isFast ? "2w" : null,
      width: isFast ? 420 : 340,
      height: 84,
    });
    const badgeMat = new THREE.SpriteMaterial({ map: badgeTex, transparent: true, opacity: 0.92, depthWrite: false });
    badgeMat.userData.ownsMap = true;
    const badgeSprite = new THREE.Sprite(badgeMat);
    const scale3D: readonly [number, number, number] = isFast ? [23.5, 4.7, 1] : [19.2, 4.7, 1];
    const scale2D: readonly [number, number, number] = isFast ? [19.8, 4.0, 1] : [16.8, 4.0, 1];
    badgeSprite.position.set(0, 51.4, 0);
    badgeSprite.scale.set(scale3D[0], scale3D[1], scale3D[2]);
    gateRoot.add(badgeSprite);

    return {
      milestone: m,
      z,
      isFast,
      ...rings,
      vLine,
      vMat,
      vBaseOp: isFast ? 0.52 : 0.32,
      badgeSprite,
      badgeMat,
      flatLabelY,
      scale3D,
      scale2D,
    };
  }

  private buildBatchedTrajectories(slice: DatasetSlice, metas: readonly FeatureMeta[]): void {
    const sampleLists: number[][] = [];
    let totalSegments = 0;
    for (const meta of metas) {
      const ts = sampleFeatureTimestamps(meta.feature, slice.startMs, slice.endMs);
      sampleLists.push(ts);
      totalSegments += Math.max(0, ts.length - 1);
    }

    const totalVerts = totalSegments * 2;
    const pos3D = new Float32Array(totalVerts * 3);
    const pos2D = new Float32Array(totalVerts * 3);
    const colors = new Float32Array(totalVerts * 3);
    const featIdxAttr = new Float32Array(totalVerts);

    const colA = new THREE.Color();
    const colB = new THREE.Color();
    let vOffset = 0;

    for (let i = 0; i < metas.length; i++) {
      const meta = metas[i];
      const ts = sampleLists[i];
      if (ts.length < 2) continue;

      let prevK = evaluateFeatureKinematics(meta, ts[0], colA);
      let prevZ = this.timeToZ(ts[0]);

      for (let s = 1; s < ts.length; s++) {
        const curK = evaluateFeatureKinematics(meta, ts[s], colB);
        const curZ = this.timeToZ(ts[s]);

        this.writeVertex(pos3D, pos2D, colors, featIdxAttr, vOffset, i, meta, prevK, prevZ, colA);
        this.writeVertex(pos3D, pos2D, colors, featIdxAttr, vOffset + 1, i, meta, curK, curZ, colB);

        vOffset += 2;
        prevK = curK;
        prevZ = curZ;
        colA.copy(colB);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute(ATTR_POSITION, new THREE.BufferAttribute(pos3D, 3));
    geo.setAttribute("aPos2D", new THREE.BufferAttribute(pos2D, 3));
    geo.setAttribute("aColor", new THREE.BufferAttribute(colors, 3));
    geo.setAttribute("aFeatureIdx", new THREE.BufferAttribute(featIdxAttr, 1));

    this.trajectoryMat = createTrajectoryMaterial();
    this.trajectoryMat.uniforms.uFlatBlend.value = this.flatBlend;
    this.trajectoryMat.uniforms.uPlayheadZ.value = this.playheadZ;

    const lines = new THREE.LineSegments(geo, this.trajectoryMat);
    lines.frustumCulled = false;
    this.sliceGroup.add(lines);
  }

  private writeVertex(
    pos3D: Float32Array,
    pos2D: Float32Array,
    colors: Float32Array,
    featIdxAttr: Float32Array,
    vIdx: number,
    featureIndex: number,
    meta: FeatureMeta,
    kin: KinematicsResult,
    z: number,
    col: THREE.Color,
  ): void {
    const o = vIdx * 3;
    pos3D[o] = kin.r3D * meta.cosT;
    pos3D[o + 1] = kin.r3D * meta.sinT;
    pos3D[o + 2] = z;
    pos2D[o] = meta.flatDepthX;
    pos2D[o + 1] = kin.y2D;
    pos2D[o + 2] = z;
    colors[o] = col.r;
    colors[o + 1] = col.g;
    colors[o + 2] = col.b;
    featIdxAttr[vIdx] = featureIndex;
  }

  private buildCometHeads(metas: readonly FeatureMeta[]): void {
    const count = metas.length;
    const sphereGeo = new THREE.SphereGeometry(0.54, 12, 10);
    const sphereMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const mesh = new THREE.InstancedMesh(sphereGeo, sphereMat, count);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, -TUNNEL_LENGTH * 0.5), 280);

    const zeroMat = new THREE.Matrix4().makeScale(0, 0, 0);
    const initCol = new THREE.Color(0x64748b);
    for (let i = 0; i < count; i++) {
      mesh.setMatrixAt(i, zeroMat);
      mesh.setColorAt(i, initCol);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.cometMesh = mesh;
    this.sliceGroup.add(mesh);

    const glowPos = new Float32Array(count * 3);
    const glowCol = new Float32Array(count * 3);
    const glowGeo = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(glowPos, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    const colAttr = new THREE.BufferAttribute(glowCol, 3);
    colAttr.setUsage(THREE.DynamicDrawUsage);
    glowGeo.setAttribute(ATTR_POSITION, posAttr);
    glowGeo.setAttribute("color", colAttr);

    this.cometGlowPosArr = glowPos;
    this.cometGlowColArr = glowCol;
    this.cometGlowPosAttr = posAttr;
    this.cometGlowColAttr = colAttr;

    const glowMat = new THREE.PointsMaterial({
      map: this.glowTexture,
      size: 4.1,
      sizeAttenuation: true,
      vertexColors: true,
      transparent: true,
      opacity: 0.64,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const glowPoints = new THREE.Points(glowGeo, glowMat);
    glowPoints.frustumCulled = false;
    this.sliceGroup.add(glowPoints);
  }

  // -------------------------------------------------------------------------
  // Followed & hovered feature TubeGeometry highlight
  // -------------------------------------------------------------------------
  setFollowedFeature(featureId: number | null): void {
    if (this.followedFeatureId === featureId) return;
    this.followedFeatureId = featureId;
    this.rebuildHighlightGroup("follow");
    if (this.hoveredFeatureId === featureId) {
      this.rebuildHighlightGroup("hover");
    }
    if (this.trajectoryMat) {
      const m = featureId === null ? undefined : this.metaById.get(featureId);
      this.trajectoryMat.uniforms.uFocusIdx.value = m ? m.index : -1;
    }

    if (featureId !== null && !this.flatMode && this.slice) {
      const meta = this.metaById.get(featureId);
      if (meta) {
        const tTarget = Math.min(this.slice.endMs, Math.max(this.playheadMs, meta.feature.firstMs));
        const head = new THREE.Vector3();
        this.computeBlendedPos(meta, tTarget, head, this.scratchColor);
        const radialLen = Math.max(12, Math.hypot(head.x, head.y));
        const nx = head.x / radialLen;
        const ny = head.y / radialLen;
        this.startCameraTransition(
          new THREE.Vector3(head.x + nx * 24 + 10, head.y + ny * 18 + 10, head.z + 44),
          head,
          0.65,
        );
      }
    }
  }

  setHoveredFeature(featureId: number | null): void {
    if (this.hoveredFeatureId === featureId) return;
    this.hoveredFeatureId = featureId;
    this.rebuildHighlightGroup("hover");
    if (this.trajectoryMat) {
      const m = featureId === null ? undefined : this.metaById.get(featureId);
      this.trajectoryMat.uniforms.uHoverIdx.value = m ? m.index : -1;
    }
  }

  private rebuildHighlightGroup(kind: HighlightKind): void {
    const group = kind === "follow" ? this.followHighlightGroup : this.hoverHighlightGroup;
    clearGroup(group);

    const fid = kind === "follow" ? this.followedFeatureId : this.hoveredFeatureId;
    if (fid === null || !this.slice) return;
    if (kind === "hover" && fid === this.followedFeatureId) return;

    const meta = this.metaById.get(fid);
    if (!meta) return;

    const ts = sampleFeatureTimestamps(meta.feature, this.slice.startMs, this.slice.endMs);
    const pts: THREE.Vector3[] = [];
    const tmpCol = new THREE.Color();
    for (const t of ts) {
      const v = new THREE.Vector3();
      this.computeBlendedPos(meta, t, v, tmpCol);
      if (pts.length === 0 || pts[pts.length - 1].distanceToSquared(v) > 0.01) {
        pts.push(v);
      }
    }

    if (pts.length < 2) {
      const p0 = pts[0] ?? new THREE.Vector3(0, 0, this.timeToZ(this.slice.startMs));
      pts.push(p0.clone().add(new THREE.Vector3(0, 0, -1.5)));
    }

    const curve = new THREE.CatmullRomCurve3(pts, false, "centripetal", 0.4);
    const stageMeta = STAGE_META[meta.feature.currentStage];
    const isFollow = kind === "follow";

    const coreSegs = Math.min(96, Math.max(24, pts.length * 3));
    const coreMat = new THREE.MeshBasicMaterial({
      color: isFollow ? 0xe0f2fe : stageMeta.hex,
      transparent: true,
      opacity: isFollow ? 0.96 : 0.86,
      depthWrite: false,
    });
    group.add(new THREE.Mesh(new THREE.TubeGeometry(curve, coreSegs, isFollow ? 0.42 : 0.28, 10, false), coreMat));

    const glowSegs = Math.min(80, Math.max(20, pts.length * 2));
    const glowMat = new THREE.MeshBasicMaterial({
      color: stageMeta.hex,
      transparent: true,
      opacity: isFollow ? 0.3 : 0.22,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    group.add(new THREE.Mesh(new THREE.TubeGeometry(curve, glowSegs, isFollow ? 0.95 : 0.62, 10, false), glowMat));

    this.addHighlightStageNodes(group, meta, isFollow);
    this.lastHighlightBlend = this.flatBlend;
  }

  private addHighlightStageNodes(group: THREE.Group, meta: FeatureMeta, isFollow: boolean): void {
    if (!this.slice) return;
    const tmpCol = new THREE.Color();
    const radius = isFollow ? 1.25 : 0.9;

    for (const st of meta.feature.stages) {
      if (st.tMs < this.slice.startMs - 5 * DAY_MS || st.tMs > this.slice.endMs + 5 * DAY_MS) continue;
      const clampedT = Math.max(this.slice.startMs, Math.min(this.slice.endMs, st.tMs));
      const pos = new THREE.Vector3();
      this.computeBlendedPos(meta, clampedT, pos, tmpCol);
      const sm = STAGE_META[st.stage];

      const nodeMesh = new THREE.Mesh(
        new THREE.SphereGeometry(radius, 14, 12),
        new THREE.MeshBasicMaterial({ color: sm.hex }),
      );
      nodeMesh.position.copy(pos);
      group.add(nodeMesh);

      if (isFollow) {
        const mTag = st.milestone ? ` M${st.milestone}` : "";
        const tex = createBadgeTexture(`${sm.short}${mTag} · ${formatShortUtcDate(st.tMs)}`, {
          accent: sm.color,
          width: 356,
          height: 74,
        });
        const smat = new THREE.SpriteMaterial({ map: tex, transparent: true, opacity: 0.95, depthWrite: false });
        smat.userData.ownsMap = true;
        const sp = new THREE.Sprite(smat);
        sp.position.copy(pos).add(new THREE.Vector3(0, 3.6, 0));
        sp.scale.set(14.8, 3.1, 1);
        group.add(sp);
      }
    }
  }

  // -------------------------------------------------------------------------
  // LinkAge-style bubbling event particles
  // -------------------------------------------------------------------------
  spawnEvents(batch: readonly TimelineEvent[]): void {
    if (!batch.length || !this.slice) return;
    const now = performance.now();
    const selected = selectEventsForTick(batch, this.followedFeatureId);
    for (const ev of selected) {
      this.spawnSingleEvent(ev, now);
    }
  }

  private spawnSingleEvent(ev: TimelineEvent, now: number): void {
    const meta = this.metaById.get(ev.featureId);
    if (!meta) return;

    this.featurePulseTimes.set(ev.featureId, now);
    this.recentFeatureEvent.set(ev.featureId, ev);

    const slot = this.particles[this.particleCursor];
    this.particleCursor = (this.particleCursor + 1) % PARTICLE_POOL_SIZE;

    slot.sprite.material.map = this.eventTextures[ev.type] ?? this.eventTextures.gate_review;
    slot.sprite.material.opacity = 1;
    slot.sprite.visible = true;

    this.computeBlendedPos(meta, ev.tMs, slot.origin, this.scratchColor);
    slot.sprite.position.copy(slot.origin);

    const b = this.flatBlend;
    const invB = 1 - b;
    slot.driftDir.set(meta.cosT * 0.55 * invB, (meta.sinT * 0.55 + 0.82) * invB + b, 0).normalize();
    slot.oscAxis.set(-meta.sinT * invB, meta.cosT * 0.25 * invB, 0.7 * b + 0.25 * invB).normalize();
    slot.oscPhase = Math.random() * Math.PI * 2;
    slot.oscAmp = 0.7 + Math.random() * 0.55;

    const isFollowed = ev.featureId === this.followedFeatureId;
    slot.baseScale = getEventBaseScale(ev.type) * (isFollowed ? 1.35 : 1.0);
    slot.duration = (ev.type === "lgtm" ? 1850 : 1550) + Math.random() * 280;
    slot.startTime = now;
    slot.active = true;
  }

  private resetParticles(): void {
    for (const p of this.particles) {
      p.active = false;
      p.sprite.visible = false;
      p.sprite.material.opacity = 0;
    }
    this.activeParticleCount = 0;
  }

  private updateParticles(now: number): void {
    let activeCount = 0;
    for (const p of this.particles) {
      if (!p.active) continue;
      const progress = (now - p.startTime) / p.duration;
      if (progress >= 1) {
        p.active = false;
        p.sprite.visible = false;
        continue;
      }
      activeCount++;

      const travel = progress * 12.5;
      const wobble = Math.sin(progress * 9.5 + p.oscPhase) * p.oscAmp;
      p.sprite.position.set(
        p.origin.x + p.driftDir.x * travel + p.oscAxis.x * wobble,
        p.origin.y + p.driftDir.y * travel + p.oscAxis.y * wobble,
        p.origin.z + p.driftDir.z * travel + p.oscAxis.z * wobble,
      );

      const pop = progress < 0.14 ? smoothstep01(progress / 0.14) : 1 + (progress - 0.14) * 0.35;
      p.sprite.scale.setScalar(p.baseScale * pop);
      p.sprite.material.opacity = Math.pow(1 - progress, 1.35) * 0.95;
    }
    this.activeParticleCount = activeCount;
  }

  // -------------------------------------------------------------------------
  // Modes, Auto Tour, camera transitions, WASD pan
  // -------------------------------------------------------------------------
  setAutoTour(enabled: boolean, notify = true): void {
    if (enabled && this.flatMode) {
      this.setFlatMode(false, { keepAutoTour: true, notify: true });
    }
    if (this.autoTour !== enabled) {
      this.autoTour = enabled;
      if (notify) this.callbacks.onTourStateChange(this.autoTour);
    }
    if (enabled) {
      this.cameraTransition = null;
    }
  }

  setFlatMode(enabled: boolean, options: { keepAutoTour?: boolean; notify?: boolean } = {}): void {
    const keepAutoTour = options.keepAutoTour ?? false;
    const notify = options.notify ?? true;
    this.flatMode = enabled;
    this.targetFlatBlend = enabled ? 1 : 0;

    if (enabled) {
      if (this.autoTour) {
        this.autoTour = false;
        if (notify) this.callbacks.onTourStateChange(false);
      }
      const dist = this.get2DCameraDistance();
      const targetZ = -TUNNEL_LENGTH * 0.5 + 8;
      this.startCameraTransition(new THREE.Vector3(dist, 9, targetZ), new THREE.Vector3(0, 9, targetZ), 0.75);
    } else if (!keepAutoTour) {
      const zNow = this.playheadZ;
      this.startCameraTransition(new THREE.Vector3(48, 26, zNow + 76), new THREE.Vector3(0, 4, zNow - 44), 0.75);
    }

    if (notify) this.callbacks.onModeChange(this.flatMode);
  }

  resetView(): void {
    if (this.flatMode) {
      const dist = this.get2DCameraDistance();
      const targetZ = -TUNNEL_LENGTH * 0.5 + 8;
      this.startCameraTransition(new THREE.Vector3(dist, 9, targetZ), new THREE.Vector3(0, 9, targetZ), 0.55);
      return;
    }
    this.setAutoTour(false);
    const zNow = this.playheadZ;
    this.startCameraTransition(new THREE.Vector3(48, 26, zNow + 76), new THREE.Vector3(0, 4, zNow - 44), 0.55);
  }

  private startCameraTransition(targetPos: THREE.Vector3, targetLookAt: THREE.Vector3, durationSec: number): void {
    this.cameraTransition = {
      startTime: performance.now(),
      durationMs: durationSec * 1000,
      fromPos: this.camera.position.clone(),
      toPos: targetPos.clone(),
      fromTarget: this.controls.target.clone(),
      toTarget: targetLookAt.clone(),
    };
  }

  private applyFlatBlendToStaticAndGates(): void {
    const b = this.flatBlend;
    const inv = 1 - b;

    for (const ref of this.tunnel3DRefs) {
      ref.mat.opacity = ref.baseOpacity * inv;
      ref.obj.visible = inv > 0.015;
    }
    for (const ref of this.flat2DRefs) {
      ref.mat.opacity = ref.baseOpacity * b;
      ref.obj.visible = b > 0.015;
    }
    for (const p of this.playhead3DParts) {
      p.mat.opacity = p.baseOpacity * inv;
      p.obj.visible = inv > 0.015;
    }
    for (const p of this.playhead2DParts) {
      p.mat.opacity = p.baseOpacity * b;
      p.obj.visible = b > 0.015;
    }

    for (const g of this.gateEntries) {
      g.ringGroup.visible = inv > 0.015;
      g.vLine.visible = b > 0.015;
      g.vMat.opacity = g.vBaseOp * b;
      g.badgeSprite.position.y = 51.4 * inv + g.flatLabelY * b;
      g.badgeSprite.scale.set(g.scale3D[0] * inv + g.scale2D[0] * b, g.scale3D[1] * inv + g.scale2D[1] * b, 1);
    }
  }

  private updateWasdPan(dtSec: number): void {
    if (!this.keysPressed.size || dtSec <= 0) return;

    const camDist = Math.max(25, this.camera.position.distanceTo(this.controls.target));
    const speed = camDist * 0.9 * dtSec;

    const forward = this.scratchVecA;
    const right = this.scratchVecB;
    const delta = this.scratchVecC.set(0, 0, 0);

    this.camera.getWorldDirection(forward);
    right.crossVectors(forward, this.camera.up).normalize();
    const verticalAxis = this.flatMode ? this.worldUp : forward;

    if (this.keysPressed.has("KeyW")) delta.addScaledVector(verticalAxis, speed);
    if (this.keysPressed.has("KeyS")) delta.addScaledVector(verticalAxis, -speed);
    if (this.keysPressed.has("KeyD")) delta.addScaledVector(right, speed);
    if (this.keysPressed.has("KeyA")) delta.addScaledVector(right, -speed);

    if (delta.lengthSq() > 0) {
      this.camera.position.add(delta);
      this.controls.target.add(delta);
    }
  }

  // -------------------------------------------------------------------------
  // Per-frame tick
  // -------------------------------------------------------------------------
  tick(playheadMs: number, dtSec: number): TickStats | null {
    if (this.disposed || this.contextLost) return null;
    const now = performance.now();
    const dt = Math.min(0.1, dtSec || 0.016);

    this.playheadMs = playheadMs;
    this.playheadZ = this.timeToZ(playheadMs);

    this.updateFlatBlendAnimation(dt);

    if (this.trajectoryMat) {
      this.trajectoryMat.uniforms.uFlatBlend.value = this.flatBlend;
      this.trajectoryMat.uniforms.uPlayheadZ.value = this.playheadZ;
    }

    this.playheadGroup.position.z = this.playheadZ;
    this.updateMilestoneGateProximity();

    const stats = this.updateCometHeads(playheadMs, now);
    this.updateParticles(now);
    this.updateCamera(playheadMs, dt, now);
    this.controls.update();

    if (this.pendingPointer && !this.isPointerDragging) {
      const { x, y } = this.pendingPointer;
      this.pendingPointer = null;
      this.handleHoverAt(x, y);
    }

    this.renderer.render(this.scene, this.camera);

    return {
      totalFeatures: this.metas.length,
      activeFeatures: stats.activeCount,
      shippedCount: stats.shippedCount,
      activeBubbles: this.activeParticleCount,
    };
  }

  private updateFlatBlendAnimation(dt: number): void {
    let blendMoved = false;
    if (Math.abs(this.flatBlend - this.targetFlatBlend) > 0.0008) {
      const k = 1 - Math.exp(-dt * 6.8);
      this.flatBlend += (this.targetFlatBlend - this.flatBlend) * k;
      if (Math.abs(this.flatBlend - this.targetFlatBlend) <= 0.001) {
        this.flatBlend = this.targetFlatBlend;
      }
      blendMoved = true;
      this.applyFlatBlendToStaticAndGates();
    }

    const deltaHighlight = Math.abs(this.flatBlend - this.lastHighlightBlend);
    const shouldRebuild = (blendMoved && deltaHighlight > 0.04) || (!blendMoved && deltaHighlight > 0.0005);
    if (shouldRebuild) {
      if (this.followedFeatureId !== null) this.rebuildHighlightGroup("follow");
      if (this.hoveredFeatureId !== null) this.rebuildHighlightGroup("hover");
    }
  }

  private updateMilestoneGateProximity(): void {
    const invBlend = 1 - this.flatBlend;
    for (const g of this.gateEntries) {
      const prox = Math.max(0, 1 - Math.abs(g.z - this.playheadZ) / 18);
      const smoothProx = prox * prox;
      if (invBlend > 0.015) {
        g.outerMat.opacity = (g.outerBaseOp + smoothProx * 0.42) * invBlend;
        g.loopMat.opacity = (g.loopBaseOp + smoothProx * 0.42) * invBlend;
        g.tickMat.opacity = (g.tickBaseOp + smoothProx * 0.42) * invBlend;
        for (const im of g.innerMats) {
          im.mat.opacity = (im.baseOp + smoothProx * 0.16) * invBlend;
        }
      }
      const boost = 1 + smoothProx * 0.11;
      g.badgeSprite.scale.set(
        (g.scale3D[0] * invBlend + g.scale2D[0] * this.flatBlend) * boost,
        (g.scale3D[1] * invBlend + g.scale2D[1] * this.flatBlend) * boost,
        1,
      );
      g.badgeMat.opacity = 0.78 + smoothProx * 0.22;
    }
  }

  private updateCamera(playheadMs: number, dt: number, now: number): void {
    if (this.cameraTransition) {
      const tr = this.cameraTransition;
      const p = Math.min(1, (now - tr.startTime) / tr.durationMs);
      const e = smoothstep01(p);
      this.camera.position.lerpVectors(tr.fromPos, tr.toPos, e);
      this.controls.target.lerpVectors(tr.fromTarget, tr.toTarget, e);
      if (p >= 1) this.cameraTransition = null;
      return;
    }

    if (!this.autoTour || this.flatMode || !this.slice) {
      this.updateWasdPan(dt);
      return;
    }

    const smooth = 1 - Math.exp(-dt * 2.5);
    const followedMeta = this.followedFeatureId === null ? undefined : this.metaById.get(this.followedFeatureId);

    if (followedMeta) {
      const hp = this.scratchVecC;
      if (followedMeta.activeAtPlayhead) {
        hp.copy(followedMeta.headPos);
      } else {
        const tDebut = Math.min(this.slice.endMs, Math.max(this.slice.startMs, followedMeta.feature.firstMs));
        this.computeBlendedPos(followedMeta, tDebut, hp, this.scratchColor);
      }
      const rLen = Math.max(12, Math.hypot(hp.x, hp.y));
      this.scratchVecA.set(hp.x + (hp.x / rLen) * 24 + 8, hp.y + (hp.y / rLen) * 18 + 8, hp.z + 42);
      this.camera.position.lerp(this.scratchVecA, smooth);
      this.controls.target.lerp(hp, smooth);
      return;
    }

    const span = Math.max(1, this.slice.endMs - this.slice.startMs);
    const frac = (playheadMs - this.slice.startMs) / span;
    const angle = 0.5 + frac * Math.PI * 1.35;
    this.scratchVecA.set(Math.cos(angle) * 54, 24 + Math.sin(angle * 0.85) * 10, this.playheadZ + 76);
    this.scratchVecB.set(0, 4, this.playheadZ - 46);
    this.camera.position.lerp(this.scratchVecA, smooth);
    this.controls.target.lerp(this.scratchVecB, smooth);
  }

  private computeCometScaleAndColor(
    meta: FeatureMeta,
    stage: StageKey,
    playheadMs: number,
    now: number,
    hasFocus: boolean,
    col: THREE.Color,
  ): { scale: number; glowBoost: number } {
    const f = meta.feature;
    let scale = 0.82;
    if (stage === "shipped") {
      scale = 1.05;
      if (f.adoption) {
        const pct = getAdoptionAtTime(f, playheadMs);
        if (pct && pct > 0) scale += Math.min(0.95, Math.log10(1 + pct * 15) * 0.42);
      }
    } else if (stage === "origin_trial" || stage === "shipping") {
      scale = 0.94;
    }

    const pulseStart = this.featurePulseTimes.get(f.id);
    let pulse = 0;
    if (pulseStart !== undefined) {
      const elapsed = now - pulseStart;
      if (elapsed < 1050) {
        pulse = Math.sin((elapsed / 1050) * Math.PI);
        scale += pulse * 0.65;
      } else {
        this.featurePulseTimes.delete(f.id);
      }
    }

    const isFollowed = f.id === this.followedFeatureId;
    const isHovered = f.id === this.hoveredFeatureId;

    if (isFollowed) {
      col.lerp(WHITE_COLOR, 0.38);
      return { scale: scale * 1.65, glowBoost: 1.0 };
    }
    if (isHovered) {
      col.lerp(WHITE_COLOR, 0.28);
      return { scale: scale * 1.45, glowBoost: 0.95 };
    }
    if (hasFocus) {
      col.multiplyScalar(0.36);
      return { scale: scale * 0.62, glowBoost: 0.25 };
    }
    if (pulse > 0) {
      col.lerp(WHITE_COLOR, pulse * 0.35);
    }
    return { scale, glowBoost: 0.85 + pulse * 0.25 };
  }

  private updateCometHeads(playheadMs: number, now: number): { activeCount: number; shippedCount: number } {
    let activeCount = 0;
    let shippedCount = 0;

    const mesh = this.cometMesh;
    const glowPosArr = this.cometGlowPosArr;
    const glowColArr = this.cometGlowColArr;
    if (!mesh || !glowPosArr || !glowColArr || !this.metas.length) {
      return { activeCount, shippedCount };
    }

    const hasFocus = this.followedFeatureId !== null;
    const dummy = this.dummyObj;
    const col = this.scratchColor;

    for (let i = 0; i < this.metas.length; i++) {
      const meta = this.metas[i];
      if (playheadMs < meta.feature.firstMs) {
        meta.activeAtPlayhead = false;
        meta.currentStage = null;
        dummy.position.set(0, 0, 9999);
        dummy.scale.setScalar(0);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        glowPosArr[i * 3] = 0;
        glowPosArr[i * 3 + 1] = 0;
        glowPosArr[i * 3 + 2] = 9999;
        continue;
      }

      const kin = this.computeBlendedPos(meta, playheadMs, meta.headPos, col);
      meta.activeAtPlayhead = true;
      meta.currentStage = kin.stage;
      activeCount++;
      if (kin.stage === "shipped") shippedCount++;

      const { scale, glowBoost } = this.computeCometScaleAndColor(meta, kin.stage, playheadMs, now, hasFocus, col);
      dummy.position.copy(meta.headPos);
      dummy.scale.setScalar(scale);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, col);

      glowPosArr[i * 3] = meta.headPos.x;
      glowPosArr[i * 3 + 1] = meta.headPos.y;
      glowPosArr[i * 3 + 2] = meta.headPos.z;
      glowColArr[i * 3] = Math.min(1, col.r * glowBoost);
      glowColArr[i * 3 + 1] = Math.min(1, col.g * glowBoost);
      glowColArr[i * 3 + 2] = Math.min(1, col.b * glowBoost);
    }

    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    if (this.cometGlowPosAttr) this.cometGlowPosAttr.needsUpdate = true;
    if (this.cometGlowColAttr) this.cometGlowColAttr.needsUpdate = true;

    return { activeCount, shippedCount };
  }

  // -------------------------------------------------------------------------
  // Raycasting & DOM input handlers
  // -------------------------------------------------------------------------
  private pickFeatureAt(clientX: number, clientY: number): Feature | null {
    if (!this.cometMesh || !this.metas.length) return null;

    const relX = clientX - this.rect.left;
    const relY = clientY - this.rect.top;
    if (relX < 0 || relY < 0 || relX > this.rect.width || relY > this.rect.height) return null;

    this.pointerNDC.x = (relX / this.rect.width) * 2 - 1;
    this.pointerNDC.y = -(relY / this.rect.height) * 2 + 1;

    this.raycaster.setFromCamera(this.pointerNDC, this.camera);
    const hits = this.raycaster.intersectObject(this.cometMesh, false);
    for (const h of hits) {
      if (h.instanceId !== undefined && h.instanceId < this.metas.length) {
        const m = this.metas[h.instanceId];
        if (m.activeAtPlayhead) return m.feature;
      }
    }

    return this.findNearestScreenHead(relX, relY);
  }

  private findNearestScreenHead(relX: number, relY: number): Feature | null {
    const thresholdSq = 16 * 16;
    let bestFeature: Feature | null = null;
    let bestScore = Infinity;
    const proj = this.scratchProj;

    for (const m of this.metas) {
      if (!m.activeAtPlayhead) continue;
      proj.copy(m.headPos).project(this.camera);
      if (proj.z < -1 || proj.z > 1) continue;

      const sx = (proj.x * 0.5 + 0.5) * this.rect.width;
      const sy = (-proj.y * 0.5 + 0.5) * this.rect.height;
      const dSq = (sx - relX) ** 2 + (sy - relY) ** 2;
      if (dSq <= thresholdSq) {
        const score = dSq + (proj.z + 1) * 4;
        if (score < bestScore) {
          bestScore = score;
          bestFeature = m.feature;
        }
      }
    }
    return bestFeature;
  }

  private handleHoverAt(clientX: number, clientY: number): void {
    const feature = this.pickFeatureAt(clientX, clientY);
    if (feature) {
      this.container.classList.add(CLASS_HOVERING);
      this.setHoveredFeature(feature.id);
      this.callbacks.onHoverFeature(feature, clientX, clientY, this.recentFeatureEvent.get(feature.id) ?? null);
      return;
    }
    this.container.classList.remove(CLASS_HOVERING);
    if (this.hoveredFeatureId !== null) this.setHoveredFeature(null);
    this.callbacks.onHoverFeature(null, clientX, clientY, null);
  }

  private interruptAutoTour(): void {
    this.cameraTransition = null;
    if (this.autoTour) {
      this.autoTour = false;
      this.callbacks.onTourStateChange(false);
    }
  }

  private handlePointerDown(ev: PointerEvent): void {
    if (ev.button !== 0) return;
    this.pointerDownPos = { x: ev.clientX, y: ev.clientY };
    this.isPointerDragging = false;
    this.container.classList.add(CLASS_DRAGGING);
    this.interruptAutoTour();
  }

  private handlePointerMove(ev: PointerEvent): void {
    if (this.pointerDownPos) {
      const dist = Math.hypot(ev.clientX - this.pointerDownPos.x, ev.clientY - this.pointerDownPos.y);
      if (dist > 5) {
        this.isPointerDragging = true;
        this.callbacks.onHoverFeature(null, ev.clientX, ev.clientY, null);
      }
    }
    if (!this.isPointerDragging) {
      this.pendingPointer = { x: ev.clientX, y: ev.clientY };
    }
  }

  private handlePointerUp(ev: PointerEvent): void {
    this.container.classList.remove(CLASS_DRAGGING);
    if (this.pointerDownPos) {
      const dist = Math.hypot(ev.clientX - this.pointerDownPos.x, ev.clientY - this.pointerDownPos.y);
      this.pointerDownPos = null;
      if (dist <= 6 && ev.button === 0) {
        const hit = this.pickFeatureAt(ev.clientX, ev.clientY);
        if (hit) this.callbacks.onClickFeature(hit);
      }
    }
    this.isPointerDragging = false;
  }

  private handlePointerLeave(): void {
    this.pendingPointer = null;
    this.container.classList.remove(CLASS_HOVERING, CLASS_DRAGGING);
    this.setHoveredFeature(null);
    this.callbacks.onHoverFeature(null, 0, 0, null);
  }

  private handleKeyDown(ev: KeyboardEvent): void {
    const tag = document.activeElement?.tagName ?? "";
    if (FORM_TAGS.has(tag)) return;
    if (WASD_KEYS.has(ev.code)) {
      this.keysPressed.add(ev.code);
      this.interruptAutoTour();
    }
  }

  private handleResize(): void {
    if (this.disposed) return;
    const r = this.container.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width));
    const h = Math.max(1, Math.round(r.height));
    this.rect = { left: r.left, top: r.top, width: w, height: h };
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  private bindEvents(): void {
    const canvas = this.renderer.domElement;
    this.controls.addEventListener("start", this.onControlsStart);
    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerleave", this.onPointerLeave);
    canvas.addEventListener("wheel", this.onWheel, { passive: true });
    canvas.addEventListener("webglcontextlost", this.onContextLostEvent, false);
    canvas.addEventListener("webglcontextrestored", this.onContextRestoredEvent, false);
    window.addEventListener("pointerup", this.onPointerUp);
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.onBlur);

    if (typeof ResizeObserver === "function") {
      this.resizeObserver = new ResizeObserver(this.updateSize);
      this.resizeObserver.observe(this.container);
    } else {
      window.addEventListener("resize", this.updateSize);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.clearSliceScene();
    disposeObject3D(this.staticArchGroup);
    disposeObject3D(this.playheadGroup);
    disposeObject3D(this.followHighlightGroup);
    disposeObject3D(this.hoverHighlightGroup);
    disposeObject3D(this.particleGroup);
    this.glowTexture.dispose();
    new Set(Object.values(this.eventTextures)).forEach((t) => t.dispose());

    if (this.resizeObserver) this.resizeObserver.disconnect();
    else window.removeEventListener("resize", this.updateSize);

    this.controls.removeEventListener("start", this.onControlsStart);
    this.controls.dispose();

    const canvas = this.renderer.domElement;
    canvas.removeEventListener("pointerdown", this.onPointerDown);
    canvas.removeEventListener("pointermove", this.onPointerMove);
    canvas.removeEventListener("pointerleave", this.onPointerLeave);
    canvas.removeEventListener("wheel", this.onWheel);
    canvas.removeEventListener("webglcontextlost", this.onContextLostEvent);
    canvas.removeEventListener("webglcontextrestored", this.onContextRestoredEvent);
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.onBlur);
    this.renderer.dispose();
  }
}

// ---------------------------------------------------------------------------
// HUD & control builders
// ---------------------------------------------------------------------------
function formatCadenceReadout(m: Milestone): { text: string; isFast: boolean } {
  const days = typeof m.cadenceDays === "number" ? m.cadenceDays : 28;
  const isFast = days <= 16;
  let label = `${days}d cadence`;
  if (isFast) label = "2-week cadence";
  else if (days >= 26 && days <= 30) label = "4-week cadence";
  return { text: `M${m.mstone} · ${label}`, isFast };
}

interface ProtoCControlButtons {
  container: HTMLDivElement;
  autoTourBtn: HTMLButtonElement;
  flatBtn: HTMLButtonElement;
  resetBtn: HTMLButtonElement;
}

function createProtoCControls(): ProtoCControlButtons {
  const autoTourBtn = el(
    "button",
    {
      type: "button",
      className: `ct-btn ${CLASS_ACTIVE}`,
      id: "ct-autotour-btn",
      "aria-pressed": "true",
      title: "Auto Tour: fly smoothly alongside the advancing playhead",
    },
    ["Auto Tour"],
  );
  const flatBtn = el(
    "button",
    {
      type: "button",
      className: "ct-btn",
      id: "ct-flat-btn",
      "aria-pressed": "false",
      title: "2D Flat Sankey: switch between 3D Milestone Tunnel and flat 2D Sankey elevation",
    },
    ["2D Sankey"],
  );
  const resetBtn = el(
    "button",
    {
      type: "button",
      className: "ct-btn",
      id: "ct-reset-btn",
      title: "Reset camera view",
    },
    ["Reset"],
  );
  const container = el("div", { className: "ct-proto-c-controls", role: "group", "aria-label": "3D camera controls" }, [
    autoTourBtn,
    flatBtn,
    resetBtn,
  ]);
  return { container, autoTourBtn, flatBtn, resetBtn };
}

function resolveModeLabel(viz: MilestoneTunnelVisualizer): string {
  if (viz.flatMode) return "2D Flat Sankey";
  if (viz.autoTour) return "3D Tunnel · Auto Tour";
  return "3D Tunnel · Free Orbit";
}

function syncButtonState(
  viz: MilestoneTunnelVisualizer | null,
  controls: ProtoCControlButtons,
  hudModeEl: HTMLElement | null,
): void {
  if (!viz) return;
  controls.autoTourBtn.classList.toggle(CLASS_ACTIVE, viz.autoTour);
  controls.autoTourBtn.setAttribute("aria-pressed", String(viz.autoTour));
  controls.flatBtn.classList.toggle(CLASS_ACTIVE, viz.flatMode);
  controls.flatBtn.setAttribute("aria-pressed", String(viz.flatMode));
  if (hudModeEl) hudModeEl.textContent = resolveModeLabel(viz);
}

function createFallbackController(loadingEl: HTMLElement | null) {
  const fallbackEl = document.getElementById("ct-fallback");
  const fallbackTitleEl = document.getElementById("ct-fallback-title");
  const fallbackMsgEl = document.getElementById("ct-fallback-msg");

  return {
    show(title: string, message: string): void {
      if (fallbackTitleEl) fallbackTitleEl.textContent = title;
      if (fallbackMsgEl) fallbackMsgEl.textContent = message;
      fallbackEl?.classList.remove(CLASS_HIDDEN);
      loadingEl?.classList.add(CLASS_HIDDEN);
    },
    hide(): void {
      fallbackEl?.classList.add(CLASS_HIDDEN);
    },
  };
}

function createHudTickHandler(
  viz: MilestoneTunnelVisualizer,
  getMilestones: () => readonly Milestone[],
  setInlineStats: (text: string) => void,
  hudCadenceEl: HTMLElement | null,
): (playheadMs: number, dtSec: number) => void {
  let lastStatsText = "";
  let lastCadenceKey = "";
  let lastHudUpdate = 0;

  return (playheadMs: number, dtSec: number): void => {
    const stats = viz.tick(playheadMs, dtSec);
    const now = performance.now();
    if (!stats || now - lastHudUpdate <= 140) return;
    lastHudUpdate = now;

    const txt = [
      `${stats.totalFeatures} features`,
      `${stats.shippedCount} shipped`,
      `${stats.activeBubbles} active bubbles`,
    ].join(" · ");
    if (txt !== lastStatsText) {
      lastStatsText = txt;
      setInlineStats(txt);
    }

    const m = getMilestoneAtTime(getMilestones(), playheadMs);
    if (m && hudCadenceEl) {
      const readout = formatCadenceReadout(m);
      if (readout.text !== lastCadenceKey) {
        lastCadenceKey = readout.text;
        hudCadenceEl.textContent = readout.text;
        hudCadenceEl.classList.toggle("fast-cadence", readout.isFast);
      }
    }
  };
}

function bindProtoCButtons(viz: MilestoneTunnelVisualizer, controls: ProtoCControlButtons, sync: () => void): void {
  controls.autoTourBtn.addEventListener("click", () => {
    viz.setAutoTour(!viz.autoTour);
    sync();
  });
  controls.flatBtn.addEventListener("click", () => {
    viz.setFlatMode(!viz.flatMode);
    sync();
  });
  controls.resetBtn.addEventListener("click", () => {
    viz.resetView();
    sync();
  });
}

function formatErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ---------------------------------------------------------------------------
// Application bootstrap
// ---------------------------------------------------------------------------
async function bootProtoC(): Promise<void> {
  const canvasHostEl = document.getElementById("ct-canvas-host");
  if (!canvasHostEl) return;

  const loadingEl = document.getElementById("ct-loading");
  const loadingTextEl = document.getElementById("ct-loading-text");
  const emptyNoticeEl = document.getElementById("ct-empty-notice");
  const hudModeEl = document.getElementById("ct-hud-mode");
  const hudCadenceEl = document.getElementById("ct-hud-cadence");
  const fallback = createFallbackController(loadingEl);

  let data: TimelineDataset;
  try {
    if (loadingTextEl) loadingTextEl.textContent = "Loading 2026 Chromium timeline dataset…";
    data = await loadTimelineData();
  } catch (err: unknown) {
    fallback.show(
      "Dataset failed to load",
      `Could not fetch /data/chromium-timeline.json (${formatErrorMessage(err)}).`,
    );
    return;
  }

  const state = readUrlState(data.defaultRange.start || "2026-01-01", data.defaultRange.end || "2026-12-28");
  writeUrlState(state);

  const controls = createProtoCControls();
  let viz: MilestoneTunnelVisualizer | null = null;
  let playback: PlaybackEngine | null = null;
  let currentSlice = sliceDataset(data, parseMs(state.start), parseMs(state.end), { category: state.category });

  const sync = (): void => syncButtonState(viz, controls, hudModeEl);

  const selectFeature = (feature: Feature, follow = true): void => {
    state.featureId = follow ? feature.id : null;
    writeUrlState(state);
    shell.openInspector(feature, follow);
    document.body.classList.toggle("has-follow", follow);
    viz?.setFollowedFeature(state.featureId);
  };

  const clearFollow = (): void => {
    state.featureId = null;
    writeUrlState(state);
    document.body.classList.remove("has-follow");
    viz?.setFollowedFeature(null);
  };

  const applySlice = (resetToStart: boolean): void => {
    currentSlice = sliceDataset(data, parseMs(state.start), parseMs(state.end), { category: state.category });
    emptyNoticeEl?.classList.toggle(CLASS_HIDDEN, currentSlice.features.length > 0);
    shell.setFeaturesForSearch(currentSlice.features);
    viz?.setSlice(currentSlice);
    playback?.updateSlice({
      startMs: currentSlice.startMs,
      endMs: currentSlice.endMs,
      milestones: currentSlice.milestones,
      allEvents: currentSlice.allEvents,
      resetToStart,
    });
  };

  const shell = createSharedShell({
    protoId: "c",
    data,
    initialState: state,
    extraControls: [controls.container],
    onRangeChange(start, end) {
      state.start = start;
      state.end = end;
      writeUrlState(state);
      applySlice(true);
    },
    onFilterChange({ category }) {
      if (category === undefined) return;
      state.category = category;
      writeUrlState(state);
      applySlice(false);
    },
    onSelectFeature: selectFeature,
    onClearFollow: clearFollow,
  });

  try {
    viz = new MilestoneTunnelVisualizer(canvasHostEl, {
      onHoverFeature(feature, clientX, clientY, recentEv) {
        if (feature) shell.showTooltip(feature, clientX, clientY, recentEv);
        else shell.hideTooltip();
      },
      onClickFeature(feature) {
        selectFeature(feature, true);
      },
      onTourStateChange: sync,
      onModeChange: sync,
      onContextLost() {
        fallback.show(
          "WebGL context paused",
          "The browser temporarily suspended the 3D WebGL context. Waiting for automatic restoration…",
        );
      },
      onContextRestored: fallback.hide,
    });
  } catch (err: unknown) {
    const msg = formatErrorMessage(err);
    fallback.show(
      "WebGL initialization failed",
      `Your browser could not create a 3D WebGL context (${msg}). Try switching to Prototype B or D.`,
    );
    return;
  }

  bindProtoCButtons(viz, controls, sync);

  window.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && state.featureId !== null) {
      shell.openInspector(null, false);
      clearFollow();
    }
  });

  applySlice(true);

  if (state.featureId !== null) {
    const initialFeat = data.featureById.get(state.featureId);
    if (initialFeat) selectFeature(initialFeat, true);
    else clearFollow();
  }

  sync();
  loadingEl?.classList.add(CLASS_HIDDEN);

  const activeViz = viz;
  playback = new PlaybackEngine({
    startMs: currentSlice.startMs,
    endMs: currentSlice.endMs,
    milestones: currentSlice.milestones,
    allEvents: currentSlice.allEvents,
    durationSec: 38,
    onEvents(batch) {
      activeViz.spawnEvents(batch);
    },
    onTick: createHudTickHandler(activeViz, () => currentSlice.milestones, shell.setInlineStats, hudCadenceEl),
  });

  window.addEventListener("beforeunload", () => {
    activeViz.dispose();
  });
}

export function initProtoC(): void {
  void bootProtoC();
}
