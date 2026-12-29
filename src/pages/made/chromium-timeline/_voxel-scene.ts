/**
 * Three.js 16-bit SNES Overworld + Winding Circuit Scene Engine.
 *  - Mobile-safe WebGL2 setup (no MSAA on coarse/mobile, 1.5x mobile DPR cap, zero unused lights/probes)
 *  - Shared CPU->GPU dynamic feature buffer (Cars + Shadows + instant picking + Spotlight Car)
 *  - Batched 1-draw-call Milestone plates & 1-draw-call dynamic count badge atlas
 *  - Zero-flash ResizeObserver guard, shared-texture disposal safety, proper WebGL context loss/restore,
 *    cached async Mode 7 ground texture, and full `prefers-reduced-motion` support
 */

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { STAGE_LINES, formatShortMon3, parseMs } from "./_data";
import {
  CASTLE_FINISH_U,
  MODE7_ORIGIN_X,
  MODE7_ORIGIN_Z,
  MODE7_PLANE_D,
  MODE7_PLANE_W,
  buildOverworldProps,
  createMode7GroundTextureAsync,
  disposeCachedGroundTextures,
} from "./_overworld-map";
import {
  createEventAtlasTexture,
  createFeatureAtlasTexture,
  createOverworldPropsAtlasTexture,
  createPixelCloudRingTexture,
  createSailboatTexture,
  createSnesSkyTexture,
  createSpotlightCursorTexture,
  loadOfficialDinoTexture,
} from "./_snes-assets";
import {
  BRICK_LAYER_STEP,
  BRICK_STAGGER_DAYS,
  DINO_LAG_DAYS,
  DINO_RAIL_OFFSET,
  FEATURE_DYN_STRIDE,
  SHIP_SURGE_DAYS,
  STAGE_Z,
  buildSpotlightWaypoints,
  courseFrame,
  coursePoint,
  dayToU,
  dinoTrackPoint,
  isExpressStartStation,
  type MilestoneStation,
  type PackedFeatureLayout,
  type TransitWorldLayout,
} from "./_transit-layout";
import {
  applyBrickThemeUniforms,
  buildStageColorUniforms,
  createFeaturePool,
  createGpuActiveTrailsMesh,
  createGpuBatchedPlatesMesh,
  createGpuDinoBillboardMesh,
  createGpuFeatureSpritesMesh,
  createGpuFeatureStacksMesh,
  createGpuOverworldPropsMesh,
  createGpuPopupsMesh,
  createGpuShadowsMesh,
  createGpuShockwavesMesh,
  createGpuSpotlightCarMesh,
  createGpuSpotlightPopupsMesh,
  createGpuSpotlightRibbon,
  createGpuWeatherMesh,
  createMode7WaterMaterial,
  type BatchedPlateItem,
  type GpuActiveTrailsHandle,
  type GpuBatchedPlatesHandle,
  type GpuDinoBillboardHandle,
  type GpuFeaturePoolHandle,
  type GpuFeatureStacksHandle,
  type GpuFeaturesHandle,
  type GpuOverworldPropsHandle,
  type GpuPopupsHandle,
  type GpuShadowsHandle,
  type GpuShockwavesHandle,
  type GpuSpotlightCarHandle,
  type GpuSpotlightRibbonHandle,
  type GpuWeatherHandle,
  type Mode7FloorHandle,
} from "./_voxel-shaders";
import type { Feature } from "./_types";

const PICK_PLANE = new THREE.Plane(new THREE.Vector3(0, 1, 0), -1.0);
const PLATE_SLOT_W = 112;
const PLATE_SLOT_H = 52;
const BADGE_SLOT_W = 64;
const BADGE_SLOT_H = 38;
const ATLAS_COLS = 4;

interface ThemePalette {
  bg: number;
  skyTop: number;
  ink: string;
  inkHex: number;
  muted: string;
  cardBg: string;
  cardInner: string;
  cardShadow: string;
  expressAccent: string;
  countBorder: string;
}

const DAY_THEME: ThemePalette = {
  bg: 0x2a66ad,
  skyTop: 0x6baee2,
  ink: "#2a2118",
  inkHex: 0x5c4b37,
  muted: "#6b5a45",
  cardBg: "#f6eedc",
  cardInner: "#d4c39e",
  cardShadow: "#1e1610",
  expressAccent: "#b21818",
  countBorder: "#146330",
};

const NIGHT_THEME: ThemePalette = {
  bg: 0x0f1f38,
  skyTop: 0x0b101d,
  ink: "#f3eedc",
  inkHex: 0x7e96c4,
  muted: "#9db0d4",
  cardBg: "#151c30",
  cardInner: "#37466b",
  cardShadow: "#060912",
  expressAccent: "#f87171",
  countBorder: "#4ade80",
};

function computeCameraFov(aspect: number): number {
  return aspect < 0.85 ? 44 : 30;
}

export function computeIdealCamera(
  flat: boolean,
  aspect: number,
  drawerOpen = false,
): { pos: [number, number, number]; target: [number, number, number] } {
  const halfFovRad = THREE.MathUtils.degToRad(computeCameraFov(aspect) * 0.5);
  const tanHalfY = Math.tan(halfFovRad);
  const tanHalfX = tanHalfY * Math.max(0.42, aspect);
  const isPortrait = aspect < 0.85;
  const dist = Math.max((isPortrait ? 130 : 132) / tanHalfX, (flat ? 66 : 58) / tanHalfY, isPortrait ? 320 : 264);
  const targetX = drawerOpen && !isPortrait ? 22 : -3;
  const target: [number, number, number] = [targetX, 0, isPortrait ? 6 : 2];
  // Always keep pos.z south of target.z (+6.0) so top-down 2D stays North-up on both portrait & landscape!
  if (flat) return { pos: [targetX, dist * 1.02, target[2] + 6.0], target };
  return { pos: [targetX, dist * (isPortrait ? 0.68 : 0.56), target[2] + dist * (isPortrait ? 0.72 : 0.8)], target };
}

interface ActionShotSweep {
  tier: "close" | "medium" | "wide";
  az0: number;
  az1: number;
  dist0: number;
  dist1: number;
  h0: number;
  h1: number;
  lookAlong: number;
  lookSide: number;
}

/** Six calm, sweeping cylindrical-orbit broadcast shots with varied zoom tiers (az in [32°, 192°]). */
const ACTION_SHOTS: readonly ActionShotSweep[] = [
  // 0: Medium-to-close hero jib glide (pushes in closer on individual cars)
  { tier: "close", az0: 50, az1: 82, dist0: 84, dist1: 56, h0: 44, h1: 27, lookAlong: 0, lookSide: 0 },
  // 1: Tight rear-quarter chase opening gently down the straight
  { tier: "close", az0: 132, az1: 158, dist0: 58, dist1: 72, h0: 28, h1: 36, lookAlong: 2, lookSide: 0 },
  // 2: Trackside zoom-out reveal showing approaching milestone towers
  { tier: "medium", az0: 106, az1: 78, dist0: 58, dist1: 96, h0: 28, h1: 52, lookAlong: 2, lookSide: 0 },
  // 3: High panoramic seasonal sweeper easing back toward the pack
  { tier: "wide", az0: 128, az1: 96, dist0: 112, dist1: 92, h0: 64, h1: 50, lookAlong: 2, lookSide: 0 },
  // 4: Oncoming three-quarter pulling back from tight to medium
  { tier: "medium", az0: 42, az1: 70, dist0: 60, dist1: 84, h0: 29, h1: 44, lookAlong: -2, lookSide: 0 },
  // 5: Elevated rear-shoulder push-in from wide into the shipping lanes
  { tier: "wide", az0: 176, az1: 144, dist0: 104, dist1: 60, h0: 56, h1: 30, lookAlong: 2, lookSide: 1 },
];

export function computeActionCamPortraitScale(aspect: number): { dist: number; height: number } {
  // Portrait uses a wider 44° vertical FOV vs desktop 30°; keep distance compact so cars stay large & readable!
  if (aspect < 0.85) return { dist: 0.92, height: 0.86 };
  return { dist: 1.0, height: 1.0 };
}

interface ActionCamDirector {
  shotIdx: number;
  shotElapsed: number;
  shotDuration: number;
  reverse: boolean;
  distScale: number;
  heightScale: number;
  azJitter: number;
  bobPhase: number;
  curAz: number;
  curDist: number;
  curHeight: number;
  curLookAlong: number;
  curLookSide: number;
  smoothAnchorX: number;
  smoothAnchorZ: number;
  initialized: boolean;
}

function sampleActionShot(
  director: ActionCamDirector,
  elapsedSec: number,
): {
  az: number;
  dist: number;
  height: number;
  lookAlong: number;
  lookSide: number;
} {
  const shot = ACTION_SHOTS[director.shotIdx];
  const rawT = Math.max(0, Math.min(1, director.shotElapsed / Math.max(0.5, director.shotDuration)));
  const ease = rawT * rawT * (3 - 2 * rawT);
  const t = director.reverse ? 1 - ease : ease;
  const azBase =
    shot.az0 + (shot.az1 - shot.az0) * t + director.azJitter + Math.cos(elapsedSec * 0.35 + director.bobPhase) * 1.6;
  return {
    az: Math.max(32, Math.min(192, azBase)),
    dist: (shot.dist0 + (shot.dist1 - shot.dist0) * t) * director.distScale,
    height:
      (shot.h0 + (shot.h1 - shot.h0) * t) * director.heightScale +
      Math.sin(elapsedSec * 0.45 + director.bobPhase) * 1.2,
    lookAlong: shot.lookAlong,
    lookSide: shot.lookSide,
  };
}

function createActionDirector(opening = true): ActionCamDirector {
  const openingPool = [0, 2, 4, 5];
  const shotIdx = opening
    ? openingPool[Math.floor(Math.random() * openingPool.length)]
    : Math.floor(Math.random() * ACTION_SHOTS.length);
  const shot = ACTION_SHOTS[shotIdx];
  return {
    shotIdx,
    shotElapsed: 0,
    shotDuration: 7.4 + Math.random() * 3.0,
    reverse: !opening && Math.random() < 0.45,
    distScale: 0.92 + Math.random() * 0.16,
    heightScale: 0.91 + Math.random() * 0.16,
    azJitter: (Math.random() - 0.5) * 8,
    bobPhase: Math.random() * Math.PI * 2,
    curAz: shot.az0,
    curDist: shot.dist0,
    curHeight: shot.h0,
    curLookAlong: shot.lookAlong,
    curLookSide: shot.lookSide,
    smoothAnchorX: 0,
    smoothAnchorZ: 0,
    initialized: false,
  };
}

function pickNextActionShot(director: ActionCamDirector): void {
  const curTier = ACTION_SHOTS[director.shotIdx].tier;
  const variedNearby: number[] = [];
  const nearby: number[] = [];
  const fallback: number[] = [];
  for (let i = 0; i < ACTION_SHOTS.length; i++) {
    if (i === director.shotIdx) continue;
    if ((director.shotIdx === 1 && i === 5) || (director.shotIdx === 5 && i === 1)) continue;
    if ((director.shotIdx === 0 && i === 4) || (director.shotIdx === 4 && i === 0)) continue;
    fallback.push(i);
    const midAz = (ACTION_SHOTS[i].az0 + ACTION_SHOTS[i].az1) * 0.5;
    if (Math.abs(midAz - director.curAz) <= 95) {
      nearby.push(i);
      if (ACTION_SHOTS[i].tier !== curTier) variedNearby.push(i);
    }
  }
  let pool = fallback;
  if (variedNearby.length > 0) pool = variedNearby;
  else if (nearby.length > 0) pool = nearby;
  director.shotIdx = pool[Math.floor(Math.random() * pool.length)];
  director.shotElapsed = 0;
  director.shotDuration = 7.2 + Math.random() * 3.2;
  director.reverse = Math.random() < 0.45;
  director.distScale = 0.91 + Math.random() * 0.18;
  director.heightScale = 0.9 + Math.random() * 0.18;
  director.azJitter = (Math.random() - 0.5) * 10;
  director.bobPhase = Math.random() * Math.PI * 2;
}

function drawPlateRect(
  ctx: CanvasRenderingContext2D,
  ox: number,
  oy: number,
  w: number,
  h: number,
  text: string,
  subtext: string | null,
  borderColor: string,
  innerColor: string,
  textColor: string,
  subColor: string,
  bgColor: string,
  shadowColor: string,
): void {
  ctx.clearRect(ox, oy, w, h);
  const cw = w - 3;
  const ch = h - 3;

  ctx.fillStyle = shadowColor;
  ctx.fillRect(ox + 3, oy + 3, cw - 1, ch - 1);

  ctx.fillStyle = bgColor;
  ctx.fillRect(ox + 2, oy, cw - 4, ch);
  ctx.fillRect(ox, oy + 2, cw, ch - 4);

  ctx.fillStyle = borderColor;
  ctx.fillRect(ox + 2, oy, cw - 4, 2);
  ctx.fillRect(ox + 2, oy + ch - 2, cw - 4, 2);
  ctx.fillRect(ox, oy + 2, 2, ch - 4);
  ctx.fillRect(ox + cw - 2, oy + 2, 2, ch - 4);

  ctx.fillStyle = innerColor;
  ctx.fillRect(ox + 3, oy + 2, cw - 6, 1);
  ctx.fillRect(ox + 3, oy + ch - 3, cw - 6, 1);
  ctx.fillRect(ox + 2, oy + 3, 1, ch - 6);
  ctx.fillRect(ox + cw - 3, oy + 3, 1, ch - 6);

  ctx.fillStyle = textColor;
  ctx.font = '700 22px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace';
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, ox + cw * 0.5, oy + (subtext ? 19 : ch * 0.5 + 1));
  if (subtext) {
    ctx.fillStyle = subColor;
    ctx.font = '700 13px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace';
    ctx.fillText(subtext, ox + cw * 0.5, oy + 38);
  }
}

function makeSinglePlateSprite(text: string, borderColor: string, pal: ThemePalette): THREE.Sprite {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  let w = 80;
  if (ctx) {
    ctx.font = '700 22px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace';
    w = Math.max(54, Math.ceil(ctx.measureText(text).width) + 28);
  }
  canvas.width = w;
  canvas.height = 38;
  if (ctx) {
    ctx.imageSmoothingEnabled = false;
    drawPlateRect(
      ctx,
      0,
      0,
      w,
      38,
      text,
      null,
      borderColor,
      pal.cardInner,
      pal.ink,
      pal.muted,
      pal.cardBg,
      pal.cardShadow,
    );
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(w * 0.06, 38 * 0.06, 1);
  sprite.renderOrder = 20;
  return sprite;
}

function makeWaypointGem(
  sharedGeom: THREE.BufferGeometry,
  colorHex: number,
  borderHex: number,
  radius: number,
): THREE.Group {
  const g = new THREE.Group();
  const layers: readonly [number, number, number, number][] = [
    [radius, borderHex, 0, 8],
    [radius * 0.68, colorHex, 0.04, 9],
    [radius * 0.28, 0xffffff, 0.08, 9],
  ];
  for (const [r, col, y, order] of layers) {
    const m = new THREE.Mesh(sharedGeom, new THREE.MeshBasicMaterial({ color: col, side: THREE.FrontSide }));
    m.userData.sharedGeom = true;
    m.scale.set(r, 1, r);
    m.position.y = y;
    m.renderOrder = order;
    g.add(m);
  }
  return g;
}

/** Disposes geometries, materials, and non-shared textures inside a group. */
function disposeGroup(group: THREE.Group): void {
  group.traverse((obj) => {
    if (obj instanceof THREE.Mesh || obj instanceof THREE.Line || obj instanceof THREE.LineSegments) {
      if (!obj.userData.sharedGeom) obj.geometry.dispose();
      const mat = obj.material;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat.dispose();
    } else if (obj instanceof THREE.Sprite) {
      if (!obj.userData.sharedMap) obj.material.map?.dispose();
      obj.material.dispose();
    }
  });
  group.clear();
}

function formatStopTag(
  stage: keyof typeof STAGE_LINES,
  date: string,
  milestone: number | null,
  isFirst: boolean,
  startedBefore: boolean,
): string {
  const shortDate = formatShortMon3(parseMs(date));
  if (isFirst) return startedBefore ? `← START ${shortDate}` : `START ${shortDate}`;
  if (stage === "shipped") return milestone ? `M${milestone} · ${shortDate}` : `SHIPPED ${shortDate}`;
  return `${STAGE_LINES[stage].short.toUpperCase()} · ${shortDate}`;
}

export interface ManualDinoPose {
  y: number;
  ducking: boolean;
  bonked: boolean;
  squashX: number;
  squashY: number;
}

export interface PickResult {
  dino: boolean;
  station: MilestoneStation | null;
  feature: Feature | null;
}

export class WebGLUnavailableError extends Error {
  constructor() {
    super("WebGL is unavailable in this browser.");
    this.name = "WebGLUnavailableError";
  }
}

interface DynamicBadgeSlot {
  station: MilestoneStation;
  index: number;
  ox: number;
  oy: number;
  lastCount: number;
}

interface ResolvedDinoPose {
  y: number;
  frame: number;
  squashX: number;
  squashY: number;
}

function resolveDinoPose(
  dinoX: number,
  dinoZ: number,
  elapsedSec: number,
  playing: boolean,
  stations: readonly MilestoneStation[],
  manualDino: ManualDinoPose | null | undefined,
): ResolvedDinoPose {
  if (manualDino) {
    let frame: number;
    if (manualDino.bonked) frame = 3;
    else if (manualDino.y > 0.25) frame = 0;
    else if (manualDino.ducking) frame = Math.floor(elapsedSec * 12) % 2 === 0 ? 4 : 5;
    else frame = Math.floor(elapsedSec * 12) % 2 === 0 ? 1 : 2;
    return { y: manualDino.y, frame, squashX: manualDino.squashX, squashY: manualDino.squashY };
  }

  let y = 0;
  for (const st of stations) {
    if (st.shippedFeatures.length === 0) continue;
    const dist = Math.hypot(dinoX - st.x, dinoZ - st.z);
    if (dist < 6.4) {
      const t = (6.4 - dist) / 6.4;
      y = Math.max(y, Math.sin(t * Math.PI * 0.5) * Math.min(8.0, st.pileHeight + 1.8));
    }
  }
  let frame = 0;
  if (y <= 0.25 && playing) {
    frame = Math.floor(elapsedSec * 10) % 2 === 0 ? 1 : 2;
  }
  return { y, frame, squashX: 1, squashY: 1 };
}

export class VoxelTransitScene {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  readonly isMobile: boolean;

  private readonly mode7Group = new THREE.Group();
  private readonly horizonGroup = new THREE.Group();
  private readonly sceneryGroup = new THREE.Group();
  private readonly labelGroup = new THREE.Group();
  private readonly spotlightGroup = new THREE.Group();
  private readonly waypointGemGeom: THREE.CircleGeometry;
  private readonly playheadBeam: THREE.Mesh;

  private featureAtlas: THREE.CanvasTexture;
  private eventAtlas: THREE.CanvasTexture;
  private propsAtlas: THREE.CanvasTexture;
  private readonly cursorTex: THREE.CanvasTexture;
  private readonly dinoAtlas: THREE.Texture;
  private skyTex: THREE.CanvasTexture;
  private cloudRingTex: THREE.CanvasTexture;
  private sailboatTex: THREE.CanvasTexture;
  private mode7Tex: THREE.DataTexture | null = null;
  private floorHandle: Mode7FloorHandle | null = null;
  private lastFloorKey = "";

  private featurePool: GpuFeaturePoolHandle | null = null;
  private trailsHandle: GpuActiveTrailsHandle | null = null;
  private featuresHandle: GpuFeaturesHandle | null = null;
  private shadowsHandle: GpuShadowsHandle | null = null;
  private stacksHandle: GpuFeatureStacksHandle | null = null;
  private popupsHandle: GpuPopupsHandle | null = null;
  private spotlightPopupsHandle: GpuPopupsHandle | null = null;
  private propsHandle: GpuOverworldPropsHandle | null = null;
  private weatherHandle: GpuWeatherHandle;
  private shockwavesHandle: GpuShockwavesHandle | null = null;
  private plateBatchHandle: GpuBatchedPlatesHandle | null = null;
  private badgeBatchHandle: GpuBatchedPlatesHandle | null = null;
  private badgeCanvas: HTMLCanvasElement | null = null;
  private badgeCtx: CanvasRenderingContext2D | null = null;
  private badgeSlots: DynamicBadgeSlot[] = [];

  private spotlightRibbon: GpuSpotlightRibbonHandle | null = null;
  private spotlightCar: GpuSpotlightCarHandle | null = null;
  private spotlightCursor: THREE.Sprite | null = null;
  private readonly dinoHandle: GpuDinoBillboardHandle;

  private cloudRingMesh: THREE.Mesh | null = null;
  private sailboatSprite: THREE.Sprite | null = null;

  private layout: TransitWorldLayout | null = null;
  private isNight = false;
  private theme: ThemePalette = DAY_THEME;
  private stageColors: THREE.Color[] = buildStageColorUniforms(false);
  private reducedMotion = false;
  private flatMode = false;
  private actionCamActive = false;
  private actionDirector: ActionCamDirector = createActionDirector(true);
  private onActionCamAutoExit: (() => void) | null = null;
  private onContextLostChange: ((lost: boolean) => void) | null = null;
  private dinoGameActive = false;
  private drawerOpen = false;
  private spotlightFeatureId: number | null = null;
  private playheadDay = 0;
  private dinoWorldX = -104;
  private dinoWorldY = 0;
  private dinoWorldZ = 20;
  private shakeTimer = 0;
  private floorBuildSeq = 0;

  private readonly targetCamPos = new THREE.Vector3();
  private readonly targetLookAt = new THREE.Vector3();
  private camLerpActive = false;
  private slowPullback = false;

  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2();
  private readonly hitPoint = new THREE.Vector3();
  private readonly dinoScratch = new THREE.Vector3();

  private lastW = 0;
  private lastH = 0;
  private lastDpr = 0;
  private cachedRect: DOMRect | null = null;

  private readonly boundContextLost: (e: Event) => void;
  private readonly boundContextRestored: () => void;
  private contextLost = false;
  private dirty = true;

  constructor(container: HTMLElement, onContextLostChange?: (lost: boolean) => void) {
    this.onContextLostChange = onContextLostChange ?? null;
    this.isMobile =
      (typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches) || window.innerWidth <= 780;

    const rect = container.getBoundingClientRect();
    const w = Math.max(320, Math.round(rect.width || window.innerWidth));
    const h = Math.max(240, Math.round(rect.height || window.innerHeight));

    const canvas = document.createElement("canvas");
    const glAttrs: WebGLContextAttributes = {
      alpha: false,
      antialias: !this.isMobile,
      depth: true,
      stencil: false,
      powerPreference: this.isMobile ? "default" : "high-performance",
    };
    const context =
      (canvas.getContext("webgl2", glAttrs) as WebGL2RenderingContext | null) ??
      (canvas.getContext("webgl", glAttrs) as WebGLRenderingContext | null);
    if (!context) {
      throw new WebGLUnavailableError();
    }

    try {
      this.renderer = new THREE.WebGLRenderer({
        canvas,
        context,
        antialias: !this.isMobile,
        powerPreference: this.isMobile ? "default" : "high-performance",
        alpha: false,
        stencil: false,
      });
    } catch {
      throw new WebGLUnavailableError();
    }

    const dpr = Math.min(window.devicePixelRatio || 1, this.isMobile ? 1.5 : 2);
    this.lastW = w;
    this.lastH = h;
    this.lastDpr = dpr;
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.domElement.tabIndex = 0;
    this.renderer.domElement.setAttribute("role", "region");
    this.renderer.domElement.setAttribute("aria-roledescription", "interactive timeline map");
    this.renderer.domElement.setAttribute(
      "aria-label",
      "Interactive 16-bit Chromium 2026 feature timeline map. Use the toolbar buttons, Explore search, and timeline scrubber for full keyboard navigation, or drag the map to pan.",
    );
    container.append(this.renderer.domElement);
    this.cachedRect = this.renderer.domElement.getBoundingClientRect();

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(this.theme.bg);

    const aspect = w / h;
    const ideal = computeIdealCamera(false, aspect);
    this.camera = new THREE.PerspectiveCamera(computeCameraFov(aspect), aspect, 1, 2400);
    this.camera.position.set(...ideal.pos);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.screenSpacePanning = true;
    this.controls.maxPolarAngle = Math.PI * 0.43;
    this.controls.minDistance = 32;
    this.controls.maxDistance = 950;
    this.controls.target.set(...ideal.target);
    this.controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
    this.controls.addEventListener("start", () => {
      this.camLerpActive = false;
      this.slowPullback = false;
      if (this.actionCamActive) {
        this.actionCamActive = false;
        this.onActionCamAutoExit?.();
      }
    });
    this.controls.addEventListener("change", () => {
      this.dirty = true;
    });

    this.waypointGemGeom = new THREE.CircleGeometry(1, 4);
    this.waypointGemGeom.rotateX(-Math.PI * 0.5);

    const beamGeom = new THREE.PlaneGeometry(0.36, 36.5);
    beamGeom.rotateX(-Math.PI * 0.5);
    this.playheadBeam = new THREE.Mesh(
      beamGeom,
      new THREE.MeshBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.34 }),
    );
    this.playheadBeam.position.set(-104, 0.1, 0);
    this.playheadBeam.renderOrder = 2;
    this.scene.add(this.playheadBeam);

    this.featureAtlas = createFeatureAtlasTexture(false);
    this.eventAtlas = createEventAtlasTexture(false);
    this.propsAtlas = createOverworldPropsAtlasTexture(false);
    this.cursorTex = createSpotlightCursorTexture();
    this.dinoAtlas = loadOfficialDinoTexture(() => {
      this.dirty = true;
    });
    this.skyTex = createSnesSkyTexture(false);
    this.cloudRingTex = createPixelCloudRingTexture(false);
    this.sailboatTex = createSailboatTexture(false);

    this.weatherHandle = createGpuWeatherMesh(false, this.isMobile);
    this.dinoHandle = createGpuDinoBillboardMesh(this.dinoAtlas);
    this.scene.add(
      this.mode7Group,
      this.horizonGroup,
      this.sceneryGroup,
      this.labelGroup,
      this.spotlightGroup,
      this.weatherHandle.mesh,
      this.dinoHandle.group,
    );

    this.boundContextLost = (e) => {
      e.preventDefault();
      this.contextLost = true;
      this.onContextLostChange?.(true);
    };
    this.boundContextRestored = () => {
      this.contextLost = false;
      for (const tex of [
        this.featureAtlas,
        this.eventAtlas,
        this.propsAtlas,
        this.cursorTex,
        this.dinoAtlas,
        this.skyTex,
        this.cloudRingTex,
        this.sailboatTex,
        this.mode7Tex,
      ]) {
        if (tex) tex.needsUpdate = true;
      }
      const finishRestore = () => {
        if (this.stacksHandle) this.stacksHandle.uniforms.uForceFull.value = this.dinoGameActive ? 1 : 0;
        this.dinoHandle.setRenderOrder(this.dinoGameActive ? 26 : 10);
        this.updatePlayhead(this.playheadDay, 0, false);
        this.render(0);
        this.onContextLostChange?.(false);
        this.dirty = true;
      };
      if (this.layout) void this.setLayout(this.layout).then(finishRestore);
      else finishRestore();
    };
    this.renderer.domElement.addEventListener("webglcontextlost", this.boundContextLost);
    this.renderer.domElement.addEventListener("webglcontextrestored", this.boundContextRestored);
  }

  get domElement(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  get isContextLost(): boolean {
    return this.contextLost;
  }

  get isCameraAnimating(): boolean {
    return this.camLerpActive || this.shakeTimer > 0;
  }

  setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
    this.controls.enableDamping = !reduced;
    this.weatherHandle.mesh.visible = !reduced;
    if (reduced) {
      this.shakeTimer = 0;
      if (this.camLerpActive) {
        this.camera.position.copy(this.targetCamPos);
        this.controls.target.copy(this.targetLookAt);
        this.controls.update();
        this.camLerpActive = false;
      }
    }
    this.dirty = true;
  }

  async setLayout(layout: TransitWorldLayout, onFloorProgress?: (frac: number) => void): Promise<void> {
    this.layout = layout;
    this.disposeDynamicHandles();

    this.featurePool = createFeaturePool(layout);
    this.trailsHandle = createGpuActiveTrailsMesh(layout, this.isNight, this.isMobile);
    this.featuresHandle = createGpuFeatureSpritesMesh(this.featurePool, this.featureAtlas, this.isNight);
    this.shadowsHandle = createGpuShadowsMesh(this.featurePool);
    this.stacksHandle = createGpuFeatureStacksMesh(layout, this.isNight);
    this.popupsHandle = createGpuPopupsMesh(layout, this.eventAtlas);
    this.propsHandle = createGpuOverworldPropsMesh(buildOverworldProps(layout), this.propsAtlas);
    this.shockwavesHandle = createGpuShockwavesMesh(layout, this.isNight);

    this.scene.add(
      this.shadowsHandle.mesh,
      this.shockwavesHandle.mesh,
      this.trailsHandle.mesh,
      this.propsHandle.group,
      this.stacksHandle.mesh,
      this.featuresHandle.mesh,
      this.popupsHandle.mesh,
    );

    await this.rebuildCircuitFloor(onFloorProgress);
    this.rebuildScenery();
    this.rebuildLabels();
    this.applyTrafficOpacity();
    this.setSpotlight(this.spotlightFeatureId);
    this.dirty = true;
  }

  private disposeDynamicHandles(): void {
    for (const h of [
      this.trailsHandle,
      this.featuresHandle,
      this.shadowsHandle,
      this.stacksHandle,
      this.popupsHandle,
      this.shockwavesHandle,
    ]) {
      if (!h) continue;
      this.scene.remove(h.mesh);
      h.dispose();
    }
    if (this.propsHandle) {
      this.scene.remove(this.propsHandle.group);
      this.propsHandle.dispose();
    }
    this.featurePool = null;
    this.trailsHandle = null;
    this.featuresHandle = null;
    this.shadowsHandle = null;
    this.stacksHandle = null;
    this.popupsHandle = null;
    this.shockwavesHandle = null;
    this.propsHandle = null;
  }

  private async rebuildCircuitFloor(onProgress?: (frac: number) => void): Promise<void> {
    if (!this.layout) return;
    const floorKey = `${Math.round(this.layout.startDay)}:${Math.round(this.layout.endDay)}:${this.layout.stations.length}:${this.isNight ? 1 : 0}`;
    if (floorKey === this.lastFloorKey && this.floorHandle) {
      onProgress?.(1);
      return;
    }

    const seq = ++this.floorBuildSeq;
    const tex = await createMode7GroundTextureAsync(this.layout, this.isNight, this.isMobile, onProgress);
    if (seq !== this.floorBuildSeq) return;

    this.lastFloorKey = floorKey;
    this.mode7Tex = tex;

    // Fast path: if floor geometry + horizon already exist, update uniforms/textures in place!
    if (this.floorHandle && this.mode7Group.children.length > 0) {
      this.floorHandle.uniforms.uMap.value = tex;
      this.floorHandle.uniforms.uIsNight.value = this.isNight ? 1 : 0;
      this.rebuildHorizon();
      this.dirty = true;
      return;
    }

    disposeGroup(this.mode7Group);
    const geom = new THREE.PlaneGeometry(MODE7_PLANE_W, MODE7_PLANE_D);
    geom.rotateX(-Math.PI * 0.5);
    this.floorHandle = createMode7WaterMaterial(tex, this.isNight);
    const floor = new THREE.Mesh(geom, this.floorHandle.material);
    floor.position.set(MODE7_ORIGIN_X, 0, MODE7_ORIGIN_Z);
    floor.renderOrder = 0;
    this.mode7Group.add(floor);

    const apronGeom = new THREE.CircleGeometry(1100, 48);
    apronGeom.rotateX(-Math.PI * 0.5);
    const apron = new THREE.Mesh(apronGeom, new THREE.MeshBasicMaterial({ color: this.theme.bg, fog: false }));
    apron.position.set(MODE7_ORIGIN_X, -0.35, MODE7_ORIGIN_Z);
    apron.renderOrder = -1;
    apron.name = "ocean-apron";
    this.mode7Group.add(apron);

    this.rebuildHorizon();
  }

  private rebuildHorizon(): void {
    disposeGroup(this.horizonGroup);
    this.cloudRingMesh = null;

    const apron = this.mode7Group.getObjectByName("ocean-apron") as THREE.Mesh | undefined;
    if (apron) (apron.material as THREE.MeshBasicMaterial).color.setHex(this.theme.bg);

    const skyRx = 278;
    const skyRz = 162;
    const segs = this.isMobile ? 48 : 64;

    const skyRing = new THREE.Mesh(
      new THREE.CylinderGeometry(skyRx, skyRx, 72, segs, 1, true),
      new THREE.MeshBasicMaterial({ map: this.skyTex, side: THREE.BackSide, fog: false }),
    );
    skyRing.scale.set(1, 1, skyRz / skyRx);
    skyRing.position.set(MODE7_ORIGIN_X, 31, MODE7_ORIGIN_Z);
    skyRing.renderOrder = 0;
    this.horizonGroup.add(skyRing);

    const cloudRing = new THREE.Mesh(
      new THREE.CylinderGeometry(skyRx - 8, skyRx - 8, 42, segs, 1, true),
      new THREE.MeshBasicMaterial({
        map: this.cloudRingTex,
        side: THREE.BackSide,
        transparent: true,
        depthWrite: false,
        fog: false,
      }),
    );
    cloudRing.scale.set(1, 1, (skyRz - 6) / (skyRx - 8));
    cloudRing.position.set(MODE7_ORIGIN_X, 33, MODE7_ORIGIN_Z);
    cloudRing.renderOrder = 1;
    this.cloudRingMesh = cloudRing;
    this.horizonGroup.add(cloudRing);

    // Single zenith sky dome (replaces redundant skyCap cylinder!)
    const skyDome = new THREE.Mesh(
      new THREE.SphereGeometry(980, 24, 12, 0, Math.PI * 2, 0, Math.PI * 0.52),
      new THREE.MeshBasicMaterial({ color: this.theme.skyTop, side: THREE.BackSide, fog: false }),
    );
    skyDome.position.set(MODE7_ORIGIN_X, -4, MODE7_ORIGIN_Z);
    skyDome.renderOrder = -2;
    this.horizonGroup.add(skyDome);

    this.horizonGroup.visible = !this.flatMode || this.dinoGameActive;
  }

  private rebuildScenery(): void {
    disposeGroup(this.sceneryGroup);
    this.sailboatSprite = null;
    if (!this.layout) return;

    const boat = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.sailboatTex, transparent: true }));
    boat.userData.sharedMap = true;
    boat.scale.set(6.2, 6.2, 1);
    boat.position.set(122, 2.2, 42);
    boat.renderOrder = 4;
    this.sailboatSprite = boat;
    this.sceneryGroup.add(boat);
  }

  private buildPlateBatch(stations: readonly MilestoneStation[], rows: number): void {
    const pal = this.theme;
    const plateCanvas = document.createElement("canvas");
    plateCanvas.width = ATLAS_COLS * PLATE_SLOT_W;
    plateCanvas.height = rows * PLATE_SLOT_H;
    const pCtx = plateCanvas.getContext("2d");
    const plateItems: BatchedPlateItem[] = [];
    const stemPoints: number[] = [];

    let lastX = -999;
    let lastTier = 0;

    for (let i = 0; i < stations.length; i++) {
      const st = stations[i];
      const isExp = isExpressStartStation(stations, i);
      const anchor = coursePoint(st.u, STAGE_Z.incubating - 2.6);
      let tier = 0;
      if (Math.abs(anchor.x - lastX) < 12.2) tier = lastTier === 0 ? 1 : 0;
      lastX = anchor.x;
      lastTier = tier;
      const liftZ = tier === 0 ? 4.4 : 10.6;

      const ox = (i % ATLAS_COLS) * PLATE_SLOT_W;
      const oy = Math.floor(i / ATLAS_COLS) * PLATE_SLOT_H;
      const subtext = isExp ? "2W SHIFT" : null;
      const drawW = isExp ? PLATE_SLOT_W : 84;
      const drawH = subtext ? PLATE_SLOT_H : 38;
      if (pCtx) {
        pCtx.imageSmoothingEnabled = false;
        const border = isExp ? pal.expressAccent : pal.ink;
        drawPlateRect(
          pCtx,
          ox,
          oy,
          drawW,
          drawH,
          `M${st.milestone.mstone}`,
          subtext,
          border,
          pal.cardInner,
          isExp ? border : pal.ink,
          pal.expressAccent,
          pal.cardBg,
          pal.cardShadow,
        );
      }

      plateItems.push({
        x: anchor.x,
        y: 1.8,
        z: anchor.z - liftZ,
        w: drawW * 0.078,
        h: drawH * 0.078,
        u0: ox / plateCanvas.width,
        v0: 1 - (oy + drawH) / plateCanvas.height,
        u1: (ox + drawW) / plateCanvas.width,
        v1: 1 - oy / plateCanvas.height,
      });

      if (tier === 1) {
        stemPoints.push(anchor.x, 0.25, anchor.z + 0.4, anchor.x, 0.25, anchor.z - liftZ + 1.8);
      }
    }

    const plateTex = new THREE.CanvasTexture(plateCanvas);
    plateTex.colorSpace = THREE.SRGBColorSpace;
    plateTex.minFilter = THREE.LinearFilter;
    plateTex.generateMipmaps = false;
    this.plateBatchHandle = createGpuBatchedPlatesMesh(plateItems, plateTex, 20);
    this.labelGroup.add(this.plateBatchHandle.mesh);

    if (stemPoints.length > 0) {
      const stemGeom = new THREE.BufferGeometry();
      stemGeom.setAttribute("position", new THREE.Float32BufferAttribute(stemPoints, 3));
      this.labelGroup.add(
        new THREE.LineSegments(
          stemGeom,
          new THREE.LineBasicMaterial({ color: pal.inkHex, transparent: true, opacity: 0.45 }),
        ),
      );
    }
  }

  private buildBadgeBatch(stations: readonly MilestoneStation[], rows: number): void {
    const badgeCanvas = document.createElement("canvas");
    badgeCanvas.width = ATLAS_COLS * BADGE_SLOT_W;
    badgeCanvas.height = rows * BADGE_SLOT_H;
    const bCtx = badgeCanvas.getContext("2d");
    if (bCtx) bCtx.imageSmoothingEnabled = false;
    this.badgeCanvas = badgeCanvas;
    this.badgeCtx = bCtx;

    const badgeItems: BatchedPlateItem[] = [];
    for (let i = 0; i < stations.length; i++) {
      const st = stations[i];
      const ox = (i % ATLAS_COLS) * BADGE_SLOT_W;
      const oy = Math.floor(i / ATLAS_COLS) * BADGE_SLOT_H;
      this.badgeSlots.push({ station: st, index: i, ox, oy, lastCount: -1 });
      badgeItems.push({
        x: st.x,
        y: 2.2,
        z: st.z,
        w: 0,
        h: BADGE_SLOT_H * 0.058,
        u0: ox / badgeCanvas.width,
        u1: (ox + BADGE_SLOT_W) / badgeCanvas.width,
        v1: 1 - oy / badgeCanvas.height,
        v0: 1 - (oy + BADGE_SLOT_H) / badgeCanvas.height,
      });
    }

    const badgeTex = new THREE.CanvasTexture(badgeCanvas);
    badgeTex.colorSpace = THREE.SRGBColorSpace;
    badgeTex.minFilter = THREE.LinearFilter;
    badgeTex.generateMipmaps = false;
    this.badgeBatchHandle = createGpuBatchedPlatesMesh(badgeItems, badgeTex, 21);
    this.labelGroup.add(this.badgeBatchHandle.mesh);
  }

  /** Batches ALL Milestone plates into 1 atlas + 1 draw call, and ALL dynamic count badges into 1 atlas + 1 draw call! */
  private rebuildLabels(): void {
    if (this.plateBatchHandle) {
      this.labelGroup.remove(this.plateBatchHandle.mesh);
      this.plateBatchHandle.dispose();
      this.plateBatchHandle = null;
    }
    if (this.badgeBatchHandle) {
      this.labelGroup.remove(this.badgeBatchHandle.mesh);
      this.badgeBatchHandle.dispose();
      this.badgeBatchHandle = null;
    }
    disposeGroup(this.labelGroup);
    this.badgeSlots = [];
    this.badgeCanvas = null;
    this.badgeCtx = null;
    if (!this.layout || !this.layout.stations.length) return;

    const stations = this.layout.stations;
    const rows = Math.max(1, Math.ceil(stations.length / ATLAS_COLS));
    this.buildPlateBatch(stations, rows);
    this.buildBadgeBatch(stations, rows);
  }

  private updateDynamicCountBadges(): void {
    const batch = this.badgeBatchHandle;
    if (!batch || !this.badgeCtx) return;

    const pal = this.theme;
    const arr = batch.posScaleArr;
    let posDirty = false;
    let texDirty = false;

    for (const slot of this.badgeSlots) {
      const total = slot.station.shippedFeatures.length;
      let landed = 0;
      if (total > 0) {
        if (this.dinoGameActive) {
          landed = total;
        } else if (this.playheadDay >= slot.station.milestone.stableDay) {
          const elapsed = this.playheadDay - slot.station.milestone.stableDay;
          landed = Math.max(
            0,
            Math.min(total, Math.floor((elapsed - SHIP_SURGE_DAYS * 0.35) / BRICK_STAGGER_DAYS) + 1),
          );
        }
      }

      const o = slot.index * 4;
      if (landed <= 0) {
        if (arr[o + 3] !== 0) {
          arr[o + 3] = 0;
          posDirty = true;
        }
        continue;
      }

      // Throttle Canvas2D repaints during rapid brick cascade (step by 4, always paint 1 & final total!)
      const displayCount = landed === total || landed <= 2 ? landed : Math.floor(landed / 4) * 4;
      const targetY = Math.max(1, Math.ceil(landed / 4)) * BRICK_LAYER_STEP + 2.1;
      const targetW = BADGE_SLOT_W * 0.058;
      if (Math.abs(arr[o + 1] - targetY) > 1e-4 || Math.abs(arr[o + 3] - targetW) > 1e-4) {
        arr[o + 1] = targetY;
        arr[o + 3] = targetW;
        posDirty = true;
      }

      if (displayCount !== slot.lastCount) {
        slot.lastCount = displayCount;
        drawPlateRect(
          this.badgeCtx,
          slot.ox,
          slot.oy,
          BADGE_SLOT_W,
          BADGE_SLOT_H,
          String(displayCount),
          null,
          pal.countBorder,
          pal.cardInner,
          pal.ink,
          pal.muted,
          pal.cardBg,
          pal.cardShadow,
        );
        texDirty = true;
      }
    }

    if (posDirty) batch.posScaleAttr.needsUpdate = true;
    if (texDirty) batch.texture.needsUpdate = true;
  }

  private clearSpotlightMeshes(): void {
    if (this.spotlightRibbon) {
      this.spotlightGroup.remove(this.spotlightRibbon.mesh);
      this.spotlightRibbon.dispose();
      this.spotlightRibbon = null;
    }
    if (this.spotlightPopupsHandle) {
      this.spotlightGroup.remove(this.spotlightPopupsHandle.mesh);
      this.spotlightPopupsHandle.dispose();
      this.spotlightPopupsHandle = null;
    }
    if (this.spotlightCar) this.spotlightCar.mesh.visible = false;
    if (this.spotlightCursor) this.spotlightCursor.visible = false;
    disposeGroup(this.spotlightGroup);
  }

  private addSpotlightRoute(packed: PackedFeatureLayout, layout: TransitWorldLayout): void {
    const borderHex = this.isNight ? 0x0b0f1a : 0x161d2e;
    const { points, stops, startedBefore } = buildSpotlightWaypoints(packed, layout.startDay, layout.endDay);

    this.spotlightRibbon = createGpuSpotlightRibbon(points, this.isNight, this.playheadDay);
    if (this.spotlightRibbon) this.spotlightGroup.add(this.spotlightRibbon.mesh);

    this.spotlightPopupsHandle = createGpuSpotlightPopupsMesh(packed, layout, this.eventAtlas, this.playheadDay);
    if (this.spotlightPopupsHandle) this.spotlightGroup.add(this.spotlightPopupsHandle.mesh);

    for (let i = 0; i < stops.length; i++) {
      const st = stops[i];
      const isFirst = i === 0;
      const isLast = i === stops.length - 1;
      const hex = this.isNight ? STAGE_LINES[st.stage].hexNight : STAGE_LINES[st.stage].hexDay;
      const gem = makeWaypointGem(this.waypointGemGeom, hex, borderHex, isFirst || isLast ? 1.05 : 0.74);
      gem.position.set(st.x, 0.5, st.z);
      this.spotlightGroup.add(gem);

      if (isFirst || isLast) {
        const css = this.isNight ? STAGE_LINES[st.stage].colorNight : STAGE_LINES[st.stage].colorDay;
        const lbl = makeSinglePlateSprite(
          formatStopTag(st.stage, st.date, st.milestone, isFirst, startedBefore),
          css,
          this.theme,
        );
        const liftY = isLast && st.stage === "shipped" ? Math.max(5.8, packed.pileHeight + 4.4) : 4.2;
        lbl.position.set(st.x, liftY, st.z + (isFirst ? 3.2 : 0));
        this.spotlightGroup.add(lbl);
      }
    }

    if (!this.spotlightCursor) {
      const cursor = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: this.cursorTex, transparent: true, depthTest: false }),
      );
      cursor.userData.sharedMap = true;
      cursor.scale.set(3.1, 3.1, 1);
      cursor.renderOrder = 22;
      this.spotlightCursor = cursor;
      this.scene.add(cursor);
    }

    if (!this.spotlightCar) {
      this.spotlightCar = createGpuSpotlightCarMesh(this.featureAtlas);
      this.scene.add(this.spotlightCar.mesh);
    }
    this.spotlightCar.uniforms.uTypeIdx.value = packed.vehicleTypeIdx;

    this.updateSpotlightCursor(0);
  }

  /** Reads exact evaluated position/tangent straight from the shared CPU feature pool (0 allocations!). */
  private updateSpotlightCursor(elapsedSec: number): void {
    if (!this.spotlightCursor || this.spotlightFeatureId === null || !this.layout || !this.featurePool) return;
    const packed = this.layout.packedByFid.get(this.spotlightFeatureId);
    if (!packed) {
      this.spotlightCursor.visible = false;
      if (this.spotlightCar) this.spotlightCar.mesh.visible = false;
      return;
    }

    const o = packed.index * FEATURE_DYN_STRIDE;
    const buf = this.featurePool.data;
    if (buf[o + 3] <= 0.001) {
      this.spotlightCursor.visible = false;
      if (this.spotlightCar) this.spotlightCar.mesh.visible = false;
      return;
    }

    const px = buf[o];
    const py = buf[o + 1];
    const pz = buf[o + 2];
    const tx = buf[o + 4];
    const tz = buf[o + 5];
    const stageIdx = Math.round(buf[o + 8]);
    const parkedOrStaging = buf[o + 9] > 0.5;
    const bob = this.reducedMotion ? 0 : Math.sin(elapsedSec * 7.0) * 0.45;

    this.spotlightCursor.visible = true;
    this.spotlightCursor.position.set(px, py + (parkedOrStaging ? 2.7 : 3.4) + bob, pz);

    if (this.spotlightCar) {
      this.spotlightCar.mesh.visible = true;
      this.spotlightCar.uniforms.uAtlas.value = this.featureAtlas;
      this.spotlightCar.uniforms.uPos.value.set(px, py, pz);
      this.spotlightCar.uniforms.uTangentXZ.value.set(tx, tz);
      this.spotlightCar.uniforms.uTypeIdx.value = packed.vehicleTypeIdx;
      this.spotlightCar.uniforms.uStageCol.value.copy(this.stageColors[stageIdx] ?? this.stageColors[0]);
      this.spotlightCar.uniforms.uScale.value = parkedOrStaging ? 2.9 : 3.35;
    }
  }

  private applyTrafficOpacity(): void {
    const dimmed = this.spotlightFeatureId !== null;
    if (this.trailsHandle) this.trailsHandle.uniforms.uTrafficOpacity.value = 1.0;
    if (this.featuresHandle) {
      this.featuresHandle.uniforms.uTrafficOpacity.value = 1.0;
      if (this.featuresHandle.material.transparent !== dimmed) {
        this.featuresHandle.material.transparent = dimmed;
        this.featuresHandle.material.depthWrite = !dimmed;
      }
    }
    if (this.stacksHandle && this.stacksHandle.material.transparent !== dimmed) {
      this.stacksHandle.material.transparent = dimmed;
      this.stacksHandle.material.depthWrite = !dimmed;
    }
    if (this.shadowsHandle) this.shadowsHandle.uniforms.uTrafficOpacity.value = 1.0;
    if (this.popupsHandle) this.popupsHandle.uniforms.uTrafficOpacity.value = 1.0;
  }

  setSpotlight(featureId: number | null): void {
    this.spotlightFeatureId = featureId;
    this.clearSpotlightMeshes();

    const packed = featureId !== null && this.layout ? this.layout.packedByFid.get(featureId) : undefined;
    const idx = packed ? packed.index : -1;
    const dim = packed ? 1 : 0;

    if (this.trailsHandle) {
      this.trailsHandle.uniforms.uSelectedIdx.value = idx;
      this.trailsHandle.uniforms.uDimOthers.value = dim;
    }
    if (this.featuresHandle) {
      this.featuresHandle.uniforms.uSelectedIdx.value = idx;
      this.featuresHandle.uniforms.uDimOthers.value = dim;
    }
    if (this.shadowsHandle) {
      this.shadowsHandle.uniforms.uSelectedIdx.value = idx;
      this.shadowsHandle.uniforms.uDimOthers.value = dim;
    }
    if (this.stacksHandle) {
      this.stacksHandle.uniforms.uSelectedIdx.value = idx;
      this.stacksHandle.uniforms.uDimOthers.value = dim;
    }
    if (this.popupsHandle) {
      this.popupsHandle.uniforms.uDimOthers.value = dim;
    }

    this.applyTrafficOpacity();
    if (packed && this.layout) this.addSpotlightRoute(packed, this.layout);
    this.dirty = true;
  }

  setDrawerOpen(open: boolean): void {
    if (this.drawerOpen === open) return;
    this.drawerOpen = open;
    if (!this.dinoGameActive && !this.actionCamActive) {
      const ideal = computeIdealCamera(this.flatMode, this.camera.aspect, open);
      this.targetLookAt.set(...ideal.target);
      this.targetCamPos.set(...ideal.pos);
      if (this.reducedMotion) {
        this.camera.position.copy(this.targetCamPos);
        this.controls.target.copy(this.targetLookAt);
        this.controls.update();
      } else {
        this.camLerpActive = true;
      }
      this.dirty = true;
    }
  }

  async setNightMode(isNight: boolean): Promise<void> {
    if (this.isNight === isNight) return;
    this.isNight = isNight;
    this.theme = isNight ? NIGHT_THEME : DAY_THEME;
    this.stageColors = buildStageColorUniforms(isNight);
    this.scene.background = new THREE.Color(this.theme.bg);

    this.featureAtlas.dispose();
    this.eventAtlas.dispose();
    this.propsAtlas.dispose();
    this.skyTex.dispose();
    this.cloudRingTex.dispose();
    this.sailboatTex.dispose();

    this.featureAtlas = createFeatureAtlasTexture(isNight);
    this.eventAtlas = createEventAtlasTexture(isNight);
    this.propsAtlas = createOverworldPropsAtlasTexture(isNight);
    this.skyTex = createSnesSkyTexture(isNight);
    this.cloudRingTex = createPixelCloudRingTexture(isNight);
    this.sailboatTex = createSailboatTexture(isNight);

    this.dinoHandle.uniforms.uNightMode.value = isNight ? 1 : 0;
    this.weatherHandle.uniforms.uIsNight.value = isNight ? 1 : 0;
    if (this.featuresHandle) {
      this.featuresHandle.uniforms.uAtlas.value = this.featureAtlas;
      this.featuresHandle.uniforms.uStageColors.value = this.stageColors;
    }
    if (this.popupsHandle) this.popupsHandle.uniforms.uAtlas.value = this.eventAtlas;
    if (this.propsHandle) this.propsHandle.uniforms.uAtlas.value = this.propsAtlas;
    if (this.trailsHandle) {
      this.trailsHandle.uniforms.uStageColors.value = this.stageColors;
      this.trailsHandle.uniforms.uBorderColor.value.setHex(isNight ? 0x0b0f1a : 0x1e293b);
    }
    if (this.stacksHandle) applyBrickThemeUniforms(this.stacksHandle.uniforms, isNight);
    if (this.shockwavesHandle) {
      this.shockwavesHandle.uniforms.uNormalColor.value.setHex(isNight ? 0x4ade80 : 0x22c55e);
      this.shockwavesHandle.uniforms.uExpressColor.value.setHex(isNight ? 0xf87171 : 0xdc2626);
    }

    await this.rebuildCircuitFloor();
    this.rebuildScenery();
    this.rebuildLabels();
    this.updateDynamicCountBadges();
    this.setSpotlight(this.spotlightFeatureId);
    this.dirty = true;
  }

  setViewMode(flat: boolean, instant = false, slowPullback = false): void {
    this.flatMode = flat;
    this.slowPullback = slowPullback && !instant && !this.reducedMotion;
    if (flat && this.actionCamActive) {
      this.actionCamActive = false;
      this.onActionCamAutoExit?.();
    }
    this.horizonGroup.visible = !flat || this.dinoGameActive;
    if (this.dinoGameActive) return;
    const ideal = computeIdealCamera(flat, this.camera.aspect, this.drawerOpen);
    this.targetLookAt.set(...ideal.target);
    this.targetCamPos.set(...ideal.pos);
    if (instant || this.reducedMotion) {
      this.camera.position.copy(this.targetCamPos);
      this.controls.target.copy(this.targetLookAt);
      this.controls.update();
      this.camLerpActive = false;
      this.slowPullback = false;
    } else {
      this.camLerpActive = true;
    }
    this.dirty = true;
  }

  setActionCam(active: boolean, onAutoExit?: () => void, snapInstant = false, keepPosition = false): void {
    if (onAutoExit) this.onActionCamAutoExit = onAutoExit;
    this.actionCamActive = active;
    this.slowPullback = false;
    if (active) {
      this.flatMode = false;
      this.horizonGroup.visible = true;
      this.actionDirector = createActionDirector(true);
      if (snapInstant && this.layout) {
        this.updateActionCamTarget(0, this.playheadDay, 0, true);
        this.camera.position.copy(this.targetCamPos);
        this.controls.target.copy(this.targetLookAt);
        this.controls.update();
        this.camLerpActive = false;
      } else {
        this.camLerpActive = true;
      }
    } else if (keepPosition) {
      this.camLerpActive = false;
    } else if (!this.dinoGameActive) {
      this.setViewMode(this.flatMode);
    }
    this.dirty = true;
  }

  setDinoGameMode(active: boolean): void {
    this.dinoGameActive = active;
    if (active && this.actionCamActive) {
      this.actionCamActive = false;
      this.onActionCamAutoExit?.();
    }
    this.horizonGroup.visible = active || !this.flatMode;
    this.playheadBeam.visible = !active;
    this.dinoHandle.setRenderOrder(active ? 26 : 10);
    if (this.stacksHandle) this.stacksHandle.uniforms.uForceFull.value = active ? 1 : 0;
    this.applyTrafficOpacity();
    this.updateDynamicCountBadges();
    if (!active) {
      this.shakeTimer = 0;
      this.setViewMode(this.flatMode);
    }
    this.dirty = true;
  }

  triggerBonkShake(): void {
    if (this.reducedMotion) return;
    this.shakeTimer = 0.24;
    this.dirty = true;
  }

  updateAmbient(elapsedSec: number, dt: number): void {
    if (this.shakeTimer > 0) {
      this.shakeTimer = Math.max(0, this.shakeTimer - dt);
      this.dirty = true;
    }
    if (this.reducedMotion) return;

    if (this.floorHandle) this.floorHandle.uniforms.uTime.value = elapsedSec;
    if (this.propsHandle) this.propsHandle.uniforms.uTime.value = elapsedSec;
    this.weatherHandle.uniforms.uTime.value = elapsedSec;
    if (this.spotlightRibbon) this.spotlightRibbon.uniforms.uTime.value = elapsedSec;
    this.updateSpotlightCursor(elapsedSec);
    if (this.actionCamActive && !this.dinoGameActive) {
      this.actionDirector.shotElapsed += dt;
      if (this.actionDirector.shotElapsed >= this.actionDirector.shotDuration) {
        pickNextActionShot(this.actionDirector);
      }
      this.updateActionCamTarget(elapsedSec, this.playheadDay, dt);
    }
    if (this.cloudRingMesh) {
      this.cloudRingTex.offset.x = (this.cloudRingTex.offset.x + dt * 0.006) % 1;
    }
    if (this.sailboatSprite) {
      this.sailboatSprite.position.y = 2.2 + Math.sin(elapsedSec * 2.2) * 0.24;
      this.sailboatSprite.material.rotation = Math.sin(elapsedSec * 1.6) * 0.06;
    }
    this.dirty = true;
  }

  private resolveActionAnchor(playheadDay: number): {
    x: number;
    y: number;
    z: number;
    frame: ReturnType<typeof courseFrame>;
  } {
    const layout = this.layout!;
    // Active peloton trails playheadDay by 0..24d; center the baseline ~9d behind the leading edge.
    const packCenterDay = Math.max(layout.startDay, Math.min(layout.endDay, playheadDay - 9.0));
    const fr = courseFrame(dayToU(packCenterDay, layout.startDay, layout.endDay));

    if (this.spotlightFeatureId !== null && this.featurePool) {
      const packed = layout.packedByFid.get(this.spotlightFeatureId);
      if (packed) {
        const o = packed.index * FEATURE_DYN_STRIDE;
        if (this.featurePool.data[o + 3] > 0.001) {
          return {
            x: this.featurePool.data[o],
            y: Math.max(1.2, this.featurePool.data[o + 1]),
            z: this.featurePool.data[o + 2],
            frame: fr,
          };
        }
      }
    }

    // Blend live moving-car centroid (65%) with track pack center (35%) so cars stay dead-center without milestone jerks!
    if (this.featurePool) {
      const buf = this.featurePool.data;
      const count = layout.packed.length;
      let sumX = 0;
      let sumZ = 0;
      let moving = 0;
      for (let i = 0; i < count; i++) {
        const o = i * FEATURE_DYN_STRIDE;
        if (buf[o + 3] > 0.001 && buf[o + 9] < 0.5) {
          sumX += buf[o];
          sumZ += buf[o + 2];
          moving++;
        }
      }
      if (moving > 0) {
        const inv = 1 / moving;
        return {
          x: sumX * inv * 0.65 + fr.x * 0.35,
          y: 1.5,
          z: sumZ * inv * 0.65 + fr.z * 0.35,
          frame: fr,
        };
      }
    }

    return { x: fr.x, y: 1.5, z: fr.z, frame: fr };
  }

  private updateActionCamTarget(elapsedSec: number, playheadDay: number, dt = 0.016, snap = false): void {
    if (!this.layout) return;
    const anchor = this.resolveActionAnchor(playheadDay);
    const fr = anchor.frame;
    const d = this.actionDirector;
    const desired = sampleActionShot(d, elapsedSec);

    if (!d.initialized || snap) {
      d.curAz = desired.az;
      d.curDist = desired.dist;
      d.curHeight = desired.height;
      d.curLookAlong = desired.lookAlong;
      d.curLookSide = desired.lookSide;
      d.smoothAnchorX = anchor.x;
      d.smoothAnchorZ = anchor.z;
      d.initialized = true;
    } else if (dt > 0) {
      const orbitAlpha = 1 - Math.exp(-1.35 * Math.min(0.08, dt));
      const anchorAlpha = 1 - Math.exp(-3.2 * Math.min(0.08, dt));
      d.curAz += (desired.az - d.curAz) * orbitAlpha;
      d.curDist += (desired.dist - d.curDist) * orbitAlpha;
      d.curHeight += (desired.height - d.curHeight) * orbitAlpha;
      d.curLookAlong += (desired.lookAlong - d.curLookAlong) * orbitAlpha;
      d.curLookSide += (desired.lookSide - d.curLookSide) * orbitAlpha;
      d.smoothAnchorX += (anchor.x - d.smoothAnchorX) * anchorAlpha;
      d.smoothAnchorZ += (anchor.z - d.smoothAnchorZ) * anchorAlpha;
    }

    const scale = computeActionCamPortraitScale(this.camera.aspect);
    const rad = THREE.MathUtils.degToRad(d.curAz);
    const alongOff = Math.cos(rad) * d.curDist * scale.dist;
    const sideOff = Math.sin(rad) * d.curDist * scale.dist;
    const height = d.curHeight * scale.height;

    this.targetCamPos.set(
      d.smoothAnchorX + fr.tx * alongOff + fr.nx * sideOff,
      height,
      d.smoothAnchorZ + fr.tz * alongOff + fr.nz * sideOff,
    );
    this.targetLookAt.set(
      d.smoothAnchorX + fr.tx * d.curLookAlong + fr.nx * d.curLookSide,
      anchor.y + 1.1,
      d.smoothAnchorZ + fr.tz * d.curLookAlong + fr.nz * d.curLookSide,
    );
    this.camLerpActive = true;
  }

  private computeAmbientDinoU(playheadDay: number): number {
    if (!this.layout) return -1;
    const { startDay, endDay } = this.layout;
    const rampStart = endDay - 22;
    if (playheadDay <= rampStart) {
      return dayToU(Math.max(startDay, playheadDay - DINO_LAG_DAYS), startDay, endDay);
    }
    const startU = dayToU(Math.max(startDay, rampStart - DINO_LAG_DAYS), startDay, endDay);
    const t = Math.max(0, Math.min(1, (playheadDay - rampStart) / 22));
    return startU + (CASTLE_FINISH_U - startU) * (t * t * (3 - 2 * t));
  }

  private updateDinoAndCamera(
    playheadDay: number,
    elapsedSec: number,
    playing: boolean,
    manualDino: ManualDinoPose | null | undefined,
  ): void {
    if (!this.layout) return;
    const { startDay, endDay, stations } = this.layout;
    const fr = courseFrame(dayToU(Math.max(startDay, Math.min(endDay, playheadDay)), startDay, endDay));
    this.playheadBeam.position.set(fr.x, 0.1, fr.z);
    this.playheadBeam.rotation.y = -fr.headingRad;

    const span = Math.max(1, endDay - startDay);
    const preClamp = Math.min(26, Math.max(2, span * 0.075));
    const postClamp = Math.min(6, Math.max(1, span * 0.02));
    const dinoU = manualDino
      ? dayToU(Math.max(startDay - preClamp, Math.min(endDay + postClamp, playheadDay)), startDay, endDay)
      : this.computeAmbientDinoU(playheadDay);
    const arrivedAtCastle = !manualDino && dinoU >= CASTLE_FINISH_U - 0.015;
    const mergeT = manualDino ? 0 : Math.max(0, Math.min(1, (dinoU - 0.98) / (CASTLE_FINISH_U - 0.98)));
    const ambientLane = DINO_RAIL_OFFSET + (4.5 - DINO_RAIL_OFFSET) * (mergeT * mergeT * (3 - 2 * mergeT));
    const dinoPt = manualDino ? dinoTrackPoint(dinoU, true) : coursePoint(dinoU, ambientLane);
    const pose = arrivedAtCastle
      ? { y: 0, frame: 0, squashX: 1, squashY: 1 }
      : resolveDinoPose(dinoPt.x, dinoPt.z, elapsedSec, playing && !this.reducedMotion, stations, manualDino);

    this.dinoWorldX = dinoPt.x;
    this.dinoWorldY = pose.y;
    this.dinoWorldZ = dinoPt.z;
    this.dinoHandle.uniforms.uDinoX.value = dinoPt.x;
    this.dinoHandle.uniforms.uDinoY.value = pose.y;
    this.dinoHandle.uniforms.uDinoZ.value = dinoPt.z;
    this.dinoHandle.uniforms.uFrame.value = pose.frame;
    this.dinoHandle.uniforms.uSquashX.value = pose.squashX;
    this.dinoHandle.uniforms.uSquashY.value = pose.squashY;

    this.updateDynamicCountBadges();

    if (this.dinoGameActive) {
      const isPortrait = this.camera.aspect < 0.85;
      const leadDist = isPortrait ? 4.5 : 15;
      const camZ = isPortrait ? 68 : 52;
      const aheadX = dinoPt.x + dinoPt.frame.tx * leadDist;
      const aheadZ = dinoPt.z + dinoPt.frame.tz * leadDist;
      this.targetCamPos.set(aheadX - dinoPt.frame.tx * (isPortrait ? 1.2 : 3), 27, aheadZ + camZ);
      this.targetLookAt.set(aheadX + dinoPt.frame.tx * (isPortrait ? 1.2 : 5), 3.6, aheadZ - 2);
      this.camLerpActive = true;
    } else if (this.actionCamActive && !playing) {
      // Smoothly follow manual scrubber drags when paused without snapping active shot damping during playback
      this.updateActionCamTarget(elapsedSec, playheadDay, 0.06, false);
    }
  }

  updatePlayhead(playheadDay: number, elapsedSec: number, playing: boolean, manualDino?: ManualDinoPose | null): void {
    this.playheadDay = playheadDay;
    const animFrame = this.reducedMotion ? 0 : Math.floor(elapsedSec * 5) % 2;

    this.featurePool?.sync(playheadDay);
    this.trailsHandle?.setPlayheadDay(playheadDay);
    if (this.featuresHandle) this.featuresHandle.uniforms.uAnimFrame.value = animFrame;
    if (this.stacksHandle) this.stacksHandle.uniforms.uPlayheadDay.value = playheadDay;
    this.popupsHandle?.setPlayheadDay(playheadDay);
    this.spotlightPopupsHandle?.setPlayheadDay(playheadDay);
    if (this.shockwavesHandle) this.shockwavesHandle.uniforms.uPlayheadDay.value = playheadDay;
    if (this.spotlightRibbon) {
      this.spotlightRibbon.uniforms.uPlayheadDay.value = playheadDay;
      this.spotlightRibbon.uniforms.uTime.value = this.reducedMotion ? 0 : elapsedSec;
    }
    this.updateSpotlightCursor(elapsedSec);
    this.updateDinoAndCamera(playheadDay, elapsedSec, playing, manualDino);
    this.dirty = true;
  }

  /** Instant O(N) flat-buffer hit-testing (zero trig, zero allocations, cached canvas rect!). */
  pickAtClientCoords(clientX: number, clientY: number): PickResult {
    if (!this.layout || !this.featurePool) return { dino: false, station: null, feature: null };
    const rect = this.cachedRect ?? this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return { dino: false, station: null, feature: null };

    this.pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);

    this.dinoScratch.set(this.dinoWorldX, this.dinoWorldY + 2.5, this.dinoWorldZ).project(this.camera);
    const dinoScreenX = (this.dinoScratch.x + 1) * 0.5 * rect.width + rect.left;
    const dinoScreenY = (1 - this.dinoScratch.y) * 0.5 * rect.height + rect.top;
    if (Math.hypot(clientX - dinoScreenX, clientY - dinoScreenY) < 28) {
      return { dino: true, station: null, feature: null };
    }

    if (!this.raycaster.ray.intersectPlane(PICK_PLANE, this.hitPoint)) {
      return { dino: false, station: null, feature: null };
    }

    const hx = this.hitPoint.x;
    const hz = this.hitPoint.z;
    const buf = this.featurePool.data;
    const packed = this.layout.packed;
    let bestFeat: Feature | null = null;
    let bestD2 = 2.8 * 2.8;

    for (let i = 0; i < packed.length; i++) {
      const o = i * FEATURE_DYN_STRIDE;
      if (buf[o + 3] <= 0.001) continue;
      const dx = hx - buf[o];
      const dz = hz - buf[o + 2];
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestFeat = packed[i].feature;
      }
    }
    if (bestFeat) return { dino: false, station: null, feature: bestFeat };

    for (const st of this.layout.stations) {
      const dx = hx - st.x;
      const dz = hz - st.z;
      if (dx * dx + dz * dz < 16.0) return { dino: false, station: st, feature: null };
    }
    return { dino: false, station: null, feature: null };
  }

  resize(width: number, height: number): void {
    const rw = Math.round(width);
    const rh = Math.round(height);
    if (rw < 10 || rh < 10) return;
    const dpr = Math.min(window.devicePixelRatio || 1, this.isMobile ? 1.5 : 2);
    // Guard against no-op ResizeObserver notifications that would wipe the WebGL buffer blank!
    if (rw === this.lastW && rh === this.lastH && dpr === this.lastDpr) {
      this.cachedRect = this.renderer.domElement.getBoundingClientRect();
      return;
    }
    this.lastW = rw;
    this.lastH = rh;
    this.lastDpr = dpr;

    const aspect = rw / rh;
    const prevPortrait = this.camera.aspect < 0.85;
    this.camera.aspect = aspect;
    this.camera.fov = computeCameraFov(aspect);
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(rw, rh, false);
    this.cachedRect = this.renderer.domElement.getBoundingClientRect();
    if (!this.dinoGameActive && !this.actionCamActive && prevPortrait !== aspect < 0.85) {
      this.setViewMode(this.flatMode, true);
    }
    this.dirty = true;
    this.render(0);
  }

  render(dt = 0.016): void {
    if (this.contextLost) return;

    if (this.camLerpActive) {
      let k = 8.5;
      if (this.dinoGameActive) k = 10.5;
      else if (this.actionCamActive) k = 3.4;
      else if (this.slowPullback) k = 2.0;
      const alpha = this.reducedMotion ? 1 : 1 - Math.exp(-k * Math.min(0.08, Math.max(0.001, dt)));
      this.camera.position.lerp(this.targetCamPos, alpha);
      this.controls.target.lerp(this.targetLookAt, alpha);
      if (!this.dinoGameActive && !this.actionCamActive && this.camera.position.distanceTo(this.targetCamPos) < 0.25) {
        this.camera.position.copy(this.targetCamPos);
        this.controls.target.copy(this.targetLookAt);
        this.camLerpActive = false;
        this.slowPullback = false;
      }
      this.dirty = true;
    }

    const dampingChanged = this.controls.update();
    if (!this.dirty && !dampingChanged) return;

    if (this.shakeTimer > 0 && !this.reducedMotion) {
      const mag = (this.shakeTimer / 0.24) * 1.4;
      const ox = (Math.random() - 0.5) * mag;
      const oy = (Math.random() - 0.5) * mag;
      this.camera.position.x += ox;
      this.camera.position.y += oy;
      this.renderer.render(this.scene, this.camera);
      this.camera.position.x -= ox;
      this.camera.position.y -= oy;
    } else {
      this.renderer.render(this.scene, this.camera);
    }
    this.dirty = false;
  }

  dispose(): void {
    this.renderer.domElement.removeEventListener("webglcontextlost", this.boundContextLost);
    this.renderer.domElement.removeEventListener("webglcontextrestored", this.boundContextRestored);
    this.controls.dispose();
    this.disposeDynamicHandles();
    this.clearSpotlightMeshes();
    if (this.spotlightCar) {
      this.scene.remove(this.spotlightCar.mesh);
      this.spotlightCar.dispose();
      this.spotlightCar = null;
    }
    if (this.spotlightCursor) {
      this.scene.remove(this.spotlightCursor);
      this.spotlightCursor.material.dispose();
      this.spotlightCursor = null;
    }
    this.waypointGemGeom.dispose();
    this.plateBatchHandle?.dispose();
    this.badgeBatchHandle?.dispose();
    this.weatherHandle.dispose();
    this.dinoHandle.dispose();
    this.featureAtlas.dispose();
    this.eventAtlas.dispose();
    this.propsAtlas.dispose();
    this.cursorTex.dispose();
    this.dinoAtlas.dispose();
    this.skyTex.dispose();
    this.cloudRingTex.dispose();
    this.sailboatTex.dispose();
    disposeCachedGroundTextures();
    disposeGroup(this.mode7Group);
    disposeGroup(this.horizonGroup);
    disposeGroup(this.sceneryGroup);
    disposeGroup(this.labelGroup);
    this.playheadBeam.geometry.dispose();
    (this.playheadBeam.material as THREE.Material).dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
